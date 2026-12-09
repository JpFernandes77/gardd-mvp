// Testes de integração da import-sales contra o Supabase local. Rodar com:
//   supabase start && supabase functions serve &   (ver supabase/functions/import-sales/README.md)
//   deno test -A supabase/functions/tests/import_sales_test.js
// Cada teste usa uma loja nova. Todos os dados são fictícios.
import { api, bloco, C, CAB, concat, csv, db, enviar, FN, igual, importar, iniciar, itens, latin1, loja, MAPA, organizacao, total, usuario, utf8 } from './_ambiente.js';

const dona = await usuario('dona'), gerente = await usuario('gerente'), analista = await usuario('analista'), leitor = await usuario('leitor');
const intruso = await usuario('intruso');
const org = await organizacao('Org Um', [[dona, 'owner'], [gerente, 'admin'], [analista, 'analyst'], [leitor, 'viewer']]);
const outraOrg = await organizacao('Org Dois', [[intruso, 'owner']]);
const lojaAlheia = await loja(outraOrg);

const BASE = [
  ['100', '02/11/2026', 'CAM-P', 'Camiseta', '2', '100,00', 'Atendido'],
  ['100', '02/11/2026', 'BON-1', 'Boné', '1', '40,00', 'Atendido'],
  ['101', '03/11/2026', 'CAM-P', 'Camiseta', '1', '50,00', 'Atendido'],
];
const SEM_PEDIDO = [
  ['', '02/11/2026', '', 'Caneca', '1', '30,00', ''],
  ['', '02/11/2026', '', 'Caneca', '1', '30,00', ''],
  ['', '05/11/2026', '', 'Caneca', '2', '60,00', ''],
];
const resumo = (r) => r.body.import;
const pedidos = async (store) => Object.fromEntries((await db.select('sales_order_summary', `store_id=eq.${store.id}`)).map((o) => [o.order_ref, o.status]));

Deno.test('segurança: sem JWT, chave anon e método errado', async () => {
  igual((await api('status', null, { import_id: crypto.randomUUID() })).status, 401, 'sem Authorization');
  igual((await api('status', Deno.env.get('ANON_KEY'), { import_id: crypto.randomUUID() })).status, 401, 'chave anon não é usuário');
  igual((await api('status', 'abc.def.ghi', { import_id: crypto.randomUUID() })).status, 401, 'JWT inválido');
  const r = await fetch(`${FN}/status`, { headers: { Authorization: `Bearer ${dona.token}` } });
  await r.body?.cancel();
  igual(r.status, 405, 'GET');
});

Deno.test('segurança: loja de outra organização, papéis e importações alheias', async () => {
  const st = await loja(org), b = csv(BASE);
  igual((await iniciar(dona, lojaAlheia, b)).status, 403, 'loja de outra organização');
  igual((await iniciar(dona, { id: crypto.randomUUID() }, b)).status, 403, 'loja inexistente responde igual');
  igual((await iniciar(leitor, st, b)).status, 403, 'viewer não importa');
  const s = await iniciar(analista, st, b);
  igual(s.status, 201, 'analyst importa');
  const id = resumo(s).id, c = C.chunkBoundaries(b).chunks[0];
  igual((await bloco(dona, id, b, c)).status, 403, 'só quem iniciou envia blocos');
  igual((await bloco(intruso, id, b, c)).status, 403, 'outra organização não envia blocos');
  igual((await api('finalize', intruso.token, { import_id: id })).status, 403, 'outra organização não finaliza');
  igual((await api('status', intruso.token, { import_id: id })).status, 404, 'outra organização não vê o status');
  igual((await api('status', leitor.token, { import_id: id })).status, 200, 'viewer da organização vê o status');
  igual((await api('cancel', intruso.token, { import_id: id })).status, 403, 'outra organização não cancela');
  await bloco(analista, id, b, c);
  await api('finalize', analista.token, { import_id: id });
  igual((await api('commit', leitor.token, { import_id: id })).status, 403, 'viewer não grava');
  igual((await api('commit', analista.token, { import_id: id })).status, 200, 'analyst grava a própria importação');
  igual((await api('rollback', analista.token, { import_id: id })).status, 403, 'analyst não desfaz');
  igual((await api('rollback', intruso.token, { import_id: id })).status, 403, 'outra organização não desfaz');
});

Deno.test('validação: corpo inválido, limites e mapeamento', async () => {
  const st = await loja(org), b = csv(BASE);
  const r = await fetch(`${FN}/start`, { method: 'POST', headers: { Authorization: `Bearer ${dona.token}`, 'Content-Type': 'application/json' }, body: '{nao é json' });
  igual([r.status, await r.json()], [422, { error: 'invalid_request' }], 'JSON malformado, sem stack trace');
  igual((await iniciar(dona, st, b, { tamanho: 10 * 1024 * 1024 + 1 })).status, 413, 'acima de 10 MB');
  igual((await iniciar(dona, st, b, { tamanho: 0 })).status, 422, 'tamanho zero');
  igual((await iniciar(dona, st, b, { versao: '0.0.1' })).body.error, 'core_version_mismatch', 'versão do núcleo diferente');
  for (const mapa of [{ date: 1, product: 3 }, { date: 1, product: 3, value: 3 }, { date: 1, product: 3, value: '5' }, 'x']) {
    igual((await iniciar(dona, st, b, { mapa })).body.error, 'invalid_mapping', 'mapeamento ' + JSON.stringify(mapa));
  }
  const fora = await enviar(dona, st, b, { mapa: { ...MAPA, value: 9 } });
  igual([fora.status, fora.body.error], [422, 'invalid_mapping'], 'índice fora do cabeçalho');
  igual(resumo(await api('status', dona.token, { import_id: fora.id })).status, 'failed', 'importação marcada como falha');
  const vazio = await enviar(dona, st, csv([['1', 'sem data', 'S', 'P', '1', '10,00', '']]));
  igual([vazio.status, vazio.body.error], [422, 'no_valid_rows'], 'nenhuma linha válida');
  const grande = new Uint8Array(C.CHUNK.max + 1).fill(0x78);
  const s = await iniciar(dona, st, grande);
  igual((await api('chunk', dona.token, grande, `?import_id=${resumo(s).id}&seq=0&offset=0`)).status, 413, 'bloco acima de 2 MiB');
  igual(await itens(st), [], 'nada foi gravado');
});

Deno.test('limite: mais de 100.000 linhas', async () => {
  const st = await loja(org);
  const b = concat([utf8('Data;Produto;Valor\n'), utf8('02/11/2026;P;1\n'.repeat(C.LIMITES.linhas + 1))]);
  const r = await enviar(dona, st, b, { mapa: { date: 0, product: 1, value: 2 } });
  igual([r.status, r.body.error], [422, 'too_many_rows'], 'limite de linhas');
  igual([resumo(await api('status', dona.token, { import_id: r.id })).status, (await itens(st)).length], ['failed', 0], 'falhou sem gravar');
});

Deno.test('paridade: exemplos/vendas-teste.csv dá o mesmo resumo do preview local', async () => {
  const st = await loja(org), bytes = await Deno.readFile(new URL('../../../exemplos/vendas-teste.csv', import.meta.url));
  const text = C.decode(bytes), rows = C.parseCSV(text, C.detectDelimiter(text)), g = C.guessColumns(rows.shift());
  const a = C.aggregate(rows, C.columnMap(g), g.unitPrice), h = await C.hashChain(bytes);
  const r = await importar(dona, st, bytes, { mapa: C.columnMap(g), unitario: g.unitPrice, dica: h.sha256 });
  const s = resumo(r);
  igual([r.status, s.status, s.file_sha256], [200, 'completed', h.sha256], 'concluída com o hash calculado no servidor');
  igual([s.rows_inserted, s.rows_skipped, s.rows_duplicate, s.rows_returns, s.rows_canceled, s.total_amount],
    [a.used, a.skipped, a.duplicates, a.returns.rows, a.canceled.rows, Math.round(a.total * 100) / 100], 'resumo do servidor = preview');
  igual([s.rows_inserted, s.total_amount, s.period_from, s.period_to], [88, 26986.3, a.from, a.to], 'referência: 88 linhas e R$ 26.986,30');
  const db_ = await itens(st);
  igual([db_.length, await total(st), db_.filter((i) => i.kind !== 'sale').length], [88, 26986.3, 0], 'banco');
  const porProduto = {};
  for (const i of db_) porProduto[i.product_id] = Math.round(((porProduto[i.product_id] ?? 0) + Number(i.amount)) * 100) / 100;
  const prods = await db.select('products', `store_id=eq.${st.id}`);
  igual(prods.map((p) => [p.name, porProduto[p.id]]).sort(), a.products.map((p) => [p.name, Math.round(p.revenue * 100) / 100]).sort(), 'receita por produto = preview');
  igual(Object.keys(s).filter((k) => /hash_chain|client_hash|column_map|idempotency/.test(k)), [], 'o resumo não devolve campos internos');
});

Deno.test('idempotência: start, bloco e commit repetidos; arquivo duplicado', async () => {
  const st = await loja(org), b = csv(BASE), chave = crypto.randomUUID();
  const s1 = await iniciar(dona, st, b, { chave }), s2 = await iniciar(dona, st, b, { chave });
  igual(resumo(s2).id, resumo(s1).id, 'mesma idempotency_key devolve a mesma importação');
  const id = resumo(s1).id, c = C.chunkBoundaries(b).chunks[0];
  const b1 = await bloco(dona, id, b, c), b2 = await bloco(dona, id, b, c);
  igual([b1.body.repeated, b2.status, b2.body.repeated, b2.body.next_seq], [false, 200, true, 1], 'bloco reenviado não muda nada');
  igual((await api('finalize', dona.token, { import_id: id })).status, 200, 'finalize');
  igual(resumo(await api('finalize', dona.token, { import_id: id })).status, 'staged', 'finalize repetido');
  const c1 = await api('commit', dona.token, { import_id: id }), c2 = await api('commit', dona.token, { import_id: id });
  igual([c1.status, c2.status, resumo(c2).rows_inserted, (await itens(st)).length], [200, 200, 3, 3], 'commit repetido não duplica');
  const d = await enviar(dona, st, b);
  igual([d.status, d.body.error], [409, 'duplicate_file'], 'mesmo arquivo e mesmo mapeamento');
  igual([(await itens(st)).length, await total(st)], [3, 190], 'banco inalterado');
});

Deno.test('blocos: fora de ordem, offset errado, fronteira não canônica e retomada', async () => {
  const st = await loja(org);
  const linhas = [];
  for (let i = 0; i < 26000; i++) linhas.push([String(1000 + i), '02/11/2026', 'SKU-' + (i % 5), 'Produto ' + (i % 5), '1', '10,00', 'Atendido']);
  const b = csv(linhas), ch = C.chunkBoundaries(b).chunks;
  igual(ch.length >= 3, true, 'arquivo com pelo menos 3 blocos');
  const id = resumo(await iniciar(dona, st, b)).id;
  const fora = await bloco(dona, id, b, ch[1]);
  igual([fora.status, fora.body.error, fora.body.next_seq, fora.body.bytes_received], [422, 'invalid_chunk', 0, 0], 'bloco 1 antes do 0');
  const cortado = await api('chunk', dona.token, b.subarray(0, ch[0].length - 10), `?import_id=${id}&seq=0&offset=0`);
  igual([cortado.status, cortado.body.error], [422, 'invalid_chunk'], 'bloco que não termina na fronteira canônica');
  igual((await bloco(dona, id, b, ch[0])).status, 200, 'bloco 0');
  const off = await api('chunk', dona.token, b.subarray(ch[1].offset, ch[1].offset + ch[1].length), `?import_id=${id}&seq=1&offset=${ch[1].offset + 1}`);
  igual([off.status, off.body.error], [422, 'invalid_chunk'], 'offset errado');
  const trocado = await api('chunk', dona.token, b.subarray(ch[1].offset, ch[1].offset + ch[1].length), `?import_id=${id}&seq=0&offset=0`);
  igual([trocado.status, trocado.body.error], [422, 'invalid_chunk'], 'reenvio do seq 0 com outro conteúdo');
  igual((await api('finalize', dona.token, { import_id: id })).body.error, 'invalid_chunk', 'finalize antes do fim');
  // upload interrompido: o cliente consulta o status e continua de onde parou
  const s = resumo(await api('status', dona.token, { import_id: id }));
  igual([s.status, s.next_seq, s.bytes_received], ['uploading', 1, ch[0].length], 'status para retomada');
  for (const c of ch.slice(s.next_seq)) igual((await bloco(dona, id, b, c)).status, 200, 'bloco ' + c.seq);
  const f = await api('finalize', dona.token, { import_id: id });
  igual([f.status, resumo(f).file_sha256, resumo(f).rows_total], [200, (await C.hashChain(b)).sha256, 26000], 'hash do servidor = cadeia dos blocos');
  const r = await api('commit', dona.token, { import_id: id });
  igual([resumo(r).rows_inserted, resumo(r).total_amount, (await db.select('sales_orders', `store_id=eq.${st.id}&select=id&limit=1`)).length], [26000, 260000, 1], 'commit');
});

Deno.test('hash: dica errada do cliente e importações simultâneas do mesmo arquivo', async () => {
  const st = await loja(org), b = csv(BASE);
  const m = await enviar(dona, st, b, { dica: 'a'.repeat(64) });
  igual([m.status, m.body.error, (await itens(st)).length], [422, 'hash_mismatch', 0], 'dica errada: hash_mismatch');
  const s1 = await iniciar(dona, st, b), s2 = await iniciar(gerente, st, b), c = C.chunkBoundaries(b).chunks[0];
  await bloco(dona, resumo(s1).id, b, c);
  await bloco(gerente, resumo(s2).id, b, c);
  const [f1, f2] = await Promise.all([api('finalize', dona.token, { import_id: resumo(s1).id }), api('finalize', gerente.token, { import_id: resumo(s2).id })]);
  igual([f1.status, f2.status].sort(), [200, 409], 'só uma segue');
  igual([f1, f2].find((f) => f.status === 409).body.error, 'import_in_progress', 'a outra é bloqueada');
  const vencedor = f1.status === 200 ? [dona, resumo(s1).id] : [gerente, resumo(s2).id];
  igual((await api('cancel', vencedor[0].token, { import_id: vencedor[1] })).body.import.error_code, 'canceled_by_user', 'cancelar libera o arquivo');
  igual((await api('commit', vencedor[0].token, { import_id: vencedor[1] })).status, 409, 'importação cancelada não grava');
  igual((await importar(dona, st, b)).status, 200, 'depois do cancelamento o arquivo pode ser importado');
  const [r1, r2] = await Promise.all([importar(dona, st, csv(BASE.slice(0, 2))), importar(gerente, st, csv(BASE.slice(0, 2)))]);
  igual([r1.status, r2.status].sort(), [200, 409], 'duas importações completas ao mesmo tempo: uma só');
  igual((await itens(st)).length, 3, 'sem linhas duplicadas');
});

Deno.test('codificação: windows-1252 depois de UTF-8 exige reinício do bloco 0', async () => {
  const st = await loja(org), linhas = [];
  for (let i = 0; i < 14000; i++) linhas.push([String(5000 + i), '02/11/2026', 'S' + (i % 3), 'Açaí ' + (i % 3), '1', '10,00', 'Atendido']);
  const b = concat([csv(linhas), latin1('99999;03/11/2026;PE-1;Chinelo P\u00e9;1;19,90;Atendido\n')]), ch = C.chunkBoundaries(b).chunks;
  igual(ch.length, 2, 'dois blocos');
  const id = resumo(await iniciar(dona, st, b)).id;
  igual((await bloco(dona, id, b, ch[0])).status, 200, 'bloco 0 em UTF-8');
  const r = await bloco(dona, id, b, ch[1]);
  igual([r.status, r.body.error, r.body.encoding, r.body.restart_from], [409, 'encoding_restart_required', 'windows-1252', 0], 'pede reinício');
  igual((await api('restart', dona.token, { import_id: id, encoding: 'utf-8' })).status, 422, 'só aceita windows-1252');
  const z = resumo(await api('restart', dona.token, { import_id: id, encoding: 'windows-1252' }));
  igual([z.next_seq, z.bytes_received, z.rows_total, z.encoding], [0, 0, 0, 'windows-1252'], 'staging anterior removido');
  for (const c of ch) igual((await bloco(dona, id, b, c)).status, 200, 'bloco ' + c.seq + ' em windows-1252');
  await api('finalize', dona.token, { import_id: id });
  const s = resumo(await api('commit', dona.token, { import_id: id }));
  igual([s.encoding, s.rows_inserted, s.file_sha256], ['windows-1252', 14001, (await C.hashChain(b)).sha256], 'concluída');
  const whole = C.decode(b), a = C.aggregate(C.parseCSV(whole, ';').slice(1), MAPA, false);
  igual([s.total_amount, a.used], [Math.round(a.total * 100) / 100, 14001], 'mesmo total do arquivo inteiro');
  const nomes = (await db.select('products', `store_id=eq.${st.id}&select=name`)).map((p) => p.name).sort();
  igual(nomes, a.products.map((p) => p.name).sort(), 'nomes iguais aos do preview (windows-1252 no arquivo inteiro)');
  igual(nomes.includes('Chinelo Pé'), true, 'acento lido corretamente');
});

Deno.test('pedidos: vários produtos, devolução parcial, cancelamento e histórico da situação', async () => {
  const st = await loja(org);
  const r1 = await importar(dona, st, csv([...BASE,
    ['102', '04/11/2026', 'CAM-P', 'Camiseta', '3', '150,00', 'Atendido'],
    ['102', '06/11/2026', 'CAM-P', 'Camiseta', '1', '50,00', 'Devolvido'],
    ['103', '04/11/2026', 'BON-1', 'Boné', '1', '40,00', 'Cancelado'],
    ['104', '04/11/2026', 'BON-1', 'Boné', '-1', '-40,00', ''],
  ]));
  const s = resumo(r1);
  igual([r1.status, s.rows_inserted, s.rows_returns, s.rows_canceled, s.total_amount], [200, 7, 2, 1, 250], 'resumo');
  igual(await pedidos(st), { '100': 'sale', '101': 'sale', '102': 'partially_returned', '103': 'canceled', '104': 'return_only' }, 'status derivado');
  const dev = (await itens(st)).filter((i) => i.kind === 'return');
  igual(dev.map((i) => [Number(i.quantity), Number(i.amount), i.movement, i.raw_status]).sort(), [[-1, -40, 'back', null], [-1, -50, 'back', 'Devolvido']], 'devoluções negativas');
  const canc = (await itens(st)).filter((i) => i.kind === 'canceled')[0];
  igual([Number(canc.quantity), Number(canc.amount), canc.raw_status, await total(st)], [1, 40, 'Cancelado', 250], 'cancelamento fora da receita');
  igual((await db.select('sales_orders', `store_id=eq.${st.id}&order_key=eq.100&select=id`)).length, 1, 'um pedido para as 2 linhas do 100');
  // novo export: o pedido 101 foi cancelado e o 100 mudou de valor
  const r2 = await importar(dona, st, csv([
    ['100', '02/11/2026', 'CAM-P', 'Camiseta', '2', '90,00', 'Atendido'],
    ['101', '03/11/2026', 'CAM-P', 'Camiseta', '1', '50,00', 'Cancelado'],
    ['105', '07/11/2026', 'BON-1', 'Boné Aba Curva', '1', '45,00', 'Atendido'],
  ]));
  const s2 = resumo(r2);
  igual([r2.status, s2.rows_inserted, s2.rows_updated, s2.rows_duplicate], [200, 1, 2, 0], 'sobreposição com pedido: atualiza, não duplica');
  igual([(await itens(st)).length, await total(st), (await pedidos(st))['101']], [8, 235, 'canceled'], 'banco depois');
  const h = await db.select('sales_item_history', `store_id=eq.${st.id}&import_id=eq.${r2.id}&order=old_amount`);
  igual(h.map((x) => [x.change_type, x.old_kind, x.new_kind, Number(x.old_amount), Number(x.new_amount), x.old_raw_status, x.new_raw_status]),
    [['update', 'sale', 'canceled', 50, 50, 'Atendido', 'Cancelado'], ['update', 'sale', 'sale', 100, 90, 'Atendido', 'Atendido']], 'histórico das mudanças');
  const bone = await db.select('products', `store_id=eq.${st.id}&sku_key=eq.bon-1`);
  const apelidos = (await db.select('product_aliases', `store_id=eq.${st.id}&product_id=eq.${bone[0].id}&select=name`)).map((x) => x.name).sort();
  igual([bone.length, bone[0].name, apelidos], [1, 'Boné Aba Curva', ['Boné', 'Boné Aba Curva']], 'nome atualizado e nomes antigos preservados');
  // mesmo arquivo de novo com linhas repetidas dentro do arquivo
  const r3 = await importar(dona, st, csv([BASE[0], BASE[0], ['106', '08/11/2026', 'CAM-P', 'Camiseta', '1', '50,00', 'Atendido']]));
  igual([resumo(r3).rows_inserted, resumo(r3).rows_updated, resumo(r3).rows_duplicate], [1, 1, 1], 'linha repetida no arquivo conta uma vez');
});

Deno.test('produtos: SKUs diferentes com o mesmo nome ficam separados; sem SKU continua suportado', async () => {
  const st = await loja(org);
  const r = await importar(dona, st, csv([
    ['1', '02/11/2026', 'KIT-A', 'Kit Presente', '1', '10,00', ''], ['2', '02/11/2026', 'KIT-B', 'Kit Presente', '1', '20,00', ''],
    ['3', '02/11/2026', '', 'Kit Presente', '1', '30,00', ''], ['4', '02/11/2026', '-', 'KIT PRESENTE', '1', '40,00', ''],
  ]));
  igual(r.status, 200, 'commit');
  const p = (await db.select('products', `store_id=eq.${st.id}&order=sku_key`)).map((x) => [x.sku_key, x.name_key]);
  igual(p, [['kit-a', 'kit presente'], ['kit-b', 'kit presente'], [null, 'kit presente']], '3 produtos: 2 SKUs e 1 sem SKU');
});

Deno.test('SKU: export antigo sem SKU e novo com SKU reidentifica sem duplicar; casos ambíguos não entram', async () => {
  const st = await loja(org), semSku = { ...MAPA, sku: -1 };
  const antigo = [
    ['200', '02/11/2026', '', 'Camiseta', '2', '100,00', 'Atendido'], ['200', '02/11/2026', '', 'Boné', '1', '40,00', 'Atendido'],
    ['201', '03/11/2026', '', 'Kit', '1', '10,00', 'Atendido'], ['201', '03/11/2026', '', 'Kit', '1', '20,00', 'Atendido'],
  ];
  igual(resumo(await importar(dona, st, csv(antigo), { mapa: semSku })).rows_inserted, 4, 'export antigo sem SKU');
  const novo = [
    ['200', '02/11/2026', 'CAM-P', 'Camiseta', '2', '100,00', 'Atendido'], ['200', '02/11/2026', 'BON-1', 'Boné', '1', '40,00', 'Atendido'],
    ['201', '03/11/2026', 'KIT-A', 'Kit', '1', '10,00', 'Atendido'],          // 1 linha no arquivo × 2 no banco: ambíguo
  ];
  const r = await importar(dona, st, csv(novo));
  const s = resumo(r);
  igual([r.status, s.rows_reidentified, s.rows_inserted, s.rows_ambiguous, s.ambiguous_orders], [200, 2, 0, 1, ['201']], 'reidentifica 2 e não insere a ambígua');
  const it = await itens(st);
  igual([it.length, await total(st), it.map((i) => i.item_key).sort()], [4, 170, ['n:kit', 'n:kit', 's:bon-1', 's:cam-p']], 'sem duplicar');
  const h = await db.select('sales_item_history', `store_id=eq.${st.id}&import_id=eq.${r.id}&select=change_type,old_item_key,new_item_key&order=new_item_key`);
  igual(h, [{ change_type: 'reidentified', old_item_key: 'n:bone', new_item_key: 's:bon-1' }, { change_type: 'reidentified', old_item_key: 'n:camiseta', new_item_key: 's:cam-p' }], 'histórico');
  const prods = (await db.select('products', `store_id=eq.${st.id}&select=sku_key,name_key&order=sku_key`)).map((p) => p.sku_key + '/' + p.name_key);
  igual(prods, ['bon-1/bone', 'cam-p/camiseta', 'null/bone', 'null/camiseta', 'null/kit'],
    'KIT-A (criado nesta importação e sem vendas) é removido; os produtos antigos por nome ficam para fusão futura');
  // export antigo de novo (sem SKU): mantém a identidade com SKU, nunca rebaixa
  const v = resumo(await importar(dona, st, csv([...antigo, ['202', '04/11/2026', '', 'Boné', '1', '40,00', 'Atendido']]), { mapa: semSku }));
  igual([v.rows_inserted, v.rows_reidentified, v.rows_updated, (await itens(st)).filter((i) => i.item_key === 's:cam-p').length], [1, 0, 0, 1], 'não rebaixa para nome');
});

Deno.test('sem pedido: sobreposição exige decisão; append soma, replace_period substitui e rollback restaura', async () => {
  const st = await loja(org), mapa = { date: 1, product: 3, qty: 4, value: 5 };
  const a = await importar(dona, st, csv(SEM_PEDIDO), { mapa });
  igual([a.status, resumo(a).rows_inserted, resumo(a).rows_duplicate, await total(st)], [200, 3, 0, 120], 'compras idênticas sem pedido são mantidas');
  const outro = csv([['', '05/11/2026', '', 'Caneca', '1', '35,00', ''], ['', '06/11/2026', '', 'Caneca', '1', '35,00', '']]);
  const f = await enviar(analista, st, outro, { mapa });
  igual([f.status, resumo(f).status, resumo(f).pending_reasons, resumo(f).overlap_rows], [200, 'awaiting_decision', ['overlap'], 1], 'aviso de sobreposição');
  const sem = await api('commit', analista.token, { import_id: f.id });
  igual([sem.status, sem.body.error, sem.body.overlap_rows], [409, 'overlap_requires_decision', 1], 'commit sem decisão');
  igual((await api('commit', analista.token, { import_id: f.id, overlap_decision: 'talvez', overlap_rows_seen: 1 })).status, 422, 'decisão inválida');
  const mudou = await api('commit', analista.token, { import_id: f.id, overlap_decision: 'append', overlap_rows_seen: 7 });
  igual([mudou.status, mudou.body.error, mudou.body.overlap_rows], [409, 'overlap_changed', 1], 'contagem vista diferente da atual');
  igual((await api('commit', analista.token, { import_id: f.id, overlap_decision: 'replace_period', overlap_rows_seen: 1 })).status, 403, 'analyst não substitui período');
  const ap = await api('commit', analista.token, { import_id: f.id, overlap_decision: 'append', overlap_rows_seen: 1 });
  igual([ap.status, resumo(ap).rows_inserted, (await itens(st)).length, await total(st)], [200, 2, 5, 190], 'append');
  // replace_period: troca as linhas sem pedido de 05 a 06/11 pelas do novo arquivo
  const novo = csv([['', '05/11/2026', '', 'Caneca', '3', '99,00', ''], ['', '06/11/2026', '', 'Caneca Azul', '1', '36,00', '']]);
  const f2 = await enviar(gerente, st, novo, { mapa });
  igual(resumo(f2).overlap_rows, 3, 'linhas atuais no período');
  const rp = await api('commit', gerente.token, { import_id: f2.id, overlap_decision: 'replace_period', overlap_rows_seen: 3 });
  igual([rp.status, resumo(rp).rows_deleted, resumo(rp).rows_inserted, (await itens(st)).length, await total(st)], [200, 3, 2, 4, 195], 'replace_period');
  igual((await db.select('sales_item_history', `store_id=eq.${st.id}&import_id=eq.${f2.id}&change_type=eq.deleted_by_replace&select=id`)).length, 3, 'histórico das linhas substituídas');
  // só a última importação pode ser desfeita
  igual((await api('rollback', dona.token, { import_id: a.id })).body.error, 'correction_not_latest', 'rollback de importação antiga');
  const rb = await api('rollback', dona.token, { import_id: f2.id });
  igual([rb.status, resumo(rb).status, (await itens(st)).length, await total(st)], [200, 'rolled_back', 5, 190], 'rollback restaura as linhas substituídas');
  igual((await db.select('products', `store_id=eq.${st.id}&select=name`)).map((p) => p.name), ['Caneca'], 'produto criado pela importação desfeita é removido');
  igual(resumo(await api('rollback', dona.token, { import_id: f2.id })).status, 'rolled_back', 'rollback repetido');
});

Deno.test('correção de mapeamento: mesmo arquivo com outro mapeamento substitui a importação anterior', async () => {
  const st = await loja(org), b = csv([['300', '02/11/2026', 'CAM-P', 'Camiseta', '2', '50,00', 'Atendido'], ['', '03/11/2026', 'BON-1', 'Boné', '3', '10,00', '']]);
  const errado = await importar(dona, st, b, { unitario: false });
  igual([errado.status, await total(st)], [200, 60], 'importado como valor total (errado)');
  const f = await enviar(dona, st, b, { unitario: true });
  igual([f.status, resumo(f).pending_reasons.sort(), resumo(f).replace_candidate_id, resumo(f).overlap_rows, resumo(f).overlap_rows_after_replace],
    [200, ['mapping_changed', 'overlap'], errado.id, 1, 0], 'detecta o mesmo arquivo com outro mapeamento');
  const sem = await api('commit', dona.token, { import_id: f.id, overlap_decision: 'append', overlap_rows_seen: 1 });
  igual([sem.status, sem.body.error, sem.body.replace_candidate_id], [409, 'mapping_changed', errado.id], 'exige a decisão de corrigir');
  igual((await api('commit', dona.token, { import_id: f.id, replace_import_id: crypto.randomUUID() })).status, 409, 'outra importação não serve');
  const ok = await api('commit', dona.token, { import_id: f.id, replace_import_id: errado.id });
  igual([ok.status, resumo(ok).replaces_import_id, resumo(ok).rows_inserted, resumo(ok).rows_deleted, (await itens(st)).length, await total(st)],
    [200, errado.id, 2, 2, 2, 130], 'corrigido sem duplicar');
  igual(resumo(await api('status', dona.token, { import_id: errado.id })).status, 'superseded', 'importação anterior substituída');
  igual((await itens(st)).map((i) => Number(i.unit_price)).sort(), [10, 50], 'preço unitário gravado');
  const rb = await api('rollback', dona.token, { import_id: ok.body.import.id });
  igual([rb.status, rb.body.error, rb.body.message, (await itens(st)).length, await total(st)],
    [409, 'correction_rollback_blocked', 'Esta importação corrigiu um mapeamento e não pode ser desfeita. Para corrigir de novo, faça uma nova importação.', 2, 130],
    'correção de mapeamento não pode ser desfeita');
  igual((await enviar(dona, st, b, { unitario: false })).status, 200, 'o mapeamento antigo deixa de contar como duplicado');
});

Deno.test('atomicidade: falha no meio do commit não grava nada', async () => {
  const st = await loja(org), mapa = { date: 1, product: 3, qty: 4, value: 5 };
  await importar(dona, st, csv(SEM_PEDIDO), { mapa });
  const antes = [(await itens(st)).length, (await db.select('products', `store_id=eq.${st.id}&select=id`)).length, (await db.select('sales_orders', `store_id=eq.${st.id}&select=id`)).length];
  // período sem pedido maior que 400 dias: o replace_period é recusado depois que o commit já começou
  const longo = csv([['', '01/01/2025', '', 'Produto Novo', '1', '10,00', ''], ['', '05/11/2026', '', 'Outro Novo', '1', '10,00', '']]);
  const f = await enviar(dona, st, longo, { mapa });
  const r = await api('commit', dona.token, { import_id: f.id, overlap_decision: 'replace_period', overlap_rows_seen: resumo(f).overlap_rows });
  igual([r.status, r.body.error], [422, 'period_too_long'], 'commit recusado');
  const depois = [(await itens(st)).length, (await db.select('products', `store_id=eq.${st.id}&select=id`)).length, (await db.select('sales_orders', `store_id=eq.${st.id}&select=id`)).length];
  igual(depois, antes, 'itens, produtos e pedidos inalterados');
  igual([resumo(await api('status', dona.token, { import_id: f.id })).status, (await db.select('sales_item_history', `store_id=eq.${st.id}&select=id`)).length], ['awaiting_decision', 0], 'importação continua aguardando; sem histórico');
});

Deno.test('dados pessoais: colunas não mapeadas nunca chegam ao banco', async () => {
  const st = await loja(org);
  const b = utf8('Pedido;Data;SKU;Produto;Qtd;Valor;Situacao;Cliente;CPF;E-mail;Telefone;Endereco\n' +
    '900;02/11/2026;CAM-P;Camiseta;1;50,00;Atendido;Fulana de Tal Ficticia;123.456.789-09;fulana@exemplo.test;(11) 91234-5678;Rua Ficticia 123\n');
  const r = await importar(dona, st, b);
  igual(r.status, 200, 'commit');
  let tudo = JSON.stringify(r.body);
  for (const t of ['sales_items', 'sales_orders', 'products', 'product_aliases', 'imports', 'sales_item_history']) tudo += JSON.stringify(await db.select(t, `store_id=eq.${st.id}`));
  for (const pii of ['Fulana', '123.456', 'fulana@', '91234', 'Rua Ficticia']) igual(tudo.includes(pii), false, 'não guarda ' + pii);
});
