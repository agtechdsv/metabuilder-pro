import { readClientUser } from './endUserAuth'

/**
 * Ajudantes das páginas do runtime (componentes de servidor).
 *
 * A página NÃO entrega o secret_token ao navegador e as decisões de acesso usam a sessão assinada do usuário final,
 * não o cookie `client_session_*` (que o navegador escreve e, portanto, qualquer um forja).
 */

/** O projeto como pode ir ao navegador: sem o secret_token. */
export function publicProject<T extends Record<string, any>>(project: T): T {
  if (!project || !('secret_token' in project)) return project
  const { secret_token: _removed, ...rest } = project
  return rest as T
}

/**
 * O projeto como vai ao navegador das telas do app: sem o secret_token e SEM o menu bruto (`navigation`). O menu que o app usa
 * vai à parte, já filtrado pelas permissões de quem está vendo; o bruto entregava o nome de todas as telas até a quem ainda nem tinha
 * entrado, ou a quem não tem permissão nelas.
 */
export function browserProject<T extends Record<string, any>>(project: T): Omit<T, 'navigation'> {
  const { navigation: _menu, ...rest } = publicProject(project) as any
  return rest
}

/** Token que pode ser entregue a componentes do navegador: sempre '' (o servidor coloca o token nos comandos). */
export const browserToken = (_project: { secret_token?: string | null }): string => ''

interface CookieReader { get(name: string): { value: string } | undefined }

/**
 * Valor do cookie de sessão do usuário final no formato que as páginas já interpretam
 * (`JSON.parse(decodeURIComponent(valor))`), vindo da sessão assinada; sem ela, undefined.
 */
export function clientSessionCookie(cookies: CookieReader, projectId: string): string | undefined {
  const user = readClientUser(cookies, projectId, true)
  return user ? encodeURIComponent(JSON.stringify(user)) : undefined
}
