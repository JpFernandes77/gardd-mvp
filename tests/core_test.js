// Rodar com: deno test --allow-read tests/
// Carrega o mesmo gardd-core.js do navegador e do Node, como módulo ES (this === undefined).
import '../gardd-core.js';
import './blocos.js';

const C = globalThis.GarddCore, B = globalThis.GarddBlocos;
const raiz = new URL('../', import.meta.url);
const ler = (f) => Deno.readFile(new URL(f, raiz));
const vetores = JSON.parse(await Deno.readTextFile(new URL('vetores-blocos.json', import.meta.url)));

function igual(obtido, esperado, nome) {
  if (JSON.stringify(obtido) !== JSON.stringify(esperado))
    throw new Error(nome + ': ' + JSON.stringify(obtido) + ' esperado ' + JSON.stringify(esperado));
}

Deno.test('gardd-core.js expõe globalThis.GarddCore no Deno', () => {
  igual(typeof C, 'object', 'GarddCore');
  igual(typeof module, 'undefined', 'sem module.exports');
  igual(['aggregate', 'normalizeRows', 'chunkBoundaries', 'hashChain', 'decodeChunk'].map((k) => typeof C[k]),
    ['function', 'function', 'function', 'function', 'function'], 'funções');
});

Deno.test('exemplos: mesmo resultado do Node e do navegador', async () => {
  const text = C.decode(await ler('exemplos/vendas-teste.csv'));
  const rows = C.parseCSV(text, C.detectDelimiter(text)), g = C.guessColumns(rows.shift());
  const a = C.aggregate(rows, C.columnMap(g), g.unitPrice);
  igual([a.used, a.skipped, Math.round(a.total * 100) / 100, a.duplicates], [88, 2, 26986.3, 0], 'vendas-teste.csv');
  const p = C.parsePosts(C.decode(await ler('exemplos/posts-teste.csv')));
  igual([p.posts.length, p.skipped], [30, 1], 'posts-teste.csv');
});

Deno.test('normalizeRows, blocos, hash encadeado e codificação (suíte comum)', async () => {
  const falhas = [];
  let n = 0;
  await B.rodar((nome, a, b) => {
    n++;
    if (JSON.stringify(a) !== JSON.stringify(b)) falhas.push(nome + ': ' + JSON.stringify(a).slice(0, 200));
  }, vetores, ler);
  if (falhas.length) throw new Error(falhas.join('\n'));
  console.log(n + ' verificações');
});
