import React, { useEffect, useState } from "react";
import { Check, Box, X } from "lucide-react";
import { flowsCall } from "@/lib/automationsFlowsClient";

const sha256Hex = async (text: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
};

export function TriggerPropertiesPanel(props: any) {
  const { selectedNode, updateNodeData, dbModels, dbFields, localViews, setLocalViews, currentWorkflowId, projectId, toast, t } = props;
  const enums: any[] = props.enums || [];
  const triggerEnum = enums.find((en: any) => en.id === selectedNode.data?.triggerEnumId);
  // o segredo em texto só existe aqui, logo após ser gerado; no fluxo fica apenas o hash
  const [newWebhookSecret, setNewWebhookSecret] = useState<string | null>(null);
  const webhookUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/api/v1/webhook/${currentWorkflowId || 'novo-fluxo'}`;
  const generateWebhookSecret = async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const secret = 'whsec_' + Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    updateNodeData(selectedNode.id, { triggerWebhookSecretHash: await sha256Hex(secret) });
    setNewWebhookSecret(secret);
    toast(t('bpm.canvas.webhook_secret_generated', 'Segredo gerado. Copie agora e salve o fluxo.'), 'success');
  };
  const triggerTypes = (selectedNode.data?.triggerType as string[]) || (selectedNode.data?.triggerType ? [selectedNode.data?.triggerType as string] : []);
                  const requiresModel = triggerTypes.some(t => ['insert', 'before_insert', 'update', 'before_update', 'delete', 'before_delete', 'on_load'].includes(t));
  const hasUpdate = triggerTypes.includes('update') || triggerTypes.includes('before_update');

  // Escopo da tela: o fluxo é da TABELA (o gatilho já vem com ela, travada) ou "Geral" (só agendado e webhook, sem tabela).
  const scope = props.scope as { kind: 'general' } | { kind: 'table'; modelId: string } | undefined;
  const isGeneral = scope?.kind === 'general';
  const scopeModelId = scope?.kind === 'table' ? scope.modelId : '';
  const nodeModelId = (selectedNode.data?.triggerModelId as string) || '';
  const tableLocked = !!scopeModelId && (!nodeModelId || nodeModelId === scopeModelId);
  const flowModelId = nodeModelId || scopeModelId;
  const actionsOf = (v: any): any[] => {
    const cfg = typeof v.layout_config === 'string' ? (() => { try { return JSON.parse(v.layout_config); } catch { return {}; } })() : (v.layout_config || {});
    return Array.isArray(cfg?.custom_actions) ? cfg.custom_actions : [];
  };
  // "Botão (ação customizada)" é um evento do fluxo; fluxo já ligado a algum botão conta como marcado (o vínculo vem dos botões)
  const linkedToButton = (localViews || []).some((v: any) => actionsOf(v).some((a: any) => (a.linked_bpm_workflows || []).includes(currentWorkflowId)));
  const buttonOn = triggerTypes.includes('manual') || linkedToButton;

  useEffect(() => {
    // tabela do escopo ainda não gravada no gatilho (fluxo aberto de um rascunho antigo): grava
    if (scopeModelId && requiresModel && !nodeModelId) updateNodeData(selectedNode.id, { triggerModelId: scopeModelId });
  }, [scopeModelId, requiresModel, nodeModelId, selectedNode.id]);

  return (
    <>
                  <div className="space-y-4 p-4 bg-emerald-500/5 border border-emerald-500/20 rounded-2xl">
                    <h4 className="text-xs font-black text-emerald-600 dark:text-emerald-500 uppercase tracking-widest flex items-center gap-2">
                      {t('bpm.canvas.trigger_config')}
                    </h4>
                    
                    <div>
                      <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-2">{t('bpm.canvas.events_multi')}</label>
                      <div className="space-y-2">
                        {[
                          { id: 'insert', label: t('bpm.nodes.on_insert') },
                          { id: 'before_insert', label: t('bpm.nodes.before_insert', 'Antes de Salvar (Novo)') },
                          { id: 'update', label: t('bpm.nodes.on_update') },
                          { id: 'before_update', label: t('bpm.nodes.before_update', 'Antes de Salvar (Edição)') },
                          { id: 'delete', label: t('bpm.nodes.on_delete') },
                          { id: 'before_delete', label: t('bpm.nodes.before_delete', 'Antes de Excluir') },
                          { id: 'on_load', label: t('bpm.nodes.on_load', 'Ao Carregar Formulário') },
                          { id: 'manual', label: t('bpm.canvas.event_button', 'Botão (ação customizada)') },
                          { id: 'scheduled', label: t('bpm.canvas.scheduled_cron') },
                          { id: 'webhook', label: t('bpm.canvas.webhook_inbound', 'Webhook Inbound') }
                        ]
                        // "Geral" (sem tabela) só tem agendado e webhook; numa tabela só os eventos de tabela e o botão (agendado e webhook não usam
                        // a tabela). O que já estiver marcado continua visível, para nada sumir em silêncio.
                        .filter(evt => {
                          const isNonTable = evt.id === 'scheduled' || evt.id === 'webhook';
                          const on = evt.id === 'manual' ? buttonOn : triggerTypes.includes(evt.id);
                          if (on) return true;
                          if (isGeneral) return isNonTable;
                          if (scopeModelId) return !isNonTable;
                          return true;
                        })
                        .map(evt => {
                          const isButton = evt.id === 'manual';
                          const isChecked = isButton ? buttonOn : triggerTypes.includes(evt.id);
                          return (
                            <label key={evt.id} className="flex items-center gap-2 cursor-pointer group">
                              <div className={`w-4 h-4 rounded flex items-center justify-center border transition-colors ${isChecked ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-neutral-300 dark:border-neutral-700 group-hover:border-emerald-500'}`}>
                                {isChecked && <Check className="w-3 h-3" />}
                              </div>
                              <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 group-hover:text-neutral-900 dark:group-hover:text-white transition-colors">{evt.label}</span>
                              <input 
                                type="checkbox"
                                className="hidden"
                                checked={isChecked}
                                onChange={(e) => {
                                  if (isButton && linkedToButton) return; // desmarcar = desvincular os botões, na lista abaixo
                                  if (e.target.checked) {
                                    updateNodeData(selectedNode.id, { triggerType: [...triggerTypes, evt.id] });
                                  } else {
                                    updateNodeData(selectedNode.id, { triggerType: triggerTypes.filter(t => t !== evt.id) });
                                  }
                                }}
                              />
                            </label>
                          )
                        })}
                      </div>
                    </div>

                    {requiresModel && (
                      <div>
                        <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.target_table')}</label>
                        <select 
                          value={(selectedNode.data?.triggerModelId as string) || ''} 
                          onChange={(e) => updateNodeData(selectedNode.id, { triggerModelId: e.target.value, triggerField: '' })}
                          disabled={tableLocked}
                          title={tableLocked ? t('bpm.scope.table_locked', 'Tabela do escopo em que você está trabalhando (fixa).') : undefined}
                          className="w-full disabled:opacity-70 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500"
                        >
                          <option value="">{t('bpm.canvas.select_table')}</option>
                          {dbModels.map((m: any) => (
                            <option key={m.id} value={m.id}>{m.display_name || m.db_table_name || m.name}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {hasUpdate && (
                      <>
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-0">{t('bpm.canvas.restrict_to_field')}</label>
                            <input 
                              type="checkbox" 
                              checked={!!selectedNode.data?.triggerSpecificField}
                              onChange={(e) => updateNodeData(selectedNode.id, { triggerSpecificField: e.target.checked })}
                              className="rounded bg-white dark:bg-neutral-800 border-neutral-300 dark:border-neutral-700 text-emerald-500 focus:ring-emerald-500" 
                            />
                          </div>
                        </div>

                        {selectedNode.data?.triggerSpecificField && (
                          <div className="space-y-4 pt-2 border-t border-emerald-500/20 mt-4">
                            <div>
                              <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.which_field')}</label>
                              <select 
                                value={(selectedNode.data?.triggerField as string) || ''} 
                                onChange={(e) => updateNodeData(selectedNode.id, { triggerField: e.target.value })}
                                disabled={!selectedNode.data?.triggerModelId}
                                className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 disabled:opacity-50"
                              >
                                <option value="">{t('bpm.canvas.select_field')}</option>
                                {dbFields
                                  .filter((f: any) => f.model_id === selectedNode.data?.triggerModelId)
                                  .map((f: any) => (
                                    <option key={f.id} value={f.db_column_name || f.name}>{f.display_name || f.db_column_name || f.name}</option>
                                  ))}
                              </select>
                            </div>
                            
                            <div className="flex items-center justify-between">
                              <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest">{t('bpm.canvas.use_enum')}</label>
                              <input
                                type="checkbox"
                                checked={!!selectedNode.data?.triggerUseEnum}
                                onChange={(e) => updateNodeData(selectedNode.id, { triggerUseEnum: e.target.checked })}
                                className="rounded bg-white dark:bg-neutral-800 border-neutral-300 dark:border-neutral-700 text-emerald-500 focus:ring-emerald-500"
                              />
                            </div>

                            {selectedNode.data?.triggerUseEnum && (
                              <select
                                value={(selectedNode.data?.triggerEnumId as string) || ''}
                                onChange={(e) => updateNodeData(selectedNode.id, { triggerEnumId: e.target.value, triggerFromValue: '', triggerToValue: '' })}
                                className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500"
                              >
                                <option value="">{t('bpm.canvas.select_enum')}</option>
                                {enums.map((en: any) => <option key={en.id} value={en.id}>{en.name}</option>)}
                              </select>
                            )}

                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.from_optional')}</label>
                                {selectedNode.data?.triggerUseEnum ? (
                                  <select
                                    value={(selectedNode.data?.triggerFromValue as string) || ''}
                                    onChange={(e) => updateNodeData(selectedNode.id, { triggerFromValue: e.target.value })}
                                    disabled={!triggerEnum}
                                    className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 disabled:opacity-50"
                                  >
                                    <option value="">{t('bpm.canvas.any')}</option>
                                    {(triggerEnum?.values || []).map((v: any) => (
                                      <option key={String(v.value)} value={String(v.value)}>{v.description ? `${String(v.value)} - ${String(v.description)}` : String(v.value)}</option>
                                    ))}
                                  </select>
                                ) : (
                                  <input
                                    type="text"
                                    placeholder={t('bpm.canvas.any')}
                                    value={(selectedNode.data?.triggerFromValue as string) || ''}
                                    onChange={(e) => updateNodeData(selectedNode.id, { triggerFromValue: e.target.value })}
                                    className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500"
                                  />
                                )}
                              </div>
                              <div>
                                <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.to_optional')}</label>
                                {selectedNode.data?.triggerUseEnum ? (
                                  <select
                                    value={(selectedNode.data?.triggerToValue as string) || ''}
                                    onChange={(e) => updateNodeData(selectedNode.id, { triggerToValue: e.target.value })}
                                    disabled={!triggerEnum}
                                    className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 disabled:opacity-50"
                                  >
                                    <option value="">{t('bpm.canvas.any')}</option>
                                    {(triggerEnum?.values || []).map((v: any) => (
                                      <option key={String(v.value)} value={String(v.value)}>{v.description ? `${String(v.value)} - ${String(v.description)}` : String(v.value)}</option>
                                    ))}
                                  </select>
                                ) : (
                                  <input
                                    type="text"
                                    placeholder={t('bpm.canvas.any')}
                                    value={(selectedNode.data?.triggerToValue as string) || ''}
                                    onChange={(e) => updateNodeData(selectedNode.id, { triggerToValue: e.target.value })}
                                    className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500"
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {(() => {
                      const useCasesWithActions = localViews
                        .map((v: any) => ({
                          ...v,
                          layout_config: typeof v.layout_config === 'string' ? JSON.parse(v.layout_config) : (v.layout_config || {})
                        }))
                        .filter((v: any) => v.layout_config?.custom_actions && Array.isArray(v.layout_config.custom_actions) && v.layout_config.custom_actions.length > 0)
                        // só os casos de uso da tabela do fluxo (mais os que já ligam este fluxo, para nada sumir em silêncio)
                        .filter((v: any) => !flowModelId || v.model_id === flowModelId || v.layout_config.custom_actions.some((a: any) => (a.linked_bpm_workflows || []).includes(currentWorkflowId)))
                        .map((v: any) => ({
                          id: v.id,
                          name: v.name,
                          otherTable: !!flowModelId && v.model_id !== flowModelId,
                          actions: v.layout_config.custom_actions.map((act: any) => {
                            const activeContexts: string[] = act.contexts
                              ? (Array.isArray(act.contexts) ? act.contexts : [act.contexts])
                              : (act.context ? [act.context] : ['row']);
                            
                            const contextLabels = activeContexts.map(c => {
                              if (c === 'row') return t('wizard.actions.contexts.row');
                              if (c === 'bulk') return t('wizard.actions.contexts.bulk');
                              if (c === 'master_top') return t('wizard.actions.contexts.master_top');
                              if (c === 'detail_top') return t('wizard.actions.contexts.detail_top');
                              if (c === 'detail_row') return t('wizard.actions.contexts.detail_row');
                              if (c === 'form') return t('wizard.actions.contexts.field_group');
                              return c;
                            }).join(', ');

                            return {
                              id: act.id || act.label,
                              name: act.label || t('bpm.canvas.action_no_name', 'Ação Sem Nome'),
                              context: contextLabels || t('bpm.canvas.action_global', 'Ação Global'),
                              icon: act.icon || 'Zap',
                              color: act.color || 'indigo',
                              linked_workflows: act.linked_bpm_workflows || []
                            }
                          })
                        }));

                      const toggleCustomAction = async (viewId: string, actId: string) => {
                        if (!currentWorkflowId || currentWorkflowId === 'new') {
                          toast(t('bpm.canvas.toasts.save_flow_first', 'Salve o fluxo primeiro antes de vincular botões.'), 'error');
                          return;
                        }

                        // Encontra a view e ação
                        const viewIndex = localViews.findIndex((v: any) => v.id === viewId);
                        if (viewIndex === -1) return;
                        const view = localViews[viewIndex];
                        const layoutConfig = typeof view.layout_config === 'string' ? JSON.parse(view.layout_config) : (view.layout_config || {});
                        const customActions = layoutConfig.custom_actions || [];
                        const actionIndex = customActions.findIndex((a: any) => (a.id || a.label) === actId);
                        if (actionIndex === -1) return;

                        const action = customActions[actionIndex];
                        const linkedWorkflows = action.linked_bpm_workflows || [];
                        const isLinked = linkedWorkflows.includes(currentWorkflowId);
                        
                        const newLinkedWorkflows = isLinked
                          ? linkedWorkflows.filter((id: string) => id !== currentWorkflowId)
                          : [...linkedWorkflows, currentWorkflowId];

                        // Atualiza objeto em memória otimisticamente
                        const newActions = [...customActions];
                        newActions[actionIndex] = { ...action, linked_bpm_workflows: newLinkedWorkflows };
                        const newLayoutConfig = { ...layoutConfig, custom_actions: newActions };
                        
                        const newLocalViews = [...localViews];
                        newLocalViews[viewIndex] = { ...view, layout_config: newLayoutConfig };
                        setLocalViews(newLocalViews);

                        // Salva pelo servidor: ele confere a permissão (dono/dev ou grupo com "Automações") e mexe só na ligação do botão.
                        // Gravar direto do navegador falhava em silêncio para o usuário do aplicativo (sem login de membro).
                        try {
                          if (!projectId) throw new Error('projeto não identificado');
                          await flowsCall(projectId, { op: 'link_action', workflowId: currentWorkflowId, viewId, actionId: actId, link: !isLinked });
                          toast(isLinked ? t('bpm.canvas.toasts.button_unlinked', 'Botão desvinculado do fluxo!') : t('bpm.canvas.toasts.button_linked', 'Botão vinculado ao fluxo!'), 'success');
                        } catch (err: any) {
                          // Rollback visual em caso de erro
                          setLocalViews(localViews);
                          toast(t('bpm.canvas.toasts.link_button_error', 'Erro ao vincular botão: ') + err.message, 'error');
                        }
                      };

                      // sem o evento "Botão" marcado (ou em "Geral", onde não há tela nem botão) a lista não aparece
                      if (isGeneral || !buttonOn) return null;

                      return (
                      <div className="space-y-4 pt-4 border-t border-emerald-500/20 mt-4">
                        <h5 className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest mb-1">{t('bpm.canvas.trigger_custom_actions')}</h5>
                        <p className="text-[9px] text-neutral-500 leading-relaxed mb-4">
                          {t('bpm.canvas.trigger_custom_actions_desc')}
                        </p>
                        
                        <div className="space-y-3">
                          {useCasesWithActions.length === 0 && (
                            <div className="text-center py-4 bg-neutral-50 dark:bg-neutral-900/50 rounded-lg border border-neutral-100 dark:border-neutral-800">
                              <p className="text-[10px] text-neutral-500">{t('bpm.canvas.no_custom_actions')}</p>
                            </div>
                          )}

                          {useCasesWithActions.map((uc: any) => (
                            <div key={uc.id} className="bg-neutral-50 dark:bg-neutral-900/50 rounded-lg p-2 border border-neutral-100 dark:border-neutral-800">
                              <h6 className="text-[9px] font-bold text-neutral-400 uppercase tracking-widest mb-2 px-1 flex items-center gap-1">
                                <Box className="w-3 h-3" /> {uc.name}
                                {uc.otherTable && <span className="normal-case tracking-normal text-amber-600 font-semibold">· {t('bpm.canvas.button_other_table', 'de outra tabela')}</span>}
                              </h6>
                              <div className="space-y-1">
                                {uc.actions.map((act: any) => {
                                  const isChecked = act.linked_workflows.includes(currentWorkflowId || '');
                                  return (
                                    <label key={act.id} className="flex items-center gap-3 p-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-md cursor-pointer transition-colors group/action">
                                      <div className={`w-4 h-4 rounded border flex items-center justify-center transition-all flex-shrink-0 ${isChecked ? "bg-emerald-500 border-emerald-500 text-white" : "border-neutral-300 dark:border-neutral-600 group-hover/action:border-emerald-400"}`}>
                                        {isChecked && <Check className="w-3 h-3" />}
                                      </div>
                                      <div className="flex-1 min-w-0">
                                        <p className="text-xs font-bold text-neutral-700 dark:text-neutral-300 truncate leading-none mb-1">{act.name}</p>
                                        <p className="text-[9px] text-neutral-400 truncate uppercase tracking-widest leading-none">{act.context}</p>
                                      </div>
                                      
                                      <input 
                                        type="checkbox" 
                                        className="hidden"
                                        checked={isChecked}
                                        onChange={() => toggleCustomAction(uc.id, act.id)}
                                      />

                                    </label>
                                  )
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                      )
                    })()}

                    {triggerTypes.includes('scheduled') && (() => {
                      const rawSchedules = selectedNode.data?.triggerSchedules as any[];
                      // Fallback para quem já tinha configurado antes (retrocompatibilidade) ou novo
                      const schedules = rawSchedules || [{
                        id: 'default_1',
                        type: (selectedNode.data?.triggerScheduleType as string) || 'recurring',
                        days: (selectedNode.data?.triggerScheduleDays as string[]) || [],
                        time: (selectedNode.data?.triggerScheduleTime as string) || '',
                        dateTime: (selectedNode.data?.triggerScheduleDateTime as string) || ''
                      }];

                      const updateSchedule = (id: string, newProps: any) => {
                        const newSchedules = schedules.map(s => s.id === id ? { ...s, ...newProps } : s);
                        updateNodeData(selectedNode.id, { triggerSchedules: newSchedules });
                      };

                      const removeSchedule = (id: string) => {
                        const newSchedules = schedules.filter(s => s.id !== id);
                        updateNodeData(selectedNode.id, { triggerSchedules: newSchedules.length > 0 ? newSchedules : schedules }); // Previne remover o último se quiser
                      };

                      const addSchedule = () => {
                        updateNodeData(selectedNode.id, { 
                          triggerSchedules: [...schedules, { id: Math.random().toString(), type: 'recurring', days: [], time: '', dateTime: '' }] 
                        });
                      };

                      return (
                      <div className="space-y-4 pt-4 border-t border-emerald-500/20 mt-4">
                        <div className="flex items-center justify-between mb-2">
                          <h5 className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest">{t('bpm.canvas.schedule_config')}</h5>
                          <button
                            onClick={addSchedule}
                            className="text-[9px] bg-emerald-500 text-white px-2 py-1 rounded font-bold uppercase tracking-widest hover:bg-emerald-600 transition-colors shadow-sm shadow-emerald-500/30"
                          >
                            {t('bpm.canvas.add_schedule')}
                          </button>
                        </div>

                        <div className="space-y-3">
                          {schedules.map((sched, index) => (
                            <div key={sched.id} className="relative group/sched border border-emerald-100 dark:border-emerald-900/30 rounded-xl p-3 bg-white dark:bg-neutral-950 shadow-sm">
                              {schedules.length > 1 && (
                                <button
                                  onClick={() => removeSchedule(sched.id)}
                                  className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover/sched:opacity-100 transition-opacity shadow z-10"
                                  title={t('bpm.canvas.remove_schedule')}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}

                              <div className="flex bg-neutral-100 dark:bg-neutral-800 p-1 rounded-lg mb-3">
                                <button
                                  onClick={() => updateSchedule(sched.id, { type: 'recurring' })}
                                  className={`flex-1 text-[10px] font-bold py-1.5 rounded transition-colors ${sched.type === 'recurring' ? 'bg-white dark:bg-neutral-700 text-emerald-600 dark:text-emerald-400 shadow-sm' : 'text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300'}`}
                                >
                                  {t('bpm.canvas.recurring')}
                                </button>
                                <button
                                  onClick={() => updateSchedule(sched.id, { type: 'once' })}
                                  className={`flex-1 text-[10px] font-bold py-1.5 rounded transition-colors ${sched.type === 'once' ? 'bg-white dark:bg-neutral-700 text-emerald-600 dark:text-emerald-400 shadow-sm' : 'text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300'}`}
                                >
                                  {t('bpm.canvas.once')}
                                </button>
                                <button
                                  onClick={() => updateSchedule(sched.id, { type: 'interval', every: sched.every || 1, unit: sched.unit || 'hours' })}
                                  className={`flex-1 text-[10px] font-bold py-1.5 rounded transition-colors ${sched.type === 'interval' ? 'bg-white dark:bg-neutral-700 text-emerald-600 dark:text-emerald-400 shadow-sm' : 'text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300'}`}
                                >
                                  {t('bpm.canvas.interval', 'A cada')}
                                </button>
                              </div>

                              {sched.type === 'interval' && (
                                <div>
                                  <label className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest block mb-1">{t('bpm.canvas.interval_every', 'Repetir a cada')}</label>
                                  <div className="grid grid-cols-2 gap-2">
                                    <input
                                      type="number"
                                      min={1}
                                      value={sched.every ?? 1}
                                      onChange={(e) => updateSchedule(sched.id, { every: Math.max(1, Math.floor(Number(e.target.value)) || 1) })}
                                      className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 font-mono"
                                    />
                                    <select
                                      value={sched.unit || 'hours'}
                                      onChange={(e) => updateSchedule(sched.id, { unit: e.target.value })}
                                      className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500"
                                    >
                                      <option value="minutes">{t('bpm.canvas.interval_unit_minutes', 'minutos')}</option>
                                      <option value="hours">{t('bpm.canvas.interval_unit_hours', 'horas')}</option>
                                      <option value="days">{t('bpm.canvas.interval_unit_days', 'dias')}</option>
                                    </select>
                                  </div>
                                  {sched.unit === 'days' && (
                                    <div className="mt-2">
                                      <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.interval_time', 'Horário (para dias)')}</label>
                                      <input
                                        type="time"
                                        value={sched.time || ''}
                                        onChange={(e) => updateSchedule(sched.id, { time: e.target.value })}
                                        className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 font-mono"
                                      />
                                    </div>
                                  )}
                                  <p className="text-[9px] text-neutral-400 mt-2 italic">{t('bpm.canvas.interval_hint', 'Minutos e horas contam pelo relógio.')}</p>
                                </div>
                              )}

                              {(sched.type || 'recurring') === 'recurring' && (
                                <>
                              <div className="mb-3">
                                <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-2">{t('bpm.canvas.days_of_week')}</label>
                                <div className="flex flex-wrap gap-2">
                                  {[
                                    { val: '0', label: t('bpm.canvas.days.sunday') },
                                    { val: '1', label: t('bpm.canvas.days.monday') },
                                    { val: '2', label: t('bpm.canvas.days.tuesday') },
                                    { val: '3', label: t('bpm.canvas.days.wednesday') },
                                    { val: '4', label: t('bpm.canvas.days.thursday') },
                                    { val: '5', label: t('bpm.canvas.days.friday') },
                                    { val: '6', label: t('bpm.canvas.days.saturday') },
                                  ].map(day => {
                                    const isSelected = sched.days.includes(day.val);
                                    return (
                                      <button
                                        key={day.val}
                                        onClick={() => {
                                          const newDays = isSelected 
                                            ? sched.days.filter((d: string) => d !== day.val)
                                            : [...sched.days, day.val];
                                          updateSchedule(sched.id, { days: newDays });
                                        }}
                                        className={`w-9 h-9 rounded-full flex items-center justify-center text-[10px] font-bold transition-all ${isSelected ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/30' : 'bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-400 hover:border-emerald-400 hover:text-emerald-500'}`}
                                      >
                                        {day.label}
                                      </button>
                                    )
                                  })}
                                </div>
                                {sched.days.length === 0 && (
                                  <p className="text-[9px] text-neutral-400 mt-2 italic">{t('bpm.canvas.executes_every_day')}</p>
                                )}
                              </div>

                              <div className="mb-2">
                                <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.time_hh_mm')}</label>
                                <input 
                                  type="time" 
                                  value={sched.time} 
                                  onChange={(e) => updateSchedule(sched.id, { time: e.target.value })}
                                  className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 font-mono"
                                />
                              </div>
                                </>
                              )}

                              {sched.type === 'once' && (
                                <div>
                                  <label className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest block mb-1">{t('bpm.canvas.once_datetime', 'Data e hora da execução')}</label>
                                  <input 
                                    type="datetime-local" 
                                    value={sched.dateTime} 
                                    onChange={(e) => updateSchedule(sched.id, { dateTime: e.target.value })}
                                    className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 font-mono"
                                  />
                                  <p className="text-[9px] text-neutral-400 mt-2 italic">{t('bpm.canvas.once_hint', 'Executa uma única vez, na data e hora escolhidas (relógio da máquina onde o Agente roda).')}</p>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                      )
                    })()}

                    {triggerTypes.includes('webhook') && (
                      <div className="space-y-4 pt-4 border-t border-emerald-500/20 mt-4">
                        <div className="flex items-center justify-between mb-2">
                          <h5 className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest">{t('bpm.canvas.webhook_config', 'Configuração Webhook')}</h5>
                        </div>
                        
                        <div className="bg-neutral-50 dark:bg-neutral-900/50 rounded-lg p-3 border border-neutral-100 dark:border-neutral-800">
                          <label className="text-[9px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.webhook_url', 'URL do Webhook')}</label>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              readOnly
                              value={webhookUrl}
                              className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded px-2 py-1 text-[10px] text-neutral-500 font-mono"
                            />
                            <button 
                              onClick={(e) => {
                                e.preventDefault();
                                navigator.clipboard.writeText(webhookUrl);
                                toast(t('bpm.canvas.copied', 'Copiado para a área de transferência!'), 'success');
                              }}
                              className="px-2 py-1 bg-neutral-200 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 rounded text-[10px] font-bold hover:bg-neutral-300 dark:hover:bg-neutral-700 transition-colors"
                            >
                              Copy
                            </button>
                          </div>
                          
                          <p className="text-[9px] text-neutral-500 mt-2 leading-relaxed">
                            {t('bpm.canvas.webhook_hint', 'Envie uma requisição HTTP para esta URL para iniciar o fluxo. O JSON enviado no corpo (body) da requisição estará disponível nas variáveis do fluxo.')}
                          </p>
                          <p className="text-[9px] text-neutral-500 mt-1 leading-relaxed">
                            {'Use os campos recebidos como {{webhook.campo}} nas ações. Envie o segredo no cabeçalho Authorization: Bearer <segredo> (ou X-Webhook-Secret).'}
                          </p>
                        </div>

                        <div className="bg-amber-500/5 border border-amber-500/20 rounded-lg p-3 space-y-2">
                          <label className="text-[9px] font-bold text-amber-600 uppercase tracking-widest block">{t('bpm.canvas.webhook_secret', 'Segredo do Webhook')}</label>
                          {newWebhookSecret ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                readOnly
                                value={newWebhookSecret}
                                className="w-full bg-white dark:bg-neutral-950 border border-amber-300 dark:border-amber-900 rounded px-2 py-1 text-[10px] font-mono"
                              />
                              <button
                                onClick={(e) => {
                                  e.preventDefault();
                                  navigator.clipboard.writeText(newWebhookSecret);
                                  toast(t('bpm.canvas.copied', 'Copiado para a área de transferência!'), 'success');
                                }}
                                className="px-2 py-1 bg-amber-500 text-white rounded text-[10px] font-bold hover:bg-amber-600 transition-colors"
                              >
                                Copy
                              </button>
                            </div>
                          ) : (
                            <p className="text-[10px] text-neutral-500">
                              {selectedNode.data?.triggerWebhookSecretHash
                                ? t('bpm.canvas.webhook_secret_set', 'Segredo configurado (não pode ser exibido de novo). Gere outro para substituir.')
                                : t('bpm.canvas.webhook_secret_missing', 'Sem segredo, o fluxo recusa todas as chamadas. Gere um segredo.')}
                            </p>
                          )}
                          {newWebhookSecret && (
                            <p className="text-[9px] text-amber-700 dark:text-amber-400 leading-relaxed">
                              {t('bpm.canvas.webhook_secret_once', 'Copie agora: ele só é mostrado desta vez. Depois salve o fluxo.')}
                            </p>
                          )}
                          <button
                            onClick={(e) => { e.preventDefault(); void generateWebhookSecret(); }}
                            className="w-full bg-white dark:bg-neutral-900 text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-800 hover:bg-amber-50 dark:hover:bg-amber-900/20 font-bold text-[10px] uppercase tracking-widest py-2 rounded-lg transition-all"
                          >
                            {selectedNode.data?.triggerWebhookSecretHash
                              ? t('bpm.canvas.webhook_secret_regen', 'Gerar novo segredo')
                              : t('bpm.canvas.webhook_secret_generate', 'Gerar segredo')}
                          </button>
                        </div>
                        
                        <div>
                           <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-widest block mb-1">{t('bpm.canvas.http_method', 'Método HTTP Permitido')}</label>
                           <select 
                             value={(selectedNode.data?.triggerWebhookMethod as string) || 'POST'} 
                             onChange={(e) => updateNodeData(selectedNode.id, { triggerWebhookMethod: e.target.value })}
                             className="w-full bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-emerald-500 font-mono"
                           >
                             <option value="POST">POST</option>
                             <option value="GET">GET</option>
                             <option value="PUT">PUT</option>
                             <option value="PATCH">PATCH</option>
                           </select>
                        </div>
                      </div>
                    )}
                  </div>
    </>
  );
}