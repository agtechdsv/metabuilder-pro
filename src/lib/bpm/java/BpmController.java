package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Entradas das automações: botão ligado a fluxos (POST /api/bpm/actions, só os fluxos ligados a algum botão) e webhook de entrada
 * (/api/bpm/webhook/{fluxo}, com o segredo do fluxo em "Authorization: Bearer" ou "X-Webhook-Secret"; sem segredo configurado no fluxo, recusa).
 */
@RestController
@RequestMapping("/api/bpm")
public class BpmController {

    /** Fluxos ligados a botões (ações personalizadas) em alguma tela: só esses podem ser disparados pelo navegador. */
    private static final Set<String> ALLOWED = Set.of(__ALLOWED_IDS__);
    private static final int MAX_BODY_BYTES = 64 * 1024;
    private static final int MAX_FIELDS = 100;
    private static final Pattern KEY = Pattern.compile("^[A-Za-z0-9_]{1,64}$");
    private static final Pattern BEARER = Pattern.compile("^Bearer\\s+(.+)$", Pattern.CASE_INSENSITIVE);

    private final BpmService bpm;
    private final ObjectMapper mapper;

    public BpmController(BpmService bpm, ObjectMapper mapper) {
        this.bpm = bpm;
        this.mapper = mapper;
    }

    @PostMapping("/actions")
    public ResponseEntity<?> run(@RequestBody JsonNode body) {
        List<String> ids = new ArrayList<>();
        if (body != null && body.path("workflowIds").isArray()) {
            for (JsonNode n : body.get("workflowIds")) if (ALLOWED.contains(n.asText())) ids.add(n.asText());
        }
        if (ids.isEmpty()) return ResponseEntity.badRequest().body(Map.of("message", "Automação indisponível."));
        // só o id do registro vem do navegador; o fluxo lê o registro do banco
        Map<String, Object> row = new LinkedHashMap<>();
        JsonNode rid = body.path("recordId");
        if (!rid.isMissingNode() && !rid.isNull()) row.put("id", rid.isNumber() ? rid.numberValue() : rid.asText());
        List<Map<String, String>> messages = new ArrayList<>();
        for (BpmEngine.UserMessage m : bpm.custom(ids, row)) {
            Map<String, String> one = new HashMap<>();
            one.put("text", m.text);
            one.put("type", m.type);
            messages.add(one);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("success", true);
        out.put("messages", messages);
        return ResponseEntity.ok(out);
    }

    @GetMapping("/webhook/{workflowId}")
    public ResponseEntity<?> webhookGet(@PathVariable String workflowId,
                                        @RequestHeader(value = "Authorization", required = false) String auth,
                                        @RequestHeader(value = "X-Webhook-Secret", required = false) String custom,
                                        @RequestParam Map<String, String> query) {
        return handle(workflowId, "GET", auth, custom, new LinkedHashMap<>(query), null);
    }

    @PostMapping("/webhook/{workflowId}")
    public ResponseEntity<?> webhookPost(@PathVariable String workflowId,
                                         @RequestHeader(value = "Authorization", required = false) String auth,
                                         @RequestHeader(value = "X-Webhook-Secret", required = false) String custom,
                                         @RequestBody(required = false) String raw) {
        return handle(workflowId, "POST", auth, custom, null, raw);
    }

    private ResponseEntity<?> handle(String id, String method, String auth, String custom, Map<String, ?> query, String raw) {
        Map<String, String> hook = bpm.findWebhook(id);
        if (hook == null) return ResponseEntity.status(404).body(Map.of("error", "Fluxo não encontrado."));
        if (!hook.get("method").equals(method)) return ResponseEntity.status(405).body(Map.of("error", "Método não permitido para este fluxo."));
        if (!secretMatches(presented(auth, custom), hook.get("secretHash"))) return ResponseEntity.status(401).body(Map.of("error", "Segredo inválido."));

        Map<String, Object> data = new LinkedHashMap<>();
        if (method.equals("GET")) {
            toFlowData(query, data);
        } else if (raw != null && !raw.trim().isEmpty()) {
            if (raw.getBytes(StandardCharsets.UTF_8).length > MAX_BODY_BYTES) return ResponseEntity.status(413).body(Map.of("error", "Corpo grande demais."));
            try {
                JsonNode json = mapper.readTree(raw);
                if (json.isObject()) {
                    Map<String, Object> flat = new LinkedHashMap<>();
                    json.fields().forEachRemaining(e -> flat.put(e.getKey(), e.getValue()));
                    toFlowData(flat, data);
                }
            } catch (Exception e) {
                return ResponseEntity.status(400).body(Map.of("error", "JSON inválido."));
            }
        }
        bpm.webhook(id, data);
        return ResponseEntity.ok(Map.of("ok", true));
    }

    private static String presented(String auth, String custom) {
        if (auth != null) {
            java.util.regex.Matcher m = BEARER.matcher(auth.trim());
            if (m.matches()) return m.group(1).trim();
        }
        return custom == null ? null : custom.trim();
    }

    /** O segredo do fluxo é guardado só como hash SHA-256 (hex); compara em tempo constante. */
    static boolean secretMatches(String presented, String storedHash) {
        if (presented == null || storedHash == null || !storedHash.matches("(?i)^[0-9a-f]{64}$")) return false;
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(presented.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : hash) hex.append(String.format("%02x", b));
            return MessageDigest.isEqual(hex.toString().getBytes(StandardCharsets.UTF_8), storedHash.toLowerCase().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            return false;
        }
    }

    /** Objeto plano para {{webhook.campo}}: só chaves simples, valores primitivos e com limites. */
    private static void toFlowData(Map<String, ?> input, Map<String, Object> out) {
        int count = 0;
        for (Map.Entry<String, ?> e : input.entrySet()) {
            if (count >= MAX_FIELDS) break;
            if (!KEY.matcher(e.getKey()).matches()) continue;
            Object v = e.getValue();
            Object value;
            if (v instanceof JsonNode) {
                JsonNode n = (JsonNode) v;
                if (n.isNull()) value = null;
                else if (n.isIntegralNumber()) value = n.asLong();
                else if (n.isNumber()) value = n.asDouble();
                else if (n.isBoolean()) value = n.asBoolean();
                else if (n.isTextual()) value = clip(n.asText());
                else value = clip(n.toString());
            } else {
                value = v == null ? null : clip(String.valueOf(v));
            }
            out.put(e.getKey(), value);
            count++;
        }
    }

    private static String clip(String s) {
        return s.length() > 4000 ? s.substring(0, 4000) : s;
    }
}
