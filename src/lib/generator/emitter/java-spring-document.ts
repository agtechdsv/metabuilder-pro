import type { AppAST } from '../ast'
import { getPkFields, hasCompositePk, getPkJavaType, getEffectivePkField, javaParseExpr } from './java-spring-backend'
import { javaApprovalsEnabled } from './java-spring-bpm'
import { childLockLinks } from '../layers/components/document-batch'
import { bpmTableName } from '../bpmExport'
import { writableTables } from '../layers/tableGuard'

/**
 * Gravação atômica do documento (mestre + itens + subitens) no backend Java: POST /api/documents recebe a lista de operações do formulário
 * e executa tudo numa transação. Cada operação passa pelo MESMO controlador da tabela (acesso por linha, automações, validação e regras de
 * criar/editar valem como na chamada avulsa); qualquer recusa desfaz tudo. Os itens ligam ao pai por uma referência (__mbref__N) trocada
 * pelo id que o banco gerou. Uma automação "só gravar após aprovar" (202) retém o registro e os dependentes dele não são gravados.
 */
export function generateJavaDocument(ast: AppAST, files: Map<string, string>, basePkg: string, groupId: string): void {
  // só as tabelas das telas: o corpo do pedido escolhe a tabela de cada operação (nunca usuários, vínculos de grupo ou tabelas internas)
  const writable = new Set(writableTables(ast))
  const seen = new Set<string>()
  const models = ast.models.filter(m => {
    if (!m.dbTable) return false
    const t = m.dbTable.split('.').pop()!.toLowerCase()
    if (seen.has(t) || !writable.has(t)) return false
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
  // pedido retido COM os itens (aprovações): o mestre retido leva o documento inteiro para a tarefa, aprovar grava o conjunto e os itens ficam travados
  const appr = javaApprovalsEnabled(ast)
  const links = appr ? childLockLinks(ast) : {}
  const childEntries = Object.entries(links).map(([t, l]) =>
    `            Map.entry(${JSON.stringify(t)}, new ChildLink(${JSON.stringify(bpmTableName(l.table))}, ${JSON.stringify(l.pk)}, List.<String[]>of(${l.links.map(x => `new String[]{${JSON.stringify(x.fk)}, ${JSON.stringify(x.parent)}}`).join(', ')})))`)
  const apprHelpers = appr ? `
    /** Itens de uma tabela com aprovação: enquanto o pai aguarda aprovação (trava ligada), o servidor não os grava. */
    private record ChildLink(String table, String pk, List<String[]> parents) { }

    private static final Map<String, ChildLink> CHILD_LINKS = Map.ofEntries(
${childEntries.join(',\n')}
    );

    /** O pai deste item aguarda aprovação com a trava ligada? Devolve a mensagem de bloqueio ou null. */
    private String childLock(String t, JsonNode data, String idText) throws Exception {
        ChildLink link = CHILD_LINKS.get(t);
        if (link == null) return null;
        for (String[] p : link.parents()) {
            JsonNode v = data.get(p[0]);
            Object parentId = v == null || v.isNull() || v.asText().isEmpty() ? null : (v.isNumber() ? (Object) v.numberValue() : v.asText());
            if (parentId == null && idText != null) {
                // edição de um item existente sem a coluna do pai no corpo: o pai é o que o item tem no banco
                Object key = idText.matches("-?\\\\d+") ? (Object) Long.valueOf(idText) : idText;
                Map<String, Object> row = bpm.reload(link.table(), link.pk(), key, null);
                if (row != null) for (Map.Entry<String, Object> e : row.entrySet()) if (e.getKey().equalsIgnoreCase(p[0])) parentId = e.getValue();
            }
            String msg = bpm.parentLockMessage(p[1], parentId);
            if (msg != null) return msg;
        }
        return null;
    }

    /** Depois da aprovação: grava o documento inteiro (mestre + itens + subitens) que ficou na tarefa, sem nenhum "Antes de...". */
    @PostConstruct
    void registerApprovedDocument() {
        bpm.registerDocumentWriter(ops -> {
            ResponseEntity<?> r = bpm.runSkipBefore(() -> saveOps(mapper.valueToTree(ops), true));
            Object body = r.getBody();
            if (r.getStatusCode().value() >= 400) throw new IllegalStateException(messageOf(body, "Não foi possível gravar o documento aprovado."));
            if (body instanceof Map<?, ?> m && m.get("held") != null) throw new IllegalStateException(String.valueOf(m.get("held")));
        });
    }
` : ''
  const pkCases = models.map(m => `            ${names(m).map(n => `case ${JSON.stringify(n)}:`).join(' ')} return ${JSON.stringify(pkCol(m))};`).join('\n')

  files.set(`${basePkg}/controllers/DocumentController.java`, `package ${groupId}.controllers;

import ${groupId}.entities.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
${appr ? `import ${groupId}.bpm.BpmService;
import com.fasterxml.jackson.core.type.TypeReference;
import jakarta.annotation.PostConstruct;
` : ''}import jakarta.validation.ConstraintViolation;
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
${appr ? '    private final BpmService bpm;\n' : ''}${models.map(m => `    private final ${m.name}Controller ${ctl(m)};`).join('\n')}
${apprHelpers}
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
        return saveOps(ops, false);
    }

    /** Grava as operações numa transação. approved = o documento que o aprovador já decidiu (veio da tarefa): nenhum "Antes de..." roda e o pai não trava os itens. */
    private ResponseEntity<?> saveOps(JsonNode ops, boolean approved) {
        Map<String, Object> out = new LinkedHashMap<>();
        try {
            new TransactionTemplate(txManager).executeWithoutResult(status -> {
                Map<String, JsonNode> ids = new HashMap<>();
                Set<String> held = new HashSet<>();
                String heldMessage = "";
                int saved = 0;
${appr ? '                String rootTask = null;\n                int opIndex = -1;\n' : ''}                try {
                    for (JsonNode op : ops) {
${appr ? '                        opIndex++;\n' : ''}                        String ref = op.path("ref").asText("");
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
${appr ? `                        // itens de um pedido que aguarda aprovação (trava ligada) não são gravados
                        if (!approved) {
                            String lockMsg = childLock(t, data, idText);
                            if (lockMsg != null) throw new DocFail(lockMsg);
                        }
` : ''}                        ResponseEntity<?> res;
                        if ("create".equals(kind)) res = doCreate(t, data);
                        else if ("update".equals(kind)) res = doUpdate(t, idText, data);
                        else throw new DocFail("Operação inválida no documento.");
                        int code = res.getStatusCode().value();
${appr ? `                        // o mestre (primeira operação) ficou retido: o documento INTEIRO fica guardado na tarefa e nada mais é gravado agora
                        if (code == 202 && opIndex == 0 && res.getBody() instanceof Map<?, ?> hb && hb.get("taskId") != null) {
                            rootTask = String.valueOf(hb.get("taskId"));
                            heldMessage = messageOf(res.getBody(), "Enviado para aprovação.");
                            break;
                        }
` : ''}                        if (code == 202) { held.add(ref); heldMessage = messageOf(res.getBody(), "Enviado para aprovação."); continue; }
                        if (code >= 400) throw new DocFail(messageOf(res.getBody(), "A operação foi recusada (" + code + ")."));
                        saved++;
                        if ("create".equals(kind)) {
                            JsonNode id = createdId(t, res.getBody());
                            if (id == null) throw new DocFail("Não foi possível criar o registro em " + t + ".");
                            ids.put(ref, id);
                        }
                    }
${appr ? '                    if (rootTask != null) bpm.attachHeldOps(rootTask, mapper.convertValue(ops, new TypeReference<List<Map<String, Object>>>() { }));\n' : ''}                } catch (DocFail e) {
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
