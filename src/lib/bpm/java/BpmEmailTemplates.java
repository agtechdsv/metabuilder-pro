package __GROUP__.bpm;

import java.time.Year;

/** Modelos de e-mail das automações (os mesmos de cli/emailTemplates.js): "modern", "alert", "classic"; qualquer outro vai sem moldura. */
final class BpmEmailTemplates {

    private BpmEmailTemplates() {
    }

    static String wrap(String template, String bodyHtml) {
        String body = bodyHtml == null ? "" : bodyHtml;
        if (!body.contains("<br") && !body.contains("<p>")) body = body.replace("\n", "<br/>");

        if ("modern".equals(template)) {
            return "\n<div style=\"background-color: #f3f4f6; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;\">\n"
                + "  <div style=\"max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.05);\">\n"
                + "    <div style=\"background: linear-gradient(135deg, #3b82f6 0%, #10b981 100%); padding: 30px; text-align: center;\">\n"
                + "      <h1 style=\"color: #ffffff; margin: 0; font-size: 24px; font-weight: bold; letter-spacing: 1px;\">MetaBuilder PRO</h1>\n"
                + "    </div>\n"
                + "    <div style=\"padding: 40px 30px; color: #374151; font-size: 16px; line-height: 1.6;\">\n      " + body + "\n    </div>\n"
                + "    <div style=\"background-color: #f9fafb; padding: 20px; text-align: center; border-top: 1px solid #e5e7eb; font-size: 12px; color: #9ca3af;\">\n"
                + "      &copy; " + Year.now().getValue() + " MetaBuilder PRO<br>Este é um e-mail automático, por favor não responda.\n"
                + "    </div>\n  </div>\n</div>";
        }
        if ("alert".equals(template)) {
            return "\n<div style=\"background-color: #fef2f2; padding: 40px 20px; font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;\">\n"
                + "  <div style=\"max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; border: 1px solid #f87171; overflow: hidden; box-shadow: 0 4px 6px rgba(239,68,68,0.1);\">\n"
                + "    <div style=\"background-color: #ef4444; padding: 20px; text-align: center;\">\n"
                + "      <h1 style=\"color: #ffffff; margin: 0; font-size: 20px; font-weight: bold; text-transform: uppercase; letter-spacing: 2px;\">⚠️ Ação Requerida</h1>\n"
                + "    </div>\n"
                + "    <div style=\"padding: 40px 30px; color: #374151; font-size: 16px; line-height: 1.6;\">\n      " + body + "\n    </div>\n"
                + "    <div style=\"background-color: #fef2f2; padding: 15px; text-align: center; font-size: 12px; color: #ef4444; font-weight: bold;\">\n"
                + "      Sistema de Gestão MetaBuilder PRO\n    </div>\n  </div>\n</div>";
        }
        if ("classic".equals(template)) {
            return "\n<div style=\"font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #333333; line-height: 1.5;\">\n"
                + "  <div style=\"border-bottom: 2px solid #2563eb; padding-bottom: 15px; margin-bottom: 25px;\">\n"
                + "    <h2 style=\"color: #2563eb; margin: 0;\">Notificação do Sistema</h2>\n  </div>\n"
                + "  <div style=\"min-height: 150px;\">\n    " + body + "\n  </div>\n"
                + "  <div style=\"border-top: 1px solid #dddddd; padding-top: 15px; margin-top: 30px; font-size: 11px; color: #777777;\">\n"
                + "    MetaBuilder PRO Enterprise Solutions<br>\n    Este e-mail foi gerado automaticamente pelo motor de automação.\n  </div>\n</div>";
        }
        return body;
    }
}
