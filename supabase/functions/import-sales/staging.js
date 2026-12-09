// Gardd: regras puras da Edge Function import-sales (sem rede nem banco), testáveis com `deno test`.
// Toda a leitura do CSV vem do gardd-core.js da raiz do repositório: nada é reimplementado aqui.
import '../../../gardd-core.js';

export const C = globalThis.GarddCore;

const CAMPOS = ['date', 'product', 'qty', 'value', 'sku', 'order', 'status'];
const OBRIGATORIOS = ['date', 'product', 'value'];
const KIND = { venda: 'sale', devolucao: 'return', cancelamento: 'canceled' };

// Aceita só índices inteiros (ou -1 para "sem coluna"). Devolve o mapeamento canônico, com os 7
// campos em ordem fixa, ou null. Colunas não mapeadas (cliente, CPF, e-mail…) nunca são lidas.
export function cleanColumnMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const m = {}, usados = new Set();
  for (const k of CAMPOS) {
    const v = raw[k] === undefined || raw[k] === null ? -1 : raw[k];
    if (!Number.isInteger(v) || v < -1 || v > 499) return null;
    if (v >= 0) { if (usados.has(v)) return null; usados.add(v); }
    m[k] = v;
  }
  return OBRIGATORIOS.every((k) => m[k] >= 0) ? m : null;
}

export function mapFitsHeader(m, headerCount) {
  return CAMPOS.every((k) => m[k] < headerCount);
}

const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

// Converte as linhas de normalizeRows() nas linhas do staging. `base` = nº de linhas de dados dos
// blocos anteriores. Linhas que o banco não aceita (quantidade zero, textos longos demais, números
// fora da faixa) contam como ignoradas, em vez de derrubar o bloco.
export function toStagingRows(rows, m, unitPrice, base) {
  const out = [];
  for (const x of C.normalizeRows(rows, m, unitPrice)) {
    const q = r3(x.qty), a = r2(x.value), rq = r3(x.rawQty), ra = r2(x.rawValue);
    if (q === 0 || Math.abs(q) >= 1e9 || Math.abs(a) >= 1e12 || Math.abs(rq) >= 1e9 || Math.abs(ra) >= 1e12) continue;
    if (x.product.length > 300 || (x.sku && x.sku.length > 80) || (x.order && x.order.length > 80)) continue;
    const up = unitPrice ? Math.abs(ra) : Math.abs(r2(a / q));
    if (up >= 1e12) continue;
    out.push({
      n: base + x.n, d: x.date, w: x.week, name: x.product, name_key: C.norm(x.product),
      sku: x.sku, sku_key: x.sku ? C.norm(x.sku) : null,
      order_ref: x.order, order_key: x.order ? x.order.toLowerCase() : null,
      q, up, a, rq, ra, k: KIND[x.kind], mv: x.kind === 'devolucao' ? 'back' : 'out',
      st: x.rawStatus ? x.rawStatus.slice(0, 80) : null,
    });
  }
  return out;
}

// Lê um bloco já conferido. state: { encoding, delimiter, header_count, column_map, unit_price,
// rows_total } da importação. Devolve o que app.stage_import_chunk recebe, ou { error }.
export function processChunk(bytes, seq, state) {
  const dec = C.decodeChunk(bytes, state.encoding || 'ascii', seq === 0);
  if (dec.error) return { error: dec.error, encoding: dec.encoding };
  let delimiter = state.delimiter, headerCount = state.header_count;
  if (seq === 0) delimiter = C.detectDelimiter(dec.text);
  const rows = C.parseCSV(dec.text, delimiter, seq > 0);
  if (seq === 0) {
    const header = rows.shift();
    if (!header || header.length < 2) return { error: 'invalid_mapping' };
    headerCount = header.length;
    if (!mapFitsHeader(state.column_map, headerCount)) return { error: 'invalid_mapping' };
  }
  const staged = toStagingRows(rows, state.column_map, state.unit_price, seq === 0 ? 0 : state.rows_total);
  return { encoding: dec.encoding, delimiter, headerCount, rows: staged, rowsTotal: rows.length, rowsSkipped: rows.length - staged.length };
}
