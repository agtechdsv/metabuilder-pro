import React from "react";
import { UserCheck } from "lucide-react";
import { SystemVariableOptions } from "../SystemVariableOptions";
import { ApprovalModeSection } from "./ApprovalModeSection";

/**
 * Bloco "Aguardar aprovação": o fluxo para aqui e espera alguém decidir. Quem aprova usa a MESMA escolha do e-mail
 * (grupos inteiros ou usuários específicos, guardada em emailGroupsUsers) e também recebe o e-mail de aviso.
 */
export function ApprovalPropertiesPanel(props: any) {
  const { selectedNode, updateNodeData, t, roles, openGroupUsersModal } = props;
  const dbModels: any[] = props.dbModels || [];
  const dbFields: any[] = props.dbFields || [];
  const title: string = selectedNode.data?.approvalTitle || '';
  const sel: Record<string, any> = selectedNode.data?.emailGroupsUsers || {};
  const allowSelf = !!selectedNode.data?.approvalAllowSelf;
  const stages: { emailGroupsUsers: Record<string, any> }[] = Array.isArray(selectedNode.data?.approvalStages) ? selectedNode.data.approvalStages : [];
  const setStages = (next: { emailGroupsUsers: Record<string, any> }[]) => updateNodeData(selectedNode.id, { approvalStages: next.length ? next : undefined });
  const majority = selectedNode.data?.approvalQuorumMode === 'majority';

  return (
    <div className="space-y-4 p-4 bg-violet-500/5 border border-violet-500/20 rounded-2xl">
      <h4 className="text-xs font-black text-violet-600 dark:text-violet-400 uppercase tracking-widest flex items-center gap-2">
        <UserCheck className="w-4 h-4" />
        {t('bpm.approval.panel_title', 'Aguardar aprovação')}
      </h4>
      <p className="text-[10px] text-neutral-500 leading-relaxed">
        {t('bpm.approval.intro', 'O fluxo para aqui e espera uma pessoa decidir. Se aprovar, segue pela saída verde; se rejeitar, pela vermelha.')}
      </p>

      <ApprovalModeSection {...props} />

      <div>
        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.approval.approvers', 'Quem pode aprovar')}</label>
        <p className="text-[9px] text-neutral-400 mb-2 leading-relaxed">
          {t('bpm.approval.approvers_desc', 'Escolha um perfil inteiro (qualquer pessoa do perfil pode aprovar) ou usuários específicos. Eles também recebem um e-mail de aviso.')}
        </p>
        <div className="flex flex-wrap gap-2">
          {(roles || []).length > 0 ? (roles as any[]).map((grupo: any) => {
            const selection = sel[grupo.name];
            const isSelected = !!selection;
            const status = isSelected ? (selection === 'all' ? `(${t('bpm.canvas.send_to_all', 'Todos')})` : `(${selection.length} sel.)`) : '';
            return (
              <button
                key={grupo.id}
                type="button"
                onClick={() => openGroupUsersModal(grupo)}
                className={`px-3 py-1 rounded-full text-[10px] font-bold transition-all border flex items-center gap-1 ${isSelected ? 'bg-violet-600 text-white border-violet-600 shadow-md shadow-violet-500/20' : 'bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-violet-300'}`}
              >
                {grupo.name}
                {status && <span className={isSelected ? 'text-violet-200 font-normal' : 'text-neutral-400 font-normal'}>{status}</span>}
              </button>
            );
          }) : <span className="text-[10px] text-neutral-400">{t('bpm.canvas.no_groups_found', 'Nenhum grupo encontrado')}</span>}
        </div>
      </div>

      <div>
        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.approval.quorum_title', 'Quantas aprovações são necessárias')}</label>
        <p className="text-[9px] text-neutral-400 mb-2 leading-relaxed">
          {t('bpm.approval.quorum_desc', 'Com 2 ou mais, pessoas diferentes precisam aprovar antes do fluxo seguir (ex.: 2 de 3 gerentes). Uma rejeição rejeita na hora. Deixe em branco para uma só aprovação.')}
        </p>
        <div className="flex gap-2 mb-2">
          {([['fixed', t('bpm.approval.quorum_fixed', 'Quantidade fixa')], ['majority', t('bpm.approval.quorum_majority', 'Maioria dos aprovadores')]] as const).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => updateNodeData(selectedNode.id, { approvalQuorumMode: mode === 'majority' ? 'majority' : undefined })}
              className={`px-3 py-1 rounded-full text-[10px] font-bold border transition-all ${(mode === 'majority') === majority ? 'bg-violet-600 text-white border-violet-600' : 'bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-violet-300'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {majority ? (
          <p className="text-[9px] text-violet-600 dark:text-violet-400 leading-relaxed">
            {t('bpm.approval.quorum_majority_desc', 'Quando o pedido é feito, o sistema conta as pessoas escolhidas acima (sem quem pediu, se o bloco não permitir aprovar o próprio pedido) e exige metade mais uma. O número fica gravado naquela tarefa.')}
          </p>
        ) : (
          <input
            type="number"
            min={2}
            max={20}
            value={selectedNode.data?.approvalQuorum ?? ''}
            onChange={(e) => updateNodeData(selectedNode.id, { approvalQuorum: e.target.value === '' ? undefined : Math.min(20, Math.max(2, Number(e.target.value))) })}
            className="w-24 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500"
          />
        )}
      </div>

      <div>
        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.approval.stages_title', 'Etapas seguintes (aprovação em sequência)')}</label>
        <p className="text-[9px] text-neutral-400 mb-2 leading-relaxed">
          {t('bpm.approval.stages_desc', 'Depois que os aprovadores acima concluírem, a tarefa passa para os aprovadores da etapa seguinte: clique num perfil para escolhê-lo inteiro ou só usuários específicos (cada etapa precisa de uma aprovação). O fluxo só segue pela saída verde na última etapa.')}
        </p>
        <div className="space-y-2">
          {stages.map((st, i) => (
            <div key={i} className="rounded-lg border border-violet-500/20 p-2 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-violet-600 dark:text-violet-400">{t('bpm.approval.stage_n', 'Etapa {n}').replace('{n}', String(i + 2))}</span>
                <button type="button" onClick={() => setStages(stages.filter((_, k) => k !== i))} className="text-[10px] text-red-500 font-bold hover:underline">{t('bpm.approval.stage_remove', 'Remover')}</button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(roles || []).map((grupo: any) => {
                  const selection = (st.emailGroupsUsers || {})[grupo.name];
                  const on = !!selection;
                  const status = on ? (selection === 'all' ? `(${t('bpm.canvas.send_to_all', 'Todos')})` : `(${selection.length} sel.)`) : '';
                  return (
                    <button key={grupo.id} type="button" onClick={() => openGroupUsersModal(grupo, i)} className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-1 ${on ? 'bg-violet-600 text-white border-violet-600' : 'bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-violet-300'}`}>
                      {grupo.name}
                      {status && <span className={on ? 'text-violet-200 font-normal' : 'text-neutral-400 font-normal'}>{status}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {stages.length < 5 && (
            <button type="button" onClick={() => setStages([...stages, { emailGroupsUsers: {} }])} className="text-[10px] font-bold text-violet-600 dark:text-violet-400 hover:underline">
              + {t('bpm.approval.stage_add', 'Adicionar etapa')}
            </button>
          )}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block">{t('bpm.approval.title_label', 'Título da tarefa')}</label>
          <select
            value=""
            onChange={(e) => {
              const val = e.target.value;
              if (!val) return;
              updateNodeData(selectedNode.id, { approvalTitle: title ? `${title} {{${val}}}` : `{{${val}}}` });
              e.target.value = '';
            }}
            className="bg-transparent border-none text-[9px] text-indigo-500 font-bold uppercase tracking-widest cursor-pointer focus:ring-0 w-28 text-right p-0"
          >
            <option value="" className="text-left text-neutral-900 dark:text-neutral-100 normal-case tracking-normal text-sm font-normal">{t('bpm.canvas.plus_variable', '+ Variável')}</option>
            <SystemVariableOptions t={t} queryNames={props.queryNames} />
            {[...dbModels].sort((a, b) => (a.display_name || a.db_table_name || a.name).localeCompare(b.display_name || b.db_table_name || b.name)).map((m: any) => {
              const tableName = m.display_name || m.db_table_name || m.name;
              const fields = dbFields.filter((f: any) => f.model_id === m.id);
              if (fields.length === 0) return null;
              return (
                <optgroup key={m.id} label={tableName} className="text-left text-indigo-600 dark:text-indigo-400 normal-case tracking-normal text-sm font-bold bg-neutral-50 dark:bg-neutral-900">
                  {[...fields].sort((a, b) => (a.display_name || a.db_column_name || a.name).localeCompare(b.display_name || b.db_column_name || b.name)).map((f: any) => (
                    <option key={f.id} value={`${m.db_table_name || m.name}.${f.db_column_name || f.name}`} className="text-left text-neutral-900 dark:text-neutral-100 normal-case tracking-normal text-sm font-normal">
                      {f.display_name || f.db_column_name || f.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </div>
        <input
          type="text"
          value={title}
          onChange={(e) => updateNodeData(selectedNode.id, { approvalTitle: e.target.value })}
          placeholder={t('bpm.approval.title_placeholder', 'Ex.: Pedido {{pedidos.id}} aguarda aprovação')}
          className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500"
        />
      </div>

      <div>
        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.approval.reason_label', 'Motivo (opcional)')}</label>
        <input
          type="text"
          value={selectedNode.data?.approvalReason || ''}
          onChange={(e) => updateNodeData(selectedNode.id, { approvalReason: e.target.value })}
          placeholder={t('bpm.approval.reason_placeholder', 'Ex.: Pedido acima de {{pedidos.total}}')}
          className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500"
        />
        <p className="text-[9px] text-neutral-400 mt-1 leading-relaxed">{t('bpm.approval.reason_hint', 'Aparece no e-mail e na tarefa de quem aprova e fica disponível como {{aprovacao.motivo}} nos e-mails de resposta. Útil quando mais de um fluxo pede aprovação para o mesmo pedido.')}</p>
      </div>

      <div>
        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.approval.reminder_title', 'Lembrete por e-mail')}</label>
        <p className="text-[9px] text-neutral-400 mb-2 leading-relaxed">
          {t('bpm.approval.reminder_desc', 'Se ninguém decidir no prazo, os aprovadores recebem um lembrete (no máximo 3). Deixe em branco para não lembrar. A conferência roda a cada 15 minutos.')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[9px] text-neutral-500 block mb-1">{t('bpm.approval.due_label', 'Lembrar após (horas)')}</span>
            <input
              type="number"
              min={1}
              max={8760}
              value={selectedNode.data?.approvalDueHours ?? ''}
              onChange={(e) => updateNodeData(selectedNode.id, { approvalDueHours: e.target.value === '' ? undefined : Math.max(1, Number(e.target.value)) })}
              className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500"
            />
          </label>
          <label className="block">
            <span className="text-[9px] text-neutral-500 block mb-1">{t('bpm.approval.repeat_label', 'Repetir a cada (horas)')}</span>
            <input
              type="number"
              min={1}
              max={8760}
              disabled={!selectedNode.data?.approvalDueHours}
              value={selectedNode.data?.approvalRepeatHours ?? ''}
              onChange={(e) => updateNodeData(selectedNode.id, { approvalRepeatHours: e.target.value === '' ? undefined : Math.max(1, Number(e.target.value)) })}
              className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500 disabled:opacity-50"
            />
          </label>
        </div>
      </div>

      <div>
        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.approval.deadline_title', 'Prazo-limite (opcional)')}</label>
        <p className="text-[9px] text-neutral-400 mb-2 leading-relaxed">
          {t('bpm.approval.deadline_desc', 'Prazo para a aprovação inteira, contado do pedido. Só mede: os indicadores mostram quantas ficaram no prazo e quantas estão atrasadas; nada é decidido sozinho. Deixe em branco se esta aprovação não tem prazo.')}
        </p>
        {(() => {
          const data = selectedNode.data || {}
          const mode: 'after' | 'at' = data.approvalDeadlineMode === 'at' ? 'at' : 'after'
          // formato antigo: só "horas"; a tela o mostra como "N horas" e, ao editar, grava no formato novo
          const legacyHours = data.approvalDeadlineValue == null && data.approvalDeadlineHours ? Number(data.approvalDeadlineHours) : null
          const unit: string = data.approvalDeadlineUnit || 'hours'
          const amount = data.approvalDeadlineValue ?? legacyHours ?? ''
          const maxByUnit: Record<string, number> = { minutes: 525600, hours: 8760, days: 365, weeks: 52, months: 12 }
          const pad = (n: number) => String(n).padStart(2, '0')
          const toLocalInput = (iso?: string) => {
            const d = iso ? new Date(iso) : null
            return d && !isNaN(d.getTime()) ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` : ''
          }
          const field = 'w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500'
          return (
            <div className="space-y-2">
              <label className="block">
                <span className="text-[9px] text-neutral-500 block mb-1">{t('bpm.approval.deadline_mode', 'Como definir o prazo')}</span>
                <select
                  value={mode}
                  onChange={(e) => updateNodeData(selectedNode.id, { approvalDeadlineMode: e.target.value === 'at' ? 'at' : undefined })}
                  className={field}
                >
                  <option value="after">{t('bpm.approval.deadline_mode_after', 'Daqui a (contado do pedido)')}</option>
                  <option value="at">{t('bpm.approval.deadline_mode_at', 'Data e hora específica')}</option>
                </select>
              </label>
              {mode === 'after' ? (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block">
                    <span className="text-[9px] text-neutral-500 block mb-1">{t('bpm.approval.deadline_amount', 'Quantidade')}</span>
                    <input
                      type="number"
                      min={1}
                      max={maxByUnit[unit] || 8760}
                      value={amount}
                      onChange={(e) => updateNodeData(selectedNode.id, {
                        approvalDeadlineValue: e.target.value === '' ? undefined : Math.min(maxByUnit[unit] || 8760, Math.max(1, Number(e.target.value))),
                        approvalDeadlineUnit: unit,
                        approvalDeadlineHours: undefined,
                      })}
                      className={field}
                    />
                  </label>
                  <label className="block">
                    <span className="text-[9px] text-neutral-500 block mb-1">{t('bpm.approval.deadline_unit', 'Unidade')}</span>
                    <select
                      value={unit}
                      onChange={(e) => updateNodeData(selectedNode.id, {
                        approvalDeadlineUnit: e.target.value,
                        ...(amount !== '' ? { approvalDeadlineValue: Math.min(maxByUnit[e.target.value] || 8760, Number(amount)), approvalDeadlineHours: undefined } : {}),
                      })}
                      className={field}
                    >
                      {(['minutes', 'hours', 'days', 'weeks', 'months'] as const).map(u => (
                        <option key={u} value={u}>{t(`bpm.approval.deadline_unit_${u}`, u)}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : (
                <label className="block">
                  <span className="text-[9px] text-neutral-500 block mb-1">{t('bpm.approval.deadline_at_label', 'Data e hora-limite')}</span>
                  <input
                    type="datetime-local"
                    value={toLocalInput(data.approvalDeadlineAt)}
                    onChange={(e) => {
                      const d = e.target.value ? new Date(e.target.value) : null
                      updateNodeData(selectedNode.id, { approvalDeadlineAt: d && !isNaN(d.getTime()) ? d.toISOString() : undefined })
                    }}
                    className={field}
                  />
                </label>
              )}
              {mode === 'after' && <p className="text-[9px] text-neutral-400">{t('bpm.approval.deadline_max_hint', 'Máximo de 1 ano a partir do pedido.')}</p>}
            </div>
          )
        })()}
      </div>

      <label className="flex items-start gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={allowSelf}
          onChange={(e) => updateNodeData(selectedNode.id, { approvalAllowSelf: e.target.checked })}
          className="mt-0.5"
        />
        <span className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-snug">{t('bpm.approval.allow_self', 'Quem pediu também pode aprovar o próprio pedido')}</span>
      </label>

      <div className="space-y-1 text-[9px] text-neutral-400 leading-relaxed">
        <p>{t('bpm.approval.after_save_only', 'No modo informativo, use um gatilho de depois de salvar, agendado ou botão (em "Antes de salvar" não funciona: ele precisa responder na hora). Para segurar a edição, use "Gravar como pendente" em "Antes de editar".')}</p>
        <p>{t('bpm.approval.vars_hint', 'Depois da decisão, os textos das ações seguintes aceitam {{aprovacao.decisao}}, {{aprovacao.comentario}}, {{aprovacao.por}}, {{aprovacao.motivo}}, {{aprovacao.parte}} e {{aprovacao.titulo}}.')}</p>
      </div>
    </div>
  );
}
