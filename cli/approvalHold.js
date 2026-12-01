'use strict'

/**
 * Aguardar aprovação: modo "gravar como pendente" (nível 1) e trava de edição/exclusão do registro enquanto aguarda.
 *
 * Nível 1 (em "Antes de editar" e "Antes de criar"): a gravação entra no banco, MENOS o campo de estado: ele grava o valor "enquanto aguarda"
 * (ex.: "Aguardando aprovação") e a tarefa guarda o valor pedido e o anterior. Em "Antes de criar" o registro ainda não existe: a tarefa nasce sem
 * chave (`awaitingKey`) e é ligada ao registro assim que ele é gravado (`bindCreated`, chamado no evento depois de criar). Aprovar aplica o valor pedido; rejeitar devolve o anterior (ou o valor de rejeição do bloco).
 * Os valores ficam no `ctx` da tarefa (JSON): nenhuma coluna nova no banco do cliente.
 *
 * Trava: com uma tarefa pendente (modo "pendente", com `lockEdits` ligado), editar ou excluir o registro é barrado ("Antes de editar/excluir" nos
 * apps exportados; no Agente, também antes de gravar). A aplicação da decisão é do próprio motor e não passa por essa trava.
 *
 * É um módulo à parte do núcleo (cli/bpmCore.js) para ele não crescer: recebe as funções de apoio do núcleo por `deps`.
 */
/** Quanto tempo a tarefa de "Antes de criar" espera a chave do registro (a gravação vem logo depois do pedido). */
const AWAITING_KEY_MS = 10 * 60 * 1000

module.exports = function approvalHold(deps) {
  const { approvalAssignees, safeIdent, pkOfRow, parseJson } = deps

  const has = (v) => v !== undefined && v !== null && String(v).trim() !== ''
  // Troca o valor do campo em TODAS as chaves que a linha já tem para ele (sem diferenciar maiúsculas: a tela costuma ter "status" e "STATUS" ao mesmo
  // tempo, e ao gravar as chaves iguais se juntam ficando com a ÚLTIMA). Se não há nenhuma, cria a chave. Nunca deixa uma variante com o valor antigo:
  // o valor "aguardando" se perdia, a gravação era barrada pela trava e o estado nunca mudava.
  const withField = (data, field, value) => {
    const out = { ...data }
    const wanted = String(field).toLowerCase()
    let found = false
    for (const k of Object.keys(out)) {
      if (k.toLowerCase() === wanted) { out[k] = value; found = true }
    }
    if (!found) out[field] = value
    return out
  }

  /**
   * Tarefas pendentes em modo "pendente" da tabela. Por padrão só as que TRAVAM o registro (trava ligada); com `includeUnlocked` também as de trava
   * desligada (para não abrir uma segunda tarefa para o mesmo registro).
   */
  async function activeLocks(core, table, includeUnlocked = false) {
    if (!core.approvalsEnabled() || !table) return []
    const rows = await core.approvalRead(
      () => core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name = ${core.ph(1)} ORDER BY created_at DESC ${core.limitSql(300)}`, [String(table)]),
      [],
    )
    const out = []
    for (const r of rows) {
      const t = await core.normRow(r)
      const ctx = parseJson(t.ctx, {})
      if (!ctx.mode || (ctx.lockEdits === false && !includeUnlocked)) continue
      out.push({
        id: t.id, title: t.title, recordPk: t.record_pk, requestedBy: t.requested_by, requestedByName: t.requested_by_name,
        createdAt: t.created_at, assignees: parseJson(t.assignees, { users: [], groups: [] }), ctx,
      })
    }
    return out
  }

  async function lockFor(core, table, row) {
    const pk = pkOfRow(row)
    if (pk === null || pk === undefined) return null
    return (await activeLocks(core, table)).find((l) => l.recordPk === pk) || null
  }

  const lockMessage = (lock) => `Este registro aguarda aprovação${lock && lock.requestedByName ? ` (pedido por ${lock.requestedByName})` : ''} e não pode ser alterado até a decisão.`

  /**
   * Nó de aprovação no modo "pendente", dentro de um fluxo "Antes de editar". Devolve { data, message } (os dados com o estado trocado) ou { block }
   * (configuração inválida: falha FECHADA, a alteração não é salva, em vez de passar sem a aprovação).
   */
  async function holdByState(core, node, table, data, actionType) {
    const d = (node && node.data) || {}
    const fail = (why) => ({ block: `Aprovação mal configurada: ${why}. A alteração não foi salva.` })
    if (!core.approvalsEnabled()) return fail('este ambiente não tem aprovações')
    const type = String(actionType).toUpperCase()
    const isCreate = type === 'BEFORE_INSERT'
    if (type !== 'BEFORE_UPDATE' && !isCreate) return fail('o modo "gravar como pendente" só vale em "Antes de editar" e "Antes de criar"')
    const field = safeIdent(d.approvalStateField)
    const pendingValue = has(d.approvalPendingValue) ? String(d.approvalPendingValue) : ''
    if (!field || !pendingValue) return fail('informe o campo de estado e o valor enquanto aguarda')
    const assignees = approvalAssignees(d)
    if (assignees.users.length === 0 && assignees.groups.length === 0) return fail('escolha quem aprova')
    const rejectValue = has(d.approvalRejectValue) ? String(d.approvalRejectValue) : null
    // registro novo não tem valor anterior: sem um valor de rejeição, rejeitar deixaria o campo vazio (pode violar a regra do banco)
    if (isCreate && rejectValue === null) return fail('em "Antes de criar" informe o valor se for rejeitado (o registro novo não tem valor anterior)')
    const pk = isCreate ? null : pkOfRow(data)
    if (!isCreate && (pk === null || pk === undefined)) return fail('o registro não tem chave')

    // edição: o registro como está no banco AGORA é o anterior (a edição ainda não foi gravada). Criação: não há anterior
    let previous
    if (!isCreate) {
      const rows = await core.executeQuery(`SELECT * FROM "${safeIdent(table)}" WHERE ${core.idCol()} = ${core.ph(1)} ${core.limitSql(1)}`, [core.rowField(data, 'id')])
      previous = rows.length ? core.rowField(await core.normRowKeepCase(rows[0]), field) : undefined
    }
    const sent = core.rowField(data, field)
    const requested = sent === undefined ? previous : sent
    const swapped = withField(data, field, pendingValue)
    try {
      const keys = Object.keys(swapped).filter((k) => k.toLowerCase() === field.toLowerCase())
      core.log.info(`[BPM] Aprovação em modo pendente: campo "${field}" ${JSON.stringify(sent === undefined ? null : sent)} -> "${pendingValue}" (chaves trocadas: ${keys.join(', ') || '(nova)'})`)
    } catch (e) { /* só diagnóstico */ }

    // já aguarda (trava desligada e a pessoa edita de novo): mantém o estado pendente e não abre outra tarefa
    if (!isCreate && (await activeLocks(core, table, true)).some((l) => l.recordPk === pk && l.ctx.stateField === field)) {
      return { data: swapped, message: 'Este registro já aguarda aprovação.' }
    }

    const extraCtx = {
      mode: 'pending', stateField: field, pendingValue,
      requestedValue: requested === undefined ? null : requested,
      previousValue: previous === undefined ? null : previous,
      rejectValue,
      lockEdits: d.approvalLockEdits !== false,
      // a gravação que vem logo depois deste "Antes de editar" (com o valor "aguardando") passa UMA vez pela trava de escrita do Agente
      awaitingSave: !isCreate,
      // criação: a tarefa será ligada ao registro quando ele existir; a assinatura ajuda a reconhecê-lo se houver mais de uma criação ao mesmo tempo
      ...(isCreate ? { awaitingKey: true, createSig: createSignature(core, data, field) } : {}),
    }
    const made = await core.requestApproval(node, table, withField(data, field, requested), extraCtx)
    if (!made) return fail('não foi possível pedir a aprovação')
    return { data: swapped, message: has(d.approvalHoldMessage) ? String(d.approvalHoldMessage) : `Enviado para aprovação. O campo ${field} ficou como "${pendingValue}" até a decisão.` }
  }

  /** Valores simples que o usuário mandou (menos o campo de estado e os detalhes): servem para reconhecer o registro criado. */
  function createSignature(core, data, stateField) {
    const sig = {}
    for (const [k, v] of Object.entries(data || {})) {
      if (Object.keys(sig).length >= 12) break
      if (k.startsWith('_') || k.toLowerCase() === String(stateField).toLowerCase() || v === null || v === undefined || typeof v === 'object') continue
      sig[k] = v
    }
    return sig
  }

  /**
   * Depois de criar (evento INSERT): liga ao registro novo a tarefa de "Antes de criar" que estava esperando a chave. Só considera tarefas do mesmo
   * pedinte, da mesma tabela e recentes; com mais de uma candidata, escolhe a que bate com os valores gravados. Nunca lança (não pode derrubar a criação).
   */
  async function bindCreated(core, table, row, actor) {
    try {
      if (!core.approvalsEnabled()) return
      const pk = pkOfRow(row)
      if (pk === null || pk === undefined) return
      const rows = await core.approvalRead(
        () => core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name = ${core.ph(1)} AND record_pk IS NULL ORDER BY created_at DESC ${core.limitSql(20)}`, [String(table)]),
        [],
      )
      const limit = Date.now() - AWAITING_KEY_MS
      const candidates = []
      for (const r of rows) {
        const t = await core.normRow(r)
        const ctx = parseJson(t.ctx, {})
        if (ctx.mode !== 'pending' || !ctx.awaitingKey) continue
        if (has(t.record_pk)) continue // já ligada a um registro
        if (new Date(t.created_at).getTime() < limit) continue
        if (actor && actor.id && t.requested_by && String(actor.id) !== String(t.requested_by)) continue
        candidates.push({ id: t.id, ctx })
      }
      const matches = (c) => Object.entries(c.ctx.createSig || {}).every(([k, v]) => core.sameValue(core.rowField(row, k), v))
      const chosen = candidates.length === 1 ? candidates[0] : candidates.find(matches)
      if (!chosen) return
      const ctx = { ...chosen.ctx, awaitingKey: false }
      delete ctx.createSig
      const done = await core.executeQuery(`UPDATE mb_approval_tasks SET record_pk = ${core.ph(1)}, ctx = ${core.ph(2)} WHERE id = ${core.ph(3)} AND record_pk IS NULL`, [pk, JSON.stringify(ctx), chosen.id])
      await core.executeQuery(`UPDATE mb_approval_history SET record_pk = ${core.ph(1)} WHERE task_id = ${core.ph(2)}`, [pk, chosen.id])
      return done
    } catch (e) {
      core.log.error(`[BPM] Não foi possível ligar a aprovação ao registro criado: ${e && e.message ? e.message : e}`)
    }
  }

  /**
   * Decisão de uma tarefa no modo "pendente": aprovar aplica o valor pedido; rejeitar devolve o anterior (ou o valor de rejeição). Só mexe no campo de
   * estado e só se ele ainda estiver com o valor "enquanto aguarda" (se mudou, nada é aplicado). Depois dispara os "Ao editar" do registro.
   * Devolve um aviso (texto) quando não aplicou, ou null.
   */
  async function applyStateDecision(core, task, ctx, decision, actor) {
    const table = safeIdent(task.table_name)
    const field = safeIdent(ctx.stateField)
    const pk = task.record_pk
    if (!table || !field || pk === null || pk === undefined) return 'A tarefa não tem o registro ou o campo de estado: nada foi aplicado.'
    const select = () => core.executeQuery(`SELECT * FROM "${table}" WHERE ${core.idCol()} = ${core.ph(1)} ${core.limitSql(1)}`, [pk])
    const rows = await select()
    if (!rows.length) return 'O registro não existe mais: nada foi aplicado.'
    const before = await core.normRowKeepCase(rows[0])
    const current = core.rowField(before, field)
    if (!core.sameValue(current, ctx.pendingValue)) return `O campo ${field} mudou durante a espera ("${current === null || current === undefined ? '' : current}"): nada foi aplicado ao registro.`
    const target = decision === 'approved' ? ctx.requestedValue : (has(ctx.rejectValue) ? ctx.rejectValue : ctx.previousValue)
    await core.executeQuery(`UPDATE "${table}" SET "${field}" = ${core.ph(1)} WHERE ${core.idCol()} = ${core.ph(2)}`, [target === undefined ? null : target, pk])
    const after = await select()
    // os fluxos "Ao editar" do registro veem o estado novo (aprovado: o pedido de verdade; rejeitado: o de antes)
    await core.processEvent(task.table_name, 'UPDATE', after.length ? await core.normRowKeepCase(after[0]) : { ...before, [field]: target }, before, actor)
    return null
  }

  /**
   * Verificação de escrita (só o Agente a usa, antes de gravar): no Agente o "Antes de editar" é chamado pela TELA e a gravação vem depois, então a trava
   * precisa valer também na gravação. A primeira gravação que traz o campo de estado com o valor "aguardando" (a que segue o pedido) passa uma vez; qualquer
   * outra edição de um registro travado é barrada. Devolve a mensagem de bloqueio ou null. Nos apps exportados a trava é a do gancho "Antes de editar".
   */
  async function checkWrite(core, table, row, pk) {
    if (!core.approvalsEnabled() || pk === undefined || pk === null || pk === '') return null
    const lock = await lockFor(core, table, { id: pk })
    if (!lock) return null
    const field = lock.ctx.stateField
    const carriesPending = !!field && core.sameValue(core.rowField(row || {}, field), lock.ctx.pendingValue)
    if (lock.ctx.awaitingSave && carriesPending) {
      await core.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${core.ph(1)} WHERE id = ${core.ph(2)}`, [JSON.stringify({ ...lock.ctx, awaitingSave: false }), lock.id])
      return null
    }
    // diagnóstico: por que esta gravação foi barrada (aparece no log do Agente)
    try {
      const sent = core.rowField(row || {}, field)
      core.log.warn(`[BPM] Trava barrou a gravação de ${table} (registro ${pk}): campo "${field}" veio ${sent === undefined ? 'AUSENTE' : `"${sent}"`}, o valor "aguardando" é "${lock.ctx.pendingValue}", libera uma gravação=${lock.ctx.awaitingSave ? 'sim' : 'NÃO (já usada)'}. Colunas recebidas: ${Object.keys(row || {}).join(', ') || '(nenhuma)'}.`)
    } catch (e) { /* só diagnóstico */ }
    return lockMessage(lock)
  }

  /** "Travas da tabela": os registros pendentes (todos, ou só o da chave `pk`), para a lista (cadeado) e para a tela do registro (somente leitura). */
  async function listLocks(core, data, actor) {
    const table = safeIdent(data && data.table)
    if (!table) return { locks: [] }
    let locks = await activeLocks(core, data.table)
    if (data.pk !== undefined && data.pk !== null && data.pk !== '') locks = locks.filter((l) => l.recordPk === String(data.pk))
    return {
      locks: locks.map((l) => ({
        pk: l.recordPk, taskId: l.id, title: l.title, requestedBy: l.requestedByName || l.requestedBy || '', requestedById: l.requestedBy || '', createdAt: l.createdAt,
        approvers: { groups: l.assignees.groups || [], users: l.assignees.users || [] }, canCancel: !!actor && !!l.requestedBy && actor.id === l.requestedBy,
      })),
    }
  }

  return { activeLocks, lockFor, lockMessage, holdByState, applyStateDecision, listLocks, checkWrite, bindCreated }
}
