import type { AccessAdminConfig, AppAST, DbType, FieldNode, ModelNode, NavigationItem, RouteNode } from './ast'
import { accessLevelOf, type AccessLevel } from '../viewAccess'
import { getAccessDictionary } from './accessI18n'

/**
 * Gestão de acesso no app exportado: monta a configuração (quem são os usuários, os grupos, como um se liga ao outro, onde ficam
 * as permissões) a partir do que o projeto tem no MetaBuilder, e declara as tabelas auxiliares que o app precisa
 * (permissões e, quando o projeto não usa os grupos do banco legado, grupos e vínculo usuário-grupo).
 */

export const ACCESS_SLUGS = {
  users: 'acesso-usuarios',
  groups: 'acesso-grupos',
  permissions: 'acesso-permissoes',
} as const

/** Painel "Processos em andamento" no app exportado: tela com permissão por perfil, padrão NEGADO (no MetaBuilder é a tela de sistema "processes"). */
export const PROCESSES_EXPORT_SLUG = 'processos-andamento'

const ADMIN_NAME = /admin/i

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase()
const bare = (t: unknown) => norm(t).split('.').pop() || ''

/** Tabelas auxiliares seguem a caixa do banco: o Oracle guarda nomes não citados em maiúsculas, os demais em minúsculas. */
const caseFor = (db: DbType, name: string) => (db === 'oracle' ? name.toUpperCase() : name.toLowerCase())

function syntheticModel(db: DbType, name: string, table: string, cols: Array<{ col: string; type: string; pk?: boolean }>): ModelNode {
  const fields: FieldNode[] = cols.map(c => ({
    id: `${table}.${c.col}`,
    name: c.col,
    dbColumn: caseFor(db, c.col),
    type: c.type === 'integer' ? 'number' : 'string',
    dataType: c.type,
    isPrimary: !!c.pk,
    isRequired: !!c.pk,
    isVisibleInList: true,
    isVisibleInForm: true,
    isSearchable: true,
    isSortable: true,
    config: {},
  }))
  return {
    id: `mb-access-${table}`,
    name,
    dbTable: caseFor(db, table),
    dbSchema: 'public',
    fields,
    canCreate: true,
    canUpdate: true,
    canDelete: true,
    rowPolicy: null,
    audit: null,
  }
}

export interface AccessAdminBuild {
  config: AccessAdminConfig
  /** tabelas auxiliares a acrescentar aos modelos do app (geram ações e, no Java, entidades e controladores) */
  models: ModelNode[]
  /** pasta "Gestão de Acesso" a acrescentar ao menu */
  navigation: NavigationItem
}

export function buildAccessAdmin(args: {
  raw: any
  dbStack: DbType
  models: ModelNode[]
  routes: RouteNode[]
  rawViews: any[]
  authConfig: { tableName?: string; emailColumn?: string; passwordColumn?: string; hashFormat?: string } | undefined
  /** idioma de geração (pt, en, es) dos nomes das telas e do menu */
  lang?: string
}): AccessAdminBuild {
  const { raw, dbStack, models, routes, rawViews, authConfig } = args
  const tt = getAccessDictionary(args.lang)
  const ui = (raw?.ui || {}) as Record<string, any>
  const findModel = (table: unknown) => models.find(m => bare(m.dbTable) === bare(table) || norm(m.name) === norm(table))
  const pkOf = (m: ModelNode) => m.fields.find(f => f.isPrimary)?.dbColumn || 'id'
  const colOf = (m: ModelNode, wanted: unknown) => m.fields.find(f => norm(f.dbColumn) === norm(wanted))?.dbColumn || String(wanted || '')

  // Usuários: a tabela do login
  const usersModel = findModel(authConfig?.tableName)
  if (!usersModel) {
    throw new Error(`A gestão de acesso precisa da tabela de usuários (${authConfig?.tableName || 'não definida'}) entre as tabelas do projeto. Ative o login "Via Banco de Dados" apontando para uma tabela do projeto, ou desligue a gestão de acesso.`)
  }

  const synthetic: ModelNode[] = []

  /**
   * Tabela auxiliar do acesso (mb_roles, mb_user_roles, mb_role_permissions). Se o banco do cliente já a tem entre os modelos do projeto
   * (o Oracle e o PG que já rodaram o script de acesso a devolvem ao sincronizar), reaproveita esse modelo: um segundo, só com outra grafia
   * do nome (MBROLEPERMISSIONS × MbRolePermissions), geraria classes Java duplicadas que colidem em sistemas de arquivos sem distinção de caixa.
   */
  const aux = (name: string, table: string, cols: Array<{ col: string; type: string; pk?: boolean }>) => {
    const fresh = syntheticModel(dbStack, name, table, cols)
    const existing = models.find(m => bare(m.dbTable) === table)
    if (!existing) { synthetic.push(fresh); return { model: fresh, col: (i: number) => fresh.fields[i].dbColumn } }
    return { model: existing, col: (i: number) => existing.fields.find(f => norm(f.dbColumn) === norm(cols[i].col))?.dbColumn || fresh.fields[i].dbColumn }
  }

  // Grupos: os do banco legado (quando o projeto os sincroniza) ou uma tabela própria do app
  let groups: AccessAdminConfig['groups']
  const legacyGroups = ui.sync_legacy_groups === true && ui.db_groups_table ? findModel(ui.db_groups_table) : undefined
  if (legacyGroups) {
    groups = { model: legacyGroups.name, table: legacyGroups.dbTable, pk: pkOf(legacyGroups), nameCol: colOf(legacyGroups, ui.db_groups_name_column || 'name'), synthetic: false }
  } else {
    const a = aux('MbRoles', 'mb_roles', [{ col: 'id', type: 'varchar', pk: true }, { col: 'name', type: 'varchar' }])
    groups = { model: a.model.name, table: a.model.dbTable, pk: a.col(0), nameCol: a.col(1), synthetic: true }
  }

  // Vínculo usuário-grupo
  let link: AccessAdminConfig['link']
  if (legacyGroups && ui.db_user_groups_type !== 'n_to_n' && ui.db_user_role_column) {
    link = { kind: 'column', col: colOf(usersModel, ui.db_user_role_column) }
  } else if (legacyGroups && ui.db_user_groups_type === 'n_to_n' && findModel(ui.db_user_roles_table)) {
    const lm = findModel(ui.db_user_roles_table)!
    link = { kind: 'table', model: lm.name, table: lm.dbTable, pk: pkOf(lm), userCol: colOf(lm, ui.db_user_roles_user_id_column), roleCol: colOf(lm, ui.db_user_roles_role_id_column), synthetic: false }
  } else {
    const a = aux('MbUserRoles', 'mb_user_roles', [{ col: 'id', type: 'integer', pk: true }, { col: 'user_id', type: 'varchar' }, { col: 'role_id', type: 'varchar' }])
    link = { kind: 'table', model: a.model.name, table: a.model.dbTable, pk: a.col(0), userCol: a.col(1), roleCol: a.col(2), synthetic: true }
  }

  // Permissões por tela (sempre numa tabela do app: no MetaBuilder elas ficam no Supabase, que o app exportado não acessa)
  const pa = aux('MbRolePermissions', 'mb_role_permissions', [
    { col: 'id', type: 'integer', pk: true },
    { col: 'role_id', type: 'varchar' },
    { col: 'view_slug', type: 'varchar' },
    { col: 'access_level', type: 'varchar' },
  ])
  const pm = pa.model

  // Telas controladas por permissão
  const views: AccessAdminConfig['views'] = [
    ...routes.filter(r => r.path && r.viewSlug).map(r => ({ slug: r.viewSlug, title: r.title, path: r.path, table: r.modelTable || null })),
    { slug: ACCESS_SLUGS.users, title: tt.users_title, path: `/${ACCESS_SLUGS.users}`, table: null, tables: [usersModel.dbTable, ...(link.kind === 'table' ? [link.table] : [])], denyByDefault: true },
    { slug: ACCESS_SLUGS.groups, title: tt.groups_title, path: `/${ACCESS_SLUGS.groups}`, table: null, tables: [groups.table], denyByDefault: true },
    { slug: ACCESS_SLUGS.permissions, title: tt.perms_title, path: `/${ACCESS_SLUGS.permissions}`, table: null, tables: [pm.dbTable], denyByDefault: true },
  ]

  // Dados atuais do MetaBuilder para o script SQL
  const rawRoles: Array<{ id: string; name: string }> = (Array.isArray(raw?.roles) ? raw.roles : []).map((r: any) => ({ id: String(r.id), name: String(r.name ?? '') }))
  const slugOfView = new Map<string, string>(rawViews.map((v: any) => [String(v.id), String(v.slug)]))
  const permissions: AccessAdminConfig['seed']['permissions'] = []
  for (const p of Array.isArray(raw?.permissions) ? raw.permissions : []) {
    const platformSlug = slugOfView.get(String(p.view_id))
    if (!platformSlug) continue
    // a escolha do dono para "Processos em andamento" acompanha a exportação (a tela só existe no app quando há aprovação; sobra uma linha inofensiva)
    const slug = platformSlug === 'processes' ? PROCESSES_EXPORT_SLUG : platformSlug
    const v = views.find(x => x.slug === slug)
    if (!v && slug !== PROCESSES_EXPORT_SLUG) continue
    const level: AccessLevel = accessLevelOf(p, { defaultDeny: platformSlug === 'automations' || platformSlug === 'processes' })
    if (level === 'write') continue // é o padrão das telas normais: sem linha
    permissions.push({ roleId: String(p.role_id), viewSlug: slug, level })
  }
  // As telas de gestão de acesso nascem fechadas: libera para os grupos de administração (ou para todos, se nenhum tiver "admin" no nome)
  const admins = rawRoles.filter(r => ADMIN_NAME.test(r.name))
  const grantees = admins.length > 0 ? admins : rawRoles
  for (const r of grantees) for (const slug of Object.values(ACCESS_SLUGS)) permissions.push({ roleId: r.id, viewSlug: slug, level: 'write' })

  const userRoles = link.kind === 'table' && link.synthetic
    ? (Array.isArray(raw?.userRoles) ? raw.userRoles : []).map((u: any) => ({ userId: String(u.external_user_id), roleId: String(u.role_id) }))
    : []

  const config: AccessAdminConfig = {
    usersModel: usersModel.name,
    usersTable: usersModel.dbTable,
    usersPk: pkOf(usersModel),
    emailCol: colOf(usersModel, authConfig?.emailColumn || 'email'),
    passCol: colOf(usersModel, authConfig?.passwordColumn || 'hash_senha'),
    nameCol: ui.db_display_name_column ? colOf(usersModel, ui.db_display_name_column) : undefined,
    hash: String(authConfig?.hashFormat || 'bcrypt').toLowerCase(),
    groups,
    link,
    perms: { model: pm.name, table: pm.dbTable, pk: pa.col(0), roleCol: pa.col(1), viewCol: pa.col(2), levelCol: pa.col(3) },
    views,
    seed: { roles: groups.synthetic ? rawRoles : [], permissions, userRoles },
  }

  const navigation: NavigationItem = {
    id: 'acesso',
    label: tt.menu_folder,
    icon: 'ShieldCheck',
    type: 'folder',
    children: [
      { id: ACCESS_SLUGS.users, label: tt.users_title, icon: 'Users', type: 'view', target: ACCESS_SLUGS.users },
      { id: ACCESS_SLUGS.groups, label: tt.groups_title, icon: 'Shield', type: 'view', target: ACCESS_SLUGS.groups },
      { id: ACCESS_SLUGS.permissions, label: tt.perms_title, icon: 'KeyRound', type: 'view', target: ACCESS_SLUGS.permissions },
    ],
  }

  return { config, models: synthetic, navigation }
}

// ─────────────────────────────────────────────────────────────────────────────
// Script SQL das tabelas de acesso (criação + dados atuais do MetaBuilder)
// ─────────────────────────────────────────────────────────────────────────────

const q = (v: string) => `'${String(v).replace(/'/g, "''")}'`

/**
 * Comandos que criam as tabelas de acesso e gravam os dados atuais do MetaBuilder (sem o ";" final).
 * Podem rodar mais de uma vez: criar só se não existir e inserir só o que ainda não está lá.
 */
export function accessStatements(ast: AppAST): string[] {
  const a = ast.accessAdmin
  if (!a) return []
  const db = ast.dbStack
  const out: string[] = []
  const idCol = (name: string) =>
    db === 'oracle' ? `${name} NUMBER GENERATED BY DEFAULT ON NULL AS IDENTITY PRIMARY KEY`
    : db === 'mysql' ? `${name} INT AUTO_INCREMENT PRIMARY KEY`
    : db === 'sqlserver' ? `${name} INT IDENTITY(1,1) PRIMARY KEY`
    : `${name} SERIAL PRIMARY KEY`
  const text = (n: number) => (db === 'oracle' ? `VARCHAR2(${n})` : `VARCHAR(${n})`)
  const create = (table: string, body: string) =>
    db === 'sqlserver' ? `IF OBJECT_ID('${table}', 'U') IS NULL\nCREATE TABLE ${table} (\n${body}\n)`
    : db === 'oracle' ? `CREATE TABLE ${table} (\n${body}\n)`
    : `CREATE TABLE IF NOT EXISTS ${table} (\n${body}\n)`
  // insere só se a linha (pelas colunas-chave) ainda não existe: rodar duas vezes não duplica
  const insert = (table: string, cols: string[], vals: string[], keys: number[], also = '') => {
    const from = db === 'oracle' || db === 'mysql' ? ' FROM DUAL' : ''
    const where = keys.map(i => `${cols[i]} = ${q(vals[i])}`).join(' AND ')
    return `INSERT INTO ${table} (${cols.join(', ')}) SELECT ${vals.map(q).join(', ')}${from} WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${where})${also}`
  }

  const P = a.perms
  out.push(create(P.table, `  ${idCol(P.pk)},\n  ${P.roleCol} ${text(64)} NOT NULL,\n  ${P.viewCol} ${text(200)} NOT NULL,\n  ${P.levelCol} ${text(10)} NOT NULL`))
  if (a.groups.synthetic) out.push(create(a.groups.table, `  ${a.groups.pk} ${text(64)} PRIMARY KEY,\n  ${a.groups.nameCol} ${text(200)} NOT NULL`))
  if (a.link.kind === 'table' && a.link.synthetic) {
    out.push(create(a.link.table, `  ${idCol(a.link.pk)},\n  ${a.link.userCol} ${text(128)} NOT NULL,\n  ${a.link.roleCol} ${text(64)} NOT NULL`))
  }
  for (const r of a.seed.roles) out.push(insert(a.groups.table, [a.groups.pk, a.groups.nameCol], [r.id, r.name], [0]))
  // permissões dos grupos do projeto: só para os grupos que existem neste banco (num banco novo os grupos da plataforma não existem;
  // o primeiro administrador do app Java vem de MB_ADMIN_EMAIL/MB_ADMIN_PASSWORD)
  const groupExists = (roleId: string) => a.groups.synthetic ? '' : ` AND EXISTS (SELECT 1 FROM ${a.groups.table} WHERE ${db === 'postgres' ? `CAST(${a.groups.pk} AS TEXT)` : a.groups.pk} = ${q(roleId)})`
  for (const p of a.seed.permissions) out.push(insert(P.table, [P.roleCol, P.viewCol, P.levelCol], [p.roleId, p.viewSlug, p.level], [0, 1], groupExists(p.roleId)))
  if (a.link.kind === 'table' && a.link.synthetic) {
    for (const u of a.seed.userRoles) out.push(insert(a.link.table, [a.link.userCol, a.link.roleCol], [u.userId, u.roleId], [0, 1]))
  }
  return out
}

/** Quem roda o script como outro usuário do banco precisa dar acesso às tabelas ao usuário que o app usa. */
function connectionUser(conn: string | undefined): string | undefined {
  if (!conn) return undefined
  const m = conn.match(/^[a-z]+:\/\/([^:@/]+)/i)
  return m ? decodeURIComponent(m[1]) : undefined
}

export function accessSql(ast: AppAST): string {
  const a = ast.accessAdmin
  if (!a) return ''
  const db = ast.dbStack
  const tables = [a.perms.table, ...(a.groups.synthetic ? [a.groups.table] : []), ...(a.link.kind === 'table' && a.link.synthetic ? [a.link.table] : [])]
  const out: string[] = [
    `-- ARQUIVO GERADO pelo MetaBuilder — tabelas de acesso do app (permissões de telas${a.groups.synthetic ? ', grupos e vínculo usuário-grupo' : ''}).`,
    `-- Pode ser executado mais de uma vez (não duplica dados). Banco: ${db}.`,
    `-- Mais simples: na pasta do app, rode  npm run db:setup  (usa a conexão do .env.local).`,
    '',
    ...accessStatements(ast).map(s => s + ';'),
  ]
  // se o script rodar com um usuário administrador, o usuário do app precisa enxergar as tabelas novas
  const appUser = connectionUser(ast.dbConnectionString)
  if (appUser && (db === 'postgres' || db === 'mysql')) {
    out.push('', `-- Rodando como administrador? Libere as tabelas para o usuário do app (${appUser}):`)
    for (const t of tables) out.push(db === 'postgres' ? `-- GRANT SELECT, INSERT, UPDATE, DELETE ON ${t} TO "${appUser}";` : `-- GRANT SELECT, INSERT, UPDATE, DELETE ON ${t} TO '${appUser}'@'%';`)
    if (db === 'postgres') out.push(`-- GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appUser}";`)
  }
  if (db === 'oracle') out.push('', 'COMMIT;')
  return out.filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n') + '\n'
}
