// Apoio dos testes de integração da import-sales contra o Supabase LOCAL (`supabase start`).
// Lê URL e chaves de demonstração do ambiente (API_URL, ANON_KEY, SERVICE_ROLE_KEY de
// `supabase status -o env`). Recusa qualquer URL que não seja local. Só dados fictícios.
import { C } from '../import-sales/staging.js';

export { C };
export const API = Deno.env.get('API_URL') ?? 'http://127.0.0.1:54321';
const ANON = Deno.env.get('ANON_KEY') ?? '';
const SERVICE = Deno.env.get('SERVICE_ROLE_KEY') ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(API)) throw new Error('Estes testes só rodam contra o Supabase local.');
if (!ANON || !SERVICE) throw new Error('Defina ANON_KEY e SERVICE_ROLE_KEY (supabase status -o env).');

export const FN = `${API}/functions/v1/import-sales`;
const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);
export const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
export function concat(parts) {
  const u = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { u.set(p, o); o += p.length; }
  return u;
}
export function igual(obtido, esperado, nome) {
  if (JSON.stringify(obtido) !== JSON.stringify(esperado)) {
    throw new Error(`${nome}: ${JSON.stringify(obtido)} esperado ${JSON.stringify(esperado)}`);
  }
}

const srv = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' };
async function ok(r) {
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}
// Acesso direto ao banco local com a chave de serviço de demonstração (só para montar e conferir).
export const db = {
  insert: async (table, row) => (await ok(await fetch(`${API}/rest/v1/${table}`, { method: 'POST', headers: { ...srv, Prefer: 'return=representation' }, body: JSON.stringify(row) })))[0],
  select: async (table, query) => await ok(await fetch(`${API}/rest/v1/${table}?${query}`, { headers: srv })),
  delete: async (table, query) => await ok(await fetch(`${API}/rest/v1/${table}?${query}`, { method: 'DELETE', headers: srv })),
};

const sufixo = crypto.randomUUID().slice(0, 8);
export async function usuario(nome) {
  const email = `${nome}-${sufixo}@teste-gardd.test`, password = crypto.randomUUID();
  const u = await ok(await fetch(`${API}/auth/v1/admin/users`, { method: 'POST', headers: srv, body: JSON.stringify({ email, password, email_confirm: true }) }));
  const s = await ok(await fetch(`${API}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }));
  return { id: u.id, token: s.access_token };
}
export async function organizacao(nome, membros) {
  const org = await db.insert('organizations', { name: `${nome} ${sufixo}`, created_by: membros[0][0].id });
  for (const [u, role] of membros) await db.insert('organization_members', { organization_id: org.id, user_id: u.id, role });
  return org;
}
let nLoja = 0;
export async function loja(org) {
  return await db.insert('stores', { organization_id: org.id, name: `Loja ${++nLoja} ${sufixo}`, platform: 'outra' });
}

// Chamada à função. corpo: objeto (JSON) ou Uint8Array (bloco). Devolve { status, body }.
export async function api(op, token, corpo, query = '') {
  const bin = corpo instanceof Uint8Array;
  const headers = { apikey: ANON, 'Content-Type': bin ? 'application/octet-stream' : 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${FN}/${op}${query}`, { method: 'POST', headers, body: bin ? corpo : JSON.stringify(corpo ?? {}) });
  const t = await r.text();
  let body = null;
  try { body = JSON.parse(t); } catch { body = { raw: t }; }
  return { status: r.status, body };
}

export const MAPA = { order: 0, date: 1, sku: 2, product: 3, qty: 4, value: 5, status: 6 };
export const CAB = 'Pedido;Data;SKU;Produto;Qtd;Valor;Situacao\n';
export const csv = (linhas, cab = CAB) => utf8(cab + linhas.map((l) => l.join(';')).join('\n') + '\n');

export async function iniciar(u, store, bytes, o = {}) {
  return await api('start', u.token, {
    store_id: store.id, file_name: o.nome ?? 'vendas.csv', file_size: o.tamanho ?? bytes.length, column_map: o.mapa ?? MAPA,
    unit_price: o.unitario ?? false, core_version: o.versao ?? C.VERSION, idempotency_key: o.chave ?? crypto.randomUUID(),
    ...(o.dica ? { client_hash_hint: o.dica } : {}),
  });
}
export async function bloco(u, id, bytes, c) {
  return await api('chunk', u.token, bytes.subarray(c.offset, c.offset + c.length), `?import_id=${id}&seq=${c.seq}&offset=${c.offset}`);
}
// start + todos os blocos + finalize. Devolve a resposta do finalize (ou a primeira que falhar).
export async function enviar(u, store, bytes, o = {}) {
  const s = await iniciar(u, store, bytes, o);
  if (s.status !== 201) return s;
  const id = s.body.import.id;
  for (const c of C.chunkBoundaries(bytes).chunks) {
    const r = await bloco(u, id, bytes, c);
    if (r.status !== 200) return { ...r, id };
  }
  const f = await api('finalize', u.token, { import_id: id });
  return { ...f, id };
}
// enviar + commit. Devolve a resposta do commit.
export async function importar(u, store, bytes, o = {}, decisao = {}) {
  const f = await enviar(u, store, bytes, o);
  if (f.status !== 200) return f;
  const c = await api('commit', u.token, { import_id: f.id, ...decisao });
  return { ...c, id: f.id };
}
export const itens = (store, extra = '') => db.select('sales_items', `store_id=eq.${store.id}&order=sale_date,item_key,quantity${extra}`);
export const total = async (store) => Math.round((await itens(store)).filter((i) => i.kind !== 'canceled').reduce((s, i) => s + Number(i.amount), 0) * 100) / 100;
