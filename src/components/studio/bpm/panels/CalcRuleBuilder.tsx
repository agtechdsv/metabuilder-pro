import React, { useMemo } from "react";
import { virtualFieldsForTable } from "@/lib/bpm/virtualFields";

/**
 * Regra "Campo calculado" do bloco If/Else: o valor vem do banco, calculado para o registro do gatilho (SOMA, MÉDIA, MÁXIMO, MÍNIMO ou CONTAGEM
 * sobre a tabela filha), ou de um campo calculado de um caso de uso (ex.: Total Pedido = soma dos itens). O motor (cli/bpmCore.js, calcValue) lê da
 * regra: source = 'calc' e calc = { fn, childTable, fk, localKey, expr }.
 */

const SELECT = "w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded px-2 py-1.5 text-[10px] focus:ring-1 focus:ring-amber-500 disabled:opacity-50";
const FUNCTIONS: Array<{ value: 'sum' | 'avg' | 'max' | 'min' | 'count'; key: string; fallback: string; sql: string }> = [
  { value: 'sum', key: 'calc_fn_sum', fallback: 'Soma', sql: 'SOMA' },
  { value: 'avg', key: 'calc_fn_avg', fallback: 'Média', sql: 'MÉDIA' },
  { value: 'max', key: 'calc_fn_max', fallback: 'Máximo', sql: 'MÁXIMO' },
  { value: 'min', key: 'calc_fn_min', fallback: 'Mínimo', sql: 'MÍNIMO' },
  { value: 'count', key: 'calc_fn_count', fallback: 'Contagem', sql: 'CONTAGEM' },
];

const bare = (name: unknown) => String(name ?? '').split('.').pop() as string;

export function CalcRuleBuilder(props: any) {
  const { rule, onChange, dbModels, dbFields, t } = props;
  const relations: any[] = props.relations || [];
  const localViews: any[] = props.localViews || [];
  const modelId: string = rule.modelId || '';
  const kind: 'virtual' | 'function' = rule.calcKind === 'virtual' ? 'virtual' : 'function';
  const calc = rule.calc || {};

  const fieldLabel = (f: any) => f?.widget_options?.label?.text || f?.display_name || f?.db_column_name || f?.name;

  // campos calculados dos casos de uso desta tabela (o Studio os compila; o nó guarda a especificação)
  const virtuals = useMemo(() => (modelId ? virtualFieldsForTable(localViews, dbModels, modelId) : []), [modelId, localViews, dbModels]);

  // relações REAIS do projeto em que esta tabela é a principal: as tabelas filhas (nunca deduzidas pelo nome da coluna)
  const children = useMemo(() => relations
    .filter((r) => (r.to_model_id || r.master_model_id) === modelId)
    .map((r) => {
      const fk = (dbFields as any[]).find((f) => f.id === (r.from_field_id || r.foreign_column_id));
      const child = (dbModels as any[]).find((m) => m.id === (r.from_model_id || r.detail_model_id));
      const pk = (dbFields as any[]).find((f) => f.id === (r.to_field_id || r.referenced_column_id));
      return fk && child && pk ? { fk, child, pk } : null;
    })
    .filter(Boolean) as { fk: any; child: any; pk: any }[], [relations, modelId, dbFields, dbModels]);

  const chosen = children.find((c) => bare(c.child.db_table_name || c.child.name) === calc.childTable && bare(c.fk.db_column_name || c.fk.name) === calc.fk);
  const childFields = chosen ? (dbFields as any[]).filter((f) => f.model_id === chosen.child.id) : [];

  const buildFunction = (fn: string, childKey: string, field: string) => {
    const c = children[Number(childKey)];
    if (!fn || !c) return { calc: undefined, label: '' };
    const childTable = bare(c.child.db_table_name || c.child.name);
    const fk = c.fk.db_column_name || c.fk.name;
    const col = fn === 'count' ? fk : field; // a contagem não usa o campo: qualquer coluna da tabela filha serve de expressão
    if (!col) return { calc: undefined, label: '' };
    const label = `${FUNCTIONS.find((f) => f.value === fn)?.sql}(${childTable}${fn === 'count' ? '' : '.' + col})`;
    return {
      calc: { fn, childTable, fk, localKey: c.pk.db_column_name || c.pk.name, expr: [{ t: 'col', v: col }] },
      label,
    };
  };

  const childIndex = chosen ? String(children.indexOf(chosen)) : '';
  const field = calc.fn && calc.fn !== 'count' ? String(calc.expr?.[0]?.v || '') : '';

  const setFunction = (fn: string, childKey: string, fieldName: string) => {
    const r = buildFunction(fn, childKey, fieldName);
    onChange({ source: 'calc', calcKind: 'function', calc: r.calc, field: r.label });
  };

  return (
    <div className="space-y-2 border border-dashed border-amber-300 dark:border-amber-800 rounded-lg p-2" data-testid="calc-rule-builder">
      <select
        value={kind}
        onChange={(e: any) => onChange({ source: 'calc', calcKind: e.target.value, calc: undefined, field: '' })}
        className={SELECT}
      >
        <option value="function">{t('bpm.canvas.calc_kind_function', 'Função sobre a tabela filha')}</option>
        <option value="virtual">{t('bpm.canvas.calc_kind_virtual', 'Campo calculado do caso de uso')}</option>
      </select>

      {kind === 'virtual' ? (
        virtuals.length === 0 ? (
          <p className="text-[9px] text-neutral-400 leading-snug">{t('bpm.canvas.calc_no_virtual', 'Esta tabela não tem campo calculado nos casos de uso (ou a fórmula não é suportada).')}</p>
        ) : (
          <select
            value={calc.key || ''}
            onChange={(e: any) => {
              const v = virtuals.find((x) => x.key === e.target.value);
              onChange({ source: 'calc', calcKind: 'virtual', calc: v, field: v ? `ƒ ${v.label}` : '' });
            }}
            className={SELECT}
          >
            <option value="">{t('bpm.canvas.calc_pick_virtual', 'Escolha o campo calculado...')}</option>
            {virtuals.map((v) => <option key={v.key} value={v.key}>{`ƒ ${v.label}`}</option>)}
          </select>
        )
      ) : (
        <div className="space-y-2">
          <select value={calc.fn || ''} onChange={(e: any) => setFunction(e.target.value, childIndex, field)} className={SELECT} disabled={!modelId}>
            <option value="">{t('bpm.canvas.calc_pick_fn', 'Função...')}</option>
            {FUNCTIONS.map((f) => <option key={f.value} value={f.value}>{t(`bpm.canvas.${f.key}`, f.fallback)}</option>)}
          </select>
          <select value={childIndex} onChange={(e: any) => setFunction(calc.fn || '', e.target.value, '')} className={SELECT} disabled={!modelId}>
            <option value="">{t('bpm.canvas.calc_pick_child', 'Tabela filha (itens)...')}</option>
            {children.map((c, i) => (
              <option key={i} value={String(i)}>{`${c.child.display_name || c.child.db_table_name || c.child.name} (${c.fk.db_column_name || c.fk.name})`}</option>
            ))}
          </select>
          {calc.fn && calc.fn !== 'count' && (
            <select value={field} onChange={(e: any) => setFunction(calc.fn, childIndex, e.target.value)} className={SELECT} disabled={!chosen}>
              <option value="">{t('bpm.canvas.calc_pick_field', 'Campo a calcular...')}</option>
              {childFields.map((f: any) => <option key={f.id} value={f.db_column_name || f.name}>{fieldLabel(f)}</option>)}
            </select>
          )}
          {modelId && children.length === 0 && (
            <p className="text-[9px] text-neutral-400 leading-snug">{t('bpm.canvas.calc_no_children', 'Esta tabela não tem tabela filha nas relações do projeto.')}</p>
          )}
        </div>
      )}
      {rule.field && <p className="text-[9px] font-mono text-amber-600 dark:text-amber-400">{rule.field}</p>}
      <p className="text-[9px] text-neutral-400 leading-snug">{t('bpm.canvas.calc_hint', 'A tabela acima precisa ser a do gatilho. O valor é calculado no banco para o registro: vale em "Ao criar/editar/excluir" e em "Antes de editar". Em "Antes de criar" o registro ainda não existe: o cálculo é feito sobre os itens que a tela envia (sem itens enviados, o campo fica ausente e a regra não vale).')}</p>
    </div>
  );
}
