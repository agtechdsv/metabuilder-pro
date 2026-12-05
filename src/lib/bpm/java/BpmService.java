package __GROUP__.bpm;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import jakarta.mail.internet.MimeMessage;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.ColumnMapRowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementSetter;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.support.CronTrigger;
import org.springframework.stereotype.Service;
__SECURITY_IMPORTS__
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Automações (BPM) do app Java: liga o motor (BpmEngine, o mesmo comportamento do motor JavaScript) ao banco do app (JdbcTemplate),
 * ao SMTP da empresa (JavaMail), ao HTTP, ao agendador e à tabela mb_bpm_runs. Os fluxos são um RETRATO (resources/bpm/workflows.json):
 * o app só muda quando o projeto é exportado de novo.
 */
@Service
public class BpmService {

    private static final Logger log = LoggerFactory.getLogger(BpmService.class);
    private static final String DIALECT = "__DIALECT__";
    private static final String[] DDL = __DDL__;
    private static final Pattern PLACEHOLDER = Pattern.compile("[:$](\\d+)");

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;
    private final BpmEngine engine;
    private final Map<String, String> models = new LinkedHashMap<>();
    private final List<BpmEngine.Flow> flows = new ArrayList<>();
    private final ThreadPoolTaskScheduler taskScheduler = new ThreadPoolTaskScheduler();
    private final ExecutorService executor = Executors.newFixedThreadPool(4, r -> {
        Thread t = new Thread(r, "bpm-evento");
        t.setDaemon(true);
        return t;
    });
    private final AtomicInteger schedSeq = new AtomicInteger();
    private final JavaMailSender mail;
    private final String smtpHost;
    private final String smtpUser;
    private final String mailFrom;
    private final String mailFallback;
    private final String errorEmail;
    private final boolean schedulerOn;
    private final ZoneId zone;
    private final int retentionDays;
    private volatile boolean tablesChecked;
    private volatile BpmPorts.Mail mailPort;
    /** Aprovações ("Aguardar aprovação"): ligadas quando o app exportado leva resources/bpm/approvals.json (quem são os usuários e os grupos). */
    private final Map<String, Object> approvalAuth = new LinkedHashMap<>();
    private boolean approvalsOn;
    /** Ação Download: ligada quando o app tem login (o dono do arquivo na Central é o e-mail do usuário). */
    private boolean downloadsOn;
    private final String exportDir;
    /** Há tabela de usuários do app (login): os e-mails "usuários e grupos do sistema" podem ser resolvidos, com ou sem aprovações. */
    private boolean recipientsOn;
    /** "Só gravar após aprovar": cada controlador de tabela com gancho registra aqui como gravar a alteração aprovada (veja registerHeldWriter). */
    private final Map<String, HeldWriter> heldWriters = new java.util.concurrent.ConcurrentHashMap<>();

    /** Grava, DEPOIS da aprovação, a alteração retida de UMA tabela (criar, editar ou excluir). Quem implementa é o controlador da tabela. */
    @FunctionalInterface
    public interface HeldWriter {
        BpmPorts.Written write(String action, String pk, Map<String, Object> proposal) throws Exception;
    }

    /** Pedido retido COM os itens: grava, depois da aprovação, o documento inteiro (mestre + itens + subitens) numa transação. Quem implementa é o DocumentController. */
    @FunctionalInterface
    public interface DocumentWriter {
        void write(List<Map<String, Object>> ops) throws Exception;
    }

    private volatile DocumentWriter documentWriter;

    public BpmService(JdbcTemplate jdbc,
                      ObjectMapper mapper,
                      ObjectProvider<JavaMailSender> mailProvider,
                      @Value("${spring.mail.host:}") String smtpHost,
                      @Value("${spring.mail.username:}") String smtpUser,
                      @Value("${app.bpm.mail-from:}") String mailFrom,
                      @Value("${app.bpm.mail-fallback:}") String mailFallback,
                      @Value("${app.bpm.error-email:}") String errorEmail,
                      @Value("${app.bpm.scheduler:on}") String scheduler,
                      @Value("${app.bpm.timezone:America/Sao_Paulo}") String timezone,
                      @Value("${app.bpm.runs-retention-days:30}") int retentionDays,
                      @Value("${app.bpm.verbose:false}") boolean verbose,
                      @Value("${app.bpm.export-dir:}") String exportDir) {
        this.jdbc = jdbc;
        this.mapper = mapper;
        this.mail = mailProvider.getIfAvailable();
        this.smtpHost = smtpHost == null ? "" : smtpHost.trim();
        this.smtpUser = smtpUser == null ? "" : smtpUser.trim();
        this.mailFrom = mailFrom == null ? "" : mailFrom.trim();
        this.mailFallback = mailFallback == null ? "" : mailFallback.trim();
        this.errorEmail = errorEmail == null ? "" : errorEmail.trim();
        this.schedulerOn = !"off".equalsIgnoreCase(scheduler);
        this.zone = ZoneId.of(timezone == null || timezone.isBlank() ? "America/Sao_Paulo" : timezone);
        this.retentionDays = Math.max(1, retentionDays);
        this.exportDir = exportDir == null || exportDir.isBlank() ? System.getProperty("user.home") + "/Downloads/MetaBuilderExports" : exportDir.trim();
        loadSnapshot();
        this.engine = new BpmEngine(buildPorts(verbose));
    }

    // ── retrato dos fluxos ──

    private void loadSnapshot() {
        try (InputStream in = new ClassPathResource("bpm/workflows.json").getInputStream()) {
            JsonNode root = mapper.readTree(in);
            root.path("models").properties().forEach(e -> models.put(e.getKey(), e.getValue().asText()));
            for (JsonNode w : root.path("workflows")) flows.add(new BpmEngine.Flow(w.path("id").asText(), w.path("name").asText(), w.path("flow_data")));
        } catch (Exception e) {
            log.error("[BPM] Não foi possível ler bpm/workflows.json: {}", e.getMessage());
        }
        ClassPathResource approvals = new ClassPathResource("bpm/approvals.json");
        if (approvals.exists()) {
            try (InputStream in = approvals.getInputStream()) {
                JsonNode root = mapper.readTree(in);
                // arquivos antigos só existiam com aprovações: sem o campo, vale como ligado
                approvalsOn = root.path("approvals").asBoolean(true);
                recipientsOn = true;
                downloadsOn = root.path("downloads").asBoolean(false);
                root.path("auth").properties().forEach(e -> approvalAuth.put(e.getKey(), e.getValue().isBoolean() ? (Object) e.getValue().asBoolean() : e.getValue().asText()));
            } catch (Exception e) {
                log.error("[BPM] Não foi possível ler bpm/approvals.json: {}", e.getMessage());
            }
        }
    }

    @PostConstruct
    void start() {
        taskScheduler.setPoolSize(2);
        taskScheduler.setThreadNamePrefix("bpm-agenda-");
        taskScheduler.setDaemon(true);
        taskScheduler.initialize();
        engine.setWorkflows(flows);
        if (schedulerOn) {
            // limpeza diária do histórico de execuções
            taskScheduler.scheduleWithFixedDelay(this::cleanup, Instant.now().plusSeconds(30), Duration.ofDays(1));
        }
    }

    @PreDestroy
    void stop() {
        engine.clearScheduledJobs();
        taskScheduler.shutdown();
        executor.shutdownNow();
    }

    // ── Ação "Download": o arquivo vai para a Central de Downloads do app (a mesma pasta e o mesmo formato das exportações das telas do frontend) ──

    private static final long DOWNLOAD_MAX_BYTES = 20L * 1024 * 1024;
    private static final DateTimeFormatter DOWNLOAD_STAMP = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(ZoneOffset.UTC);
    private static final java.security.SecureRandom RANDOM = new java.security.SecureRandom();

    /** E-mails (donos na Central) dos usuários e grupos escolhidos no bloco. */
    private List<String> downloadOwners(JsonNode d, BpmPorts p) throws Exception {
        List<String> out = new ArrayList<>();
        String emails = BpmRecipients.emails(d, approvalAuth, p.db, p.log);
        if (emails == null) return out;
        for (String e : emails.split(",")) if (!e.trim().isEmpty()) out.add(e.trim());
        return out;
    }

    /**
     * Grava uma cópia do arquivo por destinatário na pasta de exportações (EXPORT_DIR, a mesma do frontend: com os dois em máquinas ou containers
     * diferentes a pasta precisa ser compartilhada, como no docker-compose de produção) com um .meta.json ao lado: id, nome, tipo, registros,
     * tamanho, título, dono (e-mail) e data. A Central do frontend lista só os arquivos do dono e apaga os vencidos.
     */
    private int deliverDownload(Map<String, Object> dataset, String format, String fileName, List<String> owners, String title) throws Exception {
        BpmAttachments.File f = BpmAttachments.build(format, fileName, dataset);
        if (f.content.length > DOWNLOAD_MAX_BYTES) throw new IllegalStateException("o arquivo passa de 20 MB: reduza o limite da consulta");
        java.nio.file.Path dir = java.nio.file.Paths.get(exportDir);
        java.nio.file.Files.createDirectories(dir);
        String base = fileName.replaceFirst("\\.[^.]+$", "").replaceAll("[^A-Za-z0-9_-]", "");
        if (base.length() > 60) base = base.substring(0, 60);
        base = base.replaceAll("^[_-]+", "");
        if (base.isEmpty()) base = "export";
        String ext = format.replaceAll("[^a-z0-9]", "");
        int rows = dataset.get("rows") instanceof List ? ((List<?>) dataset.get("rows")).size() : 0;
        int delivered = 0;
        for (String owner : owners) {
            byte[] salt = new byte[2];
            RANDOM.nextBytes(salt);
            String name = base + "-" + DOWNLOAD_STAMP.format(Instant.now()) + "-" + String.format("%02x%02x", salt[0], salt[1]) + "." + ext;
            java.nio.file.Files.write(dir.resolve(name), f.content);
            Map<String, Object> meta = new LinkedHashMap<>();
            meta.put("id", java.util.UUID.randomUUID().toString());
            meta.put("fileName", name);
            meta.put("fileType", ext);
            meta.put("recordCount", rows);
            meta.put("fileSize", f.content.length);
            meta.put("screen", base);
            meta.put("screenTitle", title);
            meta.put("owner", owner);
            meta.put("createdAt", Instant.now().toString());
            java.nio.file.Files.write(dir.resolve(name + ".meta.json"), mapper.writeValueAsBytes(meta));
            delivered++;
        }
        return delivered;
    }

    // ── portas do motor ──

    private BpmPorts buildPorts(boolean verbose) {
        BpmPorts p = new BpmPorts();
        p.verbose = verbose;
        p.reportExecutor = executor;
        p.log = new BpmPorts.Log() {
            public void info(String m) { log.info(m); }
            public void warn(String m) { log.warn(m); }
            public void error(String m) { log.error(m); }
            public void debug(String m) { log.debug(m); }
        };
        p.db = new BpmPorts.Db() {
            public String dialect() { return DIALECT; }
            public List<Map<String, Object>> query(String sql, List<Object> params) { return run(sql, params); }
        };
        p.models = new BpmPorts.Models() {
            public String tableOf(String id) { return models.get(id); }
            public boolean isKnownTable(String t) { return models.containsValue(t); }
        };
        p.http = this::httpRequest;
        // e-mail para "usuários e grupos do sistema": pessoas e perfis vêm das tabelas de usuários e grupos do app
        if (recipientsOn) {
            p.recipients = new BpmPorts.Recipients() {
                public String resolveSystem(JsonNode d) throws Exception { return BpmRecipients.emails(d, approvalAuth, p.db, p.log); }
                public List<Map<String, Object>> listUsers() { return BpmRecipients.listUsers(approvalAuth, p.db, p.log); }
                public List<String> resolveIds(JsonNode d) throws Exception { return downloadsOn ? downloadOwners(d, p) : List.of(); }
            };
            // ação "Download": o arquivo entra na Central de Downloads do app (pasta EXPORT_DIR, a mesma do frontend)
            if (downloadsOn) p.downloads = this::deliverDownload;
        }
        // "Aguardar aprovação": as tarefas moram no banco do app
        if (approvalsOn) {
            p.approvals = true;
            // "Só gravar após aprovar": aprovar grava a proposta pelo gravador da tabela (o mesmo caminho do controlador, sem os "Antes de...")
            p.writer = new BpmPorts.Writer() {
                public boolean needsOps() { return false; }
                public List<BpmPorts.Written> apply(String action, String table, String pk, Map<String, Object> proposal, List<Map<String, Object>> ops, String opsKind, BpmEngine.Actor actor) throws Exception {
                    // pedido retido COM os itens: o documento inteiro, como a tela mandou, numa transação; nenhum "Antes de..." roda
                    if ("document".equals(opsKind) && ops != null && !ops.isEmpty()) {
                        DocumentWriter d = documentWriter;
                        if (d == null) throw new IllegalStateException("Este app não grava documentos depois da aprovação.");
                        d.write(ops);
                        return new ArrayList<>(); // as próprias gravações disparam "Ao criar/editar"
                    }
                    HeldWriter w = heldWriters.get(table);
                    if (w == null) throw new IllegalStateException("A tabela " + table + " não tem gravação depois da aprovação neste app.");
                    List<BpmPorts.Written> out = new ArrayList<>();
                    out.add(w.write(action, pk, proposal == null ? new LinkedHashMap<>() : proposal));
                    return out;
                }
            };
        }
        // sem SMTP configurado o motor registra "e-mail não configurado" e o fluxo segue
        if (mail != null && !smtpHost.isEmpty()) p.mail = new BpmPorts.Mail() {
            public void send(String to, String subject, String body, String template) throws Exception {
                send(to, subject, body, template, null);
            }
            public boolean canAttach(String format) { return BpmAttachments.supports(format); }
            @SuppressWarnings("unchecked")
            public void send(String to, String subject, String body, String template, List<Map<String, Object>> attachments) throws Exception {
                MimeMessage msg = mail.createMimeMessage();
                boolean withFiles = attachments != null && !attachments.isEmpty();
                MimeMessageHelper h = new MimeMessageHelper(msg, withFiles, "UTF-8");
                String from = !mailFrom.isEmpty() ? mailFrom : smtpUser;
                if (!from.isEmpty()) h.setFrom(from);
                h.setTo(to.split("\\s*,\\s*"));
                h.setSubject(subject);
                h.setText(BpmEmailTemplates.wrap(template, body), true);
                if (withFiles) {
                    for (Map<String, Object> a : attachments) {
                        BpmAttachments.File f = BpmAttachments.build(String.valueOf(a.get("format")), String.valueOf(a.get("filename")), (Map<String, Object>) a.get("dataset"));
                        h.addAttachment(f.filename, new org.springframework.core.io.ByteArrayResource(f.content), f.contentType);
                    }
                }
                mail.send(msg);
            }
            public String fallbackTo() { return !mailFallback.isEmpty() ? mailFallback : smtpUser; }
        };
        this.mailPort = p.mail;
        p.runs = this::report;
        p.scheduler = (cron, fn) -> {
            if (!schedulerOn) return () -> { };
            int seq = schedSeq.incrementAndGet();
            // só uma instância executa cada disparo (trava na tabela mb_bpm_locks)
            ScheduledFuture<?> f = taskScheduler.schedule(() -> {
                String key = "sched#" + seq + ":" + cron + ":" + LocalDateTime.now(zone).truncatedTo(ChronoUnit.MINUTES);
                if (acquireLock(key)) fn.run();
            }, new CronTrigger("0 " + cron, zone));
            return () -> f.cancel(false);
        };
        return p;
    }

    /** $1/:1 viram "?" e os valores seguem a ordem em que os marcadores aparecem no texto. */
    static String toJdbc(String sql, List<Object> params, List<Object> out) {
        Matcher m = PLACEHOLDER.matcher(sql);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            out.add(params.get(Integer.parseInt(m.group(1)) - 1));
            m.appendReplacement(sb, "?");
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private List<Map<String, Object>> run(String sql, List<Object> params) {
        List<Object> args = new ArrayList<>();
        String jdbcSql = toJdbc(sql, params == null ? new ArrayList<>() : params, args);
        PreparedStatementSetter setter = ps -> {
            for (int i = 0; i < args.size(); i++) {
                Object v = args.get(i);
                if (v == null) ps.setNull(i + 1, Types.NULL);
                // PostgreSQL: texto sem tipo, para o servidor converter conforme a coluna (inteiro, data, uuid...), como o driver do Node faz
                else if (v instanceof String && "postgres".equals(DIALECT)) ps.setObject(i + 1, v, Types.OTHER);
                else ps.setObject(i + 1, v);
            }
        };
        if (jdbcSql.trim().regionMatches(true, 0, "SELECT", 0, 6)) {
            return jdbc.query(jdbcSql, setter, new ColumnMapRowMapper());
        }
        jdbc.update(jdbcSql, setter);
        return new ArrayList<>();
    }

    private int httpRequest(String method, String url, Map<String, String> headers, Object data, int timeoutMs) throws Exception {
        try {
            HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMillis(timeoutMs));
            boolean hasType = false;
            for (Map.Entry<String, String> e : headers.entrySet()) {
                b.header(e.getKey(), e.getValue());
                if (e.getKey().equalsIgnoreCase("content-type")) hasType = true;
            }
            HttpRequest.BodyPublisher body = HttpRequest.BodyPublishers.noBody();
            if (data != null) {
                if (data instanceof String) body = HttpRequest.BodyPublishers.ofString((String) data);
                else {
                    body = HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(data));
                    if (!hasType) b.header("Content-Type", "application/json");
                }
            }
            HttpClient client = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NORMAL).connectTimeout(Duration.ofMillis(timeoutMs)).build();
            HttpResponse<Void> res = client.send(b.method(method, body).build(), HttpResponse.BodyHandlers.discarding());
            if (res.statusCode() < 200 || res.statusCode() > 299) throw new BpmPorts.HttpException("HTTP " + res.statusCode(), res.statusCode());
            return res.statusCode();
        } catch (BpmPorts.HttpException e) {
            throw e;
        } catch (Exception e) {
            throw new BpmPorts.HttpException(e.getMessage() == null ? e.toString() : e.getMessage(), 0);
        }
    }

    // ── tabelas de apoio (criadas sozinhas) ──

    private void ensureTables() {
        if (tablesChecked) return;
        synchronized (this) {
            if (tablesChecked) return;
            // já existem (npm run db:setup / db/automacoes.sql / o DBA)? então não tenta criar: criar exige permissão que o usuário do app costuma não ter
            try {
                jdbc.queryForList("SELECT 1 FROM mb_bpm_runs WHERE 1 = 0");
                jdbc.queryForList("SELECT 1 FROM mb_bpm_locks WHERE 1 = 0");
            } catch (Exception missing) {
                for (String ddl : DDL) {
                    try {
                        jdbc.execute(ddl);
                    } catch (Exception e) {
                        String m = String.valueOf(e.getMessage());
                        if (m.contains("ORA-00955") || m.contains("already exists")) continue;
                        throw new IllegalStateException("Não foi possível criar as tabelas das automações (mb_bpm_runs e mb_bpm_locks): " + m
                            + ". Crie-as uma vez com o arquivo db/automacoes.sql, executado no banco por um usuário que possa criar tabelas.", e);
                    }
                }
            }
            tablesChecked = true;
        }
    }

    private boolean acquireLock(String name) {
        try {
            ensureTables();
            jdbc.update("INSERT INTO mb_bpm_locks (name) VALUES (?)", name);
            return true;
        } catch (Exception e) {
            return false; // outra instância já pegou o disparo (ou a tabela não existe)
        }
    }

    private void cleanup() {
        try {
            ensureTables();
            if ("oracle".equals(DIALECT)) {
                jdbc.update("DELETE FROM mb_bpm_runs WHERE started_at < SYSTIMESTAMP - NUMTODSINTERVAL(?, 'DAY')", retentionDays);
                jdbc.update("DELETE FROM mb_bpm_locks WHERE created_at < SYSTIMESTAMP - NUMTODSINTERVAL(1, 'DAY')");
            } else {
                jdbc.update("DELETE FROM mb_bpm_runs WHERE started_at < now() - make_interval(days => ?)", retentionDays);
                jdbc.update("DELETE FROM mb_bpm_locks WHERE created_at < now() - interval '1 day'");
            }
        } catch (Exception e) {
            log.error("[BPM] Limpeza do histórico falhou: {}", e.getMessage());
        }
    }

    @SuppressWarnings("unchecked")
    private void report(Map<String, Object> r) throws Exception {
        ensureTables();
        String details = mapper.writeValueAsString(r.get("details"));
        String err = r.get("error_message") == null ? null : String.valueOf(r.get("error_message"));
        String sql = "INSERT INTO mb_bpm_runs (workflow_id, workflow_name, status, trigger_source, started_at, finished_at, duration_ms, error_message, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, "
            + ("oracle".equals(DIALECT) ? "?" : "?::jsonb") + ")";
        jdbc.update(sql, r.get("workflow_id"), r.get("workflow_name"), r.get("status"), r.get("trigger_source"),
            Timestamp.from(Instant.parse(String.valueOf(r.get("started_at")))), Timestamp.from(Instant.parse(String.valueOf(r.get("finished_at")))),
            r.get("duration_ms"), err == null ? null : (err.length() > 2000 ? err.substring(0, 2000) : err), details);
        if (!"success".equals(r.get("status")) && !errorEmail.isEmpty() && mailPort != null) {
            try {
                mailPort.send(errorEmail, "Falha na automação: " + r.get("workflow_name"),
                    "O fluxo \"" + r.get("workflow_name") + "\" terminou com status " + r.get("status") + ".<br/>" + (err == null ? "" : err), "alert");
            } catch (Exception e) {
                log.error("[BPM] Não foi possível enviar o aviso de falha: {}", e.getMessage());
            }
        }
    }

    // ── quem agiu ──

    private BpmEngine.Actor actor() {
__ACTOR_BODY__
    }

    // ── API usada pelos controladores ──

    /** O usuário logado no app para as aprovações: o id é o da tabela de login (é o que o bloco guarda como aprovador); sem a tabela, vale o e-mail. */
    public BpmEngine.Actor actorOf(String email, String name, List<String> groups) {
        String id = email;
        String table = approvalAuth.get("db_table_name") == null ? null : String.valueOf(approvalAuth.get("db_table_name"));
        if (table != null && table.matches("^[A-Za-z_][A-Za-z0-9_]*$")) {
            try {
                String emailCol = approvalAuth.get("db_email_column") == null ? "email" : String.valueOf(approvalAuth.get("db_email_column"));
                String pk = (approvalAuth.get("users_pk_column") == null ? "id" : String.valueOf(approvalAuth.get("users_pk_column"))).toLowerCase();
                String sql = "oracle".equals(DIALECT)
                    ? "SELECT * FROM \"" + table + "\" WHERE \"" + emailCol + "\" = :1 FETCH FIRST 1 ROWS ONLY"
                    : "SELECT * FROM \"" + table + "\" WHERE \"" + emailCol + "\" = $1 LIMIT 1";
                List<Object> p = new ArrayList<>();
                p.add(email);
                List<Map<String, Object>> rows = run(sql, p);
                if (!rows.isEmpty()) {
                    for (Map.Entry<String, Object> e : rows.get(0).entrySet()) {
                        if (e.getKey().equalsIgnoreCase(pk) && e.getValue() != null) id = String.valueOf(e.getValue());
                    }
                }
            } catch (Exception e) { /* sem a tabela de usuários: vale o e-mail */ }
        }
        return new BpmEngine.Actor(id, email, name, groups);
    }

    /** Chamado pelo controlador da tabela ao subir: como gravar a alteração aprovada dela. */
    public void registerHeldWriter(String table, HeldWriter writer) {
        heldWriters.put(table, writer);
    }

    /** Chamado pelo DocumentController ao subir: como gravar o documento inteiro (mestre + itens) que a aprovação liberou. */
    public void registerDocumentWriter(DocumentWriter writer) {
        this.documentWriter = writer;
    }

    /** Roda `fn` sem nenhum "Antes de..." (o documento, com os itens, que o aprovador já decidiu). */
    public <T> T runSkipBefore(java.util.concurrent.Callable<T> fn) throws Exception {
        return engine.runSkipBefore(fn);
    }

    /** Estamos gravando um documento já aprovado? */
    public boolean isApplyingApproved() {
        return engine.isApplyingApproved();
    }

    /** O pedido do mestre ficou retido: guarda o documento inteiro (mestre + itens) na tarefa. */
    public void attachHeldOps(String taskId, List<Map<String, Object>> ops) throws Exception {
        engine.attachHeldOps(taskId, ops);
    }

    /** O registro `pk` da tabela `table` aguarda aprovação (com a trava ligada)? Devolve a mensagem de bloqueio ou null: trava os itens de um pedido pendente. */
    public String parentLockMessage(String table, Object pk) throws Exception {
        return engine.parentLockMessage(table, pk);
    }

    /** O gravador registrado da tabela (null se não houver): é o que a aprovação usa para gravar; os testes o chamam direto. */
    public HeldWriter heldWriterOf(String table) {
        return heldWriters.get(table);
    }

    /** Ações de aprovação (listar, decidir, cancelar, histórico). O ator vem SEMPRE do JWT, nunca do corpo do pedido. */
    public Map<String, Object> approvalOp(String action, Map<String, Object> data, BpmEngine.Actor actor) throws Exception {
        return engine.approvalOp(action, data, actor);
    }

    /** "Antes de criar/editar/excluir": pode bloquear (success=false, error=mensagem) ou mudar os dados. */
    public BpmEngine.SyncResult before(String table, String type, Map<String, Object> row, Map<String, Object> oldRow) {
        return engine.processSyncEvent(table, "BEFORE_" + type, row, oldRow, actor());
    }

    /** "Ao criar/editar/excluir": depois de gravar, sem atrasar nem derrubar a gravação. */
    public void after(String table, String type, Map<String, Object> row, Map<String, Object> oldRow) {
        BpmEngine.Actor a = actor(); // lido já, na própria requisição; o fluxo roda depois
        Runnable run = () -> executor.execute(() -> {
            try {
                engine.processEvent(table, type, row, oldRow, a);
            } catch (Exception e) {
                log.error("[BPM] Erro ao processar {}: {}", type, e.getMessage());
            }
        });
        // dentro de uma transação (o documento grava mestre + itens de uma vez): o fluxo só dispara DEPOIS do commit,
        // e não dispara se a transação for desfeita (nada de e-mail ou automação sobre um registro que não ficou gravado)
        if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()) {
            org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                    new org.springframework.transaction.support.TransactionSynchronization() {
                        @Override
                        public void afterCommit() { run.run(); }
                    });
        } else {
            run.run();
        }
    }

    /** O registro como está no banco agora (com o que o banco preencheu); sem achar, vale o `fallback`. */
    public Map<String, Object> reload(String table, String pkColumn, Object pk, Map<String, Object> fallback) {
        if (pkColumn == null || pk == null) return fallback;
        try {
            String sql = "oracle".equals(DIALECT)
                ? "SELECT * FROM \"" + table + "\" WHERE \"" + pkColumn + "\" = :1 FETCH FIRST 1 ROWS ONLY"
                : "SELECT * FROM \"" + table + "\" WHERE \"" + pkColumn + "\" = $1 LIMIT 1";
            List<Object> p = new ArrayList<>();
            p.add(pk instanceof Number ? pk : String.valueOf(pk));
            List<Map<String, Object>> rows = run(sql, p);
            return rows.isEmpty() ? fallback : rows.get(0);
        } catch (Exception e) {
            return fallback;
        }
    }

    /** Botão ligado a fluxos: cada fluxo roda com a tabela do próprio gatilho. */
    public List<BpmEngine.UserMessage> custom(List<String> workflowIds, Map<String, Object> row) {
        List<BpmEngine.UserMessage> out = new ArrayList<>();
        for (String id : workflowIds) {
            for (BpmEngine.Flow flow : flows) {
                if (!flow.id.equals(id)) continue;
                String table = "";
                for (JsonNode n : flow.data.path("nodes")) {
                    if ("trigger".equals(n.path("type").asText())) {
                        String t = models.get(n.path("data").path("triggerModelId").asText());
                        table = t == null ? "" : t;
                        break;
                    }
                }
                List<String> one = new ArrayList<>();
                one.add(id);
                out.addAll(engine.processCustomAction(one, table, row, actor()));
            }
        }
        return out;
    }

    public void webhook(String workflowId, Map<String, Object> data) {
        engine.processWebhook(workflowId, data);
    }

    /** O gatilho de webhook de entrada do fluxo (segredo guardado só como hash SHA-256). */
    public Map<String, String> findWebhook(String workflowId) {
        for (BpmEngine.Flow flow : flows) {
            if (!flow.id.equals(workflowId)) continue;
            for (JsonNode n : flow.data.path("nodes")) {
                if (!"trigger".equals(n.path("type").asText())) continue;
                JsonNode raw = n.path("data").path("triggerType");
                boolean hook = false;
                if (raw.isArray()) { for (JsonNode t : raw) if ("webhook".equalsIgnoreCase(t.asText())) hook = true; }
                else if ("webhook".equalsIgnoreCase(raw.asText())) hook = true;
                if (!hook) continue;
                Map<String, String> out = new LinkedHashMap<>();
                out.put("secretHash", n.path("data").path("triggerWebhookSecretHash").isTextual() ? n.path("data").path("triggerWebhookSecretHash").asText() : null);
                out.put("method", "GET".equalsIgnoreCase(n.path("data").path("triggerWebhookMethod").asText("POST")) ? "GET" : "POST");
                return out;
            }
        }
        return null;
    }
}
