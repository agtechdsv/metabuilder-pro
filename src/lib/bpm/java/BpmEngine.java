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
    static final String APPROVAL_SWEEP_CRON = "*/15 * * * *"; // o varredor de lembretes roda a cada 15 minutos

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
        /** Retido (nível 2): { taskId }. O chamador NÃO grava; a gravação acontece quando a tarefa for aprovada. */
        public Map<String, Object> held;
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
        /** Decisão que retomou o fluxo: {{aprovacao.decisao}}, {{aprovacao.comentario}} e {{aprovacao.por}}. */
        Map<String, String> approval;
        /** Valores das regras "Campo calculado" desta execução (calculados no banco antes de avaliar a condição). */
        final Map<JsonNode, Object> calc = new java.util.IdentityHashMap<>();
        /** Resultados das ações "Consultar dados" desta execução, pelo nome: { name, columns, rows, total }. */
        Map<String, Map<String, Object>> datasets = new LinkedHashMap<>();
    }

    protected final BpmPorts ports;
    protected final ObjectMapper mapper = new ObjectMapper();
    protected final ThreadLocal<RunCtx> runCtx = new ThreadLocal<>();
    protected final ThreadLocal<Actor> actorCtx = new ThreadLocal<>();
    protected final ThreadLocal<Map<String, Object>> oldRowCtx = new ThreadLocal<>();
    /** Uma gravação, vários fluxos "Antes de..." que retêm: a 1ª tarefa guarda a proposta (primary) e as outras esperam só a decisão (peers). */
    static final class HoldGroup {
        String primary;
        final List<String> peers = new ArrayList<>();
        /** Avisos aos aprovadores que esperam todos os fluxos terminarem (aí se sabe o "1 de 2"). */
        final List<Notice> notices = new ArrayList<>();
    }
    static final class Notice {
        final String taskId;
        final JsonNode d;
        final String title;
        final Actor actor;
        final String reason;
        Notice(String taskId, JsonNode d, String title, Actor actor, String reason) {
            this.taskId = taskId;
            this.d = d;
            this.title = title;
            this.actor = actor;
            this.reason = reason;
        }
    }
    protected final ThreadLocal<HoldGroup> holdGroupCtx = new ThreadLocal<>();
    /** Dentro de runSkipBefore: nenhum "Antes de..." roda (o documento, com os itens, que o aprovador já decidiu). */
    protected final ThreadLocal<Boolean> skipBeforeCtx = new ThreadLocal<>();
    protected volatile List<Flow> workflows = new ArrayList<>();
    private final List<BpmPorts.Job> scheduledJobs = new ArrayList<>();

    public BpmEngine(BpmPorts ports) {
        if (ports == null || ports.db == null) throw new IllegalArgumentException("BpmEngine: a porta db é obrigatória.");
        if (ports.models == null) throw new IllegalArgumentException("BpmEngine: a porta models é obrigatória.");
        this.ports = ports;
        BpmApprovalRetain.Host host = new BpmApprovalRetain.Host() {
            public boolean approvalsEnabled() { return ports.approvals; }
            public List<Map<String, Object>> query(String sql, List<Object> params) throws Exception { return executeQuery(sql, params); }
            public List<Map<String, Object>> queryIfExists(String sql, List<Object> params) throws Exception {
                try {
                    return executeQuery(sql, params);
                } catch (Exception e) {
                    String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
                    if (m.contains("42p01") || m.contains("ora-00942") || m.contains("does not exist") || m.contains("não existe")) return new ArrayList<>();
                    throw e;
                }
            }
            public String ph(int i) { return BpmEngine.this.ph(i); }
            public String idCol() { return BpmEngine.this.idCol(); }
            public String limitSql(int n) { return BpmEngine.this.limitSql(n); }
            public Map<String, Object> normRow(Map<String, Object> row) { return BpmEngine.this.normRow(row); }
            public Map<String, Object> parseJsonMap(Object text) { return BpmEngine.this.parseJsonMap(text); }
            public String requestApproval(JsonNode node, String table, Map<String, Object> data, Map<String, Object> extraCtx) throws Exception { return BpmEngine.this.requestApproval(node, table, data, extraCtx); }
            public void processEvent(String table, String type, Map<String, Object> row, Map<String, Object> oldRow, Actor actor) { BpmEngine.this.processEvent(table, type, row, oldRow, actor); }
            public Map<String, List<String>> assignees(JsonNode nodeData) { return approvalAssignees(nodeData); }
            public String toJson(Object value) throws Exception { return mapper.writeValueAsString(value); }
            public BpmPorts.Writer writer() { return ports.writer; }
            public void addHistory(String taskId, String table, String recordPk, String event, Actor actor, String comment) throws Exception { addApprovalHistory(taskId, table, recordPk, event, actor, comment); }
            public String resolveRecipients(JsonNode nodeData) throws Exception { return ports.recipients != null ? ports.recipients.resolveSystem(nodeData) : null; }
            public void sendMail(String to, String subject, String body, String template) throws Exception { if (ports.mail != null) ports.mail.send(to, subject, body, template); }
            public void logError(String message) { error(message); }
        };
        this.hold = new BpmApprovalHold(host);
        this.retain = new BpmApprovalRetain(host);
    }

    /** Modo "gravar como pendente" (nível 1) e trava de edição do registro que aguarda aprovação. */
    private final BpmApprovalHold hold;
    /** Modo "só gravar após aprovar" (nível 2, retenção): a proposta fica na tarefa e só é gravada na aprovação. */
    private final BpmApprovalRetain retain;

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

    private static double jsNumberOr0(Object s) {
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

        // lembretes de aprovação (prazo): um varredor próprio, só quando algum fluxo ativo tem o bloco "Aguardar aprovação"
        boolean hasApproval = false;
        for (Flow flow : workflows) {
            JsonNode ns = arr(flow.data, "nodes");
            if (ns != null) for (JsonNode n : ns) if ("approval".equals(str(n, "type"))) hasApproval = true;
        }
        if (hasApproval && ports.approvals && ports.scheduler != null) {
            scheduledJobs.add(ports.scheduler.schedule(APPROVAL_SWEEP_CRON, () -> {
                try {
                    sweepApprovalReminders(new Date());
                } catch (Exception e) {
                    error("[BPM] Erro ao enviar lembretes de aprovação: " + e.getMessage());
                }
            }));
        }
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
        // resultado de uma ação "Consultar dados" desta execução: {{nome.tabela}} (HTML) e {{nome.total}} (quantidade de linhas)
        RunCtx dctx = runCtx.get();
        Map<String, Object> dataset = dctx != null ? dctx.datasets.get(table) : null;
        if (dataset != null) {
            if ("total".equals(field)) return String.valueOf(dataset.get("total"));
            if ("tabela".equals(field)) return buildHtmlTable(dataset, QUERY_BODY_ROWS);
            return UNDEF;
        }
        if ("aprovacao".equals(table)) {
            RunCtx ctx = runCtx.get();
            boolean known = "decisao".equals(field) || "comentario".equals(field) || "por".equals(field) || "motivo".equals(field) || "parte".equals(field) || "titulo".equals(field);
            if (ctx != null && ctx.approval != null && known) return ctx.approval.getOrDefault(field, "");
            if (human && known) return "";
            return UNDEF;
        }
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
                if (!sameName(t, triggerTable) && !sameName(t, actionTable) && !t.equals("webhook") && !t.equals("sistema") && !t.equals("usuario") && !t.equals("aprovacao") && !(runCtx.get() != null && runCtx.get().datasets.containsKey(t))) {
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
            // "<nome>.total" = quantidade de linhas do resultado de uma ação Consultar dados desta execução
            Matcher dsm = Pattern.compile("^([a-z][a-z0-9_]*)\\.total$").matcher(String.valueOf(field));
            if (dsm.matches()) {
                RunCtx dc = runCtx.get();
                Map<String, Object> ds = dc != null ? dc.datasets.get(dsm.group(1)) : null;
                if (ds != null) actual = ds.get("total");
            }
            // regra "Campo calculado": o valor foi calculado no banco por prepareCalcRules; sem ele (registro ainda não existe) vale "ausente"
            if ("calc".equals(str(rule, "source"))) {
                RunCtx cc = runCtx.get();
                actual = cc != null && cc.calc.containsKey(rule) ? cc.calc.get(rule) : UNDEF;
            }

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

    // ───────────────────────── Consultar dados ─────────────────────────

    /** Anexos do e-mail: o arquivo do resultado de uma consulta feita antes, no mesmo fluxo. Formato que o adaptador não gera (xlsx, pdf no app Java): anexa o CSV e avisa. */
    private List<Map<String, Object>> buildEmailAttachments(JsonNode data) {
        List<Map<String, Object>> out = new ArrayList<>();
        String raw = str(data, "emailAttachDataset");
        if (raw == null || raw.isEmpty()) return out;
        String name = datasetNameOf(raw);
        RunCtx rc = runCtx.get();
        Map<String, Object> dataset = rc != null ? rc.datasets.get(name) : null;
        if (dataset == null) {
            error("[BPM] Anexo: o resultado \"" + name + "\" não existe neste fluxo (coloque a ação Consultar dados antes do e-mail).");
            noteIssue("Anexo: resultado \"" + name + "\" não encontrado.");
            return out;
        }
        String wanted = str(data, "emailAttachFormat");
        String format = "csv".equals(wanted) || "pdf".equals(wanted) || "json".equals(wanted) || "ofx".equals(wanted) ? wanted : "xlsx";
        if (!ports.mail.canAttach(format)) {
            noteIssue("Anexo em " + format + " ainda não é gerado no app Java: foi anexado em CSV (o Excel abre).");
            format = "csv";
        }
        LocalDateTime now = LocalDateTime.now();
        out.add(kvMap("format", format, "filename", name + "-" + now.getYear() + "-" + pad(now.getMonthValue()) + "-" + pad(now.getDayOfMonth()) + "." + format, "dataset", dataset));
        return out;
    }

    private static final int DOWNLOAD_MAX_RECIPIENTS = 200;
    private static final Pattern FILE_BASE_BAD = Pattern.compile("[^A-Za-z0-9._-]+");

    /** Nome de arquivo seguro: sem acento, só letras, números, ponto, hífen e sublinhado; sem ponto no começo; até 80 caracteres. */
    static String safeFileBase(String text) {
        String t = java.text.Normalizer.normalize(text == null ? "" : text, java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        t = FILE_BASE_BAD.matcher(t).replaceAll("_").replaceAll("_{2,}", "_").replaceAll("^[._-]+", "").replaceAll("\\.+$", "");
        return t.length() > 80 ? t.substring(0, 80) : t;
    }

    /**
     * Ação "Download": gera o arquivo (xlsx, csv, pdf, json ou ofx) do resultado de uma consulta feita antes, no mesmo fluxo, e o entrega na Central de
     * Downloads dos usuários escolhidos (cada um só vê o seu). Porte de runDownloadAction de cli/bpmCore.js. Sem a porta, a ação para com aviso.
     */
    private void runDownloadAction(JsonNode d, String triggerTable, Map<String, Object> triggerData) throws Exception {
        if (ports.downloads == null) {
            warn("[BPM] \"Download\" não é suportado neste ambiente: o arquivo vai para a Central de Downloads, que só o Agente CLI e os apps exportados com login alimentam.");
            noteIssue("Download não é suportado neste ambiente (o app precisa de login para ter a Central de Downloads).");
            return;
        }
        String name = datasetNameOf(str(d, "downloadDataset"));
        RunCtx rc = runCtx.get();
        Map<String, Object> dataset = rc != null ? rc.datasets.get(name) : null;
        if (dataset == null) {
            error("[BPM] Download: o resultado \"" + name + "\" não existe neste fluxo (coloque a ação Consultar dados antes do Download).");
            noteIssue("Download: resultado \"" + name + "\" não encontrado.");
            return;
        }
        String wanted = str(d, "downloadFormat");
        String format = "csv".equals(wanted) || "pdf".equals(wanted) || "json".equals(wanted) || "ofx".equals(wanted) ? wanted : "xlsx";

        // nome do arquivo (aceita variáveis); sem nome, "<consulta>-AAAA-MM-DD"
        LocalDateTime now = LocalDateTime.now();
        String typedRaw = str(d, "downloadFileName");
        String typed = replaceVariables(typedRaw == null ? "" : typedRaw, triggerTable, triggerData, null, null, true);
        String base = safeFileBase(htmlToText(typed));
        if (base.isEmpty()) base = name + "-" + now.getYear() + "-" + pad(now.getMonthValue()) + "-" + pad(now.getDayOfMonth());
        String fileName = base + "." + format;

        if (ports.recipients == null) { noteIssue("Download: não foi possível achar os destinatários neste ambiente."); return; }
        List<String> ids = new ArrayList<>();
        try { ids = ports.recipients.resolveIds(d); } catch (Exception e) { error("[BPM] Download: erro ao resolver os destinatários: " + e.getMessage()); }
        List<String> valid = new ArrayList<>();
        for (String id : new java.util.LinkedHashSet<>(ids)) {
            if (id != null && !id.isEmpty() && id.length() <= 200 && valid.size() < DOWNLOAD_MAX_RECIPIENTS) valid.add(id);
        }
        int skipped = new java.util.LinkedHashSet<>(ids).size() - valid.size();
        if (skipped > 0) warn("[BPM] Download: " + skipped + " destinatário(s) (ou além do limite de " + DOWNLOAD_MAX_RECIPIENTS + ") não recebem o arquivo.");
        if (valid.isEmpty()) { noteIssue("Download: nenhum destinatário encontrado (escolha perfis ou usuários do sistema)."); return; }

        String flowName = rc != null && rc.flow != null && rc.flow.name != null ? rc.flow.name : "fluxo";
        String title = clip("Automação: " + flowName, 200);
        int delivered;
        try {
            delivered = ports.downloads.deliver(dataset, format, fileName, valid, title);
        } catch (Exception e) {
            error("[BPM] Download: falha ao entregar \"" + fileName + "\": " + e.getMessage());
            noteIssue("Download: " + e.getMessage());
            return;
        }
        info("[BPM] Download \"" + fileName + "\" entregue a " + delivered + " usuário(s).");

        // aviso por e-mail (opcional; desmarcado por padrão): a pessoa só vê o arquivo ao abrir a Central
        if (d.path("downloadNotify").asBoolean(false)) {
            try {
                String to = ports.recipients.resolveSystem(d);
                if (to != null && !to.isEmpty() && ports.mail != null) {
                    ports.mail.send(to, clip("Arquivo disponível: " + fileName, 200), "O arquivo <b>" + escapeHtml(fileName) + "</b> já está na sua Central de Downloads.", "free");
                }
            } catch (Exception e) {
                error("[BPM] Download: erro ao avisar por e-mail: " + e.getMessage());
                noteIssue("Aviso do download por e-mail: " + e.getMessage());
            }
        }
    }

    private static final int QUERY_DEFAULT_ROWS = 200;
    private static final int QUERY_MAX_ROWS = 5000;
    private static final int QUERY_BODY_COLS = 12; // teto de colunas na tabela do corpo do e-mail
    private static final int QUERY_BODY_BYTES = 90000; // o Gmail corta a mensagem perto de 100 KB
    private static final int QUERY_BODY_ROWS = 1000;
    private static final long QUERY_TIMEOUT_MS = 60000;
    private static final int QUERY_MAX_ORDERS = 5;
    private static final int QUERY_MAX_JOIN_DEPTH = 4;
    private static final int APPROVAL_CTX_BYTES = 60000; // tamanho máximo do que é guardado para retomar o fluxo (resultados de consultas)
    private static final Set<String> QUERY_OPS = Set.of("=", "==", "!=", "<>", ">", "<", ">=", "<=");
    private static final Pattern DATASET_NAME = Pattern.compile("^[a-z][a-z0-9_]{0,30}$");
    private static final Pattern VIRT_NAME = Pattern.compile("^virt_[A-Za-z0-9]+$");
    private static final Pattern REL_NAME = Pattern.compile("^rel_[A-Za-z0-9_]+$");
    private static final Pattern NUMERIC_TYPE = Pattern.compile("numeric|decimal|double|real|float|money", Pattern.CASE_INSENSITIVE);
    private static final Pattern INTEGER_TYPE = Pattern.compile("^(small|big)?int(eger)?\\d*$|serial", Pattern.CASE_INSENSITIVE);
    private static final Pattern DATE_TYPE = Pattern.compile("date|time", Pattern.CASE_INSENSITIVE);
    private static final java.util.concurrent.ExecutorService QUERY_POOL = java.util.concurrent.Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "bpm-query");
        t.setDaemon(true);
        return t;
    });

    /** Nome do resultado da consulta ({{nome.tabela}}): minúsculas, números e "_". */
    static String datasetNameOf(String name) {
        String n = name == null ? "" : name.trim().toLowerCase(Locale.ROOT);
        return DATASET_NAME.matcher(n).matches() ? n : "consulta";
    }

    /** Espera a consulta no máximo QUERY_TIMEOUT_MS; passado disso desiste (ela não segura o app para sempre). */
    private <T> T withTimeout(java.util.concurrent.Callable<T> call, String message) throws Exception {
        java.util.concurrent.Future<T> f = QUERY_POOL.submit(call);
        try {
            return f.get(QUERY_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.TimeoutException e) {
            f.cancel(true);
            throw new IllegalStateException(message);
        } catch (java.util.concurrent.ExecutionException e) {
            Throwable t = e.getCause();
            if (t instanceof Exception) throw (Exception) t;
            throw e;
        }
    }

    /** Data relativa de um filtro ("agora menos N horas/dias/semanas/meses" ou o início de hoje, da semana (segunda), do mês, do ano...). null se o tipo é desconhecido. */
    static java.sql.Timestamp relativeDate(JsonNode cfg, LocalDateTime now) {
        String kind = str(cfg, "relKind");
        if (kind == null) return null;
        LocalDateTime d;
        switch (kind) {
            case "now_minus": {
                double raw = jsNumber(fromJson(cfg.get("relAmount")));
                long n = (long) Math.max(0, Math.min(100000, Double.isNaN(raw) ? 0 : raw));
                String unit = str(cfg, "relUnit");
                if ("hours".equals(unit)) d = now.minusHours(n);
                else if ("weeks".equals(unit)) d = now.minusWeeks(n);
                else if ("months".equals(unit)) d = now.minusMonths(n);
                else d = now.minusDays(n);
                break;
            }
            case "start_of_today": d = now.toLocalDate().atStartOfDay(); break;
            case "start_of_week": d = now.toLocalDate().minusDays(now.getDayOfWeek().getValue() - 1L).atStartOfDay(); break;
            case "start_of_last_week": d = now.toLocalDate().minusDays(now.getDayOfWeek().getValue() - 1L + 7).atStartOfDay(); break;
            case "start_of_month": d = now.toLocalDate().withDayOfMonth(1).atStartOfDay(); break;
            case "start_of_last_month": d = now.toLocalDate().withDayOfMonth(1).minusMonths(1).atStartOfDay(); break;
            case "start_of_year": d = now.toLocalDate().withDayOfYear(1).atStartOfDay(); break;
            default: return null;
        }
        return java.sql.Timestamp.valueOf(d);
    }

    /** 1234.5 → "1.234,50" (formato brasileiro). */
    static String fmtNumber(Object value, int decimals) {
        double n = jsNumber(value);
        if (Double.isNaN(n) || Double.isInfinite(n)) return jsString(value);
        String[] parts = new BigDecimal(Math.abs(n)).setScale(decimals, java.math.RoundingMode.HALF_UP).toPlainString().split("\\.");
        StringBuilder in = new StringBuilder();
        String digits = parts[0];
        for (int i = 0; i < digits.length(); i++) {
            if (i > 0 && (digits.length() - i) % 3 == 0) in.append('.');
            in.append(digits.charAt(i));
        }
        return (n < 0 ? "-" : "") + in + (parts.length > 1 ? "," + parts[1] : "");
    }

    /** Valor de uma célula para ler na tela/e-mail, conforme o tipo da coluna. */
    static String formatCell(Object value, String type) {
        if (value == null || value == UNDEF) return "";
        String t = type == null ? "" : type;
        if (isDate(value)) return humanDate(value);
        if (value instanceof Boolean) return ((Boolean) value) ? "Sim" : "Não";
        if (NUMERIC_TYPE.matcher(t).find()) return fmtNumber(value, 2);
        if (INTEGER_TYPE.matcher(t).find()) return fmtNumber(value, 0);
        if (DATE_TYPE.matcher(t).find() && value instanceof String) {
            String s = ((String) value).trim();
            try { return humanDate(OffsetDateTime.parse(s)); } catch (Exception e) { /* tenta outros formatos */ }
            try { return humanDate(LocalDateTime.parse(s)); } catch (Exception e) { /* tenta outros formatos */ }
            try { return humanDate(LocalDate.parse(s)); } catch (Exception e) { /* texto comum */ }
        }
        return jsString(value);
    }

    /**
     * Tabela HTML do resultado, para o corpo do e-mail (sem quebras de linha). A planilha anexa leva todas as colunas e linhas; o corpo é um
     * resumo com dois limites: colunas (as marcadas, até QUERY_BODY_COLS) e tamanho (as linhas entram até QUERY_BODY_BYTES).
     */
    @SuppressWarnings("unchecked")
    static String buildHtmlTable(Map<String, Object> dataset, int maxRows) {
        List<Map<String, Object>> allCols = dataset.get("columns") instanceof List ? (List<Map<String, Object>>) dataset.get("columns") : new ArrayList<>();
        List<Map<String, Object>> allRows = dataset.get("rows") instanceof List ? (List<Map<String, Object>>) dataset.get("rows") : new ArrayList<>();
        boolean explicit = false;
        for (Map<String, Object> c : allCols) if (c != null && c.get("body") instanceof Boolean) explicit = true;
        List<Map<String, Object>> cols = new ArrayList<>();
        for (Map<String, Object> c : allCols) {
            if (cols.size() >= QUERY_BODY_COLS) break;
            if (!explicit || !Boolean.FALSE.equals(c.get("body"))) cols.add(c);
        }
        if (allRows.isEmpty()) return "<p>Nenhum registro encontrado.</p>";
        String cell = "border:1px solid #e2e8f0;font-size:12px";
        String th = "style=\"text-align:left;background:#f1f5f9;" + cell + "\"";
        StringBuilder head = new StringBuilder("<tr>");
        boolean[] numeric = new boolean[cols.size()];
        for (int i = 0; i < cols.size(); i++) {
            Map<String, Object> c = cols.get(i);
            String label = c.get("label") != null && !String.valueOf(c.get("label")).isEmpty() ? String.valueOf(c.get("label")) : String.valueOf(c.get("key"));
            head.append("<th ").append(th).append(">").append(escapeHtml(label)).append("</th>");
            String type = c.get("type") == null ? "" : String.valueOf(c.get("type"));
            numeric[i] = NUMERIC_TYPE.matcher(type).find() || INTEGER_TYPE.matcher(type).find();
        }
        head.append("</tr>");
        List<String> bodyRows = new ArrayList<>();
        int used = 0;
        for (int r = 0; r < allRows.size() && r < maxRows; r++) {
            Map<String, Object> row = allRows.get(r);
            StringBuilder tr = new StringBuilder("<tr>");
            for (int i = 0; i < cols.size(); i++) {
                Map<String, Object> c = cols.get(i);
                Object v = row.get(String.valueOf(c.get("key")));
                tr.append("<td style=\"").append(cell).append(numeric[i] ? ";text-align:right" : "").append("\">")
                    .append(escapeHtml(formatCell(v, c.get("type") == null ? "" : String.valueOf(c.get("type"))))).append("</td>");
            }
            tr.append("</tr>");
            if (!bodyRows.isEmpty() && used + tr.length() > QUERY_BODY_BYTES) break;
            used += tr.length();
            bodyRows.add(tr.toString());
        }
        String more = allRows.size() > bodyRows.size() ? "<p style=\"font-size:12px;color:#64748b\">Mostrando " + bodyRows.size() + " de " + allRows.size() + " linhas.</p>" : "";
        String fewer = cols.size() < allCols.size() ? "<p style=\"font-size:12px;color:#64748b\">Mostrando " + cols.size() + " de " + allCols.size() + " colunas.</p>" : "";
        String minWidth = cols.size() > 4 ? "min-width:" + (cols.size() * 110) + "px;" : "";
        return "<div style=\"overflow-x:auto;max-width:100%\"><table cellpadding=\"6\" cellspacing=\"0\" style=\"border-collapse:collapse;width:100%;" + minWidth + "\">" + head + String.join("", bodyRows) + "</table></div>" + more + fewer;
    }

    /** Mapa mutável de pares chave/valor, na ordem dada. */
    private static Map<String, Object> kvMap(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(String.valueOf(kv[i]), kv[i + 1]);
        return m;
    }

    private static String textOf(JsonNode n) {
        return n == null || n.isNull() || n.isMissingNode() ? "" : n.isTextual() ? n.asText() : n.toString();
    }

    /**
     * Ação "Consultar dados": lê linhas do banco (SÓ LEITURA) e guarda o resultado na execução para as ações seguintes ({{nome.tabela}}, {{nome.total}}).
     * O SQL é montado só com tabelas dos modelos do projeto, colunas validadas e valores como parâmetros; há limite de linhas e de tempo.
     * Porte de runQueryAction de cli/bpmCore.js. Devolve false quando o fluxo não deve seguir (sem resultado e "parar se vazio" ligado).
     */
    private boolean runQueryAction(JsonNode node, String triggerTable, Map<String, Object> triggerData) throws Exception {
        JsonNode d = node.path("data");
        String name = datasetNameOf(str(d, "queryName"));
        String modelId = str(d, "queryModelId");
        String table = modelId == null || modelId.isEmpty() ? null : getModelTable(modelId);
        if (table == null || strictIdent(table) == null || !ports.models.isKnownTable(table)) throw new IllegalStateException("Consultar dados: escolha uma tabela do projeto.");

        final boolean oracle = oracle();
        final List<Object> params = new ArrayList<>();
        java.util.function.Function<Object, String> bind = v -> { params.add(v); return (oracle ? ":" : "$") + params.size(); };

        // campos calculados do caso de uso (compilados pelo Studio) usados em colunas, filtros, valor agregado ou ordem
        JsonNode virtuals = d.get("queryVirtuals") != null && d.get("queryVirtuals").isObject() ? d.get("queryVirtuals") : mapper.createObjectNode();
        java.util.function.Predicate<String> isVirtual = f -> f != null && VIRT_NAME.matcher(f).matches() && virtuals.has(f) && !virtuals.get(f).isNull();
        String groupField = strictIdent(str(d, "queryGroupBy"));
        boolean grouping = groupField != null;
        if (grouping && isVirtual.test(groupField)) throw new IllegalStateException("Consultar dados: não dá para agrupar por um campo calculado (use-o como valor a somar ou calcular).");
        String aggRaw = str(d, "queryAggregate");
        String aggFnName = aggRaw != null && AGG_FNS.containsKey(aggRaw) ? aggRaw : "count";
        String aggField = grouping && !"count".equals(aggFnName) ? strictIdent(str(d, "queryAggregateField")) : null;

        // ordem do resultado: lista de critérios [{ field, dir }] (até QUERY_MAX_ORDERS, sem repetir campo); fluxos antigos guardam um só (queryOrderBy + queryOrderDir)
        List<String[]> orderList = new ArrayList<>();
        if (!grouping) {
            List<JsonNode> src = new ArrayList<>();
            if (d.get("queryOrders") != null && d.get("queryOrders").isArray()) d.get("queryOrders").forEach(src::add);
            else {
                com.fasterxml.jackson.databind.node.ObjectNode one = mapper.createObjectNode();
                if (d.get("queryOrderBy") != null) one.set("field", d.get("queryOrderBy"));
                if (d.get("queryOrderDir") != null) one.set("dir", d.get("queryOrderDir"));
                src.add(one);
            }
            for (JsonNode o : src) {
                String f = strictIdent(str(o, "field"));
                if (f == null) continue;
                boolean dup = false;
                for (String[] x : orderList) if (x[0].equals(f)) dup = true;
                if (dup) continue;
                if (orderList.size() >= QUERY_MAX_ORDERS) break;
                orderList.add(new String[]{f, "desc".equalsIgnoreCase(str(o, "dir")) ? "DESC" : "ASC"});
            }
        }
        List<JsonNode> cols = new ArrayList<>();
        if (!grouping && d.get("queryColumns") != null && d.get("queryColumns").isArray()) {
            for (JsonNode c : d.get("queryColumns")) if (strictIdent(str(c, "field")) != null) cols.add(c);
        }

        // campos de tabelas relacionadas (ex.: nome do cliente do pedido): LEFT JOIN pela chave estrangeira; vêm como colunas extras
        JsonNode joins = d.get("queryJoins") != null && d.get("queryJoins").isObject() ? d.get("queryJoins") : mapper.createObjectNode();
        java.util.function.Predicate<String> isJoined = f -> f != null && REL_NAME.matcher(f).matches() && joins.has(f) && !joins.get(f).isNull();
        Set<String> usedJoins = new java.util.LinkedHashSet<>();
        Map<String, String> joinAlias = new LinkedHashMap<>();
        java.util.function.Consumer<String> noteJoin = f -> { if (isJoined.test(f) && !usedJoins.contains(f)) { usedJoins.add(f); joinAlias.put(f, "rel" + usedJoins.size()); } };
        for (JsonNode c : cols) noteJoin.accept(str(c, "field"));
        JsonNode qf = d.get("queryFilters") != null && d.get("queryFilters").isArray() ? d.get("queryFilters") : mapper.createArrayNode();
        for (JsonNode f : qf) noteJoin.accept(strictIdent(str(f, "field")));
        for (String[] o : orderList) noteJoin.accept(o[0]);

        Set<String> used = new java.util.LinkedHashSet<>();
        for (JsonNode c : cols) if (isVirtual.test(str(c, "field"))) used.add(str(c, "field"));
        for (JsonNode f : qf) { String fl = strictIdent(str(f, "field")); if (isVirtual.test(fl)) used.add(fl); }
        if (aggField != null && isVirtual.test(aggField)) used.add(aggField);
        for (String[] o : orderList) if (isVirtual.test(o[0])) used.add(o[0]);
        final boolean wrapped = !used.isEmpty() || !usedJoins.isEmpty();
        java.util.function.Function<String, String> outer = f -> "\"q\".\"" + (joinAlias.containsKey(f) ? joinAlias.get(f) : f) + "\""; // coluna da camada externa
        java.util.function.Function<String, String> plain = f -> wrapped ? "\"t\".\"" + f + "\"" : "\"" + f + "\"";
        java.util.function.Function<String, String> colRef = f -> wrapped ? outer.apply(f) : "\"" + f + "\"";

        // filtros (os de campo calculado ou relacionado vão para a camada externa)
        List<String> innerWhere = new ArrayList<>();
        List<String> outerWhere = new ArrayList<>();
        for (JsonNode f : qf) {
            String field = strictIdent(str(f, "field"));
            if (field == null) continue;
            Object value;
            if ("relative".equals(str(f, "valueType"))) {
                value = relativeDate(f, LocalDateTime.now());
                if (value == null) continue;
            } else {
                value = replaceVariables(textOf(f.get("value")), triggerTable, triggerData);
            }
            boolean virt = isVirtual.test(field) || isJoined.test(field);
            String ref = virt ? outer.apply(field) : plain.apply(field);
            String op0 = str(f, "operator");
            String cond;
            if ("contains".equals(op0)) {
                String like = bind.apply("%" + jsString(value) + "%");
                cond = oracle ? "LOWER(" + ref + ") LIKE LOWER(" + like + ")" : "CAST(" + ref + " AS text) ILIKE " + like;
            } else {
                String op = op0 == null || op0.isEmpty() ? "=" : ("==".equals(op0) ? "=" : op0);
                if (!QUERY_OPS.contains(op)) continue;
                cond = ref + " " + op + " " + bind.apply(value);
            }
            (virt ? outerWhere : innerWhere).add(cond);
        }

        double limRaw = jsNumber(fromJson(d.get("queryLimit")));
        long limFloor = Double.isNaN(limRaw) || Double.isInfinite(limRaw) ? 0 : (long) Math.floor(limRaw);
        int limit = (int) Math.max(1, Math.min(QUERY_MAX_ROWS, limFloor == 0 ? QUERY_DEFAULT_ROWS : limFloor));
        String limitSql = oracle ? " FETCH FIRST " + limit + " ROWS ONLY" : " LIMIT " + limit;
        boolean descDir = "desc".equalsIgnoreCase(str(d, "queryOrderDir"));

        // origem: a tabela, ou (com campo calculado/relacionado) a tabela com os cálculos e as junções como colunas extras
        String from;
        if (wrapped) {
            List<String> extra = new ArrayList<>();
            for (String key : used) extra.add(virtualFieldSql(virtuals.get(key), "t") + " AS \"" + key + "\"");
            // cada campo relacionado é um caminho de saltos "chave estrangeira -> chave da tabela seguinte" (até QUERY_MAX_JOIN_DEPTH): sempre "muitos para um"
            List<String> joinSql = new ArrayList<>();
            Map<String, String> prefixAlias = new LinkedHashMap<>();
            for (String key : usedJoins) {
                JsonNode spec = joins.get(key);
                List<JsonNode> hops = new ArrayList<>();
                if (spec.get("path") != null && spec.get("path").isArray() && spec.get("path").size() > 0) spec.get("path").forEach(hops::add);
                else hops.add(spec);
                String col = strictIdent(str(spec, "field"));
                if (col == null) throw new IllegalStateException("Consultar dados: campo de tabela relacionada inválido.");
                if (hops.size() > QUERY_MAX_JOIN_DEPTH) throw new IllegalStateException("Consultar dados: relacionamentos encadeados demais (máximo de " + QUERY_MAX_JOIN_DEPTH + " níveis).");
                String prevAlias = "t";
                StringBuilder prefix = new StringBuilder();
                for (JsonNode hop : hops) {
                    String fk = strictIdent(str(hop, "fk"));
                    String pkRaw = str(hop, "pk");
                    String pk = strictIdent(pkRaw == null || pkRaw.isEmpty() ? "id" : pkRaw);
                    String hopModel = str(hop, "modelId");
                    String target = hopModel == null || hopModel.isEmpty() ? null : getModelTable(hopModel);
                    if (fk == null || pk == null || target == null || strictIdent(target) == null || !ports.models.isKnownTable(target)) throw new IllegalStateException("Consultar dados: campo de tabela relacionada inválido.");
                    prefix.append("/").append(fk).append(">").append(target);
                    String alias = prefixAlias.get(prefix.toString());
                    if (alias == null) {
                        alias = "j" + (prefixAlias.size() + 1);
                        prefixAlias.put(prefix.toString(), alias);
                        joinSql.add(" LEFT JOIN \"" + target + "\" \"" + alias + "\" ON \"" + alias + "\".\"" + pk + "\" = \"" + prevAlias + "\".\"" + fk + "\"");
                    }
                    prevAlias = alias;
                }
                extra.add("\"" + prevAlias + "\".\"" + col + "\" AS \"" + joinAlias.get(key) + "\"");
            }
            String innerSql = "SELECT \"t\".*, " + String.join(", ", extra) + " FROM \"" + table + "\" \"t\"" + String.join("", joinSql) + (innerWhere.isEmpty() ? "" : " WHERE " + String.join(" AND ", innerWhere));
            from = "(" + innerSql + ") \"q\"";
        } else {
            from = "\"" + table + "\"";
        }
        String whereSql = wrapped
            ? (outerWhere.isEmpty() ? "" : " WHERE " + String.join(" AND ", outerWhere))
            : (innerWhere.isEmpty() ? "" : " WHERE " + String.join(" AND ", innerWhere));

        String sql;
        List<Map<String, Object>> columns = new ArrayList<>();
        if (grouping) {
            // agrupar e calcular: uma linha por grupo
            if (!"count".equals(aggFnName) && aggField == null) throw new IllegalStateException("Consultar dados: escolha o campo a somar, calcular a média ou comparar.");
            String expr = "count".equals(aggFnName) ? "COUNT(*)" : AGG_FNS.get(aggFnName) + "(" + colRef.apply(aggField) + ")";
            String orderDir = !descDir && d.get("queryOrderDir") != null && !textOf(d.get("queryOrderDir")).isEmpty() ? "ASC" : "DESC";
            sql = "SELECT " + colRef.apply(groupField) + " AS \"grupo\", " + expr + " AS \"valor\" FROM " + from + whereSql + " GROUP BY " + colRef.apply(groupField) + " ORDER BY \"valor\" " + orderDir + limitSql;
            String gt = str(d, "queryGroupTitle");
            String vt = str(d, "queryValueTitle");
            String vType = str(d, "queryValueType");
            columns.add(kvMap("key", "grupo", "label", gt != null && !gt.isEmpty() ? gt : "Grupo", "type", "text"));
            columns.add(kvMap("key", "valor", "label", vt != null && !vt.isEmpty() ? vt : ("count".equals(aggFnName) ? "Quantidade" : "Total"), "type", "count".equals(aggFnName) ? "integer" : (vType != null && !vType.isEmpty() ? vType : "numeric")));
        } else {
            if (cols.isEmpty()) throw new IllegalStateException("Consultar dados: escolha ao menos uma coluna.");
            List<String> sel = new ArrayList<>();
            for (JsonNode c : cols) sel.add(colRef.apply(str(c, "field")));
            List<String> ord = new ArrayList<>();
            for (String[] o : orderList) ord.add(colRef.apply(o[0]) + " " + o[1]);
            sql = "SELECT " + String.join(", ", sel) + " FROM " + from + whereSql + (ord.isEmpty() ? "" : " ORDER BY " + String.join(", ", ord)) + limitSql;
            for (JsonNode c : cols) {
                String field = str(c, "field");
                String label = str(c, "label");
                String type = str(c, "type");
                Map<String, Object> col = kvMap("key", field, "label", label != null && !label.isEmpty() ? label : field, "type", isVirtual.test(field) ? "numeric" : (type != null && !type.isEmpty() ? type : "text"));
                if (c.get("body") != null && c.get("body").isBoolean()) col.put("body", c.get("body").asBoolean());
                columns.add(col);
            }
        }

        final String fsql = sql;
        info("[BPM] Consultando dados: " + fsql);
        String timeoutMsg = "Consultar dados: tempo limite de " + (QUERY_TIMEOUT_MS / 1000) + " s atingido.";
        List<Map<String, Object>> raw = withTimeout(() -> executeQuery(fsql, params), timeoutMsg);
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Map<String, Object> r : raw) {
            Map<String, Object> row = new LinkedHashMap<>();
            for (Map.Entry<String, Object> e : r.entrySet()) row.put(oracle ? e.getKey().toLowerCase(Locale.ROOT) : e.getKey(), e.getValue());
            rows.add(row);
        }
        // campos relacionados voltam com o apelido curto da junção: devolve a chave que a coluna do resultado usa
        for (Map.Entry<String, String> je : joinAlias.entrySet()) for (Map<String, Object> r : rows) r.put(je.getKey(), r.get(je.getValue()));

        // mostra o nome (em vez do id) quando o grupo é uma chave estrangeira
        String labelModel = str(d, "queryGroupLabelModelId");
        String labelField = strictIdent(str(d, "queryGroupLabelField"));
        if (grouping && labelModel != null && !labelModel.isEmpty() && labelField != null) {
            String labelTable = getModelTable(labelModel);
            List<Object> ids = new ArrayList<>();
            for (Map<String, Object> r : rows) { Object g = r.get("grupo"); if (g != null && !ids.contains(g)) ids.add(g); }
            if (labelTable != null && strictIdent(labelTable) != null && ports.models.isKnownTable(labelTable) && !ids.isEmpty()) {
                List<String> marks = new ArrayList<>();
                for (int i = 0; i < ids.size(); i++) marks.add((oracle ? ":" : "$") + (i + 1));
                final String lsql = "SELECT " + idCol() + ", \"" + labelField + "\" AS \"rotulo\" FROM \"" + labelTable + "\" WHERE " + idCol() + " IN (" + String.join(",", marks) + ")";
                List<Map<String, Object>> labelRows = withTimeout(() -> executeQuery(lsql, ids), timeoutMsg);
                Map<String, Object> byId = new LinkedHashMap<>();
                for (Map<String, Object> lr : labelRows) {
                    Object lid = rowField(lr, "id");
                    Object lab = rowField(lr, "rotulo");
                    byId.put(jsString(lid), lab == UNDEF ? null : lab);
                }
                for (Map<String, Object> r : rows) {
                    Object found = byId.get(jsString(r.get("grupo")));
                    if (found != null) r.put("grupo", found);
                }
            }
        }

        Map<String, Object> dataset = new LinkedHashMap<>();
        dataset.put("name", name);
        dataset.put("columns", columns);
        dataset.put("rows", rows);
        dataset.put("total", rows.size());
        RunCtx rc = runCtx.get();
        if (rc != null) rc.datasets.put(name, dataset);
        info("[BPM] Consulta \"" + name + "\": " + rows.size() + " linha(s).");

        if (truthy(d.get("querySkipWhenEmpty")) && rows.isEmpty()) {
            info("[BPM] Consulta \"" + name + "\" sem resultado: o fluxo não continua.");
            return false;
        }
        return true;
    }

    // ───────────────────────── campo calculado nas condições ─────────────────────────

    private static final Map<String, String> AGG_FNS = Map.of("count", "COUNT", "sum", "SUM", "avg", "AVG", "min", "MIN", "max", "MAX");
    private static final Pattern STRICT_IDENT = Pattern.compile("^[A-Za-z_][A-Za-z0-9_]*$");
    private static final Pattern PLAIN_NUMBER = Pattern.compile("^\\d+(\\.\\d+)?$");

    static String strictIdent(String name) {
        return name != null && STRICT_IDENT.matcher(name).matches() ? name : null;
    }

    /**
     * SQL de um campo calculado, já compilado pelo Studio: uma agregação sobre a tabela filha (subconsulta correlacionada) ou uma fórmula linha a
     * linha. Tudo é validado de novo aqui: o motor nunca interpreta fórmula livre, só colunas (identificadores), números e + - * / ( ).
     * Igual a virtualFieldSql de cli/bpmCore.js.
     */
    private String virtualFieldSql(JsonNode spec, String alias) {
        JsonNode expr = spec == null ? null : spec.get("expr");
        if (spec == null || !spec.isObject() || expr == null || !expr.isArray() || expr.size() == 0 || expr.size() > 200) {
            throw new IllegalStateException("Consultar dados: campo calculado inválido.");
        }
        JsonNode fnNode = spec.get("fn");
        boolean aggregated = fnNode != null && !fnNode.isNull() && !fnNode.asText().isEmpty();
        if (!aggregated) {
            String sql = exprSql(expr, alias);
            return "(" + sql + ")";
        }
        String fn = AGG_FNS.get(fnNode.asText());
        String child = strictIdent(str(spec, "childTable"));
        String fk = strictIdent(str(spec, "fk"));
        String localKey = strictIdent(str(spec, "localKey"));
        if (fn == null || child == null || fk == null || localKey == null || !ports.models.isKnownTable(child)) {
            throw new IllegalStateException("Consultar dados: campo calculado com relação inválida.");
        }
        String e = exprSql(expr, "c");
        String agg = "count".equals(fnNode.asText()) ? "COUNT(*)" : "sum".equals(fnNode.asText()) ? "COALESCE(SUM(" + e + "), 0)" : fn + "(" + e + ")";
        return "(SELECT " + agg + " FROM \"" + child + "\" \"c\" WHERE \"c\".\"" + fk + "\" = \"" + alias + "\".\"" + localKey + "\")";
    }

    private String exprSql(JsonNode expr, String prefix) {
        int depth = 0;
        List<String> out = new ArrayList<>();
        for (JsonNode tk : expr) {
            String t = str(tk, "t");
            String v = str(tk, "v");
            if ("col".equals(t) && strictIdent(v) != null) {
                out.add("\"" + prefix + "\".\"" + v + "\"");
            } else if ("num".equals(t) && v != null && PLAIN_NUMBER.matcher(v).matches()) {
                out.add(v);
            } else if ("op".equals(t) && v != null && List.of("+", "-", "*", "/", "(", ")").contains(v)) {
                if (v.equals("(")) depth++;
                if (v.equals(")")) depth--;
                if (depth < 0) throw new IllegalStateException("Consultar dados: fórmula do campo calculado com parênteses errados.");
                out.add(v);
            } else {
                throw new IllegalStateException("Consultar dados: fórmula do campo calculado com termo inválido.");
            }
        }
        if (depth != 0) throw new IllegalStateException("Consultar dados: fórmula do campo calculado com parênteses errados.");
        return String.join(" ", out);
    }

    /**
     * Regras "Campo calculado" do nó (source = "calc", calc = { fn, childTable, fk, localKey, expr }): calcula, no banco, o valor para o registro atual e o
     * guarda na execução para o avaliador (que é síncrono). Precisa do registro NO BANCO: vale em "Ao criar/editar/excluir" e em "Antes de editar";
     * em "Antes de criar" o registro ainda não existe e o cálculo é feito sobre os itens em memória (calcInMemory).
     */
    private void prepareCalcRules(JsonNode node, String triggerTable, Map<String, Object> triggerData) {
        RunCtx ctx = runCtx.get();
        if (ctx == null) return;
        JsonNode groups = arr(node.path("data"), "conditionGroups");
        if (groups == null) return;
        for (JsonNode g : groups) {
            JsonNode rules = arr(g, "rules");
            if (rules == null) continue;
            for (JsonNode rule : rules) {
                if (!"calc".equals(str(rule, "source"))) continue;
                ctx.calc.put(rule, calcValue(rule.get("calc"), triggerTable, triggerData));
            }
        }
    }

    private Object calcValue(JsonNode spec, String triggerTable, Map<String, Object> triggerData) {
        try {
            String table = strictIdent(triggerTable);
            Object id = rowField(triggerData, "id");
            if (table == null || id == UNDEF || id == null || String.valueOf(id).isEmpty()) return calcInMemory(spec, triggerData); // registro ainda não existe ("Antes de criar"): usa o documento em memória
            String sub = virtualFieldSql(spec, "t");
            String idCol = oracle() ? "id" : "\"id\"";
            String sql = "SELECT " + sub + " AS \"v\" FROM \"" + table + "\" \"t\" WHERE \"t\"." + idCol + " = " + ph(1) + " " + (oracle() ? "FETCH FIRST 1 ROWS ONLY" : "LIMIT 1");
            List<Object> p = new ArrayList<>();
            p.add(id);
            List<Map<String, Object>> rows = executeQuery(sql, p);
            if (rows.isEmpty()) return UNDEF;
            Object v = rowField(rows.get(0), "v");
            if (v == null || v == UNDEF) return null;
            if (v instanceof Number) return ((Number) v).doubleValue();
            double n = jsNumber(v);
            return String.valueOf(v).trim().isEmpty() || Double.isNaN(n) || Double.isInfinite(n) ? v : n; // o resultado de uma agregação é número (o PostgreSQL o devolve como texto)
        } catch (Exception e) {
            error("[BPM] Campo calculado: " + e.getMessage());
            noteIssue("Campo calculado: " + e.getMessage());
            return UNDEF;
        }
    }

    /**
     * Campo calculado sobre o documento EM MEMÓRIA (gatilho "Antes de criar", em que o registro ainda não existe no banco). Igual a calcInMemory de
     * cli/bpmCore.js: a mesma conta da subconsulta (Soma, Média, Máximo, Mínimo, Contagem) sobre os itens que a tela mandou em "_details" (linhas criadas
     * sozinhas e não tocadas ficam de fora). Fórmula sem função usa os campos do próprio registro. Sem "_details", vale "ausente". Vazio ou não numérico
     * vale nulo (como o NULL do SQL); divisão por zero vale nulo.
     */
    private Object calcInMemory(JsonNode spec, Map<String, Object> triggerData) {
        JsonNode expr = spec == null ? null : spec.get("expr");
        if (spec == null || !spec.isObject() || expr == null || !expr.isArray() || expr.size() == 0 || expr.size() > 200) {
            throw new IllegalStateException("Campo calculado inválido.");
        }
        int depth = 0;
        List<String[]> toks = new ArrayList<>();
        for (JsonNode tk : expr) {
            String t = str(tk, "t");
            String v = str(tk, "v");
            if ("col".equals(t) && strictIdent(v) != null) {
                toks.add(new String[] { "col", v });
            } else if ("num".equals(t) && v != null && PLAIN_NUMBER.matcher(v).matches()) {
                toks.add(new String[] { "num", v });
            } else if ("op".equals(t) && v != null && List.of("+", "-", "*", "/", "(", ")").contains(v)) {
                if (v.equals("(")) depth++;
                if (v.equals(")")) depth--;
                if (depth < 0) throw new IllegalStateException("Campo calculado: fórmula com parênteses errados.");
                toks.add(new String[] { "op", v });
            } else {
                throw new IllegalStateException("Campo calculado: fórmula com termo inválido.");
            }
        }
        if (depth != 0) throw new IllegalStateException("Campo calculado: fórmula com parênteses errados.");
        JsonNode fnNode = spec.get("fn");
        boolean aggregated = fnNode != null && !fnNode.isNull() && !fnNode.asText().isEmpty();
        if (!aggregated) return triggerData == null ? UNDEF : roundCalc(evalCalcRow(toks, triggerData));
        String fn = fnNode.asText();
        String child = strictIdent(str(spec, "childTable"));
        if (!AGG_FNS.containsKey(fn) || child == null) throw new IllegalStateException("Campo calculado com relação inválida.");
        Object details = triggerData == null ? UNDEF : rowField(triggerData, "_details");
        if (!(details instanceof List)) return UNDEF;
        List<Map<String, Object>> rows = new ArrayList<>();
        for (Object o : (List<?>) details) {
            if (!(o instanceof Map)) continue;
            @SuppressWarnings("unchecked") Map<String, Object> d = (Map<String, Object>) o;
            String model = String.valueOf(rowField(d, "model_name") == UNDEF || rowField(d, "model_name") == null ? "" : rowField(d, "model_name"));
            if (!model.substring(model.lastIndexOf('.') + 1).equalsIgnoreCase(child)) continue;
            Object sub = d.get("_details");
            boolean hasSub = sub instanceof List && !((List<?>) sub).isEmpty();
            if (Boolean.TRUE.equals(d.get("_isNew")) && Boolean.TRUE.equals(d.get("_auto")) && !Boolean.TRUE.equals(d.get("_touched")) && !hasSub) continue; // linha criada sozinha, sem toque
            rows.add(d);
        }
        if (fn.equals("count")) return (double) rows.size();
        List<Double> vals = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            Double v = evalCalcRow(toks, r);
            if (v != null) vals.add(v);
        }
        double total = 0;
        for (double v : vals) total += v;
        if (fn.equals("sum")) return roundCalc(total);
        if (vals.isEmpty()) return null;
        if (fn.equals("avg")) return roundCalc(total / vals.size());
        double best = vals.get(0);
        for (double v : vals) best = fn.equals("min") ? Math.min(best, v) : Math.max(best, v);
        return best;
    }

    private static Double roundCalc(Double x) {
        if (x == null) return null;
        return Double.isFinite(x) && Math.abs(x) < 1e8 ? Math.round(x * 1e10) / 1e10 : x;
    }

    private static Double calcNum(Object v) {
        if (v == UNDEF || v == null) return null;
        if (v instanceof String && ((String) v).trim().isEmpty()) return null;
        double d = jsNumber(v);
        return Double.isNaN(d) || Double.isInfinite(d) ? null : d;
    }

    /** Valor da fórmula numa linha (precedência de * e / sobre + e -; nulo se algum termo é vazio, como no SQL). */
    private Double evalCalcRow(List<String[]> toks, Map<String, Object> row) {
        int[] pos = { 0 };
        return calcSum(toks, row, pos);
    }

    private Double calcSum(List<String[]> toks, Map<String, Object> row, int[] pos) {
        Double a = calcProd(toks, row, pos);
        while (pos[0] < toks.size() && toks.get(pos[0])[0].equals("op") && (toks.get(pos[0])[1].equals("+") || toks.get(pos[0])[1].equals("-"))) {
            String op = toks.get(pos[0]++)[1];
            Double b = calcProd(toks, row, pos);
            a = a == null || b == null ? null : op.equals("+") ? a + b : a - b;
        }
        return a;
    }

    private Double calcProd(List<String[]> toks, Map<String, Object> row, int[] pos) {
        Double a = calcAtom(toks, row, pos);
        while (pos[0] < toks.size() && toks.get(pos[0])[0].equals("op") && (toks.get(pos[0])[1].equals("*") || toks.get(pos[0])[1].equals("/"))) {
            String op = toks.get(pos[0]++)[1];
            Double b = calcAtom(toks, row, pos);
            a = a == null || b == null ? null : op.equals("*") ? a * b : (b == 0 ? null : a / b);
        }
        return a;
    }

    private Double calcAtom(List<String[]> toks, Map<String, Object> row, int[] pos) {
        if (pos[0] >= toks.size()) return null;
        String[] t = toks.get(pos[0]++);
        if (t[0].equals("num")) return Double.parseDouble(t[1]);
        if (t[0].equals("col")) return calcNum(rowField(row, t[1]));
        if (t[1].equals("(")) { Double v = calcSum(toks, row, pos); pos[0]++; return v; }
        if (t[1].equals("-")) { Double v = calcAtom(toks, row, pos); return v == null ? null : -v; }
        if (t[1].equals("+")) return calcAtom(toks, row, pos);
        return null;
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
        if ("query".equals(type)) return runQueryAction(node, triggerTable, triggerData);
        if ("download".equals(type)) { runDownloadAction(data, triggerTable, triggerData); return true; }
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
                if (h.isObject()) h.properties().forEach(e -> headers.put(e.getKey(), e.getValue().asText()));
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
                    if (ports.recipients != null) {
                        try {
                            String r = ports.recipients.resolveSystem(data);
                            to = r == null ? "" : r;
                        } catch (Exception e) {
                            error("[BPM] Erro ao resolver destinatários do sistema: " + e.getMessage());
                        }
                    }
                    String specific = replaceVariables(str(data, "emailSpecificUsers"), triggerTable, triggerData, src.table, targetRow, false);
                    if (specific != null && !specific.isEmpty()) to = to.isEmpty() ? specific : to + "," + specific;
                    if (to.isEmpty()) {
                        String fallback = ports.mail != null ? ports.mail.fallbackTo() : "";
                        if (fallback != null && !fallback.isEmpty()) to = fallback;
                    }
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
                    List<Map<String, Object>> attachments = buildEmailAttachments(data);
                    String mailBody = (body == null ? "" : body).replace("\n", "<br/>");
                    if (attachments.isEmpty()) ports.mail.send(to, subject == null ? "" : subject, mailBody, template);
                    else ports.mail.send(to, subject == null ? "" : subject, mailBody, template, attachments);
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
        return traverseGraph(flowData, start, triggerTable, triggerData, null);
    }

    /** `resume` = "approved" ou "rejected": o nó inicial é um bloco de aprovação já decidido, e o fluxo segue SÓ pela saída da decisão. */
    private Walk traverseGraph(JsonNode flowData, JsonNode start, String triggerTable, Map<String, Object> triggerData, String resume) throws Exception {
        List<JsonNode> queue = new ArrayList<>();
        queue.add(start);
        int maxSteps = MAX_STEPS;
        while (!queue.isEmpty() && maxSteps > 0) {
            maxSteps--;
            JsonNode current = queue.remove(0);
            String type = str(current, "type");
            if ("condition".equals(type)) {
                prepareCalcRules(current, triggerTable, triggerData);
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
                if (resume != null && current == start) {
                    // retomada: segue SÓ pela saída da decisão tomada
                    queue.addAll(next(flowData, current, resume));
                } else {
                    requestApproval(current, triggerTable, triggerData, null); // pede a aprovação e PARA: nenhuma saída é seguida agora
                }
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
    private SyncResult traverseGraphSync(JsonNode flowData, JsonNode start, String triggerTable, Map<String, Object> triggerData, String actionType) throws Exception {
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
                prepareCalcRules(node, triggerTable, current);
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
                if ("hold".equals(str(node.path("data"), "approvalMode"))) {
                    // "só gravar após aprovar": a alteração fica retida na tarefa e o chamador NÃO grava; o fluxo continua só depois da decisão
                    HoldGroup group = holdGroupCtx.get();
                    BpmApprovalRetain.Kept kept = retain.request(node, triggerTable, current, actionType, group == null ? null : group.primary);
                    SyncResult r = new SyncResult();
                    r.data = current;
                    if (kept.block != null) {
                        r.success = false;
                        r.error = kept.block;
                        r.message = kept.block;
                        return r;
                    }
                    if (group != null) { if (group.primary == null) group.primary = kept.taskId; else group.peers.add(kept.taskId); }
                    r.held = mapOf("taskId", kept.taskId);
                    r.message = kept.message;
                    r.steps = MAX_STEPS - maxSteps;
                    return r;
                }
                if ("pending".equals(str(node.path("data"), "approvalMode"))) {
                    // "gravar como pendente": a edição entra, menos o campo de estado, que fica "aguardando" até a decisão
                    BpmApprovalHold.Held held = hold.holdByState(node, triggerTable, current, actionType);
                    if (held.block != null) {
                        SyncResult r = new SyncResult();
                        r.success = false;
                        r.data = current;
                        r.error = held.block;
                        r.message = held.block;
                        return r;
                    }
                    current = held.data;
                    if (held.message != null) finalMessage = held.message;
                    // as saídas "Aprovado" e "Rejeitado" só correm DEPOIS da decisão (a decisão retoma o fluxo); agora seguem só as ligações sem essas saídas
                    for (JsonNode e : arr(flowData, "edges")) {
                        if (!str(node, "id").equals(str(e, "source"))) continue;
                        String h = str(e, "sourceHandle");
                        if ("approved".equals(h) || "rejected".equals(h)) continue;
                        for (JsonNode n : arr(flowData, "nodes")) {
                            if (str(e, "target") != null && str(e, "target").equals(str(n, "id"))) { queue.add(n); break; }
                        }
                    }
                } else {
                    // a tela espera a resposta na hora: não há como aguardar uma pessoa aqui
                    noteIssue("\"Aguardar aprovação\" não funciona em fluxos \"antes de salvar\": use um gatilho depois de salvar (ou o modo \"gravar como pendente\" em \"Antes de editar\").");
                }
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
            run.put("started_at", iso(java.time.Instant.ofEpochMilli(startedAt)));
            run.put("finished_at", iso(java.time.Instant.ofEpochMilli(finished)));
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
            // registro recém-criado: liga a ele a aprovação pedida em "Antes de criar" (modo "gravar como pendente"), que esperava a chave
            if ("INSERT".equals(String.valueOf(actionType).toUpperCase())) hold.bindCreated(tableName, row, actor);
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

    /** Roda `fn` sem nenhum "Antes de..." (só os "Ao criar/editar/excluir" disparam depois): o documento (mestre e itens) que o aprovador já decidiu. */
    public <T> T runSkipBefore(java.util.concurrent.Callable<T> fn) throws Exception {
        Boolean prev = skipBeforeCtx.get();
        skipBeforeCtx.set(Boolean.TRUE);
        try {
            return fn.call();
        } finally {
            if (prev == null) skipBeforeCtx.remove(); else skipBeforeCtx.set(prev);
        }
    }

    /** Estamos gravando um documento JÁ aprovado (dentro de runSkipBefore)? O pai deixou de estar travado e nenhum "Antes de..." roda. */
    public boolean isApplyingApproved() { return Boolean.TRUE.equals(skipBeforeCtx.get()); }

    /** App exportado: anexa à tarefa retida o documento inteiro (mestre + itens), para a aprovação gravar o conjunto. */
    public boolean attachHeldOps(String taskId, List<Map<String, Object>> ops) throws Exception {
        return retain.attachOps(taskId, ops);
    }

    /**
     * App exportado: o registro `pk` da tabela `table` aguarda aprovação com a trava ligada? Devolve a mensagem de bloqueio ou null. É como os itens de
     * um pedido ficam travados no servidor enquanto o pedido espera.
     */
    public String parentLockMessage(String table, Object pk) throws Exception {
        if (!ports.approvals || pk == null || String.valueOf(pk).isEmpty()) return null;
        Map<String, Object> key = new LinkedHashMap<>();
        key.put("id", pk);
        BpmApprovalHold.Lock lock = hold.lockFor(table, key);
        return lock == null ? null : hold.lockMessage(lock);
    }

    /** "Antes de criar/editar/excluir": pode bloquear (success=false, error=mensagem) ou mudar os dados. */
    public SyncResult processSyncEvent(String tableName, String actionType, Map<String, Object> row, Map<String, Object> oldRow, Actor actor) {
        // documento já aprovado: os "Antes de..." não rodam, nem no mestre nem nos itens (o aprovador decidiu sobre o conjunto)
        if (Boolean.TRUE.equals(skipBeforeCtx.get())) {
            SyncResult pass = new SyncResult();
            pass.data = new LinkedHashMap<>(row);
            return pass;
        }
        Actor prevActor = actorCtx.get();
        Map<String, Object> prevOld = oldRowCtx.get();
        HoldGroup prevGroup = holdGroupCtx.get();
        final HoldGroup heldGroup = new HoldGroup();
        holdGroupCtx.set(heldGroup);
        Map<String, Object> firstHeld = null;
        actorCtx.set(actor);
        oldRowCtx.set(oldRow);
        try {
            debug("[BPM-DEBUG] processSyncEvent chamado: tableName=" + tableName + ", actionType=" + actionType);
            Map<String, Object> current = new LinkedHashMap<>(row);
            String message = null;
            // registro que aguarda aprovação (com a trava ligada) não é editado nem excluído até a decisão
            String upper = String.valueOf(actionType).toUpperCase(Locale.ROOT);
            if (ports.approvals && (upper.equals("BEFORE_UPDATE") || upper.equals("BEFORE_DELETE"))) {
                try {
                    BpmApprovalHold.Lock lock = hold.lockFor(tableName, row);
                    if (lock != null) {
                        String text = hold.lockMessage(lock);
                        error("[BPM] " + text);
                        SyncResult locked = new SyncResult();
                        locked.success = false;
                        locked.data = current;
                        locked.error = text;
                        return locked;
                    }
                } catch (Exception e) { // falha FECHADA: sem conseguir checar a trava, não deixa alterar
                    SyncResult failed = new SyncResult();
                    failed.success = false;
                    failed.data = current;
                    failed.error = "Não foi possível verificar se o registro aguarda aprovação: " + e.getMessage();
                    return failed;
                }
            }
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
                            SyncResult r = traverseGraphSync(flow.data, trigger, tableName, cur, actionType);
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
                        if (result.success && result.held != null) { // retido: nada é gravado agora; os outros fluxos continuam (cada um pode pedir a sua aprovação para a mesma gravação)
                            if (firstHeld == null) firstHeld = result.held;
                            continue;
                        }
                        if (result.success && !done.isEmpty()) {
                            List<String> all = new ArrayList<>();
                            if (message != null && !message.isEmpty()) all.add(message);
                            for (UserMessage um : done) all.add(um.text);
                            message = String.join("\n", all);
                        }
                        if (!result.success) {
                            error("[BPM] Fluxo SÍNCRONO bloqueou a ação!");
                            discardHeld(heldGroup);
                            SyncResult blocked = new SyncResult();
                            blocked.success = false;
                            blocked.data = current;
                            blocked.error = result.error == null || result.error.isEmpty() ? "Ação bloqueada pelo fluxo." : result.error;
                            blocked.message = message;
                            return blocked;
                        }
                    } catch (Exception e) {
                        error("[BPM] Falha na execução do fluxo SÍNCRONO " + flow.name + ": " + e.getMessage());
                        discardHeld(heldGroup);
                        SyncResult failed = new SyncResult();
                        failed.success = false;
                        failed.data = current;
                        failed.error = "Erro interno na execução da automação.";
                        failed.message = message;
                        return failed;
                    }
                }
            }
            if (firstHeld != null) {
                if (!heldGroup.peers.isEmpty()) {
                    try { retain.linkGroup(heldGroup.primary, heldGroup.peers); } catch (Exception e) { error("[BPM] Não foi possível ligar as aprovações do pedido: " + e.getMessage()); }
                }
                // agora que se sabe quantas aprovações o pedido tem, avisa os aprovadores (cada e-mail diz "Aprovação 1 de 2 deste pedido")
                List<String> ids = new ArrayList<>();
                ids.add(heldGroup.primary);
                ids.addAll(heldGroup.peers);
                for (Notice n : heldGroup.notices) notifyApprovers(n.d, n.title, n.actor, false, n.reason, ids.indexOf(n.taskId) + 1, ids.size());
                heldGroup.notices.clear();
                SyncResult held = new SyncResult();
                held.data = current;
                held.held = firstHeld;
                held.message = message;
                return held;
            }
            SyncResult ok = new SyncResult();
            ok.success = true;
            ok.data = current;
            ok.message = message;
            return ok;
        } finally {
            actorCtx.set(prevActor);
            oldRowCtx.set(prevOld);
            holdGroupCtx.set(prevGroup);
        }
    }

    /** Um fluxo bloqueou (ou falhou) depois de outros já terem pedido aprovação: ninguém vai gravar, então essas tarefas não valem. */
    private void discardHeld(HoldGroup g) {
        if (g == null || g.primary == null) return;
        g.notices.clear(); // ninguém vai aprovar nada: não avisa
        try {
            List<String> ids = new ArrayList<>();
            ids.add(g.primary);
            ids.addAll(g.peers);
            retain.discardIds(ids);
        } catch (Exception e) {
            error("[BPM] Não foi possível cancelar as aprovações do pedido bloqueado: " + e.getMessage());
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

    // ───────────────────────── Aguardar aprovação ─────────────────────────

    static final int APPROVAL_SNAPSHOT_BYTES = 40000; // tamanho máximo do registro guardado na tarefa
    static final Pattern APPROVAL_SENSITIVE = Pattern.compile("(senha|password|passwd|pwd|hash|secret|totp|mfa|token)", Pattern.CASE_INSENSITIVE);
    static final List<String> APPROVAL_STATUSES = List.of("pending", "approved", "rejected", "cancelled");
    static final int APPROVAL_MAX_REMINDERS = 3; // lembretes por tarefa (o primeiro no prazo; os demais, se houver "repetir a cada")

    /**
     * Tabelas das aprovações, no banco do app. Uma instrução por item. Datas em texto ISO-8601 e ids em texto: o mesmo SQL de leitura e gravação
     * serve a PostgreSQL e a Oracle (só o DDL muda). Em Oracle, "comment" é palavra reservada: a coluna é comment_text. É o MESMO texto de approvalDdl()
     * do motor JavaScript (o teste de conformidade confere a igualdade).
     */
    public static List<String> approvalDdl(String dialect) {
        boolean o = "oracle".equals(dialect);
        String id = o ? "VARCHAR2(64)" : "TEXT";
        java.util.function.IntFunction<String> s = n -> o ? "VARCHAR2(" + n + ")" : "TEXT";
        String big = o ? "CLOB" : "TEXT";
        String ts = o ? "VARCHAR2(30)" : "TEXT";
        String flag = o ? "NUMBER(1) DEFAULT 0 NOT NULL" : "SMALLINT NOT NULL DEFAULT 0";
        String count = o ? "NUMBER(10) DEFAULT 0 NOT NULL" : "INTEGER NOT NULL DEFAULT 0";
        String ifNot = o ? "" : "IF NOT EXISTS ";
        List<String> out = new ArrayList<>();
        out.add("CREATE TABLE " + ifNot + "mb_approval_tasks (\n"
            + "  id " + id + " PRIMARY KEY,\n"
            + "  workflow_id " + s.apply(64) + ",\n"
            + "  workflow_name " + s.apply(300) + ",\n"
            + "  node_id " + s.apply(100) + ",\n"
            + "  table_name " + s.apply(200) + ",\n"
            + "  record_pk " + s.apply(200) + ",\n"
            + "  record_snapshot " + big + ",\n"
            + "  ctx " + big + ",\n"
            + "  assignees " + big + ",\n"
            + "  status " + s.apply(20) + " NOT NULL,\n"
            + "  title " + s.apply(500) + ",\n"
            + "  allow_self " + flag + ",\n"
            + "  requested_by " + s.apply(200) + ",\n"
            + "  requested_by_name " + s.apply(200) + ",\n"
            + "  created_at " + ts + " NOT NULL,\n"
            + "  decided_by " + s.apply(200) + ",\n"
            + "  decided_by_name " + s.apply(200) + ",\n"
            + "  decided_at " + ts + ",\n"
            + "  decision_comment " + s.apply(2000) + ",\n"
            + "  due_at " + ts + ",\n"
            + "  reminded_at " + (o ? "VARCHAR2(60)" : "TEXT") + ",\n"
            + "  reminder_count " + count + "\n"
            + ")");
        out.add("CREATE INDEX " + ifNot + "idx_mb_apr_tasks_st ON mb_approval_tasks (status, created_at)");
        out.add("CREATE TABLE " + ifNot + "mb_approval_history (\n"
            + "  id " + id + " PRIMARY KEY,\n"
            + "  task_id " + id + " NOT NULL,\n"
            + "  table_name " + s.apply(200) + ",\n"
            + "  record_pk " + s.apply(200) + ",\n"
            + "  event " + s.apply(30) + " NOT NULL,\n"
            + "  actor_id " + s.apply(200) + ",\n"
            + "  actor_name " + s.apply(200) + ",\n"
            + "  comment_text " + s.apply(2000) + ",\n"
            + "  created_at " + ts + " NOT NULL\n"
            + ")");
        out.add("CREATE INDEX " + ifNot + "idx_mb_apr_hist_rec ON mb_approval_history (table_name, record_pk, created_at)");
        return out;
    }

    /** Quem pode decidir, a partir dos usuários e grupos escolhidos no nó (emailGroupsUsers = { grupo: "all" | [ids] }). */
    static Map<String, List<String>> approvalAssignees(JsonNode data) {
        Set<String> users = new java.util.LinkedHashSet<>();
        Set<String> groups = new java.util.LinkedHashSet<>();
        JsonNode sel = data == null ? null : data.get("emailGroupsUsers");
        if (sel != null && sel.isObject()) {
            sel.properties().forEach(e -> {
                if (e.getValue().isArray()) {
                    for (JsonNode u : e.getValue()) if (!u.isNull() && !u.asText().isEmpty()) users.add(u.asText());
                } else if (e.getValue().isTextual() && "all".equals(e.getValue().asText()) && !e.getKey().isEmpty()) {
                    groups.add(e.getKey());
                }
            });
        }
        Map<String, List<String>> out = new LinkedHashMap<>();
        out.put("users", new ArrayList<>(users));
        out.put("groups", new ArrayList<>(groups));
        return out;
    }

    /** O ator (da sessão) é um dos aprovadores? Pessoa pelo id; perfil pelos nomes de grupo da sessão. */
    static boolean approvalAllows(Map<String, List<String>> assignees, Actor actor) {
        if (actor == null || actor.id == null || actor.id.isEmpty() || assignees == null) return false;
        // quem delegou a sua vaga (tarefa com quórum) deixa de valer, mesmo que o perfil dele continue na lista
        if (assignees.getOrDefault("exclude", List.of()).contains(actor.id)) return false;
        if (assignees.getOrDefault("users", List.of()).contains(actor.id)) return true;
        for (String g : assignees.getOrDefault("groups", List.of())) if (actor.roles.contains(g)) return true;
        return false;
    }

    /** Registro guardado na tarefa: sem colunas sensíveis, binários nem textos enormes, e dentro do limite de tamanho. */
    String approvalSnapshot(Map<String, Object> row) {
        Map<String, Object> out = new LinkedHashMap<>();
        int size = 2;
        if (row != null) {
            for (Map.Entry<String, Object> e : row.entrySet()) {
                String k = e.getKey();
                Object v = e.getValue();
                if (APPROVAL_SENSITIVE.matcher(k).find()) continue;
                if (v instanceof byte[] || v instanceof java.sql.Blob || v instanceof java.sql.Clob) continue;
                if (v instanceof String && ((String) v).length() > 2000) continue;
                Object stored = v instanceof BigDecimal ? ((BigDecimal) v).toPlainString() : (isDate(v) ? humanIso(v) : v);
                String piece;
                try { piece = mapper.writeValueAsString(stored); } catch (Exception ex) { continue; }
                size += k.length() + piece.length() + 6;
                if (size > APPROVAL_SNAPSHOT_BYTES) break;
                out.put(k, stored);
            }
        }
        try { return mapper.writeValueAsString(out); } catch (Exception ex) { return "{}"; }
    }

    /** Data como texto ISO (o que o JSON.stringify do JavaScript faz com um Date). */
    private static String humanIso(Object v) {
        if (v instanceof java.sql.Timestamp) return ((java.sql.Timestamp) v).toInstant().toString();
        if (v instanceof Date) return ((Date) v).toInstant().toString();
        return String.valueOf(v);
    }

    static String pkOfRow(Map<String, Object> row) {
        if (row == null) return null;
        Object v = row.containsKey("id") ? row.get("id") : (row.containsKey("ID") ? row.get("ID") : row.get("Id"));
        return v == null ? null : jsString(v);
    }

    protected Map<String, Object> parseJsonMap(Object text) {
        if (text instanceof Map) {
            @SuppressWarnings("unchecked") Map<String, Object> m = (Map<String, Object>) text;
            return m;
        }
        try {
            Object v = mapper.readValue(String.valueOf(text), Object.class);
            if (v instanceof Map) {
                @SuppressWarnings("unchecked") Map<String, Object> m = (Map<String, Object>) v;
                return m;
            }
        } catch (Exception e) { /* texto inválido: vazio */ }
        return new LinkedHashMap<>();
    }

    private Map<String, List<String>> assigneesOf(Object text) {
        Map<String, Object> raw = parseJsonMap(text);
        Map<String, List<String>> out = new LinkedHashMap<>();
        for (String k : List.of("users", "groups", "exclude")) {
            List<String> l = new ArrayList<>();
            Object v = raw.get(k);
            if (v instanceof List) for (Object x : (List<?>) v) if (x != null) l.add(String.valueOf(x));
            out.put(k, l);
        }
        return out;
    }

    protected String newId() {
        return ports.ids != null ? String.valueOf(ports.ids.get()) : java.util.UUID.randomUUID().toString();
    }

    private String idCol() { return oracle() ? "id" : "\"id\""; }
    private String limitSql(int n) { return oracle() ? "FETCH FIRST " + n + " ROWS ONLY" : "LIMIT " + n; }

    /** Devolve ao fluxo retomado os resultados das consultas feitas antes do pedido de aprovação. */
    @SuppressWarnings("unchecked")
    private void restoreDatasets(RunCtx ctx, Map<String, Object> taskCtx) {
        Object ds = taskCtx == null ? null : taskCtx.get("datasets");
        if (!(ds instanceof Map)) return;
        for (Map.Entry<?, ?> e : ((Map<?, ?>) ds).entrySet()) if (e.getValue() instanceof Map) ctx.datasets.put(String.valueOf(e.getKey()), (Map<String, Object>) e.getValue());
    }

    /** Linha do banco com chaves em minúsculas (o Oracle devolve MAIÚSCULAS) e CLOB já lido como texto. */
    protected Map<String, Object> normRow(Map<String, Object> r) {
        Map<String, Object> o = new LinkedHashMap<>();
        if (r == null) return o;
        for (Map.Entry<String, Object> e : r.entrySet()) {
            Object v = e.getValue();
            if (v instanceof java.sql.Clob) {
                try { v = ((java.sql.Clob) v).getSubString(1, (int) ((java.sql.Clob) v).length()); } catch (Exception ex) { v = null; }
            }
            o.put(e.getKey().toLowerCase(Locale.ROOT), v);
        }
        return o;
    }

    private boolean approvalsReady;

    /** Cria as tabelas na primeira vez que são precisas. Sem permissão, o erro traz o caminho do script para o DBA. */
    protected void ensureApprovalTables() throws Exception {
        if (approvalsReady) return;
        // já existem (o DBA rodou o script)? então não tenta criar: criar exige permissão que o usuário do app costuma não ter
        try {
            executeQuery("SELECT 1 FROM mb_approval_tasks WHERE 1 = 0", new ArrayList<>());
            executeQuery("SELECT 1 FROM mb_approval_history WHERE 1 = 0", new ArrayList<>());
            approvalsReady = true;
            return;
        } catch (Exception e) { /* falta alguma tabela (ou sem acesso): segue para a criação, que explica o que fazer */ }
        for (String stmt : approvalDdl(dialect())) {
            try {
                executeQuery(stmt, new ArrayList<>());
            } catch (Exception e) {
                String m = String.valueOf(e.getMessage());
                if (m.contains("ORA-00955") || m.contains("ORA-01408") || m.toLowerCase(Locale.ROOT).contains("already exists")) continue; // o Oracle não tem IF NOT EXISTS
                StringBuilder script = new StringBuilder();
                for (String d : approvalDdl(dialect())) script.append(d).append(";\n\n");
                warn("[BPM] Peça ao DBA para executar no banco do app:\n" + script);
                throw new IllegalStateException("Não foi possível criar as tabelas de aprovação (" + m + "). Peça ao DBA para executar o script db/automacoes.sql.");
            }
        }
        approvalsReady = true;
    }

    /** Leitura que não cria nada: sem as tabelas ainda (ninguém pediu aprovação), o resultado é vazio. */
    private interface Reader {
        Map<String, Object> read() throws Exception;
    }

    private Map<String, Object> approvalRead(Reader fn, Map<String, Object> empty) throws Exception {
        try {
            return fn.read();
        } catch (Exception e) {
            String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
            if (m.contains("42p01") || m.contains("ora-00942") || m.contains("does not exist") || m.contains("não existe")) return empty;
            throw e;
        }
    }

    private void addApprovalHistory(String taskId, String table, String recordPk, String event, Actor actor, String comment) throws Exception {
        List<Object> p = new ArrayList<>();
        p.add(newId());
        p.add(taskId);
        p.add(table);
        p.add(recordPk);
        p.add(event);
        p.add(actor != null && actor.id != null ? clip(actor.id, 200) : null);
        p.add(actor != null && actor.name != null ? clip(actor.name, 200) : null);
        p.add(comment != null ? clip(comment, 2000) : null);
        p.add(iso(java.time.Instant.now()));
        executeQuery("INSERT INTO mb_approval_history (id, task_id, table_name, record_pk, event, actor_id, actor_name, comment_text, created_at) VALUES ("
            + String.join(", ", ph(1), ph(2), ph(3), ph(4), ph(5), ph(6), ph(7), ph(8), ph(9)) + ")", p);
    }

    private static String clip(String s, int n) {
        return s.length() > n ? s.substring(0, n) : s;
    }

    /** Chegou no nó "Aguardar aprovação": grava a tarefa, avisa os aprovadores e ENCERRA esta execução (o fluxo continua em decideApproval). */
    private String requestApproval(JsonNode node, String table, Map<String, Object> data, Map<String, Object> extraCtx) throws Exception {
        JsonNode d = node.path("data");
        RunCtx store = runCtx.get();
        if (!ports.approvals) {
            warn("[BPM] \"Aguardar aprovação\" não é suportado neste ambiente: o fluxo parou neste passo.");
            noteIssue("Aguardar aprovação não é suportado neste ambiente (o fluxo foi interrompido neste passo).");
            return null;
        }
        Map<String, List<String>> assignees = approvalAssignees(d);
        if (assignees.get("users").isEmpty() && assignees.get("groups").isEmpty()) {
            noteIssue("Aguardar aprovação sem aprovador definido (escolha um perfil ou usuários no bloco).");
            return null;
        }
        ensureApprovalTables();
        Actor actor = actorCtx.get();
        String rawTitle = replaceVariables(str(d, "approvalTitle") == null ? "" : str(d, "approvalTitle"), table, data, null, null, true);
        String title = htmlToText(rawTitle);
        if (title.isEmpty()) title = str(d, "label") != null && !str(d, "label").isEmpty() ? str(d, "label") : "Aprovação em " + table;
        title = clip(title, 500);
        // Motivo (opcional): texto livre com variáveis, mostrado a quem aprova (e-mail, cartão) e disponível como {{aprovacao.motivo}}
        String rawReason = replaceVariables(str(d, "approvalReason") == null ? "" : str(d, "approvalReason"), table, data, null, null, true);
        String reason = clip(htmlToText(rawReason), 500);
        Flow flow = store != null ? store.flow : null;
        double hours = jsNumber(fromJson(d.get("approvalDueHours")));
        String dueAt = !Double.isNaN(hours) && hours > 0 ? iso(java.time.Instant.now().plusMillis((long) (Math.min(hours, 8760) * 3600 * 1000))) : null;
        double repeatHours = jsNumber(fromJson(d.get("approvalRepeatHours")));
        Map<String, Object> ctx = new LinkedHashMap<>();
        ctx.put("datasets", store != null ? store.datasets : new LinkedHashMap<>());
        if (!Double.isNaN(repeatHours) && repeatHours > 0) ctx.put("repeatHours", Math.min(repeatHours, 8760));
        ctx.putAll(approvalRule(d));
        // "Maioria dos aprovadores": conta as pessoas escolhidas AGORA e grava o número na tarefa (não muda se o perfil mudar depois)
        if ("majority".equals(str(d, "approvalQuorumMode"))) {
            int majority = approvalMajority(d, actor);
            if (majority > 1) ctx.put("quorum", majority);
        }
        // Prazo-limite (opcional, diferente do lembrete): conta desde o pedido e vale para a aprovação inteira; só mede, não decide nada
        String limitAt = approvalDeadlineAt(d, java.time.Instant.now());
        if (limitAt != null) ctx.put("deadlineAt", limitAt);
        if (!reason.isEmpty()) ctx.put("reason", reason);
        if (extraCtx != null) ctx.putAll(extraCtx);
        String taskId = newId();
        String pk = pkOfRow(data);
        List<Object> p = new ArrayList<>();
        p.add(taskId);
        p.add(flow != null ? flow.id : null);
        p.add(flow != null ? flow.name : null);
        p.add(str(node, "id"));
        p.add(table);
        p.add(pk);
        p.add(approvalSnapshot(data));
        String ctxJson = mapper.writeValueAsString(ctx);
        if (ctxJson.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > APPROVAL_CTX_BYTES) { // consulta grande demais para guardar: o fluxo retoma sem ela
            ctx.put("datasets", new LinkedHashMap<>());
            ctxJson = mapper.writeValueAsString(ctx);
        }
        p.add(ctxJson);
        p.add(mapper.writeValueAsString(assignees));
        p.add("pending");
        p.add(title);
        p.add(truthy(d.get("approvalAllowSelf")) ? 1 : 0);
        p.add(actor != null ? actor.id : null);
        p.add(actor != null ? (actor.name != null ? actor.name : actor.email) : null);
        p.add(iso(java.time.Instant.now()));
        p.add(dueAt);
        List<String> marks = new ArrayList<>();
        for (int i = 1; i <= 16; i++) marks.add(ph(i));
        executeQuery("INSERT INTO mb_approval_tasks (id, workflow_id, workflow_name, node_id, table_name, record_pk, record_snapshot, ctx, assignees, status, title, allow_self, requested_by, requested_by_name, created_at, due_at) VALUES ("
            + String.join(", ", marks) + ")", p);
        addApprovalHistory(taskId, table, pk, "requested", actor, title);
        if (store != null) store.waiting = true;
        info("[BPM] Aprovação pedida: \"" + title + "\" (aguardando " + assignees.get("groups").size() + " perfil(is) e " + assignees.get("users").size() + " usuário(s)).");
        // pedido retido por vários fluxos: o aviso espera todos os fluxos terminarem (aí se sabe o "1 de 2"); sem grupo, avisa já
        HoldGroup grp = holdGroupCtx.get();
        if (extraCtx != null && "hold".equals(extraCtx.get("mode")) && grp != null) grp.notices.add(new Notice(taskId, d, title, actor, reason));
        else notifyApprovers(d, title, actor, false, reason, 0, 0);
        return taskId;
    }

    /** Motivo e "parte X de N" que vão no e-mail ao aprovador (guardados no ctx da tarefa). */
    private void notifyApproversOf(JsonNode d, Map<String, Object> task, Actor actor, boolean reminder) {
        Map<String, Object> c = parseJsonMap(task.get("ctx"));
        notifyApprovers(d, String.valueOf(task.get("title")), actor, reminder, c.get("reason") == null ? "" : String.valueOf(c.get("reason")),
            c.get("part") instanceof Number ? ((Number) c.get("part")).intValue() : 0, c.get("parts") instanceof Number ? ((Number) c.get("parts")).intValue() : 0);
    }

    /**
     * Prazo-limite da aprovação (opcional): "daqui a N minutos/horas/dias/semanas/meses" (contado do pedido) ou uma data/hora específica.
     * Vale também o formato antigo (approvalDeadlineHours). Devolve o instante em ISO-8601 (UTC) ou null quando não há prazo. O teto é 1 ano.
     * Igual ao approvalDeadlineAt do bpmCore.js: os cenários "deadlineCalc" da conformidade conferem os dois.
     */
    String approvalDeadlineAt(JsonNode d, java.time.Instant now) {
        if ("at".equals(str(d, "approvalDeadlineMode"))) {
            String text = str(d, "approvalDeadlineAt");
            if (text == null || text.isBlank()) return null;
            try {
                return iso(java.time.Instant.parse(text.trim()));
            } catch (Exception e1) {
                try {
                    return iso(java.time.OffsetDateTime.parse(text.trim()).toInstant());
                } catch (Exception e2) {
                    return null;
                }
            }
        }
        String unit = str(d, "approvalDeadlineUnit");
        double value = jsNumber(fromJson(d.get("approvalDeadlineValue")));
        if (unit != null && !Double.isNaN(value) && value > 0) {
            long ms; double max;
            switch (unit) {
                case "minutes": ms = 60000L; max = 525600; break;
                case "hours": ms = 3600000L; max = 8760; break;
                case "days": ms = 86400000L; max = 365; break;
                case "weeks": ms = 604800000L; max = 52; break;
                case "months": ms = 0L; max = 12; break;
                default: ms = -1L; max = 0; break;
            }
            if (ms >= 0) {
                double n = Math.min(value, max);
                if (ms > 0) return iso(now.plusMillis((long) (n * ms)));
                long k = (long) Math.floor(n);
                if (k < 1) return null;
                return iso(now.atZone(java.time.ZoneOffset.UTC).plusMonths(k).toInstant());
            }
        }
        double limitHours = jsNumber(fromJson(d.get("approvalDeadlineHours")));
        if (!Double.isNaN(limitHours) && limitHours > 0) return iso(now.plusMillis((long) (Math.min(limitHours, 8760) * 3600 * 1000)));
        return null;
    }

    /**
     * Metade mais uma das pessoas escolhidas na primeira etapa (perfis inteiros e usuários), sem quem pediu quando o bloco não permite aprovar o próprio
     * pedido. 0 quando não dá para contar ou há menos de 2 pessoas (aí vale a aprovação simples ou o número fixo do bloco). Máximo 20.
     */
    private int approvalMajority(JsonNode d, Actor actor) {
        if (ports.recipients == null) return 0;
        List<String> ids;
        try {
            com.fasterxml.jackson.databind.node.ObjectNode wrap = mapper.createObjectNode();
            wrap.set("emailGroupsUsers", d.get("emailGroupsUsers") == null ? mapper.createObjectNode() : d.get("emailGroupsUsers"));
            ids = ports.recipients.resolveIds(wrap);
        } catch (Exception e) {
            warn("[BPM] \"Maioria\" não conseguiu contar os aprovadores (" + e.getMessage() + "): vale a regra do bloco sem ela.");
            return 0;
        }
        java.util.Set<String> people = new java.util.LinkedHashSet<>();
        if (ids != null) for (String id : ids) if (id != null) people.add(id);
        if (!truthy(d.get("approvalAllowSelf")) && actor != null && actor.id != null) people.remove(String.valueOf(actor.id));
        return people.size() < 2 ? 0 : Math.min(20, people.size() / 2 + 1);
    }

    /**
     * Regra de aprovação do bloco: approvalQuorum (quantas pessoas diferentes precisam aprovar, 2 a 20) e approvalStages (etapas seguintes, em sequência:
     * cada uma é uma escolha de usuários e perfis como a do bloco; até 5). Qualquer rejeição rejeita na hora. Vai para o ctx da tarefa.
     */
    private Map<String, Object> approvalRule(JsonNode d) {
        Map<String, Object> out = new LinkedHashMap<>();
        double q = Math.floor(jsNumber(fromJson(d.get("approvalQuorum"))));
        if (!Double.isNaN(q) && q > 1) out.put("quorum", (int) Math.min(q, 20));
        List<Object> stages = new ArrayList<>();
        JsonNode arr = d.get("approvalStages");
        if (arr != null && arr.isArray()) {
            int seen = 0;
            for (JsonNode st : arr) {
                if (seen++ >= 5) break;
                JsonNode sel = st == null ? null : st.get("emailGroupsUsers");
                if (sel == null || !sel.isObject()) continue;
                com.fasterxml.jackson.databind.node.ObjectNode wrap = mapper.createObjectNode();
                wrap.set("emailGroupsUsers", sel);
                Map<String, List<String>> a = approvalAssignees(wrap);
                if (a.get("users").isEmpty() && a.get("groups").isEmpty()) continue;
                stages.add(mapper.convertValue(sel, Map.class));
            }
        }
        if (!stages.isEmpty()) { out.put("stagesLeft", stages); out.put("stage", 1); }
        return out;
    }

    private static int intOr(Object o, int def) {
        double v = o instanceof Number ? ((Number) o).doubleValue() : (o instanceof String ? jsNumber(o) : Double.NaN);
        return Double.isNaN(v) || (int) v == 0 ? def : (int) v;
    }

    /** Andamento de uma tarefa com quórum ou etapas: { progress: { votes, needed, stage, stages } } (nada para a aprovação simples). */
    private Map<String, Object> approvalProgress(Map<String, Object> r) {
        Map<String, Object> out = new LinkedHashMap<>();
        Map<String, Object> c = parseJsonMap(r.get("ctx"));
        int stage = intOr(c.get("stage"), 1);
        int needed = stage == 1 ? Math.max(1, intOr(c.get("quorum"), 1)) : 1; // o quórum vale só para a primeira etapa (as seguintes: uma aprovação cada)
        int left = c.get("stagesLeft") instanceof List ? ((List<?>) c.get("stagesLeft")).size() : 0;
        if (needed <= 1 && left == 0) return out;
        Map<String, Object> pr = new LinkedHashMap<>();
        pr.put("votes", c.get("votes") instanceof List ? ((List<?>) c.get("votes")).size() : 0);
        pr.put("needed", needed);
        pr.put("stage", stage);
        pr.put("stages", stage + left);
        out.put("progress", pr);
        return out;
    }

    private boolean hasVoted(Map<String, Object> task, String actorId) {
        Object votes = parseJsonMap(task.get("ctx")).get("votes");
        if (votes instanceof List) for (Object v : (List<?>) votes) if (v instanceof Map && actorId.equals(((Map<?, ?>) v).get("id"))) return true;
        return false;
    }

    /**
     * Quórum e etapas: uma aprovação que ainda NÃO completa a regra só registra o voto (a tarefa continua pendente) ou passa para a etapa seguinte
     * (novos aprovadores, avisados por e-mail). Devolve o resultado, ou null quando esta é a aprovação que conclui a tarefa (segue a decisão normal).
     * Dois votos no mesmo instante podem se sobrescrever: o voto é conferido depois de gravado e refeito (até 3 vezes).
     */
    private Map<String, Object> approvalStage(Map<String, Object> task, Actor a, String comment) throws Exception {
        Map<String, Object> first = parseJsonMap(task.get("ctx"));
        boolean firstHasStages = first.get("stagesLeft") instanceof List && !((List<?>) first.get("stagesLeft")).isEmpty();
        if (Math.max(1, intOr(first.get("quorum"), 1)) <= 1 && !firstHasStages) return null;
        String note = comment == null || comment.isEmpty() ? null : clip(comment, 1000);
        String label = a.name != null ? a.name : (a.email != null ? a.email : a.id);
        String id = String.valueOf(task.get("id"));
        for (int attempt = 0; attempt < 3; attempt++) {
            Map<String, Object> cur = task;
            if (attempt > 0) {
                List<Object> rp = new ArrayList<>();
                rp.add(id);
                List<Map<String, Object>> rr = executeQuery("SELECT * FROM mb_approval_tasks WHERE id = " + ph(1), rp);
                if (rr.isEmpty()) throw new IllegalStateException("Tarefa não encontrada.");
                cur = normRow(rr.get(0));
            }
            if (!"pending".equals(cur.get("status"))) throw new IllegalStateException("Esta tarefa já foi decidida.");
            Map<String, Object> ctx = new LinkedHashMap<>(parseJsonMap(cur.get("ctx")));
            List<Object> votes = ctx.get("votes") instanceof List ? new ArrayList<>((List<?>) ctx.get("votes")) : new ArrayList<>();
            for (Object v : votes) if (v instanceof Map && a.id.equals(((Map<?, ?>) v).get("id"))) throw new IllegalStateException("Você já votou nesta tarefa.");
            int got = votes.size() + 1;
            List<Object> stages = ctx.get("stagesLeft") instanceof List ? new ArrayList<>((List<?>) ctx.get("stagesLeft")) : new ArrayList<>();
            int stage = intOr(ctx.get("stage"), 1);
            int needed = stage == 1 ? Math.max(1, intOr(ctx.get("quorum"), 1)) : 1; // o quórum vale só para a primeira etapa
            Map<String, Object> progress = new LinkedHashMap<>();
            if (got < needed) {
                Map<String, Object> vote = new LinkedHashMap<>();
                vote.put("id", a.id);
                vote.put("name", clip(label, 200));
                vote.put("at", iso(java.time.Instant.now()));
                votes.add(vote);
                ctx.put("votes", votes);
                List<Object> up = new ArrayList<>();
                up.add(mapper.writeValueAsString(ctx));
                up.add(id);
                executeQuery("UPDATE mb_approval_tasks SET ctx = " + ph(1) + " WHERE id = " + ph(2) + " AND status = 'pending'", up);
                List<Object> bp = new ArrayList<>();
                bp.add(id);
                List<Map<String, Object>> back = executeQuery("SELECT * FROM mb_approval_tasks WHERE id = " + ph(1), bp);
                if (back.isEmpty() || !hasVoted(normRow(back.get(0)), a.id)) continue; // outro voto passou por cima: refaz
                addApprovalHistory(id, str(task, "table_name"), str(task, "record_pk"), "voted", a, note);
                progress.put("votes", got);
                progress.put("needed", needed);
                progress.put("stage", stage);
                progress.put("stages", stage + stages.size());
                return approvalStepResult(progress);
            }
            if (stages.isEmpty()) return null; // completou o quórum da última etapa: decisão final
            Object sel = stages.get(0);
            com.fasterxml.jackson.databind.node.ObjectNode wrap = mapper.createObjectNode();
            wrap.set("emailGroupsUsers", mapper.valueToTree(sel));
            Map<String, List<String>> next = approvalAssignees(wrap);
            ctx.put("votes", new ArrayList<>());
            ctx.put("stagesLeft", new ArrayList<>(stages.subList(1, stages.size())));
            ctx.put("stage", stage + 1);
            List<Object> up = new ArrayList<>();
            up.add(mapper.writeValueAsString(ctx));
            up.add(mapper.writeValueAsString(next));
            up.add(id);
            executeQuery("UPDATE mb_approval_tasks SET ctx = " + ph(1) + ", assignees = " + ph(2) + " WHERE id = " + ph(3) + " AND status = 'pending'", up);
            addApprovalHistory(id, str(task, "table_name"), str(task, "record_pk"), "stage_approved", a, note);
            Object req = task.get("requested_by");
            Actor requester = req == null ? null : new Actor(String.valueOf(req), null, task.get("requested_by_name") == null ? null : String.valueOf(task.get("requested_by_name")), null);
            notifyApproversOf(wrap, task, requester, false);
            progress.put("votes", 0);
            progress.put("needed", needed);
            progress.put("stage", stage + 1);
            progress.put("stages", stage + stages.size());
            return approvalStepResult(progress);
        }
        throw new IllegalStateException("Não foi possível registrar o seu voto agora. Tente de novo.");
    }

    private Map<String, Object> approvalStepResult(Map<String, Object> progress) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("resumed", false);
        out.put("messages", new ArrayList<>());
        out.put("progress", progress);
        return out;
    }

    /**
     * Lembretes (prazo): tarefa pendente cujo due_at venceu volta a avisar os aprovadores. Depois de cada lembrete, due_at passa a ser agora + "repetir a
     * cada N horas" (guardado em ctx.repeatHours), até APPROVAL_MAX_REMINDERS lembretes; sem repetição, due_at fica vazio e não há novo lembrete.
     * Só avisa; não escala nem decide nada. Devolve quantos lembretes enviou.
     */
    public int sweepApprovalReminders(Date now) throws Exception {
        if (!ports.approvals) return 0;
        String nowIso = iso(now.toInstant());
        List<Object> p0 = new ArrayList<>();
        p0.add(nowIso);
        List<Map<String, Object>> rows;
        try {
            rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND due_at IS NOT NULL AND due_at <= " + ph(1) + " ORDER BY due_at ASC " + limitSql(100), p0);
        } catch (Exception e) {
            String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
            if (m.contains("42p01") || m.contains("ora-00942") || m.contains("does not exist") || m.contains("não existe")) return 0;
            throw e;
        }
        int sent = 0;
        for (Map<String, Object> r : rows) {
            Map<String, Object> t = normRow(r);
            int next = (int) jsNumberOr0(t.get("reminder_count")) + 1;
            double repeat = jsNumber(parseJsonMap(t.get("ctx")).get("repeatHours"));
            String nextDue = !Double.isNaN(repeat) && repeat > 0 && next < APPROVAL_MAX_REMINDERS ? iso(new Date(now.getTime() + (long) (repeat * 3600 * 1000)).toInstant()) : null;
            // atômico: se outra instância já lembrou (due_at mudou), esta linha não é nossa. A marca é única por tentativa e logo vira só a data
            String id = String.valueOf(t.get("id"));
            String mark = nowIso + "~" + newId().substring(Math.max(0, newId().length() - 8));
            List<Object> up = new ArrayList<>();
            up.add(mark); up.add(next); up.add(nextDue); up.add(id); up.add(t.get("due_at"));
            executeQuery("UPDATE mb_approval_tasks SET reminded_at = " + ph(1) + ", reminder_count = " + ph(2) + ", due_at = " + ph(3) + " WHERE id = " + ph(4) + " AND status = 'pending' AND due_at = " + ph(5), up);
            List<Object> cp = new ArrayList<>();
            cp.add(id);
            List<Map<String, Object>> check = executeQuery("SELECT reminded_at, reminder_count FROM mb_approval_tasks WHERE id = " + ph(1), cp);
            Map<String, Object> c = check.isEmpty() ? null : normRow(check.get(0));
            if (c == null || !mark.equals(c.get("reminded_at"))) continue;
            List<Object> fin = new ArrayList<>();
            fin.add(nowIso); fin.add(id); fin.add(mark);
            executeQuery("UPDATE mb_approval_tasks SET reminded_at = " + ph(1) + " WHERE id = " + ph(2) + " AND reminded_at = " + ph(3), fin);
            addApprovalHistory(id, str(t, "table_name"), str(t, "record_pk"), "reminded", null, null);
            Map<String, List<String>> a = assigneesOf(t.get("assignees"));
            // mesma escolha do bloco (perfis inteiros e usuários), remontada a partir da tarefa
            com.fasterxml.jackson.databind.node.ObjectNode sel = mapper.createObjectNode();
            for (String g : a.get("groups")) sel.put(g, "all");
            if (!a.get("users").isEmpty()) {
                com.fasterxml.jackson.databind.node.ArrayNode arr = sel.putArray("__usuarios");
                for (String u : a.get("users")) arr.add(u);
            }
            com.fasterxml.jackson.databind.node.ObjectNode fake = mapper.createObjectNode();
            fake.set("emailGroupsUsers", sel);
            Object by = t.get("requested_by");
            Actor requester = by == null ? null : new Actor(String.valueOf(by), null, t.get("requested_by_name") == null ? null : String.valueOf(t.get("requested_by_name")), null);
            notifyApproversOf(fake, t, requester, true);
            sent++;
        }
        return sent;
    }

    private static String str(Map<String, Object> m, String k) {
        Object v = m.get(k);
        return v == null ? null : String.valueOf(v);
    }

    /** E-mail aos aprovadores (o mesmo seletor de usuários e grupos do nó de e-mail). Falha no envio não desfaz a tarefa. */
    private void notifyApprovers(JsonNode d, String title, Actor actor, boolean reminder, String reason, int part, int parts) {
        try {
            String resolved = ports.recipients != null ? ports.recipients.resolveSystem(d) : null;
            String to = resolved == null ? "" : resolved;
            if (to.isEmpty()) { noteIssue("Aprovação criada, mas nenhum e-mail de aprovador foi encontrado para avisar."); return; }
            if (ports.mail == null) { noteIssue("Aprovação criada, mas o envio de e-mail não está configurado."); return; }
            String who = actor != null && ((actor.name != null && !actor.name.isEmpty()) || (actor.email != null && !actor.email.isEmpty())) ? (actor.name != null && !actor.name.isEmpty() ? actor.name : actor.email) : "";
            String lead = reminder ? "Esta aprovação ainda aguarda a sua decisão." : "Uma nova aprovação aguarda a sua decisão.";
            String row = who.isEmpty() ? "" : "<p style=\"margin: 0 0 6px 0; font-size: 13px; color: #6b7280;\">Solicitado por <b style=\"color: #374151;\">" + escapeHtml(who) + "</b></p>";
            // moldura do MetaBuilder ("modern"; o lembrete usa "alert"): o corpo é só o conteúdo do cartão
            String body = "<p style=\"margin: 0 0 20px 0; font-size: 16px;\">" + lead + "</p>"
                + "<div style=\"border-left: 4px solid " + (reminder ? "#ef4444" : "#3b82f6") + "; background-color: #f9fafb; border-radius: 8px; padding: 16px 18px; margin: 0 0 24px 0;\">"
                + "<p style=\"margin: 0 0 8px 0; font-size: 11px; font-weight: bold; letter-spacing: 1px; text-transform: uppercase; color: #9ca3af;\">Aprovação</p>"
                + "<p style=\"margin: 0 0 10px 0; font-size: 18px; font-weight: bold; color: #111827;\">" + escapeHtml(title) + "</p>"
                + (reason == null || reason.isEmpty() ? "" : "<p style=\"margin: 0 0 10px 0; font-size: 14px; color: #374151;\">" + escapeHtml(reason) + "</p>")
                + (parts > 1 ? "<p style=\"margin: 0 0 6px 0; font-size: 13px; color: #6b7280;\">Aprovação <b style=\"color: #374151;\">" + part + " de " + parts + "</b> deste pedido</p>" : "")
                + row
                + "</div>"
                + "<p style=\"margin: 0 0 6px 0;\">Para aprovar ou rejeitar, abra <b>Minhas tarefas</b> no aplicativo.</p>"
                + "<p style=\"margin: 0; font-size: 13px; color: #6b7280;\">Você pode incluir um comentário ao decidir.</p>";
            String subject = (reminder ? "Lembrete: aprovação pendente" : "Aprovação pendente") + ": " + title;
            ports.mail.send(to, clip(subject, 200), body, reminder ? "alert" : "modern");
        } catch (Exception e) {
            error("[BPM] Erro ao avisar os aprovadores: " + e.getMessage());
            noteIssue("Aviso de aprovação por e-mail: " + e.getMessage());
        }
    }

    private static final DateTimeFormatter ISO_MILLIS = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(java.time.ZoneOffset.UTC);

    /** Instante como texto ISO-8601 com milissegundos, igual ao toISOString() do JavaScript (as datas das tarefas são texto e se comparam como texto). */
    static String iso(java.time.Instant i) {
        return ISO_MILLIS.format(i);
    }

    static String escapeHtml(String s) {
        return String.valueOf(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    /** Tarefa do banco para a tela (a lista leva só um resumo do registro; o detalhe leva o registro todo). */
    protected Map<String, Object> taskView(Map<String, Object> r, boolean full) {
        Map<String, Object> snapshot = parseJsonMap(r.get("record_snapshot"));
        Map<String, Object> v = new LinkedHashMap<>();
        v.put("id", r.get("id"));
        v.put("title", r.get("title"));
        v.put("status", r.get("status"));
        v.put("table", r.get("table_name"));
        v.put("recordPk", r.get("record_pk"));
        v.put("workflow", r.get("workflow_name"));
        v.put("requestedBy", r.get("requested_by_name") != null && !String.valueOf(r.get("requested_by_name")).isEmpty() ? r.get("requested_by_name") : (r.get("requested_by") == null ? "" : r.get("requested_by")));
        v.put("requestedById", r.get("requested_by") == null ? "" : r.get("requested_by"));
        v.put("createdAt", r.get("created_at"));
        v.put("decidedBy", r.get("decided_by_name") != null && !String.valueOf(r.get("decided_by_name")).isEmpty() ? r.get("decided_by_name") : (r.get("decided_by") == null ? "" : r.get("decided_by")));
        v.put("decidedAt", r.get("decided_at"));
        v.put("comment", r.get("decision_comment") == null ? "" : r.get("decision_comment"));
        v.put("dueAt", r.get("due_at"));
        Map<String, Object> tctx = parseJsonMap(r.get("ctx"));
        v.put("deadlineAt", tctx.get("deadlineAt"));
        if (tctx.get("reason") != null && !String.valueOf(tctx.get("reason")).isEmpty()) v.put("reason", String.valueOf(tctx.get("reason")));
        if (tctx.get("parts") instanceof Number && ((Number) tctx.get("parts")).intValue() > 1) {
            v.put("part", ((Number) tctx.get("part")).intValue());
            v.put("parts", ((Number) tctx.get("parts")).intValue());
        }
        v.put("allowSelf", jsNumberOr0(r.get("allow_self")) != 0);
        List<List<String>> summary = new ArrayList<>();
        int n = 0;
        for (Map.Entry<String, Object> e : snapshot.entrySet()) {
            if (n++ >= 6) break;
            Object val = e.getValue();
            String text = val == null ? "" : (val instanceof Map || val instanceof List ? safeJson(val) : jsString(val));
            summary.add(List.of(e.getKey(), clip(text, 80)));
        }
        v.put("summary", summary);
        if (full) v.put("record", snapshot);
        if ("pending".equals(r.get("status"))) v.putAll(approvalProgress(r));
        return v;
    }

    private String safeJson(Object o) {
        try { return mapper.writeValueAsString(o); } catch (Exception e) { return String.valueOf(o); }
    }

    private static Actor cleanActor(Actor a) {
        if (a == null || a.id == null || a.id.isEmpty()) return null;
        List<String> roles = new ArrayList<>();
        for (String r : a.roles) if (r != null && !r.isEmpty() && roles.size() < 50) roles.add(clip(r, 200));
        return new Actor(clip(a.id, 200), a.email == null ? null : clip(a.email, 200), a.name == null ? null : clip(a.name, 200), roles);
    }

    /** Despacha as ações de aprovação. `actor` vem SEMPRE da sessão do app, nunca do corpo do pedido. */
    public Map<String, Object> approvalOp(String action, Map<String, Object> data, Actor actor) throws Exception {
        Actor a = cleanActor(actor);
        Map<String, Object> d = data == null ? new LinkedHashMap<>() : data;
        switch (action) {
            case "approval_list": return listApprovals(d, a);
            case "approval_decide": return decideApproval(String.valueOf(d.get("taskId")), String.valueOf(d.get("decision")), d.get("comment") == null ? null : String.valueOf(d.get("comment")), a, Boolean.TRUE.equals(d.get("confirmConflict")));
            case "approval_history": return approvalHistory(d.get("table") == null ? null : String.valueOf(d.get("table")), d.get("pk") == null ? null : String.valueOf(d.get("pk")));
            case "approval_admin_list": return adminListApprovals(d.get("status") == null ? null : String.valueOf(d.get("status")));
            case "approval_overview": return Boolean.TRUE.equals(d.get("metrics")) ? approvalMetrics() : approvalOverview(Boolean.TRUE.equals(d.get("countOnly")));
            case "approval_cancel": return cancelApproval(String.valueOf(d.get("taskId")), a);
            case "approval_delegate": return delegateApproval(String.valueOf(d.get("taskId")), d.get("to") == null ? "" : String.valueOf(d.get("to")), d.get("comment") == null ? null : String.valueOf(d.get("comment")), a);
            case "approval_users": return approvalUsers(a);
            case "approval_locks": return hold.listLocks(d, a);
            default: throw new IllegalArgumentException("Ação de aprovação desconhecida.");
        }
    }

    private Map<String, Object> mapOf(String k, Object v) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put(k, v);
        return m;
    }

    protected Map<String, Object> listApprovals(Map<String, Object> d, Actor actor) throws Exception {
        if (actor == null) throw new IllegalStateException("Usuário não identificado.");
        Object taskId = d.get("taskId");
        String view = d.get("view") == null ? null : String.valueOf(d.get("view"));
        boolean countOnly = Boolean.TRUE.equals(d.get("countOnly"));
        return approvalRead(() -> {
            if (taskId != null && !String.valueOf(taskId).isEmpty()) {
                List<Object> p = new ArrayList<>();
                p.add(String.valueOf(taskId));
                List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE id = " + ph(1), p);
                if (rows.isEmpty()) return mapOf("tasks", new ArrayList<>());
                Map<String, Object> t = normRow(rows.get(0));
                boolean mine = approvalAllows(assigneesOf(t.get("assignees")), actor) || actor.id.equals(t.get("requested_by")) || actor.id.equals(t.get("decided_by"));
                List<Object> out = new ArrayList<>();
                if (mine) {
                    Map<String, Object> full = taskView(t, true);
                    // retida (nível 2): o que muda (valor de hoje contra o proposto) e o que mudou desde o pedido
                    Map<String, Object> held = retain.detailOf(t);
                    if (held != null) { full = new LinkedHashMap<>(full); full.put("hold", held); }
                    out.add(full);
                }
                return mapOf("tasks", out);
            }
            if ("requested".equals(view) || "decided".equals(view)) {
                String col = "requested".equals(view) ? "requested_by" : "decided_by";
                String order = "requested".equals(view) ? "created_at" : "decided_at";
                List<Object> p = new ArrayList<>();
                p.add(actor.id);
                List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE " + col + " = " + ph(1) + " ORDER BY " + order + " DESC " + limitSql(100), p);
                List<Object> out = new ArrayList<>();
                for (Map<String, Object> r : rows) out.add(taskView(normRow(r), false));
                return mapOf("tasks", out);
            }
            List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at DESC " + limitSql(300), new ArrayList<>());
            List<Object> out = new ArrayList<>();
            for (Map<String, Object> r : rows) {
                Map<String, Object> t = normRow(r);
                if (!approvalAllows(assigneesOf(t.get("assignees")), actor)) continue;
                if (hasVoted(t, actor.id)) continue; // já votou: espera os outros
                if (jsNumberOr0(t.get("allow_self")) == 0 && t.get("requested_by") != null && actor.id.equals(t.get("requested_by"))) continue; // quem pediu não decide (sem a opção do bloco)
                out.add(taskView(t, false));
            }
            // só a quantidade (o contador do cabeçalho): não leva as tarefas pela rede
            if (countOnly) return mapOf("count", out.size());
            return mapOf("tasks", out);
        }, countOnly ? mapOf("count", 0) : mapOf("tasks", new ArrayList<>()));
    }

    protected Map<String, Object> approvalHistory(String table, String pk) throws Exception {
        if (table == null || pk == null) return mapOf("events", new ArrayList<>());
        return approvalRead(() -> {
            List<Object> p = new ArrayList<>();
            p.add(table);
            p.add(pk);
            List<Map<String, Object>> rows = executeQuery("SELECT event, actor_name, comment_text, created_at FROM mb_approval_history WHERE table_name = " + ph(1) + " AND record_pk = " + ph(2) + " ORDER BY created_at ASC " + limitSql(200), p);
            List<Object> events = new ArrayList<>();
            for (Map<String, Object> r : rows) {
                Map<String, Object> h = normRow(r);
                Map<String, Object> e = new LinkedHashMap<>();
                e.put("event", h.get("event"));
                e.put("by", h.get("actor_name") == null ? "" : h.get("actor_name"));
                e.put("comment", h.get("comment_text") == null ? "" : h.get("comment_text"));
                e.put("at", h.get("created_at"));
                events.add(e);
            }
            return mapOf("events", events);
        }, mapOf("events", new ArrayList<>()));
    }

    /**
     * Painel de processos em andamento (SOMENTE LEITURA): as tarefas de aprovação pendentes, em que etapa (bloco "Aguardar aprovação" do fluxo)
     * estão e desde quando. Quem pode ver é decidido por quem chama (o controlador), não por aqui. Mesma resposta do núcleo JS (approvalOverview).
     */
    private static Map<String, Object> metricsRow(String k1, String v1, String k2, String v2, double[] c) {
        Map<String, Object> o = new LinkedHashMap<>();
        o.put(k1, v1);
        if (k2 != null) o.put(k2, v2);
        o.put("decided", (int) c[0]);
        o.put("avgMinutes", c[2] > 0 ? Math.round(c[1] / c[2]) : 0L);
        return o;
    }

    private static void metricsBump(Map<String, double[]> map, String key, Double minutes) {
        double[] c = map.computeIfAbsent(key, k -> new double[3]); // [decididas, soma de minutos, com tempo]
        c[0] += 1;
        if (minutes != null) { c[1] += minutes; c[2] += 1; }
    }

    private static double instantMillis(Object v) {
        try { return java.time.Instant.parse(String.valueOf(v)).toEpochMilli(); } catch (Exception e) { return Double.NaN; }
    }

    /**
     * Indicadores das aprovações já concluídas (até as 1000 mais recentes): quantas por situação, tempo médio de decisão (minutos), quantas precisaram
     * de lembrete (atrasadas), e por aprovador e por etapa (a etapa mais lenta é o gargalo). Vem pela mesma ação do painel de processos (approval_overview).
     */
    protected Map<String, Object> approvalMetrics() throws Exception {
        Map<String, Object> empty = new LinkedHashMap<>();
        Map<String, Object> em = new LinkedHashMap<>();
        em.put("total", 0); em.put("approved", 0); em.put("rejected", 0); em.put("cancelled", 0); em.put("avgMinutes", 0); em.put("late", 0);
        em.put("deadlineMet", 0); em.put("deadlineMissed", 0); em.put("noDeadline", 0); em.put("overdueNow", 0); em.put("truncated", false);
        em.put("byApprover", new ArrayList<>()); em.put("byStage", new ArrayList<>());
        empty.put("metrics", em);
        return approvalRead(() -> {
            List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE status <> 'pending' ORDER BY created_at DESC " + limitSql(1001), new ArrayList<>());
            boolean truncated = rows.size() > 1000;
            List<Map<String, Object>> list = truncated ? rows.subList(0, 1000) : rows;
            List<Map<String, Object>> pending = executeQuery("SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at ASC " + limitSql(501), new ArrayList<>());
            int approved = 0, rejected = 0, cancelled = 0, late = 0, timed = 0, deadlineMet = 0, deadlineMissed = 0, noDeadline = 0, overdueNow = 0;
            double nowMs = (double) System.currentTimeMillis();
            for (Map<String, Object> pr : pending.subList(0, Math.min(500, pending.size()))) {
                Object dl = parseJsonMap(normRow(pr).get("ctx")).get("deadlineAt");
                double limit = dl == null ? Double.NaN : instantMillis(dl);
                if (!Double.isNaN(limit) && limit < nowMs) overdueNow++;
            }
            double sum = 0;
            Map<String, double[]> approvers = new LinkedHashMap<>();
            Map<String, double[]> stages = new LinkedHashMap<>();
            Map<String, String[]> stageInfo = new LinkedHashMap<>();
            for (Map<String, Object> r : list) {
                Map<String, Object> t = normRow(r);
                String st = String.valueOf(t.get("status"));
                if ("approved".equals(st)) approved++;
                else if ("rejected".equals(st)) rejected++;
                else { cancelled++; continue; }
                if (jsNumberOr0(t.get("reminder_count")) > 0) late++;
                double a = instantMillis(t.get("created_at")), b = instantMillis(t.get("decided_at"));
                Double minutes = !Double.isNaN(a) && !Double.isNaN(b) && b >= a ? (b - a) / 60000.0 : null;
                if (minutes != null) { sum += minutes; timed++; }
                Object dlObj = parseJsonMap(t.get("ctx")).get("deadlineAt");
                double limitMs = dlObj == null ? Double.NaN : instantMillis(dlObj);
                if (Double.isNaN(limitMs)) noDeadline++;
                else if (!Double.isNaN(b) && b <= limitMs) deadlineMet++;
                else deadlineMissed++;
                String who = t.get("decided_by_name") != null && !String.valueOf(t.get("decided_by_name")).isEmpty() ? String.valueOf(t.get("decided_by_name")) : (t.get("decided_by") == null ? "" : String.valueOf(t.get("decided_by")));
                metricsBump(approvers, who, minutes);
                Flow flow = null;
                for (Flow f : workflows) if (f.id.equals(String.valueOf(t.get("workflow_id")))) flow = f;
                String label = "";
                if (flow != null && arr(flow.data, "nodes") != null) {
                    for (JsonNode n : arr(flow.data, "nodes")) {
                        if (String.valueOf(t.get("node_id")).equals(str(n, "id")) && "approval".equals(str(n, "type"))) {
                            String l = str(n.get("data"), "label");
                            label = l == null ? "" : l.trim();
                        }
                    }
                }
                String stage = label.isEmpty() ? "Aprovação" : label;
                String wf = t.get("workflow_name") == null ? "" : String.valueOf(t.get("workflow_name"));
                String key = wf + "\u0001" + stage;
                metricsBump(stages, key, minutes);
                stageInfo.put(key, new String[]{wf, stage});
            }
            List<Map<String, Object>> byApprover = new ArrayList<>();
            for (Map.Entry<String, double[]> e : approvers.entrySet()) byApprover.add(metricsRow("name", e.getKey(), null, null, e.getValue()));
            byApprover.sort((x, y) -> {
                int c = Integer.compare((int) y.get("decided"), (int) x.get("decided"));
                return c != 0 ? c : String.valueOf(x.get("name")).compareTo(String.valueOf(y.get("name")));
            });
            List<Map<String, Object>> byStage = new ArrayList<>();
            for (Map.Entry<String, double[]> e : stages.entrySet()) byStage.add(metricsRow("workflow", stageInfo.get(e.getKey())[0], "stage", stageInfo.get(e.getKey())[1], e.getValue()));
            byStage.sort((x, y) -> {
                int c = Long.compare((long) y.get("avgMinutes"), (long) x.get("avgMinutes"));
                if (c == 0) c = Integer.compare((int) y.get("decided"), (int) x.get("decided"));
                return c != 0 ? c : String.valueOf(x.get("stage")).compareTo(String.valueOf(y.get("stage")));
            });
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("total", list.size());
            m.put("approved", approved);
            m.put("rejected", rejected);
            m.put("cancelled", cancelled);
            m.put("avgMinutes", timed > 0 ? Math.round(sum / timed) : 0L);
            m.put("late", late);
            m.put("deadlineMet", deadlineMet);
            m.put("deadlineMissed", deadlineMissed);
            m.put("noDeadline", noDeadline);
            m.put("overdueNow", overdueNow);
            m.put("truncated", truncated);
            m.put("byApprover", new ArrayList<>(byApprover.subList(0, Math.min(10, byApprover.size()))));
            m.put("byStage", new ArrayList<>(byStage.subList(0, Math.min(10, byStage.size()))));
            return mapOf("metrics", m);
        }, empty);
    }

    protected Map<String, Object> approvalOverview(boolean countOnly) throws Exception {
        Map<String, Object> empty = new LinkedHashMap<>();
        empty.put("count", 0);
        empty.put("truncated", false);
        if (!countOnly) { empty.put("stages", new ArrayList<>()); empty.put("tasks", new ArrayList<>()); }
        return approvalRead(() -> {
            List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at ASC " + limitSql(501), new ArrayList<>());
            boolean truncated = rows.size() > 500;
            List<Map<String, Object>> list = truncated ? rows.subList(0, 500) : rows;
            Map<String, Object> res = new LinkedHashMap<>();
            if (countOnly) {
                res.put("count", list.size());
                res.put("truncated", truncated);
                return res;
            }
            List<Object> tasks = new ArrayList<>();
            Map<String, Map<String, Object>> byStage = new LinkedHashMap<>();
            for (Map<String, Object> r : list) {
                Map<String, Object> t = normRow(r);
                Flow flow = null;
                for (Flow f : workflows) if (f.id.equals(String.valueOf(t.get("workflow_id")))) flow = f;
                String label = "";
                if (flow != null && arr(flow.data, "nodes") != null) {
                    for (JsonNode n : arr(flow.data, "nodes")) {
                        if (String.valueOf(t.get("node_id")).equals(str(n, "id")) && "approval".equals(str(n, "type"))) {
                            String l = str(n.get("data"), "label");
                            label = l == null ? "" : l.trim();
                        }
                    }
                }
                String stage = label.isEmpty() ? "Aprovação" : label;
                String wf = t.get("workflow_name") == null ? "" : String.valueOf(t.get("workflow_name"));
                Map<String, Object> assignees = parseJsonMap(t.get("assignees"));
                List<Object> groups = new ArrayList<>();
                Object g = assignees.get("groups");
                if (g instanceof List<?> gl) for (Object x : gl) if (groups.size() < 20) groups.add(String.valueOf(x));
                Object u = assignees.get("users");
                Map<String, Object> v = new LinkedHashMap<>();
                v.put("id", t.get("id"));
                v.put("title", t.get("title"));
                v.put("workflow", wf);
                v.put("stage", stage);
                v.put("table", t.get("table_name"));
                v.put("recordPk", t.get("record_pk"));
                v.put("requestedBy", t.get("requested_by_name") != null && !String.valueOf(t.get("requested_by_name")).isEmpty() ? t.get("requested_by_name") : (t.get("requested_by") == null ? "" : t.get("requested_by")));
                v.put("createdAt", t.get("created_at"));
                v.put("dueAt", t.get("due_at"));
                v.put("waitingGroups", groups);
                v.put("waitingUsers", u instanceof List<?> ul ? ul.size() : 0);
                tasks.add(v);
                String key = wf + "\u0001" + stage;
                Map<String, Object> cur = byStage.get(key);
                if (cur != null) cur.put("count", ((Integer) cur.get("count")) + 1);
                else {
                    Map<String, Object> s = new LinkedHashMap<>();
                    s.put("workflow", wf);
                    s.put("stage", stage);
                    s.put("count", 1);
                    s.put("oldestAt", t.get("created_at"));
                    byStage.put(key, s);
                }
            }
            List<Map<String, Object>> stages = new ArrayList<>(byStage.values());
            stages.sort((a, b) -> {
                int c = Integer.compare((Integer) b.get("count"), (Integer) a.get("count"));
                return c != 0 ? c : String.valueOf(a.get("oldestAt")).compareTo(String.valueOf(b.get("oldestAt")));
            });
            res.put("count", tasks.size());
            res.put("truncated", truncated);
            res.put("stages", stages);
            res.put("tasks", tasks);
            return res;
        }, empty);
    }

    protected Map<String, Object> adminListApprovals(String status) throws Exception {
        return approvalRead(() -> {
            String where = status != null && APPROVAL_STATUSES.contains(status) ? "WHERE status = '" + status + "'" : "";
            List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks " + where + " ORDER BY created_at DESC " + limitSql(300), new ArrayList<>());
            List<Object> out = new ArrayList<>();
            for (Map<String, Object> r : rows) out.add(taskView(normRow(r), false));
            return mapOf("tasks", out);
        }, mapOf("tasks", new ArrayList<>()));
    }

    /** Pessoas que podem assumir uma tarefa (a lista do seletor de "Delegar"): { users: [{ id, email, name }] }. */
    protected Map<String, Object> approvalUsers(Actor actor) throws Exception {
        List<Map<String, Object>> out = new ArrayList<>();
        if (actor == null) return mapOf("users", out);
        // a lista de pessoas só serve a quem pode delegar: o dono do projeto ou quem é aprovador de alguma tarefa pendente
        if (!actor.id.startsWith("member:")) {
            List<Map<String, Object>> pend = new ArrayList<>();
            try { pend = executeQuery("SELECT * FROM mb_approval_tasks WHERE status = 'pending' ORDER BY created_at DESC " + limitSql(300), new ArrayList<>()); } catch (Exception e) { String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT); if (!(m.contains("42p01") || m.contains("ora-00942") || m.contains("does not exist") || m.contains("não existe"))) throw e; }
            boolean any = false;
            for (Map<String, Object> r : pend) if (approvalAllows(assigneesOf(normRow(r).get("assignees")), actor)) { any = true; break; }
            if (!any) return mapOf("users", out);
        }
        List<Map<String, Object>> users = ports.recipients != null ? ports.recipients.listUsers() : null;
        if (users != null) {
            for (Map<String, Object> u : users) {
                if (out.size() >= 500) break;
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("id", String.valueOf(u.get("id")));
                m.put("email", u.get("email") == null ? "" : String.valueOf(u.get("email")));
                m.put("name", u.get("name") == null ? "" : String.valueOf(u.get("name")));
                out.add(m);
            }
        }
        return mapOf("users", out);
    }

    /**
     * Delegação (reatribuição): quem pode decidir a tarefa (ou o dono do projeto) passa a tarefa PENDENTE a outra pessoa. A tarefa deixa de valer para os
     * perfis e usuários de antes e passa a valer só para a pessoa escolhida; o histórico guarda de quem para quem, e a pessoa recebe o aviso por e-mail.
     */
    protected Map<String, Object> delegateApproval(String taskId, String to, String comment, Actor actor) throws Exception {
        if (actor == null) throw new IllegalStateException("Usuário não identificado.");
        String target = to == null ? "" : to.trim();
        if (target.isEmpty()) throw new IllegalStateException("Escolha a pessoa que vai assumir a tarefa.");
        ensureApprovalTables();
        List<Object> p = new ArrayList<>();
        p.add(taskId == null ? "" : taskId);
        List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE id = " + ph(1), p);
        if (rows.isEmpty()) throw new IllegalStateException("Tarefa não encontrada.");
        Map<String, Object> task = normRow(rows.get(0));
        if (!"pending".equals(task.get("status"))) throw new IllegalStateException("Só tarefas pendentes podem ser delegadas.");
        // o dono do projeto (id "member:...", que só o servidor monta) reatribui qualquer uma; os demais, só quem pode decidir a tarefa
        boolean isOwner = actor.id.startsWith("member:");
        Map<String, List<String>> assignees = assigneesOf(task.get("assignees"));
        if (!isOwner && !approvalAllows(assignees, actor)) throw new IllegalStateException("Só um aprovador da tarefa, ou o dono do projeto, pode delegá-la.");
        boolean allowSelf = jsNumberOr0(task.get("allow_self")) != 0;
        if (!isOwner && !allowSelf && task.get("requested_by") != null && actor.id.equals(task.get("requested_by"))) throw new IllegalStateException("Quem pediu a aprovação não pode delegá-la.");
        if (!allowSelf && task.get("requested_by") != null && target.equals(String.valueOf(task.get("requested_by")))) throw new IllegalStateException("Quem pediu a aprovação não pode assumi-la.");
        if (assignees.get("groups").isEmpty() && assignees.get("users").size() == 1 && target.equals(assignees.get("users").get(0))) throw new IllegalStateException("A tarefa já está com essa pessoa.");
        // tarefa com quórum na primeira etapa: o delegado toma SÓ o lugar de quem delegou (os outros aprovadores continuam); sem quórum, a tarefa passa inteira à pessoa
        Map<String, Object> dctx = parseJsonMap(task.get("ctx"));
        int dstage = dctx.get("stage") == null ? 1 : (int) jsNumberOr0(dctx.get("stage"));
        if (dstage < 1) dstage = 1;
        double dquorum = jsNumberOr0(dctx.get("quorum"));
        boolean shared = dstage == 1 && dquorum > 1;
        if (shared) {
            List<String> voters = new ArrayList<>();
            Object vv = dctx.get("votes");
            if (vv instanceof List) for (Object o : (List<?>) vv) if (o instanceof Map && ((Map<?, ?>) o).get("id") != null) voters.add(String.valueOf(((Map<?, ?>) o).get("id")));
            if (!isOwner && voters.contains(actor.id)) throw new IllegalStateException("Quem já votou não pode delegar a tarefa.");
            java.util.Set<String> already = new java.util.LinkedHashSet<>(assignees.get("users"));
            already.addAll(voters);
            if (!assignees.get("groups").isEmpty() && ports.recipients != null) {
                try {
                    com.fasterxml.jackson.databind.node.ObjectNode gsel = mapper.createObjectNode();
                    for (String g : assignees.get("groups")) gsel.put(g, "all");
                    com.fasterxml.jackson.databind.node.ObjectNode gwrap = mapper.createObjectNode();
                    gwrap.set("emailGroupsUsers", gsel);
                    List<String> gids = ports.recipients.resolveIds(gwrap);
                    if (gids != null) for (String id : gids) if (id != null) already.add(id);
                } catch (Exception e) { /* sem contar o perfil: vale a conferência pelos ids conhecidos */ }
            }
            already.removeAll(assignees.get("exclude"));
            if (already.contains(target)) throw new IllegalStateException("Essa pessoa já é aprovadora desta tarefa.");
        }
        // a pessoa precisa existir (ter e-mail cadastrado): o mesmo seletor de usuários do bloco
        com.fasterxml.jackson.databind.node.ObjectNode sel = mapper.createObjectNode();
        sel.putArray("__usuarios").add(target);
        com.fasterxml.jackson.databind.node.ObjectNode fake = mapper.createObjectNode();
        fake.set("emailGroupsUsers", sel);
        String email = ports.recipients != null ? ports.recipients.resolveSystem(fake) : null;
        if (email == null || email.isEmpty()) throw new IllegalStateException("Não encontrei essa pessoa (ou ela não tem e-mail) para assumir a tarefa.");
        String label = target;
        try {
            List<Map<String, Object>> users = ports.recipients.listUsers();
            if (users != null) for (Map<String, Object> u : users) {
                if (target.equals(String.valueOf(u.get("id")))) {
                    Object nm = u.get("name") != null && !String.valueOf(u.get("name")).isEmpty() ? u.get("name") : (u.get("email") != null ? u.get("email") : target);
                    label = String.valueOf(nm);
                }
            }
        } catch (Exception e) { /* só o rótulo do histórico: segue com o id */ }
        String note = comment == null || comment.isEmpty() ? "" : clip(comment, 500);
        String by = actor.name != null ? actor.name : (actor.email != null ? actor.email : actor.id);
        Map<String, List<String>> next = new LinkedHashMap<>();
        if (shared) {
            java.util.Set<String> exclude = new java.util.LinkedHashSet<>(assignees.get("exclude"));
            exclude.remove(target);
            if (!isOwner) exclude.add(actor.id);
            java.util.Set<String> users = new java.util.LinkedHashSet<>();
            for (String u : assignees.get("users")) if (isOwner || !u.equals(actor.id)) users.add(u);
            users.add(target);
            next.put("users", new ArrayList<>(users));
            next.put("groups", new ArrayList<>(assignees.get("groups")));
            next.put("exclude", new ArrayList<>(exclude));
        } else {
            next.put("users", new ArrayList<>(List.of(target)));
            next.put("groups", new ArrayList<>());
        }
        List<Object> up = new ArrayList<>();
        up.add(mapper.writeValueAsString(next));
        up.add(String.valueOf(task.get("id")));
        executeQuery("UPDATE mb_approval_tasks SET assignees = " + ph(1) + " WHERE id = " + ph(2) + " AND status = 'pending'", up);
        addApprovalHistory(String.valueOf(task.get("id")), str(task, "table_name"), str(task, "record_pk"), "delegated", actor, clip(by + " → " + label + (note.isEmpty() ? "" : ": " + note), 1000));
        Object req = task.get("requested_by");
        Actor requester = req == null ? null : new Actor(String.valueOf(req), null, task.get("requested_by_name") == null ? null : String.valueOf(task.get("requested_by_name")), null);
        notifyApproversOf(fake, task, requester, false);
        return mapOf("ok", true);
    }

    protected Map<String, Object> cancelApproval(String taskId, Actor actor) throws Exception {
        ensureApprovalTables();
        List<Object> p = new ArrayList<>();
        p.add(taskId == null ? "" : taskId);
        List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE id = " + ph(1), p);
        if (rows.isEmpty()) throw new IllegalStateException("Tarefa não encontrada.");
        Map<String, Object> t = normRow(rows.get(0));
        if (!"pending".equals(t.get("status"))) throw new IllegalStateException("Só tarefas pendentes podem ser canceladas.");
        // só quem pediu pode cancelar (o app não tem o "dono do projeto" do Agente)
        if (!(actor != null && t.get("requested_by") != null && actor.id.equals(t.get("requested_by")))) throw new IllegalStateException("Só quem pediu a aprovação, ou o dono do projeto, pode cancelá-la.");
        List<Object> up = new ArrayList<>();
        up.add(actor.id); up.add(actor.name); up.add(iso(java.time.Instant.now())); up.add(String.valueOf(t.get("id")));
        executeQuery("UPDATE mb_approval_tasks SET status = 'cancelled', decided_by = " + ph(1) + ", decided_by_name = " + ph(2) + ", decided_at = " + ph(3) + " WHERE id = " + ph(4) + " AND status = 'pending'", up);
        addApprovalHistory(String.valueOf(t.get("id")), str(t, "table_name"), str(t, "record_pk"), "cancelled", actor, null);
        // pedido retido por mais de um fluxo: cancelar um cancela todos (sem a gravação, as outras aprovações não servem para nada)
        Map<String, Object> tctx = parseJsonMap(t.get("ctx"));
        BpmApprovalRetain.Group g = "hold".equals(tctx.get("mode")) ? retain.groupOf(t, tctx) : null;
        if (g != null) {
            List<Map<String, Object>> all = new ArrayList<>();
            for (BpmApprovalRetain.Member m : g.all) all.add(m.task);
            retain.cancelTasks(all, actor, "Pedido cancelado.");
        }
        return mapOf("ok", true);
    }

    /**
     * Decisão do aprovador: confere quem é (sessão), grava de forma atômica (só a primeira decisão vale) e RETOMA o fluxo pela saída "approved" ou
     * "rejected" do bloco.
     */
    protected Map<String, Object> decideApproval(String taskId, String decision, String comment, Actor actor) throws Exception {
        return decideApproval(taskId, decision, comment, actor, false);
    }

    /** confirmConflict: o aprovador viu o que mudou no registro (política "avisar o gerente" do nível 2) e confirma gravar por cima. */
    @SuppressWarnings("unchecked")
    protected Map<String, Object> decideApproval(String taskId, String decision, String comment, Actor actor, boolean confirmConflict) throws Exception {
        Actor a = cleanActor(actor);
        if (a == null) throw new IllegalStateException("Usuário não identificado.");
        if (!"approved".equals(decision) && !"rejected".equals(decision)) throw new IllegalArgumentException("Decisão inválida.");
        ensureApprovalTables();
        List<Object> p = new ArrayList<>();
        p.add(taskId == null ? "" : taskId);
        List<Map<String, Object>> rows = executeQuery("SELECT * FROM mb_approval_tasks WHERE id = " + ph(1), p);
        if (rows.isEmpty()) throw new IllegalStateException("Tarefa não encontrada.");
        Map<String, Object> task = normRow(rows.get(0));
        if (!"pending".equals(task.get("status"))) throw new IllegalStateException("Esta tarefa já foi decidida.");
        if (!approvalAllows(assigneesOf(task.get("assignees")), a)) throw new IllegalStateException("Você não é aprovador desta tarefa.");
        if (jsNumberOr0(task.get("allow_self")) == 0 && task.get("requested_by") != null && a.id.equals(task.get("requested_by"))) throw new IllegalStateException("Quem pediu a aprovação não pode aprová-la.");

        if ("approved".equals(decision)) {
            Map<String, Object> step = approvalStage(task, a, comment);
            if (step != null) return step;
        }
        String note = comment == null || comment.isEmpty() ? null : clip(comment, 1000);
        Map<String, Object> taskCtx = parseJsonMap(task.get("ctx"));
        // retida (nível 2): se o registro mudou durante a espera, a política do bloco decide ANTES de gravar a decisão
        // pedido retido por mais de um fluxo: a gravação só acontece quando TODAS as tarefas do pedido estiverem aprovadas (a última decisão grava)
        BpmApprovalRetain.Group group = "hold".equals(taskCtx.get("mode")) ? retain.groupOf(task, taskCtx) : null;
        Map<String, Object> holderTask = group != null ? group.primary.task : task; // a tarefa que guarda a proposta
        Map<String, Object> holderCtx = group != null ? group.primary.ctx : taskCtx;
        boolean isFinal = true;
        if (group != null) {
            for (BpmApprovalRetain.Member m : group.all) {
                if (!String.valueOf(m.task.get("id")).equals(String.valueOf(task.get("id"))) && !"approved".equals(m.task.get("status"))) isFinal = false;
            }
        }
        if ("hold".equals(taskCtx.get("mode")) && "approved".equals(decision) && isFinal) {
            List<Map<String, Object>> also = new ArrayList<>();
            also.add(task);
            BpmApprovalRetain.Outcome outcome = retain.resolveConflict(holderTask, holderCtx, a, confirmConflict, also);
            if (outcome != null && outcome.needsConfirm) {
                Map<String, Object> need = new LinkedHashMap<>();
                need.put("ok", false);
                need.put("needsConfirm", true);
                need.put("conflict", mapOf("fields", outcome.conflict.fields));
                need.put("error", "O registro mudou desde o pedido. Confira o que mudou e confirme para gravar por cima.");
                return need;
            }
            if (outcome != null && outcome.cancelled) {
                Map<String, Object> cancelled = new LinkedHashMap<>();
                cancelled.put("ok", true);
                cancelled.put("resumed", false);
                cancelled.put("cancelled", true);
                cancelled.put("messages", new ArrayList<>());
                cancelled.put("warning", outcome.warning);
                return cancelled;
            }
        }
        String at = iso(java.time.Instant.now());
        String id = String.valueOf(task.get("id"));
        List<Object> up = new ArrayList<>();
        up.add(decision); up.add(a.id); up.add(a.name != null ? a.name : a.email); up.add(at); up.add(note); up.add(id);
        executeQuery("UPDATE mb_approval_tasks SET status = " + ph(1) + ", decided_by = " + ph(2) + ", decided_by_name = " + ph(3) + ", decided_at = " + ph(4) + ", decision_comment = " + ph(5) + " WHERE id = " + ph(6) + " AND status = 'pending'", up);
        // gravação atômica: se outra pessoa decidiu no mesmo instante, a linha não é a nossa
        List<Object> cp = new ArrayList<>();
        cp.add(id);
        List<Map<String, Object>> chk = executeQuery("SELECT decided_by, decided_at FROM mb_approval_tasks WHERE id = " + ph(1), cp);
        Map<String, Object> check = chk.isEmpty() ? new LinkedHashMap<>() : normRow(chk.get(0));
        if (!a.id.equals(check.get("decided_by")) || !at.equals(check.get("decided_at"))) throw new IllegalStateException("Esta tarefa já foi decidida por outra pessoa.");

        // retida (nível 2): aprovar grava a proposta (uma transação); se não gravar, a decisão é desfeita e a tarefa volta a pendente
        List<BpmPorts.Written> heldResults = new ArrayList<>();
        if ("hold".equals(taskCtx.get("mode")) && "approved".equals(decision) && isFinal) {
            try {
                heldResults = retain.apply(holderTask, holderCtx, a);
            } catch (Exception e) {
                List<Object> rp = new ArrayList<>();
                rp.add(id);
                rp.add(a.id);
                executeQuery("UPDATE mb_approval_tasks SET status = 'pending', decided_by = NULL, decided_by_name = NULL, decided_at = NULL, decision_comment = NULL WHERE id = " + ph(1) + " AND decided_by = " + ph(2), rp);
                throw new IllegalStateException("Não foi possível gravar a alteração aprovada: " + e.getMessage());
            }
        }
        addApprovalHistory(id, str(task, "table_name"), str(task, "record_pk"), decision, a, note);
        if (!heldResults.isEmpty()) retain.emitEvents(holderTask, heldResults, a);
        // uma rejeição derruba o pedido inteiro: as outras aprovações pendentes do mesmo pedido são canceladas
        if (group != null && "rejected".equals(decision)) {
            List<Map<String, Object>> others = new ArrayList<>();
            for (BpmApprovalRetain.Member m : group.all) if (!String.valueOf(m.task.get("id")).equals(id)) others.add(m.task);
            retain.cancelTasks(others, a, "Outra aprovação do mesmo pedido foi rejeitada: nada foi gravado.");
        }

        // modo "gravar como pendente": aprovar aplica o valor pedido ao campo de estado; rejeitar devolve o anterior
        String stateWarning = "pending".equals(taskCtx.get("mode")) ? hold.applyStateDecision(task, taskCtx, decision, a) : null;

        // pedido retido por mais de um fluxo: as saídas "Aprovado" só correm quando a gravação acontece (na última aprovação), todas de uma vez;
        // antes disso esta decisão fica registrada e o fluxo espera. Rejeitar retoma só a saída "Rejeitado" desta tarefa (as outras foram canceladas)
        Map<String, Object> result = new LinkedHashMap<>();
        if (group != null && "approved".equals(decision) && !isFinal) {
            result.put("ok", true);
            result.put("resumed", false);
            result.put("waiting", true);
            result.put("messages", new ArrayList<>());
            if (stateWarning != null) result.put("warning", stateWarning);
            return result;
        }
        // pedido NOVO: a linha criada pela gravação (com o id) entra no registro dos e-mails de resposta
        Map<String, Object> created = null;
        for (BpmPorts.Written w : heldResults) if (created == null && "insert".equals(w.action) && w.row != null && String.valueOf(w.table).equals(str(holderTask, "table_name"))) created = w.row;
        List<Object[]> queue = new ArrayList<>(); // { tarefa, quem decidiu (Actor), comentário }
        if (group != null && "approved".equals(decision)) {
            for (BpmApprovalRetain.Member m : group.all) {
                if (String.valueOf(m.task.get("id")).equals(id)) queue.add(new Object[]{task, a, note});
                else queue.add(new Object[]{m.task, new Actor(text(m.task.get("decided_by")), null, text(m.task.get("decided_by_name")), null), text(m.task.get("decision_comment"))});
            }
        } else queue.add(new Object[]{task, a, note});
        List<Object> msgs = new ArrayList<>();
        boolean resumed = false;
        String warning = null;
        for (Object[] q : queue) {
            ResumeOut out = resumeApprovalTask((Map<String, Object>) q[0], decision, (Actor) q[1], (String) q[2], created);
            for (UserMessage um : out.messages) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("text", um.text);
                m.put("type", um.type);
                msgs.add(m);
            }
            if (out.resumed) resumed = true;
            else if (out.warning != null && String.valueOf(((Map<String, Object>) q[0]).get("id")).equals(id)) warning = out.warning;
        }
        result.put("ok", true);
        result.put("resumed", resumed);
        result.put("messages", resumed ? msgs : new ArrayList<>());
        if (!resumed && warning != null) result.put("warning", (stateWarning == null ? "" : stateWarning + " ") + warning);
        else if (stateWarning != null) result.put("warning", stateWarning);
        return result;
    }

    private static String text(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    static final class ResumeOut {
        boolean resumed;
        List<UserMessage> messages = new ArrayList<>();
        String warning;
    }

    /** Retoma o fluxo de uma tarefa decidida pela saída "approved" ou "rejected" do bloco (com {{aprovacao.*}} disponível). */
    private ResumeOut resumeApprovalTask(Map<String, Object> task, String decision, Actor decider, String note, Map<String, Object> created) throws Exception {
        ResumeOut out = new ResumeOut();
        Map<String, Object> taskCtx = parseJsonMap(task.get("ctx"));
        Flow flow = null;
        for (Flow f : workflows) if (f.id.equals(String.valueOf(task.get("workflow_id")))) flow = f;
        JsonNode node = null;
        if (flow != null && arr(flow.data, "nodes") != null) {
            for (JsonNode n : arr(flow.data, "nodes")) if (String.valueOf(task.get("node_id")).equals(str(n, "id")) && "approval".equals(str(n, "type"))) node = n;
        }
        if (node == null) {
            warn("[BPM] Decisão registrada, mas o fluxo (ou o bloco de aprovação) não existe mais ou está inativo.");
            out.warning = "A decisão foi registrada, mas o fluxo foi alterado ou desativado e não continuou.";
            return out;
        }
        Map<String, Object> record = new LinkedHashMap<>(parseJsonMap(task.get("record_snapshot")));
        try { // registro como está hoje (pode ter mudado desde o pedido); sem o registro, vale o guardado
            String pk = str(task, "record_pk");
            String table = str(task, "table_name");
            if (pk != null && table != null) {
                List<Object> rp = new ArrayList<>();
                rp.add(pk);
                List<Map<String, Object>> cur = executeQuery("SELECT * FROM \"" + safeIdent(table) + "\" WHERE " + idCol() + " = " + ph(1) + " " + limitSql(1), rp);
                if (!cur.isEmpty()) record.putAll(cur.get(0));
            }
        } catch (Exception e) { /* segue com o registro guardado */ }
        if (created != null) record.putAll(created);
        Object by = task.get("requested_by");
        Actor requester = by == null ? null : new Actor(String.valueOf(by), null, task.get("requested_by_name") == null ? null : String.valueOf(task.get("requested_by_name")), null);
        final Flow fl = flow;
        final JsonNode nd = node;
        final Map<String, Object> rec = record;
        final String table = String.valueOf(task.get("table_name"));
        final String dec = decision;
        final String noteF = note;
        final Actor who = decider;
        final String motivo = taskCtx.get("reason") == null ? "" : String.valueOf(taskCtx.get("reason"));
        final String parte = taskCtx.get("parts") instanceof Number && ((Number) taskCtx.get("parts")).intValue() > 1 ? ((Number) taskCtx.get("part")).intValue() + " de " + ((Number) taskCtx.get("parts")).intValue() : "";
        final String titulo = task.get("title") == null ? "" : String.valueOf(task.get("title"));
        Actor prev = actorCtx.get();
        actorCtx.set(requester);
        try {
            out.messages = runReported(fl, table, "aprovação", () -> {
                RunCtx ctx = runCtx.get();
                Map<String, String> ap = new LinkedHashMap<>();
                ap.put("decisao", "approved".equals(dec) ? "aprovado" : "rejeitado");
                ap.put("comentario", noteF == null ? "" : noteF);
                ap.put("por", who == null ? "" : (who.name != null ? who.name : (who.email != null ? who.email : (who.id == null ? "" : who.id))));
                ap.put("motivo", motivo);
                ap.put("parte", parte);
                ap.put("titulo", titulo);
                ctx.approval = ap;
                restoreDatasets(ctx, taskCtx);
                return traverseGraph(fl.data, nd, table, rec, dec);
            }, true);
        } finally {
            actorCtx.set(prev);
        }
        out.resumed = true;
        return out;
    }

    /**
     * Nível 2, no Agente: a gravação que a tela faz logo depois do pedido ("create" | "update", com a chave, os dados ou as operações) vira a proposta da
     * tarefa e NÃO é executada. check (opcional) confere as permissões de quem propõe. Devolve { taskId, message } quando reteve, ou null.
     */
    public Map<String, Object> interceptWrite(String table, String action, Object pk, Map<String, Object> data, List<Map<String, Object>> ops, BpmApprovalRetain.Check check, Actor actor) throws Exception {
        return retain.interceptWrite(table, action, pk, data, ops, check, cleanActor(actor));
    }

    /** Antes de gravar (usado no Agente): barra a edição de um registro que aguarda aprovação. Lança o erro com a mensagem. */
    public void assertWriteAllowed(String table, Map<String, Object> row, Object pk) throws Exception {
        String message = hold.checkWrite(table, row, pk);
        if (message != null) throw new IllegalStateException(message);
    }

    public List<Flow> getWorkflows() { return workflows; }
}
