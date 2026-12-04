'use strict'

/**
 * Aguardar aprovação: modo "só gravar após aprovar" (nível 2, retenção). Docs: docs/bpm-plano-evolucao.md (H3).
 *
 * Nada é gravado no banco até a aprovação. Em "Antes de criar", "Antes de editar" e "Antes de excluir" o bloco guarda a PROPOSTA na tarefa (o
 * registro inteiro, com os detalhes e subdetalhes como um conjunto, como a tela mandou) e devolve "retido" ao chamador, que não grava.
 * Aprovar executa a gravação pela porta `writer` (uma transação) e dispara os fluxos "Ao criar/editar/excluir"; rejeitar descarta a proposta.
 * Se o registro mudou durante a espera, a política do bloco decide: cancelar a tarefa e avisar quem pediu (padrão) ou deixar o aprovador decidir
 * vendo o que mudou (precisa confirmar). Tudo fica no `ctx` da tarefa (JSON): nenhuma coluna nova no banco do cliente.
 *
 * Porta `writer` (do ambiente): { needsOps?, apply({ action, table, pk, proposal, ops, actor }) -> { results: [{ action, table, row, oldRow }] } }.
 *  - Agente: `needsOps` (a gravação real é montada pela tela DEPOIS do pedido: o Agente a captura em `interceptWrite` e guarda as operações);
 *  - app exportado: aplica direto da proposta (o gancho recebe o documento completo e não grava).
 *
 * É um módulo à parte do núcleo (cli/bpmCore.js) para ele não crescer: recebe as funções de apoio do núcleo por `deps`.
 */

/** Quanto tempo a tarefa espera a gravação da tela (Agente): depois disso a gravação "não chegou". */
const AWAITING_OPS_MS = 10 * 60 * 1000
const MAX_BYTES = 1000000
const MAX_COLUMNS = 200
const ACTIONS = { BEFORE_INSERT: 'create', BEFORE_UPDATE: 'update', BEFORE_DELETE: 'delete' }
const EVENT_OF = { insert: 'INSERT', update: 'UPDATE', delete: 'DELETE' }

module.exports = function approvalRetain(deps) {
  const { approvalAssignees, safeIdent, pkOfRow, parseJson } = deps

  const has = (v) => v !== undefined && v !== null && String(v).trim() !== ''
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  /** Colunas simples de um registro (sem objetos, sem as marcas internas `_...`): é o que se compara e o que vai ao SQL. */
  function scalars(row, max = MAX_COLUMNS) {
    const out = {}
    for (const [k, v] of Object.entries(row || {})) {
      if (Object.keys(out).length >= max) break
      if (k.startsWith('_')) continue
      if (v instanceof Date) { out[k] = v.toISOString(); continue }
      if (v !== null && typeof v === 'object') continue
      out[k] = v
    }
    return out
  }

  /** A proposta como a tela mandou: tudo, menos as marcas internas do motor (`_bpm...`). Os detalhes (`_details`) ficam. */
  function stripInternal(data) {
    const out = {}
    for (const [k, v] of Object.entries(data || {})) if (!k.startsWith('_bpm')) out[k] = v
    return out
  }

  /** Operações de uma gravação simples (um registro), no formato do `save_document` do Agente. */
  function plainOps(action, table, data, pk) {
    if (action === 'create') return [{ ref: 'm0', action: 'insert', table, data: scalars(data), pk: 'id' }]
    if (action === 'update') return [{ ref: 'm0', action: 'update', table, data: scalars(data), idColumn: 'id', idValue: pk }]
    return [{ ref: 'm0', action: 'delete', table, idColumn: 'id', idValue: pk }]
  }

  async function readRecord(core, table, pk) {
    const rows = await core.executeQuery(`SELECT * FROM "${safeIdent(table)}" WHERE ${core.idCol()} = ${core.ph(1)} ${core.limitSql(1)}`, [pk])
    return rows.length ? core.normRowKeepCase(rows[0]) : null
  }

  /**
   * Nó de aprovação no modo "reter", dentro de um fluxo "Antes de criar/editar/excluir". Devolve { held: { taskId }, message } ou { block }
   * (configuração inválida ou ambiente sem como gravar depois: falha FECHADA, a alteração não é salva em vez de passar sem a aprovação).
   */
  async function request(core, node, table, data, actionType, primaryId = null) {
    const d = (node && node.data) || {}
    const fail = (why) => ({ block: `Aprovação mal configurada: ${why}. A alteração não foi salva.` })
    if (!core.approvalsEnabled()) return fail('este ambiente não tem aprovações')
    if (!core.canApplyHeld()) return fail('este ambiente não consegue gravar depois da aprovação')
    const action = ACTIONS[String(actionType).toUpperCase()]
    if (!action) return fail('o modo "só gravar após aprovar" só vale em "Antes de criar", "Antes de editar" e "Antes de excluir"')
    const assignees = approvalAssignees(d)
    if (assignees.users.length === 0 && assignees.groups.length === 0) return fail('escolha quem aprova')
    const pk = action === 'create' ? null : pkOfRow(data)
    if (action !== 'create' && pk === null) return fail('o registro não tem chave')

    // 2º fluxo (ou seguinte) que também pede aprovação para a MESMA gravação: não guarda a proposta (ela fica na tarefa principal), só espera a decisão
    if (primaryId) {
      const made2 = await core.requestApproval(node, table, data, {
        mode: 'hold', action, primary: String(primaryId), lockEdits: d.approvalLockEdits !== false,
        conflictPolicy: d.approvalConflictPolicy === 'notify' ? 'notify' : 'cancel', conflictScope: d.approvalConflictScope === 'any' ? 'any' : 'proposal',
      })
      if (!made2) return fail('não foi possível pedir a aprovação')
      return { held: { taskId: made2.taskId }, message: has(d.approvalHoldMessage) ? String(d.approvalHoldMessage) : 'Enviado para aprovação. A alteração só será gravada depois da aprovação.' }
    }
    const proposal = stripInternal(data)
    if (Buffer.byteLength(JSON.stringify(proposal)) > MAX_BYTES) return fail('a alteração é grande demais para ficar retida')
    let baseline = null
    if (action === 'update') {
      const current = await readRecord(core, table, pk)
      if (!current) return fail('o registro não existe mais')
      baseline = scalars(current)
    }

    const needsOps = !!core.ports.writer.needsOps
    const extra = {
      mode: 'hold', action, proposal, baseline,
      lockEdits: d.approvalLockEdits !== false,
      conflictPolicy: d.approvalConflictPolicy === 'notify' ? 'notify' : 'cancel',
      conflictScope: d.approvalConflictScope === 'any' ? 'any' : 'proposal',
      // Agente: a gravação real vem da tela logo depois deste pedido e é capturada (interceptWrite); a exclusão é montada aqui
      ...(needsOps ? (action === 'delete' ? { ops: plainOps('delete', table, null, pk) } : { awaitingOps: true }) : {}),
    }
    const made = await core.requestApproval(node, table, data, extra)
    if (!made) return fail('não foi possível pedir a aprovação')
    const message = has(d.approvalHoldMessage) ? String(d.approvalHoldMessage) : 'Enviado para aprovação. A alteração só será gravada depois da aprovação.'
    return { held: { taskId: made.taskId }, message }
  }

  /**
   * Agente: a gravação que a tela faz logo depois do pedido (insert/update simples ou `save_document`) NÃO é executada: vira a proposta da tarefa.
   * `w` = { table, action: 'create' | 'update', pk?, data?, ops?, check? }. Devolve { taskId, message } quando reteve, ou null (gravação normal).
   */
  async function interceptWrite(core, w, actor) {
    if (!core.approvalsEnabled() || !actor || !actor.id || !w || !w.table) return null
    const rows = await core.approvalRead(
      () => core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE status = 'pending' AND table_name = ${core.ph(1)} ORDER BY created_at DESC ${core.limitSql(20)}`, [String(w.table)]),
      [],
    )
    const limit = Date.now() - AWAITING_OPS_MS
    let chosen = null
    for (const r of rows) {
      const t = await core.normRow(r)
      const ctx = parseJson(t.ctx, {})
      if (ctx.mode !== 'hold' || !ctx.awaitingOps || ctx.action !== w.action) continue
      if (String(t.requested_by) !== String(actor.id)) continue
      if (new Date(t.created_at).getTime() < limit) continue
      if (w.action === 'update' && String(t.record_pk) !== String(w.pk)) continue
      if (!chosen || String(t.created_at) >= String(chosen.t.created_at)) chosen = { t, ctx } // a mais recente
    }
    if (!chosen) return null
    if (typeof w.check === 'function') await w.check() // permissões de quem propõe (usuário final): se recusar, lança e nada fica retido
    const ops = Array.isArray(w.ops) && w.ops.length ? w.ops : plainOps(w.action, w.table, w.data, w.pk)
    const next = { ...chosen.ctx, ops }
    delete next.awaitingOps
    const json = JSON.stringify(next)
    if (Buffer.byteLength(json) > MAX_BYTES * 2) throw new Error('A alteração é grande demais para ficar retida.')
    await core.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${core.ph(1)} WHERE id = ${core.ph(2)}`, [json, chosen.t.id])
    return { taskId: chosen.t.id, message: 'Enviado para aprovação. A alteração só será gravada depois da aprovação.' }
  }

  /**
   * O registro mudou desde o pedido? Só vale na edição. Compara o que a proposta mexe (padrão) ou todas as colunas, com o valor de quando o pedido foi
   * feito. Devolve { fields } (colunas que mudaram), { missing: true } (o registro sumiu) ou null.
   */
  async function conflictOf(core, task, ctx) {
    if (ctx.action !== 'update' || !ctx.baseline) return null
    const current = await readRecord(core, task.table_name, task.record_pk)
    if (!current) return { missing: true, fields: [] }
    const keys = ctx.conflictScope === 'any' ? Object.keys(ctx.baseline) : Object.keys(scalars(ctx.proposal)).filter((k) => Object.keys(ctx.baseline).some((b) => b.toLowerCase() === k.toLowerCase()))
    const fields = keys.filter((k) => k.toLowerCase() !== 'id' && !core.sameValue(core.rowField(ctx.baseline, k), core.rowField(current, k)))
    return fields.length ? { fields } : null
  }

  /** Quantos itens há em cada tabela de detalhe da proposta (itens e subitens somados por tabela), para a tela mostrar "3 itens em pedido_itens". */
  function detailCounts(proposal, ctx) {
    const counts = new Map()
    // app exportado: o documento inteiro (mestre + itens + subitens) fica em ctx.ops; a primeira operação é o mestre
    if (ctx && ctx.opsKind === 'document' && Array.isArray(ctx.ops)) {
      for (const op of ctx.ops.slice(1)) {
        const name = String((op && op.table) || 'detalhe')
        counts.set(name, (counts.get(name) || 0) + 1)
      }
      return [...counts].map(([table, count]) => ({ table, count }))
    }
    const walk = (rows) => {
      for (const d of Array.isArray(rows) ? rows : []) {
        if (!d || typeof d !== 'object') continue
        const name = String(d.model_name || d.table || 'detalhe')
        counts.set(name, (counts.get(name) || 0) + 1)
        walk(d._details)
      }
    }
    walk(proposal && proposal._details)
    return [...counts].map(([table, count]) => ({ table, count }))
  }

  /**
   * Detalhe de uma tarefa retida para a tela do aprovador: o que muda (valor de HOJE no banco contra o proposto), o que mudou desde o pedido (conflito) e
   * quantos itens a proposta leva. Devolve null se a tarefa não é do modo "reter".
   */
  async function detailOf(core, task) {
    let ctx = parseJson(task.ctx, {})
    if (ctx.mode !== 'hold') return null
    // aprovação "secundária" (outro fluxo pediu para a mesma gravação): mostra a proposta da tarefa principal
    if (ctx.primary) {
      const g = await groupOf(core, task, ctx)
      if (g) { task = { ...g.primary.t, status: task.status }; ctx = g.primary.ctx }
    }
    const proposal = ctx.proposal || {}
    let current = null
    if (ctx.action !== 'create' && task.record_pk !== null && task.record_pk !== undefined && task.status === 'pending') {
      try { current = await readRecord(core, task.table_name, task.record_pk) } catch (e) { current = null }
    }
    const conflict = task.status === 'pending' ? await conflictOf(core, task, ctx).catch(() => null) : null
    const conflicted = new Set(((conflict && conflict.fields) || []).map((f) => f.toLowerCase()))
    const changes = []
    if (ctx.action === 'delete') {
      for (const [field, before] of Object.entries(scalars(current || ctx.baseline || {}))) changes.push({ field, before, after: null, conflict: false })
    } else {
      for (const [field, after] of Object.entries(scalars(proposal))) {
        if (field.toLowerCase() === 'id' && ctx.action === 'update') continue
        const before = current ? core.rowField(current, field) : (ctx.action === 'update' ? core.rowField(ctx.baseline || {}, field) : null)
        const clean = before === undefined ? null : before
        if (ctx.action === 'update' && core.sameValue(clean, after)) continue // não muda nada neste campo
        changes.push({ field, before: clean, after, conflict: conflicted.has(field.toLowerCase()) })
      }
    }
    return {
      kind: 'hold', action: ctx.action, changes: changes.slice(0, 100), details: detailCounts(proposal, ctx),
      conflict: conflict ? { fields: conflict.fields, missing: !!conflict.missing } : null,
      conflictPolicy: ctx.conflictPolicy || 'cancel', awaitingOps: !!ctx.awaitingOps,
    }
  }

  /**
   * Vários fluxos "Antes de..." pedindo aprovação para a MESMA gravação: a primeira tarefa é a principal (guarda a proposta e as operações) e as demais
   * apontam para ela (ctx.primary); a principal lista as outras (ctx.peers). Devolve { primary: { t, ctx }, all: [{ t, ctx }] } ou null (tarefa sozinha).
   */
  async function groupOf(core, task, ctx) {
    const primaryId = ctx.primary || ((Array.isArray(ctx.peers) && ctx.peers.length) ? task.id : null)
    if (!primaryId) return null
    const load = async (id) => {
      if (String(id) === String(task.id)) return { t: task, ctx }
      const rows = await core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${core.ph(1)}`, [String(id)])
      if (!rows.length) return null
      const t = await core.normRow(rows[0])
      return { t, ctx: parseJson(t.ctx, {}) }
    }
    const primary = await load(primaryId)
    if (!primary) return null
    const all = [primary]
    for (const id of Array.isArray(primary.ctx.peers) ? primary.ctx.peers : []) { const x = await load(id); if (x) all.push(x) }
    return { primary, all }
  }

  /** Guarda na tarefa principal a lista das secundárias (depois que o pedido terminou de passar por todos os fluxos). */
  async function linkGroup(core, primaryId, peerIds) {
    if (!primaryId || !peerIds.length) return
    const rows = await core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${core.ph(1)}`, [String(primaryId)])
    if (!rows.length) return
    const t = await core.normRow(rows[0])
    const ctx = parseJson(t.ctx, {})
    const ids = [String(primaryId), ...peerIds.map(String)]
    await core.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${core.ph(1)} WHERE id = ${core.ph(2)}`, [JSON.stringify({ ...ctx, peers: peerIds.map(String), part: 1, parts: ids.length }), t.id])
    // cada tarefa sabe qual é a sua parte ("Aprovação 2 de 3 deste pedido")
    for (let i = 1; i < ids.length; i++) {
      const r = await core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${core.ph(1)}`, [ids[i]])
      if (!r.length) continue
      const pt = await core.normRow(r[0])
      await core.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${core.ph(1)} WHERE id = ${core.ph(2)}`, [JSON.stringify({ ...parseJson(pt.ctx, {}), part: i + 1, parts: ids.length }), pt.id])
    }
  }

  /** Cancela as tarefas pendentes dadas (rejeição de uma delas, cancelamento do pedido ou bloqueio por outro fluxo). Não avisa ninguém. */
  async function cancelTasks(core, tasks, actor, text) {
    for (const t of tasks) {
      if (!t || t.status !== 'pending') continue
      await core.executeQuery(
        `UPDATE mb_approval_tasks SET status = 'cancelled', decided_by = ${core.ph(1)}, decided_by_name = ${core.ph(2)}, decided_at = ${core.ph(3)}, decision_comment = ${core.ph(4)} WHERE id = ${core.ph(5)} AND status = 'pending'`,
        [actor ? actor.id : null, actor ? (actor.name || actor.email || null) : null, new Date().toISOString(), String(text).slice(0, 1000), t.id],
      )
      await core.addApprovalHistory(t, 'cancelled', actor, text)
    }
  }

  /** Bloqueio (ou erro) de outro fluxo depois que alguns já tinham pedido aprovação: ninguém vai gravar, então as tarefas criadas não valem. */
  async function discardIds(core, ids) {
    for (const id of ids) {
      const rows = await core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${core.ph(1)}`, [String(id)])
      if (rows.length) await cancelTasks(core, [await core.normRow(rows[0])], null, 'Pedido bloqueado por outro fluxo: nada foi retido.')
    }
  }

  /** Aviso (e-mail) a quem pediu. Falha no envio não desfaz nada. */
  async function notifyRequester(core, task, subject, text) {
    try {
      if (!task.requested_by) return
      const rec = core.ports.recipients
      const to = rec && typeof rec.resolveSystem === 'function' ? ((await rec.resolveSystem({ emailGroupsUsers: { __usuarios: [String(task.requested_by)] } })) || '') : ''
      if (!to || !core.ports.mail || typeof core.ports.mail.send !== 'function') return
      await core.ports.mail.send({ to, subject: String(subject).slice(0, 200), body: `<p style="margin: 0 0 12px 0;">${esc(text)}</p>`, template: 'modern' })
    } catch (e) {
      core.log.error(`[BPM] Erro ao avisar quem pediu a aprovação: ${e && e.message ? e.message : e}`)
    }
  }

  const conflictText = (c) => (c.missing ? 'o registro não existe mais' : `o registro mudou durante a espera (${c.fields.join(', ')})`)

  /**
   * Antes de decidir "aprovar" uma tarefa retida: se o registro mudou, aplica a política. Devolve:
   *  - null: pode aprovar normalmente;
   *  - { needsConfirm, conflict }: política "avisar o gerente" e ainda sem confirmação (a tarefa continua pendente);
   *  - { cancelled, warning }: política "cancelar": a tarefa foi cancelada, nada foi gravado e quem pediu foi avisado.
   */
  async function resolveConflict(core, task, ctx, actor, confirmConflict, alsoCancel = []) {
    const conflict = await conflictOf(core, task, ctx)
    if (!conflict) return null
    if (ctx.conflictPolicy === 'notify' && !conflict.missing) {
      if (confirmConflict) return null
      return { needsConfirm: true, conflict }
    }
    const warning = `Tarefa cancelada: ${conflictText(conflict)}. A alteração não foi gravada.`
    // a tarefa principal já pode estar aprovada (a decisão que chegou agora é de uma secundária): só cancela as que ainda estão pendentes
    await cancelTasks(core, [task, ...alsoCancel.filter((x) => x.id !== task.id)], actor, warning)
    await notifyRequester(core, task, `Aprovação cancelada: ${task.title}`, `${warning} Faça o pedido de novo se ainda for necessário.`)
    return { cancelled: true, warning }
  }

  /**
   * Aprovou: executa a gravação pela porta `writer` (UMA transação) e devolve os resultados. Lança se não puder gravar (o chamador desfaz a decisão).
   */
  async function apply(core, task, ctx, actor) {
    if (ctx.awaitingOps) throw new Error('A gravação deste pedido não chegou ao Agente (a tela fechou antes de salvar). Rejeite a tarefa e peça para refazer.')
    if (ctx.action !== 'delete' && !ctx.proposal) throw new Error('A tarefa não guardou a alteração.')
    const out = await core.ports.writer.apply({ action: ctx.action, table: task.table_name, pk: task.record_pk, proposal: ctx.proposal, ops: ctx.ops, opsKind: ctx.opsKind, actor })
    return Array.isArray(out && out.results) ? out.results : []
  }

  /**
   * App exportado: o pedido retido nasceu da gravação de um DOCUMENT (mestre + itens + subitens). O gancho do mestre só recebe os campos do mestre,
   * então o documento inteiro (as operações como a tela mandou) é anexado à tarefa aqui, para a aprovação gravar o conjunto e não só o mestre.
   * Passou do limite de tamanho: lança (quem chamou desfaz tudo e nada é gravado nem fica retido pela metade).
   */
  async function attachOps(core, taskId, ops) {
    if (!Array.isArray(ops) || ops.length === 0) return false
    const rows = await core.executeQuery(`SELECT * FROM mb_approval_tasks WHERE id = ${core.ph(1)}`, [taskId])
    const t = rows.length ? await core.normRow(rows[0]) : null
    if (!t || t.status !== 'pending') throw new Error('A tarefa de aprovação não foi encontrada para guardar os itens.')
    const ctx = parseJson(t.ctx, {})
    if (ctx.mode !== 'hold') return false
    const json = JSON.stringify({ ...ctx, ops, opsKind: 'document' })
    if (Buffer.byteLength(json) > MAX_BYTES * 2) throw new Error('A alteração (com os itens) é grande demais para ficar retida.')
    await core.executeQuery(`UPDATE mb_approval_tasks SET ctx = ${core.ph(1)} WHERE id = ${core.ph(2)}`, [json, taskId])
    return true
  }

  /** Depois de gravar: dispara "Ao criar/editar/excluir" como se quem pediu tivesse gravado (sem pedir aprovação de novo: os "Antes de..." não rodam). */
  async function emitEvents(core, task, results, actor) {
    const who = task.requested_by ? { id: task.requested_by, name: task.requested_by_name || undefined } : actor
    for (const r of results) {
      const type = EVENT_OF[r.action]
      const row = r.action === 'delete' ? r.oldRow : r.row
      if (!type || !row) continue
      try { await core.processEvent(r.table, type, row, r.action === 'update' ? (r.oldRow || null) : null, who) } catch (e) { core.log.error(`[BPM] Erro ao processar ${type} depois da aprovação: ${e && e.message ? e.message : e}`) }
    }
  }

  return { groupOf, linkGroup, cancelTasks, discardIds, request, interceptWrite, attachOps, conflictOf, resolveConflict, apply, emitEvents, notifyRequester, detailOf, plainOps, scalars }
}
