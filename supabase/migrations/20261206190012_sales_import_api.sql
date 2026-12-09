-- 012_sales_import_api — wrappers de servidor (srv_*) da importação de VENDAS (Etapa 1.4)
-- Parte de vendas do 012_api da revisão 2.1. As funções reais ficam no schema privado app; o schema
-- exposto pela API só tem estes wrappers, executáveis exclusivamente por service_role (a Edge Function
-- import-sales). p_actor é o usuário do JWT já verificado pela função. Não há wrappers de posts,
-- convites nem exclusão de loja aqui: ficam para as etapas correspondentes.
create function public.srv_start_import(p_actor uuid, p_store uuid, p_kind text, p_file_name text, p_file_size integer,
    p_column_map jsonb, p_unit_price boolean, p_core_version text, p_idempotency_key uuid, p_client_hash_hint text)
returns uuid language sql security invoker set search_path = '' as $$
  select app.start_import(p_actor, p_store, p_kind, p_file_name, p_file_size, p_column_map, p_unit_price,
                          p_core_version, p_idempotency_key, p_client_hash_hint) $$;
create function public.srv_import_upload_state(p_actor uuid, p_import uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select app.import_upload_state(p_actor, p_import) $$;
create function public.srv_stage_import_chunk(p_actor uuid, p_import uuid, p_seq integer, p_offset integer,
    p_length integer, p_chunk_sha256 text, p_rows jsonb, p_rows_total integer, p_rows_skipped integer,
    p_encoding text, p_delimiter text, p_header_count integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select app.stage_import_chunk(p_actor, p_import, p_seq, p_offset, p_length, p_chunk_sha256, p_rows,
                                p_rows_total, p_rows_skipped, p_encoding, p_delimiter, p_header_count) $$;
create function public.srv_restart_import_upload(p_actor uuid, p_import uuid, p_encoding text) returns void
language sql security invoker set search_path = '' as $$ select app.restart_import_upload(p_actor, p_import, p_encoding) $$;
create function public.srv_finalize_import_upload(p_actor uuid, p_import uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select app.finalize_import_upload(p_actor, p_import) $$;
create function public.srv_commit_sales_import(p_actor uuid, p_import uuid, p_overlap_decision text,
    p_overlap_rows_seen integer, p_replace_import_id uuid) returns jsonb
language sql security invoker set search_path = '' as $$
  select app.commit_sales_import(p_actor, p_import, p_overlap_decision, p_overlap_rows_seen, p_replace_import_id) $$;
create function public.srv_rollback_import(p_actor uuid, p_import uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select app.rollback_import(p_actor, p_import) $$;
create function public.srv_cancel_import(p_actor uuid, p_import uuid) returns jsonb
language sql security invoker set search_path = '' as $$ select app.cancel_import(p_actor, p_import) $$;
create function public.srv_fail_import(p_actor uuid, p_import uuid, p_code text) returns jsonb
language sql security invoker set search_path = '' as $$
  select app.fail_import(i.id, p_code) from public.imports i
   where i.id = p_import and i.uploaded_by = p_actor $$;
create function public.srv_import_status(p_actor uuid, p_import uuid) returns jsonb
language sql security invoker set search_path = '' as $$
  select app.import_summary(i.id) from public.imports i
   where i.id = p_import and app.member_has_role(p_actor, i.organization_id, array['owner','admin','analyst','viewer']) $$;

revoke all on function
  public.srv_start_import(uuid, uuid, text, text, integer, jsonb, boolean, text, uuid, text),
  public.srv_import_upload_state(uuid, uuid),
  public.srv_stage_import_chunk(uuid, uuid, integer, integer, integer, text, jsonb, integer, integer, text, text, integer),
  public.srv_restart_import_upload(uuid, uuid, text),
  public.srv_finalize_import_upload(uuid, uuid),
  public.srv_commit_sales_import(uuid, uuid, text, integer, uuid),
  public.srv_rollback_import(uuid, uuid),
  public.srv_cancel_import(uuid, uuid),
  public.srv_fail_import(uuid, uuid, text),
  public.srv_import_status(uuid, uuid)
from public, anon, authenticated;

grant execute on function
  app.start_import(uuid, uuid, text, text, integer, jsonb, boolean, text, uuid, text),
  app.import_upload_state(uuid, uuid),
  app.stage_import_chunk(uuid, uuid, integer, integer, integer, text, jsonb, integer, integer, text, text, integer),
  app.restart_import_upload(uuid, uuid, text),
  app.finalize_import_upload(uuid, uuid),
  app.commit_sales_import(uuid, uuid, text, integer, uuid),
  app.rollback_import(uuid, uuid),
  app.cancel_import(uuid, uuid),
  app.fail_import(uuid, text, text),
  app.import_summary(uuid),
  app.member_has_role(uuid, uuid, text[])
to service_role;
grant execute on function
  public.srv_start_import(uuid, uuid, text, text, integer, jsonb, boolean, text, uuid, text),
  public.srv_import_upload_state(uuid, uuid),
  public.srv_stage_import_chunk(uuid, uuid, integer, integer, integer, text, jsonb, integer, integer, text, text, integer),
  public.srv_restart_import_upload(uuid, uuid, text),
  public.srv_finalize_import_upload(uuid, uuid),
  public.srv_commit_sales_import(uuid, uuid, text, integer, uuid),
  public.srv_rollback_import(uuid, uuid),
  public.srv_cancel_import(uuid, uuid),
  public.srv_fail_import(uuid, uuid, text),
  public.srv_import_status(uuid, uuid)
to service_role;
-- app.undo_sales_import e app.audit: nenhum grant (só chamadas internas).

-- O commit de até 100 mil linhas não cabe no limite de 8 s herdado do authenticator. Verificado na
-- Etapa 1.1: o dono das migrations pode ajustar o timeout do service_role, e um timeout definido
-- dentro da função não estende o da sessão.
alter role service_role set statement_timeout = '60s';
notify pgrst, 'reload config';
