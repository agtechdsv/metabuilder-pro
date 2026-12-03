/** Tipos de cli/recipients.js: destinatários "usuários e grupos do sistema" (e-mails e ids). */

export interface RecipientsAuthConfig {
  db_table_name?: string
  db_email_column?: string
  /** coluna do nome da pessoa (opcional; só enfeita o seletor de "Delegar") */
  db_name_column?: string
  /** chave da tabela de usuários (padrão "id") */
  users_pk_column?: string
  groups_table?: string
  groups_name_column?: string
  /** chave da tabela de grupos (padrão "id") */
  groups_pk_column?: string
  sync_legacy_groups?: boolean
  user_groups_type?: string
  user_role_column?: string
  user_roles_table?: string
  user_roles_user_col?: string
  user_roles_role_col?: string
}

export interface RecipientsArgs {
  data: Record<string, any>
  config: { auth?: RecipientsAuthConfig; roles?: Array<{ id: string; name: string }>; userRoles?: Array<{ role_id: string; external_user_id: string }> }
  query(sql: string, params?: any[]): Promise<any[]>
  dialect?: 'postgres' | 'oracle'
  log?: { warn?: (msg: string) => void }
}

export function resolveSystemRecipientEmails(args: RecipientsArgs): Promise<string>
export function resolveSystemRecipientIds(args: RecipientsArgs): Promise<string[]>

export function listSystemUsers(args: Omit<RecipientsArgs, 'data'>): Promise<Array<{ id: string; email: string; name: string }>>
