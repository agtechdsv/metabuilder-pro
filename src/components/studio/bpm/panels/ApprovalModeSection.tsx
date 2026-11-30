import React from "react";

/**
 * Modo do bloco "Aguardar aprovação" (docs/bpm-plano-evolucao.md, H3):
 *  - informativo (padrão): grava e a aprovação só avisa e registra quem decidiu;
 *  - gravar como pendente (nível 1): em "Antes de editar", a edição entra e só o campo de estado fica "aguardando" até a decisão;
 *  - só gravar após aprovar (nível 2): em breve.
 * O motor lê do nó: approvalMode ('pending'), approvalStateField, approvalPendingValue, approvalRejectValue, approvalLockEdits (padrão ligado).
 */

const INPUT = "w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500";
const LABEL = "text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1";

export function ApprovalModeSection(props: any) {
  const { selectedNode, updateNodeData, t, dbModels, dbFields } = props;
  const data = selectedNode.data || {};
  const mode: 'info' | 'pending' = data.approvalMode === 'pending' ? 'pending' : 'info';
  const set = (patch: Record<string, unknown>) => updateNodeData(selectedNode.id, patch);

  // o campo de estado é um campo da tabela do gatilho do fluxo (quando o fluxo é de uma tabela só)
  const modelId: string | undefined = props.scope && props.scope.kind === 'table' ? props.scope.modelId : undefined;
  const fields = modelId ? (dbFields as any[]).filter((f) => f.model_id === modelId) : [];
  const tableName = modelId ? ((dbModels as any[]).find((m) => m.id === modelId)?.display_name || '') : '';

  const modeOption = (value: 'info' | 'pending', title: string, desc: string, disabled = false) => (
    <label key={value} className={`flex items-start gap-2 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <input
        type="radio"
        name={`approval-mode-${selectedNode.id}`}
        checked={mode === value}
        disabled={disabled}
        onChange={() => set(value === 'pending' ? { approvalMode: 'pending' } : { approvalMode: undefined })}
        className="mt-0.5"
      />
      <span className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-snug">
        <b className="text-neutral-800 dark:text-neutral-200">{title}</b>
        <span className="block text-[9px] text-neutral-400">{desc}</span>
      </span>
    </label>
  );

  return (
    <div className="space-y-3" data-testid="approval-mode-section">
      <label className={LABEL}>{t('bpm.approval.mode_title', 'Modo')}</label>
      <div className="space-y-2">
        {modeOption('info', t('bpm.approval.mode_info', 'Informativo (padrão)'), t('bpm.approval.mode_info_desc', 'Grava e a aprovação só avisa e registra quem decidiu. Use um gatilho de depois de salvar, agendado ou botão.'))}
        {modeOption('pending', t('bpm.approval.mode_pending', 'Gravar como pendente (nível 1)'), t('bpm.approval.mode_pending_desc', 'Só em "Antes de editar": a edição entra, mas o campo de estado fica "aguardando" até a decisão. Aprovar aplica o valor pedido; rejeitar devolve o anterior.'))}
        {modeOption('info', t('bpm.approval.mode_hold', 'Só gravar após aprovar (nível 2)'), t('bpm.approval.mode_hold_soon', 'Em breve: nada é gravado até a aprovação.'), true)}
      </div>

      {mode === 'pending' && (
        <div className="space-y-3 border border-dashed border-violet-300 dark:border-violet-800 rounded-lg p-3">
          <div>
            <label className={LABEL}>{t('bpm.approval.state_field', 'Campo de estado')}</label>
            {fields.length > 0 ? (
              <select value={data.approvalStateField || ''} onChange={(e) => set({ approvalStateField: e.target.value })} className={INPUT}>
                <option value="">{t('bpm.approval.state_field_pick', 'Escolha o campo...')}</option>
                {fields.map((f: any) => <option key={f.id} value={f.db_column_name || f.name}>{f.display_name || f.db_column_name || f.name}</option>)}
              </select>
            ) : (
              <input type="text" value={data.approvalStateField || ''} onChange={(e) => set({ approvalStateField: e.target.value })} placeholder="status" className={INPUT} />
            )}
            <p className="text-[9px] text-neutral-400 mt-1 leading-snug">{tableName ? t('bpm.approval.state_field_hint_table', 'Campo da tabela {table} que guarda o estado (ex.: Status).').replace('{table}', tableName) : t('bpm.approval.state_field_hint', 'Campo da tabela do gatilho que guarda o estado (ex.: status).')}</p>
          </div>
          <div>
            <label className={LABEL}>{t('bpm.approval.pending_value', 'Valor enquanto aguarda')}</label>
            <input type="text" value={data.approvalPendingValue || ''} onChange={(e) => set({ approvalPendingValue: e.target.value })} placeholder={t('bpm.approval.pending_value_ph', 'Aguardando aprovação')} className={INPUT} />
          </div>
          <div>
            <label className={LABEL}>{t('bpm.approval.reject_value', 'Valor se for rejeitado (opcional)')}</label>
            <input type="text" value={data.approvalRejectValue || ''} onChange={(e) => set({ approvalRejectValue: e.target.value || undefined })} className={INPUT} />
            <p className="text-[9px] text-neutral-400 mt-1 leading-snug">{t('bpm.approval.reject_value_hint', 'Em branco: volta o valor que o campo tinha antes da edição. As outras edições já gravadas não voltam sozinhas.')}</p>
          </div>
          <label className="flex items-start gap-2 cursor-pointer">
            <input type="checkbox" checked={data.approvalLockEdits !== false} onChange={(e) => set({ approvalLockEdits: e.target.checked ? undefined : false })} className="mt-0.5" />
            <span className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-snug">
              {t('bpm.approval.lock_edits', 'Bloquear edição e exclusão do registro enquanto aguarda aprovação')}
              <span className="block text-[9px] text-neutral-400">{t('bpm.approval.lock_edits_hint', 'Ligado (padrão): a tela do registro abre somente leitura, com aviso, e a lista mostra um cadeado. Quem pediu pode cancelar o pedido. Desligado: o registro pode ser editado; o estado continua "aguardando".')}</span>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}
