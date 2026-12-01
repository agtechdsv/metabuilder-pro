package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Aguardar aprovação: modo "gravar como pendente" (nível 1) e trava de edição/exclusão do registro enquanto aguarda. Porte de cli/approvalHold.js
 * (o mesmo comportamento, conferido pelos mesmos cenários de approvals.json).
 *
 * Nível 1 (em "Antes de editar" e "Antes de criar"): a gravação entra no banco, MENOS o campo de estado, que grava o valor "enquanto aguarda"; a tarefa
 * guarda o valor pedido e o anterior (no ctx, JSON: nenhuma coluna nova no banco do cliente). Em "Antes de criar" o registro ainda não existe: a tarefa
 * nasce sem chave (awaitingKey) e é ligada ao registro quando ele é gravado (bindCreated, chamado no evento depois de criar). Aprovar aplica o valor pedido; rejeitar devolve o anterior (ou o de rejeição).
 * Trava: com uma tarefa pendente (modo "pendente", trava ligada), editar ou excluir o registro é barrado. A aplicação da decisão é do próprio motor.
 *
 * É uma classe à parte do motor (BpmEngine) para ele não crescer: recebe do motor, por `Host`, só o que precisa.
 */
final class BpmApprovalHold {

    /** O que o motor oferece a este módulo. */
    interface Host {
        boolean approvalsEnabled();
        List<Map<String, Object>> query(String sql, List<Object> params) throws Exception;
        /** Como query, mas devolve vazio se as tabelas de aprovação ainda não existem (ninguém pediu aprovação). */
        List<Map<String, Object>> queryIfExists(String sql, List<Object> params) throws Exception;
        String ph(int i);
        String idCol();
        String limitSql(int n);
        Map<String, Object> normRow(Map<String, Object> row);
        Map<String, Object> parseJsonMap(Object text);
        /** Cria a tarefa de aprovação do bloco (com o contexto extra) e avisa os aprovadores; devolve o id, ou null se não criou. */
        String requestApproval(JsonNode node, String table, Map<String, Object> data, Map<String, Object> extraCtx) throws Exception;
        void processEvent(String table, String type, Map<String, Object> row, Map<String, Object> oldRow, BpmEngine.Actor actor);
        Map<String, List<String>> assignees(JsonNode nodeData);
        String toJson(Object value) throws Exception;
    }

    static final class Lock {
        String id, title, recordPk, requestedBy, requestedByName, createdAt;
        Map<String, List<String>> assignees;
        Map<String, Object> ctx;
    }

    /** Resultado do bloco no modo "pendente": `block` (configuração inválida: falha FECHADA) ou os dados com o estado trocado e a mensagem. */
    static final class Held {
        String block;
        Map<String, Object> data;
        String message;
    }

    /** Quanto tempo a tarefa de "Antes de criar" espera a chave do registro (a gravação vem logo depois do pedido). */
    private static final long AWAITING_KEY_MS = 10L * 60 * 1000;

    private final Host host;

    BpmApprovalHold(Host host) {
        this.host = host;
    }

    static boolean has(Object v) {
        return v != BpmEngine.UNDEF && v != null && !String.valueOf(v).trim().isEmpty();
    }

    private static String text(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    /**
     * Tarefas pendentes em modo "pendente" da tabela. Por padrão só as que TRAVAM o registro (trava ligada); com `includeUnlocked` também as de trava
     * desligada (para não abrir uma segunda tarefa para o mesmo registro).
     */
    List<Lock> activeLocks(String table, boolean includeUnlocked) throws Exception {
        List<Lock> out = new ArrayList<>();
        if (!host.approvalsEnabled() || table == null || table.isEmpty()) return out;
        List<Object> p = new ArrayList<>();
        p.add(table);
        List<Map<String, Object>> rows = host.queryIfExists("SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name = " + host.ph(1) + " ORDER BY created_at DESC " + host.limitSql(300), p);
        for (Map<String, Object> r : rows) {
            Map<String, Object> t = host.normRow(r);
            Map<String, Object> ctx = host.parseJsonMap(t.get("ctx"));
            if (ctx.get("mode") == null) continue;
            if (Boolean.FALSE.equals(ctx.get("lockEdits")) && !includeUnlocked) continue;
            Lock l = new Lock();
            l.id = text(t.get("id"));
            l.title = text(t.get("title"));
            l.recordPk = text(t.get("record_pk"));
            l.requestedBy = text(t.get("requested_by"));
            l.requestedByName = text(t.get("requested_by_name"));
            l.createdAt = text(t.get("created_at"));
            Map<String, Object> raw = host.parseJsonMap(t.get("assignees"));
            l.assignees = new LinkedHashMap<>();
            for (String k : List.of("users", "groups")) {
                List<String> list = new ArrayList<>();
                if (raw.get(k) instanceof List) for (Object x : (List<?>) raw.get(k)) if (x != null) list.add(String.valueOf(x));
                l.assignees.put(k, list);
            }
            l.ctx = ctx;
            out.add(l);
        }
        return out;
    }

    Lock lockFor(String table, Map<String, Object> row) throws Exception {
        String pk = BpmEngine.pkOfRow(row);
        if (pk == null) return null;
        for (Lock l : activeLocks(table, false)) if (pk.equals(l.recordPk)) return l;
        return null;
    }

    String lockMessage(Lock lock) {
        return "Este registro aguarda aprovação" + (lock != null && lock.requestedByName != null && !lock.requestedByName.isEmpty() ? " (pedido por " + lock.requestedByName + ")" : "") + " e não pode ser alterado até a decisão.";
    }

    private static Held fail(String why) {
        Held h = new Held();
        h.block = "Aprovação mal configurada: " + why + ". A alteração não foi salva.";
        return h;
    }

    /** Troca o valor do campo em TODAS as chaves que a linha já tem para ele (sem diferenciar maiúsculas); se não há nenhuma, cria a chave. */
    private static Map<String, Object> withField(Map<String, Object> data, String field, Object value) {
        Map<String, Object> out = new LinkedHashMap<>(data);
        boolean found = false;
        for (String k : new ArrayList<>(out.keySet())) {
            if (k.equalsIgnoreCase(field)) { out.put(k, value); found = true; }
        }
        if (!found) out.put(field, value);
        return out;
    }

    /** Nó de aprovação no modo "pendente", dentro de um fluxo "Antes de editar". */
    Held holdByState(JsonNode node, String table, Map<String, Object> data, String actionType) throws Exception {
        JsonNode d = node.path("data");
        if (!host.approvalsEnabled()) return fail("este ambiente não tem aprovações");
        String type = String.valueOf(actionType).toUpperCase();
        boolean isCreate = "BEFORE_INSERT".equals(type);
        if (!"BEFORE_UPDATE".equals(type) && !isCreate) return fail("o modo \"gravar como pendente\" só vale em \"Antes de editar\" e \"Antes de criar\"");
        String field = BpmEngine.safeIdent(BpmEngine.str(d, "approvalStateField"));
        String pendingValue = has(BpmEngine.fromJson(d.get("approvalPendingValue"))) ? d.get("approvalPendingValue").asText() : "";
        if (field.isEmpty() || pendingValue.isEmpty()) return fail("informe o campo de estado e o valor enquanto aguarda");
        Map<String, List<String>> assignees = host.assignees(d);
        if (assignees.get("users").isEmpty() && assignees.get("groups").isEmpty()) return fail("escolha quem aprova");
        Object rejectRaw = BpmEngine.fromJson(d.get("approvalRejectValue"));
        String rejectValue = has(rejectRaw) ? String.valueOf(rejectRaw) : null;
        // registro novo não tem valor anterior: sem um valor de rejeição, rejeitar deixaria o campo vazio (pode violar a regra do banco)
        if (isCreate && rejectValue == null) return fail("em \"Antes de criar\" informe o valor se for rejeitado (o registro novo não tem valor anterior)");
        String pk = isCreate ? null : BpmEngine.pkOfRow(data);
        if (!isCreate && pk == null) return fail("o registro não tem chave");

        // edição: o registro como está no banco AGORA é o anterior (a edição ainda não foi gravada). Criação: não há anterior
        Object previous = BpmEngine.UNDEF;
        if (!isCreate) {
            List<Object> p = new ArrayList<>();
            p.add(BpmEngine.rowField(data, "id"));
            List<Map<String, Object>> rows = host.query("SELECT * FROM \"" + BpmEngine.safeIdent(table) + "\" WHERE " + host.idCol() + " = " + host.ph(1) + " " + host.limitSql(1), p);
            previous = rows.isEmpty() ? BpmEngine.UNDEF : BpmEngine.rowField(rows.get(0), field);
        }
        Object sent = BpmEngine.rowField(data, field);
        Object requested = sent == BpmEngine.UNDEF ? previous : sent;
        Map<String, Object> swapped = withField(data, field, pendingValue);

        // já aguarda (trava desligada e a pessoa edita de novo): mantém o estado pendente e não abre outra tarefa
        if (!isCreate) for (Lock l : activeLocks(table, true)) {
            if (pk.equals(l.recordPk) && field.equals(l.ctx.get("stateField"))) {
                Held h = new Held();
                h.data = swapped;
                h.message = "Este registro já aguarda aprovação.";
                return h;
            }
        }

        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("mode", "pending");
        extra.put("stateField", field);
        extra.put("pendingValue", pendingValue);
        extra.put("requestedValue", requested == BpmEngine.UNDEF ? null : requested);
        extra.put("previousValue", previous == BpmEngine.UNDEF ? null : previous);
        extra.put("rejectValue", rejectValue);
        extra.put("lockEdits", !(d.has("approvalLockEdits") && d.get("approvalLockEdits").isBoolean() && !d.get("approvalLockEdits").asBoolean()));
        // a gravação que vem logo depois deste "Antes de editar" (com o valor "aguardando") passa UMA vez pela trava de escrita do Agente
        extra.put("awaitingSave", !isCreate);
        // criação: a tarefa será ligada ao registro quando ele existir; a assinatura ajuda a reconhecê-lo se houver mais de uma criação ao mesmo tempo
        if (isCreate) {
            extra.put("awaitingKey", true);
            extra.put("createSig", createSignature(data, field));
        }
        Map<String, Object> proposed = withField(data, field, requested == BpmEngine.UNDEF ? null : requested);
        String made = host.requestApproval(node, table, proposed, extra);
        if (made == null) return fail("não foi possível pedir a aprovação");
        Held h = new Held();
        h.data = swapped;
        Object msg = BpmEngine.fromJson(d.get("approvalHoldMessage"));
        h.message = has(msg) ? String.valueOf(msg) : "Enviado para aprovação. O campo " + field + " ficou como \"" + pendingValue + "\" até a decisão.";
        return h;
    }

    /** Valores simples que o usuário mandou (menos o campo de estado e os detalhes): servem para reconhecer o registro criado. */
    private static Map<String, Object> createSignature(Map<String, Object> data, String stateField) {
        Map<String, Object> sig = new LinkedHashMap<>();
        for (Map.Entry<String, Object> e : data.entrySet()) {
            if (sig.size() >= 12) break;
            Object v = e.getValue();
            if (e.getKey().startsWith("_") || e.getKey().equalsIgnoreCase(stateField) || v == null || v == BpmEngine.UNDEF || v instanceof Map || v instanceof List) continue;
            sig.put(e.getKey(), v);
        }
        return sig;
    }

    /**
     * Depois de criar (evento INSERT): liga ao registro novo a tarefa de "Antes de criar" que estava esperando a chave. Só considera tarefas do mesmo
     * pedinte, da mesma tabela e recentes; com mais de uma candidata, escolhe a que bate com os valores gravados. Nunca lança (não pode derrubar a criação).
     */
    void bindCreated(String table, Map<String, Object> row, BpmEngine.Actor actor) {
        try {
            if (!host.approvalsEnabled()) return;
            String pk = BpmEngine.pkOfRow(row);
            if (pk == null) return;
            List<Object> p = new ArrayList<>();
            p.add(table);
            List<Map<String, Object>> rows = host.queryIfExists("SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name = " + host.ph(1) + " AND record_pk IS NULL ORDER BY created_at DESC " + host.limitSql(20), p);
            long limit = System.currentTimeMillis() - AWAITING_KEY_MS;
            List<Map<String, Object>> ids = new ArrayList<>();
            List<Map<String, Object>> ctxs = new ArrayList<>();
            for (Map<String, Object> r : rows) {
                Map<String, Object> t = host.normRow(r);
                Map<String, Object> ctx = host.parseJsonMap(t.get("ctx"));
                if (!"pending".equals(ctx.get("mode")) || !Boolean.TRUE.equals(ctx.get("awaitingKey"))) continue;
                if (has(t.get("record_pk"))) continue; // já ligada a um registro
                if (createdBefore(t.get("created_at"), limit)) continue;
                Object by = t.get("requested_by");
                if (actor != null && actor.id != null && by != null && !actor.id.equals(String.valueOf(by))) continue;
                Map<String, Object> id = new LinkedHashMap<>();
                id.put("id", t.get("id"));
                ids.add(id);
                ctxs.add(ctx);
            }
            int chosen = -1;
            if (ids.size() == 1) chosen = 0;
            else for (int i = 0; i < ids.size() && chosen < 0; i++) {
                Object sig = ctxs.get(i).get("createSig");
                boolean all = true;
                if (sig instanceof Map) for (Map.Entry<?, ?> e : ((Map<?, ?>) sig).entrySet()) {
                    if (!BpmEngine.sameValue(BpmEngine.rowField(row, String.valueOf(e.getKey())), e.getValue())) { all = false; break; }
                }
                if (all) chosen = i;
            }
            if (chosen < 0) return;
            Map<String, Object> ctx = new LinkedHashMap<>(ctxs.get(chosen));
            ctx.put("awaitingKey", false);
            ctx.remove("createSig");
            String taskId = String.valueOf(ids.get(chosen).get("id"));
            List<Object> up = new ArrayList<>();
            up.add(pk);
            up.add(host.toJson(ctx));
            up.add(taskId);
            host.query("UPDATE mb_approval_tasks SET record_pk = " + host.ph(1) + ", ctx = " + host.ph(2) + " WHERE id = " + host.ph(3) + " AND record_pk IS NULL", up);
            List<Object> hp = new ArrayList<>();
            hp.add(pk);
            hp.add(taskId);
            host.query("UPDATE mb_approval_history SET record_pk = " + host.ph(1) + " WHERE task_id = " + host.ph(2), hp);
        } catch (Exception e) {
            // não pode derrubar a criação do registro
        }
    }

    /** A tarefa foi criada antes do limite? Se a data não puder ser lida, vale como recente (igual ao motor em JavaScript). */
    static boolean createdBefore(Object createdAt, long limit) {
        try {
            if (createdAt == null) return false;
            if (createdAt instanceof java.sql.Timestamp) return ((java.sql.Timestamp) createdAt).getTime() < limit;
            String s = String.valueOf(createdAt).trim();
            if (s.matches("^\\d{4}-\\d{2}-\\d{2} .*")) s = s.replace(' ', 'T');
            if (!s.endsWith("Z") && !s.matches(".*[+-]\\d{2}:?\\d{2}$")) s = s + "Z";
            return java.time.OffsetDateTime.parse(s).toInstant().toEpochMilli() < limit;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Decisão de uma tarefa no modo "pendente": aprovar aplica o valor pedido; rejeitar devolve o anterior (ou o valor de rejeição). Só mexe no campo de
     * estado e só se ele ainda estiver com o valor "enquanto aguarda" (se mudou, nada é aplicado). Depois dispara os "Ao editar" do registro.
     * Devolve um aviso (texto) quando não aplicou, ou null.
     */
    String applyStateDecision(Map<String, Object> task, Map<String, Object> ctx, String decision, BpmEngine.Actor actor) throws Exception {
        String table = BpmEngine.safeIdent(text(task.get("table_name")));
        String field = BpmEngine.safeIdent(text(ctx.get("stateField")));
        String pk = text(task.get("record_pk"));
        if (table.isEmpty() || field.isEmpty() || pk == null) return "A tarefa não tem o registro ou o campo de estado: nada foi aplicado.";
        String select = "SELECT * FROM \"" + table + "\" WHERE " + host.idCol() + " = " + host.ph(1) + " " + host.limitSql(1);
        List<Object> sp = new ArrayList<>();
        sp.add(pk);
        List<Map<String, Object>> rows = host.query(select, sp);
        if (rows.isEmpty()) return "O registro não existe mais: nada foi aplicado.";
        Map<String, Object> before = new LinkedHashMap<>(rows.get(0));
        Object current = BpmEngine.rowField(before, field);
        if (!BpmEngine.sameValue(current, ctx.get("pendingValue"))) {
            return "O campo " + field + " mudou durante a espera (\"" + (current == null || current == BpmEngine.UNDEF ? "" : BpmEngine.jsString(current)) + "\"): nada foi aplicado ao registro.";
        }
        Object reject = ctx.get("rejectValue");
        Object target = "approved".equals(decision) ? ctx.get("requestedValue") : (has(reject) ? reject : ctx.get("previousValue"));
        List<Object> up = new ArrayList<>();
        up.add(target);
        up.add(pk);
        host.query("UPDATE \"" + table + "\" SET \"" + field + "\" = " + host.ph(1) + " WHERE " + host.idCol() + " = " + host.ph(2), up);
        List<Map<String, Object>> after = host.query(select, sp);
        Map<String, Object> afterRow;
        if (!after.isEmpty()) afterRow = new LinkedHashMap<>(after.get(0));
        else { afterRow = new LinkedHashMap<>(before); afterRow.put(field, target); }
        // os fluxos "Ao editar" do registro veem o estado novo (aprovado: o pedido de verdade; rejeitado: o de antes)
        host.processEvent(text(task.get("table_name")), "UPDATE", afterRow, before, actor);
        return null;
    }

    /**
     * Verificação de escrita (usada no Agente, antes de gravar; os apps exportados usam o gancho "Antes de editar"): a primeira gravação que traz o campo de
     * estado com o valor "aguardando" (a que segue o pedido) passa uma vez; qualquer outra edição de um registro travado é barrada.
     * Devolve a mensagem de bloqueio ou null.
     */
    String checkWrite(String table, Map<String, Object> row, Object pk) throws Exception {
        if (!host.approvalsEnabled() || pk == null || String.valueOf(pk).isEmpty()) return null;
        Map<String, Object> key = new LinkedHashMap<>();
        key.put("id", pk);
        Lock lock = lockFor(table, key);
        if (lock == null) return null;
        Object field = lock.ctx.get("stateField");
        boolean carriesPending = field != null && BpmEngine.sameValue(BpmEngine.rowField(row == null ? new LinkedHashMap<>() : row, String.valueOf(field)), lock.ctx.get("pendingValue"));
        if (Boolean.TRUE.equals(lock.ctx.get("awaitingSave")) && carriesPending) {
            Map<String, Object> next = new LinkedHashMap<>(lock.ctx);
            next.put("awaitingSave", false);
            List<Object> p = new ArrayList<>();
            p.add(host.toJson(next));
            p.add(lock.id);
            host.query("UPDATE mb_approval_tasks SET ctx = " + host.ph(1) + " WHERE id = " + host.ph(2), p);
            return null;
        }
        return lockMessage(lock);
    }

    /** "Travas da tabela": os registros pendentes (todos, ou só o da chave `pk`), para a lista (cadeado) e para a tela do registro (somente leitura). */
    Map<String, Object> listLocks(Map<String, Object> data, BpmEngine.Actor actor) throws Exception {
        Map<String, Object> out = new LinkedHashMap<>();
        List<Object> locks = new ArrayList<>();
        out.put("locks", locks);
        String table = BpmEngine.safeIdent(data.get("table") == null ? null : String.valueOf(data.get("table")));
        if (table.isEmpty()) return out;
        Object pk = data.get("pk");
        for (Lock l : activeLocks(String.valueOf(data.get("table")), false)) {
            if (pk != null && !String.valueOf(pk).isEmpty() && !String.valueOf(pk).equals(l.recordPk)) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("pk", l.recordPk);
            m.put("taskId", l.id);
            m.put("title", l.title);
            m.put("requestedBy", l.requestedByName != null && !l.requestedByName.isEmpty() ? l.requestedByName : (l.requestedBy == null ? "" : l.requestedBy));
            m.put("requestedById", l.requestedBy == null ? "" : l.requestedBy);
            m.put("createdAt", l.createdAt);
            Map<String, Object> approvers = new LinkedHashMap<>();
            approvers.put("groups", l.assignees.get("groups"));
            approvers.put("users", l.assignees.get("users"));
            m.put("approvers", approvers);
            m.put("canCancel", actor != null && l.requestedBy != null && actor.id.equals(l.requestedBy));
            locks.add(m);
        }
        return out;
    }
}
