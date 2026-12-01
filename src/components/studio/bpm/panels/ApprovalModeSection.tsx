import React from "react";

/**
 * Modo do bloco "Aguardar aprovação" (docs/bpm-plano-evolucao.md, H3):
 *  - informativo (padrão): grava e a aprovação só avisa e registra quem decidiu;
 *  - gravar como pendente (nível 1): em "Antes de criar/editar", o registro entra e só o campo de estado fica "aguardando" até a decisão;
 *  - só gravar após aprovar (nível 2, retenção): em "Antes de criar/editar/excluir", nada é gravado até a aprovação.
 * O motor lê do nó: approvalMode ('pending' | 'hold'), approvalStateField, approvalPendingValue, approvalRejectValue, approvalLockEdits (padrão ligado),
 * approvalConflictPolicy ('cancel' padrão | 'notify') e approvalConflictScope ('proposal' padrão | 'any').
 */

type Mode = 'info' | 'pending' | 'hold';

const INPUT = "w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-violet-500";
const LABEL = "text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1";
const BOX = "space-y-3 border border-dashed border-violet-300 dark:border-violet-800 rounded-lg p-3";
const HINT = "text-[9px] text-neutral-400 mt-1 leading-snug";
const TEXT = "text-[11px] text-neutral-600 dark:text-neutral-400 leading-snug";

const modeOf = (data: any): Mode => (data.approvalMode === 'pending' || data.approvalMode === 'hold' ? data.approvalMode : 'info');

/** "Bloquear edição e exclusão enquanto aguarda aprovação": vale nos dois modos que seguram a gravação (padrão ligado). */
function LockEditsOption({ data, set, t }: { data: any; set: (patch: Record<string, unknown>) => void; t: any }) {
  return (
    <label className="flex items-start gap-2 cursor-pointer">
      <input type="checkbox" checked={data.approvalLockEdits !== false} onChange={(e) => set({ approvalLockEdits: e.target.checked ? undefined : false })} className="mt-0.5" />
      <span className={TEXT}>
        {t('bpm.approval.lock_edits', 'Bloquear edição e exclusão do registro enquanto aguarda aprovação')}
        <span className="block text-[9px] text-neutral-400">{t('bpm.approval.lock_edits_hint', 'Ligado (padrão): a tela do registro abre somente leitura, com aviso, e a lista mostra um cadeado. Quem pediu pode cancelar o pedido. Desligado: o registro pode ser editado; o estado continua "aguardando".')}</span>
      </span>
    </label>
  );
}

/** Nível 2 com a trava desligada: o que fazer se o registro mudar durante a espera, e o que conta como "mudou". */
function ConflictOptions({ data, set, t, name }: { data: any; set: (patch: Record<string, unknown>) => void; t: any; name: string }) {
  const policy = data.approvalConflictPolicy === 'notify' ? 'notify' : 'cancel';
  const scope = data.approvalConflictScope === 'any' ? 'any' : 'proposal';
  const radio = (group: string, checked: boolean, label: string, onChange: () => void) => (
    <label key={label} className="flex items-start gap-2 cursor-pointer">
      <input type="radio" name={`${group}-${name}`} checked={checked} onChange={onChange} className="mt-0.5" />
      <span className={TEXT}>{label}</span>
    </label>
  );
  return (
    <div className="space-y-2" data-testid="approval-conflict-options">
      <label className={LABEL}>{t('bpm.approval.conflict_title', 'Se o registro mudar durante a espera')}</label>
      {radio('conflict-policy', policy === 'cancel', t('bpm.approval.conflict_cancel', 'Cancelar a tarefa e avisar quem pediu (mais seguro)'), () => set({ approvalConflictPolicy: undefined }))}
      {radio('conflict-policy', policy === 'notify', t('bpm.approval.conflict_notify', 'Mostrar o que mudou ao aprovador e deixá-lo decidir'), () => set({ approvalConflictPolicy: 'notify' }))}
      <label className={`${LABEL} pt-1`}>{t('bpm.approval.conflict_scope_title', 'O que conta como "mudou"')}</label>
      {radio('conflict-scope', scope === 'proposal', t('bpm.approval.conflict_scope_proposal', 'Só os campos da proposta (padrão)'), () => set({ approvalConflictScope: undefined }))}
      {radio('conflict-scope', scope === 'any', t('bpm.approval.conflict_scope_any', 'Qualquer campo do registro'), () => set({ approvalConflictScope: 'any' }))}
    </div>
  );
}

const enumLabel = (v: any) => (v.description ? `${String(v.value)} - ${String(v.description)}` : String(v.value));

/** "Usar enum?" (igual ao do gatilho): os valores de "aguardando" e "rejeitado" passam a ser escolhidos na lista do enum. */
function EnumPicker({ data, set, t, enums }: { data: any; set: (patch: Record<string, unknown>) => void; t: any; enums: any[] }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className={LABEL}>{t('bpm.canvas.use_enum', 'Usar Enum?')}</label>
        <input type="checkbox" checked={!!data.approvalUseEnum} onChange={(e) => set({ approvalUseEnum: e.target.checked || undefined, approvalEnumId: undefined, approvalPendingValue: '', approvalRejectValue: undefined })} />
      </div>
      {data.approvalUseEnum && (
        <select value={data.approvalEnumId || ''} onChange={(e) => set({ approvalEnumId: e.target.value, approvalPendingValue: '', approvalRejectValue: undefined })} className={INPUT}>
          <option value="">{t('bpm.canvas.select_enum', 'Selecione o Enum...')}</option>
          {enums.map((en: any) => <option key={en.id} value={en.id}>{en.name}</option>)}
        </select>
      )}
    </div>
  );
}

export function ApprovalModeSection(props: any) {
  const { selectedNode, updateNodeData, t, dbModels, dbFields } = props;
  const data = selectedNode.data || {};
  const mode = modeOf(data);
  const set = (patch: Record<string, unknown>) => updateNodeData(selectedNode.id, patch);

  // o campo de estado é um campo da tabela do gatilho do fluxo (quando o fluxo é de uma tabela só)
  const modelId: string | undefined = props.scope && props.scope.kind === 'table' ? props.scope.modelId : undefined;
  const fields = modelId ? (dbFields as any[]).filter((f) => f.model_id === modelId) : [];
  const tableName = modelId ? ((dbModels as any[]).find((m) => m.id === modelId)?.display_name || '') : '';

  // com "Usar enum", os dois valores saem da lista do enum (o que se grava é o valor, como no gatilho)
  const enumValues: any[] | null = data.approvalUseEnum ? ((props.enums || []).find((en: any) => en.id === data.approvalEnumId)?.values || []) : null;

  const modeOption = (value: Mode, title: string, desc: string) => (
    <label key={value} className="flex items-start gap-2 cursor-pointer">
      <input
        type="radio"
        name={`approval-mode-${selectedNode.id}`}
        checked={mode === value}
        onChange={() => set({ approvalMode: value === 'info' ? undefined : value })}
        className="mt-0.5"
      />
      <span className={TEXT}>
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
        {modeOption('pending', t('bpm.approval.mode_pending', 'Gravar como pendente (nível 1)'), t('bpm.approval.mode_pending_desc', 'Em "Antes de criar" e "Antes de editar": o registro é gravado, mas o campo de estado fica "aguardando" até a decisão.'))}
        {modeOption('hold', t('bpm.approval.mode_hold', 'Só gravar após aprovar (nível 2)'), t('bpm.approval.mode_hold_desc', 'Em "Antes de criar", "Antes de editar" e "Antes de excluir": nada é gravado até a aprovação.'))}
      </div>

      {mode === 'pending' && (
        <div className={BOX}>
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
            <p className={HINT}>{tableName ? t('bpm.approval.state_field_hint_table', 'Campo da tabela {table} que guarda o estado (ex.: Status).').replace('{table}', tableName) : t('bpm.approval.state_field_hint', 'Campo da tabela do gatilho que guarda o estado (ex.: status).')}</p>
          </div>
          <EnumPicker data={data} set={set} t={t} enums={props.enums || []} />
          <div>
            <label className={LABEL}>{t('bpm.approval.pending_value', 'Valor enquanto aguarda')}</label>
            {enumValues ? (
              <select value={data.approvalPendingValue || ''} onChange={(e) => set({ approvalPendingValue: e.target.value })} className={INPUT}>
                <option value="">{t('bpm.approval.state_field_pick', 'Escolha o campo...')}</option>
                {enumValues.map((v: any) => <option key={String(v.value)} value={String(v.value)}>{enumLabel(v)}</option>)}
              </select>
            ) : (
              <input type="text" value={data.approvalPendingValue || ''} onChange={(e) => set({ approvalPendingValue: e.target.value })} placeholder={t('bpm.approval.pending_value_ph', 'Aguardando aprovação')} className={INPUT} />
            )}
          </div>
          <div>
            <label className={LABEL}>{t('bpm.approval.reject_value', 'Valor se for rejeitado (opcional)')}</label>
            {enumValues ? (
              <select value={data.approvalRejectValue || ''} onChange={(e) => set({ approvalRejectValue: e.target.value || undefined })} className={INPUT}>
                <option value="">{t('bpm.approval.reject_value_previous', 'Voltar ao valor anterior')}</option>
                {enumValues.map((v: any) => <option key={String(v.value)} value={String(v.value)}>{enumLabel(v)}</option>)}
              </select>
            ) : (
              <input type="text" value={data.approvalRejectValue || ''} onChange={(e) => set({ approvalRejectValue: e.target.value || undefined })} className={INPUT} />
            )}
            <p className={HINT}>{t('bpm.approval.reject_value_hint', 'Em branco: volta o valor que o campo tinha antes da edição. As outras edições já gravadas não voltam sozinhas.')}</p>
          </div>
          <LockEditsOption data={data} set={set} t={t} />
        </div>
      )}

      {mode === 'hold' && (
        <div className={BOX}>
          <LockEditsOption data={data} set={set} t={t} />
          {data.approvalLockEdits === false && <ConflictOptions data={data} set={set} t={t} name={selectedNode.id} />}
        </div>
      )}
    </div>
  );
}
