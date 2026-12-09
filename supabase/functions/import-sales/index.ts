// Edge Function import-sales: envio de vendas em blocos (gardd-chunked-sha256-v1) e commit transacional.
// Contrato HTTP em supabase/functions/import-sales/README.md. Rotas: POST …/import-sales/<operação>.
// O JWT é exigido pelo gateway (verify_jwt = true) e conferido de novo no Auth; o id do usuário (p_actor)
// vem só dele. A chave service_role fica nas secrets da função e só chama as RPCs public.srv_*.
import { C, cleanColumnMap, processChunk } from './staging.js';

const URL_BASE = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ALLOWED_ORIGIN = Deno.env.get('GARDD_ALLOWED_ORIGIN') ?? '';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{64}$/;

// Código de erro → status HTTP. Qualquer outro erro vira 500 "internal", sem detalhes.
const STATUS: Record<string, number> = {
  not_authenticated: 401, forbidden: 403, not_found: 404, method_not_allowed: 405,
  file_too_large: 413, chunk_too_large: 413,
  invalid_request: 422, invalid_mapping: 422, invalid_chunk: 422, too_many_rows: 422, no_valid_rows: 422,
  hash_mismatch: 422, invalid_decision: 422, invalid_replacement: 422, period_too_long: 422, invalid_encoding: 422,
  duplicate_file: 409, import_in_progress: 409, mapping_changed: 409, overlap_requires_decision: 409,
  overlap_changed: 409, correction_not_latest: 409, correction_rollback_blocked: 409, encoding_restart_required: 409, invalid_state: 409,
  core_version_mismatch: 409, canceled_by_user: 409, timeout: 409, unsupported_kind: 422,
};

class Falha extends Error {
  constructor(public code: string, public extra: Record<string, unknown> = {}) { super(code); }
}

function cors(): Record<string, string> {
  return ALLOWED_ORIGIN
    ? { 'Access-Control-Allow-Origin': ALLOWED_ORIGIN, 'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
      'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin' }
    : {};
}
function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors() } });
}

// Usuário do JWT, conferido pelo Auth. Chaves anon e service_role não têm usuário: 401.
async function actor(req: Request): Promise<string> {
  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer\s+\S+$/i.test(auth)) throw new Falha('not_authenticated');
  const r = await fetch(`${URL_BASE}/auth/v1/user`, { headers: { Authorization: auth, apikey: ANON_KEY } });
  if (!r.ok) { await r.body?.cancel(); throw new Falha('not_authenticated'); }
  const u = await r.json();
  if (!u || typeof u.id !== 'string' || !UUID.test(u.id)) throw new Falha('not_authenticated');
  return u.id;
}

// Chama uma RPC de servidor. Erros conhecidos do banco viram Falha(código); o resto, "internal".
async function rpc(name: string, args: Record<string, unknown>): Promise<any> {
  const r = await fetch(`${URL_BASE}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (r.ok) return r.status === 204 ? null : await r.json();
  let e: any = {};
  try { e = await r.json(); } catch { /* corpo não é JSON */ }
  const msg = typeof e.message === 'string' ? e.message : '';
  if (e.code === '42501') throw new Falha('forbidden');
  if (e.code === '57014' || r.status === 504) throw new Falha('timeout');
  if (msg in STATUS) {
    const n = /^\d+$/.test(e.details ?? '') ? { overlap_rows: Number(e.details) } : {};
    const cand = msg === 'mapping_changed' && UUID.test(e.details ?? '') ? { replace_candidate_id: e.details } : {};
    const txt = msg === 'correction_rollback_blocked'
      ? { message: 'Esta importação corrigiu um mapeamento e não pode ser desfeita. Para corrigir de novo, faça uma nova importação.' }
      : {};
    throw new Falha(msg, { ...n, ...cand, ...txt });
  }
  console.error('import-sales: erro de banco', name, e.code ?? r.status);   // sem mensagem nem dados
  throw new Falha('internal');
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    if (b && typeof b === 'object' && !Array.isArray(b)) return b;
  } catch { /* cai no erro abaixo */ }
  throw new Falha('invalid_request');
}
function uuid(v: unknown): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new Falha('invalid_request');
  return v.toLowerCase();
}
// Resumo devolvido pelo banco: importação que falhou vira erro HTTP com o próprio código.
function resumo(s: any, okStatus = 200): Response {
  if (!s) throw new Falha('not_found');
  if (s.status === 'failed' && s.error_code) {
    return json(STATUS[s.error_code] ?? 500, { error: s.error_code, import: s });
  }
  return json(okStatus, { import: s });
}

async function start(req: Request, me: string): Promise<Response> {
  const b = await body(req);
  const size = b.file_size, name = b.file_name;
  if (!Number.isInteger(size) || (size as number) < 1) throw new Falha('invalid_request');
  if ((size as number) > C.LIMITES.bytes) throw new Falha('file_too_large', { max_bytes: C.LIMITES.bytes });
  if (typeof name !== 'string' || !name.trim() || name.length > 255) throw new Falha('invalid_request');
  if (typeof b.unit_price !== 'boolean') throw new Falha('invalid_request');
  if (b.client_hash_hint != null && (typeof b.client_hash_hint !== 'string' || !SHA.test(b.client_hash_hint))) throw new Falha('invalid_request');
  if (b.core_version !== C.VERSION) throw new Falha('core_version_mismatch', { core_version: C.VERSION });
  const map = cleanColumnMap(b.column_map);
  if (!map) throw new Falha('invalid_mapping');
  const id = await rpc('srv_start_import', {
    p_actor: me, p_store: uuid(b.store_id), p_kind: 'sales', p_file_name: name.trim(), p_file_size: size,
    p_column_map: map, p_unit_price: b.unit_price, p_core_version: C.VERSION,
    p_idempotency_key: uuid(b.idempotency_key), p_client_hash_hint: b.client_hash_hint ?? null,
  });
  const s = await rpc('srv_import_status', { p_actor: me, p_import: id });
  return json(201, { import: s, chunk: { scheme: C.CHUNK.scheme, min_bytes: C.CHUNK.min, max_bytes: C.CHUNK.max } });
}

async function chunk(req: Request, me: string, q: URLSearchParams): Promise<Response> {
  const id = uuid(q.get('import_id')), seq = Number(q.get('seq')), offset = Number(q.get('offset'));
  if (!Number.isInteger(seq) || seq < 0 || !Number.isInteger(offset) || offset < 0) throw new Falha('invalid_request');
  if (Number(req.headers.get('content-length') ?? 0) > C.CHUNK.max) throw new Falha('chunk_too_large', { max_bytes: C.CHUNK.max });
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > C.CHUNK.max) throw new Falha('chunk_too_large', { max_bytes: C.CHUNK.max });
  const st = await rpc('srv_import_upload_state', { p_actor: me, p_import: id });
  if (!st) throw new Falha('forbidden');
  const pos = { next_seq: st.next_seq, bytes_received: st.bytes_received };
  if (st.status !== 'uploading') throw new Falha('invalid_state', { status: st.status });
  if (bytes.length === 0 || offset + bytes.length > st.file_size) throw new Falha('invalid_chunk', pos);
  if (!C.verifyChunk(bytes, offset + bytes.length === st.file_size)) throw new Falha('invalid_chunk', pos);
  const sha = await C.sha256Hex(bytes);               // sempre calculado aqui, nunca recebido do cliente

  // Bloco já aceito (reenvio) ou fora de ordem: o banco compara sequência, offset e hash e responde
  // repeated: true ou invalid_chunk. Nada é lido nem gravado de novo.
  let p: any = { rows: [], rowsTotal: 0, rowsSkipped: 0, encoding: st.encoding, delimiter: st.delimiter, headerCount: st.header_count };
  if (seq === st.next_seq) {
    p = processChunk(bytes, seq, st);
    if (p.error === 'encoding_restart_required') throw new Falha('encoding_restart_required', { encoding: p.encoding, restart_from: 0 });
    if (p.error) {
      await rpc('srv_fail_import', { p_actor: me, p_import: id, p_code: p.error });
      throw new Falha(p.error);
    }
  }
  try {
    const r = await rpc('srv_stage_import_chunk', {
      p_actor: me, p_import: id, p_seq: seq, p_offset: offset, p_length: bytes.length, p_chunk_sha256: sha,
      p_rows: p.rows, p_rows_total: p.rowsTotal, p_rows_skipped: p.rowsSkipped,
      p_encoding: p.encoding, p_delimiter: p.delimiter, p_header_count: p.headerCount,
    });
    return json(200, { ...r, chunk_sha256: sha });
  } catch (e) {
    if (e instanceof Falha && e.code === 'too_many_rows') {
      await rpc('srv_fail_import', { p_actor: me, p_import: id, p_code: 'too_many_rows' });
      throw new Falha('too_many_rows', { max_rows: C.LIMITES.linhas });
    }
    if (e instanceof Falha && e.code === 'encoding_restart_required') throw new Falha(e.code, { encoding: 'windows-1252', restart_from: 0 });
    if (e instanceof Falha && e.code === 'invalid_chunk') throw new Falha('invalid_chunk', pos);
    throw e;
  }
}

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
  if (req.method !== 'POST') throw new Falha('method_not_allowed');
  const url = new URL(req.url), op = url.pathname.replace(/\/+$/, '').split('/').pop();
  const me = await actor(req);
  if (op === 'start') return await start(req, me);
  if (op === 'chunk') return await chunk(req, me, url.searchParams);
  const b = await body(req), id = uuid(b.import_id);
  switch (op) {
    case 'restart':
      if (b.encoding !== 'windows-1252') throw new Falha('invalid_encoding');
      await rpc('srv_restart_import_upload', { p_actor: me, p_import: id, p_encoding: 'windows-1252' });
      return resumo(await rpc('srv_import_status', { p_actor: me, p_import: id }));
    case 'finalize':
      return resumo(await rpc('srv_finalize_import_upload', { p_actor: me, p_import: id }));
    case 'commit': {
      const d = b.overlap_decision ?? null, seen = b.overlap_rows_seen ?? null, rep = b.replace_import_id ?? null;
      if (d !== null && d !== 'append' && d !== 'replace_period') throw new Falha('invalid_decision');
      if (seen !== null && (!Number.isInteger(seen) || (seen as number) < 0)) throw new Falha('invalid_request');
      return resumo(await rpc('srv_commit_sales_import', {
        p_actor: me, p_import: id, p_overlap_decision: d, p_overlap_rows_seen: seen,
        p_replace_import_id: rep === null ? null : uuid(rep),
      }));
    }
    case 'status':
      return resumo(await rpc('srv_import_status', { p_actor: me, p_import: id }));
    case 'cancel':
      return json(200, { import: await rpc('srv_cancel_import', { p_actor: me, p_import: id }) });
    case 'rollback':
      return resumo(await rpc('srv_rollback_import', { p_actor: me, p_import: id }));
    default:
      throw new Falha('not_found');
  }
}

Deno.serve(async (req) => {
  try {
    return await handle(req);
  } catch (e) {
    if (e instanceof Falha && e.code in STATUS) return json(STATUS[e.code], { error: e.code, ...e.extra });
    if (!(e instanceof Falha)) console.error('import-sales: erro inesperado', e instanceof Error ? e.name : 'desconhecido');
    return json(500, { error: 'internal' });
  }
});
