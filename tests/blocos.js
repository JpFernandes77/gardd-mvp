/* Gardd: testes compartilhados do envio em blocos (Node, Deno e navegador) e gerador de CSV
   sintético. Simula o servidor lendo o arquivo bloco a bloco, sem rede nem banco. */
(function (root) {
  var C = typeof module !== 'undefined' && module.exports ? require('../gardd-core.js') : root.GarddCore;

  function utf8(s) { return new TextEncoder().encode(s); }
  function latin1(s) { var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  function concat(parts) {
    var n = 0, o = 0; parts.forEach(function (p) { n += p.length; });
    var u = new Uint8Array(n); parts.forEach(function (p) { u.set(p, o); o += p.length; });
    return u;
  }

  // Caso dos vetores: { file } (lido por ler) ou { parts: [{ text, count }] } em UTF-8.
  function montar(caso, ler) {
    if (caso.file) return ler(caso.file);
    var parts = [];
    caso.parts.forEach(function (p) { var u = utf8(p.text); for (var k = 0; k < (p.count || 1); k++) parts.push(u); });
    return Promise.resolve(concat(parts));
  }

  // Arquivo inteiro, como o importador do navegador faz hoje.
  function inteiro(bytes) {
    var text = C.decode(bytes), d = C.detectDelimiter(text), rows = C.parseCSV(text, d);
    return { delimiter: d, header: rows.shift() || null, rows: rows };
  }

  // Como o servidor fará: um bloco por vez, codificação por arquivo, delimitador e cabeçalho do
  // bloco 0. encoding_restart_required recomeça do bloco 0 com windows-1252 fixado.
  function porBlocos(bytes) {
    var b = C.chunkBoundaries(bytes);
    if (b.error) return b;
    var enc = 'ascii', restarts = 0;
    for (;;) {
      var out = { delimiter: null, header: null, rows: [], porBloco: [] }, again = false;
      for (var i = 0; i < b.chunks.length; i++) {
        var c = b.chunks[i], r = C.decodeChunk(bytes.subarray(c.offset, c.offset + c.length), enc, c.seq === 0);
        if (r.error) { restarts++; enc = r.encoding; again = true; break; }
        enc = r.encoding;
        if (c.seq === 0) out.delimiter = C.detectDelimiter(r.text);
        var rows = C.parseCSV(r.text, out.delimiter, c.seq > 0);
        if (c.seq === 0) out.header = rows.shift() || null;
        out.porBloco.push(rows);
        for (var k = 0; k < rows.length; k++) out.rows.push(rows[k]);
      }
      if (!again) { out.encoding = enc; out.restarts = restarts; out.chunks = b.chunks.length; return out; }
    }
  }

  function normalizarInteiro(bytes) {
    var r = inteiro(bytes), g = C.guessColumns(r.header);
    return C.normalizeRows(r.rows, g, g.unitPrice);
  }
  // normalizeRows por bloco; n vira o nº da linha no arquivo inteiro.
  function normalizarPorBlocos(bytes) {
    var r = porBlocos(bytes), g = C.guessColumns(r.header), base = 0, out = [];
    r.porBloco.forEach(function (rows) {
      C.normalizeRows(rows, g, g.unitPrice).forEach(function (x) { x.n += base; out.push(x); });
      base += rows.length;
    });
    return out;
  }

  // CSV de vendas fictício no formato do Bling. o: { linhas, crlf, bom, ascii, multilinha,
  // vazias, latinApos } — latinApos: a partir desse nº de bytes, uma linha em windows-1252.
  var NOMES = ['Raquete Pro Carbono', 'Bolinha 3 Estrelas', 'Camiseta Dry Fit', 'Mochila Esportiva', 'Tênis Corrida Leve', 'Munhequeira Algodão'];
  function sintetico(o) {
    var nl = o.crlf ? '\r\n' : '\n', parts = [], bytes = 0, latin = false;
    function add(u) { parts.push(u); bytes += u.length; }
    function sem(s) { return o.ascii ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s; }
    if (o.bom) add(new Uint8Array([0xEF, 0xBB, 0xBF]));
    add(utf8(sem('Número do pedido;Data;Código;Descrição do produto;Quantidade;Valor total;Situação') + nl));
    for (var i = 0; i < o.linhas; i++) {
      var p = i % NOMES.length, qtd = 1 + i % 3, dia = 1 + i % 28;
      var st = i % 23 === 0 ? 'Cancelado' : i % 31 === 0 ? 'Devolvido' : 'Atendido';
      var desc = NOMES[p] + (o.multilinha && i % o.multilinha === 0 ? '\n(kit "presente"; ' + i + ')' : '');
      var val = i % 17 === 0 ? 'R$ 1.234,56' : (qtd * (49.9 + p * 37)).toFixed(2).replace('.', ',');
      var line = (100000 + Math.floor(i / 2)) + ';' + (dia < 10 ? '0' : '') + dia + '/11/2026;SKU-' + p + ';"' +
        sem(desc).replace(/"/g, '""') + '";' + qtd + ';' + val + ';' + st + nl;
      if (o.latinApos != null && !latin && bytes >= o.latinApos) {
        latin = true; add(latin1('999999;01/11/2026;SKU-9;"Chinelo Pé de Algodão";1;19,90;Atendido' + nl));
      }
      add(utf8(line));
      if (o.vazias && i % o.vazias === 0) add(utf8(nl));
    }
    return concat(parts);
  }

  function json(x) { return JSON.stringify(x); }

  // Suíte comum. t(nome, obtido, esperado) compara por JSON; ler(arquivo) → Promise<Uint8Array>.
  function rodar(t, vetores, ler) {
    // normalizeRows
    var M = { order: 0, date: 1, sku: 2, product: 3, qty: 4, value: 5, status: 6 };
    var n = C.normalizeRows([
      ['10', '01/11/2026', 'A1', 'Camiseta', '2', '100', 'Atendido'], ['10', '01/11/2026', 'A1', 'Camiseta', '1', '50', 'Devolvido'],
      ['11', '02/11/2026', '-', 'Boné', '1', '30', 'Cancelado'], ['', '03/11/2026', '', 'Boné', '1', '20', ''],
      ['12', 'xx', 'A1', 'Camiseta', '1', '10', '']], M, false);
    t('normalizeRows: a linha inválida fica de fora', n.map(function (x) { return x.n; }), [1, 2, 3, 4]);
    t('normalizeRows: venda', n[0], { n: 1, date: '2026-11-01', week: '2026-10-26', product: 'Camiseta', sku: 'A1', order: '10',
      qty: 2, value: 100, kind: 'venda', rawStatus: 'Atendido', lineKey: '10|a1|2026-11-01|2|100|venda', rawQty: 2, rawValue: 100 });
    t('normalizeRows: rawQty e rawValue guardam o que veio no CSV', [n[1].rawQty, n[1].rawValue, n[2].rawQty, n[2].rawValue], [1, 50, 1, 30]);
    t('núcleo: versão e norm exportados', [typeof C.VERSION, C.norm('Pé de MOLEQUE')], ['string', 'pe de moleque']);
    t('normalizeRows: devolução com sinal negativo', [n[1].qty, n[1].value, n[1].kind, n[1].lineKey], [-1, -50, 'devolucao', '10|a1|2026-11-01|1|50|devolucao']);
    t('normalizeRows: cancelamento positivo, SKU "-" ignorado', [n[2].qty, n[2].value, n[2].kind, n[2].sku, n[2].lineKey], [1, 30, 'cancelamento', null, '11|bone|2026-11-02|1|30|cancelamento']);
    t('normalizeRows: sem pedido não tem lineKey', [n[3].order, n[3].lineKey, n[3].rawStatus, n[3].sku], [null, null, null, null]);
    var up = C.normalizeRows([['10', '01/11/2026', 'A1', 'X', '3', '10', ''], ['', '01/11/2026', '', 'X', '-2', '10', '']], M, true);
    t('normalizeRows: preço unitário', [up[0].value, up[1].qty, up[1].value, up[1].kind], [30, -2, -20, 'devolucao']);
    var sem = C.normalizeRows([['01/11/2026', 'P', '1', '5']], { date: 0, product: 1, qty: 2, value: 3, sku: -1, order: -1, status: -1 }, false);
    t('normalizeRows: CSV sem SKU, pedido e situação', [sem[0].sku, sem[0].order, sem[0].rawStatus, sem[0].lineKey, sem[0].kind], [null, null, null, null, 'venda']);

    // decodeChunk
    var ascii = utf8('a;b\n'), u8 = utf8('Pé;1\n'), w = latin1('Pé;1\n');
    t('decodeChunk: ASCII mantém o estado', C.decodeChunk(ascii, 'ascii', true).encoding, 'ascii');
    t('decodeChunk: UTF-8', [C.decodeChunk(u8, 'ascii', true).text, C.decodeChunk(u8, 'ascii', true).encoding], ['Pé;1\n', 'utf-8']);
    t('decodeChunk: windows-1252 depois de blocos ASCII', [C.decodeChunk(w, 'ascii', false).text, C.decodeChunk(w, 'ascii', false).encoding], ['Pé;1\n', 'windows-1252']);
    t('decodeChunk: windows-1252 depois de UTF-8 exige reinício', C.decodeChunk(w, 'utf-8', false), { error: 'encoding_restart_required', restartFrom: 0, encoding: 'windows-1252' });
    t('decodeChunk: windows-1252 fixado', C.decodeChunk(u8, 'windows-1252', true).text, 'PÃ©;1\n');
    t('decodeChunk: U+FFFD literal conta como inválido (igual a decode)', C.decodeChunk(utf8('\uFFFD;1\n'), 'ascii', true).encoding, 'windows-1252');
    var bom = concat([new Uint8Array([0xEF, 0xBB, 0xBF]), utf8('a;b\n')]);
    t('decodeChunk: BOM removido só no bloco 0', [C.decodeChunk(bom, 'ascii', true).text, C.decodeChunk(bom, 'ascii', false).text], ['a;b\n', '\uFEFFa;b\n']);
    t('parseCSV: keepBom preserva U+FEFF no início do bloco', C.parseCSV('\uFEFFa;b\n', ';', true)[0][0], '\uFEFFa');

    // limites de tamanho do bloco
    var max = new Uint8Array(C.CHUNK.max).fill(0x78);
    t('bloco de exatamente 2 MiB sem LF é aceito no fim do arquivo', C.chunkBoundaries(max).chunks, [{ seq: 0, offset: 0, length: C.CHUNK.max }]);
    t('2 MiB + 1 byte sem fronteira: invalid_chunk', C.chunkBoundaries(concat([max, utf8('x')])), { error: 'invalid_chunk', offset: 0 });
    t('arquivo vazio não tem blocos', C.chunkBoundaries(new Uint8Array(0)).chunks, []);

    var p = Promise.resolve();
    vetores.forEach(function (caso) {
      p = p.then(function () { return montar(caso, ler); }).then(function (bytes) {
        var e = caso.expected, b = C.chunkBoundaries(bytes), nome = 'vetor "' + caso.name + '"';
        if (e.error) { t(nome + ': erro', b, e); return C.hashChain(bytes).then(function (h) { t(nome + ': hashChain recusa', h, e); }); }
        t(nome + ': fronteiras', b.chunks.map(function (c) { return [c.offset, c.length]; }), e.chunks.map(function (c) { return [c[0], c[1]]; }));
        t(nome + ': verifyChunk aceita cada bloco', b.chunks.map(function (c, i) {
          return C.verifyChunk(bytes.subarray(c.offset, c.offset + c.length), i === b.chunks.length - 1);
        }), b.chunks.map(function () { return true; }));
        if (b.chunks.length > 1) {
          var c0 = b.chunks[0], c1 = b.chunks[1];
          t(nome + ': verifyChunk recusa bloco cortado, estendido ou juntado', [
            C.verifyChunk(bytes.subarray(0, c0.length - 1), false), C.verifyChunk(bytes.subarray(0, c0.length + 1), false),
            C.verifyChunk(bytes.subarray(0, c0.length + c1.length), false)], [false, false, false]);
        }
        return C.hashChain(bytes).then(function (h) {
          t(nome + ': hash encadeado', [h.scheme, h.size, h.sha256], ['gardd-chunked-sha256-v1', e.size, e.sha256]);
          t(nome + ': hash e cadeia de cada bloco', h.chunks.map(function (c) { return [c.offset, c.length, c.sha256, c.chain]; }), e.chunks);
        });
      });
    });

    function paridade(nome, bytes, esperado) {
      var a = inteiro(bytes), b = porBlocos(bytes);
      t('paridade ' + nome + ': blocos e codificação', [b.chunks, b.encoding, b.restarts], esperado);
      t('paridade ' + nome + ': delimitador e cabeçalho', [b.delimiter, b.header], [a.delimiter, a.header]);
      t('paridade ' + nome + ': linhas do CSV', json(b.rows) === json(a.rows) && a.rows.length > 0, true);
      if (a.header && a.header.length > 4)
        t('paridade ' + nome + ': normalizeRows', json(normalizarPorBlocos(bytes)) === json(normalizarInteiro(bytes)), true);
    }
    return p.then(function () { return ler('exemplos/vendas-teste.csv'); }).then(function (v) {
      paridade('exemplo de vendas', v, [1, 'utf-8', 0]);
      var r = inteiro(v), g = C.guessColumns(r.header);
      t('exemplo de vendas: lineKey = dedupKey', C.normalizeRows(r.rows, g, g.unitPrice).map(function (x) { return x.lineKey; }),
        r.rows.filter(function (row) { return C.normalizeRows([row], g, g.unitPrice).length; }).map(function (row) { return C.dedupKey(row, g); }));
      return ler('exemplos/posts-teste.csv');
    }).then(function (pt) {
      paridade('exemplo de posts', pt, [1, 'utf-8', 0]);
      paridade('aspas com quebra de linha e linhas vazias', sintetico({ linhas: 20000, multilinha: 7, vazias: 50 }), [3, 'utf-8', 0]);
      paridade('CRLF e BOM', sintetico({ linhas: 15000, crlf: true, bom: true, multilinha: 11 }), [2, 'utf-8', 0]);
      paridade('windows-1252 depois de 600 KB de ASCII', sintetico({ linhas: 12000, ascii: true, latinApos: 620000 }), [2, 'windows-1252', 0]);
      paridade('UTF-8 e depois windows-1252 (reinício)', sintetico({ linhas: 12000, latinApos: 620000 }), [2, 'windows-1252', 1]);
      var ws = inteiro(sintetico({ linhas: 12000, ascii: true, latinApos: 620000 })).rows;
      t('windows-1252 tardio: acento lido corretamente', ws.some(function (row) { return row[3] === 'Chinelo Pé de Algodão'; }), true);
      var vq = vetores.filter(function (c) { return /aspas escapadas/.test(c.name); })[0];
      return montar(vq, ler).then(function (bytes) {
        t('aspas: todo bloco começa num registro', C.chunkBoundaries(bytes).chunks.slice(1).map(function (c) {
          return String.fromCharCode(bytes[c.offset], bytes[c.offset + 1]); }), ['1;', '1;', '1;', '1;']);
      });
    });
  }

  var api = { montar: montar, inteiro: inteiro, porBlocos: porBlocos, normalizarInteiro: normalizarInteiro,
    normalizarPorBlocos: normalizarPorBlocos, sintetico: sintetico, rodar: rodar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GarddBlocos = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
