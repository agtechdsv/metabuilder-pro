import type { AppAST, ModelNode } from '../ast'
import { toCamelCase } from './java-spring-backend'
import { javaNeedsAccess } from './java-spring-access'

/**
 * Login do app Java: a senha é conferida NO BACKEND.
 *
 * A entidade do usuário nunca devolve o hash (JsonProperty WRITE_ONLY), então o frontend não tem como comparar a senha sozinho.
 * O backend oferece duas rotas internas, chamadas só pelo servidor do frontend (JWT assinado com o segredo compartilhado; com regras de
 * acesso, só chamada "sistema"):
 *   POST /api/system/login        { email, password } → { valid, user } (o usuário sem o hash)
 *   GET  /api/system/login-user   ?email=             → { user } (o cadastro, para reler ativo e grupo a cada minuto)
 * A busca é pelo e-mail EXATO (sem diferenciar maiúsculas): "a@x.com" não acha "maria@x.com".
 */

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function javaLoginModel(ast: AppAST): { model: ModelNode; emailCol: string; passCol: string; hash: string } | null {
  if (ast.authConfig?.authType !== 'database') return null
  const table = String(ast.authConfig.tableName || 'usuarios').toLowerCase().trim()
  const bare = table.replace(/^.*\./, '')
  const model = ast.models.find(m => [table, bare].includes(String(m.dbTable || '').toLowerCase().trim()) || [table, bare].includes(String(m.name || '').toLowerCase().trim()))
  if (!model) return null
  const find = (wanted: string) => model.fields.find(f => f.dbColumn.toLowerCase() === wanted.toLowerCase())?.dbColumn
  const emailCol = find(ast.authConfig.emailColumn || 'email')
  const passCol = find(ast.authConfig.passwordColumn || 'hash_senha')
  if (!emailCol || !passCol) return null
  return { model, emailCol, passCol, hash: String(ast.authConfig.hashFormat || 'bcrypt').toLowerCase() }
}

/** Gera o controlador do login (só com JWT: sem ele a API não tem como saber que quem chama é o servidor do frontend). */
export function generateJavaSystemLogin(ast: AppAST, files: Map<string, string>, basePkg: string, groupId: string): void {
  if (!ast.jwtEnabled) return
  const info = javaLoginModel(ast)
  if (!info) return
  const M = info.model.name
  const emailProp = toCamelCase(info.emailCol)
  const passGetter = 'get' + cap(toCamelCase(info.passCol))
  const guarded = javaNeedsAccess(ast)
  const matches = info.hash === 'bcrypt'
    ? `        // hash bcrypt de uma senha aleatória: quem não existe gasta o mesmo tempo (a resposta não revela quais e-mails estão cadastrados)
        String alvo = hash != null && hash.startsWith("$2") ? hash : "$2b$10$eWyk8hpSQFu.UgpnQa5Xgu5Jq/lgfhhRcXJQkMGmk8INIGOXHeNle";
        boolean ok;
        try { ok = BCRYPT.matches(password, alvo); } catch (RuntimeException e) { ok = false; }
        return ok && hash != null;`
    : info.hash === 'sha256' || info.hash === 'md5'
      ? `        if (hash == null) return false;
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("${info.hash === 'sha256' ? 'SHA-256' : 'MD5'}");
            byte[] d = md.digest(password.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : d) hex.append(String.format("%02x", b));
            return java.security.MessageDigest.isEqual(hex.toString().getBytes(), hash.toLowerCase().getBytes());
        } catch (java.security.NoSuchAlgorithmException e) {
            return false;
        }`
      : `        return hash != null && java.security.MessageDigest.isEqual(password.getBytes(java.nio.charset.StandardCharsets.UTF_8), hash.getBytes(java.nio.charset.StandardCharsets.UTF_8));`

  files.set(`${basePkg}/controllers/SystemLoginController.java`, `package ${groupId}.controllers;

import ${groupId}.entities.${M};
import ${groupId}.repositories.${M}Repository;
${guarded ? `import ${groupId}.access.CurrentUser;\n` : ''}import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Login do app: a senha é conferida aqui (o hash nunca sai da API). Só o servidor do frontend chama estas rotas
 * (JWT assinado com o segredo compartilhado${guarded ? ', marcado como chamada interna' : ''}); o navegador nunca as alcança.
 */
@RestController
@RequestMapping("/api/system")
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class SystemLoginController {

    private static final BCryptPasswordEncoder BCRYPT = new BCryptPasswordEncoder();

    private final ${M}Repository repository;

    public record LoginRequest(String email, String password) {}

    private void onlySystem() {
${guarded ? '        if (!CurrentUser.isSystem()) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Rota interna do app.");\n' : '        // sem regras de acesso: qualquer chamada autenticada é do servidor do frontend (o único que tem o JWT_SECRET)\n'}    }

    /** O cadastro pelo e-mail EXATO (sem diferenciar maiúsculas). Dois cadastros com o mesmo e-mail: nenhum (não adivinha qual). */
    private Optional<${M}> byEmail(String email) {
        if (email == null || email.isBlank()) return Optional.empty();
        String e = email.trim().toLowerCase();
        List<${M}> found = repository.findAll((root, query, cb) -> cb.equal(cb.lower(root.get("${emailProp}")), e));
        return found.size() == 1 ? Optional.of(found.get(0)) : Optional.empty();
    }

    private static boolean matches(String password, String hash) {
        if (password == null) return false;
${matches}
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody LoginRequest request) {
        onlySystem();
        Optional<${M}> user = byEmail(request.email());
        boolean valid = matches(request.password(), user.map(${M}::${passGetter}).orElse(null));
        Map<String, Object> out = new HashMap<>();
        out.put("valid", valid && user.isPresent());
        // o hash não vai junto: a entidade o marca como só de escrita no JSON
        if (valid && user.isPresent()) out.put("user", user.get());
        return out;
    }

    @GetMapping("/login-user")
    public Map<String, Object> loginUser(@RequestParam String email) {
        onlySystem();
        Map<String, Object> out = new HashMap<>();
        byEmail(email).ifPresent(u -> out.put("user", u));
        return out;
    }
}
`)
}

