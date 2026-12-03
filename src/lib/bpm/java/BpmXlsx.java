package __GROUP__.bpm;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Planilha (xlsx) do resultado de uma consulta, escrita direto no formato OOXML (um ZIP com poucos XMLs): sem Apache POI nem outra
 * biblioteca no app exportado. Porte de cli/attachments.js: aba "Dados", número como número (#,##0.00 nas colunas numéricas, #,##0 nas inteiras),
 * data como número de série do Excel (dd/mm/yyyy, com hora quando houver) e texto como texto.
 */
final class BpmXlsx {
    private BpmXlsx() { }

    private static final int S_DEFAULT = 0, S_DATE = 1, S_DATETIME = 2, S_DECIMAL = 3, S_INTEGER = 4;
    private static final int MAX_TEXT = 32767;

    static byte[] build(Map<String, Object> dataset, List<List<Object>> aoa) {
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> cols = dataset != null && dataset.get("columns") instanceof List ? (List<Map<String, Object>>) dataset.get("columns") : List.of();
        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(bos, StandardCharsets.UTF_8)) {
                put(zip, "[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">"
                    + "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>"
                    + "<Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                    + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>"
                    + "<Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
                    + "<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>"
                    + "</Types>");
                put(zip, "_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                    + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>"
                    + "</Relationships>");
                put(zip, "xl/workbook.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">"
                    + "<sheets><sheet name=\"Dados\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>");
                put(zip, "xl/_rels/workbook.xml.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
                    + "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/>"
                    + "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>"
                    + "</Relationships>");
                put(zip, "xl/styles.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
                    + "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">"
                    + "<numFmts count=\"2\"><numFmt numFmtId=\"164\" formatCode=\"dd/mm/yyyy\"/><numFmt numFmtId=\"165\" formatCode=\"dd/mm/yyyy hh:mm\"/></numFmts>"
                    + "<fonts count=\"1\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts>"
                    + "<fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills>"
                    + "<borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders>"
                    + "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>"
                    + "<cellXfs count=\"5\">"
                    + "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"
                    + "<xf numFmtId=\"164\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\"/>"
                    + "<xf numFmtId=\"165\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\"/>"
                    + "<xf numFmtId=\"4\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\"/>"
                    + "<xf numFmtId=\"3\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyNumberFormat=\"1\"/>"
                    + "</cellXfs></styleSheet>");
                put(zip, "xl/worksheets/sheet1.xml", sheet(cols, aoa));
            }
            return bos.toByteArray();
        } catch (java.io.IOException e) {
            throw new IllegalStateException("Não foi possível gerar a planilha: " + e.getMessage(), e);
        }
    }

    private static void put(ZipOutputStream zip, String name, String xml) throws java.io.IOException {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(xml.getBytes(StandardCharsets.UTF_8));
        zip.closeEntry();
    }

    private static String sheet(List<Map<String, Object>> cols, List<List<Object>> aoa) {
        StringBuilder sb = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">");
        if (!cols.isEmpty()) {
            sb.append("<cols>");
            for (int i = 0; i < cols.size(); i++) {
                int w = 10;
                for (List<Object> row : aoa) if (i < row.size()) w = Math.max(w, widthOf(row.get(i)));
                sb.append("<col min=\"").append(i + 1).append("\" max=\"").append(i + 1).append("\" width=\"").append(Math.min(60, w) + 1).append("\" customWidth=\"1\"/>");
            }
            sb.append("</cols>");
        }
        sb.append("<sheetData>");
        for (int r = 0; r < aoa.size(); r++) {
            List<Object> row = aoa.get(r);
            sb.append("<row r=\"").append(r + 1).append("\">");
            for (int c = 0; c < row.size(); c++) {
                Object v = row.get(c);
                String ref = colName(c) + (r + 1);
                if (v == null || (v instanceof String && ((String) v).isEmpty())) continue;
                if (v instanceof Double) {
                    String t = c < cols.size() && cols.get(c).get("type") != null ? String.valueOf(cols.get(c).get("type")) : "";
                    int style = r == 0 ? S_DEFAULT : BpmAttachments.NUMERIC_TYPE.matcher(t).find() ? S_DECIMAL : S_INTEGER;
                    sb.append("<c r=\"").append(ref).append("\" s=\"").append(style).append("\"><v>").append(BpmAttachments.numberText((Double) v)).append("</v></c>");
                } else if (v instanceof Instant) {
                    LocalDateTime ldt = LocalDateTime.ofInstant((Instant) v, ZoneId.systemDefault());
                    boolean hasTime = ldt.getHour() != 0 || ldt.getMinute() != 0 || ldt.getSecond() != 0;
                    double serial = ChronoUnit.DAYS.between(LocalDate.of(1899, 12, 30), ldt.toLocalDate()) + (ldt.toLocalTime().toSecondOfDay() / 86400.0);
                    sb.append("<c r=\"").append(ref).append("\" s=\"").append(hasTime ? S_DATETIME : S_DATE).append("\"><v>").append(BpmAttachments.numberText(serial)).append("</v></c>");
                } else {
                    String t = xml(String.valueOf(v));
                    sb.append("<c r=\"").append(ref).append("\" t=\"inlineStr\"><is><t xml:space=\"preserve\">").append(t).append("</t></is></c>");
                }
            }
            sb.append("</row>");
        }
        return sb.append("</sheetData></worksheet>").toString();
    }

    /** Largura (em caracteres) que a célula pede: a data conta como "dd/mm/aaaa hh:mm", como no motor JavaScript. */
    private static int widthOf(Object v) {
        if (v instanceof Instant) return 16;
        if (v instanceof Double) return BpmAttachments.numberText((Double) v).length();
        return String.valueOf(v).length();
    }

    /** A, B, ... Z, AA, AB... */
    static String colName(int index) {
        StringBuilder sb = new StringBuilder();
        int n = index + 1;
        while (n > 0) { int rem = (n - 1) % 26; sb.insert(0, (char) ('A' + rem)); n = (n - 1) / 26; }
        return sb.toString();
    }

    /** Texto seguro para XML 1.0: escapa &, <, >, e troca os caracteres de controle proibidos por espaço. */
    private static String xml(String s) {
        if (s.length() > MAX_TEXT) s = s.substring(0, MAX_TEXT);
        StringBuilder sb = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '&') sb.append("&amp;");
            else if (ch == '<') sb.append("&lt;");
            else if (ch == '>') sb.append("&gt;");
            else if (ch < 0x20 && ch != '\t' && ch != '\n' && ch != '\r') sb.append(' ');
            else if (ch == 0xFFFE || ch == 0xFFFF) sb.append(' ');
            else sb.append(ch);
        }
        return sb.toString();
    }
}
