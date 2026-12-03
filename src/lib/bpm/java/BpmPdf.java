package __GROUP__.bpm;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * PDF do resultado de uma consulta, escrito direto no formato PDF (fontes padrão Helvetica, sem biblioteca no app exportado). Porte de
 * cli/attachments.js: título, data da geração e uma tabela com o cabeçalho repetido a cada página e a numeração "Página n de N". Texto em Latin-1
 * (acentos do português saem certos; o que estiver fora disso vira "?"). Colunas numéricas alinhadas à direita; até 3 linhas de texto por célula.
 */
final class BpmPdf {
    private BpmPdf() { }

    /** Larguras da Helvetica (AFM, milésimos de em) para os caracteres 32..126. */
    private static final int[] W = {
        278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
        556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
        1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
        667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
        333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
        556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
    };

    private static final double M = 36;

    private static double charWidth(char c) {
        if (c >= 32 && c <= 126) return W[c - 32];
        String base = Normalizer.normalize(String.valueOf(c), Normalizer.Form.NFD);
        char b = base.isEmpty() ? c : base.charAt(0);
        if (b >= 32 && b <= 126) return W[b - 32];
        return 556;
    }

    private static double width(String s, double size, boolean bold) {
        double w = 0;
        for (int i = 0; i < s.length(); i++) w += charWidth(s.charAt(i));
        return w / 1000.0 * size * (bold ? 1.06 : 1.0);
    }

    /** Só o que a fonte padrão (WinAnsi/Latin-1) desenha; quebra de linha vira espaço. */
    private static String clean(Object v) {
        String s = v == null ? "" : String.valueOf(v);
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\r' || c == '\n' || c == '\t') sb.append(' ');
            else if ((c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF)) sb.append(c);
            else sb.append('?');
        }
        return sb.toString();
    }

    /** Quebra o texto em linhas que cabem em maxW (por palavras; palavra maior que a coluna é cortada por caractere). */
    private static List<String> wrap(String text, double maxW, double size, boolean bold) {
        List<String> lines = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        for (String word : text.split(" ", -1)) {
            String cand = cur.length() == 0 ? word : cur + " " + word;
            if (width(cand, size, bold) <= maxW) { cur = new StringBuilder(cand); continue; }
            if (cur.length() > 0) { lines.add(cur.toString()); cur = new StringBuilder(); }
            String rest = word;
            while (width(rest, size, bold) > maxW && rest.length() > 1) {
                int n = rest.length();
                while (n > 1 && width(rest.substring(0, n), size, bold) > maxW) n--;
                lines.add(rest.substring(0, n));
                rest = rest.substring(n);
            }
            cur = new StringBuilder(rest);
        }
        lines.add(cur.toString());
        return lines;
    }

    private static String num(double d) { return String.format(Locale.ROOT, "%.2f", d); }

    private static String esc(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 4);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' || c == '(' || c == ')') sb.append('\\');
            sb.append(c);
        }
        return sb.toString();
    }

    /** Desenho de uma página: coordenadas de cima para baixo (como o jsPDF), convertidas na hora de escrever. */
    private static final class Page {
        final StringBuilder out = new StringBuilder();
        final double h;
        Page(double h) { this.h = h; }
        void text(String s, double x, double yTop, double size, boolean bold, int r, int g, int b) {
            out.append("BT ").append(num(r / 255.0)).append(' ').append(num(g / 255.0)).append(' ').append(num(b / 255.0)).append(" rg /")
                .append(bold ? "F2" : "F1").append(' ').append(num(size)).append(" Tf ").append(num(x)).append(' ').append(num(h - yTop)).append(" Td (")
                .append(esc(s)).append(") Tj ET\n");
        }
        void rect(double x, double yTop, double w, double hh, int r, int g, int b) {
            out.append(num(r / 255.0)).append(' ').append(num(g / 255.0)).append(' ').append(num(b / 255.0)).append(" rg ")
                .append(num(x)).append(' ').append(num(h - yTop - hh)).append(' ').append(num(w)).append(' ').append(num(hh)).append(" re f\n");
        }
        void line(double x1, double x2, double yTop, int r, int g, int b) {
            out.append(num(r / 255.0)).append(' ').append(num(g / 255.0)).append(' ').append(num(b / 255.0)).append(" RG 0.5 w ")
                .append(num(x1)).append(' ').append(num(h - yTop)).append(" m ").append(num(x2)).append(' ').append(num(h - yTop)).append(" l S\n");
        }
    }

    @SuppressWarnings("unchecked")
    static byte[] build(Map<String, Object> dataset, String title) {
        List<Map<String, Object>> cols = dataset != null && dataset.get("columns") instanceof List ? (List<Map<String, Object>>) dataset.get("columns") : List.of();
        List<Map<String, Object>> rows = dataset != null && dataset.get("rows") instanceof List ? (List<Map<String, Object>>) dataset.get("rows") : List.of();
        boolean landscape = cols.size() > 5;
        double pw = landscape ? 841.89 : 595.28;
        double ph = landscape ? 595.28 : 841.89;

        String[] labels = new String[cols.size()];
        String[] types = new String[cols.size()];
        boolean[] numeric = new boolean[cols.size()];
        double[] weights = new double[cols.size()];
        double total = 0;
        for (int i = 0; i < cols.size(); i++) {
            Map<String, Object> c = cols.get(i);
            String label = BpmAttachments.text(c.get("label"));
            labels[i] = clean(label.isEmpty() ? BpmAttachments.text(c.get("key")) : label);
            types[i] = c.get("type") == null ? "" : String.valueOf(c.get("type"));
            numeric[i] = BpmAttachments.NUMERIC_TYPE.matcher(types[i]).find() || BpmAttachments.INTEGER_TYPE.matcher(types[i]).find();
            double wmax = labels[i].length();
            for (int r = 0; r < Math.min(200, rows.size()); r++) wmax = Math.max(wmax, clean(BpmEngine.formatCell(rows.get(r).get(BpmAttachments.text(c.get("key"))), types[i])).length());
            weights[i] = Math.min(40, Math.max(6, wmax));
            total += weights[i];
        }
        if (total == 0) total = 1;
        double[] colW = new double[cols.size()];
        for (int i = 0; i < cols.size(); i++) colW[i] = (pw - 2 * M) * weights[i] / total;

        List<Page> pages = new ArrayList<>();
        Page page = new Page(ph);
        pages.add(page);
        LocalDateTime now = LocalDateTime.now();
        page.text(clean(title), M, M + 6, 14, true, 30, 41, 59);
        page.text(String.format(Locale.ROOT, "Gerado em %02d/%02d/%d %02d:%02d  -  %d linha(s)", now.getDayOfMonth(), now.getMonthValue(), now.getYear(), now.getHour(), now.getMinute(), rows.size()),
            M, M + 20, 8, false, 100, 116, 139);

        double[] y = { M + 38 };
        Runnable[] header = new Runnable[1];
        Page[] cur = { page };
        header[0] = () -> {
            Page p = cur[0];
            p.rect(M, y[0] - 10, pw - 2 * M, 16, 241, 245, 249);
            double x = M;
            for (int i = 0; i < labels.length; i++) {
                List<String> l = wrap(labels[i], colW[i] - 6, 8, true);
                String t = l.isEmpty() ? "" : l.get(0);
                if (numeric[i]) p.text(t, x + colW[i] - 3 - width(t, 8, true), y[0], 8, true, 30, 41, 59);
                else p.text(t, x + 3, y[0], 8, true, 30, 41, 59);
                x += colW[i];
            }
            y[0] += 14;
        };
        header[0].run();

        for (Map<String, Object> row : rows) {
            List<List<String>> cells = new ArrayList<>();
            int lines = 1;
            for (int i = 0; i < cols.size(); i++) {
                List<String> l = wrap(clean(BpmEngine.formatCell(row.get(BpmAttachments.text(cols.get(i).get("key"))), types[i])), colW[i] - 6, 8, false);
                if (l.size() > 3) l = new ArrayList<>(l.subList(0, 3));
                cells.add(l);
                lines = Math.max(lines, l.size());
            }
            double rowH = lines * 10 + 4;
            if (y[0] + rowH > ph - M) {
                cur[0] = new Page(ph);
                pages.add(cur[0]);
                y[0] = M + 10;
                header[0].run();
            }
            Page p = cur[0];
            double x = M;
            for (int i = 0; i < cols.size(); i++) {
                List<String> l = cells.get(i);
                for (int li = 0; li < l.size(); li++) {
                    String t = l.get(li);
                    if (numeric[i]) p.text(t, x + colW[i] - 3 - width(t, 8, false), y[0] + li * 10, 8, false, 51, 65, 85);
                    else p.text(t, x + 3, y[0] + li * 10, 8, false, 51, 65, 85);
                }
                x += colW[i];
            }
            p.line(M, pw - M, y[0] + rowH - 8, 226, 232, 240);
            y[0] += rowH;
        }

        for (int i = 0; i < pages.size(); i++) {
            String t = "Página " + (i + 1) + " de " + pages.size();
            pages.get(i).text(t, pw - M - width(t, 7, false), ph - 18, 7, false, 148, 163, 184);
        }
        return assemble(pages, pw, ph);
    }

    /** Monta o arquivo: catálogo, páginas, duas fontes, um fluxo de conteúdo por página e a tabela xref com os deslocamentos reais. */
    private static byte[] assemble(List<Page> pages, double pw, double ph) {
        int n = pages.size();
        List<byte[]> objs = new ArrayList<>();
        StringBuilder kids = new StringBuilder();
        for (int i = 0; i < n; i++) kids.append(5 + 2 * i).append(" 0 R ");
        objs.add(latin("<< /Type /Catalog /Pages 2 0 R >>"));
        objs.add(latin("<< /Type /Pages /Kids [" + kids.toString().trim() + "] /Count " + n + " >>"));
        objs.add(latin("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
        objs.add(latin("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"));
        for (int i = 0; i < n; i++) {
            objs.add(latin("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + num(pw) + " " + num(ph) + "] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents " + (6 + 2 * i) + " 0 R >>"));
            byte[] content = latin(pages.get(i).out.toString());
            ByteArrayOutputStream c = new ByteArrayOutputStream();
            c.writeBytes(latin("<< /Length " + content.length + " >>\nstream\n"));
            c.writeBytes(content);
            c.writeBytes(latin("endstream"));
            objs.add(c.toByteArray());
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.writeBytes(latin("%PDF-1.4\n%âãÏÓ\n"));
        int[] offsets = new int[objs.size()];
        for (int i = 0; i < objs.size(); i++) {
            offsets[i] = out.size();
            out.writeBytes(latin((i + 1) + " 0 obj\n"));
            out.writeBytes(objs.get(i));
            out.writeBytes(latin("\nendobj\n"));
        }
        int xref = out.size();
        StringBuilder x = new StringBuilder("xref\n0 " + (objs.size() + 1) + "\n0000000000 65535 f \n");
        for (int off : offsets) x.append(String.format(Locale.ROOT, "%010d 00000 n \n", off));
        x.append("trailer\n<< /Size ").append(objs.size() + 1).append(" /Root 1 0 R >>\nstartxref\n").append(xref).append("\n%%EOF\n");
        out.writeBytes(latin(x.toString()));
        return out.toByteArray();
    }

    private static byte[] latin(String s) { return s.getBytes(StandardCharsets.ISO_8859_1); }
}
