package __GROUP__.bpm;

import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;

/**
 * Portas do motor de automações (BPM) em Java: o motor não conhece Spring, JDBC, JavaMail nem relógio de agendamento; tudo chega por aqui.
 * É o equivalente Java das portas de cli/bpmCore.js (o mesmo comportamento, conferido pelas mesmas fixtures de conformidade).
 */
public final class BpmPorts {

    /** Banco do app. `dialect` = "postgres" ou "oracle". Parâmetros posicionais ($1.. no PostgreSQL, :1.. no Oracle; o adaptador converte para ?). */
    public interface Db {
        String dialect();
        List<Map<String, Object>> query(String sql, List<Object> params) throws Exception;
    }

    /** Modelos do projeto: id do modelo (como o fluxo o guarda) para nome da tabela. */
    public interface Models {
        String tableOf(String modelId);
        boolean isKnownTable(String table);
    }

    /** Falha de HTTP com o código recebido (0 = sem resposta). */
    public static class HttpException extends Exception {
        public final int status;
        public HttpException(String message, int status) {
            super(message);
            this.status = status;
        }
    }

    /** Chamada de webhook de saída. `data` já vem como objeto JSON (Map/List) ou texto; lança HttpException em falha. */
    public interface Http {
        int request(String method, String url, Map<String, String> headers, Object data, int timeoutMs) throws Exception;
    }

    /** E-mail: o corpo já vem com <br/>; o adaptador aplica o modelo ("modern", "alert", ...). */
    public interface Mail {
        void send(String to, String subject, String body, String template) throws Exception;
        /** Com anexos: cada um é { format, filename, dataset } (o adaptador gera o arquivo). Sem suporte a anexos, envia sem eles. */
        default void send(String to, String subject, String body, String template, java.util.List<java.util.Map<String, Object>> attachments) throws Exception { send(to, subject, body, template); }
        /** O adaptador sabe gerar o anexo neste formato (csv, json, ofx, xlsx, pdf)? Senão o motor anexa o CSV e avisa na execução. */
        default boolean canAttach(String format) { return true; }
        String fallbackTo();
    }

    /** Registro de cada execução. Falha aqui nunca derruba nem atrasa o fluxo. */
    public interface Runs {
        void report(Map<String, Object> run) throws Exception;
    }

    /** Usuários e grupos do sistema: e-mails (separados por vírgula) dos escolhidos no bloco (emailGroupsUsers). Sem a porta, nenhum. */
    public interface Recipients {
        String resolveSystem(com.fasterxml.jackson.databind.JsonNode nodeData) throws Exception;
    }

    /** Uma linha gravada (ou excluída) pela porta Writer: serve para disparar "Ao criar/editar/excluir". */
    public static final class Written {
        public final String action; // "insert" | "update" | "delete"
        public final String table;
        public final Map<String, Object> row;
        public final Map<String, Object> oldRow;
        public Written(String action, String table, Map<String, Object> row, Map<String, Object> oldRow) {
            this.action = action;
            this.table = table;
            this.row = row;
            this.oldRow = oldRow;
        }
    }

    /**
     * Grava a alteração retida DEPOIS da aprovação ("só gravar após aprovar"): uma transação, tudo ou nada. action = "create" | "update" | "delete".
     * needsOps = a gravação real é montada pela tela depois do pedido e chega em ops (modo Agente); sem isso, aplica direto de proposal.
     */
    public interface Writer {
        boolean needsOps();
        List<Written> apply(String action, String table, String pk, Map<String, Object> proposal, List<Map<String, Object>> ops, BpmEngine.Actor actor) throws Exception;
    }

    public interface Job {
        void stop();
    }

    /** Agendador: `cron` de 5 campos (minuto hora dia mês dia-da-semana), como no motor JavaScript. */
    public interface Scheduler {
        Job schedule(String cron, Runnable fn);
    }

    public interface Log {
        void info(String message);
        void warn(String message);
        void error(String message);
        void debug(String message);
    }

    public Db db;
    public Models models;
    public Http http;
    public Mail mail;
    public Runs runs;
    public Scheduler scheduler;
    public Log log;
    /** Liga o bloco "Aguardar aprovação" (as tarefas moram no banco do app). */
    public boolean approvals;
    public Recipients recipients;
    /** Grava a alteração retida depois da aprovação (nível 2). Sem a porta, o modo "só gravar após aprovar" falha fechado. */
    public Writer writer;
    /** Gerador de ids das tarefas de aprovação (null = uuid aleatório). */
    public java.util.function.Supplier<String> ids;
    /** false = registro mínimo: os dados dos registros (dados pessoais) não vão para o log. */
    public boolean verbose = true;
    /** Onde registrar a execução de um fluxo síncrono sem fazer a tela esperar (null = na mesma thread). */
    public Executor reportExecutor;
}
