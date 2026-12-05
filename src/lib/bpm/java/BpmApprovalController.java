package __GROUP__.bpm;

import __GROUP__.security.JwtUtil;
import com.fasterxml.jackson.databind.JsonNode;
import io.jsonwebtoken.Claims;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Aprovações ("Aguardar aprovação") do app Java: listar, detalhar, decidir, cancelar e histórico. Quem age vem SEMPRE do JWT que o servidor do frontend
 * assina com a sessão do usuário (e-mail, nome e grupos); nada do corpo do pedido decide quem aprova. O id do usuário nas tarefas é o da tabela de login.
 */
@RestController
@RequestMapping("/api/bpm/approvals")
public class BpmApprovalController {

    private static final Pattern TASK_ID = Pattern.compile("^[\\w-]{8,64}$");
    private static final Pattern TABLE = Pattern.compile("^[A-Za-z0-9_]{1,128}$");
    private static final Pattern PK = Pattern.compile("^[\\w\\-.:@ ]{1,200}$");

    private final BpmService bpm;
    private final JwtUtil jwt;

    public BpmApprovalController(BpmService bpm, JwtUtil jwt) {
        this.bpm = bpm;
        this.jwt = jwt;
    }

    /** O usuário do JWT desta requisição (null se não há ou o token não vale). */
    private BpmEngine.Actor actor(HttpServletRequest request) {
        String auth = request.getHeader("Authorization");
        if (auth == null || !auth.startsWith("Bearer ")) return null;
        String token = auth.substring(7);
        if (!jwt.validateToken(token)) return null;
        Claims c = jwt.extractClaims(token);
        String email = c.get("email", String.class);
        if (email == null || email.isBlank()) return null; // chamada interna do app (sem usuário): não há quem aprove
        List<String> groups = new ArrayList<>();
        Object raw = c.get("groups");
        if (raw instanceof List<?> l) for (Object g : l) if (g != null && !String.valueOf(g).isBlank()) groups.add(String.valueOf(g).trim());
        return bpm.actorOf(email, c.get("name", String.class), groups);
    }

    private ResponseEntity<?> run(HttpServletRequest request, String action, Map<String, Object> data) {
        BpmEngine.Actor actor = actor(request);
        if (actor == null) return ResponseEntity.status(401).body(Map.of("message", "Sessão expirada. Entre novamente."));
        try {
            return ResponseEntity.ok(bpm.approvalOp(action, data, actor));
        } catch (IllegalArgumentException | IllegalStateException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage() == null ? "Não foi possível concluir." : e.getMessage()));
        } catch (Exception e) {
            // erro interno: o detalhe fica no log, nunca na resposta
            org.slf4j.LoggerFactory.getLogger(BpmApprovalController.class).error("Aprovação: " + action, e);
            return ResponseEntity.status(500).body(Map.of("message", "Não foi possível concluir."));
        }
    }

    private static String text(JsonNode body, String field) {
        JsonNode v = body == null ? null : body.get(field);
        return v == null || v.isNull() ? null : v.asText();
    }

    private static ResponseEntity<?> bad(String message) {
        return ResponseEntity.badRequest().body(Map.of("message", message));
    }

    /** Pendentes (as que o usuário pode decidir), as que ele pediu, as que ele decidiu, ou o detalhe de uma tarefa. */
    @PostMapping("/list")
    public ResponseEntity<?> list(HttpServletRequest request, @RequestBody(required = false) JsonNode body) {
        Map<String, Object> d = new LinkedHashMap<>();
        String taskId = text(body, "taskId");
        if (taskId != null && !taskId.isEmpty()) {
            if (!TASK_ID.matcher(taskId).matches()) return bad("Tarefa inválida.");
            d.put("taskId", taskId);
        } else {
            String view = text(body, "view");
            if (view == null || view.isEmpty()) view = "pending";
            if (!view.equals("pending") && !view.equals("requested") && !view.equals("decided")) return bad("Lista inválida.");
            d.put("view", view);
            if (body != null && body.path("countOnly").asBoolean(false) && view.equals("pending")) d.put("countOnly", true);
        }
        return run(request, "approval_list", d);
    }

    /**
     * Painel de processos em andamento (SOMENTE LEITURA): as aprovações pendentes, em que etapa estão e desde quando. Quem pode ver é decidido pelo
     * frontend (permissão do perfil na tela Permissões, padrão negado); aqui vale só o JWT do usuário, como nas demais telas do app.
     */
    @PostMapping("/overview")
    public ResponseEntity<?> overview(HttpServletRequest request, @RequestBody(required = false) JsonNode body) {
        Map<String, Object> d = new LinkedHashMap<>();
        if (body != null && body.path("metrics").asBoolean(false)) d.put("metrics", true);
        else if (body != null && body.path("countOnly").asBoolean(false)) d.put("countOnly", true);
        return run(request, "approval_overview", d);
    }

    @PostMapping("/decide")
    public ResponseEntity<?> decide(HttpServletRequest request, @RequestBody JsonNode body) {
        String taskId = text(body, "taskId");
        String decision = text(body, "decision");
        if (taskId == null || !TASK_ID.matcher(taskId).matches()) return bad("Tarefa inválida.");
        if (!"approved".equals(decision) && !"rejected".equals(decision)) return bad("Decisão inválida.");
        String comment = text(body, "comment");
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("taskId", taskId);
        d.put("decision", decision);
        if (comment != null) {
            String c = comment.trim();
            if (c.length() > 1000) c = c.substring(0, 1000);
            if (!c.isEmpty()) d.put("comment", c);
        }
        if (body.path("confirmConflict").asBoolean(false)) d.put("confirmConflict", true);
        return run(request, "approval_decide", d);
    }

    /** Cancelar um pedido que o próprio usuário fez (e ainda está pendente). */
    @PostMapping("/cancel")
    public ResponseEntity<?> cancel(HttpServletRequest request, @RequestBody JsonNode body) {
        String taskId = text(body, "taskId");
        if (taskId == null || !TASK_ID.matcher(taskId).matches()) return bad("Tarefa inválida.");
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("taskId", taskId);
        return run(request, "approval_cancel", d);
    }

    /** Pessoas a quem delegar (vazio para quem não é aprovador de nenhuma tarefa). */
    @PostMapping("/users")
    public ResponseEntity<?> users(HttpServletRequest request, @RequestBody(required = false) JsonNode body) {
        return run(request, "approval_users", new LinkedHashMap<>());
    }

    /** Delegar: passar a tarefa pendente a outra pessoa (só um aprovador dela pode). */
    @PostMapping("/delegate")
    public ResponseEntity<?> delegate(HttpServletRequest request, @RequestBody JsonNode body) {
        String taskId = text(body, "taskId");
        String to = text(body, "to");
        if (taskId == null || !TASK_ID.matcher(taskId).matches()) return bad("Tarefa inválida.");
        if (to == null || to.trim().isEmpty() || to.length() > 200) return bad("Escolha a pessoa que vai assumir a tarefa.");
        String comment = text(body, "comment");
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("taskId", taskId);
        d.put("to", to.trim());
        if (comment != null) {
            String c = comment.trim();
            if (c.length() > 1000) c = c.substring(0, 1000);
            if (!c.isEmpty()) d.put("comment", c);
        }
        return run(request, "approval_delegate", d);
    }

    /** Travas da tabela (registros que aguardam aprovação): de um registro (pk) ou de todos. Alimenta o cadeado da lista e a tela somente leitura. */
    @PostMapping("/locks")
    public ResponseEntity<?> locks(HttpServletRequest request, @RequestBody JsonNode body) {
        String table = text(body, "table");
        String pk = text(body, "pk");
        if (table == null || !TABLE.matcher(table).matches()) return bad("Tabela inválida.");
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("table", table);
        if (pk != null && !pk.isEmpty()) {
            if (!PK.matcher(pk).matches()) return bad("Registro inválido.");
            d.put("pk", pk);
        }
        return run(request, "approval_locks", d);
    }

    /** Histórico de aprovações de um registro (quem pediu, decidiu, comentou). */
    @PostMapping("/history")
    public ResponseEntity<?> history(HttpServletRequest request, @RequestBody JsonNode body) {
        String table = text(body, "table");
        String pk = text(body, "pk");
        if (table == null || !TABLE.matcher(table).matches() || pk == null || !PK.matcher(pk).matches()) return bad("Registro inválido.");
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("table", table);
        d.put("pk", pk);
        return run(request, "approval_history", d);
    }
}
