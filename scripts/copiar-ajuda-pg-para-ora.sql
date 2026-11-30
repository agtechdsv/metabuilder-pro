-- =====================================================================================================
-- Copia a AJUDA (textual e interativa) de um projeto para outro: padrão kika-projetos/vendas-pg  ->  kika-projetos/vendas-ora
--
-- Rode no SQL Editor do Supabase da PLATAFORMA (projeto "main"), nunca no banco do cliente.
--
-- A ajuda não tem tabela própria: mora no JSON dos casos de uso. O script copia, caso de uso por caso de uso (o par é o SLUG):
--   ui_views.layout_config  ->  screen_help, screen_help_hidden   (ajuda da tela)
--                           ->  interactive_help                  (tutoriais "Mostrar como faz"; os ids de campo são trocados pelos do destino)
--                           ->  fields_metadata[campo].label.help (dica de cada campo, em qualquer zona)
--   ui_components.config    ->  <zona>_config.label.help          (o "?" que o app em execução lê nos campos)
--
-- Como os campos têm ids diferentes em cada projeto, o par de um campo é (tabela, coluna) sem diferenciar maiúsculas de
-- minúsculas (pedidos.status do PostgreSQL = PEDIDOS.STATUS do Oracle); colunas com nome diferente entram na lista _alias abaixo.
--
-- Regras de segurança:
--   * NÃO sobrescreve: tela, tutorial ou campo que já tem ajuda no destino é mantido (mude overwrite para true para sobrescrever);
--   * só casos de uso publicados (status = 'delivered') que existem nos DOIS projetos (mesmo slug); o que só existe de um lado é listado no relatório;
--   * caso de uso do destino com rascunho em edição (draft_config) NÃO é alterado e aparece no relatório;
--   * não mexe em nenhuma outra configuração (colunas, layout, ações...);
--   * pode ser rodado de novo sem efeito colateral.
--
-- Roda dentro de uma transação. O relatório final mostra o que foi copiado e o que ficou de fora.
--   * Para só simular (relatório sem gravar): troque dry_run para true abaixo.
--   * Para desfazer depois de rodar: não há volta automática; faça antes um backup do ui_views do destino
--       (create table ui_views_bkp_ajuda as select * from ui_views where project_id = '<id do vendas-ora>';).
-- =====================================================================================================

BEGIN;

-- Parâmetros (troque aqui)
CREATE TEMP TABLE _cfg (ws text, src text, dst text, overwrite boolean, dry_run boolean) ON COMMIT DROP;
INSERT INTO _cfg VALUES ('kika-projetos', 'vendas-pg', 'vendas-ora', false, false);

CREATE OR REPLACE FUNCTION pg_temp.has_help(j jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  SELECT j IS NOT NULL AND (
    (jsonb_typeof(j) = 'object' AND EXISTS (SELECT 1 FROM jsonb_each_text(j) e WHERE btrim(e.value) <> ''))
    OR (jsonb_typeof(j) = 'string' AND btrim(j #>> '{}') <> '')
  )
$f$;

-- ----------------------------------------------------------------------------------------------------
-- 1) Pares de campos e de casos de uso
-- ----------------------------------------------------------------------------------------------------
CREATE TEMP TABLE _proj ON COMMIT DROP AS
  SELECT p1.id AS src_id, p2.id AS dst_id
    FROM _cfg c
    JOIN workspaces w ON w.slug = c.ws
    JOIN projects p1 ON p1.workspace_id = w.id AND p1.slug = c.src
    JOIN projects p2 ON p2.workspace_id = w.id AND p2.slug = c.dst;

-- Colunas com nome DIFERENTE nos dois bancos (tabela, coluna na origem, coluna no destino; tudo em minúsculas). Acrescente aqui o que o
-- relatório apontar em ids_de_campo_sem_par.
CREATE TEMP TABLE _alias (tbl text, src_col text, dst_col text) ON COMMIT DROP;
INSERT INTO _alias VALUES ('produtos', 'description', 'descricao');

CREATE TEMP TABLE _fmap ON COMMIT DROP AS
  SELECT DISTINCT ON (f1.id) f1.id AS src_id, f2.id AS dst_id
    FROM _proj p
    JOIN models m1 ON m1.project_id = p.src_id
    JOIN models m2 ON m2.project_id = p.dst_id AND lower(m2.db_table_name) = lower(m1.db_table_name)
    JOIN fields f1 ON f1.model_id = m1.id
    LEFT JOIN _alias a ON a.tbl = lower(m1.db_table_name) AND a.src_col = lower(f1.db_column_name)
    JOIN fields f2 ON f2.model_id = m2.id AND lower(f2.db_column_name) = lower(coalesce(a.dst_col, f1.db_column_name))
   ORDER BY f1.id, f2.id;

CREATE TEMP TABLE _vmap ON COMMIT DROP AS
  SELECT v1.slug, v1.id AS src_id, v2.id AS dst_id
    FROM _proj p
    JOIN ui_views v1 ON v1.project_id = p.src_id AND v1.status = 'delivered' AND v1.view_type <> 'system'
    JOIN ui_views v2 ON v2.project_id = p.dst_id AND v2.status = 'delivered' AND v2.slug = v1.slug;

-- troca os ids de campo do projeto de origem pelos do destino, dentro de um JSON ou de um texto
CREATE OR REPLACE FUNCTION pg_temp.remap_txt(t text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  IF t IS NULL THEN RETURN NULL; END IF;
  FOR r IN SELECT src_id::text AS s, dst_id::text AS d FROM _fmap LOOP
    t := replace(t, r.s, r.d);
  END LOOP;
  RETURN t;
END
$f$;

CREATE OR REPLACE FUNCTION pg_temp.remap(j jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN j IS NULL THEN NULL ELSE pg_temp.remap_txt(j::text)::jsonb END
$f$;

-- ----------------------------------------------------------------------------------------------------
-- 2) Cópia
-- ----------------------------------------------------------------------------------------------------
CREATE TEMP TABLE _report (slug text, kind text, detail text) ON COMMIT DROP;

DO $do$
DECLARE
  cfgrow record;
  v record; e record; c record;
  lc jsonb; fm jsonb; ent jsonb; lbl jsonb; cfg jsonb; scfg jsonb; zlabel jsonb;
  dk text; z text; ow boolean; dry boolean;
  n_screen int; n_tours int; n_field int; n_comp int; n_skip int; n_unmapped int; src_pid uuid;
BEGIN
  SELECT * INTO cfgrow FROM _cfg;
  ow := cfgrow.overwrite; dry := cfgrow.dry_run;
  SELECT src_id INTO src_pid FROM _proj;
  IF src_pid IS NULL THEN RAISE EXCEPTION 'Projeto de origem ou de destino não encontrado (confira os parâmetros no início do script).'; END IF;

  FOR v IN
    SELECT vm.slug, vm.src_id, vm.dst_id, s.layout_config AS s_lc, d.layout_config AS d_lc, d.draft_config AS d_draft
      FROM _vmap vm
      JOIN ui_views s ON s.id = vm.src_id
      JOIN ui_views d ON d.id = vm.dst_id
     ORDER BY vm.slug
  LOOP
    IF v.d_draft IS NOT NULL AND jsonb_typeof(v.d_draft) <> 'null' THEN
      INSERT INTO _report VALUES (v.slug, 'ignorado_rascunho', 'o destino tem rascunho em edição: publique ou descarte o rascunho e rode de novo');
      CONTINUE;
    END IF;

    lc := coalesce(v.d_lc, '{}'::jsonb);
    fm := coalesce(lc -> 'fields_metadata', '{}'::jsonb);
    n_screen := 0; n_tours := 0; n_field := 0; n_comp := 0; n_skip := 0; n_unmapped := 0;

    -- ajuda da tela
    IF pg_temp.has_help(v.s_lc -> 'screen_help') THEN
      IF ow OR NOT pg_temp.has_help(lc -> 'screen_help') THEN
        lc := lc || jsonb_build_object('screen_help', v.s_lc -> 'screen_help'); n_screen := n_screen + 1;
      ELSE n_skip := n_skip + 1; END IF;
    END IF;
    IF v.s_lc ? 'screen_help_hidden' AND (ow OR NOT (lc ? 'screen_help_hidden')) THEN
      lc := lc || jsonb_build_object('screen_help_hidden', v.s_lc -> 'screen_help_hidden');
    END IF;

    -- ajuda interativa (tutoriais): os ids de campo dos passos passam a ser os do destino
    IF jsonb_typeof(v.s_lc -> 'interactive_help' -> 'tours') = 'array' AND jsonb_array_length(v.s_lc -> 'interactive_help' -> 'tours') > 0 THEN
      -- coalesce: destino sem a chave interactive_help dá NULL, e NOT NULL não é verdadeiro (o tutorial não seria copiado)
      IF ow OR NOT coalesce(jsonb_typeof(lc -> 'interactive_help' -> 'tours') = 'array' AND jsonb_array_length(lc -> 'interactive_help' -> 'tours') > 0, false) THEN
        lc := lc || jsonb_build_object('interactive_help', pg_temp.remap(v.s_lc -> 'interactive_help'));
        n_tours := jsonb_array_length(v.s_lc -> 'interactive_help' -> 'tours');
        -- ids do projeto de origem que NÃO acharam par no destino (o passo ficaria apontando para um campo que não existe lá)
        SELECT count(DISTINCT u[1]) INTO n_unmapped
          FROM regexp_matches((lc -> 'interactive_help')::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') AS u
         WHERE EXISTS (SELECT 1 FROM fields f JOIN models m ON m.id = f.model_id WHERE m.project_id = src_pid AND f.id::text = u[1]);
      ELSE n_skip := n_skip + 1; END IF;
    END IF;

    -- dica de cada campo (filtro, grid e formulário)
    FOR e IN SELECT key, value FROM jsonb_each(coalesce(v.s_lc -> 'fields_metadata', '{}'::jsonb)) LOOP
      CONTINUE WHEN NOT pg_temp.has_help(e.value -> 'label' -> 'help');
      dk := pg_temp.remap_txt(e.key);
      ent := fm -> dk;
      -- chave que não achou par e não existe no destino (ex.: campo calculado de outro caso de uso): não cria entrada solta
      CONTINUE WHEN ent IS NULL AND dk = e.key;
      IF NOT ow AND ent IS NOT NULL AND pg_temp.has_help(ent -> 'label' -> 'help') THEN n_skip := n_skip + 1; CONTINUE; END IF;
      lbl := coalesce(ent -> 'label', '{}'::jsonb) || jsonb_build_object('help', e.value -> 'label' -> 'help');
      IF e.value -> 'label' ? 'help_custom' THEN lbl := lbl || jsonb_build_object('help_custom', e.value -> 'label' -> 'help_custom'); END IF;
      IF e.value -> 'label' ? 'help_hidden' THEN lbl := lbl || jsonb_build_object('help_hidden', e.value -> 'label' -> 'help_hidden'); END IF;
      fm := jsonb_set(fm, ARRAY[dk], coalesce(ent, '{}'::jsonb) || jsonb_build_object('label', lbl));
      n_field := n_field + 1;
    END LOOP;
    lc := jsonb_set(lc, '{fields_metadata}', fm);

    IF NOT dry AND lc IS DISTINCT FROM coalesce(v.d_lc, '{}'::jsonb) THEN
      UPDATE ui_views SET layout_config = lc WHERE id = v.dst_id;
    END IF;

    -- o app em execução lê a dica dos campos em ui_components (<zona>_config.label.help e, na primeira zona, label.help)
    FOR c IN
      SELECT d.id, d.config AS d_cfg, s.config AS s_cfg
        FROM ui_components d
        JOIN _fmap m ON m.dst_id = d.field_id
        JOIN ui_components s ON s.view_id = v.src_id AND s.field_id = m.src_id
       WHERE d.view_id = v.dst_id
    LOOP
      cfg := coalesce(c.d_cfg, '{}'::jsonb); scfg := coalesce(c.s_cfg, '{}'::jsonb);
      FOREACH z IN ARRAY ARRAY['filter', 'grid', 'form'] LOOP
        zlabel := scfg -> (z || '_config') -> 'label';
        IF pg_temp.has_help(zlabel -> 'help') AND (ow OR NOT pg_temp.has_help(cfg -> (z || '_config') -> 'label' -> 'help')) THEN
          cfg := jsonb_set(cfg, ARRAY[z || '_config'], coalesce(cfg -> (z || '_config'), '{}'::jsonb)
                   || jsonb_build_object('label', coalesce(cfg -> (z || '_config') -> 'label', '{}'::jsonb) || jsonb_build_object('help', zlabel -> 'help')));
        END IF;
      END LOOP;
      IF pg_temp.has_help(scfg -> 'label' -> 'help') AND (ow OR NOT pg_temp.has_help(cfg -> 'label' -> 'help')) THEN
        cfg := cfg || jsonb_build_object('label', coalesce(cfg -> 'label', '{}'::jsonb) || jsonb_build_object('help', scfg -> 'label' -> 'help'));
      END IF;
      IF cfg IS DISTINCT FROM coalesce(c.d_cfg, '{}'::jsonb) THEN
        IF NOT dry THEN UPDATE ui_components SET config = cfg WHERE id = c.id; END IF;
        n_comp := n_comp + 1;
      END IF;
    END LOOP;

    INSERT INTO _report VALUES (v.slug, CASE WHEN dry THEN 'simulado' ELSE 'copiado' END,
      format('tela=%s tutoriais=%s campos=%s componentes=%s ja_tinham=%s ids_de_campo_sem_par=%s', n_screen, n_tours, n_field, n_comp, n_skip, n_unmapped));
  END LOOP;

  -- casos de uso publicados que só existem de um lado (não há para onde copiar)
  INSERT INTO _report
    SELECT v1.slug, 'so_na_origem', 'não existe (ou não está publicado) com este slug no destino'
      FROM _proj p JOIN ui_views v1 ON v1.project_id = p.src_id AND v1.status = 'delivered' AND v1.view_type <> 'system'
     WHERE NOT EXISTS (SELECT 1 FROM ui_views v2 WHERE v2.project_id = p.dst_id AND v2.slug = v1.slug AND v2.status = 'delivered');
  INSERT INTO _report VALUES ('(geral)', 'campos_com_par', (SELECT count(*)::text FROM _fmap));
END
$do$;

-- ----------------------------------------------------------------------------------------------------
-- 3) Relatório
-- ----------------------------------------------------------------------------------------------------
SELECT slug, kind, detail FROM _report ORDER BY kind, slug;

COMMIT;
