package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.NullNode;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Roda os cenários de aprovação (src/lib/bpm/conformance/approvals.json) no motor Java. É o MESMO arquivo que o motor JavaScript roda
 * (src/lib/bpm/__tests__/bpmApprovalConformance.test.ts). Não vai para o app exportado.
 *
 * Uso: java BpmApprovalRunner caminho/approvals.json  (imprime "OK nome" ou "FALHOU nome: motivo"; sai com 1 se algo falhou)
 */
public class BpmApprovalRunner {

    static final ObjectMapper M = new ObjectMapper();

    public static void main(String[] args) throws Exception {
        JsonNode fx = M.readTree(Files.readString(Path.of(args[0])));
        int failed = 0;
        int total = 0;
        for (JsonNode sc : fx.get("scenarios")) {
            total++;
            String name = sc.get("name").asText();
            try {
                List<String> why = run(fx, sc);
                if (why.isEmpty()) System.out.println("OK " + name);
                else { failed++; System.out.println("FALHOU " + name + ": " + String.join(" | ", why)); }
            } catch (Throwable t) {
                failed++;
                System.out.println("FALHOU " + name + ": exceção " + t);
                t.printStackTrace(System.out);
            }
        }
        // o DDL das tabelas tem de ser o mesmo do motor JavaScript: o teste do vitest compara esta saída
        for (String d : new String[]{"postgres", "oracle"}) System.out.println("DDL " + d + " " + M.writeValueAsString(BpmEngine.approvalDdl(d)));
        System.out.println("TOTAL " + total + " FALHAS " + failed);
        System.exit(failed == 0 ? 0 : 1);
    }

    static class Db implements BpmPorts.Db {
        final String dialect;
        final List<Map<String, Object>> tasks = new ArrayList<>();
        final List<Map<String, Object>> history = new ArrayList<>();
        /** Tabelas do cenário (o registro que o motor lê e o UPDATE do campo de estado). */
        final Map<String, List<Map<String, Object>>> tables = new LinkedHashMap<>();
        final List<JsonNode> queries = new ArrayList<>();
        final List<String> sqls = new ArrayList<>();
        boolean created;

        Db(String dialect) { this.dialect = dialect; }

        public String dialect() { return dialect; }

        void insert(String sql, List<Object> params, List<Map<String, Object>> into) {
            Matcher m = Pattern.compile("\\(([^)]+)\\) VALUES").matcher(sql);
            m.find();
            String[] cols = m.group(1).split(",");
            Map<String, Object> row = new LinkedHashMap<>();
            for (int i = 0; i < cols.length; i++) row.put(cols[i].trim(), params.get(i));
            into.add(row);
        }

        List<Map<String, Object>> copy(java.util.function.Predicate<Map<String, Object>> keep) {
            List<Map<String, Object>> out = new ArrayList<>();
            for (Map<String, Object> t : tasks) if (keep.test(t)) out.add(new LinkedHashMap<>(t));
            return out;
        }

        Map<String, Object> pick(Map<String, Object> t, String... keys) {
            Map<String, Object> o = new LinkedHashMap<>();
            for (String k : keys) o.put(k, t.get(k));
            return o;
        }

        static boolean eq(Object a, Object b) { return a == null ? b == null : a.equals(b); }

        public List<Map<String, Object>> query(String sql, List<Object> params) throws Exception {
            Map<String, Object> q = new LinkedHashMap<>();
            q.put("sql", sql);
            q.put("params", params);
            queries.add(M.valueToTree(q));
            sqls.add(sql);
            if (sql.startsWith("CREATE ")) { created = true; return new ArrayList<>(); }
            if (sql.matches("^SELECT 1 FROM mb_approval_.*")) {
                if (!created) throw new IllegalStateException("relation \"mb_approval_tasks\" does not exist (42P01)");
                return new ArrayList<>();
            }
            if (sql.startsWith("INSERT INTO mb_approval_tasks")) { insert(sql, params, tasks); return new ArrayList<>(); }
            if (sql.startsWith("INSERT INTO mb_approval_history")) { insert(sql, params, history); return new ArrayList<>(); }
            if (sql.startsWith("SELECT decided_by, decided_at FROM mb_approval_tasks")) {
                List<Map<String, Object>> out = new ArrayList<>();
                for (Map<String, Object> t : tasks) if (eq(t.get("id"), params.get(0))) out.add(pick(t, "decided_by", "decided_at"));
                return out;
            }
            if (sql.startsWith("SELECT reminded_at, reminder_count FROM mb_approval_tasks")) {
                List<Map<String, Object>> out = new ArrayList<>();
                for (Map<String, Object> t : tasks) if (eq(t.get("id"), params.get(0))) out.add(pick(t, "reminded_at", "reminder_count"));
                return out;
            }
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE id =")) return copy(t -> eq(t.get("id"), params.get(0)));
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name =")) {
                return copy(t -> "pending".equals(t.get("status")) && eq(t.get("table_name"), params.get(0)));
            }
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND due_at IS NOT NULL")) {
                return copy(t -> "pending".equals(t.get("status")) && t.get("due_at") != null && String.valueOf(t.get("due_at")).compareTo(String.valueOf(params.get(0))) <= 0);
            }
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE status <> 'pending'")) return copy(t -> !"pending".equals(t.get("status")));
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE status = 'pending'")) return copy(t -> "pending".equals(t.get("status")));
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE requested_by =")) return copy(t -> eq(t.get("requested_by"), params.get(0)));
            if (sql.startsWith("SELECT * FROM mb_approval_tasks WHERE decided_by =")) return copy(t -> eq(t.get("decided_by"), params.get(0)));
            if (sql.startsWith("SELECT event, actor_name")) {
                List<Map<String, Object>> out = new ArrayList<>();
                for (Map<String, Object> h : history) if (eq(h.get("table_name"), params.get(0)) && eq(h.get("record_pk"), params.get(1))) out.add(new LinkedHashMap<>(h));
                return out;
            }
            if (sql.startsWith("UPDATE mb_approval_history SET record_pk =")) {
                for (Map<String, Object> h : history) if (eq(h.get("task_id"), params.get(1))) h.put("record_pk", params.get(0));
                return new ArrayList<>();
            }
            if (sql.startsWith("UPDATE mb_approval_tasks SET")) {
                Matcher idm = Pattern.compile("WHERE id = [:$](\\d+)").matcher(sql);
                idm.find();
                Object id = params.get(Integer.parseInt(idm.group(1)) - 1);
                Map<String, Object> t = null;
                for (Map<String, Object> x : tasks) if (eq(x.get("id"), id)) t = x;
                if (t == null) return new ArrayList<>();
                if (sql.contains("AND status = 'pending'") && !"pending".equals(t.get("status"))) return new ArrayList<>();
                Matcher due = Pattern.compile("AND due_at = [:$](\\d+)").matcher(sql);
                if (due.find() && !eq(t.get("due_at"), params.get(Integer.parseInt(due.group(1)) - 1))) return new ArrayList<>(); // outra instância já lembrou
                Matcher rem = Pattern.compile("AND reminded_at = [:$](\\d+)").matcher(sql);
                if (rem.find() && !eq(t.get("reminded_at"), params.get(Integer.parseInt(rem.group(1)) - 1))) return new ArrayList<>();
                Matcher set = Pattern.compile("SET (.+?) WHERE").matcher(sql);
                set.find();
                Matcher a = Pattern.compile("(\\w+) = ([:$]\\d+|'[^']*')").matcher(set.group(1));
                while (a.find()) {
                    String v = a.group(2);
                    t.put(a.group(1), v.startsWith("$") || v.startsWith(":") ? params.get(Integer.parseInt(v.substring(1)) - 1) : v.substring(1, v.length() - 1));
                }
                return new ArrayList<>();
            }
            Matcher rec = Pattern.compile("^SELECT \\* FROM \"(\\w+)\" WHERE (?:\"id\"|id) = [:$]1").matcher(sql);
            if (rec.find()) {
                List<Map<String, Object>> out = new ArrayList<>();
                for (Map<String, Object> r : tables.getOrDefault(rec.group(1), new ArrayList<>())) if (String.valueOf(r.get("id")).equals(String.valueOf(params.get(0)))) out.add(new LinkedHashMap<>(r));
                return out;
            }
            Matcher upd = Pattern.compile("^UPDATE \"(\\w+)\" SET \"(\\w+)\" = [:$]1 WHERE (?:\"id\"|id) = [:$]2$").matcher(sql);
            if (upd.find()) {
                for (Map<String, Object> r : tables.getOrDefault(upd.group(1), new ArrayList<>())) if (String.valueOf(r.get("id")).equals(String.valueOf(params.get(1)))) r.put(upd.group(2), params.get(0));
                return new ArrayList<>();
            }
            return new ArrayList<>();
        }
    }

    /**
     * A porta Writer de mentira (igual à do teste em JavaScript): registra o pedido em `writes` e mexe nas linhas do cenário (criar acrescenta, editar
     * mistura, excluir remove). `cfg` = { needsOps?: modo Agente, fail?: a gravação falha }.
     */
    static BpmPorts.Writer fakeWriter(JsonNode cfg, Db db, List<Map<String, Object>> writes) {
        final boolean fail = cfg.path("fail").asBoolean(false);
        final boolean needsOps = cfg.path("needsOps").asBoolean(false);
        return new BpmPorts.Writer() {
            public boolean needsOps() { return needsOps; }

            @SuppressWarnings("unchecked")
            public List<BpmPorts.Written> apply(String action, String table, String pk, Map<String, Object> proposal, List<Map<String, Object>> ops, String opsKind, BpmEngine.Actor actor) throws Exception {
                if (fail) throw new IllegalStateException("falha do banco");
                Map<String, Object> w = new LinkedHashMap<>();
                w.put("action", action);
                w.put("table", table);
                w.put("pk", pk);
                w.put("proposal", proposal);
                w.put("ops", ops);
                w.put("opsKind", opsKind);
                writes.add(w);
                List<Map<String, Object>> rows = db.tables.computeIfAbsent(table, k -> new ArrayList<>());
                List<BpmPorts.Written> out = new ArrayList<>();
                if ("create".equals(action)) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("id", 100 + rows.size());
                    row.putAll(plain(proposal));
                    rows.add(row);
                    out.add(new BpmPorts.Written("insert", table, new LinkedHashMap<>(row), null));
                    return out;
                }
                Map<String, Object> target = null;
                for (Map<String, Object> r : rows) if (String.valueOf(r.get("id")).equals(pk)) { target = r; break; }
                if (target == null) throw new IllegalStateException("registro não encontrado");
                Map<String, Object> oldRow = new LinkedHashMap<>(target);
                if ("delete".equals(action)) {
                    rows.remove(target);
                    out.add(new BpmPorts.Written("delete", table, oldRow, oldRow));
                    return out;
                }
                target.putAll(plain(proposal));
                out.add(new BpmPorts.Written("update", table, new LinkedHashMap<>(target), oldRow));
                return out;
            }
        };
    }

    /** Só as colunas simples da proposta (sem as marcas `_...` nem objetos). */
    static Map<String, Object> plain(Map<String, Object> o) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (o == null) return out;
        for (Map.Entry<String, Object> e : o.entrySet()) {
            Object v = e.getValue();
            if (!e.getKey().startsWith("_") && !(v instanceof Map) && !(v instanceof List)) out.put(e.getKey(), v);
        }
        return out;
    }

    static boolean isApprovalSql(String sql) {
        return sql.contains("mb_approval_") || sql.contains("mb_bpm_");
    }

    @SuppressWarnings("unchecked")
    static List<String> run(JsonNode fx, JsonNode sc) throws Exception {
        Db db = new Db(sc.get("dialect").asText());
        if (sc.has("tables")) {
            java.util.Iterator<Map.Entry<String, JsonNode>> ti = sc.get("tables").properties().iterator();
            while (ti.hasNext()) {
                Map.Entry<String, JsonNode> te = ti.next();
                List<Map<String, Object>> rows = new ArrayList<>();
                for (JsonNode r : te.getValue()) rows.add(new LinkedHashMap<String, Object>(M.convertValue(r, Map.class)));
                db.tables.put(te.getKey(), rows);
            }
        }
        List<JsonNode> mails = new ArrayList<>();
        List<Map<String, Object>> runs = new ArrayList<>();
        JsonNode models = fx.get("models");

        BpmPorts ports = new BpmPorts();
        ports.verbose = false;
        ports.db = db;
        ports.models = new BpmPorts.Models() {
            public String tableOf(String id) { return models.has(id) ? models.get(id).asText() : null; }
            public boolean isKnownTable(String t) {
                for (JsonNode v : models) if (v.asText().equals(t)) return true;
                return false;
            }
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
        final String recipients = fx.get("recipients").asText();
        final JsonNode fixtureUsers = fx.get("users");
        ports.recipients = new BpmPorts.Recipients() {
            public String resolveSystem(JsonNode nodeData) { return recipients; }
            public List<String> resolveIds(JsonNode nodeData) {
                List<String> out = new ArrayList<>();
                JsonNode gm = fx.get("groupMembers");
                JsonNode sel = nodeData == null ? null : nodeData.get("emailGroupsUsers");
                if (sel != null) {
                    Iterator<Map.Entry<String, JsonNode>> it = sel.properties().iterator();
                    while (it.hasNext()) {
                        Map.Entry<String, JsonNode> e = it.next();
                        if (e.getValue().isArray()) { for (JsonNode u : e.getValue()) out.add(u.asText()); }
                        else if ("all".equals(e.getValue().asText()) && gm != null && gm.has(e.getKey())) { for (JsonNode u : gm.get(e.getKey())) out.add(u.asText()); }
                    }
                }
                return out;
            }
            public List<Map<String, Object>> listUsers() {
                List<Map<String, Object>> out = new ArrayList<>();
                if (fixtureUsers != null) for (JsonNode u : fixtureUsers) out.add(new LinkedHashMap<String, Object>(M.convertValue(u, Map.class)));
                return out;
            }
        };
        ports.runs = runs::add;
        ports.approvals = true;
        final List<Map<String, Object>> writes = new ArrayList<>();
        if (sc.has("writer")) ports.writer = fakeWriter(sc.get("writer"), db, writes);

        BpmEngine engine = new BpmEngine(ports);
        List<BpmEngine.Flow> flows = new ArrayList<>();
        flows.add(new BpmEngine.Flow("f1", "Fluxo", fx.get("flows").get(sc.get("flow").asText())));
        if (sc.has("flowsExtra")) {
            int n = 2;
            for (JsonNode extra : sc.get("flowsExtra")) flows.add(new BpmEngine.Flow("f" + (n++), "Fluxo " + (n - 1), fx.get("flows").get(extra.asText())));
        }
        engine.setWorkflows(flows);

        List<String> failures = new ArrayList<>();
        int i = 0;
        for (JsonNode step : sc.get("steps")) {
            i++;
            String op = step.get("op").asText();
            String label = "passo " + i + " (" + op + ")";
            int mailsBefore = mails.size();
            int queriesBefore = db.queries.size();
            JsonNode result = null;
            String error = null;
            BpmEngine.Actor actor = null;
            if (step.has("actor")) {
                JsonNode a = fx.get("actors").get(step.get("actor").asText());
                List<String> roles = new ArrayList<>();
                for (JsonNode r : a.get("roles")) roles.add(r.asText());
                actor = new BpmEngine.Actor(a.get("id").asText(), null, a.get("name").asText(), roles);
            }
            String taskId = step.has("task") && step.get("task").asInt() < db.tasks.size() ? String.valueOf(db.tasks.get(step.get("task").asInt()).get("id")) : null;
            try {
                if (op.equals("event")) {
                    engine.processEvent(step.get("table").asText(), step.get("type").asText(), M.convertValue(step.get("row"), Map.class), null, actor);
                } else if (op.equals("list")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    if (step.has("taskId")) d.put("taskId", String.valueOf(db.tasks.get(step.get("taskId").asInt()).get("id")));
                    if (step.has("view")) d.put("view", step.get("view").asText());
                    if (step.has("countOnly")) d.put("countOnly", step.get("countOnly").asBoolean());
                    result = M.valueToTree(engine.approvalOp("approval_list", d, actor));
                } else if (op.equals("overview")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    if (step.has("countOnly")) d.put("countOnly", step.get("countOnly").asBoolean());
                    result = M.valueToTree(engine.approvalOp("approval_overview", d, actor));
                } else if (op.equals("decide")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("taskId", taskId);
                    d.put("decision", step.get("decision").asText());
                    if (step.has("comment")) d.put("comment", step.get("comment").asText());
                    if (step.has("confirm")) d.put("confirmConflict", step.get("confirm").asBoolean());
                    result = M.valueToTree(engine.approvalOp("approval_decide", d, actor));
                } else if (op.equals("cancel")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("taskId", taskId);
                    result = M.valueToTree(engine.approvalOp("approval_cancel", d, actor));
                } else if (op.equals("history")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("table", step.get("table").asText());
                    d.put("pk", step.get("pk").asText());
                    result = M.valueToTree(engine.approvalOp("approval_history", d, null));
                } else if (op.equals("sync")) {
                    final BpmEngine.Actor syncActor = actor;
                    final JsonNode syncStep = step;
                    java.util.concurrent.Callable<BpmEngine.SyncResult> runSync = () -> engine.processSyncEvent(syncStep.get("table").asText(), syncStep.get("type").asText(), M.convertValue(syncStep.get("row"), Map.class), syncStep.has("oldRow") ? M.convertValue(syncStep.get("oldRow"), Map.class) : null, syncActor);
                    BpmEngine.SyncResult sr = step.has("skipBefore") && step.get("skipBefore").asBoolean() ? engine.runSkipBefore(runSync) : runSync.call();
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("success", sr.success);
                    m.put("data", sr.data);
                    m.put("message", sr.message);
                    m.put("error", sr.error);
                    if (sr.held != null) m.put("held", sr.held);
                    result = M.valueToTree(m);
                } else if (op.equals("delegate")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("taskId", taskId);
                    d.put("to", step.get("to").asText());
                    if (step.has("comment")) d.put("comment", step.get("comment").asText());
                    result = M.valueToTree(engine.approvalOp("approval_delegate", d, actor));
                } else if (op.equals("metrics")) {
                    Map<String, Object> md = new LinkedHashMap<>();
                    md.put("metrics", true);
                    result = M.valueToTree(engine.approvalOp("approval_overview", md, actor));
                } else if (op.equals("users")) {
                    result = M.valueToTree(engine.approvalOp("approval_users", new LinkedHashMap<>(), actor));
                } else if (op.equals("attach")) {
                    List<Map<String, Object>> aops = new ArrayList<>();
                    for (JsonNode o : step.get("ops")) aops.add(M.convertValue(o, Map.class));
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("ok", engine.attachHeldOps(taskId, aops));
                    result = M.valueToTree(m);
                } else if (op.equals("parentLock")) {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("message", engine.parentLockMessage(step.get("table").asText(), M.convertValue(step.get("pk"), Object.class)));
                    result = M.valueToTree(m);
                } else if (op.equals("intercept")) {
                    Map<String, Object> got = engine.interceptWrite(step.get("table").asText(), step.get("action").asText(), step.has("pk") ? M.convertValue(step.get("pk"), Object.class) : null,
                        step.has("data") ? M.convertValue(step.get("data"), Map.class) : null, null, null, actor);
                    result = got == null ? null : M.valueToTree(got);
                } else if (op.equals("write")) {
                    engine.assertWriteAllowed(step.get("table").asText(), step.has("data") ? M.convertValue(step.get("data"), Map.class) : new LinkedHashMap<>(), step.get("id").asText());
                } else if (op.equals("locks")) {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("table", step.get("table").asText());
                    if (step.has("pk")) d.put("pk", step.get("pk").asText());
                    result = M.valueToTree(engine.approvalOp("approval_locks", d, actor));
                } else if (op.equals("setRow")) {
                    for (Map<String, Object> r : db.tables.getOrDefault(step.get("table").asText(), new ArrayList<>())) {
                        if (String.valueOf(r.get("id")).equals(step.get("id").asText())) r.putAll(M.convertValue(step.get("set"), Map.class));
                    }
                } else if (op.equals("setTask")) {
                    Map<String, Object> t = db.tasks.get(step.get("task").asInt());
                    Map<String, Object> merged = t.get("ctx") == null ? new LinkedHashMap<>() : new LinkedHashMap<>(M.readValue(String.valueOf(t.get("ctx")), Map.class));
                    merged.putAll(M.convertValue(step.get("ctx"), Map.class));
                    t.put("ctx", M.writeValueAsString(merged));
                } else if (op.equals("deadlineCalc")) {
                    Map<String, Object> r = new LinkedHashMap<>();
                    r.put("deadlineAt", engine.approvalDeadlineAt(step.get("data"), java.time.Instant.parse(step.get("now").asText())));
                    result = M.valueToTree(r);
                } else if (op.equals("sweep")) {
                    int sent = engine.sweepApprovalReminders(new Date(System.currentTimeMillis() + (long) (step.get("nowPlusHours").asDouble() * 3600 * 1000)));
                    Map<String, Object> r = new LinkedHashMap<>();
                    r.put("sent", sent);
                    result = M.valueToTree(r);
                }
            } catch (Exception e) {
                error = e.getMessage();
            }
            JsonNode ex = step.has("expect") ? step.get("expect") : M.createObjectNode();
            if (ex.has("error")) { if (!ex.get("error").asText().equals(error)) failures.add(label + ": erro esperado \"" + ex.get("error").asText() + "\" e veio \"" + error + "\""); }
            else if (error != null) failures.add(label + ": erro inesperado: " + error);
            if (ex.has("writes") && !subset(ex.get("writes"), M.valueToTree(writes))) failures.add(label + ": gravações " + M.valueToTree(writes) + " em vez de " + ex.get("writes"));
            if (ex.has("result") && ex.get("result").isNull()) { if (result != null) failures.add(label + ": resultado esperado vazio e veio " + result); }
            else if (ex.has("result") && !subset(ex.get("result"), result == null ? NullNode.getInstance() : result)) failures.add(label + ": resultado esperado " + ex.get("result") + " e veio " + result);
            if (ex.has("sync") && !subset(ex.get("sync"), result == null ? NullNode.getInstance() : result)) failures.add(label + ": sync esperado " + ex.get("sync") + " e veio " + result);
            if (ex.has("tableRows")) {
                Iterator<Map.Entry<String, JsonNode>> tr = ex.get("tableRows").properties().iterator();
                while (tr.hasNext()) {
                    Map.Entry<String, JsonNode> e = tr.next();
                    JsonNode got = M.valueToTree(db.tables.getOrDefault(e.getKey(), new ArrayList<>()));
                    if (!subset(e.getValue(), got)) failures.add(label + ": tabela " + e.getKey() + " " + got + " em vez de " + e.getValue());
                }
            }
            if (ex.has("sent") && (result == null || result.path("sent").asInt(-1) != ex.get("sent").asInt())) failures.add(label + ": lembretes " + result + " em vez de " + ex.get("sent"));
            if (ex.has("count") && (result == null || result.path("count").asInt(-1) != ex.get("count").asInt())) failures.add(label + ": contagem " + result + " em vez de " + ex.get("count"));
            if (ex.has("titles")) {
                List<String> got = new ArrayList<>();
                if (result != null && result.has("tasks")) for (JsonNode t : result.get("tasks")) got.add(t.path("title").asText());
                List<String> want = new ArrayList<>();
                for (JsonNode t : ex.get("titles")) want.add(t.asText());
                if (!got.equals(want)) failures.add(label + ": títulos " + got + " em vez de " + want);
            }
            if (ex.has("events") && step.get("op").asText().equals("history")) {
                List<String> got = new ArrayList<>();
                if (result != null) for (JsonNode e : result.path("events")) got.add(e.path("event").asText());
                List<String> want = new ArrayList<>();
                for (JsonNode e : ex.get("events")) want.add(e.asText());
                if (!got.equals(want)) failures.add(label + ": histórico " + got + " em vez de " + want);
            } else if (ex.has("events")) {
                List<String> got = new ArrayList<>();
                for (Map<String, Object> h : db.history) got.add(String.valueOf(h.get("event")));
                List<String> want = new ArrayList<>();
                for (JsonNode e : ex.get("events")) want.add(e.asText());
                if (!got.equals(want)) failures.add(label + ": histórico " + got + " em vez de " + want);
            }
            if (ex.has("tasks")) {
                JsonNode want = ex.get("tasks");
                if (db.tasks.size() != want.size()) failures.add(label + ": " + db.tasks.size() + " tarefa(s) em vez de " + want.size());
                else for (int ti = 0; ti < want.size(); ti++) {
                    Iterator<Map.Entry<String, JsonNode>> it = want.get(ti).properties().iterator();
                    while (it.hasNext()) {
                        Map.Entry<String, JsonNode> e = it.next();
                        Object got = db.tasks.get(ti).get(e.getKey());
                        if (e.getKey().equals("ctx")) {
                            JsonNode g = got == null ? NullNode.getInstance() : M.readTree(String.valueOf(got));
                            if (!subset(e.getValue(), g)) failures.add(label + ": tarefa " + ti + " ctx: " + g + " em vez de " + e.getValue());
                        } else if (e.getValue().isObject() || e.getValue().isArray()) {
                            JsonNode g = got == null ? NullNode.getInstance() : M.readTree(String.valueOf(got));
                            if (!same(e.getValue(), g)) failures.add(label + ": tarefa " + ti + " " + e.getKey() + ": " + g + " em vez de " + e.getValue());
                        } else if (!e.getValue().asText().equals(String.valueOf(got))) {
                            failures.add(label + ": tarefa " + ti + " " + e.getKey() + ": " + got + " em vez de " + e.getValue().asText());
                        }
                    }
                }
            }
            if (ex.has("mails")) {
                List<JsonNode> got = mails.subList(mailsBefore, mails.size());
                JsonNode want = ex.get("mails");
                if (got.size() != want.size()) failures.add(label + ": " + got.size() + " e-mail(s) em vez de " + want.size());
                else for (int mi = 0; mi < want.size(); mi++) {
                    JsonNode w = want.get(mi);
                    if (w.has("to") && !w.get("to").asText().equals(got.get(mi).path("to").asText())) failures.add(label + ": e-mail " + mi + " para " + got.get(mi).path("to").asText());
                    if (w.has("template") && !w.get("template").asText().equals(got.get(mi).path("template").asText())) failures.add(label + ": e-mail " + mi + " com modelo " + got.get(mi).path("template").asText());
                    if (w.has("bodyHas")) for (JsonNode frag : w.get("bodyHas")) if (!got.get(mi).path("body").asText().contains(frag.asText())) failures.add(label + ": e-mail " + mi + " sem o trecho \"" + frag.asText() + "\"");
                    if (w.has("subjectStarts") && !got.get(mi).path("subject").asText().startsWith(w.get("subjectStarts").asText())) failures.add(label + ": e-mail " + mi + " com assunto " + got.get(mi).path("subject").asText());
                }
            }
            if (ex.has("queries")) {
                List<JsonNode> got = new ArrayList<>();
                for (int qi = queriesBefore; qi < db.queries.size(); qi++) {
                    String sql = db.sqls.get(qi);
                    if (!isApprovalSql(sql) && !sql.startsWith("SELECT * FROM \"")) got.add(db.queries.get(qi));
                }
                if (!same(ex.get("queries"), M.valueToTree(got))) failures.add(label + ": consultas " + got + " em vez de " + ex.get("queries"));
            }
            if (ex.has("sqlHas")) for (JsonNode s : ex.get("sqlHas")) if (!db.sqls.contains(s.asText())) failures.add(label + ": faltou o SQL: " + s.asText());
            if (ex.has("runStatus")) {
                String last = runs.isEmpty() ? null : String.valueOf(runs.get(runs.size() - 1).get("status"));
                if (!ex.get("runStatus").asText().equals(last)) failures.add(label + ": execução " + last + " em vez de " + ex.get("runStatus").asText());
            }
        }
        return failures;
    }

    static boolean same(JsonNode a, JsonNode b) {
        if (a.isNumber() && b.isNumber()) return a.decimalValue().compareTo(b.decimalValue()) == 0;
        if (a.isArray() && b.isArray()) {
            if (a.size() != b.size()) return false;
            for (int i = 0; i < a.size(); i++) if (!same(a.get(i), b.get(i))) return false;
            return true;
        }
        if (a.isObject() && b.isObject()) {
            if (a.size() != b.size()) return false;
            Iterator<String> it = a.fieldNames();
            while (it.hasNext()) {
                String k = it.next();
                if (!b.has(k) || !same(a.get(k), b.get(k))) return false;
            }
            return true;
        }
        return a.equals(b);
    }

    /** Tudo o que está em `want` tem de estar em `got`; listas têm o mesmo tamanho e cada elemento vale por inclusão. */
    static boolean subset(JsonNode want, JsonNode got) {
        if (want.isArray()) {
            if (!got.isArray() || got.size() != want.size()) return false;
            for (int i = 0; i < want.size(); i++) if (!subset(want.get(i), got.get(i))) return false;
            return true;
        }
        if (want.isObject()) {
            if (!got.isObject()) return false;
            Iterator<String> it = want.fieldNames();
            while (it.hasNext()) {
                String k = it.next();
                JsonNode g = got.get(k);
                if (g == null) g = NullNode.getInstance();
                if (!subset(want.get(k), g)) return false;
            }
            return true;
        }
        return same(want, got);
    }
}
