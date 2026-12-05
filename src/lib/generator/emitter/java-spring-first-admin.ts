import type { AppAST } from '../ast'

/**
 * Primeiro administrador do app Java num banco vazio.
 *
 * O Flyway (V1) cria as tabelas vazias e a V2 só traz as permissões dos grupos que já existem no banco: num banco novo ninguém entra.
 * Com MB_ADMIN_EMAIL e MB_ADMIN_PASSWORD no ambiente, a primeira subida cria o grupo "Administradores" (escrita em todas as telas,
 * inclusive as de gestão de acesso), o usuário com a senha no formato configurado (bcrypt, sha256, md5 ou texto) e o vínculo entre os dois.
 * Só age quando a tabela de usuários está vazia (ou quando o próprio administrador já existe, para completar uma criação interrompida).
 * Cada passo confere antes de gravar: subir de novo não duplica nada.
 */
export function generateJavaFirstAdmin(ast: AppAST, files: Map<string, string>, basePkg: string, groupId: string): void {
  const a = ast.accessAdmin
  if (!a || ast.authConfig?.authType !== 'database') return
  const hash = String(a.hash || ast.authConfig?.hashFormat || 'bcrypt').toLowerCase()
  const J = (v: unknown) => JSON.stringify(String(v ?? ''))
  const slugs = [...new Set(a.views.map(v => v.slug))]
  const link = a.link
  const hashCode = hash === 'bcrypt'
    ? 'return new org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder().encode(raw);'
    : hash === 'sha256' || hash === 'md5'
      ? `java.security.MessageDigest md = java.security.MessageDigest.getInstance(${J(hash === 'sha256' ? 'SHA-256' : 'MD5')});
        StringBuilder hex = new StringBuilder();
        for (byte b : md.digest(raw.getBytes(java.nio.charset.StandardCharsets.UTF_8))) hex.append(String.format("%02x", b));
        return hex.toString();`
      : 'return raw;'

  files.set(`${basePkg}/config/FirstAdminSetup.java`, `package ${groupId}.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Primeiro administrador num banco vazio: defina MB_ADMIN_EMAIL e MB_ADMIN_PASSWORD (e, se quiser, MB_ADMIN_NAME) e suba o app uma vez.
 * Cria o grupo "Administradores" com escrita em todas as telas, o usuário e o vínculo. Não faz nada se já houver usuários.
 * Depois de entrar, tire MB_ADMIN_PASSWORD do ambiente e troque a senha pela tela de usuários.
 */
@Component
public class FirstAdminSetup implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(FirstAdminSetup.class);
    private static final String GROUP_NAME = "Administradores";
    private static final String[] SCREENS = { ${slugs.map(J).join(', ')} };

    private final JdbcTemplate jdbc;

    @Value("\${MB_ADMIN_EMAIL:}")
    private String email;

    @Value("\${MB_ADMIN_PASSWORD:}")
    private String password;

    @Value("\${MB_ADMIN_NAME:Administrador}")
    private String name;

    public FirstAdminSetup(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (email == null || email.isBlank() || password == null || password.isBlank()) return;
        try {
            Long users = jdbc.queryForObject("SELECT COUNT(*) FROM ${a.usersTable}", Long.class);
            Object userId = findOne("SELECT ${a.usersPk} FROM ${a.usersTable} WHERE LOWER(${a.emailCol}) = LOWER(?)", email.trim());
            if (users != null && users > 0 && userId == null) {
                log.info("MB_ADMIN_EMAIL ignorado: o banco já tem usuários (o administrador é criado só num banco vazio).");
                return;
            }
            Object groupKey = findOne("SELECT ${a.groups.pk} FROM ${a.groups.table} WHERE ${a.groups.nameCol} = ?", GROUP_NAME);
            if (groupKey == null) {
                Map<String, Object> g = new LinkedHashMap<>();
                g.put(${J(a.groups.nameCol)}, GROUP_NAME);
                groupKey = insertWithKey(${J(a.groups.table)}, ${J(a.groups.pk)}, g, "SELECT ${a.groups.pk} FROM ${a.groups.table} WHERE ${a.groups.nameCol} = ?", GROUP_NAME);
            }
            if (userId == null) {
                Map<String, Object> u = new LinkedHashMap<>();
                u.put(${J(a.emailCol)}, email.trim());
                u.put(${J(a.passCol)}, hash(password));
${a.nameCol ? `                u.put(${J(a.nameCol)}, name);\n` : ''}${link.kind === 'column' ? `                u.put(${J(link.col)}, groupKey);\n` : ''}                userId = insertWithKey(${J(a.usersTable)}, ${J(a.usersPk)}, u, "SELECT ${a.usersPk} FROM ${a.usersTable} WHERE LOWER(${a.emailCol}) = LOWER(?)", email.trim());
            }
${link.kind === 'table' ? `            if (findOne("SELECT 1 FROM ${link.table} WHERE ${link.userCol} = ? AND ${link.roleCol} = ?", ${link.synthetic ? 'String.valueOf(userId), String.valueOf(groupKey)' : 'userId, groupKey'}) == null) {
                Map<String, Object> l = new LinkedHashMap<>();
                l.put(${J(link.userCol)}, ${link.synthetic ? 'String.valueOf(userId)' : 'userId'});
                l.put(${J(link.roleCol)}, ${link.synthetic ? 'String.valueOf(groupKey)' : 'groupKey'});
                insertWithKey(${J(link.table)}, ${J(link.pk)}, l, null);
            }
` : ''}            for (String screen : SCREENS) {
                if (findOne("SELECT 1 FROM ${a.perms.table} WHERE ${a.perms.roleCol} = ? AND ${a.perms.viewCol} = ?", String.valueOf(groupKey), screen) == null) {
                    jdbc.update("INSERT INTO ${a.perms.table} (${a.perms.roleCol}, ${a.perms.viewCol}, ${a.perms.levelCol}) VALUES (?, ?, 'write')", String.valueOf(groupKey), screen);
                }
            }
            log.info("Primeiro administrador pronto: {} (grupo {}). Tire MB_ADMIN_PASSWORD do ambiente e troque a senha pela tela de usuários.", email.trim(), GROUP_NAME);
        } catch (Exception e) {
            log.error("Não foi possível criar o primeiro administrador: {}", e.getMessage());
        }
    }

    private Object findOne(String sql, Object... params) {
        List<Object> rows = jdbc.query(sql, (rs, i) -> rs.getObject(1), params);
        return rows.isEmpty() ? null : rows.get(0);
    }

    /**
     * Insere a linha e devolve a chave. Tenta, nesta ordem: a chave gerada pelo banco (identity/serial/padrão), um UUID em texto e o
     * maior número + 1 (cada tentativa é um comando à parte, sem transação aberta: a falha de uma não atrapalha a próxima).
     */
    private Object insertWithKey(String table, String pk, Map<String, Object> cols, String findSql, Object... findParams) {
        List<String> errors = new ArrayList<>();
        Object[] attempts = { null, UUID.randomUUID().toString(), "max" };
        for (Object key : attempts) {
            Map<String, Object> row = new LinkedHashMap<>(cols);
            try {
                if ("max".equals(key)) {
                    Long max = jdbc.queryForObject("SELECT COALESCE(MAX(" + pk + "), 0) FROM " + table, Long.class);
                    row.put(pk, (max == null ? 0 : max) + 1);
                } else if (key != null) {
                    row.put(pk, key);
                }
                String sql = "INSERT INTO " + table + " (" + String.join(", ", row.keySet()) + ") VALUES (" + String.join(", ", row.keySet().stream().map(k -> "?").toList()) + ")";
                jdbc.update(sql, row.values().toArray());
                if (findSql == null) return row.get(pk);
                Object found = findOne(findSql, findParams);
                if (found != null) return found;
            } catch (Exception e) {
                errors.add(e.getMessage());
            }
        }
        throw new IllegalStateException("não consegui gravar em " + table + ": " + String.join(" | ", errors));
    }

    private static String hash(String raw) throws Exception {
        ${hashCode}
    }
}
`)
}
