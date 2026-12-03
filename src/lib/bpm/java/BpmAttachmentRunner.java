package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.Base64;
import java.util.Map;

/**
 * Teste de conformidade dos anexos: gera csv, json e ofx de cada conjunto de dados de conformance/attachments.json e imprime
 * "ARQ <conjunto> <formato> <base64>"; o teste (JavaScript) compara com o que cli/attachments.js gera para os mesmos dados.
 */
public class BpmAttachmentRunner {
    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        ObjectMapper m = new ObjectMapper();
        JsonNode root = m.readTree(Files.readAllBytes(Paths.get(args[0])));
        for (JsonNode c : root.get("datasets")) {
            Map<String, Object> dataset = m.convertValue(c.get("dataset"), Map.class);
            for (String format : new String[]{"csv", "json", "ofx", "xlsx", "pdf"}) {
                BpmAttachments.File f = BpmAttachments.build(format, "x." + format, dataset);
                System.out.println("ARQ " + c.get("name").asText() + " " + format + " " + Base64.getEncoder().encodeToString(f.content));
            }
        }
        System.out.println("FIM");
    }
}
