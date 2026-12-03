package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Destinatários "usuários e grupos do sistema" → ids e e-mails (porte de cli/recipients.js). Quem são os usuários e os grupos vem da gestão de acesso
 * do app (tabela de usuários, de grupos e a ligação entre elas), em resources/bpm/approvals.json; sem gestão de acesso só há a tabela de login:
 * dá para achar pessoas, não perfis.
 *
 * `auth`: db_table_name, db_email_column, users_pk_column, groups_table, groups_name_column, groups_pk_column, sync_legacy_groups, user_groups_type,
 * user_role_column, user_roles_table, user_roles_user_col, user_roles_role_col.
 */
final class BpmRecipients {

    private static final Pattern IDENT = Pattern.compile("^[A-Za-z_][A-Za-z0-9_]*$");

    private BpmRecipients() {
    }

    private static String ident(Object s) {
        String v = s == null ? "" : String.valueOf(s);
        return IDENT.matcher(v).matches() ? v : null;
    }

    private static String text(Map<String, Object> auth, String key) {
        Object v = auth.get(key);
        return v == null ? null : String.valueOf(v);
    }

    /** Valor de uma coluna sem depender do caso: o Oracle devolve as chaves em MAIÚSCULAS. */
    private static Object col(Map<String, Object> row, String name) {
        if (row == null || name == null) return null;
        if (row.containsKey(name)) return row.get(name);
        for (Map.Entry<String, Object> e : row.entrySet()) if (e.getKey().equalsIgnoreCase(name)) return e.getValue();
        return null;
    }

    /** Ids dos usuários escolhidos no nó (grupos inteiros e usuários específicos), sem repetir. */
    static List<String> collectUserIds(JsonNode data, Map<String, Object> auth, BpmPorts.Db db, BpmPorts.Log log) throws Exception {
        boolean oracle = "oracle".equals(db.dialect());
        String userPk = ident(auth.get("users_pk_column")) != null ? ident(auth.get("users_pk_column")) : "id";
        String groupPk = ident(auth.get("groups_pk_column")) != null ? ident(auth.get("groups_pk_column")) : "id";
        String idq = oracle ? userPk : "\"" + userPk + "\""; // Oracle: sem aspas (o banco guarda em MAIÚSCULAS)
        String limit1 = oracle ? "FETCH FIRST 1 ROWS ONLY" : "LIMIT 1";
        Set<String> out = new LinkedHashSet<>();

        JsonNode sel = data == null ? null : data.get("emailGroupsUsers");
        if (sel == null || !sel.isObject()) return new ArrayList<>();
        java.util.Iterator<Map.Entry<String, JsonNode>> it = sel.properties().iterator();
        while (it.hasNext()) {
            Map.Entry<String, JsonNode> e = it.next();
            String groupName = e.getKey();
            JsonNode selection = e.getValue();
            if (selection.isArray()) {
                for (JsonNode u : selection) if (!u.isNull() && !u.asText().isEmpty()) out.add(u.asText());
                continue;
            }
            if (!selection.isTextual() || !"all".equals(selection.asText())) continue;
            try {
                String groupsTable = ident(auth.get("groups_table"));
                String linkTable = ident(auth.get("user_roles_table"));
                String type = text(auth, "user_groups_type");
                boolean oneToN = type != null && !type.isEmpty() && !"n_to_n".equals(type);
                boolean legacy = Boolean.TRUE.equals(auth.get("sync_legacy_groups"));
                String nameCol = ident(auth.get("groups_name_column")) != null ? ident(auth.get("groups_name_column")) : "name";
                if (legacy && groupsTable != null && oneToN && ident(auth.get("user_role_column")) != null && ident(auth.get("db_table_name")) != null) {
                    // o perfil é uma coluna da própria tabela de usuários (ex.: usuarios.perfil_id)
                    Object groupId = groupId(db, groupsTable, nameCol, groupPk, groupName, limit1, oracle);
                    if (groupId == null) { if (log != null) log.warn("[BPM] Grupo \"" + groupName + "\" não encontrado na tabela " + groupsTable + "."); continue; }
                    List<Object> p = new ArrayList<>();
                    p.add(groupId);
                    for (Map<String, Object> r : db.query("SELECT " + idq + " FROM \"" + ident(auth.get("db_table_name")) + "\" WHERE \"" + ident(auth.get("user_role_column")) + "\" = " + (oracle ? ":1" : "$1"), p)) {
                        Object v = col(r, userPk);
                        if (v != null) out.add(String.valueOf(v));
                    }
                } else if (legacy && groupsTable != null && linkTable != null) {
                    String userCol = ident(auth.get("user_roles_user_col")) != null ? ident(auth.get("user_roles_user_col")) : "user_id";
                    String roleCol = ident(auth.get("user_roles_role_col")) != null ? ident(auth.get("user_roles_role_col")) : "group_id";
                    Object groupId = groupId(db, groupsTable, nameCol, groupPk, groupName, limit1, oracle);
                    if (groupId == null) { if (log != null) log.warn("[BPM] Grupo \"" + groupName + "\" não encontrado na tabela " + groupsTable + "."); continue; }
                    List<Object> p = new ArrayList<>();
                    p.add(groupId);
                    for (Map<String, Object> r : db.query("SELECT \"" + userCol + "\" FROM \"" + linkTable + "\" WHERE \"" + roleCol + "\" = " + (oracle ? ":1" : "$1"), p)) {
                        Object v = col(r, userCol);
                        if (v != null) out.add(String.valueOf(v));
                    }
                } else if (log != null) {
                    log.warn("[BPM] Perfil \"" + groupName + "\" não pode ser resolvido: o app não tem a gestão de acesso (grupos).");
                }
            } catch (Exception ex) {
                if (log != null) log.warn("[BPM] Erro ao resolver o grupo \"" + groupName + "\": " + ex.getMessage());
            }
        }
        List<String> list = new ArrayList<>();
        for (String v : out) if (!v.isEmpty()) list.add(v);
        return list;
    }

    private static Object groupId(BpmPorts.Db db, String groupsTable, String nameCol, String groupPk, String groupName, String limit1, boolean oracle) throws Exception {
        List<Object> p = new ArrayList<>();
        p.add(groupName);
        List<Map<String, Object>> rows = db.query("SELECT * FROM \"" + groupsTable + "\" WHERE \"" + nameCol + "\" = " + (oracle ? ":1" : "$1") + " " + limit1, p);
        if (rows.isEmpty()) return null;
        Map<String, Object> r = rows.get(0);
        Object v = col(r, groupPk);
        if (v == null) v = col(r, "id");
        if (v == null) v = col(r, groupsTable + "_id");
        if (v == null) v = col(r, "id_" + groupsTable);
        return v;
    }

    /** E-mails (separados por vírgula) dos usuários e grupos escolhidos no nó. */
    static String emails(JsonNode data, Map<String, Object> auth, BpmPorts.Db db, BpmPorts.Log log) throws Exception {
        boolean oracle = "oracle".equals(db.dialect());
        List<String> ids = collectUserIds(data, auth, db, log);
        if (ids.isEmpty()) return "";
        String usersTable = ident(auth.get("db_table_name"));
        String emailCol = ident(auth.get("db_email_column")) != null ? ident(auth.get("db_email_column")) : "email";
        String userPk = ident(auth.get("users_pk_column")) != null ? ident(auth.get("users_pk_column")) : "id";
        if (usersTable == null) {
            if (log != null) log.warn("[BPM] Tabela de usuários do login não configurada: não dá para achar os e-mails.");
            return "";
        }
        try {
            StringBuilder marks = new StringBuilder();
            for (int i = 0; i < ids.size(); i++) marks.append(i == 0 ? "" : ",").append(oracle ? ":" : "$").append(i + 1);
            String idq = oracle ? userPk : "\"" + userPk + "\"";
            List<Object> params = new ArrayList<>(ids);
            Set<String> out = new LinkedHashSet<>();
            for (Map<String, Object> r : db.query("SELECT \"" + emailCol + "\" FROM \"" + usersTable + "\" WHERE " + idq + " IN (" + marks + ")", params)) {
                Object v = col(r, emailCol);
                if (v != null && !String.valueOf(v).isEmpty()) out.add(String.valueOf(v));
            }
            return String.join(",", out);
        } catch (Exception e) {
            if (log != null) log.warn("[BPM] Erro ao buscar os e-mails dos usuários: " + e.getMessage());
            return "";
        }
    }

    /** Pessoas do sistema (tabela de usuários do login) para o seletor de "Delegar": até 500, por nome/e-mail. */
    static List<Map<String, Object>> listUsers(Map<String, Object> auth, BpmPorts.Db db, BpmPorts.Log log) {
        List<Map<String, Object>> out = new ArrayList<>();
        String usersTable = ident(auth.get("db_table_name"));
        if (usersTable == null) return out;
        String userPk = ident(auth.get("users_pk_column")) != null ? ident(auth.get("users_pk_column")) : "id";
        String emailCol = ident(auth.get("db_email_column")) != null ? ident(auth.get("db_email_column")) : "email";
        String nameCol = ident(auth.get("db_name_column"));
        try {
            for (Map<String, Object> r : db.query("SELECT * FROM \"" + usersTable + "\"", new ArrayList<>())) {
                Object id = col(r, userPk);
                if (id == null || String.valueOf(id).isEmpty()) continue;
                Object email = col(r, emailCol);
                Object name = nameCol == null ? null : col(r, nameCol);
                Map<String, Object> u = new java.util.LinkedHashMap<>();
                u.put("id", String.valueOf(id));
                u.put("email", email == null ? "" : String.valueOf(email));
                u.put("name", name == null ? "" : String.valueOf(name));
                out.add(u);
            }
            out.sort((a, b) -> {
                String x = String.valueOf(a.get("name")).isEmpty() ? String.valueOf(a.get("email")) : String.valueOf(a.get("name"));
                String y = String.valueOf(b.get("name")).isEmpty() ? String.valueOf(b.get("email")) : String.valueOf(b.get("name"));
                return x.compareToIgnoreCase(y);
            });
            return out.size() > 500 ? new ArrayList<>(out.subList(0, 500)) : out;
        } catch (Exception e) {
            if (log != null) log.warn("[BPM] Erro ao listar os usuários: " + e.getMessage());
            return new ArrayList<>();
        }
    }

    static String lower(String s) {
        return s == null ? "" : s.toLowerCase(Locale.ROOT);
    }
}
