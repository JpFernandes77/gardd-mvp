// Regras puras da import-sales (sem rede). Rodar com: deno test --allow-read supabase/functions/tests/staging_test.js
import { C, cleanColumnMap, mapFitsHeader, processChunk, toStagingRows } from '../import-sales/staging.js';

function igual(a, b, nome) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${nome}: ${JSON.stringify(a)} esperado ${JSON.stringify(b)}`);
}
const M = { date: 1, product: 3, qty: 4, value: 5, sku: 2, order: 0, status: 6 };
const utf8 = (s) => new TextEncoder().encode(s);

Deno.test('cleanColumnMap: aceita só índices, exige data/produto/valor e recusa repetidos', () => {
  igual(cleanColumnMap({ date: 0, product: 1, value: 2 }), { date: 0, product: 1, qty: -1, value: 2, sku: -1, order: -1, status: -1 }, 'mínimo');
  igual(cleanColumnMap({ date: 0, product: 1, value: 2, cliente: 9 }).cliente, undefined, 'campos desconhecidos são descartados');
  for (const ruim of [null, [], 'x', { date: 0, product: 1 }, { date: 0, product: 1, value: 1 }, { date: '0', product: 1, value: 2 },
    { date: 0, product: 1, value: 2.5 }, { date: 0, product: 1, value: 500 }, { date: -1, product: 1, value: 2 }, { date: 0, product: 1, value: 2, sku: -2 }]) {
    igual(cleanColumnMap(ruim), null, 'inválido ' + JSON.stringify(ruim));
  }
  igual([mapFitsHeader(M, 7), mapFitsHeader(M, 6)], [true, false], 'índice fora do cabeçalho');
});

Deno.test('toStagingRows: chaves, sinais, preço unitário e linhas que o banco não aceita', () => {
  const rows = [
    ['A-10', '02/11/2026', 'Cam-P', 'Camiseta Pé', '2', '100,00', 'Atendido'],
    ['A-10', '03/11/2026', 'CAM-P', 'Camiseta Pé', '1', '50,00', 'Devolvido'],
    ['', '04/11/2026', '-', 'Boné', '3', '90,00', 'Cancelado'],
    ['A-11', '04/11/2026', 'X', 'Zero', '0', '10,00', ''],
    ['A-12', '04/11/2026', 'X', 'N'.repeat(301), '1', '10,00', ''],
    ['A-13', 'xx', 'X', 'Sem data', '1', '10,00', ''],
  ];
  const s = toStagingRows(rows, M, false, 100);
  igual(s.map((x) => x.n), [101, 102, 103], 'só as 3 linhas válidas, numeradas a partir da base');
  igual(s[0], { n: 101, d: '2026-11-02', w: '2026-11-02', name: 'Camiseta Pé', name_key: 'camiseta pe', sku: 'Cam-P', sku_key: 'cam-p',
    order_ref: 'A-10', order_key: 'a-10', q: 2, up: 50, a: 100, rq: 2, ra: 100, k: 'sale', mv: 'out', st: 'Atendido' }, 'venda');
  igual([s[1].q, s[1].a, s[1].rq, s[1].ra, s[1].k, s[1].mv, s[1].up, s[1].sku_key], [-1, -50, 1, 50, 'return', 'back', 50, 'cam-p'], 'devolução negativa');
  igual([s[2].q, s[2].a, s[2].k, s[2].mv, s[2].sku, s[2].order_key, s[2].up], [3, 90, 'canceled', 'out', null, null, 30], 'cancelamento sem pedido nem SKU');
  const u = toStagingRows([['1', '02/11/2026', 'S', 'P', '3', '10,00', '']], M, true, 0)[0];
  igual([u.q, u.a, u.up, u.ra], [3, 30, 10, 10], 'preço unitário');
});

Deno.test('processChunk: bloco 0 lê o cabeçalho; blocos seguintes usam o estado; erros', () => {
  const st = { encoding: null, delimiter: null, header_count: null, column_map: M, unit_price: false, rows_total: 0 };
  const p = processChunk(utf8('Pedido;Data;SKU;Produto;Qtd;Valor;Situacao\n1;02/11/2026;S;Pé;1;10,00;Pago\n;;;;;;\n'), 0, st);
  igual([p.encoding, p.delimiter, p.headerCount, p.rowsTotal, p.rowsSkipped, p.rows.length], ['utf-8', ';', 7, 2, 1, 1], 'bloco 0');
  const p1 = processChunk(utf8('2;03/11/2026;S;Pe;1;10,00;Pago\n'), 1, { ...st, encoding: 'utf-8', delimiter: ';', header_count: 7, rows_total: 2 });
  igual([p1.rows[0].n, p1.encoding], [3, 'utf-8'], 'bloco 1 continua a numeração');
  igual(processChunk(utf8('A;B\n1;2\n'), 0, st).error, 'invalid_mapping', 'mapeamento maior que o cabeçalho');
  igual(processChunk(utf8('umacolunasó\n'), 0, st).error, 'invalid_mapping', 'sem colunas');
  const w = Uint8Array.from('2;03/11/2026;S;P\u00e9;1;10,00;Pago\n', (c) => c.charCodeAt(0));
  igual(processChunk(w, 1, { ...st, encoding: 'utf-8', delimiter: ';', header_count: 7 }).error, 'encoding_restart_required', 'windows-1252 depois de UTF-8');
});

Deno.test('exemplo: staging de vendas-teste.csv reproduz o preview (88 linhas, R$ 26.986,30)', async () => {
  const bytes = await Deno.readFile(new URL('../../../exemplos/vendas-teste.csv', import.meta.url));
  const text = C.decode(bytes), rows = C.parseCSV(text, C.detectDelimiter(text)), g = C.guessColumns(rows.shift());
  const a = C.aggregate(rows, C.columnMap(g), g.unitPrice);
  const p = processChunk(bytes, 0, { encoding: null, column_map: cleanColumnMap(C.columnMap(g)), unit_price: g.unitPrice, rows_total: 0 });
  const soma = Math.round(p.rows.filter((r) => r.k !== 'canceled').reduce((s, r) => s + r.a, 0) * 100) / 100;
  igual([p.rows.length, p.rowsSkipped, soma], [a.used, a.skipped, Math.round(a.total * 100) / 100], 'paridade');
  igual([p.rows.length, soma], [88, 26986.3], 'referência');
});
