import { AppAST, ModelNode, FieldNode, RouteNode, DbType } from '../ast'
import { accessStatements } from '../accessAdmin'
import { generateJavaSystemLogin } from './java-spring-login'
import { generateJavaFirstAdmin } from './java-spring-first-admin'
import { credentialColumns, cascadeDeleteStatements, cascadeSql, cascadeLinksFor, inUseMessage } from '../layers/actions'
import { generateJavaBpm, javaBpmHooked, javaBpmControllerParts, javaApprovalsEnabled } from './java-spring-bpm'
import { childLockLinks } from '../layers/components/document-batch'
import { generateJavaDocument } from './java-spring-document'
import { javaNeedsAccess, generateJavaAccess, generateJavaAccessTests, generateGuardedServiceClass, jwtFilterWithUser, auditColumnNames } from './java-spring-access'

/** Segredo aleatório de 256 bits, único por exportação: o app exportado nunca sai com uma chave igual à de outro projeto. */
export function randomJwtSecret(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  let bin = ''
  bytes.forEach(b => { bin += String.fromCharCode(b) })
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * java-spring-backend.ts — Gerador do backend Spring Boot 3.x (Módulos 5 + 8)
 *
 * Gera todos os arquivos prefixados com 'backend/':
 *   backend/pom.xml
 *   backend/src/main/resources/application.properties
 *   backend/src/main/java/{groupPath}/Application.java
 *   backend/src/main/java/{groupPath}/config/CorsConfig.java
 *   backend/src/main/java/{groupPath}/config/OpenApiConfig.java
 *   backend/src/main/java/{groupPath}/entities/{Model}.java
 *   backend/src/main/java/{groupPath}/repositories/{Model}Repository.java
 *   backend/src/main/java/{groupPath}/services/{Model}Service.java
 *   backend/src/main/java/{groupPath}/controllers/{Model}Controller.java
 *   backend/README.md
 */
export function generateSpringBootBackend(ast: AppAST, files: Map<string, string>, jwtSecret: string = randomJwtSecret()): void {
  const groupId = (ast.javaGroupId ?? 'com.app').toLowerCase()
  const groupPath = groupIdToPath(groupId)
  const basePkg = `backend/src/main/java/${groupPath}`

  // Índice de rotas por modelName e modelTable — lookup O(1) em todos os geradores
  const routeMap = new Map<string, RouteNode>()
  for (const route of ast.routes) {
    routeMap.set(route.modelName, route)
    routeMap.set(route.modelTable, route)
  }

  // 1. pom.xml
  files.set('backend/pom.xml', generatePomXml(ast))

  // 2. application.properties
  files.set('backend/src/main/resources/application.properties', generateApplicationProperties(ast, jwtSecret))
  // credenciais do desenvolvimento: arquivo local, fora do Git e da imagem Docker (application.properties só lê variáveis)
  files.set('backend/local.properties', generateLocalProperties(ast, jwtSecret))

  // 3. Application.java (main class)
  files.set(`${basePkg}/Application.java`, generateMainClass(ast, groupId))

  // 4. Config: CorsConfig + OpenApiConfig
  files.set(`${basePkg}/config/CorsConfig.java`, generateCorsConfig(ast, groupId))
  files.set(`${basePkg}/config/JacksonConfig.java`, generateJacksonConfig(groupId))
  if (ast.generateOpenApi !== false) files.set(`${basePkg}/config/OpenApiConfig.java`, generateOpenApiConfig(ast, groupId))

  // 5. Por modelo: Entity, Repository, Service, Controller + Specification
  for (const model of ast.models) {
    const route = routeMap.get(model.name) ?? routeMap.get(model.dbTable)

    // Se o modelo tem chave composta, gera a classe @Embeddable separada
    if (hasCompositePk(model)) {
      files.set(`${basePkg}/entities/${model.name}Id.java`, generateEmbeddableIdClass(model, groupId))
    }

    files.set(`${basePkg}/entities/${model.name}.java`, generateEntityClass(model, ast, groupId))
    files.set(`${basePkg}/repositories/${model.name}Repository.java`, generateRepositoryInterface(model, ast, groupId, route))
    files.set(`${basePkg}/services/${model.name}Service.java`, generateServiceClass(model, ast, groupId, route))
    // página e ordenação seguras: uma regra só para todos os serviços
    files.set(`${basePkg}/services/Paging.java`, javaPagingClass(groupId))
    files.set(`${basePkg}/controllers/${model.name}Controller.java`, generateControllerClass(model, ast, groupId, route))

    // Specification (pesquisa dinâmica) — gerada para todos os modelos
    files.set(`${basePkg}/specifications/${model.name}Spec.java`,
      generateSpecificationClass(model, ast, groupId, route))

    // Projeções (DTOs para Grid) — evita trafegar a entidade inteira
    if (route && route.gridFields && route.gridFields.length > 0) {
      files.set(`${basePkg}/dto/${model.name}ListView.java`,
        generateProjectionInterface(model, ast, groupId, route))
    }
  }

  // gravação do documento (mestre + itens + subitens) numa transação
  generateJavaDocument(ast, files, basePkg, groupId)

  // erro de validação do cadastro: 400 com a lista do que falta (e não o erro genérico do Spring)
  files.set(`${basePkg}/config/ValidationExceptionHandler.java`, validationHandlerJava(groupId))

  // 6. README
  if (ast.generateReadme !== false) files.set('backend/README.md', generateBackendReadme(ast))

  // 7. Eject Options Condicionais (JWT, Migrations, Testes, Dockerfile, docker-compose, .env.example)
  if (ast.jwtEnabled) generateJwtFiles(ast, files, basePkg, groupId)
  // login: a senha é conferida aqui (POST /api/system/login), o hash nunca sai da API
  generateJavaSystemLogin(ast, files, basePkg, groupId)
  // banco vazio: MB_ADMIN_EMAIL/MB_ADMIN_PASSWORD criam o primeiro administrador na primeira subida
  generateJavaFirstAdmin(ast, files, basePkg, groupId)
  // acesso por linha, tabela fechada e auditoria: o backend aplica as regras do usuário que vem no JWT
  if (javaNeedsAccess(ast)) {
    generateJavaAccess(ast, files, basePkg, groupId)
    if (ast.jwtEnabled) files.set(`${basePkg}/security/JwtFilter.java`, jwtFilterWithUser(groupId))
  }
  // .env.example antes das automações: elas acrescentam as próprias variáveis (SMTP, EXPORT_DIR...)
  if (ast.generateEnvExample) files.set('backend/.env.example', generateEnvExample(ast, jwtSecret))
  // automações (BPM): motor em Java, ligação ao Spring, retrato dos fluxos e ganchos nos controladores
  generateJavaBpm(ast, files, basePkg, groupId)
  if (ast.generateMigrations) generateMigrationFiles(ast, files)
  // com regras de acesso os serviços dependem do usuário da requisição: os testes de exemplo (que montam o serviço sem ele) não são gerados
  if ((ast.generateServiceTests || ast.generateControllerTests) && !javaNeedsAccess(ast)) generateTestFiles(ast, files, groupId)
  // com regras de acesso, o teste gerado confere as regras de cada tabela (sem Spring e sem banco)
  if ((ast.generateServiceTests || ast.generateControllerTests) && javaNeedsAccess(ast)) generateJavaAccessTests(ast, files, groupId)
  if (ast.generateDockerfile) files.set('backend/Dockerfile', generateBackendDockerfile(ast))
  if (ast.generateDockerCompose) files.set('docker-compose.yml', generateDockerCompose(ast))
}

// ─────────────────────────────────────────────────────────────────────────────
// Módulo 8 — Utilitários Java (Funções de Apoio)
// ─────────────────────────────────────────────────────────────────────────────

/** Converte snake_case para camelCase */
export function toCamelCase(str: string): string {
  // coluna em MAIÚSCULAS (Oracle: NOME_EMPRESA) vira nomeEmpresa, como no PostgreSQL; o nome no banco e no JSON não muda
  const s = /[a-z]/.test(str) ? str : str.toLowerCase()
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
}

/** Converte snake_case para PascalCase */
export function toPascalCaseJava(str: string): string {
  const camel = toCamelCase(str)
  return camel.charAt(0).toUpperCase() + camel.slice(1)
}

/** Mapeia o tipo da coluna (de qualquer banco, com ou sem precisão) para o tipo Java do atributo */
export function toJavaType(dataType: string): string {
  const t = (dataType ?? '').toLowerCase().trim().replace(/\(.*\)/, '').trim()
  const map: Record<string, string> = {
    varchar: 'String', text: 'String', char: 'String', character: 'String', 'character varying': 'String', bpchar: 'String',
    nvarchar: 'String', nchar: 'String', varchar2: 'String', nvarchar2: 'String', ntext: 'String', clob: 'String', nclob: 'String',
    longtext: 'String', mediumtext: 'String', tinytext: 'String', citext: 'String',
    integer: 'Integer', int4: 'Integer', int: 'Integer', smallint: 'Integer', int2: 'Integer', tinyint: 'Integer', mediumint: 'Integer',
    serial: 'Integer', serial4: 'Integer', smallserial: 'Integer',
    bigint: 'Long', int8: 'Long', bigserial: 'Long', serial8: 'Long',
    numeric: 'BigDecimal', decimal: 'BigDecimal', number: 'BigDecimal', money: 'BigDecimal', smallmoney: 'BigDecimal',
    'double precision': 'Double', double: 'Double', float: 'Double', float8: 'Double',
    float4: 'Float', real: 'Float',
    boolean: 'Boolean', bool: 'Boolean', bit: 'Boolean',
    date: 'LocalDate',
    timestamp: 'LocalDateTime', 'timestamp without time zone': 'LocalDateTime', datetime: 'LocalDateTime', datetime2: 'LocalDateTime', smalldatetime: 'LocalDateTime',
    timestamptz: 'OffsetDateTime', 'timestamp with time zone': 'OffsetDateTime', datetimeoffset: 'OffsetDateTime',
    uuid: 'UUID', uniqueidentifier: 'UUID', json: 'String', jsonb: 'String',
    bytea: 'byte[]',
  }
  return map[t] ?? 'String'
}

/** Expressão Java que converte um texto (variável `expr`) para o tipo Java dado. */
export function javaParseExpr(jt: string, expr: string): string {
  switch (jt) {
    case 'Integer': return `Integer.valueOf(${expr}.trim())`
    case 'Long': return `Long.valueOf(${expr}.trim())`
    case 'BigDecimal': return `new java.math.BigDecimal(${expr}.trim())`
    case 'Double': return `Double.valueOf(${expr}.trim())`
    case 'Float': return `Float.valueOf(${expr}.trim())`
    case 'Boolean': return `Boolean.valueOf(${expr}.trim())`
    case 'UUID': return `java.util.UUID.fromString(${expr}.trim())`
    case 'LocalDate': return `java.time.LocalDate.parse(${expr}.trim())`
    case 'LocalDateTime': return `java.time.LocalDateTime.parse(${expr}.trim())`
    case 'OffsetDateTime': return `java.time.OffsetDateTime.parse(${expr}.trim())`
    default: return expr
  }
}

/**
 * Normaliza tipos de banco para um canônico mínimo usado pelo gerador de Specification.
 * Funciona para Postgres, Oracle, MySQL e SQL Server.
 */
function canonicalDbType(rawType: string): string {
  const t = (rawType ?? '').toLowerCase().trim().replace(/\(.*\)/, '').trim()
  if (t === 'varchar' || t === 'nvarchar' || t === 'nvarchar2' || t === 'varchar2' ||
      t === 'character varying' || t === 'text' || t === 'ntext' ||
      t === 'clob' || t === 'nclob' || t === 'char' || t === 'nchar') return 'varchar'
  if (t === 'integer' || t === 'int' || t === 'int4' || t === 'bigint' ||
      t === 'int8' || t === 'serial' || t === 'bigserial' || t === 'smallint') return 'integer'
  if (t === 'numeric' || t === 'decimal' || t === 'number' ||
      t === 'double precision' || t === 'real' || t === 'float4' || t === 'float8') return 'numeric'
  if (t === 'boolean' || t === 'bool') return 'boolean'
  if (t === 'date') return 'date'
  if (t.startsWith('timestamp') || t === 'datetime' || t === 'datetime2') return 'timestamp'
  if (t === 'uuid' || t === 'uniqueidentifier') return 'uuid'
  return 'varchar'
}

/** Import da classe do tipo da chave primária quando ela não é do java.lang (UUID, BigDecimal): Repository, Service e Controller citam o tipo na assinatura. */
function pkImport(pkType: string): string {
  return pkType === 'UUID' ? 'import java.util.UUID;' : pkType === 'BigDecimal' ? 'import java.math.BigDecimal;' : ''
}

/** Resposta 400 amigável quando o corpo do cadastro não passa na validação (@Valid): { error, fields: [mensagens] }. */
function validationHandlerJava(groupId: string): string {
  return `package ${groupId}.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.beans.TypeMismatchException;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.web.ErrorResponse;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

/**
 * Erros da API no formato padrão (RFC 9457, ProblemDetail). O campo "message" repete o "detail" para o frontend.
 * Erro do banco nunca vai para quem chamou (o detalhe fica no log do servidor): a resposta só diz o que aconteceu.
 */
// por último: os tratadores específicos (ex.: o do acesso, 403) valem antes deste, que também pega "qualquer erro"
@RestControllerAdvice
@Order(Ordered.LOWEST_PRECEDENCE)
public class ValidationExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(ValidationExceptionHandler.class);

    private static ProblemDetail problem(HttpStatus status, String title, String detail) {
        ProblemDetail p = ProblemDetail.forStatusAndDetail(status, detail);
        p.setTitle(title);
        p.setProperty("message", detail);
        return p;
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ProblemDetail validation(MethodArgumentNotValidException ex) {
        List<String> messages = ex.getBindingResult().getFieldErrors().stream()
                .map(e -> e.getDefaultMessage() != null ? e.getDefaultMessage() : e.getField() + " inválido")
                .distinct().toList();
        ProblemDetail p = problem(HttpStatus.BAD_REQUEST, "Dados inválidos", "Dados inválidos: " + String.join("; ", messages));
        p.setProperty("fields", messages);
        return p;
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ProblemDetail unreadable(HttpMessageNotReadableException ex) {
        return problem(HttpStatus.BAD_REQUEST, "Corpo inválido", "O corpo do pedido não é um JSON válido para este cadastro.");
    }

    /** Chave repetida, registro em uso por outro (chave estrangeira), campo obrigatório no banco. */
    @ExceptionHandler(DataIntegrityViolationException.class)
    public ProblemDetail integrity(DataIntegrityViolationException ex) {
        log.warn("Integridade do banco: {}", ex.getMostSpecificCause().getMessage());
        return problem(HttpStatus.CONFLICT, "Conflito com os dados existentes",
                "Não foi possível gravar: o registro está em uso, repete um valor que deve ser único ou falta um campo obrigatório.");
    }

    @ExceptionHandler(TypeMismatchException.class)
    public ProblemDetail typeMismatch(TypeMismatchException ex) {
        return problem(HttpStatus.BAD_REQUEST, "Parâmetro inválido", "Valor inválido para " + (ex.getPropertyName() != null ? ex.getPropertyName() : "o parâmetro") + ".");
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ProblemDetail status(ResponseStatusException ex) {
        HttpStatus s = HttpStatus.resolve(ex.getStatusCode().value());
        return problem(s != null ? s : HttpStatus.BAD_REQUEST, s != null ? s.getReasonPhrase() : "Erro", ex.getReason() != null ? ex.getReason() : "Pedido recusado.");
    }

    /** Qualquer outro erro: 500 com mensagem genérica; o detalhe (SQL, pilha) só no log. */
    @ExceptionHandler(Exception.class)
    public ProblemDetail unexpected(Exception ex) {
        // erros do próprio Spring (rota inexistente, método não permitido...) já trazem o status certo
        if (ex instanceof ErrorResponse er) {
            ProblemDetail p = er.getBody();
            p.setProperty("message", p.getDetail());
            return p;
        }
        log.error("Erro não tratado na API", ex);
        return problem(HttpStatus.INTERNAL_SERVER_ERROR, "Erro interno", "Não foi possível concluir a operação. Tente de novo ou fale com o administrador.");
    }
}
`
}

/** Retorna os imports Java necessários dado o conjunto de tipos usados */
function getJavaImports(types: Set<string>): string[] {
  const importMap: Record<string, string> = {
    BigDecimal: 'java.math.BigDecimal',
    LocalDate: 'java.time.LocalDate',
    LocalDateTime: 'java.time.LocalDateTime',
    OffsetDateTime: 'java.time.OffsetDateTime',
    UUID: 'java.util.UUID',
    List: 'java.util.List',
    ArrayList: 'java.util.ArrayList',
    JsonIgnore: 'com.fasterxml.jackson.annotation.JsonIgnore',
    JdbcTypeCode: 'org.hibernate.annotations.JdbcTypeCode',
    SqlTypes: 'org.hibernate.type.SqlTypes',
    Float: '',  // java.lang — não precisa importar
    Double: '', // java.lang — não precisa importar
  }
  return [...types]
    .flatMap(t => importMap[t] ? [`import ${importMap[t]};`] : [])
    .filter(Boolean)
}

/** Converte groupId (ex: 'com.app') para caminho de pasta (ex: 'com/app') */
function groupIdToPath(groupId: string): string {
  return groupId.replace(/\./g, '/')
}

/** Retorna todos os campos marcados como PK (sem ponto) */
export function getPkFields(model: ModelNode) {
  return model.fields.filter(f => f.isPrimary && !f.dbColumn.includes('.'))
}

/** Detecta se o modelo possui chave composta (mais de 1 PK real) */
export function hasCompositePk(model: ModelNode): boolean {
  return getPkFields(model).length > 1
}

/** Campo que a entidade usa como @Id (sem PK declarada, o primeiro campo da tabela assume o papel, como na entidade) */
export function getEffectivePkField(model: ModelNode) {
  const pk = model.fields.find(f => f.isPrimary && !f.dbColumn.includes('.'))
  return pk ?? model.fields.find(f => !f.dbColumn.includes('.'))
}

/** Determina o tipo Java da PK de um modelo */
export function getPkJavaType(model: ModelNode): string {
  if (hasCompositePk(model)) return `${model.name}Id`
  const pkField = getEffectivePkField(model)
  if (!pkField) return 'Long'
  return toJavaType(pkField.dataType)
}

/** Determina o nome camelCase do campo PK */
function getPkFieldName(model: ModelNode): string {
  const pkField = getEffectivePkField(model)
  return pkField ? toCamelCase(pkField.dbColumn) : 'id'
}

/** O @Id é gerado pelo banco (identity)? Só para chaves numéricas. */
function isGeneratedPk(jt: string): boolean {
  return jt === 'Integer' || jt === 'Long' || jt === 'BigDecimal'
}

/**
 * Chave UUID (ou texto com valor padrão no banco, como SYS_GUID()): a entidade gera o UUID ao gravar. Sem isso o Hibernate recusa o cadastro
 * ("Identifier of entity must be manually assigned before calling persist()"), porque as telas não enviam o id (o banco é quem o cria).
 * Texto sem valor padrão é chave de negócio (ex.: sigla): continua sendo informada por quem cadastra.
 */
function isUuidGeneratedPk(field: FieldNode, jt: string): boolean {
  return jt === 'UUID' || (jt === 'String' && field.hasDefault === true)
}

/** Nome da propriedade da relação (@ManyToOne) de uma coluna FK: cliente_id -> cliente */
function relationPropName(camelName: string): string {
  const base = camelName.endsWith('Id') ? camelName.slice(0, -2) : camelName
  return base && base !== camelName ? base : camelName + 'Ref'
}

/** Sanitiza nome de tabela para uso em @RequestMapping (hífens → underscores) */
function sanitizeTableForMapping(table: string): string {
  return table.replace(/-/g, '_')
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.2 — pom.xml
// ─────────────────────────────────────────────────────────────────────────────

function generatePomXml(ast: AppAST): string {
  const groupId = (ast.javaGroupId ?? 'com.app').toLowerCase()
  const artifactId = ast.javaArtifactId ?? `${ast.projectSlug}-backend`
  const javaVersion = ast.javaVersion ?? 21

  const dbDriver = (() => {
    switch (ast.dbStack) {
      case 'postgres':
      case 'supabase': // supabase É postgres
        return `
    <dependency>
      <groupId>org.postgresql</groupId>
      <artifactId>postgresql</artifactId>
      <scope>runtime</scope>
    </dependency>`
      case 'mysql':
        return `
    <dependency>
      <groupId>com.mysql</groupId>
      <artifactId>mysql-connector-j</artifactId>
      <scope>runtime</scope>
    </dependency>`
      case 'sqlserver':
        return `
    <dependency>
      <groupId>com.microsoft.sqlserver</groupId>
      <artifactId>mssql-jdbc</artifactId>
      <scope>runtime</scope>
    </dependency>`
      case 'oracle':
        return `
    <dependency>
      <groupId>com.oracle.database.jdbc</groupId>
      <artifactId>ojdbc11</artifactId>
      <scope>runtime</scope>
    </dependency>`
      default:
        return ''
    }
  })()

  const jwtDeps = ast.jwtEnabled ? `
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-security</artifactId>
    </dependency>
    <dependency>
      <groupId>io.jsonwebtoken</groupId>
      <artifactId>jjwt-api</artifactId>
      <version>0.13.0</version>
    </dependency>
    <dependency>
      <groupId>io.jsonwebtoken</groupId>
      <artifactId>jjwt-impl</artifactId>
      <version>0.13.0</version>
      <scope>runtime</scope>
    </dependency>
    <dependency>
      <groupId>io.jsonwebtoken</groupId>
      <artifactId>jjwt-jackson</artifactId>
      <version>0.13.0</version>
      <scope>runtime</scope>
    </dependency>` : ''

  // Flyway 10: cada banco tem o seu módulo (sem ele a subida falha com "Unsupported Database")
  const flywayDbModule = (() => {
    switch (ast.dbStack) {
      case 'mysql': return 'flyway-mysql'
      case 'sqlserver': return 'flyway-sqlserver'
      case 'oracle': return 'flyway-database-oracle'
      default: return 'flyway-database-postgresql'
    }
  })()
  const flywayDep = (ast.generateMigrations && ast.migrationEngine !== 'liquibase') ? `
    <dependency>
      <groupId>org.flywaydb</groupId>
      <artifactId>flyway-core</artifactId>
    </dependency>
    <dependency>
      <groupId>org.flywaydb</groupId>
      <artifactId>${flywayDbModule}</artifactId>
    </dependency>` : ''

  const liquibaseDep = (ast.generateMigrations && ast.migrationEngine === 'liquibase') ? `
    <dependency>
      <groupId>org.liquibase</groupId>
      <artifactId>liquibase-core</artifactId>
    </dependency>` : ''

  return `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">
  <modelVersion>4.0.0</modelVersion>

  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.5.16</version>
    <relativePath/>
  </parent>

  <groupId>${groupId}</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>1.0.0</version>
  <name>${ast.projectName} Backend</name>
  <description>API REST do ${xmlText(ast.projectName)}</description>

  <properties>
    <java.version>${javaVersion}</java.version>
  </properties>

  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-data-jpa</artifactId>
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-validation</artifactId>
    </dependency>
${ast.generateOpenApi === false ? '' : `    <dependency>
      <groupId>org.springdoc</groupId>
      <artifactId>springdoc-openapi-starter-webmvc-ui</artifactId>
      <version>2.8.17</version>
    </dependency>
`}    <dependency>
      <groupId>org.projectlombok</groupId>
      <artifactId>lombok</artifactId>
      <optional>true</optional>
    </dependency>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-devtools</artifactId>
      <scope>runtime</scope>
      <optional>true</optional>
    </dependency>${dbDriver}${jwtDeps}${flywayDep}${liquibaseDep}
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-test</artifactId>
      <scope>test</scope>
    </dependency>
  </dependencies>

  <build>
    <plugins>
      <plugin>
        <groupId>org.springframework.boot</groupId>
        <artifactId>spring-boot-maven-plugin</artifactId>
        <configuration>
          <excludes>
            <exclude>
              <groupId>org.projectlombok</groupId>
              <artifactId>lombok</artifactId>
            </exclude>
          </excludes>
        </configuration>
      </plugin>
      <plugin>
        <groupId>org.apache.maven.plugins</groupId>
        <artifactId>maven-compiler-plugin</artifactId>
        <configuration>
          <annotationProcessorPaths>
            <path>
              <groupId>org.projectlombok</groupId>
              <artifactId>lombok</artifactId>
              <version>\${lombok.version}</version>
            </path>
          </annotationProcessorPaths>
        </configuration>
      </plugin>
    </plugins>
  </build>
</project>
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.3 — application.properties
// ─────────────────────────────────────────────────────────────────────────────

/** Monta a URL JDBC e as credenciais a partir da conexão escolhida (URL no formato postgresql://u:s@host:porta/banco, jdbc:..., ou o texto "Server=...;Database=..." do SQL Server). */
function buildDatasource(ast: AppAST): { jdbcUrl: string; username: string; password: string } {
  const dbConn = ast.dbConnectionString
  if (!dbConn) return { jdbcUrl: '', username: '', password: '' }
  const dec = (v: string) => { try { return decodeURIComponent(v) } catch { return v } }
  const stack = ast.dbStack

  // SQL Server em texto de conexão: Server=host,1433;Database=db;User Id=u;Password=p
  if (/^\s*Server=/i.test(dbConn)) {
    const kv = Object.fromEntries(dbConn.split(';').map(p => p.trim()).filter(Boolean).map(p => { const i = p.indexOf('='); return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim()] }))
    const [host, port] = String(kv['server'] || 'localhost').split(',')
    return {
      jdbcUrl: `jdbc:sqlserver://${host}:${port || '1433'};databaseName=${kv['database'] || ''};encrypt=true;trustServerCertificate=true`,
      username: kv['user id'] || kv['uid'] || '',
      password: kv['password'] || kv['pwd'] || '',
    }
  }

  try {
    const uriStr = dbConn.startsWith('jdbc:') ? dbConn.substring(5) : dbConn
    // Garante que tenha protocolo para o URL parser funcionar (ex: postgresql://)
    const uri = new URL(uriStr.includes('://') ? uriStr : `postgresql://${uriStr}`)
    const host = uri.hostname
    const portStr = uri.port ? `:${uri.port}` : ''
    const dbName = uri.pathname
    const db = dbName.replace(/^\//, '')
    const username = dec(uri.username)
    const password = dec(uri.password)

    let jdbcUrl: string
    switch (stack) {
      case 'postgres': jdbcUrl = `jdbc:postgresql://${host}${portStr}${dbName}${uri.search}`; break
      case 'supabase': jdbcUrl = `jdbc:postgresql://${host}${portStr}${dbName}${uri.search || '?sslmode=require'}`; break
      case 'mysql': jdbcUrl = `jdbc:mysql://${host}${portStr}${dbName}?useSSL=false&allowPublicKeyRetrieval=true`; break
      case 'sqlserver': jdbcUrl = `jdbc:sqlserver://${host}${portStr};databaseName=${db};encrypt=true;trustServerCertificate=true`; break
      case 'oracle': jdbcUrl = `jdbc:oracle:thin:@//${host}${portStr}${dbName}`; break
      default: jdbcUrl = `jdbc:postgresql://${host}${portStr}${dbName}`
    }
    return { jdbcUrl, username, password }
  } catch {
    // Fallback: texto que o parser não entendeu (ex.: já no formato host:porta/banco)
    const dbStr = dbConn.startsWith('jdbc:') ? dbConn.substring(5) : dbConn
    const urls: Record<string, string> = {
      postgres: `jdbc:postgresql://${dbStr}`,
      supabase: `jdbc:postgresql://${dbStr}?sslmode=require`,
      mysql: `jdbc:mysql://${dbStr}?useSSL=false&allowPublicKeyRetrieval=true`,
      sqlserver: `jdbc:sqlserver://${dbStr}`,
      oracle: `jdbc:oracle:thin:@//${dbStr}`,
    }
    return { jdbcUrl: urls[stack] ?? `jdbc:postgresql://${dbStr}`, username: '', password: '' }
  }
}

/** Valor seguro para uma linha de .properties (barra invertida e quebra de linha têm significado). */
function propValue(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/\r?\n/g, '')
}

/** backend/local.properties: banco e chave JWT do desenvolvimento (fora do Git; em produção valem as variáveis de ambiente). */
function generateLocalProperties(ast: AppAST, jwtSecret: string): string {
  const { jdbcUrl, username, password } = buildDatasource(ast)
  return [
    '# ARQUIVO GERADO pelo MetaBuilder — segredos do DESENVOLVIMENTO. Não vai para o Git (.gitignore) nem para a imagem Docker (.dockerignore).',
    '# Em produção use as variáveis de ambiente SPRING_DATASOURCE_URL, SPRING_DATASOURCE_USERNAME, SPRING_DATASOURCE_PASSWORD e JWT_SECRET.',
    jdbcUrl ? `spring.datasource.url=${propValue(jdbcUrl)}` : '# spring.datasource.url=jdbc:postgresql://localhost:5432/nome_do_banco',
    username ? `spring.datasource.username=${propValue(username)}` : '# spring.datasource.username=PREENCHER',
    password ? `spring.datasource.password=${propValue(password)}` : '# spring.datasource.password=PREENCHER',
    ...(ast.jwtEnabled ? [`jwt.secret=${jwtSecret}`] : []),
    '',
  ].join('\n')
}

function generateApplicationProperties(ast: AppAST, jwtSecret: string): string {
  const port = ast.javaPort ?? 8080
  const javaVersion = ast.javaVersion ?? 21
  const { jdbcUrl, username, password } = buildDatasource(ast)

  // credenciais FORA do arquivo versionado: em produção vêm das variáveis de ambiente; no desenvolvimento, de backend/local.properties
  // (gerado com os dados do projeto e ignorado pelo Git). Este arquivo só diz de onde vêm.
  const datasourceLines = jdbcUrl
    ? [
        `spring.datasource.url=\${SPRING_DATASOURCE_URL:}`,
        `spring.datasource.username=\${SPRING_DATASOURCE_USERNAME:}`,
        `spring.datasource.password=\${SPRING_DATASOURCE_PASSWORD:}`,
      ]
    : [
        `# PREENCHER: configure a URL JDBC do banco de dados`,
        `# spring.datasource.url=jdbc:postgresql://localhost:5432/nome_do_banco`,
        `# spring.datasource.username=usuario`,
        `# spring.datasource.password=senha`,
      ]

  const driverClass = (() => {
    switch (ast.dbStack) {
      case 'postgres':
      case 'supabase': return 'org.postgresql.Driver'
      case 'mysql': return 'com.mysql.cj.jdbc.Driver'
      case 'sqlserver': return 'com.microsoft.sqlserver.jdbc.SQLServerDriver'
      case 'oracle': return 'oracle.jdbc.OracleDriver'
      default: return 'org.postgresql.Driver'
    }
  })()

  const lines: string[] = [
    `# ── Segredos ──`,
    `# Banco e JWT_SECRET nunca ficam neste arquivo (ele vai para o Git). Em produção: variáveis de ambiente (veja .env.example).`,
    `# No desenvolvimento: local.properties, na pasta backend/ (gerado pela exportação, fora do Git; ele vale por cima deste arquivo).`,
    `spring.config.import=optional:file:./local.properties`,
    ``,
    `# ── Servidor ──`,
    `server.port=${port}`,
    ``,
    `# ── Datasource ──`,
    ...datasourceLines,
    `spring.datasource.driver-class-name=${driverClass}`,
    ``,
    `# ── JPA / Hibernate ──`,
    `# O esquema do banco é o que já existe (o MetaBuilder não o recria): sem validação na subida, para um detalhe de tipo não impedir o app de iniciar.`,
    `spring.jpa.hibernate.ddl-auto=none`,
    `spring.jpa.show-sql=false`,
    `spring.jpa.properties.hibernate.format_sql=false`,
    `spring.jpa.properties.hibernate.highlight_sql=false`,
    ``,
    `# ── Spring Data Web Pageable (DTO serialization) ──`,
    `spring.data.web.pageable.page-serialization-mode=via-dto`,
    ``,
    `# ── Logging SQL & Connection Pool ──`,
    `# SQL no log só quando pedido: LOGGING_LEVEL_ORG_HIBERNATE_SQL=DEBUG no ambiente (e ...ORM_JDBC_BIND=TRACE para os valores; podem aparecer dados sensíveis).`,
    `logging.level.org.hibernate.SQL=WARN`,
    `logging.level.com.zaxxer.hikari=INFO`,
    ``,
    `# ── CORS ──`,
    `app.cors.allowed-origins=http://localhost:3000`,
    ``,
    `# ── Jackson JSON Serialization (snake_case) ──`,
    `spring.jackson.property-naming-strategy=SNAKE_CASE`,
    `spring.jackson.serialization.fail-on-empty-beans=false`,
    ``,
    ...(ast.generateOpenApi === false ? [] : [
      `# ── OpenAPI / Swagger ──`,
      `springdoc.api-docs.path=/api-docs`,
      `springdoc.swagger-ui.path=/swagger-ui.html`,
      `# Documentação desligada por padrão: ligue em desenvolvimento com SWAGGER_ENABLED=true (em produção ela mostraria toda a API a quem não está logado).`,
      `springdoc.api-docs.enabled=\${SWAGGER_ENABLED:false}`,
      `springdoc.swagger-ui.enabled=\${SWAGGER_ENABLED:false}`,
    ]),
  ]

  // Virtual Threads (Project Loom) — Java 21
  if (javaVersion === 21) {
    lines.push(``)
    lines.push(`# ── Virtual Threads (Project Loom — Java 21) ──`)
    lines.push(`spring.threads.virtual.enabled=true`)
  }

  if (ast.jwtEnabled) {
    lines.push(
      ``,
      `# ── JWT Security ──`,
      `# A chave gerada para ESTE projeto fica em local.properties (desenvolvimento) e em frontend/.env.local: o frontend assina com ela cada chamada à API.`,
      `# Em produção defina a variável de ambiente JWT_SECRET nos dois lados. Sem chave, o backend não sobe.`,
      `jwt.secret=\${JWT_SECRET:}`,
      `jwt.expiration-ms=\${JWT_EXPIRATION_MS:86400000}`
    )
  }

  // com Flyway as tabelas de acesso vão na migração V2 (spring.sql.init junto com o Flyway impedia instalar num banco vazio)
  if (ast.accessAdmin && !(ast.generateMigrations && ast.migrationEngine !== 'liquibase')) {
    lines.push(
      ``,
      `# ── Tabelas de acesso (gestão de acesso) ──`,
      `# Ao subir, cria as tabelas de acesso que faltarem e grava os dados do projeto que ainda não estão lá (não altera dados existentes).`,
      `# Se o usuário do banco não puder criar tabelas, o erro só é registrado no log: rode db/access-control.sql (na raiz) com um administrador. Para desligar, troque always por never.`,
      `spring.sql.init.mode=always`,
      `spring.sql.init.schema-locations=classpath:db/access-control.sql`,
      `spring.sql.init.continue-on-error=true`
    )
  }

  if (ast.generateMigrations && ast.migrationEngine !== 'liquibase') {
    lines.push(
      ``,
      `# ── Flyway Migrations ──`,
      `spring.flyway.enabled=true`,
      `spring.flyway.locations=classpath:db/migration`,
      `spring.flyway.baseline-on-migrate=true`
    )
  }

  if (ast.generateMigrations && ast.migrationEngine === 'liquibase') {
    lines.push(
      ``,
      `# ── Liquibase Migrations ──`,
      `spring.liquibase.enabled=true`,
      `spring.liquibase.change-log=classpath:db/changelog/db.changelog-master.yaml`
    )
  }

  return lines.join('\n') + '\n'
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.4 — Application.java
// ─────────────────────────────────────────────────────────────────────────────

function generateMainClass(ast: AppAST, groupId: string): string {
  return `package ${groupId};

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class Application {
    public static void main(String[] args) {
        SpringApplication.run(Application.class, args);
    }
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.9 — CorsConfig.java
// ─────────────────────────────────────────────────────────────────────────────

/**
 * JacksonConfig.java (data e hora tolerantes). Os formulários mandam a data como "2026-10-25" (campo de data) ou "2026-10-25T10:30" (data e hora,
 * sem segundos nem fuso) mesmo para colunas timestamp: o Jackson, por padrão, só aceita o formato completo com fuso e recusava o cadastro.
 * Aqui o dia sozinho vale como meia-noite e a hora sem fuso usa o fuso do servidor.
 */
function generateJacksonConfig(groupId: string): string {
  return `package ${groupId}.config;

import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationContext;
import com.fasterxml.jackson.databind.JsonDeserializer;
import com.fasterxml.jackson.databind.module.SimpleModule;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;

@Configuration
public class JacksonConfig {

    @Bean
    public SimpleModule lenientDateTimeModule() {
        SimpleModule module = new SimpleModule("LenientDateTime");
        module.addDeserializer(OffsetDateTime.class, new JsonDeserializer<OffsetDateTime>() {
            @Override
            public OffsetDateTime deserialize(JsonParser p, DeserializationContext ctxt) throws IOException {
                String s = p.getValueAsString();
                if (s == null || s.isBlank()) return null;
                s = s.trim();
                try { return OffsetDateTime.parse(s); } catch (DateTimeParseException ignored) { }
                return parseLocal(s, ctxt).atZone(ZoneId.systemDefault()).toOffsetDateTime();
            }
        });
        module.addDeserializer(LocalDateTime.class, new JsonDeserializer<LocalDateTime>() {
            @Override
            public LocalDateTime deserialize(JsonParser p, DeserializationContext ctxt) throws IOException {
                String s = p.getValueAsString();
                if (s == null || s.isBlank()) return null;
                s = s.trim();
                try { return OffsetDateTime.parse(s).atZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime(); } catch (DateTimeParseException ignored) { }
                return parseLocal(s, ctxt);
            }
        });
        return module;
    }

    /** "2026-10-25T10:30[:00]", "2026-10-25 10:30" ou só "2026-10-25" (meia-noite). */
    private static LocalDateTime parseLocal(String s, DeserializationContext ctxt) throws IOException {
        String t = s.replace(' ', 'T');
        try { return LocalDateTime.parse(t); } catch (DateTimeParseException ignored) { }
        try { return LocalDate.parse(t).atStartOfDay(); } catch (DateTimeParseException e) {
            ctxt.reportInputMismatch(LocalDateTime.class, "Data/hora inválida: %s", s);
            return null;
        }
    }
}
`
}

function generateCorsConfig(ast: AppAST, groupId: string): string {
  return `package ${groupId}.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.List;

@Configuration
public class CorsConfig {

    @Value("\${app.cors.allowed-origins}")
    private String allowedOrigins;

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOrigins(List.of(allowedOrigins.split(",")));
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of("*"));
        config.setAllowCredentials(true);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", config);
        return source;
    }
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.10 — OpenApiConfig.java
// ─────────────────────────────────────────────────────────────────────────────

function generateOpenApiConfig(ast: AppAST, groupId: string): string {
  return `package ${groupId}.config;

import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class OpenApiConfig {

    @Bean
    public OpenAPI openAPI() {
        return new OpenAPI()
            .info(new Info()
                .title("${ast.projectName} API")
                .description(${JSON.stringify("API REST do " + String(ast.projectName || ""))})
                .version("1.0.0"));
    }
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.5 — Entity.java
// ─────────────────────────────────────────────────────────────────────────────


function resolveFieldRelation(field: FieldNode, ast: AppAST): { targetModel: string, targetTable: string } | null {
  // a relação só vira @ManyToOne se o modelo de destino também está no backend (senão a classe não existiria) e tem chave simples
  const resolve = (modelName: string, table: string) => {
    const t = table.toLowerCase()
    const m = ast.models.find(x => (modelName && x.name === modelName) || (t && x.dbTable.toLowerCase() === t))
    return m && !hasCompositePk(m) ? { targetModel: m.name, targetTable: m.dbTable } : null
  }

  const rel = field.config?.relation || field.relation
  if (rel) {
    const targetTbl = ('targetTable' in rel ? (rel.targetTable || '') : '')
    const targetModelName = rel.targetModel || ''
    return resolve(targetModelName, targetTbl)
  }

  if (field.isPrimary) return null

  // Fallback: tenta deduzir FK pelo nome (ex: cliente_id -> clientes)
  const col = field.dbColumn.toLowerCase()
  if (col.endsWith('_id') || col.startsWith('id_')) {
    const base = col.endsWith('_id') ? col.slice(0, -3) : col.slice(3)
    const candidates = [base, `${base}s`]
    for (const cand of candidates) {
      const match = ast.models.find(m => (m.dbTable.toLowerCase() === cand || m.name.toLowerCase() === cand) && !hasCompositePk(m))
      if (match) return { targetModel: match.name, targetTable: match.dbTable }
    }
  }
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.5b — {Model}Id.java (@Embeddable para chaves compostas)
// ─────────────────────────────────────────────────────────────────────────────

function generateEmbeddableIdClass(model: ModelNode, groupId: string): string {
  const pkFields = getPkFields(model)
  const javaTypes = new Set<string>()
  const fieldLines: string[] = []
  const parseLines: string[] = []

  pkFields.forEach((field, i) => {
    const jt = toJavaType(field.dataType)
    const camel = toCamelCase(field.dbColumn)
    javaTypes.add(jt)
    fieldLines.push(`    @Column(name = "${field.dbColumn}")`)
    fieldLines.push(`    @JsonProperty("${field.dbColumn}")`)
    fieldLines.push(`    private ${jt} ${camel};`)
    fieldLines.push(``)
    parseLines.push(`        id.set${camel.charAt(0).toUpperCase() + camel.slice(1)}(${javaParseExpr(jt, `p[${i}]`)});`)
  })

  const imports = [
    `import jakarta.persistence.*;`,
    `import lombok.Data;`,
    `import lombok.EqualsAndHashCode;`,
    `import com.fasterxml.jackson.annotation.JsonProperty;`,
    ...getJavaImports(javaTypes),
  ].join('\n')

  return `package ${groupId}.entities;

${imports}

import java.io.Serializable;

@Embeddable
@Data
@EqualsAndHashCode
public class ${model.name}Id implements Serializable {

${fieldLines.join('\n')}
    /** Lê a chave composta de um texto com os valores separados por vírgula, na ordem: ${pkFields.map(f => f.dbColumn).join(', ')} */
    public static ${model.name}Id parse(String raw) {
        String[] p = raw.split(",", -1);
        if (p.length != ${pkFields.length}) {
            throw new IllegalArgumentException("Chave composta inválida: informe ${pkFields.length} valores separados por vírgula (${pkFields.map(f => f.dbColumn).join(', ')}).");
        }
        ${model.name}Id id = new ${model.name}Id();
${parseLines.join('\n')}
        return id;
    }
}
`
}

function generateEntityClass(model: ModelNode, ast: AppAST, groupId: string): string {
  const javaTypes = new Set<string>()

  // Filtrar campos virtuais (JOIN — contêm ponto)
  const entityFields = model.fields.filter(f => !f.dbColumn.includes('.'))
  const pkFieldNames = new Set(getPkFields(model).map(f => f.dbColumn))
  const isComposite = hasCompositePk(model)
  const usedProps = new Set(entityFields.map(f => toCamelCase(f.dbColumn)))

  const secrets = new Set(credentialColumns(ast, model).map(c => c.toLowerCase()))
  const fieldLines: string[] = []
  const isJson = (f: FieldNode) => ['json', 'jsonb'].includes(f.dataType.toLowerCase().trim())

  // coluna comum (inclui a coluna da chave estrangeira: o JSON e a gravação usam o valor, ex.: cliente_id)
  const columnLines = (field: FieldNode, jt: string, camelName: string, isId = false): string[] => {
    const out: string[] = []
    if (isId) {
      out.push(`    @Id`)
      if (isGeneratedPk(jt)) out.push(`    @GeneratedValue(strategy = GenerationType.IDENTITY)`)
      else if (isUuidGeneratedPk(field, jt)) out.push(`    @GeneratedValue(strategy = GenerationType.UUID)`)
    }
    if (isJson(field)) {
      out.push(`    @JdbcTypeCode(SqlTypes.JSON)`)
      javaTypes.add('JdbcTypeCode')
      javaTypes.add('SqlTypes')
    }
    // coluna da senha da tabela de login: pode ser GRAVADA (cadastro/troca) mas nunca aparece na resposta da API
    const jsonProp = secrets.has(field.dbColumn.toLowerCase())
      ? `    @JsonProperty(value = "${field.dbColumn}", access = JsonProperty.Access.WRITE_ONLY)`
      : `    @JsonProperty("${field.dbColumn}")`
    // coluna obrigatória no banco (NOT NULL, sem padrão): o cadastro (@Valid) volta 400 com a mensagem, em vez de estourar erro do banco
    if (field.notNull && !isId) out.push(`    @jakarta.validation.constraints.NotNull(message = "${field.dbColumn.replace(/"/g, '')} é obrigatório")`)
    // a senha também não aparece em log (o toString do @Data) nem entra na comparação de entidades
    if (secrets.has(field.dbColumn.toLowerCase())) out.push(`    @lombok.ToString.Exclude`, `    @lombok.EqualsAndHashCode.Exclude`)
    out.push(`    @Column(name = "${field.dbColumn}")`, jsonProp, `    private ${jt} ${camelName};`)
    return out
  }

  // relação @ManyToOne SOMENTE LEITURA e fora do JSON: serve para consultas/joins; quem grava é a coluna acima
  const relationLines = (field: FieldNode, rel: { targetModel: string; targetTable: string }, camelName: string): string[] => {
    let prop = relationPropName(camelName)
    if (usedProps.has(prop)) prop += 'Rel'
    javaTypes.add('JsonIgnore')
    return [
      `    @ManyToOne(fetch = FetchType.LAZY)`,
      `    @JoinColumn(name = "${field.dbColumn}", insertable = false, updatable = false)`,
      `    @JsonIgnore`,
      `    @lombok.ToString.Exclude`,
      `    @lombok.EqualsAndHashCode.Exclude`,
      `    private ${rel.targetModel} ${prop};`,
    ]
  }

  // ── Chave COMPOSTA: usar @EmbeddedId ──────────────────────────────────────
  if (isComposite) {
    const idClassName = `${model.name}Id`
    // @JsonUnwrapped: no JSON as colunas da chave aparecem soltas (pedido_id, produto_id), como nas outras tabelas
    fieldLines.push(`    @EmbeddedId`)
    fieldLines.push(`    @com.fasterxml.jackson.annotation.JsonUnwrapped`)
    fieldLines.push(`    private ${idClassName} id;`)
    fieldLines.push(``)

    for (const field of entityFields) {
      const camelName = toCamelCase(field.dbColumn)
      const rel = resolveFieldRelation(field, ast)
      if (pkFieldNames.has(field.dbColumn)) {
        // coluna da chave que também é FK: o valor já está no id; só a relação (leitura)
        if (rel) { fieldLines.push(...relationLines(field, rel, camelName)); fieldLines.push(``) }
        continue
      }
      const jt = toJavaType(field.dataType)
      javaTypes.add(jt)
      fieldLines.push(...columnLines(field, jt, camelName))
      fieldLines.push(``)
      if (rel) { fieldLines.push(...relationLines(field, rel, camelName)); fieldLines.push(``) }
    }

  // ── Chave SIMPLES (ou sem PK): o primeiro campo assume o papel de @Id ────
  } else {
    const idField = getEffectivePkField(model)
    for (const field of entityFields) {
      const jt = toJavaType(field.dataType)
      javaTypes.add(jt)
      const camelName = toCamelCase(field.dbColumn)
      const rel = resolveFieldRelation(field, ast)
      fieldLines.push(...columnLines(field, jt, camelName, field === idField))
      fieldLines.push(``)
      if (rel) { fieldLines.push(...relationLines(field, rel, camelName)); fieldLines.push(``) }
    }
  }

  const idClassImport = isComposite ? `import ${groupId}.entities.${model.name}Id;` : ''

  const imports = [
    `import jakarta.persistence.*;`,
    `import lombok.Data;`,
    `import com.fasterxml.jackson.annotation.JsonProperty;`,
    `import com.fasterxml.jackson.annotation.JsonIgnoreProperties;`,
    idClassImport,
    ...getJavaImports(javaTypes),
  ].filter(Boolean).join('\n')

  return `package ${groupId}.entities;

${imports}

@Entity
@Table(name = "${model.dbTable}")
@Data
@JsonIgnoreProperties(ignoreUnknown = true)
public class ${model.name} {

${fieldLines.join('\n')}
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers para Relacionamentos Mestre-Detalhe e Ações Customizadas
// ─────────────────────────────────────────────────────────────────────────────

export interface IncomingFkDef {
  fkField: string
  fkCamel: string
  fkJavaType: string
}

/** Sufixo do método derivado findBy<Coluna>: as colunas da chave composta ficam dentro do id embutido (findByIdPedidoId) */
function fkMethodSuffix(model: ModelNode, fkColumn: string): string {
  const pascal = toPascalCaseJava(toCamelCase(fkColumn))
  return hasCompositePk(model) && getPkFields(model).some(f => f.dbColumn === fkColumn) ? 'Id' + pascal : pascal
}

export function getIncomingFks(model: ModelNode, ast: AppAST): IncomingFkDef[] {
  const fks = new Map<string, IncomingFkDef>()
  for (const route of ast.routes) {
    for (const tab of route.relationTabs || []) {
      if (tab.relatedTable === model.dbTable) {
        if (!tab.foreignKey.includes('.')) {
          const fkFieldNode = model.fields.find(f => f.dbColumn === tab.foreignKey)
          const fkJavaType = fkFieldNode ? toJavaType(fkFieldNode.dataType) : 'UUID'
          const fkCamel = fkMethodSuffix(model, tab.foreignKey)
          fks.set(tab.foreignKey, { fkField: tab.foreignKey, fkCamel, fkJavaType })
        }
      }
    }
    for (const slot of route.customSlots || []) {
      if (slot.targetModelTable === model.dbTable && slot.foreignKey) {
        if (!slot.foreignKey.includes('.')) {
          const fkFieldNode = model.fields.find(f => f.dbColumn === slot.foreignKey)
          const fkJavaType = fkFieldNode ? toJavaType(fkFieldNode.dataType) : 'UUID'
          const fkCamel = fkMethodSuffix(model, slot.foreignKey)
          fks.set(slot.foreignKey, { fkField: slot.foreignKey, fkCamel, fkJavaType })
        }
      }
    }
    for (const btn of route.buttons || []) {
      if (btn.triggerType === 'usecase' && btn.usecaseSelectedFields && btn.usecaseSelectedFields.length > 0) {
        const targetRoute = ast.routes.find(r => r.viewSlug === btn.usecaseSlug)
        if (targetRoute && targetRoute.modelTable === model.dbTable) {
          for (const mapping of btn.usecaseSelectedFields) {
            if (typeof mapping !== 'string' && mapping.target) {
              const fkField = mapping.target
              if (!fkField.includes('.')) {
                const fkFieldNode = model.fields.find(f => f.dbColumn === fkField)
                const fkJavaType = fkFieldNode ? toJavaType(fkFieldNode.dataType) : 'UUID'
                const fkCamel = fkMethodSuffix(model, fkField)
                fks.set(fkField, { fkField, fkCamel, fkJavaType })
              }
            }
          }
        }
      }
    }
  }
  // a consulta derivada findBy<Coluna> só existe se a tabela tem essa coluna
  return Array.from(fks.values()).filter(fk => model.fields.some(f => f.dbColumn === fk.fkField && !f.dbColumn.includes('.')))
}

interface OutgoingSubResourceDef {
  childTable: string
  childModelName: string
  fkField: string
  fkCamel: string
  urlSegment: string
}

function getOutgoingSubResources(route: RouteNode): OutgoingSubResourceDef[] {
  const defs = new Map<string, OutgoingSubResourceDef>()
  for (const tab of route.relationTabs || []) {
    if (!tab.foreignKey.includes('.')) {
      const fkCamel = toPascalCaseJava(toCamelCase(tab.foreignKey))
      const urlSegment = tab.relatedTable.replace(/_/g, '-')
      defs.set(urlSegment, {
        childTable: tab.relatedTable,
        childModelName: tab.relatedModelName,
        fkField: tab.foreignKey,
        fkCamel,
        urlSegment
      })
    }
  }
  for (const slot of route.customSlots || []) {
    if (!slot.foreignKey || !slot.targetModelName) continue
    if (!slot.foreignKey.includes('.')) {
      const fkCamel = toPascalCaseJava(toCamelCase(slot.foreignKey))
      const childTable = slot.targetModelTable ?? ''
      const urlSegment = (childTable || slot.useCaseSlug).replace(/_/g, '-')
      defs.set(urlSegment, {
        childTable,
        childModelName: slot.targetModelName,
        fkField: slot.foreignKey,
        fkCamel,
        urlSegment
      })
    }
  }
  return Array.from(defs.values())
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.6 — Repository.java
// ─────────────────────────────────────────────────────────────────────────────

function generateRepositoryInterface(model: ModelNode, ast: AppAST, groupId: string, route?: RouteNode): string {
  const pkType = getPkJavaType(model)
  const incomingFks = getIncomingFks(model, ast)

  const isComposite = hasCompositePk(model)
  const imports = [
    `import ${groupId}.entities.${model.name};`,
    isComposite ? `import ${groupId}.entities.${model.name}Id;` : ``,
    (route && route.gridFields && route.gridFields.length > 0) ? `import ${groupId}.dto.${model.name}ListView;` : ``,
    `import org.springframework.data.domain.Page;`,
    `import org.springframework.data.domain.Pageable;`,
    `import org.springframework.data.jpa.repository.JpaRepository;`,
    `import org.springframework.data.jpa.repository.JpaSpecificationExecutor;`,
    `import org.springframework.stereotype.Repository;`,
    `import java.util.List;`,
    (!isComposite ? pkImport(pkType) : ``)
  ].filter(Boolean).join('\n')

  const extendsClause = `JpaRepository<${model.name}, ${pkType}>, JpaSpecificationExecutor<${model.name}>`

  // Consulta por chave estrangeira. O Spring Data lê "_" no nome do método como separador de propriedade: findByCLIENTE_ID procura a propriedade CLIENTE
  // (no Oracle as colunas ficam em MAIÚSCULAS com "_") e o backend nem sobe. Nesses casos a consulta é escrita à mão (@Query) sobre a propriedade da coluna.
  const precisaQuery = (fk: { fkCamel: string }) => fk.fkCamel.includes('_')
  const finders = incomingFks.map(fk => precisaQuery(fk)
    ? `    @Query("select e from ${model.name} e where e.${toCamelCase(fk.fkField)} = :id")\n    Page<${model.name}> findBy${fk.fkCamel}(@Param("id") ${fk.fkJavaType} id, Pageable pageable);`
    : `    Page<${model.name}> findBy${fk.fkCamel}(${fk.fkJavaType} id, Pageable pageable);`).join('\n')
  const importsQuery = incomingFks.some(precisaQuery) ? '\nimport org.springframework.data.jpa.repository.Query;\nimport org.springframework.data.repository.query.Param;' : ''

  return `package ${groupId}.repositories;

${imports}${importsQuery}

@Repository
public interface ${model.name}Repository extends ${extendsClause} {
    Page<${model.name}> findAll(Pageable pageable);
${(route && route.gridFields && route.gridFields.length > 0) ? `    Page<${model.name}ListView> findAllProjectedBy(Pageable pageable);` : ''}
${finders}
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.7 — Service.java
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Exclusão em cascata: antes de excluir o registro, apaga as linhas filhas que apontam para ele (como o app Node faz). Sem isso o banco recusa
 * excluir, por exemplo, um cliente que já tem pedidos. Só para chave simples; devolve o texto Java a colocar no método delete (ou vazio).
 */
export function javaCascadeDelete(model: ModelNode, ast: AppAST): { fieldCode: string; imports: string[]; bodyCode: string } {
  const vazio = { fieldCode: '', imports: [] as string[], bodyCode: '' }
  if (hasCompositePk(model)) return vazio
  // desce também pelos itens e subitens (pedido -> itens -> subitens), até 3 níveis, as mais fundas primeiro
  // "Em cascata" marcado no botão Excluir: apaga junto o que aponta para o registro; sem a opção, recusa a exclusão (409) enquanto houver linhas
  const cascata = cascadeDeleteStatements(model, ast.models, 3, cascadeLinksFor(ast, model))
  // gestão de acesso: excluir um grupo apaga as permissões e os vínculos dele; excluir um usuário apaga os vínculos (na mesma transação,
  // então o frontend faz uma chamada só e nada fica pela metade). Comparação como texto: a coluna das permissões é texto e a chave pode ser número
  const a = ast.accessAdmin
  const bareOf = (t: unknown) => String(t || '').split('.').pop()!.toLowerCase()
  const textType = ast.dbStack === 'mysql' ? 'CHAR(64)' : 'VARCHAR(64)'
  const sameText = (col: string) => `CAST(${col} AS ${textType}) = CAST(:id AS ${textType})`
  const accessCleanups: string[] = []
  if (a) {
    const t = bareOf(model.dbTable)
    if (t === bareOf(a.groups.table)) {
      accessCleanups.push(`DELETE FROM ${a.perms.table} WHERE ${sameText(a.perms.roleCol)}`)
      if (a.link.kind === 'table') accessCleanups.push(`DELETE FROM ${a.link.table} WHERE ${sameText(a.link.roleCol)}`)
    }
    if (t === bareOf(a.usersTable) && a.link.kind === 'table') accessCleanups.push(`DELETE FROM ${a.link.table} WHERE ${sameText(a.link.userCol)}`)
  }
  if (cascata.length === 0 && accessCleanups.length === 0) return vazio
  const q = ast.dbStack === 'mysql' ? '`' : '\\"'
  // coluna de auditoria (criado_por/atualizado_por): o registro fica, só a referência ao usuário excluído é anulada
  const checks = cascata.filter(c => c.block).map(c => `        if (em.createNativeQuery("${cascadeSql(c, q, q, ':id')}").setParameter("id", id).setMaxResults(1).getResultList().size() > 0)\n            throw new ResponseStatusException(HttpStatus.CONFLICT, ${JSON.stringify(inUseMessage(c.table))});`)
  const stmts = [...checks, ...cascata.filter(c => !c.block).map(c => `        em.createNativeQuery("${cascadeSql(c, q, q, ':id')}").setParameter("id", id).executeUpdate();`),
    ...accessCleanups.map(sql => `        em.createNativeQuery(${JSON.stringify(sql)}).setParameter("id", id).executeUpdate();`)]
  return {
    fieldCode: '    @PersistenceContext\n    private EntityManager em;\n',
    imports: ['import jakarta.persistence.EntityManager;', 'import jakarta.persistence.PersistenceContext;', 'import org.springframework.transaction.annotation.Transactional;', ...(checks.length ? ['import org.springframework.http.HttpStatus;', 'import org.springframework.web.server.ResponseStatusException;'] : [])],
    bodyCode: '        // recusa se outra tabela usa o registro; com "Em cascata", exclui antes o que aponta para ele (como o app Node)\n' + stmts.join('\n') + '\n',
  }
}

/** Página e ordenação seguras para o serviço: tamanho máximo e "sort" só por coluna conhecida (nunca a senha da tabela de login). */
export function javaPageHelper(ast: AppAST, model: ModelNode): string {
  // ordenação: só propriedades da entidade (nunca a senha); o nome pode vir como coluna do banco ou como propriedade Java
  const svcSecrets = new Set(credentialColumns(ast, model).map(c => c.toLowerCase()))
  const svcComposite = hasCompositePk(model)
  const svcPk = new Set(getPkFields(model).map(f => f.dbColumn))
  const sortMap = new Map<string, string>()
  for (const f of model.fields) {
    if (f.dbColumn.includes('.') || svcSecrets.has(f.dbColumn.toLowerCase())) continue
    const prop = (svcComposite && svcPk.has(f.dbColumn) ? 'id.' : '') + toCamelCase(f.dbColumn)
    sortMap.set(f.dbColumn, prop)
    sortMap.set(prop, prop)
  }
  const sortEntries = Array.from(sortMap.entries()).map(([k, v]) => `Map.entry("${k}", "${v}")`).join(', ')
  return `    /** Propriedades aceitas em "sort": só colunas da tabela (nunca um nome qualquer vindo do navegador, nem a senha). */
    private static final Map<String, String> SORTABLE = Map.ofEntries(${sortEntries});

    private static Pageable pageOf(int page, int size, String sort) {
        return Paging.of(page, size, sort, SORTABLE);
    }
`
}

function generateServiceClass(model: ModelNode, ast: AppAST, groupId: string, route?: RouteNode): string {
  const pageHelper = javaPageHelper(ast, model)
  if (javaNeedsAccess(ast)) return generateGuardedServiceClass(model, ast, groupId, route)
  const pkType = getPkJavaType(model)
  const isComposite = hasCompositePk(model)
  const incomingFks = getIncomingFks(model, ast)
  const cascade = javaCascadeDelete(model, ast)

  const imports = [
    `import ${groupId}.entities.${model.name};`,
    isComposite ? `import ${groupId}.entities.${model.name}Id;` : ``,
    `import ${groupId}.repositories.${model.name}Repository;`,
    (route && route.gridFields && route.gridFields.length > 0) ? `import ${groupId}.dto.${model.name}ListView;` : ``,
    `import ${groupId}.specifications.${model.name}Spec;`,
    `import lombok.RequiredArgsConstructor;`,
    `import org.springframework.data.domain.*;`,
    `import org.springframework.stereotype.Service;`,
    `import java.util.*;`,
    (!isComposite ? pkImport(pkType) : ``),
    `import org.springframework.transaction.annotation.Transactional;`,
    ...cascade.imports
  ].filter(Boolean).filter((l, i, a) => a.indexOf(l) === i).join('\n')

  return `package ${groupId}.services;

${imports}

// leituras em transação só de leitura; cadastro, edição e exclusão gravam em uma transação (tudo ou nada)
@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class ${model.name}Service {

    private final ${model.name}Repository repository;
${cascade.fieldCode}
${pageHelper}
    public Page<${model.name}> findAll(int page, int size, String sort) {
        return repository.findAll(pageOf(page, size, sort));
    }

    public Page<${model.name}> search(Map<String, String> params, int page, int size, String sort) {
        Pageable pageable = pageOf(page, size, sort);
        return repository.findAll(${model.name}Spec.fromParams(params), pageable);
    }

${(route && route.gridFields && route.gridFields.length > 0) ? `
    public Page<${model.name}ListView> findAllProjected(int page, int size, String sort) {
        return repository.findAllProjectedBy(pageOf(page, size, sort));
    }
` : ''}
${incomingFks.map(fk => `
    public Page<${model.name}> findBy${fk.fkCamel}(${fk.fkJavaType} id, int page, int size, String sort) {
        return repository.findBy${fk.fkCamel}(id, pageOf(page, size, sort));
    }
`).join('')}
    public Optional<${model.name}> findById(${pkType} id) {
        return repository.findById(id);
    }

    @Transactional
    public ${model.name} save(${model.name} entity) {
        return repository.save(entity);
    }

    @Transactional
    public void delete(${pkType} id) {
${cascade.bodyCode}        repository.deleteById(id);
    }

    public Map<String, Object> getAnalyticsSummary() {
        Map<String, Object> summary = new HashMap<>();
        summary.put("totalRecords", repository.count());
        return summary;
    }
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.8 — Controller.java
// ─────────────────────────────────────────────────────────────────────────────

function generateControllerClass(model: ModelNode, ast: AppAST, groupId: string, route?: RouteNode): string {
  const pkType = getPkJavaType(model)
  const isComposite = hasCompositePk(model)
  const mapping = sanitizeTableForMapping(model.dbTable)
  const incomingFks = getIncomingFks(model, ast)
  // sub-recursos só quando a tabela filha tem a coluna da chave estrangeira (senão o método do serviço da filha não existiria)
  const outgoingSubResources = (route ? getOutgoingSubResources(route) : []).filter(out =>
    ast.models.find(m => m.name === out.childModelName)?.fields.some(f => f.dbColumn === out.fkField && !f.dbColumn.includes('.')))
  // chave composta chega na URL como texto "valor1,valor2" (na ordem das colunas da chave)
  const pathType = isComposite ? 'String' : pkType
  const keyExpr = isComposite ? `${model.name}Id.parse(id)` : 'id'
  const pkColumns = (isComposite ? getPkFields(model) : [getEffectivePkField(model)]).filter(Boolean).map(f => (f as FieldNode).dbColumn)
  // automações (BPM): só as tabelas que algum fluxo escuta ganham os ganchos
  const bpmParts = javaBpmHooked(ast, model) ? javaBpmControllerParts(groupId, model, pkColumns) : null
  // itens de um registro com aprovação: enquanto o pai aguarda (trava ligada), criar/editar/excluir o item direto pela API também é recusado
  const lockLink = javaApprovalsEnabled(ast) ? childLockLinks(ast)[String(model.dbTable || '').split('.').pop()!.toLowerCase()] : undefined
  const childModelOf = (out: OutgoingSubResourceDef) => ast.models.find(m => m.name === out.childModelName)
  const childFkType = (out: OutgoingSubResourceDef) => {
    const f = ast.models.find(m => m.name === out.childModelName)?.fields.find(x => x.dbColumn === out.fkField)
    return f ? toJavaType(f.dataType) : 'String'
  }

  const extraImports = new Set<string>()
  for (const out of outgoingSubResources) {
    extraImports.add(`import ${groupId}.entities.${out.childModelName};`)
    extraImports.add(`import ${groupId}.services.${out.childModelName}Service;`)
  }

  const imports = [
    `import ${groupId}.entities.${model.name};`,
    isComposite ? `import ${groupId}.entities.${model.name}Id;` : ``,
    `import ${groupId}.services.${model.name}Service;`,
    (route && route.gridFields && route.gridFields.length > 0) ? `import ${groupId}.dto.${model.name}ListView;` : ``,
    ...Array.from(extraImports),
    `import com.fasterxml.jackson.databind.JsonNode;`,
    `import com.fasterxml.jackson.databind.ObjectMapper;`,
    `import com.fasterxml.jackson.databind.node.ObjectNode;`,
    `import jakarta.validation.Valid;`,
    `import lombok.RequiredArgsConstructor;`,
    `import org.springframework.data.domain.Page;`,
    `import org.springframework.http.ResponseEntity;`,
    `import org.springframework.web.bind.annotation.*;`,
    `import java.util.HashMap;`,
    `import java.util.Map;`,
    (!isComposite ? pkImport(pkType) : ``),
    ...(bpmParts ? bpmParts.imports : []),
    ...(lockLink ? ['import com.fasterxml.jackson.core.type.TypeReference;', 'import java.util.LinkedHashMap;'] : [])
  ].filter(Boolean).filter((l, i, a) => a.indexOf(l) === i).join('\n')

  const searchEndpoint = `
    @GetMapping("/search")
    public ResponseEntity<Page<${model.name}>> search(
            @RequestParam Map<String, String> params,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size,
            @RequestParam(required = false) String sort) {
        Map<String, String> filters = new HashMap<>(params);
        filters.remove("page");
        filters.remove("size");
        filters.remove("sort");
        return ResponseEntity.ok(service.search(filters, page, size, sort));
    }
`

  const incomingEndpoints = incomingFks.map(fk => `
    @GetMapping("/by-${fk.fkField.replace(/_/g, '-')}/{id}")
    public ResponseEntity<Page<${model.name}>> findBy${fk.fkCamel}(
            @PathVariable ${fk.fkJavaType} id,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size,
            @RequestParam(required = false) String sort) {
        return ResponseEntity.ok(service.findBy${fk.fkCamel}(id, page, size, sort));
    }
`).join('')

  const outgoingEndpoints = outgoingSubResources.map(out => `
    @GetMapping("/{id}/${out.urlSegment}")
    public ResponseEntity<Page<${out.childModelName}>> get${out.childModelName}By${toPascalCaseJava(toCamelCase(model.dbTable))}(
            @PathVariable String id,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size,
            @RequestParam(required = false) String sort) {
        return ResponseEntity.ok(${toCamelCase(out.childModelName)}Service.findBy${fkMethodSuffix(childModelOf(out)!, out.fkField)}(${javaParseExpr(childFkType(out), 'id')}, page, size, sort));
    }
`).join('')

  // permissões da tabela (Dados & Schemas): criar / editar / excluir desligados no projeto valem também na API
  const deny = (text: string) => `        return ResponseEntity.status(403).body(Map.of("message", "${text}"));\n`
  const createGuard = model.canCreate === false ? deny('Esta tabela não permite criar registros.') : ''
  const updateGuard = model.canUpdate === false ? deny('Esta tabela não permite editar registros.') : ''
  const deleteGuard = model.canDelete === false ? deny('Esta tabela não permite excluir registros.') : ''

  // POST cria: o save() do Spring Data trata entidade com id preenchido como EXISTENTE (merge) e sobrescreveria o registro de quem tem esse id.
  // Chave gerada pelo banco (identity/UUID): o id vindo do cliente é descartado. Chave informada por quem cadastra (sigla, composta): se já existe, 409.
  const createPrelude = createGuard ? '' : (() => {
    if (isComposite) {
      return `        if (entity.getId() != null && service.findById(entity.getId()).isPresent()) return ResponseEntity.status(409).body(Map.of("message", "Já existe um registro com essa chave."));\n`
    }
    const pkField = getEffectivePkField(model)
    if (!pkField) return ''
    const pascal = toPascalCaseJava(getPkFieldName(model))
    const jt = toJavaType(pkField.dataType)
    if (isGeneratedPk(jt) || isUuidGeneratedPk(pkField, jt)) return `        entity.set${pascal}(null);\n`
    return `        if (entity.get${pascal}() != null && service.findById(entity.get${pascal}()).isPresent()) return ResponseEntity.status(409).body(Map.of("message", "Já existe um registro com essa chave."));\n`
  })()
  const createBody = createGuard || (bpmParts ? createPrelude + bpmParts.createBody : createPrelude + `        return ResponseEntity.status(201).body(service.save(entity));\n`)
  const guarded = javaNeedsAccess(ast)
  // "só gravar após aprovar": a chave chega como texto (a tarefa guarda a chave do registro como texto)
  const keyOfPk = isComposite ? `${model.name}Id.parse(pk)` : javaParseExpr(pkType, 'pk')
  // colunas de auditoria: quem/quando é do servidor, o que a tela mandar nelas é descartado
  const auditCols = auditColumnNames(model)
  const updateBody = updateGuard || (bpmParts ? bpmParts.updateBody([...pkColumns, ...(guarded ? auditCols : [])], keyExpr, guarded) : `        if (!body.isObject()) return ResponseEntity.badRequest().body(Map.of("message", "Corpo inválido: esperado um objeto JSON."));
        var existing = service.findById(${keyExpr});
        if (existing.isEmpty()) return ResponseEntity.notFound().build();
        // atualização parcial: só as colunas enviadas mudam (o resto do registro é mantido); a chave vem sempre da URL
        ObjectNode patch = ((ObjectNode) body).deepCopy();
${[...pkColumns, ...(guarded ? auditCols : [])].map(c => `        patch.remove("${c}");`).join('\n')}
        mapper.readerForUpdating(existing.get()).readValue(patch);
        return ResponseEntity.ok(service.${guarded ? 'update' : 'save'}(existing.get()));
`)
  // a senha só muda pela gestão de acesso (chamada interna): editar o registro pela API com o usuário final nunca a troca
  const secretRemovals = guarded ? credentialColumns(ast, model).map(c => '        if (!' + groupId + '.access.CurrentUser.isSystem()) patch.remove("' + c + '");\n').join('') : ''
  const updateBodyFinal = secretRemovals ? updateBody.replace('        ObjectNode patch = ((ObjectNode) body).deepCopy();\n', (m) => m + secretRemovals) : updateBody
  // com regras: só apaga o que o usuário enxerga (fora do acesso, é como se não existisse)
  const deleteBody = deleteGuard || (bpmParts ? bpmParts.deleteBody(keyExpr, guarded) : `${guarded ? `        if (service.findById(${keyExpr}).isEmpty()) return ResponseEntity.notFound().build();\n` : ''}        service.delete(${keyExpr});
        return ResponseEntity.noContent().build();
`)

  const idType = isComposite ? `${model.name}Id` : pkType
  const lockCheck = (entityExpr: string, idExpr: string) => lockLink ? `        { String lockMsg = parentLock(${entityExpr}, ${idExpr}); if (lockMsg != null) return ResponseEntity.status(409).body(Map.of("message", lockMsg)); }\n` : ''
  const lockHelper = lockLink ? `
    // itens de um registro que aguarda aprovação (trava ligada): o servidor não os grava nem exclui, nem pelo documento nem direto por aqui
    private static final String[][] PARENT_LOCKS = { ${lockLink.links.map(l => `{ ${JSON.stringify(l.fk)}, ${JSON.stringify(l.parent)} }`).join(', ')} };
${bpmParts ? '' : `    private final ${groupId}.bpm.BpmService bpm;\n`}
    /** O pai do item (o que chegou e o que está no banco) aguarda aprovação? Devolve a mensagem de bloqueio ou null. */
    private String parentLock(Object incoming, ${idType} id) throws Exception {
        if (bpm.isApplyingApproved()) return null;
        List<Map<String, Object>> rows = new java.util.ArrayList<>();
        if (incoming != null) rows.add(mapper.convertValue(incoming, new TypeReference<LinkedHashMap<String, Object>>() { }));
        if (id != null) service.findById(id).ifPresent(e -> rows.add(mapper.convertValue(e, new TypeReference<LinkedHashMap<String, Object>>() { })));
        for (String[] p : PARENT_LOCKS) {
            for (Map<String, Object> row : rows) {
                Object parentId = null;
                for (Map.Entry<String, Object> e : row.entrySet()) if (e.getKey().equalsIgnoreCase(p[0])) parentId = e.getValue();
                String msg = bpm.parentLockMessage(p[1], parentId);
                if (msg != null) return msg;
            }
        }
        return null;
    }
` : ''
  const lockedCreate = lockLink && !createGuard ? lockCheck('entity', 'null') + createBody : createBody
  const lockedUpdate = lockLink && !updateGuard ? lockCheck('body', keyExpr) + updateBodyFinal : updateBodyFinal
  const lockedDelete = lockLink && !deleteGuard ? lockCheck('null', keyExpr) + deleteBody : deleteBody

  return `package ${groupId}.controllers;

${imports}${lockLink ? '\nimport java.util.List;' : ''}

@RestController
@RequestMapping("/api/${mapping}")
@RequiredArgsConstructor
@CrossOrigin(origins = "\${app.cors.allowed-origins}")
public class ${model.name}Controller {

    private final ${model.name}Service service;
    private final ObjectMapper mapper;
${outgoingSubResources.map(out => `    private final ${out.childModelName}Service ${toCamelCase(out.childModelName)}Service;`).join('\n')}
${bpmParts ? bpmParts.field + '\n' : ''}${bpmParts ? bpmParts.helpers : ''}${lockHelper}${bpmParts ? bpmParts.heldWriter({ keyOfPk, patchRemovals: [...pkColumns, ...(guarded ? auditCols : [])], guarded, canCreate: model.canCreate !== false, canUpdate: model.canUpdate !== false, canDelete: model.canDelete !== false }) : ''}
    @GetMapping
    public ResponseEntity<Page<${model.name}>> list(
            @RequestParam Map<String, String> allParams,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size,
            @RequestParam(required = false) String sort) {
        Map<String, String> filters = new HashMap<>(allParams);
        filters.remove("page");
        filters.remove("size");
        filters.remove("sort");
        if (!filters.isEmpty()) {
            return ResponseEntity.ok(service.search(filters, page, size, sort));
        }
        return ResponseEntity.ok(service.findAll(page, size, sort));
    }

${(route && route.gridFields && route.gridFields.length > 0) ? `
    @GetMapping("/grid")
    public ResponseEntity<Page<${model.name}ListView>> listGrid(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "50") int size,
            @RequestParam(required = false) String sort) {
        return ResponseEntity.ok(service.findAllProjected(page, size, sort));
    }
` : ''}

    @GetMapping("/analytics")
    public ResponseEntity<Map<String, Object>> analytics() {
        return ResponseEntity.ok(service.getAnalyticsSummary());
    }

${searchEndpoint}${incomingEndpoints}${outgoingEndpoints}
    @GetMapping("/{id}")
    public ResponseEntity<${model.name}> getById(@PathVariable ${pathType} id) {
        return service.findById(${keyExpr})
            .map(ResponseEntity::ok)
            .orElse(ResponseEntity.notFound().build());
    }

    @PostMapping
    public ResponseEntity<?> create(@RequestBody @Valid ${model.name} entity)${bpmParts || lockLink ? ' throws Exception' : ''} {
${lockedCreate}    }

    @PutMapping("/{id}")
    public ResponseEntity<?> update(
            @PathVariable ${pathType} id,
            @RequestBody JsonNode body) throws Exception {
${lockedUpdate}    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> delete(@PathVariable ${pathType} id)${bpmParts || lockLink ? ' throws Exception' : ''} {
${lockedDelete}    }
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.11 — README.md do backend
// ─────────────────────────────────────────────────────────────────────────────

function generateBackendReadme(ast: AppAST): string {
  const port = ast.javaPort ?? 8080
  const javaVersion = ast.javaVersion ?? 21
  const dbStackUpper = ast.dbStack.toUpperCase()

  const jwtBadges = ast.jwtEnabled
    ? `\n<a href="#-autenticação--segurança-jwt"><img src="https://img.shields.io/badge/Security-JWT%20Stateless-000000?style=for-the-badge&logo=jsonwebtokens&logoColor=white" alt="JWT Security" /></a>`
    : ''
  const dockerBadge = ast.generateDockerfile
    ? `\n<a href="#-executar-com-docker"><img src="https://img.shields.io/badge/Docker-Ready-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker Ready" /></a>`
    : ''
  const migrationBadge = ast.generateMigrations
    ? `\n<a href="#-migrations-de-banco-de-dados"><img src="https://img.shields.io/badge/Migrations-${ast.migrationEngine === 'liquibase' ? 'Liquibase' : 'Flyway'}-CC292B?style=for-the-badge&logo=database&logoColor=white" alt="Migrations" /></a>`
    : ''

  const endpointsRows = ast.models.map(m => {
    const t = sanitizeTableForMapping(m.dbTable)
    return `| **${m.name}** | \`GET\` | \`/api/${t}\` | Listar registros paginados (\`?page=0&size=50&sort=campo\`) |
| **${m.name}** | \`GET\` | \`/api/${t}/{id}\` | Buscar registro por ID |
| **${m.name}** | \`POST\` | \`/api/${t}\` | Criar novo registro com validação Bean Validation |
| **${m.name}** | \`PUT\` | \`/api/${t}/{id}\` | Atualizar registro existente por ID |
| **${m.name}** | \`DELETE\` | \`/api/${t}/{id}\` | Excluir registro por ID |
| **${m.name}** | \`GET\` | \`/api/${t}/search\` | Pesquisa multicritério com filtros dinâmicos |
| **${m.name}** | \`GET\` | \`/api/${t}/analytics\` | Resumo estatístico e contagem de registros |`
  }).join('\n')

  const jwtSection = ast.jwtEnabled ? `
## 🔐 Autenticação & Segurança (JWT)

A API utiliza autenticação **Stateless** com tokens JWT (algoritmo HMAC-SHA256).

> **Antes de publicar:** a chave \`JWT_SECRET\` foi gerada para este projeto na exportação. Em produção defina a sua própria pela variável de ambiente e não publique o \`local.properties\`/\`.env\`. ${javaNeedsAccess(ast) ? 'As regras de acesso das tabelas (permissões, regras por linha, auditoria e tabelas só do sistema) estão em \`src/main/resources/mb-access.json\` e valem em toda consulta e gravação (pacote \`access\`).' : 'Este backend não tem regras de acesso por tabela: quem protege as tabelas é o servidor do frontend (sessão obrigatória e tabelas das telas), o único que conhece o \`JWT_SECRET\`.'}

### Quem emite o token
O login dos usuários é feito pelo **frontend** (Next.js): ele confere a senha aqui no backend (\`POST /api/system/login\`, chamada interna) e, a cada chamada à API, assina um JWT HS256 com o mesmo \`JWT_SECRET\`, com a claim \`email\` do usuário logado. O backend aceita só tokens assinados com esse segredo e com o e-mail (ou a claim \`sys\` das chamadas internas do servidor).

\`POST /api/auth/login\` existe só por compatibilidade e responde **501**: emitir token sem o frontend deixaria a senha fora da conferência.

### Chamadas manuais (desenvolvimento)
Gere um JWT HS256 com o \`JWT_SECRET\` do \`local.properties\` e a claim \`email\` de um usuário cadastrado, e envie no header \`Authorization\`:
\`\`\`bash
curl -X GET http://localhost:${port}/api/${ast.models[0] ? sanitizeTableForMapping(ast.models[0].dbTable) : 'dados'} \\
  -H "Authorization: Bearer <SEU_TOKEN_AQUI>"
\`\`\`
` : ''

  const migrationsSection = ast.generateMigrations ? `
## 🗄️ Migrations de Banco de Dados (${ast.migrationEngine === 'liquibase' ? 'Liquibase' : 'Flyway'})

${ast.migrationEngine === 'liquibase'
  ? `O versionamento de banco é automatizado com **Liquibase**:
- Changelog mestre: \`src/main/resources/db/changelog/db.changelog-master.yaml\`
- As tabelas e constraints são aplicadas automaticamente no boot do Spring Boot.`
  : `O versionamento de banco é automatizado com **Flyway** (opção "Gerar Migrations SQL" da exportação; vem **desligada** por padrão, e só quem a liga recebe estes arquivos):
- **\`V1__init.sql\`** (\`src/main/resources/db/migration/\`): cria as tabelas do projeto, como estavam no MetaBuilder no momento da exportação${ast.dbStack === 'oracle' ? '' : ' (com \`IF NOT EXISTS\`)'}. Traz as chaves estrangeiras e os índices das colunas de ligação; não traz dados.
- **Banco que já existe** (o caso comum no MetaBuilder, que trabalha sobre o banco do cliente): o app sobe com \`spring.flyway.baseline-on-migrate=true\`. Se o esquema já tem tabelas e ainda não tem o histórico do Flyway, ele registra o estado atual como a versão 1 e **não executa** o \`V1__init.sql\`; só as migrações seguintes (\`V2\`, \`V3\`...) rodam.
- **Banco vazio**: o \`V1__init.sql\` cria as tabelas na primeira subida.
- **Novas alterações de schema**: crie arquivos \`V2__descricao.sql\`, \`V3__outra.sql\`... na mesma pasta. Eles rodam em ordem, uma única vez cada, na inicialização.
- **Nunca edite** um arquivo que já rodou: o Flyway guarda o checksum de cada um e recusa subir se algo mudou. Corrija com uma migração nova.
- O histórico fica na tabela \`flyway_schema_history\`. O Hibernate **não** altera o schema (\`ddl-auto=none\`): só o Flyway altera.
- Para desligar sem remover nada: \`SPRING_FLYWAY_ENABLED=false\` no ambiente.
- O \`pom.xml\` já inclui o módulo do Flyway do seu banco (obrigatório no Flyway 10; sem ele a subida falha com "Unsupported Database").`
}
` : ''

  const dockerSection = ast.generateDockerfile ? `
## 🐳 Executar com Docker

### 1. Construir a Imagem Multi-Stage
\`\`\`bash
docker build -t ${ast.projectSlug}-backend:latest .
\`\`\`

### 2. Executar o Container
\`\`\`bash
docker run -d \\
  --name ${ast.projectSlug}-backend \\
  -p ${port}:${port} \\
  -e SPRING_DATASOURCE_URL="jdbc:..." \\
  -e SPRING_DATASOURCE_USERNAME="usuario" \\
  -e SPRING_DATASOURCE_PASSWORD="senha" \\${ast.jwtEnabled ? `
  -e JWT_SECRET="o mesmo do frontend" \\` : ''}
  ${ast.projectSlug}-backend:latest
\`\`\`
` : ''

  const testsSection = (ast.generateServiceTests || ast.generateControllerTests) ? `
## 🧪 Testes Automatizados (JUnit 5${javaNeedsAccess(ast) ? '' : ' + Mockito'})

Execute a suíte de testes com o Maven Wrapper:
\`\`\`bash
# Executar todos os testes
sh ./mvnw test

# Executar apenas testes de uma classe específica
sh ./mvnw test -Dtest=${javaNeedsAccess(ast) ? 'AccessRulesTest' : (ast.models[0] ? ast.models[0].name : 'App') + (ast.generateServiceTests ? 'ServiceTest' : 'ControllerTest')}
\`\`\`
` : ''

  return `<div align="center">

# 🚀 ${ast.projectName} — Backend API (Spring Boot)

<p align="center">
  <img src="https://img.shields.io/badge/Java-${javaVersion}%20LTS-ED8B00?style=for-the-badge&logo=openjdk&logoColor=white" alt="Java ${javaVersion}" />
  <img src="https://img.shields.io/badge/Spring%20Boot-3.5.16-6DB33F?style=for-the-badge&logo=springboot&logoColor=white" alt="Spring Boot 3" />
  <img src="https://img.shields.io/badge/Database-${dbStackUpper}-336791?style=for-the-badge&logo=database&logoColor=white" alt="Database ${dbStackUpper}" />
  <img src="https://img.shields.io/badge/Swagger-OpenAPI%203.0-85EA2D?style=for-the-badge&logo=swagger&logoColor=black" alt="Swagger OpenAPI" />${jwtBadges}${migrationBadge}${dockerBadge}
</p>

**API REST empresarial gerada com arquitetura limpa, alta performance e type-safety.**

</div>

---

## 📋 Pré-requisitos

| Ferramenta | Versão Mínima | Descrição / Download |
|---|---|---|
| **JDK** | Java ${javaVersion} (LTS) | [Eclipse Adoptium Temurin](https://adoptium.net/) |
| **Maven** | 3.9+ | Opcional (Maven Wrapper \`./mvnw\` já incluído) |
| **Banco de Dados** | ${dbStackUpper} | Instância local, em nuvem ou via Docker |

---

## ⚙️ Configuração do Ambiente

**Desenvolvimento:** a exportação já criou \`backend/local.properties\` (fora do Git e da imagem Docker) com a conexão do banco${ast.jwtEnabled ? ' e o \`JWT_SECRET\`' : ''}. O \`application.properties\` o importa e não guarda segredo nenhum. Para trocar de banco, edite o \`local.properties\`:
\`\`\`properties
spring.datasource.url=jdbc:...
spring.datasource.username=...
spring.datasource.password=...
\`\`\`

**Produção:** variáveis de ambiente, que o Spring lê direto: \`SPRING_DATASOURCE_URL\`, \`SPRING_DATASOURCE_USERNAME\`, \`SPRING_DATASOURCE_PASSWORD\`${ast.jwtEnabled ? ' e \`JWT_SECRET\`' : ''}. O \`.env.example\` lista todas; ele serve ao \`docker compose\` (copie para \`.env\` ao lado do compose), não ao Spring.${ast.accessAdmin && ast.authConfig?.authType === 'database' ? `

**Primeiro acesso num banco vazio:** suba o backend uma vez com \`MB_ADMIN_EMAIL\` e \`MB_ADMIN_PASSWORD\` (e, se quiser, \`MB_ADMIN_NAME\`). Como a tabela de usuários está vazia, ele cria o grupo "Administradores" com escrita em todas as telas, o usuário e o vínculo (\`config/FirstAdminSetup.java\`). Com usuários já cadastrados, nada acontece. Depois de entrar, tire \`MB_ADMIN_PASSWORD\` do ambiente e troque a senha pela tela de usuários.` : ''}

---

## 🚀 Como Executar

### Opção 1: Via Maven Wrapper (Recomendado)
\`\`\`bash
# No Linux / macOS:
sh ./mvnw spring-boot:run

# No Windows PowerShell:
.\\mvnw.cmd spring-boot:run
\`\`\`

### Opção 2: Compilar e Rodar o JAR
\`\`\`bash
sh ./mvnw clean package
java -jar target/*.jar
\`\`\`

A API estará disponível em: **\`http://localhost:${port}\`**
A documentação (Swagger) vem **desligada** por segurança: para vê-la em desenvolvimento suba o backend com \`SWAGGER_ENABLED=true\`.

Documentação interativa Swagger UI: **\`http://localhost:${port}/swagger-ui.html\`**
Especificação OpenAPI (JSON): **\`http://localhost:${port}/api-docs\`**

---
${testsSection}${migrationsSection}${jwtSection}${dockerSection}
## 📚 Endpoints da API

Abaixo estão todos os endpoints REST gerados para os modelos de dados:

| Modelo | Método | Rota | Descrição |
|---|---|---|---|
${endpointsRows}

---

## 🏛️ Arquitetura do Projeto

\`\`\`
backend/
├── src/
│   ├── main/
│   │   ├── java/${groupIdToPath(ast.javaGroupId ?? 'com.app')}/
│   │   │   ├── Application.java          # Entry point Spring Boot
│   │   │   ├── config/                   # Configurações (CORS, Swagger${ast.jwtEnabled ? ', Security' : ''})
${ast.jwtEnabled ? '│   │   │   ├── security/                 # Utilitários JWT & Filter de Autenticação\n' : ''}│   │   │   ├── entities/                 # Entidades JPA (@Entity)
│   │   │   ├── repositories/             # Interfaces Spring Data JPA
│   │   │   ├── services/                 # Camada de Negócio (@Service)
│   │   │   ├── controllers/              # Endpoints REST (@RestController)
│   │   │   ├── dto/                      # Projeções e DTOs de listagem
│   │   │   └── specifications/           # Especificações JPA de busca dinâmica
│   │   └── resources/
│   │       ├── application.properties    # Configurações do servidor e banco
${ast.generateMigrations ? (ast.migrationEngine === 'liquibase' ? '│   │       └── db/changelog/             # Migrations Liquibase\n' : '│   │       └── db/migration/             # Migrations Flyway SQL\n') : ''}│   └── test/                             # Testes automatizados (JUnit 5 + Mockito)
├── pom.xml                               # Dependências Maven
${ast.generateDockerfile ? '├── Dockerfile                            # Docker multi-stage build\n' : ''}${ast.generateEnvExample ? '└── .env.example                          # Exemplo de variáveis de ambiente\n' : ''}\`\`\`

---

## 🛠️ Resolução de Problemas (Troubleshooting)

| Sintoma | Possível Causa | Como Resolver |
|---|---|---|
| \`Port ${port} is already in use\` | A porta configurada já está em uso por outro processo | Altere \`server.port\` no \`application.properties\` ou encerre o processo conflitante |
| \`Connection to localhost refused\` | O banco de dados ${dbStackUpper} não está ativo | Inicie o serviço do banco de dados ou use o \`docker-compose up db -d\` |
| \`401 Unauthorized\` | Token JWT ausente, vencido ou assinado com outro segredo | Confira se o \`JWT_SECRET\` do frontend é o mesmo do backend; em chamadas manuais, veja "Chamadas manuais" acima |
| \`CORS header missing\` | Requisições vindas de portas não liberadas | Ajuste \`app.cors.allowed-origins\` em \`application.properties\` |

${javaVersion === 21 ? `---

## ⚡ Virtual Threads (Project Loom — Java 21)
Este projeto vem pré-configurado com Virtual Threads do Java 21 (\`spring.threads.virtual.enabled=true\`). Isto permite throughput extremamente elevado sem o consumo de threads do sistema operacional.
` : ''}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.12 — Specification.java (Pesquisa Dinâmica)
// ─────────────────────────────────────────────────────────────────────────────

function generateSpecificationClass(model: ModelNode, ast: AppAST, groupId: string, route?: RouteNode): string {
  const predicates: string[] = []
  const imports = new Set<string>([
    'import jakarta.persistence.criteria.*;',
    'import org.springframework.data.jpa.domain.Specification;',
    'import java.util.ArrayList;',
    'import java.util.List;',
    'import java.util.Map;',
    `import ${groupId}.entities.${model.name};`
  ])
  const isComposite = hasCompositePk(model)
  const pkCols = new Set(getPkFields(model).map(f => f.dbColumn))

  // Campos de filtro configurados na rota primeiro; DEPOIS todas as outras colunas escalares do modelo. As abas de relacionamento, as listas e as
  // buscas por campo do frontend usam `?coluna=valor` (ex.: funcionarios?departamento_id=...): sem isso a coluna é ignorada e a API devolve a
  // tabela inteira (a aba do departamento passava a listar, e o Salvar a reatribuir, funcionários de todos os departamentos).
  const configured = (route?.filterFields ?? []).filter(f => !f.dbColumn.includes('.'))
  const configuredCols = new Set(configured.map(f => f.dbColumn))
  const specSecrets = new Set(credentialColumns(ast, model).map(c => c.toLowerCase()))
  const filterFields = [...configured, ...model.fields.filter(f => !f.dbColumn.includes('.') && !configuredCols.has(f.dbColumn))]
    .filter(f => !specSecrets.has(f.dbColumn.toLowerCase()))

  for (const field of filterFields) {
    // o tipo do filtro segue o tipo do atributo da entidade (comparar Long com Integer falha na consulta)
    const javaProp = toCamelCase(field.dbColumn)
    const paramKey = field.dbColumn
    const jt = toJavaType(field.dataType)
    // colunas da chave composta ficam dentro do id embutido
    const path = isComposite && pkCols.has(field.dbColumn) ? `root.get("id").get("${javaProp}")` : `root.get("${javaProp}")`
    const read = `String val_${javaProp} = params.get("${paramKey}") != null ? params.get("${paramKey}") : params.get("${javaProp}");`

    let predicateLogic = ''
    if (jt === 'String') {
      predicateLogic = `
            ${read}
            if (val_${javaProp} != null && !val_${javaProp}.isBlank()) {
                predicates.add(cb.like(cb.lower(${path}),
                    "%" + val_${javaProp}.toLowerCase() + "%"));
            }`
    } else if (jt === 'LocalDate' || jt === 'LocalDateTime' || jt === 'OffsetDateTime') {
      imports.add(`import java.time.${jt};`)
      predicateLogic = `
            String start_${javaProp} = params.get("${paramKey}_start") != null ? params.get("${paramKey}_start") : params.get("${javaProp}_start");
            if (start_${javaProp} != null && !start_${javaProp}.isBlank()) {
                try {
                    predicates.add(cb.greaterThanOrEqualTo(${path}.as(${jt}.class), ${jt}.parse(start_${javaProp})));
                } catch (Exception ignored) {}
            }
            String end_${javaProp} = params.get("${paramKey}_end") != null ? params.get("${paramKey}_end") : params.get("${javaProp}_end");
            if (end_${javaProp} != null && !end_${javaProp}.isBlank()) {
                try {
                    predicates.add(cb.lessThanOrEqualTo(${path}.as(${jt}.class), ${jt}.parse(end_${javaProp})));
                } catch (Exception ignored) {}
            }`
    } else if (jt === 'Integer' || jt === 'Long' || jt === 'BigDecimal' || jt === 'Double' || jt === 'Float' || jt === 'Boolean' || jt === 'UUID') {
      if (jt === 'BigDecimal') imports.add('import java.math.BigDecimal;')
      if (jt === 'UUID') imports.add('import java.util.UUID;')
      predicateLogic = `
            ${read}
            if (val_${javaProp} != null && !val_${javaProp}.isBlank()) {
                try {
                    predicates.add(cb.equal(${path}, ${javaParseExpr(jt, `val_${javaProp}`)}));
                } catch (Exception ignored) {}
            }`
    }

    if (predicateLogic) predicates.push(predicateLogic)
  }

  return `package ${groupId}.specifications;

${Array.from(imports).sort().join('\n')}

public class ${model.name}Spec {

    public static Specification<${model.name}> fromParams(Map<String, String> params) {
        return (root, query, cb) -> {
            List<Predicate> predicates = new ArrayList<>();
${predicates.join('\n')}
            return cb.and(predicates.toArray(new Predicate[0]));
        };
    }
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.13 — DTO de Projeção para o Grid (ListView)
// ─────────────────────────────────────────────────────────────────────────────

function generateProjectionInterface(model: ModelNode, ast: AppAST, groupId: string, route: RouteNode): string {
  const projSecrets = new Set(credentialColumns(ast, model).map(c => c.toLowerCase()))
  // campos de tabelas de detalhe ("pedidos.total") não são colunas desta tabela: ficam fora da projeção (nome de método inválido em Java)
  const fields = (route.gridFields || []).filter(f => !projSecrets.has(f.dbColumn.toLowerCase()) && !f.dbColumn.includes('.'))
  let hasPk = false

  const getters = fields.map(f => {
    if (f.isPrimaryKey) hasPk = true
    const dbType = toJavaType(f.dataType)
    const camel = toPascalCaseJava(toCamelCase(f.dbColumn))
    return `    ${dbType} get${camel}();`
  })

  // Garantir que a chave primária sempre venha na projeção para permitir seleção/edição
  if (!hasPk) {
    const pkType = getPkJavaType(model)
    const pkPascal = toPascalCaseJava(getPkFieldName(model))
    getters.unshift(`    ${pkType} get${pkPascal}();`)
  }

  const javaTypes = new Set<string>()
  fields.forEach(f => {
    const jt = toJavaType(f.dataType)
    if (!['String', 'Integer', 'Boolean', 'Double', 'Long'].includes(jt)) {
      javaTypes.add(jt)
    }
  })
  if (!hasPk && getPkJavaType(model) === 'UUID') javaTypes.add('UUID')

  const imports = Array.from(getJavaImports(javaTypes)).join('\n')

  return `package ${groupId}.dto;

${imports}

public interface ${model.name}ListView {
${getters.join('\n')}
}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.14 — SQL Migrations (Flyway & Liquibase)
// ─────────────────────────────────────────────────────────────────────────────

function toSqlMigrationTypeForDb(dataType: string, dbStack: DbType): string {
  const dt = canonicalDbType(dataType)
  switch (dt) {
    case 'uuid':
      if (dbStack === 'postgres' || dbStack === 'supabase') return 'UUID'
      if (dbStack === 'mysql') return 'CHAR(36)'
      if (dbStack === 'sqlserver') return 'UNIQUEIDENTIFIER'
      if (dbStack === 'oracle') return 'VARCHAR2(36)'
      return 'VARCHAR(36)'
    case 'boolean':
      if (dbStack === 'postgres' || dbStack === 'supabase') return 'BOOLEAN'
      if (dbStack === 'mysql') return 'TINYINT(1)'
      if (dbStack === 'sqlserver') return 'BIT'
      if (dbStack === 'oracle') return 'NUMBER(1)'
      return 'BOOLEAN'
    case 'integer':
      if (dbStack === 'oracle') return 'NUMBER(10)'
      return 'INT'
    case 'numeric':
      if (dbStack === 'oracle') return 'NUMBER(15,2)'
      if (dbStack === 'mysql' || dbStack === 'sqlserver') return 'DECIMAL(15,2)'
      return 'NUMERIC(15,2)'
    case 'date':
      return 'DATE'
    case 'timestamp':
      if (dbStack === 'mysql') return 'DATETIME'
      if (dbStack === 'sqlserver') return 'DATETIME2'
      return 'TIMESTAMP'
    default:
      if (dataType.toLowerCase() === 'text' || dataType.toLowerCase() === 'clob') {
        if (dbStack === 'postgres' || dbStack === 'supabase') return 'TEXT'
        if (dbStack === 'mysql') return 'LONGTEXT'
        if (dbStack === 'sqlserver') return 'NVARCHAR(MAX)'
        if (dbStack === 'oracle') return 'CLOB'
        return 'TEXT'
      }
      if (dbStack === 'oracle') return 'VARCHAR2(255)'
      if (dbStack === 'sqlserver') return 'NVARCHAR(255)'
      return 'VARCHAR(255)'
  }
}

function generateMigrationFiles(ast: AppAST, files: Map<string, string>): void {
  if (ast.migrationEngine === 'liquibase') {
    files.set('backend/src/main/resources/db/changelog/db.changelog-master.yaml', generateLiquibaseChangelog(ast))
  } else {
    files.set('backend/src/main/resources/db/migration/V1__init.sql', generateFlywayMigration(ast))
    // tabelas de acesso pelo próprio Flyway (V2): misturar com spring.sql.init deixava o banco vazio sem as tabelas do app
    // (o script de acesso criava tabelas antes, o Flyway via o esquema "não vazio", marcava a linha de base e pulava a V1)
    if (ast.accessAdmin) files.set('backend/src/main/resources/db/migration/V2__access_control.sql', flywayAccessMigration(ast))
  }
}

/** Tabelas de acesso como migração do Flyway: pode rodar num banco que já as tem (criadas por versões anteriores do app). */
function flywayAccessMigration(ast: AppAST): string {
  const oracle = ast.dbStack === 'oracle'
  const body = accessStatements(ast).map(s => {
    if (oracle && /^CREATE TABLE /i.test(s)) {
      // o Oracle não tem CREATE TABLE IF NOT EXISTS: tabela que já existe (ORA-00955) não é erro
      return `BEGIN\n  EXECUTE IMMEDIATE '${s.replace(/'/g, "''")}';\nEXCEPTION WHEN OTHERS THEN\n  IF SQLCODE != -955 THEN RAISE; END IF;\nEND;\n/`
    }
    return s + ';'
  })
  return ['-- ARQUIVO GERADO pelo MetaBuilder — tabelas de acesso (gestão de acesso) e os dados do projeto. Não apaga nada que já exista.', '', ...body].join('\n') + '\n'
}

/** Modelos com uma tabela só por nome: a mesma tabela pode vir duas vezes no projeto (ex.: a da gestão de acesso e a do Studio) e o segundo CREATE TABLE falharia. */
function uniqueTableModels(ast: AppAST): ModelNode[] {
  const seen = new Set<string>()
  return ast.models.filter(m => {
    const key = sanitizeTableForMapping(m.dbTable).split('.').pop()!.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function generateFlywayMigration(ast: AppAST): string {
  const sqlBlocks: string[] = [
    `-- =========================================================================`,
    `-- V1__init.sql — MetaBuilder Pro Auto-Generated Migration`,
    `-- Project: ${ast.projectName}`,
    `-- Database: ${ast.dbStack.toUpperCase()}`,
    `-- =========================================================================\n`,
  ]

  const db = ast.dbStack
  const models = uniqueTableModels(ast)
  const bare = (t: string) => sanitizeTableForMapping(t).split('.').pop()!.toLowerCase()
  const fkLines: string[] = []
  const authTable = bare(ast.authConfig?.tableName || '')
  const authEmail = String(ast.authConfig?.emailColumn || '').toLowerCase()

  for (const model of models) {
    const tableName = sanitizeTableForMapping(model.dbTable)
    const realFields = model.fields.filter(f => !f.dbColumn.includes('.'))
    const pkFields = realFields.filter(f => f.isPrimary)
    const isComposite = pkFields.length > 1

    const fieldDefs = realFields.map(f => {
      // chave numérica: a entidade usa IDENTITY, então a coluna precisa ser gerada pelo banco (senão o cadastro falha num banco novo)
      const generated = !isComposite && f.isPrimary && isGeneratedPk(toJavaType(f.dataType))
      const sqlType = generated ? identityColumnType(f.dataType, db) : faithfulSqlType(f.dataType, db)
      const pkModifier = (!isComposite && f.isPrimary) ? ' PRIMARY KEY' : ''
      const nullModifier = (!f.isPrimary && (f.isRequired || f.notNull)) ? ' NOT NULL' : ''
      // e-mail do login: único (dois cadastros com o mesmo e-mail confundiriam o login)
      const unique = bare(model.dbTable) === authTable && f.dbColumn.toLowerCase() === authEmail && !f.isPrimary ? ' UNIQUE' : ''
      return `    ${f.dbColumn} ${sqlType}${pkModifier}${nullModifier}${unique}`
    })

    if (isComposite) {
      const pkCols = pkFields.map(f => f.dbColumn).join(', ')
      fieldDefs.push(`    CONSTRAINT pk_${tableName} PRIMARY KEY (${pkCols})`)
    }

    const ifNotExists = (db === 'oracle') ? '' : 'IF NOT EXISTS '
    sqlBlocks.push(
      `-- Tabela: ${model.name} (${tableName})\n` +
      `CREATE TABLE ${ifNotExists}${tableName} (\n` +
      fieldDefs.join(',\n') +
      `\n);\n`
    )

    // chaves estrangeiras (as relações do projeto) e um índice em cada coluna de ligação: vêm no fim, depois de todas as tabelas
    for (const f of realFields) {
      const target = f.relation?.targetModel ? models.find(m => m.name === f.relation!.targetModel || bare(m.dbTable) === String(f.relation!.targetModel).toLowerCase()) : undefined
      if (!target || target === model) continue
      const targetPk = target.fields.find(x => x.isPrimary)
      if (!targetPk || target.fields.filter(x => x.isPrimary).length !== 1) continue
      const name = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 28)
      fkLines.push(`ALTER TABLE ${tableName} ADD CONSTRAINT ${name('fk_' + bare(model.dbTable) + '_' + f.dbColumn)} FOREIGN KEY (${f.dbColumn}) REFERENCES ${sanitizeTableForMapping(target.dbTable)} (${targetPk.dbColumn});`)
      fkLines.push(`CREATE INDEX ${name('ix_' + bare(model.dbTable) + '_' + f.dbColumn)} ON ${tableName} (${f.dbColumn});`)
    }
  }

  if (fkLines.length) sqlBlocks.push('-- Relações entre as tabelas (chaves estrangeiras) e índices das colunas de ligação', ...fkLines, '')
  return sqlBlocks.join('\n')
}

/** Tipo da coluna mantendo tamanho e precisão do banco de origem (varchar(120), numeric(12,2), timestamptz...). */
function faithfulSqlType(dataType: string, db: DbType): string {
  const raw = String(dataType || '').trim().toLowerCase()
  const size = /\(([\d\s,]+)\)/.exec(raw)?.[1]?.replace(/\s/g, '')
  const base = raw.replace(/\(.*\)/, '').trim()
  const pg = db === 'postgres' || db === 'supabase'
  if (pg) {
    if (base === 'timestamptz' || base === 'timestamp with time zone') return 'TIMESTAMPTZ'
    if (base === 'bigint' || base === 'int8') return 'BIGINT'
    if (base === 'smallint' || base === 'int2') return 'SMALLINT'
    if (base === 'jsonb') return 'JSONB'
    if (base === 'json') return 'JSON'
  }
  if (size && /^(varchar|character varying|varchar2|nvarchar|nvarchar2|char|character)$/.test(base)) {
    return db === 'oracle' ? `VARCHAR2(${size.split(',')[0]})` : db === 'sqlserver' ? `NVARCHAR(${size.split(',')[0]})` : `VARCHAR(${size.split(',')[0]})`
  }
  if (size && /^(numeric|decimal|number)$/.test(base)) {
    return db === 'oracle' ? `NUMBER(${size})` : db === 'mysql' || db === 'sqlserver' ? `DECIMAL(${size})` : `NUMERIC(${size})`
  }
  return toSqlMigrationTypeForDb(dataType, db)
}

/** Coluna de chave gerada pelo banco (combina com @GeneratedValue IDENTITY da entidade). */
function identityColumnType(dataType: string, db: DbType): string {
  const big = /bigint|int8|long/i.test(dataType)
  switch (db) {
    case 'oracle': return 'NUMBER(19) GENERATED BY DEFAULT ON NULL AS IDENTITY'
    case 'mysql': return (big ? 'BIGINT' : 'INT') + ' AUTO_INCREMENT'
    case 'sqlserver': return (big ? 'BIGINT' : 'INT') + ' IDENTITY(1,1)'
    default: return (big ? 'BIGINT' : 'INTEGER') + ' GENERATED BY DEFAULT AS IDENTITY'
  }
}

function generateLiquibaseChangelog(ast: AppAST): string {
  const tablesYaml = uniqueTableModels(ast).map(m => {
    const tableName = sanitizeTableForMapping(m.dbTable)
    const realFields = m.fields.filter(f => !f.dbColumn.includes('.'))
    const colsYaml = realFields.map(f => {
      const sqlType = toSqlMigrationTypeForDb(f.dataType, ast.dbStack)
      const isPk = f.isPrimary
      const isNullable = !f.isPrimary && !f.isRequired
      return `                - column:
                    name: ${f.dbColumn}
                    type: ${sqlType}
                    constraints:
                      primaryKey: ${isPk}
                      nullable: ${isNullable}`
    }).join('\n')

    return `        - createTable:
            tableName: ${tableName}
            columns:
${colsYaml}`
  }).join('\n')

  return `databaseChangeLog:
  - changeSet:
      id: 1-init-schema
      author: metabuilder-pro
      changes:
${tablesYaml}
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.15 — Segurança JWT (SecurityConfig, JwtUtil, JwtFilter, AuthController)
// ─────────────────────────────────────────────────────────────────────────────

function generateJwtFiles(ast: AppAST, files: Map<string, string>, basePkg: string, groupId: string): void {
  const encoderSnippet = ast.passwordHashAlgorithm === 'sha256'
    ? 'return new org.springframework.security.crypto.password.MessageDigestPasswordEncoder("SHA-256");'
    : 'return new org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder();'

  // 1. SecurityConfig.java
  files.set(`${basePkg}/config/SecurityConfig.java`, `package ${groupId}.config;

import ${groupId}.security.JwtFilter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.config.annotation.authentication.configuration.AuthenticationConfiguration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
@EnableWebSecurity
public class SecurityConfig {

    private final JwtFilter jwtFilter;

    // a documentação (Swagger) só é aberta a quem não está logado quando o dev a ligou (SWAGGER_ENABLED=true); desligada, nem o caminho é liberado
    @Value("\${springdoc.swagger-ui.enabled:false}")
    private boolean swaggerEnabled;

    public SecurityConfig(JwtFilter jwtFilter) {
        this.jwtFilter = jwtFilter;
    }

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http
            .csrf(csrf -> csrf.disable())
            .cors(cors -> {})
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> {
                auth.requestMatchers("/api/auth/**").permitAll();
                if (swaggerEnabled) {
                    auth.requestMatchers("/swagger-ui/**", "/v3/api-docs/**", "/swagger-ui.html", "/api-docs/**").permitAll();
                }
                auth.anyRequest().authenticated();
            })
            .addFilterBefore(jwtFilter, UsernamePasswordAuthenticationFilter.class);

        return http.build();
    }

    @Bean
    public PasswordEncoder passwordEncoder() {
        ${encoderSnippet}
    }

    @Bean
    public AuthenticationManager authenticationManager(AuthenticationConfiguration authConfig) throws Exception {
        return authConfig.getAuthenticationManager();
    }
}
`)

  // 2. JwtUtil.java
  files.set(`${basePkg}/security/JwtUtil.java`, `package ${groupId}.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.util.Date;

@Component
public class JwtUtil {

    @Value("\${jwt.secret}")
    private String secret;

    @Value("\${jwt.expiration-ms:86400000}")
    private long expirationMs;

    private SecretKey getSigningKey() {
        byte[] keyBytes = secret.getBytes(StandardCharsets.UTF_8);
        // chave curta enfraquece a assinatura: recusa subir em vez de completar com zeros
        if (keyBytes.length < 32) {
            throw new IllegalStateException("jwt.secret precisa ter ao menos 32 caracteres (defina JWT_SECRET).");
        }
        return Keys.hmacShaKeyFor(keyBytes);
    }

    public String generateToken(String subject) {
        return Jwts.builder()
                .subject(subject)
                .issuedAt(new Date())
                .expiration(new Date(System.currentTimeMillis() + expirationMs))
                .signWith(getSigningKey(), Jwts.SIG.HS256)
                .compact();
    }

    public String extractSubject(String token) {
        return extractClaims(token).getSubject();
    }

    public Claims extractClaims(String token) {
        return Jwts.parser()
                .verifyWith(getSigningKey())
                .build()
                .parseSignedClaims(token)
                .getPayload();
    }

    public boolean validateToken(String token) {
        try {
            extractClaims(token);
            return true;
        } catch (JwtException | IllegalArgumentException e) {
            return false;
        }
    }
}
`)

  // 3. JwtFilter.java
  files.set(`${basePkg}/security/JwtFilter.java`, `package ${groupId}.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Collections;

@Component
public class JwtFilter extends OncePerRequestFilter {

    private final JwtUtil jwtUtil;

    public JwtFilter(JwtUtil jwtUtil) {
        this.jwtUtil = jwtUtil;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        String authHeader = request.getHeader("Authorization");

        if (authHeader != null && authHeader.startsWith("Bearer ")) {
            String token = authHeader.substring(7);
            if (jwtUtil.validateToken(token)) {
                String subject = jwtUtil.extractSubject(token);
                UsernamePasswordAuthenticationToken authentication =
                        new UsernamePasswordAuthenticationToken(
                                subject,
                                null,
                                Collections.singletonList(new SimpleGrantedAuthority("ROLE_USER"))
                        );
                authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                SecurityContextHolder.getContext().setAuthentication(authentication);
            }
        }

        filterChain.doFilter(request, response);
    }
}
`)

  // 4. AuthController.java
  files.set(`${basePkg}/controllers/AuthController.java`, `package ${groupId}.controllers;

import ${groupId}.security.JwtUtil;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.HashMap;
import java.util.Map;

@RestController
@RequestMapping("/api/auth")
@Tag(name = "Autenticação", description = "Endpoints de login e verificação JWT")
public class AuthController {

    private final JwtUtil jwtUtil;

    public AuthController(JwtUtil jwtUtil) {
        this.jwtUtil = jwtUtil;
    }

    public record LoginRequest(String email, String password) {}

    @PostMapping("/login")
    @Operation(summary = "Login (desativado)", description = "O login dos usuários é feito pelo frontend; ele assina cada chamada a esta API com o JWT_SECRET compartilhado")
    public ResponseEntity<?> login(@RequestBody LoginRequest request) {
        // Emitir token aqui sem conferir a senha deixaria qualquer pessoa entrar. Mantido só por compatibilidade: responde 501.
        return ResponseEntity.status(501).body(Map.of("error", "Login não é feito por esta API. Use o login do frontend."));
    }

    /** Saúde do backend (aberta, sem dados): é o que o healthcheck do Docker consulta. */
    @GetMapping("/health")
    @Operation(summary = "Saúde do backend", description = "Responde 200 enquanto o backend está de pé")
    public ResponseEntity<?> health() {
        return ResponseEntity.ok(Map.of("status", "UP"));
    }

    @GetMapping("/me")
    @Operation(summary = "Verificar autenticação", description = "Retorna os dados do usuário autenticado")
    public ResponseEntity<?> me(Authentication authentication) {
        if (authentication == null || !authentication.isAuthenticated()) {
            return ResponseEntity.status(401).body(Map.of("authenticated", false));
        }
        return ResponseEntity.ok(Map.of(
                "authenticated", true,
                "principal", authentication.getPrincipal(),
                "roles", authentication.getAuthorities()
        ));
    }
}
`)
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.16 — Testes Automatizados (Service & Controller)
// ─────────────────────────────────────────────────────────────────────────────

function generateTestFiles(ast: AppAST, files: Map<string, string>, groupId: string): void {
  const groupPath = groupIdToPath(groupId)
  const testBasePkg = `backend/src/test/java/${groupPath}`

  const routeMap = new Map<string, RouteNode>()
  for (const route of ast.routes) {
    routeMap.set(route.modelName, route)
    routeMap.set(route.modelTable, route)
  }

  for (const model of ast.models) {
    const route = routeMap.get(model.name) ?? routeMap.get(model.dbTable)
    const mapping = sanitizeTableForMapping(model.dbTable)
    const outgoingSubResources = route ? getOutgoingSubResources(route) : []

    // 1. Service Test
    if (ast.generateServiceTests) {
      files.set(`${testBasePkg}/services/${model.name}ServiceTest.java`, `package ${groupId}.services;

import ${groupId}.entities.${model.name};
import ${groupId}.repositories.${model.name}Repository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("Testes Unitários - ${model.name}Service")
class ${model.name}ServiceTest {

    @Mock
    private ${model.name}Repository repository;
${javaCascadeDelete(model, ast).fieldCode ? `
    // a exclusão apaga as linhas filhas por SQL nativo (EntityManager): chamadas encadeadas de mentira
    @Mock(answer = org.mockito.Answers.RETURNS_DEEP_STUBS)
    private jakarta.persistence.EntityManager em;
` : ''}
    @InjectMocks
    private ${model.name}Service service;
${javaCascadeDelete(model, ast).fieldCode ? `
    // @InjectMocks usa o construtor e não preenche o campo do EntityManager
    @org.junit.jupiter.api.BeforeEach
    void injetaEntityManager() {
        org.springframework.test.util.ReflectionTestUtils.setField(service, "em", em);
    }
` : ''}
    @Test
    @DisplayName("Deve buscar todos os registros paginados")
    void deveBuscarTodosComPaginacao() {
        Page<${model.name}> mockPage = new PageImpl<>(List.of(new ${model.name}()));
        when(repository.findAll(any(Pageable.class))).thenReturn(mockPage);

        Page<${model.name}> result = service.findAll(0, 10, null);

        assertThat(result).isNotNull();
        assertThat(result.getContent()).hasSize(1);
        verify(repository, times(1)).findAll(any(Pageable.class));
    }

    @Test
    @DisplayName("Deve salvar uma entidade com sucesso")
    void deveSalvarEntidade() {
        ${model.name} entity = new ${model.name}();
        when(repository.save(any(${model.name}.class))).thenReturn(entity);

        ${model.name} saved = service.save(entity);

        assertThat(saved).isNotNull();
        verify(repository, times(1)).save(entity);
    }

    @Test
    @DisplayName("Deve excluir entidade por ID")
    void deveDeletarPorId() {
        doNothing().when(repository).deleteById(any());

        service.delete(null);

        verify(repository, times(1)).deleteById(any());
    }
}
`)
    }

    // 2. Controller Test
    if (ast.generateControllerTests) {
      const mockBeansChildServices = outgoingSubResources.map(out =>
        `    @MockBean\n    private ${groupId}.services.${out.childModelName}Service ${toCamelCase(out.childModelName)}Service;`
      ).join('\n')
      // o WebMvcTest sobe o filtro JWT e o controlador com o que ele injeta (automações): ficam de mentira, sem banco
      const extraMocks = [
        ast.jwtEnabled ? `    @MockBean\n    private ${groupId}.security.JwtUtil jwtUtil;` : '',
        // o controlador com automações injeta um EntityManager (@PersistenceContext): sem banco, a fábrica é de mentira
        javaBpmHooked(ast, model) ? `    @MockBean\n    private ${groupId}.bpm.BpmService bpmService;\n\n    @MockBean\n    private jakarta.persistence.EntityManagerFactory entityManagerFactory;` : '',
        // item de um registro com aprovação (trava do pai): o controlador injeta o serviço das automações só para conferir a trava
        !javaBpmHooked(ast, model) && javaApprovalsEnabled(ast) && childLockLinks(ast)[String(model.dbTable || '').split('.').pop()!.toLowerCase()] ? `    @MockBean\n    private ${groupId}.bpm.BpmService bpmService;` : '',
      ].filter(Boolean).join('\n\n')

      files.set(`${testBasePkg}/controllers/${model.name}ControllerTest.java`, `package ${groupId}.controllers;

import ${groupId}.entities.${model.name};
import ${groupId}.services.${model.name}Service;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.data.domain.PageImpl;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(${model.name}Controller.class)
@AutoConfigureMockMvc(addFilters = false)
@DisplayName("Testes de Integração MVC - ${model.name}Controller")
class ${model.name}ControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockBean
    private ${model.name}Service service;
${mockBeansChildServices ? '\n' + mockBeansChildServices : ''}${extraMocks ? '\n\n' + extraMocks : ''}

    @Test
    @DisplayName("GET /api/${mapping} - Deve retornar lista paginada")
    void deveRetornarListaPaginada() throws Exception {
        when(service.findAll(anyInt(), anyInt(), any())).thenReturn(new PageImpl<>(List.of(new ${model.name}())));

        mockMvc.perform(get("/api/${mapping}")
                .contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isOk());
    }

    @Test
    @DisplayName("POST /api/${mapping} - Deve criar registro com status 201")
    void deveCriarEntidade() throws Exception {
        ${model.name} entity = new ${model.name}();
        when(service.save(any(${model.name}.class))).thenReturn(entity);
${javaBpmHooked(ast, model) ? `        // "Antes de criar": o fluxo (de mentira) deixa passar
        when(bpmService.before(any(), any(), any(), any())).thenReturn(new ${groupId}.bpm.BpmEngine.SyncResult());
` : ''}
        mockMvc.perform(post("/api/${mapping}")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"))
                .andExpect(status().isCreated());
    }
}
`)
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.17 — Dockerfile (Multi-stage Eclipse Temurin)
// ─────────────────────────────────────────────────────────────────────────────

export function generateBackendDockerfile(ast: AppAST): string {
  const javaVersion = ast.javaVersion ?? 21
  const port = ast.javaPort ?? 8080

  return `# =========================================================================
# Multi-Stage Dockerfile - Eclipse Temurin (JDK + JRE Minimal Alpine)
# Generated by MetaBuilder Pro
# =========================================================================

# ── Stage 1: Build & Dependencies Cache ──
FROM eclipse-temurin:${javaVersion}-jdk-alpine AS builder
WORKDIR /app

# Copia configurações Maven e wrapper
COPY pom.xml mvnw ./
COPY .mvn .mvn
RUN chmod +x ./mvnw

# Resolve dependências em cache
RUN sh ./mvnw dependency:go-offline -B

# Copia código-fonte e compila o pacote (os testes rodam aqui: falhou, a imagem não é gerada)
COPY src ./src
RUN sh ./mvnw clean package -B

# ── Stage 2: Runtime Image (Lightweight JRE) ──
FROM eclipse-temurin:${javaVersion}-jre-alpine
WORKDIR /app

# Usuário não-root por boas práticas de segurança
RUN addgroup -S spring && adduser -S spring -G spring
USER spring:spring

# Copia o artefato compilado do builder
COPY --from=builder /app/target/*.jar app.jar

# Porta do servidor Spring Boot
EXPOSE ${port}

# Tuning para containers Docker e suporte a Virtual Threads
ENV JAVA_TOOL_OPTIONS="-XX:+UseContainerSupport -XX:MaxRAMPercentage=75.0 -Dfile.encoding=UTF-8"

ENTRYPOINT ["java", "-jar", "app.jar"]
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.18 — docker-compose.yml (Backend + Database)
// ─────────────────────────────────────────────────────────────────────────────

function generateDockerCompose(ast: AppAST): string {
  const slug = ast.projectSlug || 'app'
  const port = ast.javaPort ?? 8080

  let dbImage = 'postgres:16-alpine'
  let dbHostPort = 5432
  let dbContainerPort = 5432
  let dbVolumePath = '/var/lib/postgresql/data'
  let dbEnvLines = ''
  let healthCheckLines = ''
  let composeJdbcUrl = `jdbc:postgresql://db:5432/${slug}_db`
  let composeUser = 'postgres'
  let composePass = 'postgres'

  switch (ast.dbStack) {
    case 'postgres':
    case 'supabase':
      dbImage = 'postgres:16-alpine'
      dbHostPort = 5432
      dbContainerPort = 5432
      dbVolumePath = '/var/lib/postgresql/data'
      dbEnvLines = [
        `      POSTGRES_DB: ${slug}_db`,
        `      POSTGRES_USER: postgres`,
        `      POSTGRES_PASSWORD: postgres`,
      ].join('\n')
      healthCheckLines = [
        `      test: ["CMD-SHELL", "pg_isready -U postgres -d ${slug}_db"]`,
        `      interval: 5s`,
        `      timeout: 5s`,
        `      retries: 5`,
      ].join('\n')
      composeJdbcUrl = `jdbc:postgresql://db:5432/${slug}_db`
      composeUser = 'postgres'
      composePass = 'postgres'
      break

    case 'mysql':
      dbImage = 'mysql:8-debian'
      dbHostPort = 3306
      dbContainerPort = 3306
      dbVolumePath = '/var/lib/mysql'
      dbEnvLines = [
        `      MYSQL_DATABASE: ${slug}_db`,
        `      MYSQL_ROOT_PASSWORD: root`,
      ].join('\n')
      healthCheckLines = [
        `      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]`,
        `      interval: 5s`,
        `      timeout: 5s`,
        `      retries: 5`,
      ].join('\n')
      composeJdbcUrl = `jdbc:mysql://db:3306/${slug}_db?useSSL=false&allowPublicKeyRetrieval=true`
      composeUser = 'root'
      composePass = 'root'
      break

    case 'sqlserver':
      dbImage = 'mcr.microsoft.com/mssql/server:2022-latest'
      dbHostPort = 1433
      dbContainerPort = 1433
      dbVolumePath = '/var/opt/mssql'
      dbEnvLines = [
        `      ACCEPT_EULA: "Y"`,
        `      MSSQL_SA_PASSWORD: "Password123!"`,
      ].join('\n')
      healthCheckLines = [
        `      test: ["CMD-SHELL", "/opt/mssql-tools/bin/sqlcmd -S localhost -U sa -P 'Password123!' -Q 'SELECT 1' || exit 1"]`,
        `      interval: 10s`,
        `      timeout: 5s`,
        `      retries: 5`,
      ].join('\n')
      composeJdbcUrl = `jdbc:sqlserver://db:1433;databaseName=master;trustServerCertificate=true`
      composeUser = 'sa'
      composePass = 'Password123!'
      break

    case 'oracle':
      dbImage = 'gvenzl/oracle-free:latest'
      dbHostPort = 1521
      dbContainerPort = 1521
      dbVolumePath = '/opt/oracle/oradata'
      dbEnvLines = [
        `      APP_USER: app`,
        `      APP_USER_PASSWORD: Password123!`,
      ].join('\n')
      healthCheckLines = [
        `      test: ["CMD-SHELL", "healthcheck.sh"]`,
        `      interval: 10s`,
        `      timeout: 5s`,
        `      retries: 5`,
      ].join('\n')
      composeJdbcUrl = `jdbc:oracle:thin:@//db:1521/FREEPDB1`
      composeUser = 'app'
      composePass = 'Password123!'
      break
  }

  const jwtEnv = ast.jwtEnabled
    ? `\n      - JWT_SECRET=\${JWT_SECRET:?defina JWT_SECRET (veja .env.example)}`
    : ''

  return `# =========================================================================
# docker-compose.yml — Stack Completa (App + Banco de Dados) SÓ PARA DESENVOLVIMENTO:
# o banco aqui é de teste, com senha padrão. Para produção use o docker-compose.prod.yml (veja o DEPLOY.md).
# Generated by MetaBuilder Pro
# =========================================================================

services:
  backend:
    build:
      context: ./backend
      dockerfile: Dockerfile
    container_name: ${slug}-backend
    restart: unless-stopped
    ports:
      - "${port}:${port}"
    environment:
      - SPRING_PROFILES_ACTIVE=docker
      - SERVER_PORT=${port}
      - SPRING_DATASOURCE_URL=${composeJdbcUrl}
      - SPRING_DATASOURCE_USERNAME=${composeUser}
      - SPRING_DATASOURCE_PASSWORD=${composePass}${jwtEnv}
    depends_on:
      db:
        condition: service_healthy
    networks:
      - ${slug}-network

  db:
    image: ${dbImage}
    container_name: ${slug}-db
    restart: unless-stopped
    ports:
      - "${dbHostPort}:${dbContainerPort}"
    environment:
${dbEnvLines}
    healthcheck:
${healthCheckLines}
    volumes:
      - db_data:${dbVolumePath}
    networks:
      - ${slug}-network

volumes:
  db_data:

networks:
  ${slug}-network:
    driver: bridge
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.19 — .env.example
// ─────────────────────────────────────────────────────────────────────────────

function generateEnvExample(ast: AppAST, jwtSecret: string): string {
  const port = ast.javaPort ?? 8080
  const slug = ast.projectSlug || 'app'

  let defaultUrl = 'jdbc:postgresql://localhost:5432/nome_do_banco'
  let defaultUser = 'postgres'
  let defaultPass = 'senha_secreta'

  switch (ast.dbStack) {
    case 'postgres':
    case 'supabase':
      defaultUrl = `jdbc:postgresql://localhost:5432/${slug}_db`
      defaultUser = 'postgres'
      defaultPass = 'postgres'
      break
    case 'mysql':
      defaultUrl = `jdbc:mysql://localhost:3306/${slug}_db?useSSL=false&allowPublicKeyRetrieval=true`
      defaultUser = 'root'
      defaultPass = 'root'
      break
    case 'sqlserver':
      defaultUrl = `jdbc:sqlserver://localhost:1433;databaseName=${slug}_db;trustServerCertificate=true`
      defaultUser = 'sa'
      defaultPass = 'Password123!'
      break
    case 'oracle':
      defaultUrl = `jdbc:oracle:thin:@//localhost:1521/FREEPDB1`
      defaultUser = 'app'
      defaultPass = 'Password123!'
      break
  }

  const jwtLines = ast.jwtEnabled ? `
# ── Segurança JWT ──
# Chave de assinatura HMAC-SHA256 (mínimo de 256 bits / 32 caracteres)
# Recomendado gerar com: openssl rand -hex 32
JWT_SECRET=${jwtSecret}

# Tempo de vida do token em milissegundos (86400000 ms = 24 horas)
JWT_EXPIRATION_MS=86400000
` : ''

  return `# =========================================================================
# .env.example — Variáveis de Ambiente do Backend Spring Boot
# Copie este arquivo para .env ou configure no seu gerenciador de segredos
# =========================================================================

# ── Servidor Spring Boot ──
SERVER_PORT=${port}
SPRING_PROFILES_ACTIVE=dev

# ── Banco de Dados (${ast.dbStack.toUpperCase()}) ──
SPRING_DATASOURCE_URL=${defaultUrl}
SPRING_DATASOURCE_USERNAME=${defaultUser}
SPRING_DATASOURCE_PASSWORD=${defaultPass}
${jwtLines}
# ── CORS ──
APP_CORS_ALLOWED_ORIGINS=http://localhost:3000
`
}

// ─────────────────────────────────────────────────────────────────────────────
// 5.20 — README.md Raiz do Projeto (Full-Stack)
// ─────────────────────────────────────────────────────────────────────────────

export function generateRootReadme(ast: AppAST): string {
  const port = ast.javaPort ?? 8080
  const slug = ast.projectSlug || 'app'
  const dbStackUpper = ast.dbStack.toUpperCase()

  const modelsRows = ast.models.map(m => {
    const fieldsCount = m.fields.filter(f => !f.dbColumn.includes('.')).length
    return `| **${m.name}** | \`${sanitizeTableForMapping(m.dbTable)}\` | ${fieldsCount} campos | [Swagger API](http://localhost:${port}/swagger-ui.html#/${m.name}) |`
  }).join('\n')

  return `<div align="center">

# 🌟 ${ast.projectName} — Projeto Completo Full-Stack

<p align="center">
  <img src="https://img.shields.io/badge/Frontend-Next.js%2016-000000?style=for-the-badge&logo=next.js&logoColor=white" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/Backend-Spring%20Boot%203-6DB33F?style=for-the-badge&logo=springboot&logoColor=white" alt="Spring Boot 3" />
  <img src="https://img.shields.io/badge/Java-21%20LTS-ED8B00?style=for-the-badge&logo=openjdk&logoColor=white" alt="Java 21" />
  <img src="https://img.shields.io/badge/Language-TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Database-${dbStackUpper}-336791?style=for-the-badge&logo=database&logoColor=white" alt="Database" />
</p>

**Projeto completo gerado pelo MetaBuilder Pro com separação limpa entre Frontend (Next.js) e Backend (Spring Boot).**

</div>

---

## 🌐 Visão Geral dos Serviços

| Serviço | Diretório | Tecnologia | URL Padrão |
|---|---|---|---|
| **Frontend Web** | \`frontend/\` | Next.js 16 + React 19 + TypeScript | [http://localhost:3000](http://localhost:3000) |
| **Backend REST** | \`backend/\` | Spring Boot 3 + Java 21 | [http://localhost:${port}](http://localhost:${port}) |
| **Documentação API** | \`backend/\` | Swagger / OpenAPI 3.0 | [http://localhost:${port}/swagger-ui.html](http://localhost:${port}/swagger-ui.html) |
| **Banco de Dados** | — | ${dbStackUpper} | Configurado no \`backend/\` |

---

## 📁 Estrutura do Repositório

\`\`\`
${slug}/
├── frontend/                     # Aplicação Next.js 16 (App Router)
│   ├── app/                      # Páginas, telas de listagem, formulários e kanban
│   ├── components/               # Componentes de interface
│   ├── lib/api-client.ts         # Cliente da API Spring Boot (só no servidor do frontend)
│   ├── package.json              # Dependências do frontend
│   └── README.md                 # Documentação detalhada do frontend
│
├── backend/                      # API REST Spring Boot 3
│   ├── src/main/java/            # Código Java (Entities, Repositories, Services, Controllers)
│   ├── src/main/resources/       # application.properties, migrations SQL
│   ├── src/test/java/            # Testes automatizados (JUnit 5 + Mockito)
│   ├── pom.xml                   # Dependências Maven
│   ├── Dockerfile                # Imagem container multi-stage
│   └── README.md                 # Documentação detalhada do backend
│
${ast.generateDockerCompose ? '├── docker-compose.yml            # Orquestração do Backend + Banco de Dados\n' : ''}└── README.md                     # Este arquivo (Visão Geral do Projeto)
\`\`\`

---

## 🚀 Inicialização Rápida (Quick Start)

${ast.generateDockerCompose ? `### Opção A: Usando Docker Compose (Mais Fácil)
Suba o backend e o banco de dados com um único comando:
\`\`\`bash
# Na raiz do projeto:
docker-compose up --build
\`\`\`

Em seguida, inicie o frontend:
\`\`\`bash
cd frontend
npm install
npm run dev
\`\`\`
` : ''}
### Opção B: Execução Local Passo a Passo

#### 1. Iniciar o Backend Spring Boot
\`\`\`bash
cd backend
# No Linux/macOS:
sh ./mvnw spring-boot:run
# No Windows PowerShell:
.\\mvnw.cmd spring-boot:run
\`\`\`
> A API estará operando em: **\`http://localhost:${port}\`**

#### 2. Iniciar o Frontend Next.js
\`\`\`bash
cd frontend
npm install
npm run dev
\`\`\`
> O sistema estará acessível em: **\`http://localhost:3000\`**

---

## 📊 Modelos de Dados Gerados

O MetaBuilder Pro gerou suporte completo de backend e frontend para as seguintes entidades:

| Entidade | Tabela no Banco | Quantidade de Campos | Documentação Swagger |
|---|---|---|---|
${modelsRows}

---

## 📖 Documentações Detalhadas

- 📘 [Documentação Completa do Backend (Spring Boot)](./backend/README.md)
- 📙 [Documentação Completa do Frontend (Next.js)](./frontend/README.md)
- 🚢 [Guia para subir em produção](./DEPLOY.md) (Docker Compose, Windows Server, Kubernetes)
`
}

/** Texto seguro dentro de um elemento XML (pom.xml). */
function xmlText(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** services/Paging.java: página e tamanho dentro de limites seguros e ordenação só pelas colunas que cada serviço declara. */
function javaPagingClass(groupId: string): string {
  return `package ${groupId}.services;

import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;

import java.util.Map;

/**
 * Página e ordenação das listas: o tamanho máximo evita pedir a tabela inteira de uma vez, e "sort" só aceita as colunas que o serviço
 * declara (nunca um nome qualquer vindo do navegador, nem a senha). Formato: "coluna" ou "coluna,desc".
 */
public final class Paging {

    public static final int MAX_PAGE_SIZE = 200;

    private Paging() {
    }

    public static Pageable of(int page, int size, String sort, Map<String, String> sortable) {
        Sort s = Sort.unsorted();
        if (sort != null && !sort.isBlank()) {
            String[] parts = sort.split(",");
            String prop = sortable.get(parts[0].trim());
            if (prop != null) {
                s = (parts.length > 1 && "desc".equalsIgnoreCase(parts[1].trim())) ? Sort.by(prop).descending() : Sort.by(prop).ascending();
            }
        }
        return PageRequest.of(Math.max(page, 0), Math.min(Math.max(size, 1), MAX_PAGE_SIZE), s);
    }
}
`
}
