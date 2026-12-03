package __GROUP__.bpm;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Anexos do e-mail das automações no app Java: transforma o resultado de uma "Consultar dados" em CSV, JSON ou OFX. Porte de cli/attachments.js
 * (mesmo resultado, conferido por teste). Planilha (xlsx) e PDF ainda não existem no app Java: quem pede esses formatos recebe o CSV, que o Excel abre.
 */
public final class BpmAttachments {
    private BpmAttachments() { }

    /** Formatos que o app Java gera (um formato desconhecido cai no CSV, avisado na execução). */
    public static boolean supports(String format) {
        return "csv".equals(format) || "json".equals(format) || "ofx".equals(format) || "xlsx".equals(format) || "pdf".equals(format);
    }

    public static final class File {
        public final String filename;
        public final String contentType;
        public final byte[] content;
        File(String filename, String contentType, byte[] content) { this.filename = filename; this.contentType = contentType; this.content = content; }
    }

    static final Pattern NUMERIC_TYPE = Pattern.compile("numeric|decimal|double|real|float|money", Pattern.CASE_INSENSITIVE);
    static final Pattern INTEGER_TYPE = Pattern.compile("^(small|big)?int(eger)?\\d*$|serial", Pattern.CASE_INSENSITIVE);
    private static final Pattern DATE_TYPE = Pattern.compile("date|time", Pattern.CASE_INSENSITIVE);
    private static final Pattern FLOAT_PREFIX = Pattern.compile("^\\s*[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?");
    private static final DateTimeFormatter ISO_MILLIS = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(ZoneOffset.UTC);

    /** Gera o arquivo do anexo. format: "csv", "json" ou "ofx". */
    public static File build(String format, String filename, Map<String, Object> dataset) {
        if ("json".equals(format)) return new File(filename, "application/json; charset=utf-8", buildJson(dataset).getBytes(StandardCharsets.UTF_8));
        if ("ofx".equals(format)) return new File(filename, "application/x-ofx", buildOfx(dataset).getBytes(StandardCharsets.UTF_8));
        if ("pdf".equals(format)) {
            String name = text(dataset == null ? null : dataset.get("name"));
            String title = text(dataset == null ? null : dataset.get("title"));
            return new File(filename, "application/pdf", BpmPdf.build(dataset, title.isEmpty() ? "Relatório - " + (name.isEmpty() ? "consulta" : name) : title));
        }
        List<List<Object>> aoa = datasetToRows(dataset);
        if (!"csv".equals(format)) return new File(filename, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", BpmXlsx.build(dataset, aoa));
        StringBuilder sb = new StringBuilder("﻿");
        for (int i = 0; i < aoa.size(); i++) {
            if (i > 0) sb.append("\r\n");
            List<Object> row = aoa.get(i);
            for (int j = 0; j < row.size(); j++) {
                if (j > 0) sb.append(';');
                sb.append(csvCell(row.get(j)));
            }
        }
        return new File(filename, "text/csv; charset=utf-8", sb.toString().getBytes(StandardCharsets.UTF_8));
    }

    // ───────── dados ─────────

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> list(Map<String, Object> dataset, String key) {
        Object v = dataset == null ? null : dataset.get(key);
        return v instanceof List ? (List<Map<String, Object>>) v : new ArrayList<>();
    }

    static String text(Object v) { return v == null ? "" : String.valueOf(v); }

    private static String labelOf(Map<String, Object> c) {
        String l = text(c.get("label"));
        return l.isEmpty() ? text(c.get("key")) : l;
    }

    /** Data do valor (Date, LocalDateTime, texto ISO...), como o "new Date(...)" do JavaScript; null se não for data. */
    static Instant toInstant(Object v) {
        if (v instanceof Date) return ((Date) v).toInstant();
        if (v instanceof Instant) return (Instant) v;
        if (v instanceof LocalDateTime) return ((LocalDateTime) v).atZone(ZoneId.systemDefault()).toInstant();
        if (v instanceof LocalDate) return ((LocalDate) v).atStartOfDay(ZoneOffset.UTC).toInstant();
        if (v instanceof OffsetDateTime) return ((OffsetDateTime) v).toInstant();
        if (v instanceof String) {
            String s = ((String) v).trim();
            try { return OffsetDateTime.parse(s).toInstant(); } catch (Exception e) { /* tenta outros formatos */ }
            try { return LocalDateTime.parse(s.replace(' ', 'T')).atZone(ZoneId.systemDefault()).toInstant(); } catch (Exception e) { /* tenta outros formatos */ }
            try { return LocalDate.parse(s).atStartOfDay(ZoneOffset.UTC).toInstant(); } catch (Exception e) { /* não é data */ }
        }
        return null;
    }

    /** Valor tipado: número como número, data como data, o resto como texto. */
    static Object cellValue(Object value, String type) {
        if (value == null) return "";
        String t = type == null ? "" : type;
        if (NUMERIC_TYPE.matcher(t).find() || INTEGER_TYPE.matcher(t).find()) {
            double n = BpmEngine.jsNumber(value);
            return Double.isNaN(n) || Double.isInfinite(n) ? String.valueOf(value) : (Object) n;
        }
        if (value instanceof Date || value instanceof LocalDateTime || value instanceof LocalDate || value instanceof OffsetDateTime || value instanceof Instant) {
            Instant i = toInstant(value);
            return i == null ? "" : i;
        }
        if (DATE_TYPE.matcher(t).find() && value instanceof String) {
            Instant i = toInstant(value);
            return i == null ? value : i;
        }
        if (value instanceof Boolean) return ((Boolean) value) ? "Sim" : "Não";
        return BpmEngine.jsString(value);
    }

    private static List<List<Object>> datasetToRows(Map<String, Object> dataset) {
        List<Map<String, Object>> cols = list(dataset, "columns");
        List<List<Object>> out = new ArrayList<>();
        List<Object> head = new ArrayList<>();
        for (Map<String, Object> c : cols) head.add(labelOf(c));
        out.add(head);
        for (Map<String, Object> r : list(dataset, "rows")) {
            List<Object> row = new ArrayList<>();
            for (Map<String, Object> c : cols) row.add(cellValue(r.get(text(c.get("key"))), c.get("type") == null ? "" : String.valueOf(c.get("type"))));
            out.add(row);
        }
        return out;
    }

    static String numberText(double n) { return BpmEngine.jsDouble(n); }

    /** Texto de uma célula de CSV (separador ";", como o Excel em português espera). */
    private static String csvCell(Object v) {
        String t = v instanceof Instant ? ISO_MILLIS.format((Instant) v).substring(0, 19).replace('T', ' ') : v instanceof Double ? numberText((Double) v) : String.valueOf(v);
        // quem abre o CSV no Excel não deve ter uma fórmula executada a partir de dado de tabela
        if (!t.isEmpty() && "=+-@".indexOf(t.charAt(0)) >= 0 && !(v instanceof Number)) t = "'" + t;
        boolean quote = false;
        for (int i = 0; i < t.length(); i++) { char ch = t.charAt(i); if (ch == '"' || ch == ';' || ch == '\r' || ch == '\n') quote = true; }
        return quote ? "\"" + t.replace("\"", "\"\"") + "\"" : t;
    }

    // ───────── JSON ─────────

    private static String jsonString(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c)); else sb.append(c);
            }
        }
        return sb.append('"').toString();
    }

    private static String jsonValue(Object value, String type) {
        if (value == null) return "null";
        if (value instanceof Boolean) return value.toString();
        Object v = cellValue(value, type);
        if (v instanceof String && ((String) v).isEmpty()) return "null";
        if (v instanceof Double) return numberText((Double) v);
        if (v instanceof Instant) return jsonString(ISO_MILLIS.format((Instant) v));
        return jsonString(String.valueOf(v));
    }

    /** JSON do resultado: lista de objetos com o rótulo de cada coluna como chave (rótulo repetido ganha "(2)", "(3)"...). */
    static String buildJson(Map<String, Object> dataset) {
        List<Map<String, Object>> cols = list(dataset, "columns");
        List<Map<String, Object>> rows = list(dataset, "rows");
        Map<String, Integer> used = new LinkedHashMap<>();
        List<String> keys = new ArrayList<>();
        for (Map<String, Object> c : cols) {
            String base = labelOf(c);
            int n = used.getOrDefault(base, 0) + 1;
            used.put(base, n);
            keys.add(n == 1 ? base : base + " (" + n + ")");
        }
        if (rows.isEmpty()) return "[]";
        StringBuilder sb = new StringBuilder("[\n");
        for (int r = 0; r < rows.size(); r++) {
            Map<String, Object> row = rows.get(r);
            if (cols.isEmpty()) { sb.append("  {}"); }
            else {
                sb.append("  {\n");
                for (int i = 0; i < cols.size(); i++) {
                    Map<String, Object> c = cols.get(i);
                    sb.append("    ").append(jsonString(keys.get(i))).append(": ").append(jsonValue(row.get(text(c.get("key"))), c.get("type") == null ? "" : String.valueOf(c.get("type"))));
                    sb.append(i < cols.size() - 1 ? ",\n" : "\n");
                }
                sb.append("  }");
            }
            sb.append(r < rows.size() - 1 ? ",\n" : "\n");
        }
        return sb.append("]").toString();
    }

    // ───────── OFX ─────────

    private static Map<String, Object> findCol(List<Map<String, Object>> cols, List<String> exact, List<String> part) {
        for (Map<String, Object> c : cols) {
            String name = labelOf(c).toLowerCase(Locale.ROOT);
            if (exact.contains(name)) return c;
            for (String p : part) if (name.contains(p)) return c;
        }
        return null;
    }

    private static double parseFloat(Object v) {
        if (v instanceof Number) return ((Number) v).doubleValue();
        if (v == null) return Double.NaN;
        Matcher m = FLOAT_PREFIX.matcher(String.valueOf(v));
        if (!m.find()) return Double.NaN;
        try { return Double.parseDouble(m.group().trim()); } catch (NumberFormatException e) { return Double.NaN; }
    }

    private static String clean(String s) { return s.replace("<", "").replace(">", "").replace("&", ""); }

    /**
     * OFX (extrato bancário) do resultado: valor, data, descrição e identificador são ACHADOS PELO NOME da coluna (valor/total/preço, data,
     * nome/descrição, id/código), como na exportação das telas.
     */
    static String buildOfx(Map<String, Object> dataset) {
        List<Map<String, Object>> cols = list(dataset, "columns");
        List<Map<String, Object>> rows = list(dataset, "rows");
        Map<String, Object> amtCol = findCol(cols, List.of("amount", "valor", "total", "value", "price", "preco"), List.of("valor"));
        Map<String, Object> dateCol = findCol(cols, List.of("date", "data", "created_at", "timestamp"), List.of("data"));
        Map<String, Object> descCol = findCol(cols, List.of("description", "descricao", "name", "nome", "title", "titulo", "memo"), List.of("nome", "desc"));
        Map<String, Object> idCol = null;
        for (Map<String, Object> c : cols) if (List.of("id", "uuid", "code", "codigo").contains(labelOf(c).toLowerCase(Locale.ROOT))) { idCol = c; break; }
        String dtserver = STAMP.format(Instant.now());

        List<String> transactions = new ArrayList<>();
        for (int idx = 0; idx < rows.size(); idx++) {
            Map<String, Object> r = rows.get(idx);
            double parsedAmt = amtCol != null ? parseFloat(r.get(text(amtCol.get("key")))) : 0;
            double amt = Double.isNaN(parsedAmt) ? 0 : parsedAmt;
            String posted = dtserver;
            if (dateCol != null) {
                String key = text(dateCol.get("key"));
                if (r.containsKey(key)) {
                    Object dv = r.get(key);
                    Instant i = dv == null ? Instant.EPOCH : toInstant(dv); // new Date(null) é 1970; texto que não é data cai na data do servidor
                    if (i != null) posted = STAMP.format(i);
                }
            }
            String desc = descCol != null ? text(r.get(text(descCol.get("key")))) : "Transacao " + (idx + 1);
            if (desc.length() > 32) desc = desc.substring(0, 32);
            String fitid = idCol != null && r.get(text(idCol.get("key"))) != null ? String.valueOf(r.get(text(idCol.get("key")))) : dtserver + idx;
            transactions.add(String.join("\n",
                "          <STMTTRN>",
                "            <TRNTYPE>" + (amt < 0 ? "DEBIT" : "CREDIT") + "</TRNTYPE>",
                "            <DTPOSTED>" + posted + "</DTPOSTED>",
                "            <TRNAMT>" + new BigDecimal(amt).setScale(2, RoundingMode.HALF_UP).toPlainString() + "</TRNAMT>",
                "            <FITID>" + clean(fitid) + "</FITID>",
                "            <MEMO>" + clean(desc) + "</MEMO>",
                "          </STMTTRN>"));
        }

        List<String> out = new ArrayList<>(List.of(
            "OFXHEADER:100", "DATA:OFXSGML", "VERSION:102", "SECURITY:NONE", "ENCODING:USASCII", "CHARSET:1252", "COMPRESSION:NONE", "OLDFILEUID:NONE", "NEWFILEUID:NONE", "",
            "<OFX>",
            "  <SIGNONMSGSRSV1>", "    <SONRS>", "      <STATUS>", "        <CODE>0</CODE>", "        <SEVERITY>INFO</SEVERITY>", "      </STATUS>",
            "      <DTSERVER>" + dtserver + "</DTSERVER>", "      <LANGUAGE>POR</LANGUAGE>", "    </SONRS>", "  </SIGNONMSGSRSV1>",
            "  <BANKMSGSRSV1>", "    <STMTTRNRS>", "      <TRNUID>1</TRNUID>", "      <STATUS>", "        <CODE>0</CODE>", "        <SEVERITY>INFO</SEVERITY>", "      </STATUS>",
            "      <STMTRS>", "        <CURDEF>BRL</CURDEF>", "        <BANKACCTFROM>", "          <BANKID>000</BANKID>", "          <ACCTID>00000</ACCTID>", "          <ACCTTYPE>CHECKING</ACCTTYPE>", "        </BANKACCTFROM>",
            "        <BANKTRANLIST>", "          <DTSTART>" + dtserver + "</DTSTART>", "          <DTEND>" + dtserver + "</DTEND>"));
        out.addAll(transactions);
        out.addAll(List.of(
            "        </BANKTRANLIST>", "        <LEDGERBAL>", "          <BALAMT>0.00</BALAMT>", "          <DTASOF>" + dtserver + "</DTASOF>", "        </LEDGERBAL>",
            "      </STMTRS>", "    </STMTTRNRS>", "  </BANKMSGSRSV1>",
            "</OFX>"));
        return String.join("\n", out);
    }
}
