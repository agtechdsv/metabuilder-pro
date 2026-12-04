-- Histórico de quem criou, editou, publicou, renomeou e excluiu fluxos de automação (28/11/2026).
-- Rode UMA vez no SQL Editor do Supabase da plataforma. Sem esta tabela as automações continuam funcionando
-- (o histórico só deixa de ser gravado).
CREATE TABLE IF NOT EXISTS public.bpm_workflow_history (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  workflow_id   uuid,
  workflow_name text,
  action        text NOT NULL,            -- created | draft_saved | published | renamed | deleted | action_linked | deactivated | activated | duplicated
  actor_kind    text NOT NULL,            -- member (dono/dev) | end_user (usuário final do app)
  actor_id      text,
  actor_name    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bpm_workflow_history_project ON public.bpm_workflow_history (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bpm_workflow_history_workflow ON public.bpm_workflow_history (workflow_id, created_at DESC);

-- RLS fechado: só o servidor (chave de serviço) grava e lê.
ALTER TABLE public.bpm_workflow_history ENABLE ROW LEVEL SECURITY;
