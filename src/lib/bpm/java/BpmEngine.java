package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Motor de automações (BPM) em Java: porte de cli/bpmCore.js. O comportamento é o mesmo e é conferido pelas MESMAS fixtures de conformidade
 * (src/lib/bpm/conformance/fixtures.json), que rodam nos dois motores.
 *
 * Suportado: gatilhos de criar/editar/excluir (depois e "antes de"), agendado, webhook de entrada e botão; condições (grupos E/OU, De/Para,
 * valor anterior, contém, vazio); ações de atualizar, inserir, excluir, webhook de saída e e-mail (destinatário personalizado, tabela dinâmica
 * com várias origens, usuários do sistema pelo adaptador); bloco Resposta/Bloqueio; mensagens de sucesso; variáveis {{tabela.campo}},
 * {{sistema.*}}, {{usuario.*}}, {{webhook.*}}.
 * Fora desta versão (o selo "Vai no app exportado" avisa): Consultar dados e anexos, Download e Aguardar aprovação.
 *
 * Os registros são Map; os valores seguem o JavaScript onde isso importa (texto de número, igualdade, "undefined").
 */
public class BpmEngine {

    public static final int MAX_STEPS = 100;
    public static final int WEBHOOK_TIMEOUT_MS = 10000;

    /** "Não existe": o campo ausente do registro (diferente de nulo), como o undefined do JavaScript. */
    static final Object UNDEF = new Object() {
        @Override public String toString() { return "undefined"; }
    };

    private static final Pattern VAR = Pattern.compile("\\{\\{([^}]+)\\}\\}");

    public static class Flow {
        public final String id;
        public final String name;
        public final JsonNode data;
        public Flow(String id, String name, JsonNode data) {
            this.id = id;
            this.name = name;
            this.data = data;
        }
    }

    public static class UserMessage {
        public final String text;
        public final String type;
        public UserMessage(String text, String type) {
            this.text = text;
            this.type = type;
        }
    }

    /** Quem agiu (vem da sessão do app, nunca do navegador). */
    public static class Actor {
        public final String id;
        public final String email;
        public final String name;
        public final List<String> roles;
        public Actor(String id, String email, String name, List<String> roles) {
            this.id = id;
            this.email = email;
            this.name = name;
            this.roles = roles == null ? new ArrayList<>() : roles;
        }
    }

    public static class SyncResult {
        public boolean success = true;
        public Map<String, Object> data = new LinkedHashMap<>();
        public String message;
        public String error;
        public int steps;
        public boolean loop;
    }

    /** Resultado de percorrer o fluxo. */
    private static class Walk {
        int steps;
        boolean loop;
        Map<String, Object> details = new LinkedHashMap<>();
    }

    private static class RunCtx {
        final List<String> issues = new ArrayList<>();
        final List<UserMessage> messages = new ArrayList<>();
        Flow flow;
        boolean waiting;
    }

    protected final BpmPorts ports;
    protected final ObjectMapper mapper = new ObjectMapper();
    protected final ThreadLocal<RunCtx> runCtx = new ThreadLocal<>();
    protected final ThreadLocal<Actor> actorCtx = new ThreadLocal<>();
    protected final ThreadLocal<Map<String, Object>> oldRowCtx = new ThreadLocal<>();
    protected volatile List<Flow> workflows = new ArrayList<>();
    private final List<BpmPorts.Job> scheduledJobs = new ArrayList<>();

    public BpmEngine(BpmPorts ports) {
        if (ports == null || ports.db == null) throw new IllegalArgumentException("BpmEngine: a porta db é obrigatória.");
        if (ports.models == null) throw new IllegalArgumentException("BpmEngine: a porta models é obrigatória.");
        this.ports = ports;
    }

    // ───────────────────────── utilidades ─────────────────────────

    private void info(String m) { if (ports.log != null) ports.log.info(m); }
    private void warn(String m) { if (ports.log != null) ports.log.warn(m); }
    private void error(String m) { if (ports.log != null) ports.log.error(m); }
    private void debug(String m) { if (ports.log != null) ports.log.debug(m); }

    protected String dialect() { return ports.db.dialect(); }
    protected boolean oracle() { return "oracle".equals(dialect()); }

    /** Os dados de um registro só vão para o log no modo detalhado. */
    protected String show(Object value) {
        if (!ports.verbose) return "[omitido]";
        try { return mapper.writeValueAsString(value); } catch (Exception e) { return "[ilegível]"; }
    }

    /** Anota uma falha que não interrompe o fluxo (webhook, e-mail): a execução termina, mas é reportada como erro. */
    protected void noteIssue(String message) {
        RunCtx ctx = runCtx.get();
        if (ctx != null && ctx.issues.size() < 5) ctx.issues.add(message.length() > 400 ? message.substring(0, 400) : message);
    }

    /** Nome de campo/coluna vindo do fluxo: só letras, números e _ (o resto é descartado). */
    static String safeIdent(Object name) {
        return name == null ? "" : String.valueOf(name).replaceAll("[^a-zA-Z0-9_]", "");
    }

    static String str(JsonNode n, String field) {
        JsonNode v = n == null ? null : n.get(field);
        return v == null || v.isNull() ? null : v.asText();
    }

    static JsonNode arr(JsonNode n, String field) {
        JsonNode v = n == null ? null : n.get(field);
        return v != null && v.isArray() ? v : null;
    }

    /** triggerType como lista em MAIÚSCULAS (texto solto ou lista). */
    static List<String> toList(JsonNode raw) {
        List<String> out = new ArrayList<>();
        if (raw == null || raw.isNull()) return out;
        if (raw.isArray()) { for (JsonNode x : raw) out.add(x.asText().toUpperCase(Locale.ROOT)); }
        else if (raw.isTextual()) out.add(raw.asText().toUpperCase(Locale.ROOT));
        return out;
    }

    // ── valores como no JavaScript ──

    static boolean isJsNumber(Object v) {
        return v instanceof Integer || v instanceof Long || v instanceof Short || v instanceof Byte || v instanceof Double || v instanceof Float;
    }

    static boolean isDate(Object v) {
        return v instanceof Date || v instanceof LocalDate || v instanceof LocalDateTime || v instanceof OffsetDateTime;
    }

    static String jsDouble(double d) {
        if (Double.isNaN(d)) return "NaN";
        if (Double.isInfinite(d)) return d > 0 ? "Infinity" : "-Infinity";
        if (d == Math.rint(d) && Math.abs(d) < 1e15) return Long.toString((long) d);
        return BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
    }

    /** String(valor) do JavaScript. */
    static String jsString(Object v) {
        if (v == UNDEF) return "undefined";
        if (v == null) return "null";
        if (v instanceof String) return (String) v;
        if (v instanceof Boolean) return v.toString();
        if (v instanceof Double || v instanceof Float) return jsDouble(((Number) v).doubleValue());
        if (v instanceof BigDecimal) return ((BigDecimal) v).toPlainString();
        if (v instanceof BigInteger || v instanceof Integer || v instanceof Long || v instanceof Short || v instanceof Byte) return v.toString();
        if (v instanceof JsonNode) return ((JsonNode) v).isTextual() ? ((JsonNode) v).asText() : v.toString();
        if (v instanceof Map) return "[object Object]";
        return v.toString();
    }

    private static final Pattern NUM = Pattern.compile("^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?$");

    /** Number(valor) do JavaScript (NaN quando não é número). */
    static double jsNumber(Object v) {
        if (v == UNDEF) return Double.NaN;
        if (v == null) return 0;
        if (v instanceof Boolean) return ((Boolean) v) ? 1 : 0;
        if (v instanceof Number) return ((Number) v).doubleValue();
        if (v instanceof String) {
            String t = ((String) v).trim();
            if (t.isEmpty()) return 0;
            if (t.equals("Infinity") || t.equals("+Infinity")) return Double.POSITIVE_INFINITY;
            if (t.equals("-Infinity")) return Double.NEGATIVE_INFINITY;
            if (!NUM.matcher(t).matches()) return Double.NaN;
            try { return Double.parseDouble(t); } catch (NumberFormatException e) { return Double.NaN; }
        }
        return Double.NaN;
    }

    /** JsonNode → valor Java com a mesma leitura do JavaScript (inteiro, decimal, texto, booleano, nulo; ausente = UNDEF). */
    static Object fromJson(JsonNode n) {
        if (n == null || n.isMissingNode()) return UNDEF;
        if (n.isNull()) return null;
        if (n.isTextual()) return n.asText();
        if (n.isBoolean()) return n.asBoolean();
        if (n.isIntegralNumber()) return n.asLong();
        if (n.isNumber()) return n.asDouble();
        return n.toString();
    }

    private static String pad(int n) { return n < 10 ? "0" + n : String.valueOf(n); }

    /** Data para gente: dd/MM/aaaa (com HH:mm se tiver hora). */
    static String humanDate(Object v) {
        LocalDateTime t;
        if (v instanceof LocalDateTime) t = (LocalDateTime) v;
        else if (v instanceof LocalDate) t = ((LocalDate) v).atStartOfDay();
        else if (v instanceof OffsetDateTime) t = ((OffsetDateTime) v).atZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime();
        else if (v instanceof java.sql.Date) t = ((java.sql.Date) v).toLocalDate().atStartOfDay();
        else t = LocalDateTime.ofInstant(((Date) v).toInstant(), ZoneId.systemDefault());
        String date = pad(t.getDayOfMonth()) + "/" + pad(t.getMonthValue()) + "/" + t.getYear();
        return t.getHour() != 0 || t.getMinute() != 0 || t.getSecond() != 0 ? date + " " + pad(t.getHour()) + ":" + pad(t.getMinute()) : date;
    }

    /** Valor de um campo do registro, sem depender da caixa do nome (o Oracle devolve MAIÚSCULAS). UNDEF se não existe. */
    static Object rowField(Map<String, Object> row, String name) {
        if (row == null || name == null || name.isEmpty()) return UNDEF;
        if (row.containsKey(name)) return row.get(name);
        for (Map.Entry<String, Object> e : row.entrySet()) {
            if (e.getKey().equalsIgnoreCase(name)) return e.getValue();
        }
        return UNDEF;
    }

    static boolean sameName(String a, String b) {
        return a != null && b != null && a.equalsIgnoreCase(b);
    }

    /** Igualdade tolerante entre o valor do banco e o digitado no Studio ("5" e 5.00 são iguais; vazio e nulo também). */
    static boolean sameValue(Object a, Object b) {
        String x = norm(a), y = norm(b);
        if (x.equals(y)) return true;
        if (!x.isEmpty() && !y.isEmpty()) {
            double nx = jsNumber(x), ny = jsNumber(y);
            if (!Double.isNaN(nx) && !Double.isNaN(ny) && !Double.isInfinite(nx) && !Double.isInfinite(ny)) return nx == ny;
        }
        return false;
    }

    private static String norm(Object v) {
        if (v == null || v == UNDEF) return "";
        if (isDate(v)) return humanDate(v);
        return jsString(v).trim();
    }

    /** Corpo de mensagem (HTML do editor) → texto simples para o aviso na tela. */
    static String htmlToText(String html) {
        String s = html == null ? "" : html;
        s = s.replaceAll("(?i)<\\s*br\\s*/?>", "\n");
        s = s.replaceAll("(?i)</\\s*(p|div|li|tr|h[1-6])\\s*>", "\n");
        s = s.replaceAll("(?i)</\\s*t[dh]\\s*>", " | ");
        s = s.replaceAll("<[^>]*>", "");
        s = s.replaceAll(" \\| *\n", "\n");
        s = s.replaceAll("(?i)&nbsp;", " ").replaceAll("(?i)&amp;", "&").replaceAll("(?i)&lt;", "<").replaceAll("(?i)&gt;", ">").replaceAll("(?i)&quot;", "\"").replace("&#39;", "'");
        s = s.replaceAll("[ \t]+", " ").replaceAll(" *\n *", "\n").replaceAll("\n{3,}", "\n\n");
        return s.trim();
    }

    // ───────────────────────── fluxos e agendamento ─────────────────────────

    /** Troca a lista de fluxos ativos e refaz os agendamentos. */
    public synchronized void setWorkflows(List<Flow> list) {
        this.workflows = list == null ? new ArrayList<>() : new ArrayList<>(list);
        clearScheduledJobs();
        initScheduledJobs();
    }

    public synchronized void clearScheduledJobs() {
        for (BpmPorts.Job job : scheduledJobs) {
            if (job != null) job.stop();
        }
        scheduledJobs.clear();
    }

    /** Cron de um agendamento "A cada N minutos/horas/dias" (vazio se a configuração for inválida). */
    static String intervalCron(JsonNode sched) {
        double raw = jsNumber(fromJson(sched == null ? null : sched.get("every")));
        if (Double.isNaN(raw) || Double.isInfinite(raw)) return "";
        long n = (long) Math.floor(raw);
        if (n < 1) return "";
        String unit = str(sched, "unit");
        if ("minutes".equals(unit)) return n <= 59 ? "*/" + n + " * * * *" : "";
        if ("hours".equals(unit)) return n <= 23 ? "0 */" + n + " * * *" : "";
        if ("days".equals(unit)) {
            if (n > 30) return "";
            String time = str(sched, "time");
            String[] hm = (time == null || time.isEmpty() ? "00:00" : time).split(":");
            long h = hm.length > 0 ? (long) jsNumberOr0(hm[0]) : 0;
            long m = hm.length > 1 ? (long) jsNumberOr0(hm[1]) : 0;
            return m + " " + h + " */" + n + " * *";
        }
        return "";
    }

    private static double jsNumberOr0(String s) {
        double d = jsNumber(s);
        return Double.isNaN(d) ? 0 : d;
    }

    private void initScheduledJobs() {
        int count = 0;
        for (Flow flow : workflows) {
            JsonNode nodes = arr(flow.data, "nodes");
            if (nodes == null) continue;
            for (JsonNode node : nodes) {
                if (!"trigger".equals(str(node, "type"))) continue;
                JsonNode data = node.path("data");
                if (!toList(data.get("triggerType")).contains("SCHEDULED")) continue;
                JsonNode schedules = arr(data, "triggerSchedules");
                if (schedules == null) continue;
                for (JsonNode sched : schedules) {
                    String cron = "";
                    boolean runOnce = false;
                    String type = str(sched, "type");
                    if ("recurring".equals(type)) {
                        JsonNode days = arr(sched, "days");
                        String d = "*";
                        if (days != null && days.size() > 0) {
                            List<String> ds = new ArrayList<>();
                            for (JsonNode x : days) ds.add(x.asText());
                            d = String.join(",", ds);
                        }
                        String time = str(sched, "time");
                        String[] hm = (time == null || time.isEmpty() ? "00:00" : time).split(":");
                        String hour = hm.length > 0 && !hm[0].isEmpty() ? hm[0] : "0";
                        String min = hm.length > 1 && !hm[1].isEmpty() ? hm[1] : "0";
                        cron = min + " " + hour + " * * " + d;
                    } else if ("interval".equals(type)) {
                        cron = intervalCron(sched);
                        if (cron.isEmpty()) warn("[BPM] Fluxo \"" + flow.name + "\": o agendamento \"A cada\" está inválido (informe um número e a unidade): ignorado.");
                    } else if ("once".equals(type)) {
                        LocalDateTime dt = parseLocalDateTime(str(sched, "dateTime"));
                        if (dt == null) warn("[BPM] Fluxo \"" + flow.name + "\": o agendamento \"Apenas uma vez\" está sem data e hora específicas: ignorado. Informe a data e a hora.");
                        else if (!dt.isAfter(LocalDateTime.now())) warn("[BPM] Fluxo \"" + flow.name + "\": o agendamento \"Apenas uma vez\" (" + str(sched, "dateTime") + ") já passou: ignorado.");
                        else {
                            cron = dt.getMinute() + " " + dt.getHour() + " " + dt.getDayOfMonth() + " " + dt.getMonthValue() + " *";
                            runOnce = true;
                        }
                    }
                    if (cron.isEmpty()) continue;
                    if (ports.scheduler == null) {
                        warn("[BPM] Fluxo \"" + flow.name + "\" tem agendamento, mas este ambiente não tem agendador: ignorado.");
                        continue;
                    }
                    final boolean once = runOnce;
                    final JsonNode trig = node;
                    final BpmPorts.Job[] holder = new BpmPorts.Job[1];
                    holder[0] = ports.scheduler.schedule(cron, () -> {
                        // "Apenas uma vez" é uma vez só: o cron de data fixa repetiria no mesmo dia do ano seguinte
                        if (once && holder[0] != null) holder[0].stop();
                        info("[BPM] Agendamento disparado para o fluxo \"" + flow.name + "\"!");
                        String table = getModelTable(str(trig.path("data"), "triggerModelId"));
                        try {
                            runFlow(flow, trig, table == null ? "global" : table, new LinkedHashMap<>(), "agendamento");
                        } catch (Exception e) {
                            error("[BPM] Erro no agendamento do fluxo \"" + flow.name + "\": " + e.getMessage());
                        }
                    });
                    scheduledJobs.add(holder[0]);
                    count++;
                }
            }
        }
        if (count > 0) info("[BPM] " + count + " gatilho(s) agendado(s) configurado(s) com sucesso.");
    }

    private static LocalDateTime parseLocalDateTime(String s) {
        if (s == null || s.isEmpty()) return null;
        try { return LocalDateTime.parse(s.length() == 16 ? s + ":00" : s); } catch (Exception e) { /* tenta com fuso */ }
        try { return OffsetDateTime.parse(s).atZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime(); } catch (Exception e) { return null; }
    }

    protected String getModelTable(String modelId) {
        if (modelId == null || modelId.isEmpty()) return null;
        String table = ports.models.tableOf(modelId);
        debug("[BPM-DEBUG] getModelTable chamou com modelId=" + modelId + ". Encontrado=" + (table != null));
        return table;
    }

    // ───────────────────────── gatilhos ─────────────────────────

    /** "Restringir a um campo" (De/Para) do gatilho de edição: o campo precisa ter mudado e, se informados, o anterior (De) e o novo (Para) conferem. */
    boolean fieldChangeMatches(JsonNode triggerNode, String actionType, Map<String, Object> newRow, Map<String, Object> oldRow) {
        JsonNode d = triggerNode.path("data");
        if (!truthy(d.get("triggerSpecificField")) || str(d, "triggerField") == null || str(d, "triggerField").isEmpty()) return true;
        if (!actionType.toUpperCase(Locale.ROOT).contains("UPDATE")) return true; // só vale para edição
        String field = str(d, "triggerField");
        if (oldRow == null || oldRow.isEmpty()) {
            warn("[BPM] Gatilho restrito ao campo \"" + field + "\", mas o valor anterior do registro não está disponível: não disparado.");
            return false;
        }
        Object before = rowField(oldRow, field);
        Object after = rowField(newRow, field);
        if (after == UNDEF) return false; // a edição não trouxe esse campo: ele não mudou
        if (sameValue(before, after)) return false;
        Object from = fromJson(d.get("triggerFromValue")), to = fromJson(d.get("triggerToValue"));
        if (has(from) && !sameValue(before, from)) return false;
        if (has(to) && !sameValue(after, to)) return false;
        return true;
    }

    private static boolean has(Object v) {
        return v != UNDEF && v != null && !jsString(v).trim().isEmpty();
    }

    /** Verdadeiro como no JavaScript (campo marcado no Studio). */
    private static boolean truthy(JsonNode n) {
        if (n == null || n.isNull() || n.isMissingNode()) return false;
        if (n.isBoolean()) return n.asBoolean();
        if (n.isNumber()) return n.asDouble() != 0;
        if (n.isTextual()) return !n.asText().isEmpty();
        return true;
    }

    /** Algum fluxo ativo escuta a edição desta tabela restrita a um campo, ou usa "valor anterior"? (quem grava só lê o registro anterior nesse caso) */
    public boolean needsOldRow(String tableName) {
        for (Flow flow : workflows) {
            JsonNode nodes = arr(flow.data, "nodes");
            if (nodes == null) continue;
            boolean usesOld = false;
            for (JsonNode n : nodes) {
                if (!"condition".equals(str(n, "type"))) continue;
                JsonNode groups = arr(n.path("data"), "conditionGroups");
                if (groups == null) continue;
                for (JsonNode g : groups) {
                    JsonNode rules = arr(g, "rules");
                    if (rules == null) continue;
                    for (JsonNode r : rules) if (truthy(r.get("useOld"))) usesOld = true;
                }
            }
            for (JsonNode node : nodes) {
                if (!"trigger".equals(str(node, "type"))) continue;
                JsonNode d = node.path("data");
                boolean update = false;
                for (String t : toList(d.get("triggerType"))) if (t.contains("UPDATE")) update = true;
                if (!update) continue;
                boolean restricted = truthy(d.get("triggerSpecificField")) && str(d, "triggerField") != null && !str(d, "triggerField").isEmpty();
                if ((usesOld || restricted) && tableName != null && tableName.equals(getModelTable(str(d, "triggerModelId")))) return true;
            }
        }
        return false;
    }

    // ───────────────────────── variáveis ─────────────────────────

    /** Valor de uma variável do sistema ({{sistema.*}}, {{usuario.*}}); UNDEF se não é uma delas. */
    private Object specialVariable(String table, String field, boolean human) {
        if ("sistema".equals(table)) {
            LocalDateTime now = LocalDateTime.now();
            String iso = now.getYear() + "-" + pad(now.getMonthValue()) + "-" + pad(now.getDayOfMonth());
            String br = pad(now.getDayOfMonth()) + "/" + pad(now.getMonthValue()) + "/" + now.getYear();
            String hm = pad(now.getHour()) + ":" + pad(now.getMinute());
            String hms = hm + ":" + pad(now.getSecond());
            if ("data".equals(field)) return human ? br : iso;
            if ("hora".equals(field)) return human ? hm : hms;
            if ("data_hora".equals(field)) return human ? br + " " + hm : iso + " " + hms;
            return UNDEF;
        }
        if ("usuario".equals(table)) {
            Actor actor = actorCtx.get();
            if (actor != null) {
                if ("id".equals(field) && actor.id != null && !actor.id.isEmpty()) return actor.id;
                if (("nome".equals(field) || "name".equals(field)) && actor.name != null && !actor.name.isEmpty()) return actor.name;
                if ("email".equals(field) && actor.email != null && !actor.email.isEmpty()) return actor.email;
            }
            // em texto lido por gente, sem usuário que agiu a variável conhecida sai vazia; nos demais usos fica literal
            if (human && ("id".equals(field) || "nome".equals(field) || "name".equals(field) || "email".equals(field))) return "";
        }
        return UNDEF;
    }

    protected String replaceVariables(String text, String triggerTable, Map<String, Object> triggerData) {
        return replaceVariables(text, triggerTable, triggerData, null, null, false);
    }

    /**
     * Troca {{tabela.campo}} pelos valores: da tabela do gatilho, da tabela da ação, das variáveis do sistema ou de uma tabela ligada por chave
     * estrangeira (só tabelas dos modelos do projeto). O que não é achado fica como está.
     */
    protected String replaceVariables(String text, String triggerTable, Map<String, Object> triggerData, String actionTable, Map<String, Object> actionData, boolean human) {
        if (text == null) return null;

        // 1. tabelas extras citadas no texto
        Set<String> extraTables = new java.util.LinkedHashSet<>();
        Matcher m = VAR.matcher(text);
        while (m.find()) {
            String[] parts = m.group(1).split("\\.", -1);
            if (parts.length == 2) {
                String t = parts[0];
                if (!sameName(t, triggerTable) && !sameName(t, actionTable) && !t.equals("webhook") && !t.equals("sistema") && !t.equals("usuario") && !t.equals("aprovacao")) {
                    extraTables.add(t);
                }
            }
        }

        // 2. registros das tabelas extras, pela chave estrangeira
        Map<String, Map<String, Object>> extraData = new LinkedHashMap<>();
        for (String table : extraTables) {
            if (!ports.models.isKnownTable(table)) {
                debug("[BPM-DEBUG] Tabela '" + table + "' não é um modelo do projeto: ignorada.");
                continue;
            }
            String fkName = table.matches("(?i).*s$") ? table.substring(0, table.length() - 1) + "_id" : table + "_id";
            Object fkValue = triggerData != null ? rowField(triggerData, fkName) : null;
            if (!truthyValue(fkValue)) {
                if (triggerData != null && truthyValue(rowField(triggerData, table + "_id"))) { fkName = table + "_id"; fkValue = rowField(triggerData, fkName); }
                else if (triggerData != null && truthyValue(rowField(triggerData, "id_" + table))) { fkName = "id_" + table; fkValue = rowField(triggerData, fkName); }
                else if (actionData != null && truthyValue(rowField(actionData, fkName))) { fkValue = rowField(actionData, fkName); }
                else if (actionData != null && truthyValue(rowField(actionData, table + "_id"))) { fkName = table + "_id"; fkValue = rowField(actionData, fkName); }
                else if (actionData != null && truthyValue(rowField(actionData, "id_" + table))) { fkName = "id_" + table; fkValue = rowField(actionData, fkName); }
            }
            debug("[BPM-DEBUG] Tentando resolver tabela extra '" + table + "'. Usando fkName='" + fkName + "'.");
            if (truthyValue(fkValue)) {
                try {
                    String q = oracle()
                        ? "SELECT * FROM \"" + table + "\" WHERE id = :1 FETCH FIRST 1 ROWS ONLY"
                        : "SELECT * FROM \"" + table + "\" WHERE \"id\" = $1 LIMIT 1";
                    List<Object> p = new ArrayList<>();
                    p.add(fkValue);
                    List<Map<String, Object>> rows = executeQuery(q, p);
                    if (!rows.isEmpty()) extraData.put(table, rows.get(0));
                } catch (Exception e) {
                    debug("[BPM-DEBUG] Erro ao buscar FK " + fkName + " na tabela " + table + ": " + e.getMessage());
                }
            }
        }

        // 3. substitui no texto
        Matcher mm = VAR.matcher(text);
        StringBuilder out = new StringBuilder();
        while (mm.find()) {
            String replacement = mm.group();
            String[] parts = mm.group(1).split("\\.", -1);
            if (parts.length == 2) {
                String table = parts[0], field = parts[1];
                Object v;
                if (sameName(table, triggerTable) && triggerData != null && (v = rowField(triggerData, field)) != UNDEF) replacement = out(v, human);
                else if (sameName(table, actionTable) && actionData != null && (v = rowField(actionData, field)) != UNDEF) replacement = out(v, human);
                else if ((v = specialVariable(table, field, human)) != UNDEF) replacement = jsString(v);
                else if (extraData.containsKey(table) && (v = rowField(extraData.get(table), field)) != UNDEF) replacement = out(v, human);
            }
            mm.appendReplacement(out, Matcher.quoteReplacement(replacement));
        }
        mm.appendTail(out);
        return out.toString();
    }

    private static boolean truthyValue(Object v) {
        if (v == null || v == UNDEF) return false;
        if (v instanceof Boolean) return (Boolean) v;
        if (v instanceof Number) { double d = ((Number) v).doubleValue(); return d != 0 && !Double.isNaN(d); }
        if (v instanceof String) return !((String) v).isEmpty();
        return true;
    }

    private static String out(Object v, boolean human) {
        if (human && isDate(v)) return humanDate(v);
        return jsString(v);
    }

    protected List<Map<String, Object>> executeQuery(String sql, List<Object> params) throws Exception {
        List<Map<String, Object>> rows = ports.db.query(sql, params);
        return rows == null ? new ArrayList<>() : rows;
    }

    // ───────────────────────── condições ─────────────────────────

    boolean evaluateCondition(JsonNode node, Map<String, Object> triggerData) {
        List<JsonNode> groups = new ArrayList<>();
        JsonNode all = arr(node.path("data"), "conditionGroups");
        if (all != null) {
            for (JsonNode g : all) {
                JsonNode rules = arr(g, "rules");
                if (g != null && rules != null && rules.size() > 0) groups.add(g);
            }
        }
        if (groups.isEmpty()) return true;
        // cada grupo se resolve sozinho; os grupos se juntam da esquerda para a direita pelo E/OU de cada um a partir do segundo (sem precedência)
        boolean result = evaluateConditionGroup(groups.get(0), triggerData);
        for (int i = 1; i < groups.size(); i++) {
            boolean next = evaluateConditionGroup(groups.get(i), triggerData);
            result = "OR".equalsIgnoreCase(String.valueOf(str(groups.get(i), "groupLogic"))) ? (result || next) : (result && next);
        }
        info("[BPM-CONDITION] Condição final resultou em: " + result);
        return result;
    }

    boolean evaluateConditionGroup(JsonNode group, Map<String, Object> triggerData) {
        boolean and = "AND".equals(str(group, "logic"));
        boolean isGroupTrue = and;
        for (JsonNode rule : arr(group, "rules")) {
            String field = str(rule, "field");
            String operator = str(rule, "operator");
            Object rawExpected = fromJson(rule.get("value"));
            Map<String, Object> source = truthy(rule.get("useOld")) ? (oldRowCtx.get() == null ? new LinkedHashMap<>() : oldRowCtx.get()) : (triggerData == null ? new LinkedHashMap<>() : triggerData);
            Object actual = rowField(source, field);

            Object expected;
            if (isJsNumber(actual)) expected = jsNumber(rawExpected);
            else if (isDate(actual)) expected = rawExpected;
            else expected = jsString(rawExpected);

            String actualStr = jsString(actual);
            boolean isEmpty = actual == UNDEF || actual == null || (actual instanceof String && ((String) actual).trim().isEmpty());
            boolean ok = false;
            if (operator != null) {
                switch (operator) {
                    case "empty": ok = isEmpty; break;
                    case "notEmpty": ok = !isEmpty; break;
                    case "==": ok = actualStr.equals(jsString(expected)); break;
                    case "!=": ok = !actualStr.equals(jsString(expected)); break;
                    case ">": ok = jsNumber(actual) > jsNumber(expected); break;
                    case "<": ok = jsNumber(actual) < jsNumber(expected); break;
                    case ">=": ok = jsNumber(actual) >= jsNumber(expected); break;
                    case "<=": ok = jsNumber(actual) <= jsNumber(expected); break;
                    case "contains": {
                        Object needle = rawExpected == UNDEF || rawExpected == null ? "" : rawExpected;
                        ok = actual != null && actual != UNDEF && jsString(actual).toLowerCase(Locale.ROOT).contains(jsString(needle).toLowerCase(Locale.ROOT));
                        break;
                    }
                    default: ok = false;
                }
            }
            info("[BPM-CONDITION] Regra: Campo '" + field + "' (" + (ports.verbose ? actualStr : "[omitido]") + ") " + operator + " Valor Esperado (" + (ports.verbose ? jsString(expected) : "[omitido]") + ") => Resultado: " + ok);
            isGroupTrue = and ? (isGroupTrue && ok) : (isGroupTrue || ok);
        }
        info("[BPM-CONDITION] Grupo resultou em: " + isGroupTrue);
        return isGroupTrue;
    }

    // ───────────────────────── filtros e ações ─────────────────────────

    private static class Where {
        String sql = "";
        List<Object> params = new ArrayList<>();
    }

    private Where buildFilters(JsonNode filters, String triggerTable, Map<String, Object> triggerData) {
        Where w = new Where();
        if (filters == null || !filters.isArray() || filters.size() == 0) return w;
        List<String> clauses = new ArrayList<>();
        int idx = 1;
        Set<String> allowed = new HashSet<>(List.of("=", "==", "!=", "<>", ">", "<", ">=", "<="));
        for (JsonNode filt : filters) {
            String f = str(filt, "field");
            if (f == null || f.isEmpty()) continue;
            String ident = safeIdent(f);
            if (ident.isEmpty()) continue;
            String op = "==".equals(str(filt, "operator")) ? "=" : str(filt, "operator");
            if (op == null || !allowed.contains(op)) continue; // o operador entra no SQL: só os conhecidos
            String val = replaceVariables(str(filt, "value"), triggerTable, triggerData);
            clauses.add("\"" + ident + "\" " + op + " " + (oracle() ? ":" : "$") + idx);
            w.params.add(val);
            idx++;
        }
        if (clauses.isEmpty()) return w;
        w.sql = "WHERE " + String.join(" AND ", clauses);
        return w;
    }

    private String ph(int i) { return (oracle() ? ":" : "$") + i; }

    /** Executa uma ação (atualizar, inserir, excluir, webhook, e-mail). Devolve false se o fluxo deve parar neste ponto. */
    protected boolean runNodeAction(JsonNode node, String triggerTable, Map<String, Object> triggerData) throws Exception {
        JsonNode data = node.path("data");
        String type = str(data, "actionType");
        if ("query".equals(type) || "download".equals(type)) {
            warn("[BPM] A ação \"" + type + "\" ainda não existe no app Java exportado: ignorada.");
            noteIssue("A ação \"" + ("query".equals(type) ? "Consultar dados" : "Download") + "\" não está disponível no app Java exportado (o fluxo foi interrompido neste passo).");
            return false;
        }
        String modelId = str(data, "actionModelId");
        String actionTable = modelId == null || modelId.isEmpty() ? null : getModelTable(modelId);

        if ("update".equals(type) && actionTable == null) {
            error("[BPM] Erro: Tabela alvo do UPDATE não encontrada no dicionário.");
            return true;
        }

        Where where = buildFilters(data.get("actionFilters"), triggerTable, triggerData);

        if ("update".equals(type)) {
            if (where.sql.isEmpty()) { warn("[BPM] Cuidado: UPDATE ignorado por falta de filtros de segurança."); return true; }
            JsonNode fields = arr(data, "actionFields");
            if (fields == null || fields.size() == 0) return true;
            List<String> sets = new ArrayList<>();
            List<Object> params = new ArrayList<>();
            int idx = 1;
            for (JsonNode f : fields) {
                String ident = safeIdent(str(f, "field"));
                if (ident.isEmpty()) continue;
                params.add(replaceVariables(str(f, "value"), triggerTable, triggerData));
                sets.add("\"" + ident + "\" = " + ph(idx));
                idx++;
            }
            if (sets.isEmpty()) return true;
            int shift = params.size();
            // os marcadores do WHERE passam a vir DEPOIS dos do SET (renumera todos de uma vez)
            Matcher wm = Pattern.compile("([:$])(\\d+)").matcher(where.sql);
            StringBuilder finalWhere = new StringBuilder();
            while (wm.find()) wm.appendReplacement(finalWhere, Matcher.quoteReplacement(wm.group(1) + (Integer.parseInt(wm.group(2)) + shift)));
            wm.appendTail(finalWhere);
            params.addAll(where.params);
            String sql = "UPDATE \"" + actionTable + "\" SET " + String.join(", ", sets) + " " + finalWhere;
            info("[BPM] Executando Update: " + sql + " | Parametros: " + show(params));
            executeQuery(sql, params);
        } else if ("insert".equals(type)) {
            JsonNode fields = arr(data, "actionFields");
            if (fields == null || fields.size() == 0) { warn("[BPM] Cuidado: INSERT ignorado pois não há campos mapeados."); return true; }
            List<String> cols = new ArrayList<>();
            List<String> vals = new ArrayList<>();
            List<Object> params = new ArrayList<>();
            int idx = 1;
            for (JsonNode f : fields) {
                String ident = safeIdent(str(f, "field"));
                if (ident.isEmpty()) continue;
                params.add(replaceVariables(str(f, "value"), triggerTable, triggerData));
                cols.add("\"" + ident + "\"");
                vals.add(ph(idx));
                idx++;
            }
            if (cols.isEmpty()) { warn("[BPM] Cuidado: INSERT ignorado pois não há campos mapeados."); return true; }
            if (actionTable == null) return true;
            String sql = "INSERT INTO \"" + actionTable + "\" (" + String.join(", ", cols) + ") VALUES (" + String.join(", ", vals) + ")";
            info("[BPM] Executando Insert: " + sql + " | Parametros: " + show(params));
            executeQuery(sql, params);
        } else if ("delete".equals(type)) {
            if (where.sql.isEmpty()) { warn("[BPM] Cuidado: DELETE ignorado por falta de filtros de segurança."); return true; }
            if (actionTable == null) return true;
            String sql = "DELETE FROM \"" + actionTable + "\" " + where.sql;
            info("[BPM] Executando Delete: " + sql + " | Parametros: " + show(where.params));
            executeQuery(sql, where.params);
        } else if ("webhook".equals(type)) {
            runWebhook(data, triggerTable, triggerData);
        } else if ("email".equals(type)) {
            runEmail(data, actionTable, where, triggerTable, triggerData);
        }
        return true;
    }

    private void runWebhook(JsonNode data, String triggerTable, Map<String, Object> triggerData) {
        String url = replaceVariables(str(data, "webhookUrl") == null ? "" : str(data, "webhookUrl"), triggerTable, triggerData);
        String method = (str(data, "webhookMethod") == null || str(data, "webhookMethod").isEmpty() ? "POST" : str(data, "webhookMethod")).toUpperCase(Locale.ROOT);
        String headersStr = replaceVariables(str(data, "webhookHeaders") == null ? "" : str(data, "webhookHeaders"), triggerTable, triggerData);
        String bodyStr = replaceVariables(str(data, "webhookBody") == null ? "" : str(data, "webhookBody"), triggerTable, triggerData);
        if (url == null || url.isEmpty()) { warn("[BPM] Cuidado: Webhook ignorado por falta de URL."); return; }
        if (ports.http == null) {
            warn("[BPM] Webhook ignorado: este ambiente não tem a porta de HTTP.");
            noteIssue("Webhook não enviado: HTTP indisponível neste ambiente.");
            return;
        }
        Map<String, String> headers = new LinkedHashMap<>();
        try {
            if (headersStr != null && !headersStr.trim().isEmpty()) {
                JsonNode h = mapper.readTree(headersStr);
                if (h.isObject()) h.fields().forEachRemaining(e -> headers.put(e.getKey(), e.getValue().asText()));
            }
        } catch (Exception e) {
            warn("[BPM] Falha ao fazer parse do Webhook Headers (JSON inválido). Usando vazio.");
        }
        Object body = null;
        try {
            if (bodyStr != null && !bodyStr.trim().isEmpty()) body = mapper.readValue(bodyStr, Object.class);
        } catch (Exception e) {
            body = bodyStr; // texto plano se não for JSON válido
        }
        info("[BPM] Disparando Webhook [" + method + "] para: " + url);
        try {
            boolean withBody = method.equals("POST") || method.equals("PUT") || method.equals("PATCH");
            int status = ports.http.request(method, url, headers, withBody ? body : null, WEBHOOK_TIMEOUT_MS);
            info("[BPM] Webhook Retornou: " + status);
        } catch (Exception e) {
            error("[BPM] Falha no Webhook: " + e.getMessage());
            String why = e instanceof BpmPorts.HttpException && ((BpmPorts.HttpException) e).status > 0 ? "HTTP " + ((BpmPorts.HttpException) e).status : String.valueOf(e.getMessage());
            noteIssue("Webhook " + method + " " + url + ": " + why);
        }
    }

    private static class Source {
        String table;
        String emailField;
        List<Map<String, Object>> rows;
        Source(String table, String emailField, List<Map<String, Object>> rows) {
            this.table = table;
            this.emailField = emailField;
            this.rows = rows;
        }
    }

    private void runEmail(JsonNode data, String actionTable, Where where, String triggerTable, Map<String, Object> triggerData) throws Exception {
        String recipientType = str(data, "emailRecipientType") == null || str(data, "emailRecipientType").isEmpty() ? "system" : str(data, "emailRecipientType");

        // origens dos destinatários: a principal (tabela, campo de e-mail e filtros da ação) e, no modo "Tabela dinâmica", as extras (emailExtraSources)
        List<Map<String, Object>> primary = new ArrayList<>();
        primary.add(null); // sem tabela alvo, roda uma vez
        if (actionTable != null && !where.sql.isEmpty()) {
            String sql = "SELECT * FROM \"" + actionTable + "\" " + where.sql;
            info("[BPM] Buscando alvos para e-mail: " + sql + " | " + show(where.params));
            primary = executeQuery(sql, where.params);
        }
        List<Source> sources = new ArrayList<>();
        sources.add(new Source(actionTable, str(data, "actionEmailField"), primary));
        JsonNode extras = "table".equals(recipientType) ? arr(data, "emailExtraSources") : null;
        if (extras != null) {
            for (JsonNode ex : extras) {
                String exModel = str(ex, "modelId");
                String exTable = exModel == null || exModel.isEmpty() ? null : getModelTable(exModel);
                String exField = str(ex, "emailField");
                if (exTable == null || exField == null || exField.isEmpty()) {
                    warn("[BPM] Origem extra de e-mail ignorada: falta a tabela ou o campo de e-mail.");
                    noteIssue("Origem de e-mail ignorada: falta a tabela ou o campo de e-mail.");
                    continue;
                }
                Where exWhere = buildFilters(ex.get("filters"), triggerTable, triggerData);
                if (exWhere.sql.isEmpty()) { // sem filtro seria mandar a TODOS os registros da tabela
                    warn("[BPM] Origem extra de e-mail (" + exTable + ") ignorada por falta de filtros de segurança.");
                    noteIssue("Origem de e-mail " + exTable + " ignorada: defina filtros.");
                    continue;
                }
                String exSql = "SELECT * FROM \"" + exTable + "\" " + exWhere.sql;
                info("[BPM] Buscando alvos para e-mail: " + exSql + " | " + show(exWhere.params));
                try {
                    sources.add(new Source(exTable, exField, executeQuery(exSql, exWhere.params)));
                } catch (Exception e) { // uma origem com problema não impede as outras
                    error("[BPM] Erro ao buscar destinatários em " + exTable + ": " + e.getMessage());
                    noteIssue("Origem de e-mail " + exTable + ": " + e.getMessage());
                }
            }
        }
        boolean allEmpty = true;
        for (Source s : sources) if (!s.rows.isEmpty()) allEmpty = false;
        if ("table".equals(recipientType) && allEmpty) {
            warn("[BPM] Nenhum registro encontrado para disparar o e-mail.");
            return;
        }
        Set<String> alreadySent = extras != null && extras.size() > 0 ? new HashSet<>() : null; // o mesmo endereço em duas origens recebe uma só mensagem
        boolean multi = extras != null && extras.size() > 0;

        for (Source src : sources) {
            for (Map<String, Object> targetRow : src.rows) {
                String subject = replaceVariables(str(data, "actionSubject"), triggerTable, triggerData, src.table, targetRow, true);
                String body = replaceVariables(str(data, "actionBody"), triggerTable, triggerData, src.table, targetRow, true);
                if (multi) {
                    // o texto é um só para todas as origens: a variável de OUTRA origem não tem linha aqui e sai vazia
                    List<String> others = new ArrayList<>();
                    for (Source o : sources) if (o.table != null && !sameName(o.table, src.table) && !sameName(o.table, triggerTable)) others.add(o.table);
                    subject = blankOthers(subject, others);
                    body = blankOthers(body, others);
                }

                String to = "";
                if ("table".equals(recipientType) && targetRow != null && src.emailField != null && !src.emailField.isEmpty()) {
                    Object v = rowField(targetRow, src.emailField);
                    to = v == UNDEF || v == null ? "" : jsString(v);
                } else if ("custom".equals(recipientType)) {
                    to = replaceVariables(str(data, "customEmailField"), triggerTable, triggerData);
                    if (to == null) to = "";
                } else if ("system".equals(recipientType)) {
                    // usuários e grupos do sistema: sem resolução nesta versão do app Java, vale o e-mail de reserva
                    String fallback = ports.mail != null ? ports.mail.fallbackTo() : "";
                    if (fallback != null && !fallback.isEmpty()) to = fallback;
                }

                if (to.isEmpty()) {
                    error("[BPM] E-mail não enviado: Destinatário não encontrado.");
                    noteIssue("E-mail não enviado: destinatário não encontrado.");
                    continue;
                }
                if (ports.mail == null) {
                    error("[BPM] E-mail não enviado: este ambiente não tem envio de e-mail configurado.");
                    noteIssue("E-mail não enviado: envio de e-mail não configurado.");
                    continue;
                }
                if (alreadySent != null && "table".equals(recipientType)) {
                    String key = to.trim().toLowerCase(Locale.ROOT);
                    if (!alreadySent.add(key)) { debug("[BPM-DEBUG] Endereço já recebeu a mensagem por outra origem: ignorado."); continue; }
                }
                String template = str(data, "emailTemplate") == null || str(data, "emailTemplate").isEmpty() ? "free" : str(data, "emailTemplate");
                info("[BPM] Disparando e-mail para: " + (ports.verbose ? to : "[omitido]") + " (Template: " + template + ")");
                try {
                    ports.mail.send(to, subject == null ? "" : subject, (body == null ? "" : body).replace("\n", "<br/>"), template);
                    info("[BPM] E-mail disparado com sucesso!");
                } catch (Exception e) {
                    error("[BPM] Erro ao enviar e-mail: " + e.getMessage());
                    noteIssue("E-mail para " + (ports.verbose ? to : "[omitido]") + ": " + e.getMessage());
                }
            }
        }
    }

    private String blankOthers(String text, List<String> others) {
        if (text == null) return null;
        Matcher m = Pattern.compile("\\{\\{\\s*([^}.\\s]+)\\.[^}]*\\}\\}").matcher(text);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            boolean blank = false;
            for (String o : others) if (sameName(o, m.group(1))) blank = true;
            m.appendReplacement(sb, Matcher.quoteReplacement(blank ? "" : m.group()));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    /** Aba "Mensagem" da ação: depois que a ação roda sem problema, monta o texto (assunto + corpo) e o guarda para ir à tela de quem gravou. */
    private void queueSuccessMessage(JsonNode node, String triggerTable, Map<String, Object> triggerData) {
        JsonNode d = node.path("data");
        List<String> raw = new ArrayList<>();
        if (d.has("successMessage") && !d.get("successMessage").isNull()) raw.add(d.get("successMessage").asText());
        else { raw.add(str(d, "successMessageSubject")); raw.add(str(d, "successMessageBody")); }
        List<String> parts = new ArrayList<>();
        for (String piece : raw) {
            String t = htmlToText(replaceVariables(piece == null ? "" : piece, triggerTable, triggerData, null, null, true));
            if (!t.isEmpty()) parts.add(t);
        }
        String text = String.join("\n", parts);
        if (text.isEmpty()) return;
        String t = str(d, "successMessageType");
        String type = "success".equals(t) || "info".equals(t) || "warning".equals(t) ? t : "success";
        RunCtx ctx = runCtx.get();
        if (ctx != null) ctx.messages.add(new UserMessage(text, type));
    }

    // ───────────────────────── percurso do fluxo ─────────────────────────

    private List<JsonNode> next(JsonNode flowData, JsonNode from, String handle) {
        List<JsonNode> out = new ArrayList<>();
        JsonNode edges = arr(flowData, "edges");
        JsonNode nodes = arr(flowData, "nodes");
        if (edges == null || nodes == null) return out;
        for (JsonNode e : edges) {
            if (!str(from, "id").equals(str(e, "source"))) continue;
            if (handle != null && !handle.equals(str(e, "sourceHandle"))) continue;
            for (JsonNode n : nodes) {
                if (str(e, "target") != null && str(e, "target").equals(str(n, "id"))) { out.add(n); break; }
            }
        }
        return out;
    }

    private Walk traverseGraph(JsonNode flowData, JsonNode start, String triggerTable, Map<String, Object> triggerData) throws Exception {
        List<JsonNode> queue = new ArrayList<>();
        queue.add(start);
        int maxSteps = MAX_STEPS;
        while (!queue.isEmpty() && maxSteps > 0) {
            maxSteps--;
            JsonNode current = queue.remove(0);
            String type = str(current, "type");
            if ("condition".equals(type)) {
                boolean isTrue = evaluateCondition(current, triggerData);
                queue.addAll(next(flowData, current, String.valueOf(isTrue)));
            } else if ("action".equals(type)) {
                RunCtx ctx = runCtx.get();
                int before = ctx == null ? 0 : ctx.issues.size();
                boolean proceed = runNodeAction(current, triggerTable, triggerData);
                if (!proceed) continue;
                if (ctx == null || ctx.issues.size() == before) queueSuccessMessage(current, triggerTable, triggerData);
                queue.addAll(next(flowData, current, null));
            } else if ("response".equals(type)) {
                // Resposta / Bloqueio num fluxo SEM validação (botão, "Ao criar/editar/excluir", agendado): a mensagem vai ao usuário que acionou
                JsonNode d = current.path("data");
                boolean allow = !(d.has("responseAllowAction") && d.get("responseAllowAction").isBoolean() && !d.get("responseAllowAction").asBoolean());
                String text = htmlToText(replaceVariables(str(d, "responseMessage"), triggerTable, triggerData, null, null, true));
                RunCtx ctx = runCtx.get();
                if (!text.isEmpty() && ctx != null) ctx.messages.add(new UserMessage(text, allow ? "success" : "warning"));
                if (!allow) continue; // bloqueou: o fluxo não segue por esta saída
                queue.addAll(next(flowData, current, null));
            } else if ("approval".equals(type)) {
                warn("[BPM] \"Aguardar aprovação\" não é suportado neste ambiente: o fluxo parou neste passo.");
                noteIssue("Aguardar aprovação não é suportado neste ambiente (o fluxo foi interrompido neste passo).");
            } else {
                queue.addAll(next(flowData, current, null)); // gatilho
            }
        }
        Walk w = new Walk();
        w.steps = MAX_STEPS - maxSteps;
        w.loop = !queue.isEmpty(); // fila ainda com nós ao esgotar os 100 passos = laço
        return w;
    }

    /** Ação de um fluxo síncrono: "mutate" muda os dados em memória; as demais seguem como nos fluxos normais. */
    private boolean runNodeActionSync(JsonNode node, String triggerTable, Map<String, Object> data, Map<String, Object>[] out) throws Exception {
        JsonNode d = node.path("data");
        if ("mutate".equals(str(d, "actionType"))) {
            JsonNode fields = arr(d, "actionFields");
            if (fields == null || fields.size() == 0) return true;
            Map<String, Object> copy = new LinkedHashMap<>(data);
            for (JsonNode f : fields) {
                String name = str(f, "field");
                if (name == null || name.isEmpty()) continue;
                copy.put(name, replaceVariables(str(f, "value"), triggerTable, data));
            }
            info("[BPM] Dados em memória atualizados (Mutate)");
            out[0] = copy;
            return true;
        }
        return runNodeAction(node, triggerTable, data);
    }

    @SuppressWarnings("unchecked")
    private SyncResult traverseGraphSync(JsonNode flowData, JsonNode start, String triggerTable, Map<String, Object> triggerData) throws Exception {
        List<JsonNode> queue = new ArrayList<>();
        queue.add(start);
        int maxSteps = MAX_STEPS;
        Map<String, Object> current = new LinkedHashMap<>(triggerData);
        String finalMessage = null;

        while (!queue.isEmpty() && maxSteps > 0) {
            maxSteps--;
            JsonNode node = queue.remove(0);
            String type = str(node, "type");
            if ("condition".equals(type)) {
                boolean isTrue = evaluateCondition(node, current);
                queue.addAll(next(flowData, node, String.valueOf(isTrue)));
            } else if ("response".equals(type)) {
                JsonNode d = node.path("data");
                boolean allow = !(d.has("responseAllowAction") && d.get("responseAllowAction").isBoolean() && !d.get("responseAllowAction").asBoolean());
                String msg = replaceVariables(str(d, "responseMessage"), triggerTable, current, null, null, true);
                if (!allow) {
                    SyncResult r = new SyncResult();
                    r.success = false;
                    r.data = current;
                    r.error = msg == null || msg.isEmpty() ? "Ação bloqueada pelo fluxo BPM." : msg;
                    r.message = msg;
                    return r;
                }
                if (msg != null && !msg.isEmpty()) finalMessage = msg;
                queue.addAll(next(flowData, node, null));
            } else if ("action".equals(type)) {
                RunCtx ctx = runCtx.get();
                int before = ctx == null ? 0 : ctx.issues.size();
                Map<String, Object>[] mutated = (Map<String, Object>[]) new Map[1];
                boolean proceed = runNodeActionSync(node, triggerTable, current, mutated);
                if (!proceed) continue;
                if (mutated[0] != null) current = mutated[0];
                if (ctx == null || ctx.issues.size() == before) queueSuccessMessage(node, triggerTable, current);
                queue.addAll(next(flowData, node, null));
            } else if ("approval".equals(type)) {
                // a tela espera a resposta na hora: não há como aguardar uma pessoa aqui
                noteIssue("\"Aguardar aprovação\" não funciona em fluxos \"antes de salvar\": use um gatilho depois de salvar.");
            } else {
                queue.addAll(next(flowData, node, null));
            }
        }
        SyncResult r = new SyncResult();
        r.success = true;
        r.data = current;
        r.message = finalMessage;
        r.steps = MAX_STEPS - maxSteps;
        r.loop = !queue.isEmpty();
        return r;
    }

    // ───────────────────────── execução e registro ─────────────────────────

    private interface WalkFn {
        Walk run() throws Exception;
    }

    /**
     * Executa fn (que percorre o fluxo) e reporta o resultado: success, error (exceção ou falha anotada em webhook/e-mail) ou loop (passou de 100 passos).
     * Devolve as mensagens de sucesso das ações, só quando o fluxo terminou bem.
     */
    private List<UserMessage> runReported(Flow flow, String tableName, String source, WalkFn fn, boolean awaitReport) {
        long startedAt = System.currentTimeMillis();
        String status = "success";
        String errorMessage = null;
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("table", tableName);
        extra.put("source", source);
        RunCtx ctx = new RunCtx();
        ctx.flow = flow;
        RunCtx previous = runCtx.get();
        runCtx.set(ctx);
        List<UserMessage> messages;
        try {
            try {
                Walk w = fn.run();
                extra.put("steps", w.steps);
                extra.putAll(w.details);
                if (ctx.waiting) extra.put("waiting", true);
                if (w.loop) {
                    status = "loop";
                    errorMessage = "O fluxo passou de " + MAX_STEPS + " passos (possível laço infinito) e foi interrompido.";
                }
            } catch (Exception e) {
                status = "error";
                errorMessage = e.getMessage() != null ? e.getMessage() : e.toString();
                error("[BPM] Falha na execução do fluxo " + flow.name + ": " + errorMessage);
            }
            messages = new ArrayList<>(ctx.messages);
            if (!ctx.issues.isEmpty()) {
                extra.put("issues", new ArrayList<>(ctx.issues));
                if (status.equals("success")) {
                    status = "error";
                    errorMessage = String.join(" | ", ctx.issues);
                }
            }
        } finally {
            runCtx.set(previous);
        }
        if (status.equals("loop")) error("[BPM] Fluxo \"" + flow.name + "\" interrompido: " + errorMessage);
        final String st = status;
        final String em = errorMessage;
        final long started = startedAt;
        final Map<String, Object> det = extra;
        if (awaitReport || ports.reportExecutor == null) reportRun(flow, st, started, em, det);
        else ports.reportExecutor.execute(() -> reportRun(flow, st, started, em, det)); // a tela está esperando a resposta
        return status.equals("success") ? messages : new ArrayList<>();
    }

    private void reportRun(Flow flow, String status, long startedAt, String errorMessage, Map<String, Object> details) {
        if (ports.runs == null) return;
        try {
            long finished = System.currentTimeMillis();
            Map<String, Object> run = new LinkedHashMap<>();
            run.put("workflow_id", flow.id);
            run.put("workflow_name", flow.name);
            run.put("status", status);
            run.put("trigger_source", details.get("source"));
            run.put("started_at", java.time.Instant.ofEpochMilli(startedAt).toString());
            run.put("finished_at", java.time.Instant.ofEpochMilli(finished).toString());
            run.put("duration_ms", finished - startedAt);
            if (errorMessage != null) run.put("error_message", errorMessage);
            run.put("details", details);
            ports.runs.report(run);
        } catch (Exception e) {
            debug("[BPM] Não foi possível registrar a execução: " + e.getMessage()); // o registro é um extra: nunca derruba nem atrasa o fluxo
        }
    }

    private List<UserMessage> runFlow(Flow flow, JsonNode trigger, String tableName, Map<String, Object> row, String source) {
        return runReported(flow, tableName, source, () -> {
            Walk w = traverseGraph(flow.data, trigger, tableName, row);
            return w;
        }, true);
    }

    // ───────────────────────── entradas públicas ─────────────────────────

    /** "Ao criar/editar/excluir": roda os fluxos que escutam este evento. Devolve as mensagens de sucesso das ações. */
    public List<UserMessage> processEvent(String tableName, String actionType, Map<String, Object> row, Map<String, Object> oldRow, Actor actor) {
        Actor prevActor = actorCtx.get();
        Map<String, Object> prevOld = oldRowCtx.get();
        actorCtx.set(actor);
        oldRowCtx.set(oldRow);
        try {
            debug("[BPM-DEBUG] processEvent chamado: tableName=" + tableName + ", actionType=" + actionType);
            List<UserMessage> messages = new ArrayList<>();
            for (Flow flow : workflows) {
                JsonNode nodes = arr(flow.data, "nodes");
                if (nodes == null) continue;
                for (JsonNode trigger : nodes) {
                    if (!"trigger".equals(str(trigger, "type"))) continue;
                    List<String> types = toList(trigger.path("data").get("triggerType"));
                    String table = getModelTable(str(trigger.path("data"), "triggerModelId"));
                    if (table != null && table.equals(tableName) && types.contains(actionType.toUpperCase(Locale.ROOT))) {
                        if (!fieldChangeMatches(trigger, actionType, row, oldRow)) {
                            debug("[BPM-DEBUG] Fluxo \"" + flow.name + "\" ignorado: o campo restrito não mudou como o gatilho pede.");
                            continue;
                        }
                        info("[BPM] Disparando fluxo \"" + flow.name + "\" para a tabela " + tableName + "...");
                        messages.addAll(runFlow(flow, trigger, tableName, row, "evento " + actionType.toUpperCase(Locale.ROOT)));
                    }
                }
            }
            return messages;
        } finally {
            actorCtx.set(prevActor);
            oldRowCtx.set(prevOld);
        }
    }

    /** "Antes de criar/editar/excluir": pode bloquear (success=false, error=mensagem) ou mudar os dados. */
    public SyncResult processSyncEvent(String tableName, String actionType, Map<String, Object> row, Map<String, Object> oldRow, Actor actor) {
        Actor prevActor = actorCtx.get();
        Map<String, Object> prevOld = oldRowCtx.get();
        actorCtx.set(actor);
        oldRowCtx.set(oldRow);
        try {
            debug("[BPM-DEBUG] processSyncEvent chamado: tableName=" + tableName + ", actionType=" + actionType);
            Map<String, Object> current = new LinkedHashMap<>(row);
            String message = null;
            for (Flow flow : workflows) {
                JsonNode nodes = arr(flow.data, "nodes");
                if (nodes == null) continue;
                for (JsonNode trigger : nodes) {
                    if (!"trigger".equals(str(trigger, "type"))) continue;
                    List<String> types = toList(trigger.path("data").get("triggerType"));
                    String table = getModelTable(str(trigger.path("data"), "triggerModelId"));
                    if (table == null || !table.equals(tableName) || !types.contains(actionType.toUpperCase(Locale.ROOT))) continue;
                    if (!fieldChangeMatches(trigger, actionType, current, oldRow)) continue;
                    info("[BPM] Disparando fluxo SÍNCRONO \"" + flow.name + "\" para a tabela " + tableName + "...");
                    try {
                        final SyncResult[] holder = new SyncResult[1];
                        final Map<String, Object> cur = current;
                        List<UserMessage> done = runReported(flow, tableName, "validação " + actionType.toUpperCase(Locale.ROOT), () -> {
                            SyncResult r = traverseGraphSync(flow.data, trigger, tableName, cur);
                            holder[0] = r;
                            Walk w = new Walk();
                            w.steps = r.steps;
                            w.loop = r.loop;
                            w.details.put("sync", true);
                            w.details.put("blocked", !r.success);
                            if (!r.success) w.details.put("message", r.error);
                            return w;
                        }, false);
                        SyncResult result = holder[0];
                        if (result == null) throw new IllegalStateException("fluxo síncrono sem resultado");
                        current = result.data;
                        if (result.message != null) message = result.message; // a última mensagem vale
                        if (result.success && !done.isEmpty()) {
                            List<String> all = new ArrayList<>();
                            if (message != null && !message.isEmpty()) all.add(message);
                            for (UserMessage um : done) all.add(um.text);
                            message = String.join("\n", all);
                        }
                        if (!result.success) {
                            error("[BPM] Fluxo SÍNCRONO bloqueou a ação!");
                            SyncResult blocked = new SyncResult();
                            blocked.success = false;
                            blocked.data = current;
                            blocked.error = result.error == null || result.error.isEmpty() ? "Ação bloqueada pelo fluxo." : result.error;
                            blocked.message = message;
                            return blocked;
                        }
                    } catch (Exception e) {
                        error("[BPM] Falha na execução do fluxo SÍNCRONO " + flow.name + ": " + e.getMessage());
                        SyncResult failed = new SyncResult();
                        failed.success = false;
                        failed.data = current;
                        failed.error = "Erro interno na execução da automação.";
                        failed.message = message;
                        return failed;
                    }
                }
            }
            SyncResult ok = new SyncResult();
            ok.success = true;
            ok.data = current;
            ok.message = message;
            return ok;
        } finally {
            actorCtx.set(prevActor);
            oldRowCtx.set(prevOld);
        }
    }

    /** Webhook de entrada: o servidor já conferiu o segredo do fluxo. Os campos recebidos ficam disponíveis como {{webhook.campo}}. */
    public void processWebhook(String workflowId, Map<String, Object> data) {
        Flow flow = null;
        for (Flow f : workflows) if (f.id.equals(workflowId)) flow = f;
        if (flow == null || arr(flow.data, "nodes") == null) throw new IllegalArgumentException("Fluxo não encontrado ou inativo neste app.");
        JsonNode trigger = null;
        for (JsonNode n : arr(flow.data, "nodes")) {
            if (!"trigger".equals(str(n, "type"))) continue;
            JsonNode raw = n.path("data").get("triggerType");
            List<String> types = toList(raw);
            if (types.contains("WEBHOOK")) { trigger = n; break; }
        }
        if (trigger == null) throw new IllegalArgumentException("O fluxo não tem gatilho de webhook.");
        info("[BPM] Webhook recebido: disparando fluxo \"" + flow.name + "\"...");
        runFlow(flow, trigger, "webhook", new LinkedHashMap<>(data == null ? new LinkedHashMap<>() : data), "WEBHOOK");
    }

    /** Botão (ação personalizada) ligado a fluxos: cada fluxo roda com a tabela do próprio gatilho. */
    public List<UserMessage> processCustomAction(List<String> workflowIds, String tableName, Map<String, Object> row, Actor actor) {
        Actor prevActor = actorCtx.get();
        actorCtx.set(actor);
        try {
            List<UserMessage> messages = new ArrayList<>();
            for (Flow flow : workflows) {
                if (!workflowIds.contains(flow.id)) continue;
                JsonNode nodes = arr(flow.data, "nodes");
                if (nodes == null) continue;
                JsonNode trigger = null;
                for (JsonNode n : nodes) if ("trigger".equals(str(n, "type"))) { trigger = n; break; }
                if (trigger == null) { debug("[BPM-DEBUG] Fluxo " + flow.name + " não possui nó de gatilho."); continue; }
                info("[BPM] Disparando fluxo customizado \"" + flow.name + "\" via Ação de Interface...");
                // o registro completo (a interface pode ter mandado só parte)
                Map<String, Object> full = new LinkedHashMap<>(row == null ? new LinkedHashMap<>() : row);
                Object id = rowField(full, "id");
                if (truthyValue(id) && tableName != null) {
                    try {
                        String q = oracle()
                            ? "SELECT * FROM \"" + safeIdent(tableName) + "\" WHERE id = :1 FETCH FIRST 1 ROWS ONLY"
                            : "SELECT * FROM \"" + safeIdent(tableName) + "\" WHERE \"id\" = $1 LIMIT 1";
                        List<Object> p = new ArrayList<>();
                        p.add(id);
                        List<Map<String, Object>> rows = executeQuery(q, p);
                        if (!rows.isEmpty()) full.putAll(rows.get(0));
                    } catch (Exception e) { /* segue com o que veio */ }
                }
                messages.addAll(runFlow(flow, trigger, tableName, full, "ação de interface"));
            }
            return messages;
        } finally {
            actorCtx.set(prevActor);
        }
    }

    public List<Flow> getWorkflows() { return workflows; }
}
