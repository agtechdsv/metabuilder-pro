package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Aguardar aprovação: modo "só gravar após aprovar" (nível 2, retenção). Porte de cli/approvalRetain.js (o mesmo comportamento, conferido pelos mesmos
 * cenários de approvals.json).
 *
 * Nada é gravado no banco até a aprovação: em "Antes de criar/editar/excluir" o bloco guarda a PROPOSTA na tarefa (o registro inteiro, com os detalhes
 * como a tela mandou) e devolve "retido" ao chamador, que não grava. Aprovar executa a gravação pela porta Writer (uma transação) e dispara os fluxos
 * "Ao criar/editar/excluir"; rejeitar descarta a proposta. Se o registro mudou durante a espera, a política do bloco decide: cancelar a tarefa e avisar
 * quem pediu (padrão) ou deixar o aprovador decidir vendo o que mudou (precisa confirmar). Tudo no ctx da tarefa (JSON): nenhuma coluna nova.
 *
 * É uma classe à parte do motor (BpmEngine) para ele não crescer: recebe do motor, por `Host`, só o que precisa (o Host é o mesmo do BpmApprovalHold).
 */
final class BpmApprovalRetain {

    /** O que o motor oferece a este módulo, além do que o BpmApprovalHold já usa. */
    interface Host extends BpmApprovalHold.Host {
        BpmPorts.Writer writer();
        void addHistory(String taskId, String table, String recordPk, String event, BpmEngine.Actor actor, String comment) throws Exception;
        /** E-mails (separados por vírgula) dos usuários e grupos escolhidos (seletor emailGroupsUsers); vazio se não há a porta. */
        String resolveRecipients(JsonNode nodeData) throws Exception;
        void sendMail(String to, String subject, String body, String template) throws Exception;
        void logError(String message);
    }

    /** Resultado do pedido: `block` (falha FECHADA: a alteração não é salva) ou a tarefa criada com a mensagem para a tela. */
    static final class Kept {
        String block;
        String taskId;
        String message;
    }

    /** O que mudou no registro desde o pedido: as colunas, ou `missing` (o registro sumiu). */
    static final class Conflict {
        final boolean missing;
        final List<String> fields;
        Conflict(boolean missing, List<String> fields) {
            this.missing = missing;
            this.fields = fields;
        }
    }

    /** O que fazer com a aprovação quando o registro mudou: pedir confirmação ao aprovador, ou a tarefa foi cancelada. */
    static final class Outcome {
        boolean needsConfirm;
        Conflict conflict;
        boolean cancelled;
        String warning;
    }

    /** Verificação opcional antes de reter (permissões de quem propõe): se recusar, lança e nada fica retido. */
    interface Check {
        void run() throws Exception;
    }

    /** Quanto tempo a tarefa espera a gravação da tela (Agente): depois disso a gravação "não chegou". */
    private static final long AWAITING_OPS_MS = 10L * 60 * 1000;
    private static final int MAX_BYTES = 1000000;
    private static final int MAX_COLUMNS = 200;
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final Host host;

    BpmApprovalRetain(Host host) {
        this.host = host;
    }

    private static String text(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    private static Kept fail(String why) {
        Kept k = new Kept();
        k.block = "Aprovação mal configurada: " + why + ". A alteração não foi salva.";
        return k;
    }

    /** Colunas simples de um registro (sem objetos, sem as marcas internas `_...`): é o que se compara e o que vai ao SQL. */
    static Map<String, Object> scalars(Map<String, Object> row) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (row == null) return out;
        for (Map.Entry<String, Object> e : row.entrySet()) {
            if (out.size() >= MAX_COLUMNS) break;
            Object v = e.getValue();
            if (e.getKey().startsWith("_")) continue;
            if (v instanceof java.util.Date) { out.put(e.getKey(), BpmEngine.iso(((java.util.Date) v).toInstant())); continue; }
            if (v instanceof Map || v instanceof List) continue;
            out.put(e.getKey(), v);
        }
        return out;
    }

    /** A proposta como a tela mandou: tudo, menos as marcas internas do motor (`_bpm...`). Os detalhes (`_details`) ficam. */
    private static Map<String, Object> stripInternal(Map<String, Object> data) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (Map.Entry<String, Object> e : data.entrySet()) if (!e.getKey().startsWith("_bpm")) out.put(e.getKey(), e.getValue());
        return out;
    }

    /** Operações de uma gravação simples (um registro), no formato do `save_document` do Agente. */
    static List<Map<String, Object>> plainOps(String action, String table, Map<String, Object> data, Object pk) {
        Map<String, Object> op = new LinkedHashMap<>();
        op.put("ref", "m0");
        op.put("action", "create".equals(action) ? "insert" : action);
        op.put("table", table);
        if (!"delete".equals(action)) op.put("data", scalars(data));
        if ("create".equals(action)) op.put("pk", "id");
        else {
            op.put("idColumn", "id");
            op.put("idValue", pk);
        }
        List<Map<String, Object>> ops = new ArrayList<>();
        ops.add(op);
        return ops;
    }

    private Map<String, Object> readRecord(String table, Object pk) throws Exception {
        List<Object> p = new ArrayList<>();
        p.add(pk);
        List<Map<String, Object>> rows = host.query("SELECT * FROM \"" + BpmEngine.safeIdent(table) + "\" WHERE " + host.idCol() + " = " + host.ph(1) + " " + host.limitSql(1), p);
        return rows.isEmpty() ? null : new LinkedHashMap<>(rows.get(0));
    }

    private static String actionOf(String actionType) {
        switch (String.valueOf(actionType).toUpperCase(java.util.Locale.ROOT)) {
            case "BEFORE_INSERT": return "create";
            case "BEFORE_UPDATE": return "update";
            case "BEFORE_DELETE": return "delete";
            default: return null;
        }
    }

    private static String eventOf(String action) {
        switch (String.valueOf(action)) {
            case "insert": return "INSERT";
            case "update": return "UPDATE";
            case "delete": return "DELETE";
            default: return null;
        }
    }

    /**
     * Nó de aprovação no modo "reter", dentro de um fluxo "Antes de criar/editar/excluir". Devolve a tarefa criada (taskId + mensagem) ou `block`
     * (configuração inválida ou ambiente sem como gravar depois: falha FECHADA, a alteração não é salva em vez de passar sem a aprovação).
     */
    Kept request(JsonNode node, String table, Map<String, Object> data, String actionType) throws Exception {
        return request(node, table, data, actionType, null);
    }

    /** primaryId: 2º fluxo (ou seguinte) que também pede aprovação para a MESMA gravação; não guarda a proposta (ela fica na tarefa principal). */
    Kept request(JsonNode node, String table, Map<String, Object> data, String actionType, String primaryId) throws Exception {
        JsonNode d = node.path("data");
        if (!host.approvalsEnabled()) return fail("este ambiente não tem aprovações");
        if (host.writer() == null) return fail("este ambiente não consegue gravar depois da aprovação");
        String action = actionOf(actionType);
        if (action == null) return fail("o modo \"só gravar após aprovar\" só vale em \"Antes de criar\", \"Antes de editar\" e \"Antes de excluir\"");
        Map<String, List<String>> assignees = host.assignees(d);
        if (assignees.get("users").isEmpty() && assignees.get("groups").isEmpty()) return fail("escolha quem aprova");
        String pk = "create".equals(action) ? null : BpmEngine.pkOfRow(data);
        if (!"create".equals(action) && pk == null) return fail("o registro não tem chave");

        if (primaryId != null) {
            Map<String, Object> sec = new LinkedHashMap<>();
            sec.put("mode", "hold");
            sec.put("action", action);
            sec.put("primary", primaryId);
            sec.put("lockEdits", !(d.has("approvalLockEdits") && d.get("approvalLockEdits").isBoolean() && !d.get("approvalLockEdits").asBoolean()));
            sec.put("conflictPolicy", "notify".equals(BpmEngine.str(d, "approvalConflictPolicy")) ? "notify" : "cancel");
            sec.put("conflictScope", "any".equals(BpmEngine.str(d, "approvalConflictScope")) ? "any" : "proposal");
            String secId = host.requestApproval(node, table, data, sec);
            if (secId == null) return fail("não foi possível pedir a aprovação");
            Object m2 = BpmEngine.fromJson(d.get("approvalHoldMessage"));
            Kept k2 = new Kept();
            k2.taskId = secId;
            k2.message = BpmApprovalHold.has(m2) ? String.valueOf(m2) : "Enviado para aprovação. A alteração só será gravada depois da aprovação.";
            return k2;
        }
        Map<String, Object> proposal = stripInternal(data);
        if (host.toJson(proposal).getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) return fail("a alteração é grande demais para ficar retida");
        Map<String, Object> baseline = null;
        if ("update".equals(action)) {
            Map<String, Object> current = readRecord(table, pk);
            if (current == null) return fail("o registro não existe mais");
            baseline = scalars(current);
        }

        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("mode", "hold");
        extra.put("action", action);
        extra.put("proposal", proposal);
        extra.put("baseline", baseline);
        extra.put("lockEdits", !(d.has("approvalLockEdits") && d.get("approvalLockEdits").isBoolean() && !d.get("approvalLockEdits").asBoolean()));
        extra.put("conflictPolicy", "notify".equals(BpmEngine.str(d, "approvalConflictPolicy")) ? "notify" : "cancel");
        extra.put("conflictScope", "any".equals(BpmEngine.str(d, "approvalConflictScope")) ? "any" : "proposal");
        // Agente: a gravação real vem da tela logo depois deste pedido e é capturada (interceptWrite); a exclusão é montada aqui
        if (host.writer().needsOps()) {
            if ("delete".equals(action)) extra.put("ops", plainOps("delete", table, null, pk));
            else extra.put("awaitingOps", true);
        }
        String taskId = host.requestApproval(node, table, data, extra);
        if (taskId == null) return fail("não foi possível pedir a aprovação");
        Object msg = BpmEngine.fromJson(d.get("approvalHoldMessage"));
        Kept k = new Kept();
        k.taskId = taskId;
        k.message = BpmApprovalHold.has(msg) ? String.valueOf(msg) : "Enviado para aprovação. A alteração só será gravada depois da aprovação.";
        return k;
    }

    /**
     * Agente: a gravação que a tela faz logo depois do pedido (insert/update simples ou save_document) NÃO é executada: vira a proposta da tarefa.
     * Devolve { taskId, message } quando reteve, ou null (gravação normal).
     */
    Map<String, Object> interceptWrite(String table, String action, Object pk, Map<String, Object> data, List<Map<String, Object>> ops, Check check, BpmEngine.Actor actor) throws Exception {
        if (!host.approvalsEnabled() || actor == null || actor.id == null || actor.id.isEmpty() || table == null || table.isEmpty()) return null;
        List<Object> p = new ArrayList<>();
        p.add(table);
        List<Map<String, Object>> rows = host.queryIfExists("SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name = " + host.ph(1) + " ORDER BY created_at DESC " + host.limitSql(20), p);
        long limit = System.currentTimeMillis() - AWAITING_OPS_MS;
        Map<String, Object> chosen = null;
        Map<String, Object> chosenCtx = null;
        for (Map<String, Object> r : rows) {
            Map<String, Object> t = host.normRow(r);
            Map<String, Object> ctx = host.parseJsonMap(t.get("ctx"));
            if (!"hold".equals(ctx.get("mode")) || !Boolean.TRUE.equals(ctx.get("awaitingOps")) || !String.valueOf(action).equals(ctx.get("action"))) continue;
            if (!actor.id.equals(text(t.get("requested_by")))) continue;
            if (BpmApprovalHold.createdBefore(t.get("created_at"), limit)) continue;
            if ("update".equals(action) && !String.valueOf(t.get("record_pk")).equals(String.valueOf(pk))) continue;
            if (chosen == null || String.valueOf(t.get("created_at")).compareTo(String.valueOf(chosen.get("created_at"))) >= 0) { chosen = t; chosenCtx = ctx; } // a mais recente
        }
        if (chosen == null) return null;
        if (check != null) check.run();
        Map<String, Object> next = new LinkedHashMap<>(chosenCtx);
        next.put("ops", ops != null && !ops.isEmpty() ? ops : plainOps(action, table, data, pk));
        next.remove("awaitingOps");
        String json = host.toJson(next);
        if (json.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES * 2) throw new IllegalStateException("A alteração é grande demais para ficar retida.");
        List<Object> up = new ArrayList<>();
        up.add(json);
        up.add(chosen.get("id"));
        host.query("UPDATE mb_approval_tasks SET ctx = " + host.ph(1) + " WHERE id = " + host.ph(2), up);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("taskId", chosen.get("id"));
        out.put("message", "Enviado para aprovação. A alteração só será gravada depois da aprovação.");
        return out;
    }

    /**
     * App exportado: o pedido retido nasceu da gravação de um DOCUMENTO (mestre + itens + subitens). O gancho do mestre só recebe os campos do mestre, então
     * o documento inteiro (as operações como a tela mandou) é anexado à tarefa aqui, para a aprovação gravar o conjunto. Passou do limite: lança (quem chamou
     * desfaz tudo). Devolve false quando não há o que anexar (sem operações ou a tarefa não é do modo "reter").
     */
    boolean attachOps(String taskId, List<Map<String, Object>> ops) throws Exception {
        if (ops == null || ops.isEmpty()) return false;
        List<Object> p = new ArrayList<>();
        p.add(taskId);
        List<Map<String, Object>> rows = host.query("SELECT * FROM mb_approval_tasks WHERE id = " + host.ph(1), p);
        Map<String, Object> t = rows.isEmpty() ? null : host.normRow(rows.get(0));
        if (t == null || !"pending".equals(t.get("status"))) throw new IllegalStateException("A tarefa de aprovação não foi encontrada para guardar os itens.");
        Map<String, Object> ctx = host.parseJsonMap(t.get("ctx"));
        if (!"hold".equals(ctx.get("mode"))) return false;
        Map<String, Object> next = new LinkedHashMap<>(ctx);
        next.put("ops", ops);
        next.put("opsKind", "document");
        String json = host.toJson(next);
        if (json.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES * 2) throw new IllegalStateException("A alteração (com os itens) é grande demais para ficar retida.");
        List<Object> up = new ArrayList<>();
        up.add(json);
        up.add(taskId);
        host.query("UPDATE mb_approval_tasks SET ctx = " + host.ph(1) + " WHERE id = " + host.ph(2), up);
        return true;
    }

    /**
     * O registro mudou desde o pedido? Só vale na edição. Compara o que a proposta mexe (padrão) ou todas as colunas, com o valor de quando o pedido foi
     * feito. Devolve as colunas que mudaram, `missing` (o registro sumiu) ou null.
     */
    @SuppressWarnings("unchecked")
    Conflict conflictOf(Map<String, Object> task, Map<String, Object> ctx) throws Exception {
        if (!"update".equals(ctx.get("action")) || !(ctx.get("baseline") instanceof Map)) return null;
        Map<String, Object> baseline = (Map<String, Object>) ctx.get("baseline");
        Map<String, Object> current = readRecord(text(task.get("table_name")), task.get("record_pk"));
        if (current == null) return new Conflict(true, new ArrayList<>());
        List<String> keys = new ArrayList<>();
        if ("any".equals(ctx.get("conflictScope"))) keys.addAll(baseline.keySet());
        else {
            Map<String, Object> proposal = ctx.get("proposal") instanceof Map ? (Map<String, Object>) ctx.get("proposal") : new LinkedHashMap<>();
            for (String k : scalars(proposal).keySet()) for (String b : baseline.keySet()) if (b.equalsIgnoreCase(k)) { keys.add(k); break; }
        }
        List<String> fields = new ArrayList<>();
        for (String k : keys) {
            if (k.equalsIgnoreCase("id")) continue;
            if (!BpmEngine.sameValue(BpmEngine.rowField(baseline, k), BpmEngine.rowField(current, k))) fields.add(k);
        }
        return fields.isEmpty() ? null : new Conflict(false, fields);
    }

    /** Quantos itens há em cada tabela de detalhe da proposta (itens e subitens somados por tabela), para a tela mostrar "3 itens em pedido_itens". */
    static List<Map<String, Object>> detailCounts(Map<String, Object> proposal, Map<String, Object> ctx) {
        Map<String, Integer> counts = new LinkedHashMap<>();
        // app exportado: o documento inteiro fica em ctx.ops (a primeira operação é o mestre; as demais são itens e subitens)
        if (ctx != null && "document".equals(ctx.get("opsKind")) && ctx.get("ops") instanceof List) {
            List<?> ops = (List<?>) ctx.get("ops");
            for (int i = 1; i < ops.size(); i++) {
                Object o = ops.get(i);
                String name = o instanceof Map && ((Map<?, ?>) o).get("table") != null ? String.valueOf(((Map<?, ?>) o).get("table")) : "detalhe";
                counts.merge(name, 1, Integer::sum);
            }
        } else if (proposal != null) walkDetails(proposal.get("_details"), counts);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map.Entry<String, Integer> e : counts.entrySet()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("table", e.getKey());
            m.put("count", e.getValue());
            out.add(m);
        }
        return out;
    }

    private static void walkDetails(Object rows, Map<String, Integer> counts) {
        if (!(rows instanceof List)) return;
        for (Object o : (List<?>) rows) {
            if (!(o instanceof Map)) continue;
            Map<?, ?> d = (Map<?, ?>) o;
            Object name = d.get("model_name") != null ? d.get("model_name") : (d.get("table") != null ? d.get("table") : "detalhe");
            counts.merge(String.valueOf(name), 1, Integer::sum);
            walkDetails(d.get("_details"), counts);
        }
    }

    /**
     * Detalhe de uma tarefa retida para a tela do aprovador: o que muda (valor de HOJE no banco contra o proposto), o que mudou desde o pedido (conflito) e
     * quantos itens a proposta leva. Devolve null se a tarefa não é do modo "reter".
     */
    @SuppressWarnings("unchecked")
    Map<String, Object> detailOf(Map<String, Object> task) throws Exception {
        Map<String, Object> ctx = host.parseJsonMap(task.get("ctx"));
        if (!"hold".equals(ctx.get("mode"))) return null;
        // aprovação "secundária" (outro fluxo pediu para a mesma gravação): mostra a proposta da tarefa principal
        if (ctx.get("primary") != null) {
            Group g = groupOf(task, ctx);
            if (g != null) {
                Map<String, Object> shown = new LinkedHashMap<>(g.primary.task);
                shown.put("status", task.get("status"));
                task = shown;
                ctx = g.primary.ctx;
            }
        }
        Map<String, Object> proposal = ctx.get("proposal") instanceof Map ? (Map<String, Object>) ctx.get("proposal") : new LinkedHashMap<>();
        Map<String, Object> baseline = ctx.get("baseline") instanceof Map ? (Map<String, Object>) ctx.get("baseline") : null;
        String action = text(ctx.get("action"));
        boolean pending = "pending".equals(task.get("status"));
        Map<String, Object> current = null;
        if (!"create".equals(action) && task.get("record_pk") != null && pending) {
            try { current = readRecord(text(task.get("table_name")), task.get("record_pk")); } catch (Exception e) { current = null; }
        }
        Conflict conflict = null;
        if (pending) {
            try { conflict = conflictOf(task, ctx); } catch (Exception e) { conflict = null; }
        }
        java.util.Set<String> conflicted = new java.util.HashSet<>();
        if (conflict != null) for (String f : conflict.fields) conflicted.add(f.toLowerCase(java.util.Locale.ROOT));
        List<Object> changes = new ArrayList<>();
        if ("delete".equals(action)) {
            for (Map.Entry<String, Object> e : scalars(current != null ? current : (baseline != null ? baseline : new LinkedHashMap<>())).entrySet()) {
                changes.add(change(e.getKey(), e.getValue(), null, false));
            }
        } else {
            for (Map.Entry<String, Object> e : scalars(proposal).entrySet()) {
                String field = e.getKey();
                if (field.equalsIgnoreCase("id") && "update".equals(action)) continue;
                Object before = current != null ? BpmEngine.rowField(current, field) : ("update".equals(action) ? BpmEngine.rowField(baseline != null ? baseline : new LinkedHashMap<>(), field) : null);
                Object clean = before == BpmEngine.UNDEF ? null : before;
                if ("update".equals(action) && BpmEngine.sameValue(clean, e.getValue())) continue; // não muda nada neste campo
                changes.add(change(field, clean, e.getValue(), conflicted.contains(field.toLowerCase(java.util.Locale.ROOT))));
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("kind", "hold");
        out.put("action", action);
        out.put("changes", changes.size() > 100 ? new ArrayList<>(changes.subList(0, 100)) : changes);
        out.put("details", detailCounts(proposal, ctx));
        if (conflict == null) out.put("conflict", null);
        else {
            Map<String, Object> c = new LinkedHashMap<>();
            c.put("fields", conflict.fields);
            c.put("missing", conflict.missing);
            out.put("conflict", c);
        }
        out.put("conflictPolicy", ctx.get("conflictPolicy") != null ? ctx.get("conflictPolicy") : "cancel");
        out.put("awaitingOps", Boolean.TRUE.equals(ctx.get("awaitingOps")));
        return out;
    }

    private static Map<String, Object> change(String field, Object before, Object after, boolean conflict) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("field", field);
        m.put("before", before);
        m.put("after", after);
        m.put("conflict", conflict);
        return m;
    }

    /** Uma tarefa do pedido e o seu ctx. */
    static final class Member {
        final Map<String, Object> task;
        final Map<String, Object> ctx;
        Member(Map<String, Object> task, Map<String, Object> ctx) {
            this.task = task;
            this.ctx = ctx;
        }
    }

    /** As tarefas de um mesmo pedido retido por mais de um fluxo: a principal (guarda a proposta) e todas (principal primeiro). */
    static final class Group {
        Member primary;
        final List<Member> all = new ArrayList<>();
    }

    private Member loadMember(String id, Map<String, Object> task, Map<String, Object> ctx) throws Exception {
        if (id.equals(text(task.get("id")))) return new Member(task, ctx);
        List<Object> p = new ArrayList<>();
        p.add(id);
        List<Map<String, Object>> rows = host.query("SELECT * FROM mb_approval_tasks WHERE id = " + host.ph(1), p);
        if (rows.isEmpty()) return null;
        Map<String, Object> t = host.normRow(rows.get(0));
        return new Member(t, host.parseJsonMap(t.get("ctx")));
    }

    /**
     * Vários fluxos "Antes de..." pedindo aprovação para a MESMA gravação: a primeira tarefa é a principal e as demais apontam para ela (ctx.primary); a
     * principal lista as outras (ctx.peers). Devolve null quando a tarefa está sozinha.
     */
    Group groupOf(Map<String, Object> task, Map<String, Object> ctx) throws Exception {
        String primaryId = ctx.get("primary") != null ? text(ctx.get("primary")) : (ctx.get("peers") instanceof List && !((List<?>) ctx.get("peers")).isEmpty() ? text(task.get("id")) : null);
        if (primaryId == null) return null;
        Member primary = loadMember(primaryId, task, ctx);
        if (primary == null) return null;
        Group g = new Group();
        g.primary = primary;
        g.all.add(primary);
        if (primary.ctx.get("peers") instanceof List) {
            for (Object id : (List<?>) primary.ctx.get("peers")) {
                Member m = loadMember(String.valueOf(id), task, ctx);
                if (m != null) g.all.add(m);
            }
        }
        return g;
    }

    /** Guarda na tarefa principal a lista das secundárias (depois que o pedido terminou de passar por todos os fluxos). */
    void linkGroup(String primaryId, List<String> peerIds) throws Exception {
        if (primaryId == null || peerIds.isEmpty()) return;
        List<Object> p = new ArrayList<>();
        p.add(primaryId);
        List<Map<String, Object>> rows = host.query("SELECT * FROM mb_approval_tasks WHERE id = " + host.ph(1), p);
        if (rows.isEmpty()) return;
        Map<String, Object> t = host.normRow(rows.get(0));
        int parts = peerIds.size() + 1;
        Map<String, Object> next = new LinkedHashMap<>(host.parseJsonMap(t.get("ctx")));
        next.put("peers", new ArrayList<>(peerIds));
        next.put("part", 1);
        next.put("parts", parts);
        List<Object> up = new ArrayList<>();
        up.add(host.toJson(next));
        up.add(t.get("id"));
        host.query("UPDATE mb_approval_tasks SET ctx = " + host.ph(1) + " WHERE id = " + host.ph(2), up);
        // cada tarefa sabe qual é a sua parte ("Aprovação 2 de 3 deste pedido")
        for (int i = 0; i < peerIds.size(); i++) {
            List<Object> q = new ArrayList<>();
            q.add(peerIds.get(i));
            List<Map<String, Object>> r = host.query("SELECT * FROM mb_approval_tasks WHERE id = " + host.ph(1), q);
            if (r.isEmpty()) continue;
            Map<String, Object> pt = host.normRow(r.get(0));
            Map<String, Object> pctx = new LinkedHashMap<>(host.parseJsonMap(pt.get("ctx")));
            pctx.put("part", i + 2);
            pctx.put("parts", parts);
            List<Object> pu = new ArrayList<>();
            pu.add(host.toJson(pctx));
            pu.add(pt.get("id"));
            host.query("UPDATE mb_approval_tasks SET ctx = " + host.ph(1) + " WHERE id = " + host.ph(2), pu);
        }
    }

    /** Cancela as tarefas pendentes dadas (rejeição de uma delas, cancelamento do pedido ou bloqueio por outro fluxo). Não avisa ninguém. */
    void cancelTasks(List<Map<String, Object>> tasks, BpmEngine.Actor actor, String why) throws Exception {
        for (Map<String, Object> t : tasks) {
            if (t == null || !"pending".equals(t.get("status"))) continue;
            List<Object> p = new ArrayList<>();
            p.add(actor == null ? null : actor.id);
            p.add(actor == null ? null : (actor.name != null ? actor.name : actor.email));
            p.add(BpmEngine.iso(java.time.Instant.now()));
            p.add(why.length() > 1000 ? why.substring(0, 1000) : why);
            p.add(t.get("id"));
            host.query("UPDATE mb_approval_tasks SET status = 'cancelled', decided_by = " + host.ph(1) + ", decided_by_name = " + host.ph(2) + ", decided_at = " + host.ph(3)
                + ", decision_comment = " + host.ph(4) + " WHERE id = " + host.ph(5) + " AND status = 'pending'", p);
            host.addHistory(text(t.get("id")), text(t.get("table_name")), text(t.get("record_pk")), "cancelled", actor, why);
        }
    }

    /** Bloqueio (ou erro) de outro fluxo depois que alguns já tinham pedido aprovação: ninguém vai gravar, então as tarefas criadas não valem. */
    void discardIds(List<String> ids) throws Exception {
        for (String id : ids) {
            List<Object> p = new ArrayList<>();
            p.add(id);
            List<Map<String, Object>> rows = host.query("SELECT * FROM mb_approval_tasks WHERE id = " + host.ph(1), p);
            if (!rows.isEmpty()) cancelTasks(List.of(host.normRow(rows.get(0))), null, "Pedido bloqueado por outro fluxo: nada foi retido.");
        }
    }

    /** Aviso (e-mail) a quem pediu. Falha no envio não desfaz nada. */
    private void notifyRequester(Map<String, Object> task, String subject, String message) {
        try {
            if (task.get("requested_by") == null) return;
            Map<String, Object> users = new LinkedHashMap<>();
            users.put("__usuarios", List.of(String.valueOf(task.get("requested_by"))));
            Map<String, Object> sel = new LinkedHashMap<>();
            sel.put("emailGroupsUsers", users);
            String to = host.resolveRecipients(MAPPER.valueToTree(sel));
            if (to == null || to.isEmpty()) return;
            host.sendMail(to, subject.length() > 200 ? subject.substring(0, 200) : subject, "<p style=\"margin: 0 0 12px 0;\">" + BpmEngine.escapeHtml(message) + "</p>", "modern");
        } catch (Exception e) {
            host.logError("[BPM] Erro ao avisar quem pediu a aprovação: " + e.getMessage());
        }
    }

    private static String conflictText(Conflict c) {
        return c.missing ? "o registro não existe mais" : "o registro mudou durante a espera (" + String.join(", ", c.fields) + ")";
    }

    /**
     * Antes de decidir "aprovar" uma tarefa retida: se o registro mudou, aplica a política. Devolve null (pode aprovar normalmente), pedido de confirmação
     * (política "avisar o gerente" e ainda sem confirmação: a tarefa continua pendente) ou a tarefa cancelada (política "cancelar": nada foi gravado e quem
     * pediu foi avisado).
     */
    Outcome resolveConflict(Map<String, Object> task, Map<String, Object> ctx, BpmEngine.Actor actor, boolean confirm) throws Exception {
        return resolveConflict(task, ctx, actor, confirm, new ArrayList<>());
    }

    Outcome resolveConflict(Map<String, Object> task, Map<String, Object> ctx, BpmEngine.Actor actor, boolean confirm, List<Map<String, Object>> alsoCancel) throws Exception {
        Conflict conflict = conflictOf(task, ctx);
        if (conflict == null) return null;
        Outcome o = new Outcome();
        if ("notify".equals(ctx.get("conflictPolicy")) && !conflict.missing) {
            if (confirm) return null;
            o.needsConfirm = true;
            o.conflict = conflict;
            return o;
        }
        String warning = "Tarefa cancelada: " + conflictText(conflict) + ". A alteração não foi gravada.";
        // a tarefa principal já pode estar aprovada (a decisão que chegou agora é de uma secundária): só cancela as que ainda estão pendentes
        List<Map<String, Object>> toCancel = new ArrayList<>();
        toCancel.add(task);
        for (Map<String, Object> x : alsoCancel) if (!String.valueOf(x.get("id")).equals(String.valueOf(task.get("id")))) toCancel.add(x);
        cancelTasks(toCancel, actor, warning);
        notifyRequester(task, "Aprovação cancelada: " + task.get("title"), warning + " Faça o pedido de novo se ainda for necessário.");
        o.cancelled = true;
        o.warning = warning;
        return o;
    }

    /** Aprovou: executa a gravação pela porta Writer (UMA transação) e devolve os resultados. Lança se não puder gravar (o chamador desfaz a decisão). */
    @SuppressWarnings("unchecked")
    List<BpmPorts.Written> apply(Map<String, Object> task, Map<String, Object> ctx, BpmEngine.Actor actor) throws Exception {
        if (Boolean.TRUE.equals(ctx.get("awaitingOps"))) throw new IllegalStateException("A gravação deste pedido não chegou ao Agente (a tela fechou antes de salvar). Rejeite a tarefa e peça para refazer.");
        if (!"delete".equals(ctx.get("action")) && ctx.get("proposal") == null) throw new IllegalStateException("A tarefa não guardou a alteração.");
        List<BpmPorts.Written> out = host.writer().apply(String.valueOf(ctx.get("action")), text(task.get("table_name")), text(task.get("record_pk")),
            (Map<String, Object>) ctx.get("proposal"), (List<Map<String, Object>>) ctx.get("ops"), ctx.get("opsKind") == null ? null : String.valueOf(ctx.get("opsKind")), actor);
        return out == null ? new ArrayList<>() : out;
    }

    /** Depois de gravar: dispara "Ao criar/editar/excluir" como se quem pediu tivesse gravado (os "Antes de..." não rodam: não pede aprovação de novo). */
    void emitEvents(Map<String, Object> task, List<BpmPorts.Written> results, BpmEngine.Actor actor) {
        Object by = task.get("requested_by");
        BpmEngine.Actor who = by == null ? actor : new BpmEngine.Actor(String.valueOf(by), null, task.get("requested_by_name") == null ? null : String.valueOf(task.get("requested_by_name")), null);
        for (BpmPorts.Written r : results) {
            String type = eventOf(r.action);
            Map<String, Object> row = "delete".equals(r.action) ? r.oldRow : r.row;
            if (type == null || row == null) continue;
            try {
                host.processEvent(r.table, type, row, "update".equals(r.action) ? r.oldRow : null, who);
            } catch (Exception e) {
                host.logError("[BPM] Erro ao processar " + type + " depois da aprovação: " + e.getMessage());
            }
        }
    }
}
