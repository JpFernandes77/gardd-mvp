// Benchmark do processamento por bloco no Deno (Etapa 1.3). Rodar com:
//   deno run -A tests/bench_blocos.js [cenário]   (-A: o Deno 2.1 exige acesso total para ler /proc/self/stat)
// Cada bloco passa pelo que a Edge Function fará: SHA-256 do bloco, decodeChunk, (bloco 0:
// delimitador e cabeçalho), parseCSV, normalizeRows e JSON das linhas. Por bloco, o tempo de relógio
// (wall) é um teto da CPU da thread JS, porque o trabalho é síncrono e a máquina está ociosa. A CPU do
// processo inteiro (todas as threads, inclusive GC) vem de /proc/self/stat, em ticks de 10 ms.
// Memória: Deno.memoryUsage() após cada bloco; o pico de RSS do processo vem de /usr/bin/time -v.
import '../gardd-core.js';
import './blocos.js';

const C = globalThis.GarddCore, B = globalThis.GarddBlocos;
const MB = 1024 * 1024;

function cpuNs() { // utime + stime do processo (todas as threads), em ns; resolução de 10 ms
  const f = Deno.readTextFileSync('/proc/self/stat').split(') ')[1].split(' ');
  return (Number(f[11]) + Number(f[12])) * 1e7;
}
function ajustar(alvo, o) { // nº de linhas para chegar perto do tamanho alvo, sem passar
  const amostra = B.sintetico({ ...o, linhas: 2000 }).length / 2000;
  let n = Math.floor(alvo / amostra), b = B.sintetico({ ...o, linhas: n });
  while (b.length > alvo) b = B.sintetico({ ...o, linhas: (n = Math.floor(n * alvo / b.length) - 1) });
  return b;
}

async function processar(bytes, chunks) {
  let enc = 'ascii', d = null, g = null, linhas = 0, restarts = 0;
  const medidas = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i], bloco = bytes.subarray(c.offset, c.offset + c.length);
    const t0 = performance.now();
    const sha = await C.sha256Hex(bloco);
    const r = C.decodeChunk(bloco, enc, c.seq === 0);
    if (r.error) { restarts++; enc = r.encoding; i = -1; d = g = null; linhas = 0; medidas.length = 0; continue; }
    enc = r.encoding;
    if (c.seq === 0) d = C.detectDelimiter(r.text);
    const rows = C.parseCSV(r.text, d, c.seq > 0);
    if (c.seq === 0) g = C.guessColumns(rows.shift());
    const recs = C.normalizeRows(rows, g, g.unitPrice);
    const payload = JSON.stringify(recs);
    const ms = performance.now() - t0, mem = Deno.memoryUsage();
    linhas += rows.length;
    medidas.push({ seq: c.seq, bytes: c.length, linhas: rows.length, wallMs: ms, payload: payload.length, sha: sha.slice(0, 8),
      heapMB: mem.heapUsed / MB, rssMB: mem.rss / MB });
  }
  return { medidas, linhas, restarts, enc };
}

async function cenario(nome, bytes, chunks) {
  const cpu0 = cpuNs(), t0 = performance.now();
  const r = await processar(bytes, chunks || C.chunkBoundaries(bytes).chunks);
  const total = performance.now() - t0, cpuTotal = (cpuNs() - cpu0) / 1e6;
  const h0 = performance.now(), h = await C.hashChain(bytes), hashMs = performance.now() - h0;
  const m = r.medidas, max = (k) => Math.max(...m.map((x) => x[k])), med = (k) => m.reduce((s, x) => s + x[k], 0) / m.length;
  const out = { cenario: nome, bytes: bytes.length, blocos: m.length, linhas: r.linhas, encoding: r.enc, reinicios: r.restarts,
    wallBlocoMaxMs: +max('wallMs').toFixed(1), wallBlocoMedMs: +med('wallMs').toFixed(1),
    totalMs: +total.toFixed(0), cpuTotalMs: +cpuTotal.toFixed(0), hashChainMs: +hashMs.toFixed(0), heapMaxMB: +max('heapMB').toFixed(1),
    rssMaxMB: +max('rssMB').toFixed(1), maiorBlocoBytes: max('bytes'), payloadMaxKB: +(max('payload') / 1024).toFixed(0), sha256: h.sha256 };
  console.log(JSON.stringify(out));
  return out;
}

const cenarios = {
  '1mb': () => cenario('1 MB', ajustar(1 * MB, { multilinha: 13 })),
  '5mb': () => cenario('5 MB', ajustar(5 * MB, { multilinha: 13 })),
  '10mb': () => cenario('10 MB (limite)', ajustar(C.LIMITES.bytes, { multilinha: 13 })),
  '100k': () => cenario('100.000 linhas', B.sintetico({ linhas: C.LIMITES.linhas - 1, multilinha: 13 })),
  'reinicio': () => cenario('10 MB, windows-1252 no fim (reinício)', ajustar(C.LIMITES.bytes, { latinApos: 9.5 * MB })),
  // Pior caso aceito pelo esquema: bloco de 2 MiB cheio de linhas comuns (fronteira ignorada de propósito).
  '2mib': () => { const b = ajustar(C.CHUNK.max, {}); return cenario('bloco único de 2 MiB (pior caso)', b, [{ seq: 0, offset: 0, length: b.length }]); },
};
// Um bloco por processo, como numa requisição da Edge Function: só os bytes do bloco em memória.
//   deno run -A tests/bench_blocos.js gravar <dir>     grava blocos do arquivo de 10 MB e o de 2 MiB
//   deno run -A tests/bench_blocos.js um-bloco <arquivo> [primeiro]
if (Deno.args[0] === 'gravar') {
  const dir = Deno.args[1], b = ajustar(C.LIMITES.bytes, { multilinha: 13 }), ch = C.chunkBoundaries(b).chunks;
  for (const i of [0, 10, ch.length - 1]) Deno.writeFileSync(`${dir}/bloco-10mb-${i}.bin`, b.subarray(ch[i].offset, ch[i].offset + ch[i].length));
  Deno.writeFileSync(`${dir}/bloco-2mib.bin`, ajustar(C.CHUNK.max, {}));
  Deno.exit(0);
}
if (Deno.args[0] === 'um-bloco') {
  const m0 = Deno.memoryUsage(), bloco = Deno.readFileSync(Deno.args[1]), primeiro = Deno.args[2] === 'primeiro';
  const t0 = performance.now(), sha = await C.sha256Hex(bloco), r = C.decodeChunk(bloco, 'ascii', primeiro);
  const rows = C.parseCSV(r.text, ';', !primeiro), header = primeiro ? rows.shift() : B.inteiro(B.sintetico({ linhas: 1 })).header;
  const g = C.guessColumns(header), recs = C.normalizeRows(rows, g, g.unitPrice), payload = JSON.stringify(recs);
  const ms = performance.now() - t0, m1 = Deno.memoryUsage();
  console.log(JSON.stringify({ arquivo: Deno.args[1].split('/').pop(), bytes: bloco.length, linhas: rows.length, wallMs: +ms.toFixed(1),
    cpuProcessoMs: cpuNs() / 1e6, rssAntesMB: +(m0.rss / MB).toFixed(1), rssDepoisMB: +(m1.rss / MB).toFixed(1),
    heapDepoisMB: +(m1.heapUsed / MB).toFixed(1), payloadKB: Math.round(payload.length / 1024), sha: sha.slice(0, 12) }));
  Deno.exit(0);
}
console.log(JSON.stringify({ deno: Deno.version, os: Deno.build.os, arch: Deno.build.arch, cpus: navigator.hardwareConcurrency }));
for (const k of Deno.args.length ? Deno.args : Object.keys(cenarios)) await cenarios[k]();
