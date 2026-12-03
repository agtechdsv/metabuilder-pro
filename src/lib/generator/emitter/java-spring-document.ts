import type { AppAST } from '../ast'
import { getPkFields, hasCompositePk, getPkJavaType, getEffectivePkField, javaParseExpr } from './java-spring-backend'

/**
 * Gravação atômica do documento (mestre + itens + subitens) no backend Java: POST /api/documents recebe a lista de operações do formulário
 * e executa tudo numa transação. Cada operação passa pelo MESMO controlador da tabela (acesso por linha, automações, validação e regras de
 * criar/editar valem como na chamada avulsa); qualquer recusa desfaz tudo. Os itens ligam ao pai por uma referência (__mbref__N) trocada
 * pelo id que o banco gerou. Uma automação "só gravar após aprovar" (202) retém o registro e os dependentes dele não são gravados.
 */
export function generateJavaDocument(ast: AppAST, files: Map<string, string>, basePkg: string, groupId: string): void {
  const seen = new Set<string>()
  const models = ast.models.filter(m => {
    if (!m.dbTable) return false
    const t = m.dbTable.split('.').pop()!.toLowerCase()
    if (seen.has(t)) return false
    seen.add(t)
    return true
  })
  if (models.length === 0) return

  const ctl = (m: { name: string }) => m.name.charAt(0).toLowerCase() + m.name.slice(1) + 'Ctl'
  const keyOf = (m: Parameters<typeof getPkJavaType>[0]) => hasCompositePk(m) ? 'idText' : javaParseExpr(getPkJavaType(m), 'idText')
  const pkCol = (m: Parameters<typeof getPkFields>[0]) => (hasCompositePk(m) ? getPkFields(m)[0] : getEffectivePkField(m))?.dbColumn || 'id'
  const names = (m: { name: string; dbTable: string }) => {
    const t = m.dbTable.split('.').pop()!.toLowerCase()
    return t === m.name.toLowerCase() ? [t] : [t, m.name.toLowerCase()]
  }

  const createCases = models.map(m => `            ${names(m).map(n => `case ${JSON.stringify(n)}:`).join(' ')} {
                ${m.name} e = mapper.treeToValue(data, ${m.name}.class);
                check(e);
                return ${ctl(m)}.create(e);
            }`).join('\n')
  const updateCases = models.map(m => `            ${names(m).map(n => `case ${JSON.stringify(n)}:`).join(' ')} {
                ${hasCompositePk(m) ? 'String' : getPkJavaType(m)} key = ${keyOf(m)};
                return ${ctl(m)}.update(key, data);
            }`).join('\n')
  const pkCases = models.map(m => `            ${names(m).map(n => `case ${JSON.stringify(n)}:`).join(' ')} return ${JSON.stringify(pkCol(m))};`).join('\n')

  files.set(`${basePkg}/controllers/DocumentController.java`, `package ${groupId}.controllers;

import ${groupId}.entities.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

import java.util.*;
import java.util.regex.Pattern;

/** Grava o documento (mestre + itens + subitens) numa transação só: tudo ou nada. Veja a nota do gerador. */
@RestController
@RequestMapping("/api/documents")
@RequiredArgsConstructor
@CrossOrigin(origins = "\${app.cors.allowed-origins}")
public class DocumentController {

    private static final Pattern REF = Pattern.compile("^__mbref__\\\\d+$");

    private final ObjectMapper mapper;
    private final Validator validator;
    private final PlatformTransactionManager txManager;
${models.map(m => `    private final ${m.name}Controller ${ctl(m)};`).join('\n')}

    /** Recusa que desfaz a transação e volta ao formulário com a mensagem. */
    private static class DocFail extends RuntimeException {
        DocFail(String message) { super(message); }
    }

    private static String table(String raw) {
        String t = raw == null ? "" : raw.trim().toLowerCase();
        int dot = t.lastIndexOf('.');
        return dot >= 0 ? t.substring(dot + 1) : t;
    }

    private void check(Object entity) {
        Set<ConstraintViolation<Object>> v = validator.validate(entity);
        if (!v.isEmpty()) {
            List<String> msgs = new ArrayList<>();
            for (ConstraintViolation<Object> c : v) msgs.add(c.getMessage());
            Collections.sort(msgs);
            throw new DocFail(String.join("; ", msgs));
        }
    }

    private ResponseEntity<?> doCreate(String t, JsonNode data) throws Exception {
        switch (t) {
${createCases}
            default: throw new DocFail("Operação inválida no documento.");
        }
    }

    private ResponseEntity<?> doUpdate(String t, String idText, JsonNode data) throws Exception {
        switch (t) {
${updateCases}
            default: throw new DocFail("Operação inválida no documento.");
        }
    }

    private static String pkColumn(String t) {
        switch (t) {
${pkCases}
            default: return "id";
        }
    }

    /** O id que o banco gerou no registro criado (a coluna pode voltar em minúsculas, MAIÚSCULAS ou como propriedade). */
    private JsonNode createdId(String t, Object body) {
        JsonNode n = mapper.valueToTree(body);
        String col = pkColumn(t);
        for (String k : new String[]{col, col.toLowerCase(), col.toUpperCase(), "id", "ID"}) {
            JsonNode v = n.get(k);
            if (v != null && !v.isNull() && !v.asText().isEmpty()) return v;
        }
        return null;
    }

    private static String messageOf(Object body, String fallback) {
        if (body instanceof Map<?, ?> m) {
            Object x = m.get("message");
            if (x == null) x = m.get("heldMessage");
            if (x != null) return String.valueOf(x);
        }
        return fallback;
    }

    private JsonNode resolve(JsonNode v, Map<String, JsonNode> ids, Set<String> held) {
        if (v != null && v.isTextual() && REF.matcher(v.asText()).matches()) {
            if (held.contains(v.asText())) return null;
            JsonNode id = ids.get(v.asText());
            if (id == null) throw new DocFail("Referência inválida no documento.");
            return id;
        }
        return v;
    }

    @PostMapping
    public ResponseEntity<?> save(@RequestBody JsonNode input) {
        JsonNode ops = input == null ? null : input.get("ops");
        if (ops == null || !ops.isArray()) return ResponseEntity.badRequest().body(Map.of("message", "Corpo inválido: esperado { ops: [...] }."));
        if (ops.isEmpty()) return ResponseEntity.ok(Map.of("ids", Map.of()));
        if (ops.size() > 5000) return ResponseEntity.badRequest().body(Map.of("message", "Documento grande demais."));
        Map<String, Object> out = new LinkedHashMap<>();
        try {
            new TransactionTemplate(txManager).executeWithoutResult(status -> {
                Map<String, JsonNode> ids = new HashMap<>();
                Set<String> held = new HashSet<>();
                String heldMessage = "";
                int saved = 0;
                try {
                    for (JsonNode op : ops) {
                        String ref = op.path("ref").asText("");
                        String kind = op.path("kind").asText("");
                        String t = table(op.path("table").asText(""));
                        JsonNode raw = op.get("data");
                        if (raw == null || !raw.isObject()) raw = mapper.createObjectNode();
                        // troca a referência do pai pelo id gerado; pai retido para aprovação: o dependente não é gravado
                        ObjectNode data = mapper.createObjectNode();
                        boolean skip = false;
                        Iterator<Map.Entry<String, JsonNode>> it = raw.properties().iterator();
                        while (it.hasNext()) {
                            Map.Entry<String, JsonNode> en = it.next();
                            JsonNode r = resolve(en.getValue(), ids, held);
                            if (r == null) { skip = true; break; }
                            data.set(en.getKey(), r);
                        }
                        String idText = null;
                        if ("update".equals(kind)) {
                            JsonNode rid = resolve(op.get("id"), ids, held);
                            if (rid == null) skip = true; else idText = rid.asText();
                        }
                        if (skip) { held.add(ref); continue; }
                        ResponseEntity<?> res;
                        if ("create".equals(kind)) res = doCreate(t, data);
                        else if ("update".equals(kind)) res = doUpdate(t, idText, data);
                        else throw new DocFail("Operação inválida no documento.");
                        int code = res.getStatusCode().value();
                        if (code == 202) { held.add(ref); heldMessage = messageOf(res.getBody(), "Enviado para aprovação."); continue; }
                        if (code >= 400) throw new DocFail(messageOf(res.getBody(), "A operação foi recusada (" + code + ")."));
                        saved++;
                        if ("create".equals(kind)) {
                            JsonNode id = createdId(t, res.getBody());
                            if (id == null) throw new DocFail("Não foi possível criar o registro em " + t + ".");
                            ids.put(ref, id);
                        }
                    }
                } catch (DocFail e) {
                    throw e;
                } catch (Exception e) {
                    throw new DocFail(e.getMessage() == null ? "Erro ao salvar o documento." : e.getMessage());
                }
                out.put("ids", ids);
                if (!heldMessage.isEmpty()) { out.put("held", heldMessage); out.put("saved", saved); }
            });
        } catch (DocFail e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage()));
        } catch (RuntimeException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage() == null ? "Erro ao salvar o documento." : e.getMessage()));
        }
        return ResponseEntity.ok(out);
    }
}
`)
}
