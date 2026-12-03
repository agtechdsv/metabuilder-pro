package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Roda as fixtures de conformidade (src/lib/bpm/conformance/fixtures.json) no motor Java. É o MESMO arquivo que o motor JavaScript roda
 * (src/lib/bpm/__tests__/bpmCore.test.ts): se os dois passam, os dois fazem o mesmo. Não vai para o app exportado.
 *
 * Uso: java BpmConformanceRunner caminho/fixtures.json  (imprime "OK nome" ou "FALHOU nome: motivo" e sai com 1 se algo falhou)
 */
public class BpmConformanceRunner {

    static final ObjectMapper M = new ObjectMapper();

    public static void main(String[] args) throws Exception {
        JsonNode fx = M.readTree(Files.readString(Path.of(args[0])));
        int failed = 0;
        int total = 0;
        for (JsonNode c : fx.get("cases")) {
            total++;
            String name = c.get("name").asText();
            try {
                String why = runCase(fx, c);
                if (why == null) System.out.println("OK " + name);
                else { failed++; System.out.println("FALHOU " + name + ": " + why); }
            } catch (Throwable t) {
                failed++;
                System.out.println("FALHOU " + name + ": exceção " + t);
                t.printStackTrace(System.out);
            }
        }
        System.out.println("TOTAL " + total + " FALHAS " + failed);
        System.exit(failed == 0 ? 0 : 1);
    }

    @SuppressWarnings("unchecked")
    static String runCase(JsonNode fx, JsonNode c) throws Exception {
        List<JsonNode> queries = new ArrayList<>();
        List<JsonNode> mails = new ArrayList<>();
        List<JsonNode> https = new ArrayList<>();
        List<JsonNode> downloads = new ArrayList<>();
        List<Map<String, Object>> runs = new ArrayList<>();
        JsonNode tables = fx.get("tables");
        JsonNode models = fx.get("models");
        final String dialect = c.get("dialect").asText();
        final int httpFails = c.has("httpFails") ? c.get("httpFails").asInt() : 0;

        BpmPorts ports = new BpmPorts();
        ports.verbose = false;
        ports.db = new BpmPorts.Db() {
            public String dialect() { return dialect; }
            public List<Map<String, Object>> query(String sql, List<Object> params) {
                Map<String, Object> q = new LinkedHashMap<>();
                q.put("sql", sql);
                q.put("params", params);
                queries.add(M.valueToTree(q));
                // consultas que o fixture define (ex.: campo calculado): o banco de mentira responde pelo começo do SQL
                if (fx.has("queryResults")) {
                    for (JsonNode r : fx.get("queryResults")) {
                        if (sql.startsWith(r.get("startsWith").asText())) {
                            List<Map<String, Object>> rows = new ArrayList<>();
                            for (JsonNode row : r.get("rows")) rows.add(M.convertValue(row, Map.class));
                            return rows;
                        }
                    }
                }
                Matcher m = Pattern.compile("^SELECT \\* FROM \"(\\w+)\" WHERE \"id\"").matcher(sql);
                List<Map<String, Object>> out = new ArrayList<>();
                if (m.find() && tables.has(m.group(1))) {
                    for (JsonNode r : tables.get(m.group(1))) {
                        if (r.get("id").asText().equals(String.valueOf(params.get(0)))) out.add(M.convertValue(r, Map.class));
                    }
                }
                return out;
            }
        };
        ports.models = new BpmPorts.Models() {
            public String tableOf(String id) { return models.has(id) ? models.get(id).asText() : null; }
            public boolean isKnownTable(String t) {
                for (JsonNode v : models) if (v.asText().equals(t)) return true;
                return false;
            }
        };
        ports.http = (method, url, headers, data, timeout) -> {
            Map<String, Object> h = new LinkedHashMap<>();
            h.put("method", method);
            h.put("url", url);
            h.put("data", data);
            h.put("timeout", timeout);
            https.add(M.valueToTree(h));
            if (httpFails > 0) throw new BpmPorts.HttpException("falhou", httpFails);
            return 200;
        };
        ports.mail = new BpmPorts.Mail() {
            public void send(String to, String subject, String body, String template) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("to", to);
                m.put("subject", subject);
                m.put("body", body);
                m.put("template", template);
                mails.add(M.valueToTree(m));
            }
            public String fallbackTo() { return ""; }
        };
        ports.runs = runs::add;
        if (c.has("downloadIds")) {
            final List<String> dlIds = new ArrayList<>();
            for (JsonNode n : c.get("downloadIds")) dlIds.add(n.asText());
            ports.recipients = new BpmPorts.Recipients() {
                public String resolveSystem(JsonNode d) { return ""; }
                public List<String> resolveIds(JsonNode d) { return dlIds; }
                public void debug(String m) { }
            };
            ports.downloads = (dataset, format, fileName, ids, title) -> {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("format", format);
                m.put("fileName", fileName);
                m.put("recipientIds", ids);
                m.put("title", title);
                m.put("rows", ((List<?>) dataset.get("rows")).size());
                downloads.add(M.valueToTree(m));
                return ids.size();
            };
        }

        BpmEngine engine = new BpmEngine(ports);
        List<BpmEngine.Flow> flows = new ArrayList<>();
        flows.add(new BpmEngine.Flow("f1", "Fluxo", c.get("flow")));
        engine.setWorkflows(flows);

        JsonNode ev = c.get("event");
        String mode = ev.get("mode").asText();
        BpmEngine.SyncResult sync = null;
        if (mode.equals("async")) {
            engine.processEvent(ev.get("table").asText(), ev.get("type").asText(), M.convertValue(ev.get("row"), Map.class), ev.has("oldRow") ? M.convertValue(ev.get("oldRow"), Map.class) : null, null);
        } else if (mode.equals("sync")) {
            sync = engine.processSyncEvent(ev.get("table").asText(), ev.get("type").asText(), M.convertValue(ev.get("row"), Map.class), ev.has("oldRow") ? M.convertValue(ev.get("oldRow"), Map.class) : null, null);
        } else {
            engine.processWebhook("f1", M.convertValue(ev.get("data"), Map.class));
        }

        JsonNode ex = c.get("expect");
        if (ex.has("queries") && !same(ex.get("queries"), M.valueToTree(queries))) return "queries esperadas " + ex.get("queries") + " mas vieram " + queries + " (execuções: " + runs + ")";
        if (ex.has("mails") && !same(ex.get("mails"), M.valueToTree(mails))) return "e-mails esperados " + ex.get("mails") + " mas vieram " + mails;
        if (ex.has("downloads") && !same(ex.get("downloads"), M.valueToTree(downloads))) return "downloads esperados " + ex.get("downloads") + " mas vieram " + downloads;
        if (ex.has("http") && !same(ex.get("http"), M.valueToTree(https))) return "http esperado " + ex.get("http") + " mas veio " + https;
        if (ex.has("sync")) {
            JsonNode got = M.valueToTree(sync == null ? null : syncMap(sync));
            if (!subset(ex.get("sync"), got)) return "sync esperado " + ex.get("sync") + " mas veio " + got;
        }
        if (ex.has("runs")) {
            JsonNode er = ex.get("runs");
            if (er.size() != runs.size()) return "esperava " + er.size() + " execução(ões) e vieram " + runs.size();
            for (int i = 0; i < er.size(); i++) {
                Map<String, Object> got = runs.get(i);
                JsonNode want = er.get(i);
                if (!want.get("status").asText().equals(got.get("status"))) return "status " + got.get("status") + " em vez de " + want.get("status");
                if (want.has("source") && !want.get("source").asText().equals(got.get("trigger_source"))) return "origem " + got.get("trigger_source") + " em vez de " + want.get("source");
                if (want.has("blocked")) {
                    Object det = got.get("details");
                    Object blocked = det instanceof Map ? ((Map<String, Object>) det).get("blocked") : null;
                    if (!Boolean.valueOf(want.get("blocked").asBoolean()).equals(blocked)) return "blocked " + blocked + " em vez de " + want.get("blocked");
                }
            }
        }
        return null;
    }

    static Map<String, Object> syncMap(BpmEngine.SyncResult s) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("success", s.success);
        m.put("data", s.data);
        m.put("message", s.message);
        m.put("error", s.error);
        return m;
    }

    /** Igualdade de JSON que trata 7 (int) e 7 (long) como iguais. */
    static boolean same(JsonNode a, JsonNode b) {
        if (a.isNumber() && b.isNumber()) return a.decimalValue().compareTo(b.decimalValue()) == 0;
        if (a.isArray() && b.isArray()) {
            if (a.size() != b.size()) return false;
            for (int i = 0; i < a.size(); i++) if (!same(a.get(i), b.get(i))) return false;
            return true;
        }
        if (a.isObject() && b.isObject()) {
            if (a.size() != b.size()) return false;
            java.util.Iterator<String> it = a.fieldNames();
            while (it.hasNext()) {
                String k = it.next();
                if (!b.has(k) || !same(a.get(k), b.get(k))) return false;
            }
            return true;
        }
        return a.equals(b);
    }

    /** Como o toMatchObject do vitest: tudo o que está em `want` tem de estar em `got` (objetos comparados campo a campo). */
    static boolean subset(JsonNode want, JsonNode got) {
        if (want.isObject()) {
            if (!got.isObject()) return false;
            java.util.Iterator<String> it = want.fieldNames();
            while (it.hasNext()) {
                String k = it.next();
                JsonNode g = got.get(k);
                if (g == null) g = com.fasterxml.jackson.databind.node.NullNode.getInstance();
                if (!subset(want.get(k), g)) return false;
            }
            return true;
        }
        return same(want, got);
    }
}
