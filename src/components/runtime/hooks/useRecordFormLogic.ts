import { useState, useEffect, useRef } from 'react'
import { resolveFkColumn, warnFkResolution, warnInferredReference, getPkColumn, readCol, pickPkField, inferJoins } from '@/lib/schemaResolver'
import { evaluateFormula } from '@/lib/formulaEvaluator'
import { createClient } from '@/utils/supabase/client'
import { useToast } from '@/components/ui/Toast'
import { getModelSchemaName } from '@/components/runtime/utils/schemaHelper'
import { relOptionsKey, getCachedRelOptions, setCachedRelOptions, dedupeRelFetch } from '@/lib/relationalOptionsCache'

export interface UseRecordFormLogicProps {
  mode: 'create' | 'edit' | 'view';
  fields: any[];
  initialData?: any;
  onSave: (data: any) => Promise<void>;
  onCancel: () => void;
  logicType?: string;
  masterModelId?: string;
  masterModelName?: string;
  joins?: any[];
  initialTab?: string;
  detailsItemTitles?: Record<string, string>;
  projectId?: string;
  secretToken?: string;
  tunnelChannel?: any;
  isTunnelReady?: boolean;
  project?: any;
  refreshTrigger?: number;
  isPageMode?: boolean;
}

// "Expandir Tudo" disparava uma busca por registro ao mesmo tempo (dezenas de queries pelo túnel de uma vez).
// As excedentes estouravam o timeout e voltavam vazias, sem erro visível. Aqui limitamos a 3 simultâneas;
// o timeout só começa a contar depois que a busca ganha a vez.
const SUB_FETCH_LIMIT = 3
let subFetchActive = 0
const subFetchWaiters: Array<() => void> = []
const acquireSubFetchSlot = async () => {
  if (subFetchActive < SUB_FETCH_LIMIT) { subFetchActive++; return }
  await new Promise<void>((resolve) => subFetchWaiters.push(resolve))
}
const releaseSubFetchSlot = () => {
  const next = subFetchWaiters.shift()
  if (next) next()
  else subFetchActive--
}

/** true se o elemento está de fato visível na janela (ex.: um drawer fechado fica deslocado para fora da tela) */
function isOnScreen(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight
}

export function useRecordFormLogic(props: UseRecordFormLogicProps) {
  const {
    mode, fields, initialData, onSave, onCancel, logicType, masterModelId, masterModelName,
    joins = [], initialTab = 'master', detailsItemTitles, projectId, secretToken,
    tunnelChannel, isTunnelReady, project, refreshTrigger, isPageMode = false
  } = props;
  const [formData, setFormData] = useState<any>(initialData || {})
  const [activeTab, setActiveTab] = useState<'master' | string>(initialTab)
  const { toast } = useToast()

  useEffect(() => {
    if (initialData) {
      const data = { ...initialData }
      if (data._isNew && fields?.length > 0) {
        const pkField = fields.find(f => f.is_primary_key) || fields.find(f => (f.db_column_name || '').toLowerCase() === 'id')
        if (pkField) {
          const typeStr = pkField.db_data_type?.toLowerCase() || ''
          const isInt = typeStr.includes('int') || typeStr.includes('serial') || typeStr.includes('number')
          const pkName = pkField.db_column_name.split('.').pop() || 'id'
          if (!data[pkName] && !isInt) {
            data[pkName] = crypto.randomUUID()
          }
        } else if (!data.id && !data.ID) {
          data.id = crypto.randomUUID()
        }
      }
      setFormData(data)
    }
  }, [initialData, fields])

  const formRef = useRef<HTMLFormElement>(null)
  
  useEffect(() => {
    if (mode === 'view') return;
    const timer = setTimeout(() => {
      if (formRef.current && isOnScreen(formRef.current)) {
        // Find the first visible and enabled input/textarea/select
        const firstInput = formRef.current.querySelector('input:not([type="hidden"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), select:not([disabled]):not([readonly])') as HTMLElement
        if (firstInput) {
          firstInput.focus({ preventScroll: true })
        }
      }
    }, 150)
    return () => clearTimeout(timer)
  }, [mode, initialData, refreshTrigger, activeTab])
  const [relationalOptions, setRelationalOptions] = useState<Record<string, any[]>>({})
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({})
  const [loadingSubDetails, setLoadingSubDetails] = useState<Record<string, boolean>>({})

  const isEmbedded = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embedded') === 'true'
  const handleCancel = () => {
    if (isEmbedded && isPageMode) {
      window.parent.postMessage({ type: 'CLOSE_MODAL' }, '*')
    } else {
      onCancel()
    }
  }

  // Busca sub-detalhes de um registro sob demanda (lazy loading)
  // chamado ao expandir a cortina de um detalhe pela primeira vez
  const fetchSubDetailsInner = async (detail: any, tableName: string, pkCol: string, pkValue: any) => {
    let subJoins = joins.filter((j: any) => j.from?.toLowerCase() === tableName?.toLowerCase())

    if (subJoins.length === 0) return

    const supabaseClient = createClient()
    const allSubDetails: any[] = []
    let loadFailed = false

    for (const join of subJoins) {
      if (!pkValue) continue

      let data: any[] = []

      if (projectId) {
        // Query via the secure data tunnel (até 3 tentativas se o agente não responder a tempo)
        let attempt = 0
        while (true) {
        const queryId = crypto.randomUUID()

        try {
          data = await new Promise<any[]>((resolve, reject) => {
            const isTemporary = !tunnelChannel || !isTunnelReady
            const channelName = `tunnel:${projectId}`
            const channel = isTemporary ? supabaseClient.channel(channelName) : tunnelChannel
            let resolved = false

            const handleResult = (payload: any) => {
              if (payload.payload?.queryId === queryId) {
                resolved = true
                cleanup()
                if (payload.payload.success) {
                  resolve(payload.payload.data || [])
                } else {
                  reject(new Error(payload.payload.error || 'Error fetching sub-details'))
                }
              }
            }

            const cleanup = () => {
              try {
                const bindings = channel.bindings?.broadcast
                if (Array.isArray(bindings)) {
                  const cleanBindings = bindings.filter((b: any) => {
                    const match = b.callback === handleResult
                    if (match && channel.channelAdapter) {
                      channel.channelAdapter.off('broadcast', b.ref)
                    }
                    return !match
                  })
                  channel.bindings.broadcast = cleanBindings
                }

                if (isTemporary) {
                  channel.unsubscribe()
                  supabaseClient.removeChannel(channel)
                }
              } catch (err) {
                console.error('[MetaBuilder] Error cleaning up channel in RecordForm:', err)
              }
            }

            channel.on('broadcast', { event: `query_result_${queryId}` }, handleResult)
            channel.on('broadcast', { event: 'sql_result' }, handleResult)

            let fetchJoins = (joins || []).filter((j: any) => j.from?.toLowerCase() === join.to.toLowerCase())
          
            const targetSubModel = project?.models?.find((m: any) => (m.db_table_name || m.table_name || '').toLowerCase() === join.to?.toLowerCase())
            const modelId = targetSubModel?.id
            let customField = detailsItemTitles?.[modelId || '']
            if (!customField && detailsItemTitles) {
              const toLower = join.to?.toLowerCase()
              for (const [k, v] of Object.entries(detailsItemTitles)) {
                if (k.toLowerCase() === toLower) {
                  customField = v
                  break
                }
                const m = project?.models?.find((pm: any) => pm.id === k)
                if (m && (m.db_table_name || m.table_name || '').toLowerCase() === toLower) {
                  customField = v
                  break
                }
              }
            }
            if (customField && customField.includes('.')) {
              const relatedTable = customField.split('.')[0]
              const relTableLower = relatedTable.toLowerCase()
              const hasJoin = fetchJoins.some((j: any) => (j.to || j.toTable)?.toLowerCase() === relTableLower)
              if (!hasJoin) {
                const sourceModel = targetSubModel || project?.models?.find((m: any) => (m.db_table_name || m.table_name || '').toLowerCase() === join.to?.toLowerCase())
                // FK da filha para a tabela do título: relação declarada > join > metadado (foreign_key_table); nome só em último caso (avisado)
                const fkRes = resolveFkColumn({ models: (project as any)?.models, relations: (project as any)?.relations, joins, childTable: join.to, parentTable: relatedTable })
                warnFkResolution(fkRes, join.to, relatedTable)
                const linkField = fkRes.column
                  ? sourceModel?.fields?.find((f: any) => (f.db_column_name || '').split('.').pop()?.toLowerCase() === fkRes.column!.toLowerCase())
                  : undefined
                if (linkField) {
                  const targetRelModel = project?.models?.find((m: any) => (m.db_table_name || m.table_name || '').toLowerCase() === relTableLower)
                  const targetDbTable = targetRelModel?.db_table_name || relatedTable
                  fetchJoins.push({
                    from: join.to,
                    local: linkField.db_column_name,
                    localKey: linkField.db_column_name,
                    to: targetDbTable,
                    foreignKey: linkField.foreign_key_column || getPkColumn((project as any)?.models, targetDbTable) || 'id',
                    type: 'left'
                  })
                }
              }
            }

            const sendPayload = {
              type: 'broadcast',
              event: 'sql_query',
              payload: {
                queryId,
                table: join.to,
                schemaName: getModelSchemaName(project, join.to),
                action: 'select',
                token: secretToken,
                joins: fetchJoins,
                filters: { [join.foreignKey]: String(pkValue) },
                limit: 100,
                offset: 0
              }
            }

            if (isTemporary) {
              channel.subscribe((status: string) => {
                if (status === 'SUBSCRIBED') {
                  channel.send(sendPayload)
                }
              })
            } else {
              channel.send(sendPayload)
            }

            // Timeout fallback
            setTimeout(() => {
              if (!resolved) {
                resolved = true
                cleanup()
                console.warn(`[MetaBuilder] Timeout fetching sub-details in RecordForm for queryId ${queryId}`)
                reject(new Error('__timeout__'))
              }
            }, 8000)
          })
          break
        } catch (err: any) {
          if (err?.message === '__timeout__' && attempt < 2) { attempt++; continue }
          if (err?.message === '__timeout__') loadFailed = true
          console.error(`[MetaBuilder] Error fetching sub-details from ${join.to} via tunnel:`, err)
          break
        }
        }
      } else {
        // Fallback to direct fetch or supabase query
        try {
             // Auto-join ALL foreign keys of the sub-model so the UI fallback can find titles!
             const uniqueJoins: any[] = []
             const detailModel = (project as any)?.models?.find((m: any) => {
               const tbl = (m.db_table_name || m.table_name || '').toLowerCase();
               return tbl === join.to?.toLowerCase();
             })
             
             if (detailModel && detailModel.fields) {
                detailModel.fields.forEach((f: any) => {
                   let relatedTable = f.foreign_key_table || f.widget_options?.component?.rel_table || f.config?.component?.rel_table || f.config?.form_config?.component?.rel_table;
                   if (!relatedTable && f.db_column_name?.toLowerCase().endsWith('_id')) {
                      const base = f.db_column_name.toLowerCase().replace(/_id$/, '');
                      if ((project as any)?.models?.some((m: any) => (m.db_table_name || m.table_name) === base + 's')) relatedTable = base + 's';
                      else if ((project as any)?.models?.some((m: any) => (m.db_table_name || m.table_name) === base + 'es')) relatedTable = base + 'es';
                      else if ((project as any)?.models?.some((m: any) => (m.db_table_name || m.table_name) === base)) relatedTable = base;
                      if (relatedTable) warnInferredReference(f.db_column_name, relatedTable);
                   }
                   const isValidModel = relatedTable ? (project as any)?.models?.some((m: any) => (m.db_table_name || m.table_name) === relatedTable) : false;
                   if (relatedTable && isValidModel && !uniqueJoins.find((j: any) => j.to === relatedTable)) {
                      uniqueJoins.push({
                         from: join.to,
                         localKey: f.db_column_name,
                         to: relatedTable,
                         foreignKey: f.foreign_key_column || getPkColumn((project as any)?.models, relatedTable) || 'id'
                      });
                   }
                });
             }

             // console.log(`[DEBUG RecordFormLogic] Fetching sub-details for ${join.to} uniqueJoins:`, uniqueJoins)

          if (project?.db_type === 'postgres') {
             const url = new URL(`${window.location.origin}/api/${join.to}`)
             url.searchParams.set(`filter_${join.foreignKey}`, String(pkValue))
             if (uniqueJoins.length > 0) {
               url.searchParams.set('joins', JSON.stringify(uniqueJoins))
             }
             const res = await fetch(url.toString())
             const json = await res.json()
             if (json.data) data = json.data
          } else {
            let selectStr = '*'
            if (uniqueJoins.length > 0) {
              selectStr = '*, ' + uniqueJoins.map((j: any) => `${j.to}(*)`).join(', ')
            }
            const { data: directData } = await (supabaseClient as any)
              .from(join.to)
              .select(selectStr)
              .eq(join.foreignKey, String(pkValue))
            if (directData) data = directData
          }
        } catch (err) {
          console.error(`[MetaBuilder] Error fetching details directly from ${join.to}:`, err)
        }
      }

      if (data) {
        allSubDetails.push(...data.map((d: any) => ({ ...d, model_name: join.to, _origRow: { ...d } })))
      }
    }

    // Se a busca falhou de vez (sem resposta do agente), não grava lista vazia: o registro continua "não carregado"
    // e uma nova expansão tenta de novo, em vez de mostrar "Nenhum registro" por engano.
    if (loadFailed) return

    // Injeta os sub-detalhes no registro correto dentro de formData._details
    setFormData((prev: any) => {
      const newDetails = (prev._details || []).map((d: any) => {
        const dPk = d[pkCol] || d[pkCol.toUpperCase()] || d.id || d.ID
        if (String(dPk) === String(pkValue) && d.model_name?.toLowerCase() === tableName.toLowerCase()) {
          return { ...d, _details: allSubDetails }
        }
        return d
      })
      return { ...prev, _details: newDetails }
    })
  }

  const fetchSubDetailsForRecord = async (detail: any, tableName: string, pkCol: string, pkValue: any) => {
    await acquireSubFetchSlot()
    try {
      return await fetchSubDetailsInner(detail, tableName, pkCol, pkValue)
    } finally {
      releaseSubFetchSlot()
    }
  }

  // Busca detalhes de 1º nível automaticamente caso não venham preenchidos (ex: aberto em modal inline ou abas de timeline)
  useEffect(() => {
    if (mode === 'create') return
    const masterId = formData?.id ?? formData?.ID ?? (
      formData ? Object.entries(formData).find(([k]) => /^id$/i.test(k))?.[1] : undefined
    )
    if (!masterId) return
    // Linhas vindas de uma LISTA com joins trazem "_details" = as próprias linhas planas do JOIN (sem model_name).
    // Isso não são detalhes carregados: só pulamos a busca se já houver detalhes rotulados com a tabela (model_name).
    if (Array.isArray(formData._details) && formData._details.some((d: any) => d?.model_name)) return
    if (!joins || joins.length === 0) return

    const mName = (masterModelName || '').toLowerCase()
    // Tabela do mestre: pelo nome informado e pelo modelo (masterModelId); join do mestre = "from" igual a essa tabela
    const masterTableNames = new Set([
      mName,
      String((project as any)?.models?.find((m: any) => String(m.id) === String(masterModelId))?.db_table_name || '').toLowerCase(),
    ].filter(Boolean))
    const masterJoins = joins.filter((j: any) => masterTableNames.has(String(j.from || '').toLowerCase()))
    if (masterJoins.length === 0) return

    let isMounted = true
    const fetchMasterDetails = async () => {
      const supabaseClient = createClient()
      const allDetails: any[] = []

      for (const join of masterJoins) {
        if (!join.to) continue
        const fk = join.foreignKey || join.foreign_key
        if (!fk) { console.warn('[MetaBuilder] Join sem coluna de chave estrangeira; relação ignorada:', join); continue }
        // Valor do lado pai da join (localKey); só sem ele usa a chave primária do registro
        const localVal = (join.localKey ? readCol(formData, join.localKey) : undefined) ?? masterId

        let detailData: any[] = []
        if (projectId) {
          const queryId = crypto.randomUUID()
          try {
            detailData = await new Promise<any[]>((resolve, reject) => {
              const isTemporary = !tunnelChannel || !isTunnelReady
              const channelName = `tunnel:${projectId}`
              const channel = isTemporary ? supabaseClient.channel(channelName) : tunnelChannel
              let resolved = false

              const handleResult = (payload: any) => {
                if (payload.payload?.queryId === queryId) {
                  resolved = true
                  cleanup()
                  if (payload.payload.success) {
                    resolve(payload.payload.data || [])
                  } else {
                    reject(new Error(payload.payload.error || 'Error fetching details'))
                  }
                }
              }

              const cleanup = () => {
                try {
                  const bindings = channel.bindings?.broadcast
                  if (Array.isArray(bindings)) {
                    const cleanBindings = bindings.filter((b: any) => {
                      const match = b.callback === handleResult
                      if (match && channel.channelAdapter) {
                        channel.channelAdapter.off('broadcast', b.ref)
                      }
                      return !match
                    })
                    channel.bindings.broadcast = cleanBindings
                  }
                  if (isTemporary) {
                    channel.unsubscribe()
                    supabaseClient.removeChannel(channel)
                  }
                } catch (_) {}
              }

              channel.on('broadcast', { event: `query_result_${queryId}` }, handleResult)
              channel.on('broadcast', { event: 'sql_result' }, handleResult)

              const sendPayload = {
                type: 'broadcast',
                event: 'sql_query',
                payload: {
                  queryId,
                  table: join.to,
                  schemaName: getModelSchemaName(project, join.to),
                  action: 'select',
                  token: secretToken,
                  joins: [],
                  filters: { [fk]: String(localVal) },
                  limit: 200,
                  offset: 0
                }
              }

              if (isTemporary) {
                channel.subscribe((status: string) => {
                  if (status === 'SUBSCRIBED') channel.send(sendPayload)
                })
              } else {
                channel.send(sendPayload)
              }

              setTimeout(() => {
                if (!resolved) {
                  resolved = true
                  cleanup()
                  resolve([])
                }
              }, 8000)
            })
          } catch (err) {
            console.error('[MetaBuilder] Erro ao buscar detalhes via túnel:', err)
          }
        } else {
          try {
            if (project?.db_type === 'postgres') {
              const url = new URL(`${window.location.origin}/api/${join.to}`)
              url.searchParams.set('limit', '1000')
              url.searchParams.set(`filter_${fk}`, String(localVal))
              const res = await fetch(url.toString())
              const json = await res.json()
              if (json.data) detailData = json.data
            } else {
              const { data: directData } = await (supabaseClient as any)
                .from(join.to)
                .select('*')
                .eq(fk, String(localVal))
              if (directData) detailData = directData
            }
          } catch (err) {
            console.error('[MetaBuilder] Erro ao buscar detalhes diretamente:', err)
          }
        }

        if (detailData && detailData.length > 0) {
          allDetails.push(...detailData.map((d: any) => ({
            ...d,
            model_name: join.to,
            display_model_name: join.to,
            _origRow: { ...d }
          })))
        }
      }

      if (isMounted && allDetails.length > 0) {
        setFormData((prev: any) => ({ ...prev, _details: allDetails }))
      }
    }

    fetchMasterDetails()
    return () => { isMounted = false }
  }, [mode, masterModelName, joins, projectId, secretToken, isTunnelReady, formData?.id, formData?.ID])

  useEffect(() => {
    let cancelled = false
    const fetchAllRelational = async () => {
      const supabase = createClient()
      const newOptions: Record<string, any[]> = {}

      const fieldsToFetch = [...fields]
      // console.log(`[MetaBuilder:RecordForm] detailsItemTitles:`, detailsItemTitles);
      if (detailsItemTitles && project?.models) {
        Object.entries(detailsItemTitles).forEach(([mId, fieldConfig]) => {
          const model = project.models.find((m: any) => String(m.id) === String(mId))
          if (model && model.fields && typeof fieldConfig === 'string') {
            let localFieldId = null;
            let targetModelId = null;
            let targetFieldId = null;
            try {
              if (fieldConfig.startsWith('{')) {
                 const parsed = JSON.parse(fieldConfig);
                 if (parsed.relation_path && parsed.relation_path.length > 0) {
                     localFieldId = parsed.relation_path[0].foreign_column_id;
                     targetModelId = parsed.relation_path[0].to_model_id;
                 } else if (parsed.target_field_id) {
                     localFieldId = parsed.target_field_id;
                 }
                 targetFieldId = parsed.target_field_id;
              }
            } catch(e) {}
            
            if (localFieldId) {
               const field = model.fields.find((f: any) => f.id === localFieldId);
               if (field) {
                  let existingIndex = fieldsToFetch.findIndex(f => f.id === field.id);
                  let fieldToPush = existingIndex !== -1 ? { ...fieldsToFetch[existingIndex] } : { ...field, model_id: model.id, model_name: model.db_table_name || model.table_name };
                  
                  if (targetModelId && targetFieldId && project?.models) {
                      const targetModel = project.models.find((m: any) => String(m.id) === String(targetModelId));
                      if (targetModel) {
                          const targetField = targetModel.fields?.find((f: any) => String(f.id) === String(targetFieldId));
                          const targetPk = targetModel.fields?.find((f: any) => f.is_primary_key) || pickPkField(targetModel) || { db_column_name: 'id' };
                          if (targetField && targetPk) {
                              const cleanVal = targetPk.db_column_name.includes('.') ? targetPk.db_column_name.split('.').pop() : targetPk.db_column_name;
                              const cleanLbl = targetField.db_column_name.includes('.') ? targetField.db_column_name.split('.').pop() : targetField.db_column_name;
                              fieldToPush._injected_rel = {
                                  rel_table: targetModel.db_table_name,
                                  rel_value: cleanVal,
                                  rel_label: cleanLbl,
                                  type: 'select',
                                  options_type: 'relational'
                              };
                              // console.log(`[MetaBuilder:RecordForm] Injected relation into field ${field.id}: ${targetModel.db_table_name} (${cleanVal}, ${cleanLbl})`);
                          }
                      }
                  }
                  
                  if (existingIndex !== -1) {
                      fieldsToFetch[existingIndex] = fieldToPush;
                  } else {
                      fieldsToFetch.push(fieldToPush);
                  }
               }
            }
          }
        })
      }

      // console.log(`[MetaBuilder:RecordForm] fetchAllRelational trigger. fieldsToFetch mapped count: ${fieldsToFetch.length} | project db_type: ${project?.db_type}`);

      // Busca o componente em TODAS as zonas de config — não parar na primeira zona que existir
      // pois form_config pode ter label/content mas não ter component definido.
      // Ordem: _injected_rel > form_config > grid_config > filter_config > raiz > widget
      const resolveComp = (field: any) => field._injected_rel ||
        field.config?.form_config?.component ||
        field.config?.grid_config?.component ||
        field.config?.filter_config?.component ||
        field.config?.component ||
        field.widget_options?.component;

      const mapRelOptions = (data: any[], comp: any) => data.map((item: any) => {
        const getVal = (key: string) => {
          if (!key) return undefined;
          const searchKey = key.includes('.') ? key.split('.').pop()! : key;
          const foundKey = Object.keys(item).find(k => k.toLowerCase() === searchKey.toLowerCase());
          return foundKey ? item[foundKey] : undefined;
        }
        return {
          label: getVal(comp.rel_label) || item.display_label || Object.values(item)[1] || Object.values(item)[0],
          value: getVal(comp.rel_value) || item.id || item.ID || Object.values(item)[0],
          filter_value: comp.filter_column ? getVal(comp.filter_column) : undefined,
          ...item
        }
      })

      const assignOptions = (target: Record<string, any[]>, field: any, opts: any[]) => {
        target[field.id] = opts
        if (field.db_column_name) {
          target[field.db_column_name] = opts
          const cleanCol = field.db_column_name.includes('.') ? field.db_column_name.split('.').pop() : field.db_column_name
          if (cleanCol) target[cleanCol] = opts
        }
      }

      // Enums (ex.: Status) também são cacheados — antes cada abertura do formulário fazia uma chamada HTTP nova
      const enumCacheKey = (comp: any) => relOptionsKey(projectId || '', '__enum2__' + comp.rel_table, '')

      const relCacheKey = (comp: any) =>
        relOptionsKey(projectId || '', comp.rel_table, `${comp.rel_label}|${comp.rel_value}|${comp.filter_column || ''}`)

      // Passo 1 (instantâneo): aplica listas já em cache para o formulário não abrir com "Selecione..."
      // enquanto a revalidação abaixo ainda está a caminho. Não sobrescreve nada que já esteja carregado.
      if (projectId && process.env.NEXT_PUBLIC_IS_EJECTED_APP !== 'true') {
        const cachedOptions: Record<string, any[]> = {}
        for (const field of fieldsToFetch) {
          const comp = resolveComp(field)
          if (comp && comp.rel_table && comp.options_type !== 'enumeration' && comp.rel_label && comp.rel_value) {
            const cached = getCachedRelOptions(relCacheKey(comp))
            if (cached && cached.length > 0) assignOptions(cachedOptions, field, mapRelOptions(cached, comp))
          } else if (comp && comp.options_type === 'enumeration' && comp.rel_table) {
            const cachedEnum = getCachedRelOptions(enumCacheKey(comp))
            if (cachedEnum && cachedEnum.length > 0) {
              cachedOptions[field.id] = cachedEnum
              if (field.db_column_name) cachedOptions[field.db_column_name] = cachedEnum
            }
          }
        }
        if (Object.keys(cachedOptions).length > 0 && !cancelled) {
          setRelationalOptions(prev => ({ ...cachedOptions, ...prev }))
        }
      }

      // Passo 2: busca/revalida todos os campos em paralelo (antes era um a um, somando as idas e voltas pelo túnel)
      await Promise.all(fieldsToFetch.map(async (field) => {
        const comp = resolveComp(field);
        const isRelationalComp = comp && (
           comp.rel_table || 
           (['select', 'radio', 'checkbox', 'autocomplete', 'Combo (Select)', 'Radio Buttons', 'Checkbox Group', 'Autocomplete (Busca Dinâmica)'].includes(comp.type)) || 
           comp.options_type === 'relational' || 
           comp.options_type === 'enumeration'
        );
        if (isRelationalComp && comp.rel_table && comp.options_type !== 'enumeration') {
          try {
            if (projectId) {
              // Não abrir canal temporário: supabase.channel() devolve o MESMO canal do túnel (mesmo tópico) e o
              // cleanup do temporário derrubava o canal compartilhado. Este efeito re-executa quando o túnel fica pronto.
              if ((!tunnelChannel || !isTunnelReady) && process.env.NEXT_PUBLIC_IS_EJECTED_APP !== 'true') return

              const cacheKey = relCacheKey(comp)
              const queryId = crypto.randomUUID()
              const dbType = (project?.db_type || 'postgres').toLowerCase()
              const isOracle = dbType === 'oracle'
              const relLabel = isOracle ? comp.rel_label.toUpperCase() : comp.rel_label
              const relVal = isOracle ? comp.rel_value.toUpperCase() : comp.rel_value
              const filterCol = comp.filter_column ? (isOracle ? comp.filter_column.toUpperCase() : comp.filter_column) : null
              const colsToSelect = Array.from(new Set([`"${relLabel}"`, `"${relVal}"`, filterCol ? `"${filterCol}"` : null].filter(Boolean))).join(', ')
              const relTable = isOracle ? `"${comp.rel_table.toUpperCase()}"` : `"${comp.rel_table}"`
              const rawQuery = `SELECT ${colsToSelect} FROM ${relTable}`

              const schemaToUse = getModelSchemaName(project, comp.rel_table)
              // console.log(`[MetaBuilder:RecordForm] Fetching relational options for ${comp.rel_table} with schemaName:`, schemaToUse)
              // console.log(`[MetaBuilder:RecordForm] Query:`, rawQuery)

              const data = await dedupeRelFetch(cacheKey, () => new Promise<any[]>((resolve, reject) => {
                const isTemporary = !tunnelChannel || !isTunnelReady
                const channelName = `tunnel:${projectId}`
                const channel = isTemporary ? supabase.channel(channelName) : tunnelChannel
                let resolved = false
                const cleanup = () => {
                  try {
                    const bindings = channel.bindings?.broadcast
                    if (Array.isArray(bindings)) {
                      const cleanBindings = bindings.filter((b: any) => {
                        const match = b.callback === handleResult
                        if (match && channel.channelAdapter) {
                          channel.channelAdapter.off('broadcast', b.ref)
                        }
                        return !match
                      })
                      channel.bindings.broadcast = cleanBindings
                    }
                    if (isTemporary) {
                       channel.unsubscribe()
                       supabase.removeChannel(channel)
                    }
                  } catch (e) { }
                }

                const handleResult = (payload: any) => {
                  if (payload.payload?.queryId === queryId) {
                    resolved = true
                    cleanup()
                    // console.log(`[MetaBuilder:RecordForm] Relational options for ${comp.rel_table} returned:`, payload.payload)
                    if (payload.payload.success) resolve(payload.payload.data || [])
                    else reject(new Error(payload.payload.error || 'Error fetching relational options'))
                  }
                }
                channel.on('broadcast', { event: `query_result_${queryId}` }, handleResult)
                channel.on('broadcast', { event: 'sql_result' }, handleResult)

                const sendPayload = {
                  type: 'broadcast',
                  event: 'sql_query',
                  payload: {
                    queryId,
                    table: comp.rel_table,
                    schemaName: schemaToUse,
                    action: 'select',
                    query: rawQuery,
                    sql: rawQuery,
                    token: secretToken,
                    joins: [],
                    limit: 1000,
                    offset: 0
                  }
                }

                if (isTemporary) {
                  channel.subscribe((status: string) => {
                    if (status === 'SUBSCRIBED') {
                      channel.send(sendPayload)
                    }
                  })
                } else {
                  channel.send(sendPayload)
                }

                setTimeout(() => {
                  if (!resolved) {
                    resolved = true
                    console.warn(`[MetaBuilder:RecordForm] Timeout fetching relational options for ${comp.rel_table} (25s)`)
                    resolve([])
                  }
                }, 25000)
              }))

              // Guard: only store if we actually got data (timeout resolves with [])
              if (data && data.length > 0) {
                setCachedRelOptions(cacheKey, data)
                assignOptions(newOptions, field, mapRelOptions(data, comp))
              }
            } else {
              // Direct query or Postgres API fallback
              let relData = null
              const isEjectedApp = process.env.NEXT_PUBLIC_IS_EJECTED_APP === 'true'
              if (isEjectedApp) {
                 const res = await fetch(`/api/${comp.rel_table}?limit=1000`)
                 const json = await res.json()
                 if (json.data) relData = json.data
              } else {
                 const { data } = await (supabase as any).from(comp.rel_table).select('*').order(comp.rel_column)
                 relData = data
              }
              
              if (relData) {
                const mappedDirect = relData.map((item: any) => ({
                  label: item[comp.rel_label] || item[comp.rel_label?.toUpperCase()] || item[comp.rel_label?.toLowerCase()] || Object.values(item)[1] || Object.values(item)[0],
                  value: item[comp.rel_value] || item[comp.rel_value?.toUpperCase()] || item[comp.rel_value?.toLowerCase()] || item.id || Object.values(item)[0],
                  filter_value: comp.filter_column ? (item[comp.filter_column] || item[comp.filter_column?.toUpperCase()] || item[comp.filter_column?.toLowerCase()]) : undefined
                }))
                newOptions[field.id] = mappedDirect
                if (field.db_column_name) {
                  newOptions[field.db_column_name] = mappedDirect
                  const cleanCol = field.db_column_name.includes('.') ? field.db_column_name.split('.').pop() : field.db_column_name
                  if (cleanCol) {
                    newOptions[cleanCol] = mappedDirect
                  }
                }
              }
            }
          } catch (err) {
            console.error(`Error fetching relational options for field ${field.id}:`, err)
          }
        } else if (isRelationalComp && comp.options_type === 'enumeration' && comp.rel_table) {
          try {
            const enumKey = enumCacheKey(comp)
            const formatted = await dedupeRelFetch(enumKey, async () => {
              const res = await fetch(`/api/enumerations?id=${encodeURIComponent(comp.rel_table)}`)
              if (!res.ok) return []
              const result = await res.json()
              if (!(result.data && result.data.values)) return []
              return result.data.values.map((v: any) => {
                if (typeof v === 'string') return { label: v, value: v }
                return {
                  label: v.description || v.label || v.value || '',
                  value: v.value !== undefined ? v.value : (v.description || ''),
                  // "oculto nos formulários" (Studio, Enums): o formulário não oferece, mas o registro que já tem o valor continua mostrando-o
                  ...(v.hidden ? { hidden: true } : {})
                }
              })
            })
            if (formatted.length > 0) {
              setCachedRelOptions(enumKey, formatted)
              newOptions[field.id] = formatted
              if (field.db_column_name) {
                newOptions[field.db_column_name] = formatted
              }
            }
          } catch (err) {
            console.error(`Error fetching enumeration options for field ${field.id}:`, err)
          }
        }
      }))
      if (cancelled) return
      // Merge into existing options: never let a stale/timed-out call wipe out good data
      setRelationalOptions(prev => {
        const merged: Record<string, any[]> = { ...prev }
        for (const [key, vals] of Object.entries(newOptions)) {
          // Only overwrite if the new data is non-empty, or no prior data existed
          if (vals.length > 0 || !merged[key] || merged[key].length === 0) {
            merged[key] = vals
          }
        }
        return merged
      })
      
      // Auto-fill reverse dependencies (e.g. virtual category fields based on loaded product ID)
      setFormData((prev: any) => {
        let changed = false;
        const nextData = { ...prev };
        
        for (const field of fields) {
          const comp = field.config?.form_config?.component || field.config?.component || field.widget_options?.component;
          if (comp?.depends_on && comp?.filter_column && newOptions[field.id]) {
            const depName = comp.depends_on;
            const depBase = depName.split('.').pop() || depName;
            const fieldBase = field.db_column_name.split('.').pop() || field.db_column_name;
            
            // Check master fields
            const masterVal = nextData[field.db_column_name] || nextData[fieldBase];
            if (masterVal) {
              const currentDep = nextData[depName] ?? nextData[depBase] ?? nextData[depBase.toUpperCase()];
              if (currentDep === undefined || currentDep === null || currentDep === '') {
                const opt = newOptions[field.id].find((o: any) => String(o.value) === String(masterVal));
                if (opt && opt.filter_value) {
                  nextData[depName] = opt.filter_value;
                  nextData[depBase] = opt.filter_value;
                  changed = true;
                }
              }
            }

            // Check detail rows
            if (nextData._details && Array.isArray(nextData._details)) {
              nextData._details = nextData._details.map((row: any) => {
                let rowChanged = false;
                const newRow = { ...row };
                const fieldModelName = field.model_name || (field.db_column_name?.includes('.') ? field.db_column_name.split('.')[0] : null);
                if (row.model_name?.toLowerCase() === fieldModelName?.toLowerCase()) {
                  const rowVal = newRow[field.db_column_name] || newRow[fieldBase] || newRow[fieldBase.toUpperCase()];
                  if (rowVal) {
                    const isLocalDep = fields.some(f => (f.model_name?.toLowerCase() === row.model_name?.toLowerCase()) && (f.db_column_name === depName || f.id === depName));
                    
                    let currentDep = newRow[depName] ?? newRow[depBase] ?? newRow[depBase.toUpperCase()];
                    if (!isLocalDep) {
                      currentDep = currentDep ?? nextData[depName] ?? nextData[depBase];
                    }

                    if (currentDep === undefined || currentDep === null || currentDep === '') {
                      const opt = newOptions[field.id].find((o: any) => String(o.value) === String(rowVal));
                      if (opt && opt.filter_value) {
                        newRow[depName] = opt.filter_value;
                        newRow[depBase] = opt.filter_value;
                        rowChanged = true;
                        changed = true;
                      }
                    }
                  }
                }
                return rowChanged ? newRow : row;
              });
            }
          }
        }
        
        return changed ? nextData : prev;
      });
    }

    if (fields.length > 0) {
      fetchAllRelational()
    }
    return () => { cancelled = true }
  }, [fields, isTunnelReady, tunnelChannel, project, projectId, refreshTrigger])


  // Identifica quem é o mestre atual (pode ser o ID ou o Nome da tabela)
  const currentMasterId = masterModelId || fields.find((f: any) => f.model_name?.toLowerCase() === masterModelName?.toLowerCase())?.model_id

  const masterFields = fields.filter((f: any) => {
    const isMaster = !f.model_id ||
      (currentMasterId && String(f.model_id) === String(currentMasterId)) ||
      (masterModelName && f.model_name?.toLowerCase().trim() === masterModelName?.toLowerCase().trim())

    if (!isMaster) return false
    return (!!masterModelName || f.zone === 3 || f.zone === '3' || f.zone === undefined || f.zone === null)
  })

  const detailFields = fields.filter((f: any) => {
    const isMaster = (currentMasterId && String(f.model_id) === String(currentMasterId)) ||
      (masterModelName && f.model_name?.toLowerCase().trim() === masterModelName?.toLowerCase().trim())
    return f.model_id && !isMaster
  })

  // FILTRAGEM HIERÁRQUICA: 
  // Só mostramos como aba as tabelas que são FILHAS DIRETAS do mestre atual no array de JOINS ou via heurística
  // Sem joins no caso de uso: deduz do esquema (metadado primeiro; nome só em último caso, avisado)
  const effectiveJoins = Array.isArray(joins) && joins.length > 0 ? joins : inferJoins((project as any)?.models, masterModelName);

  const detailTables = Array.from(new Set(
    detailFields
      .filter((f: any) => {
        if (masterModelName && f.model_name?.toLowerCase().trim() === masterModelName?.toLowerCase().trim()) return false;
        // Se não houver joins nem mesmo na heurística, mostra tudo (fallback antigo)
        if (effectiveJoins.length === 0) return true;
        // Verifica se existe um join de masterModelName -> f.model_name
        return effectiveJoins.some((j: any) => (j.from?.toLowerCase() === masterModelName?.toLowerCase()) && j.to?.toLowerCase() === f.model_name?.toLowerCase())
      })
      .map((f: any) => f.model_name || 'Details')
  ))

  /** Dispara um fluxo BPM síncrono pelo túnel; rejeita se o fluxo bloquear, resolve com os dados (possivelmente alterados) */
  const requestBpmSync = (eventType: string, rowData: any) => {
    const queryId = crypto.randomUUID();
    const payloadToSave = rowData;
    return new Promise<any>((resolve, reject) => {
          let resolved = false;

          const handleResult = (payload: any) => {
             if (payload.payload?.queryId === queryId) {
                resolved = true;
                cleanup();
                if (payload.payload.success) {
                   resolve(payload.payload.data ? payload.payload.data[0] : null);
                } else {
                   reject(new Error(payload.payload.error || 'Ação bloqueada pelo fluxo BPM.'));
                }
             }
          };

          const cleanup = () => {
             try {
                const bindings = tunnelChannel.bindings?.broadcast;
                if (Array.isArray(bindings)) {
                   const cleanBindings = bindings.filter((b: any) => {
                      const match = b.callback === handleResult;
                      if (match && tunnelChannel.channelAdapter) {
                         tunnelChannel.channelAdapter.off('broadcast', b.ref);
                      }
                      return !match;
                   });
                   tunnelChannel.bindings.broadcast = cleanBindings;
                }
             } catch(err) {}
          };

          tunnelChannel.on('broadcast', { event: `query_result_${queryId}` }, handleResult);
          tunnelChannel.on('broadcast', { event: 'sql_result' }, handleResult);
          
          tunnelChannel.send({
             type: 'broadcast',
             event: 'sql_query',
             payload: {
                queryId,
                action: 'trigger_bpm_sync',
                tableName: masterModelName,
                eventType,
                rowData: payloadToSave,
                token: secretToken
             }
          });
          
          setTimeout(() => {
             if (!resolved) {
                resolved = true;
                cleanup();
                console.warn(`[BPM] Timeout esperando validação síncrona do BPM (queryId: ${queryId}). Prosseguindo para não travar a tela...`);
                resolve(payloadToSave); // Continua se der timeout
             }
          // Espera a resposta do Agente: ela chega assim que o fluxo termina (sem fluxo, na hora). 1s era pouco: com o fluxo
          // levando mais que isso, a tela gravava antes do bloqueio chegar. Se o Agente não responder, segue para não travar a tela.
          }, 8000);
    });
  }

  // "Ao Carregar Formulário": roda o fluxo ao abrir um registro novo/em edição e aplica os dados que ele alterar (ex.: valores padrão)
  const onLoadFiredFor = useRef<any>(null)
  useEffect(() => {
    if (mode === 'view' || !initialData || !projectId || !tunnelChannel || !isTunnelReady || !masterModelName) return
    if (onLoadFiredFor.current === initialData) return
    onLoadFiredFor.current = initialData
    requestBpmSync('ON_LOAD', { ...initialData })
      .then((loaded: any) => {
        if (!loaded) return
        const { _bpmMessage, ...loadedData } = loaded
        // só aplica o que o fluxo de fato alterou, para não sobrescrever o que o usuário já digitou
        const changes = Object.fromEntries(Object.entries(loadedData).filter(([k, v]) => v !== (initialData as any)[k]))
        if (Object.keys(changes).length > 0) setFormData((prev: any) => ({ ...prev, ...changes }))
        if (_bpmMessage) toast(_bpmMessage, 'info')
      })
      .catch((err: any) => {
        toast(err.message, 'error')
        onCancel?.()
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData, mode, projectId, tunnelChannel, isTunnelReady, masterModelName])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    let payloadToSave = { ...formData }

    // ======== BPM SYNC EVENT ========
    // Se o túnel estiver pronto e tivermos os dados necessários, disparamos o fluxo síncrono.
    if (projectId && tunnelChannel && isTunnelReady && masterModelName) {
      const eventType = mode === 'create' ? 'BEFORE_INSERT' : 'BEFORE_UPDATE';

      try {
        const syncData = await requestBpmSync(eventType, payloadToSave)

        if (syncData) {
           payloadToSave = syncData;
           // "só gravar após aprovar": o pedido já está na fila; a gravação que segue é guardada pelo Agente (não é executada), e a marca não vai ao banco
           delete payloadToSave._bpmHeld;
           if (payloadToSave._bpmMessage) {
              toast(payloadToSave._bpmMessage, 'info');
              delete payloadToSave._bpmMessage;
           }
        }
      } catch (err: any) {
        // Bloqueio! Ação abortada pelo BPM.
        toast(err.message, 'error');
        return; // ABORT SAVE
      }
    }
    // ======== END BPM SYNC EVENT ========

    Object.keys(payloadToSave).forEach(key => {
      if (key.startsWith('virt_') || fields.find((f: any) => f.db_column_name === key)?.is_virtual) {
        delete payloadToSave[key]
      }
    })

    // console.log('[RecordForm] handleSubmit - payload keys:', Object.keys(payloadToSave), '| payload:', JSON.stringify(payloadToSave).slice(0, 500))
    onSave(payloadToSave)
  }

  useEffect(() => {
    const data = { ...(initialData || {}) }
    
    // console.log('[RecordForm Debug] useEffect initialData trigger.', { mode, initialDetailsLength: data._details?.length, detailTables })
    
    // Inject empty details for master_detail or cadastro if not provided
    if (mode === 'create' && (!data._details || data._details.length === 0)) {
      const dDetails: any[] = []
      const newExpandedState: Record<string, boolean> = {}
      
      // Use the exact same detailTables array that determines the tabs
      detailTables.forEach(tableName => {
        const newId = crypto.randomUUID()
        dDetails.push({
          model_name: tableName,
          _isNew: true,
          // criada sozinha pelo formulário: só é gravada se o usuário mexer nela (veja isUntouchedAutoDetail)
          _auto: true,
          id: newId
        })
        newExpandedState[`detail-${tableName}-${newId}`] = true
      })
      
      // console.log('[RecordForm Debug] Injecting empty details!', { dDetails })
      data._details = dDetails
      
      // Expande automaticamente as abas recém injetadas
      setExpandedDetails(prev => ({ ...prev, ...newExpandedState }))
      
      // Foco automático no primeiro campo da tela para o novo registro
      setTimeout(() => {
        // Só dentro deste formulário e só se ele estiver visível: o drawer de "Novo Registro" fica montado fora da tela
        // mesmo fechado, e buscar no documento inteiro focava o primeiro filtro da página (rolando a tela até ele).
        if (!formRef.current || !isOnScreen(formRef.current)) return
        const firstInput = formRef.current.querySelector('input:not([type="hidden"]), select, textarea') as HTMLElement
        if (firstInput) firstInput.focus({ preventScroll: true })
      }, 300)
    }
    
    setFormData(data)
    // Using JSON.stringify(detailTables) to safely include it as a dependency without causing loops
  }, [initialData, mode, logicType, masterModelId, fields, JSON.stringify(detailTables)])

  // Motor Reativo de Fórmulas
  useEffect(() => {
    if (!fields) return;

    const mainModelName = masterModelName || project?.models?.find((m: any) => m.id === masterModelId)?.db_table_name;

    const evaluateRowFormulas = (rowData: any, parentData: any, isMaster: boolean): { row: any, hasChanges: boolean } => {
      let currentRow = { ...rowData };
      let hasChanges = false;

      // 1. Evaluate children first (bottom-up)
      if (currentRow._details && Array.isArray(currentRow._details)) {
        let subHasChanges = false;
        const newDetails = currentRow._details.map((subRow: any) => {
          const result = evaluateRowFormulas(subRow, currentRow, false);
          if (result.hasChanges) subHasChanges = true;
          return result.row;
        });
        
        if (subHasChanges) {
          currentRow._details = newDetails;
          hasChanges = true;
        }
      }

      // 2. Build local detailsData for this row
      const rowDetailsData: Record<string, any[]> = {};
      (currentRow._details || []).forEach((d: any) => {
        const tName = d.model_name || d.model;
        if (tName) {
          if (!rowDetailsData[tName]) rowDetailsData[tName] = [];
          rowDetailsData[tName].push(d);
        }
      });

      // 3. Evaluate formulas for THIS row
      const currentRowName = isMaster ? mainModelName : (currentRow.model_name || currentRow.model);
      
      fields.forEach(field => {
        const tokens = field.config?.content?.formula_tokens || [];
        if (tokens.length === 0) return;

        const isMasterZone = !field.model_name || !mainModelName || field.model_name.toLowerCase() === mainModelName.toLowerCase();

        // Check if this field belongs to this row
        if (isMaster) {
          if (!isMasterZone) return;
        } else {
          const detailTableName = field.model_name;
          if (currentRowName?.toLowerCase() !== detailTableName?.toLowerCase()) return;
        }

        const mappedRow = { ...parentData, ...currentRow };
        if (currentRowName) {
          Object.keys(currentRow).forEach(k => {
            mappedRow[`${currentRowName}.${k}`] = currentRow[k];
          });
        }

        const computedValue = evaluateFormula(tokens, mappedRow, rowDetailsData, currentRow, currentRowName);
        if (computedValue !== null && computedValue !== undefined && String(computedValue) !== String(currentRow[field.db_column_name])) {
          currentRow[field.db_column_name] = computedValue;
          hasChanges = true;
        }
      });

      return { row: currentRow, hasChanges };
    };

    const result = evaluateRowFormulas(formData, formData, true);
    
    if (result.hasChanges) {
      // Reaplica as fórmulas sobre o estado MAIS RECENTE (atualização funcional). Antes gravava 'result.row', montado
      // a partir de um instantâneo antigo do formData: se duas buscas de itens (Expandir Tudo) terminavam quase juntas,
      // a gravação das fórmulas sobrescrevia o resultado da segunda e aquele pedido ficava sem os itens.
      setFormData((prev: any) => {
        const latest = evaluateRowFormulas(prev, prev, true)
        return latest.hasChanges ? latest.row : prev
      })
    }
  }, [formData, fields]);
  return {
    formData, setFormData,
    activeTab, setActiveTab,
    formRef,
    relationalOptions,
    expandedDetails, setExpandedDetails,
    loadingSubDetails, setLoadingSubDetails,
    currentMasterId,
    masterFields,
    detailFields,
    detailTables,
    handleSubmit,
    fetchSubDetailsForRecord,
    handleCancel
  };
}
