/* Gardd: lógica de importação de vendas e posts. Funções puras, sem servidor. */
(function (root) {
  function decode(buf) {
    var t = new TextDecoder('utf-8').decode(buf);
    return t.indexOf('\uFFFD') >= 0 ? new TextDecoder('windows-1252').decode(buf) : t;
  }

  // Lê até 20 linhas (respeitando aspas) com cada separador e escolhe o que dá às linhas
  // de dados o mesmo número de colunas (o cabeçalho não conta, pois pode ter colunas finais
  // que os dados omitem). Empate: mais colunas, depois ; , tab.
  function detectDelimiter(text) {
    var LIM = 65536, sample = String(text || '').slice(0, LIM), best = ';', score = 0;
    [';', ',', '\t'].forEach(function (d) {
      var rows = parseCSV(sample, d);
      if (text.length > LIM && rows.length > 1) rows.pop();
      rows = rows.slice(0, 20);
      if (rows.length > 1) rows = rows.slice(1);
      var freq = {}, n = 0;
      rows.forEach(function (r) { freq[r.length] = (freq[r.length] || 0) + 1; });
      Object.keys(freq).forEach(function (c) { if (freq[c] > (freq[n] || 0) || (freq[c] === freq[n] && +c > n)) n = +c; });
      if (n < 2) return;
      var sc = freq[n] / rows.length * 1000 + Math.min(n, 999);
      if (sc > score) { score = sc; best = d; }
    });
    return best;
  }

  // keepBom: num bloco que não é o primeiro, um U+FEFF inicial é conteúdo, não BOM.
  function parseCSV(text, d, keepBom) {
    var rows = [], row = [], f = '', q = false;
    if (!keepBom) text = text.replace(/^\uFEFF/, '');
    function end() { row.push(f); f = ''; if (row.length > 1 || row[0] !== '') rows.push(row); row = []; }
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === d) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; end(); }
      else f += c;
    }
    if (f !== '' || row.length) end();
    return rows;
  }

  // Formato brasileiro: "1.234,56", "R$ 89,90", "1.234" (milhar) e "-5,00".
  // Também aceita "12.50" e "1,234.56". Formatos ambíguos ou inválidos viram NaN,
  // em vez de um número errado. Limitação: "100.000" é lido como cem mil.
  function parseNumber(s) {
    if (s == null) return NaN;
    s = String(s).replace(/[R$\s\u00a0]/g, '');
    var neg = s.charAt(0) === '-';
    if (neg) s = s.slice(1);
    if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(s) || /^\d+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(,\d{3})+\.\d+$/.test(s)) s = s.replace(/,/g, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
    var n = parseFloat(s);
    return neg ? -n : n;
  }

  // Aceita dd/mm/aaaa (com ou sem hora) e aaaa-mm-dd, só entre ANO_MIN e ANO_MAX.
  // Datas inexistentes (31/02, mês 13) viram null, sem "virar" para o mês seguinte.
  var ANO_MIN = 2000, ANO_MAX = 2100;
  function makeDate(y, mo, d) {
    if (y < ANO_MIN || y > ANO_MAX || mo < 1 || mo > 12 || d < 1) return null;
    var dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt : null;
  }
  function parseDate(s) {
    s = String(s || '').trim();
    var m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})(?!\d)/);
    if (m) return makeDate(+m[3], +m[2], +m[1]);
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?!\d)/);
    return m ? makeDate(+m[1], +m[2], +m[3]) : null;
  }

  function weekStart(d) {
    var x = new Date(d.getTime());
    x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
    return x.toISOString().slice(0, 10);
  }

  // Mapas sem protótipo: nomes vindos do CSV como __proto__ ou constructor viram chaves comuns.
  function dict() { return Object.create(null); }

  function norm(h) { return String(h).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

  // Procura a coluna de cada campo, chave por chave (em ordem de preferência): cabeçalho
  // idêntico à chave, depois que a contém sem palavras a evitar (ex.: "Nome do cliente" para
  // produto). Por fim, qualquer um que contenha uma chave (exceto em campos estritos).
  // Colunas já usadas ficam de fora.
  function finder(headers) {
    var H = headers.map(function (h) { return norm(h).replace(/[^a-z0-9]+/g, ' ').trim(); }), taken = [];
    return function (keys, avoid, strict) {
      avoid = avoid || [];
      function free(i) { return taken.indexOf(i) < 0; }
      function bad(i) { return avoid.some(function (a) { return H[i].indexOf(a) >= 0; }); }
      function first(test) {
        for (var i = 0; i < H.length; i++) if (free(i) && test(i)) { taken.push(i); return i; }
        return -1;
      }
      var k, i;
      for (k = 0; k < keys.length; k++) {
        if ((i = first(function (j) { return H[j] === keys[k]; })) >= 0) return i;
        if ((i = first(function (j) { return H[j].indexOf(keys[k]) >= 0 && !bad(j); })) >= 0) return i;
      }
      if (strict) return -1;
      for (k = 0; k < keys.length; k++)
        if ((i = first(function (j) { return H[j].indexOf(keys[k]) >= 0; })) >= 0) return i;
      return -1;
    };
  }

  // Devolve o índice de cada coluna (-1 se não achar). sku, order e status são opcionais.
  function guessColumns(headers) {
    var find = finder(headers), H = headers.map(norm);
    var date = find(['data', 'date', 'emissao'], ['entrega', 'previs', 'vencimento', 'nascimento']);
    var product = find(['descricao', 'produto', 'item', 'nome', 'sku'], ['cliente', 'comprador', 'vendedor', 'transportad', 'contato', 'loja', 'frete']);
    var qty = find(['quant', 'qtd', 'qtde']);
    var value = find(['valor total', 'total', 'valor', 'preco', 'price'], ['frete', 'desconto', 'imposto', 'taxa', 'comiss', 'itens', 'quant', 'qtd', 'unidades']);
    var order = find(['numero do pedido', 'n do pedido', 'pedido', 'order id', 'order'],
      ['data', 'valor', 'situacao', 'status', 'total', 'tipo', 'canal', 'origem', 'forma', 'pagamento', 'frete', 'loja', 'cliente', 'observ', 'item', 'qtd', 'quant'], true);
    var sku = find(['sku', 'codigo do produto', 'codigo', 'referencia'], ['pedido', 'cliente', 'rastreio', 'nota'], true);
    return {
      date: date, product: product, qty: qty, value: value,
      unitPrice: value >= 0 && /unit/.test(H[value]),
      status: find(['situacao', 'status'], ['pagamento', 'entrega', 'envio', 'nota', 'nf', 'rastreio', 'estoque'], true),
      sku: sku, order: order
    };
  }

  // Tipo da linha: 'cancelamento' e 'devolucao' pela coluna de situação, se mapeada;
  // sem ela, quantidade ou valor negativo indica devolução/estorno.
  function classify(status, qty, val) {
    var s = norm(status || '');
    if (/cancel/.test(s)) return 'cancelamento';
    if (/devol|estorn|reembols|chargeback/.test(s)) return 'devolucao';
    return qty < 0 || val < 0 ? 'devolucao' : 'venda';
  }

  // Chave para deduplicar linhas: pedido + item (SKU ou nome) + data + quantidade + valor + tipo
  // (venda, devolução ou cancelamento), para uma devolução não ser descartada como cópia da venda.
  // Sem número de pedido válido (vazio, só zeros ou sem letra/dígito, como "-") devolve null:
  // duas compras idênticas no mesmo dia podem ser legítimas.
  // Limitação: duas linhas iguais (mesmo item, quantidade e valor) no mesmo pedido contam uma vez.
  // SKU da linha, ou '' se ausente ou sem letra/dígito (como "-").
  function skuValido(r, m) {
    var v = m.sku >= 0 ? (r[m.sku] || '').trim() : '';
    return /[a-z0-9]/i.test(v) ? v : '';
  }

  function dedupKey(r, m) {
    var order = pedidoValido(r, m);
    if (!order) return null;
    var item = skuValido(r, m) || (r[m.product] || '').trim();
    var dt = parseDate(r[m.date]), qty = m.qty >= 0 ? parseNumber(r[m.qty]) : 1, val = parseNumber(r[m.value]);
    if (!item || !dt || isNaN(qty) || isNaN(val)) return null;
    var kind = classify(m.status >= 0 ? r[m.status] : '', qty, val);
    return [order, norm(item), dt.toISOString().slice(0, 10), qty, val, kind].join('|');
  }

  function pedidoValido(r, m) {
    var order = m.order >= 0 ? (r[m.order] || '').trim() : '';
    return /[a-z0-9]/i.test(order) && !/^0+$/.test(order) ? order : '';
  }

  // Linhas de venda normalizadas, uma por linha válida do CSV (as inválidas ficam de fora).
  // n: nº da linha de dados (1 = primeira); date/week: ISO; qty/value: com sinal (devolução
  // negativa; cancelamento positivo, fora da receita); value: total da linha (com unitPrice,
  // valor × quantidade); kind: venda, devolucao ou cancelamento; lineKey: dedupKey (null sem
  // pedido válido); rawQty/rawValue: quantidade e valor como vieram no CSV (os do lineKey).
  // É a mesma regra usada por aggregate() e, no servidor, por bloco.
  function normalizeRows(rows, m, unitPrice) {
    var out = [];
    rows.forEach(function (r, i) {
      var name = (r[m.product] || '').trim();
      var dt = parseDate(r[m.date]);
      var qty = m.qty >= 0 ? parseNumber(r[m.qty]) : 1;
      var val = parseNumber(r[m.value]);
      if (!name || !dt || isNaN(qty) || isNaN(val)) return;
      var status = m.status >= 0 ? (r[m.status] || '').trim() : '';
      var kind = classify(status, qty, val), total = unitPrice ? val * qty : val;
      var sku = skuValido(r, m), order = pedidoValido(r, m), date = dt.toISOString().slice(0, 10);
      var lineKey = order ? [order, norm(sku || name), date, qty, val, kind].join('|') : null;
      var rawQty = qty;
      if (kind === 'cancelamento') { qty = Math.abs(qty); total = Math.abs(total); }
      else if (kind === 'devolucao') { qty = -Math.abs(qty); total = -Math.abs(total); }
      out.push({
        n: i + 1, date: date, week: weekStart(dt), product: name, sku: sku || null, order: order || null,
        qty: qty, value: total, kind: kind, rawStatus: status || null, lineKey: lineKey, rawQty: rawQty, rawValue: val
      });
    });
    return out;
  }

  // m: { date, product, qty, value } e, opcionais, status (situação), sku e order (pedido).
  // Devoluções entram com valor negativo (receita líquida); cancelamentos ficam fora do total.
  function aggregate(rows, m, unitPrice) {
    var byP = dict(), byW = dict(), used = 0, from = null, to = null;
    var returns = { rows: 0, units: 0, revenue: 0 }, canceled = { rows: 0, revenue: 0 };
    var seen = dict(), duplicates = 0, recs = normalizeRows(rows, m, unitPrice);
    recs.forEach(function (x) {
      if (x.lineKey) { if (seen[x.lineKey]) { duplicates++; return; } seen[x.lineKey] = 1; }
      if (x.kind === 'cancelamento') { canceled.rows++; canceled.revenue += x.value; return; }
      if (x.kind === 'devolucao') { returns.rows++; returns.units -= x.qty; returns.revenue -= x.value; }
      used++;
      var p = byP[x.product] || (byP[x.product] = { name: x.product, units: 0, revenue: 0, byWeek: dict() });
      if (!p.sku && x.sku) p.sku = x.sku;
      p.units += x.qty; p.revenue += x.value;
      var k = byW[x.week] || (byW[x.week] = { week: x.week, units: 0, revenue: 0 });
      k.units += x.qty; k.revenue += x.value;
      p.byWeek[x.week] = (p.byWeek[x.week] || 0) + x.value;
      if (!from || x.date < from) from = x.date;
      if (!to || x.date > to) to = x.date;
    });
    var products = Object.keys(byP).map(function (n) { return byP[n]; })
      .sort(function (a, b) { return b.revenue - a.revenue; });
    var weeks = Object.keys(byW).sort().map(function (n) { return byW[n]; });
    var total = products.reduce(function (s, p) { return s + p.revenue; }, 0);
    products.forEach(function (p) { p.share = total ? p.revenue / total : 0; });
    return {
      products: products, weeks: weeks, total: total, used: used, skipped: rows.length - recs.length, duplicates: duplicates, returns: returns, canceled: canceled,
      from: from, to: to
    };
  }

  // ---- Envio em blocos: esquema gardd-chunked-sha256-v1 (revisão 2.1, seção 1.3) ----
  // O tamanho mínimo do bloco faz parte do esquema: mudá-lo exige um novo hash_scheme.
  var CHUNK = { scheme: 'gardd-chunked-sha256-v1', min: 524288, max: 2097152 };

  function bytesOf(b) { return b instanceof Uint8Array ? b : new Uint8Array(b); }

  // Fronteiras sobre os bytes originais: o bloco começa no byte 0 ou logo após a fronteira
  // anterior e termina no primeiro LF (0x0A) fora de aspas na posição >= início + CHUNK.min,
  // ou no fim do arquivo. Aspas escapadas ("") alternam duas vezes, então o estado não muda.
  // Bloco que passaria de CHUNK.max: invalid_chunk.
  function scanChunks(bytes) {
    var n = bytes.length, chunks = [], start = 0, q = false;
    for (var i = 0; i < n; i++) {
      if (i - start >= CHUNK.max) return { error: 'invalid_chunk', offset: start };
      var b = bytes[i];
      if (b === 0x22) q = !q;
      else if (b === 0x0A && !q && i >= start + CHUNK.min) {
        chunks.push({ seq: chunks.length, offset: start, length: i + 1 - start });
        start = i + 1;
      }
    }
    var open = start < n;
    if (open) chunks.push({ seq: chunks.length, offset: start, length: n - start });
    return { chunks: chunks, open: open };
  }
  function chunkBoundaries(bytes) {
    var r = scanChunks(bytesOf(bytes));
    return r.error ? { error: r.error, offset: r.offset } : { chunks: r.chunks };
  }

  // Confere, só com os bytes recebidos, se o bloco respeita a fronteira canônica.
  function verifyChunk(bytes, isLast) {
    var r = scanChunks(bytesOf(bytes));
    return !r.error && r.chunks.length === 1 && (isLast || !r.open);
  }

  function subtle() {
    var c = typeof crypto !== 'undefined' ? crypto : (typeof require === 'function' ? require('crypto').webcrypto : null);
    if (!c || !c.subtle) throw new Error('crypto.subtle indisponível');
    return c.subtle;
  }
  function hex(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i++) s += (u8[i] < 16 ? '0' : '') + u8[i].toString(16);
    return s;
  }
  function digest(bytes) {
    return subtle().digest('SHA-256', bytes).then(function (d) { return new Uint8Array(d); });
  }
  function sha256Hex(bytes) { return digest(bytesOf(bytes)).then(hex); }

  // H0 = SHA-256(UTF-8("gardd-chunked-sha256-v1:" + tamanho)); H(i+1) = SHA-256(H(i) ‖ SHA-256(bloco_i)),
  // com digests binários de 32 bytes. Hex só na saída. Promise de { scheme, size, sha256, chunks }
  // (cada bloco com sha256 e chain) ou { error: 'invalid_chunk' }.
  function hashChain(bytes) {
    bytes = bytesOf(bytes);
    var b = chunkBoundaries(bytes);
    if (b.error) return Promise.resolve(b);
    var out = [], p = digest(new TextEncoder().encode(CHUNK.scheme + ':' + bytes.length));
    b.chunks.forEach(function (c) {
      p = p.then(function (h) {
        return digest(bytes.subarray(c.offset, c.offset + c.length)).then(function (d) {
          var cat = new Uint8Array(64);
          cat.set(h, 0); cat.set(d, 32);
          return digest(cat).then(function (next) {
            out.push({ seq: c.seq, offset: c.offset, length: c.length, sha256: hex(d), chain: hex(next) });
            return next;
          });
        });
      });
    });
    return p.then(function (h) { return { scheme: CHUNK.scheme, size: bytes.length, sha256: hex(h), chunks: out }; });
  }

  // Decodifica um bloco com a mesma regra de decode() para o arquivo inteiro. encoding é o
  // estado do arquivo: 'ascii' (até o 1º byte não ASCII), 'utf-8' ou 'windows-1252' (fixado).
  // Se um bloco exigir windows-1252 depois de outro já lido como UTF-8 com acentos, devolve
  // encoding_restart_required: o envio recomeça do bloco 0 com windows-1252 fixado.
  function decodeChunk(bytes, encoding, first) {
    bytes = bytesOf(bytes);
    encoding = encoding || 'ascii';
    if (encoding === 'windows-1252') return { text: new TextDecoder('windows-1252').decode(bytes), encoding: encoding };
    var ascii = true;
    for (var i = 0; i < bytes.length; i++) if (bytes[i] > 0x7F) { ascii = false; break; }
    var text = new TextDecoder('utf-8', { ignoreBOM: !first }).decode(bytes);
    if (ascii) return { text: text, encoding: encoding };
    if (text.indexOf('\uFFFD') < 0) return { text: text, encoding: 'utf-8' };
    if (encoding === 'ascii') return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
    return { error: 'encoding_restart_required', restartFrom: 0, encoding: 'windows-1252' };
  }

  // Converte os valores dos seletores de colunas (texto) no mapeamento de aggregate.
  // Campo ausente, vazio ou inválido vira -1 (sem coluna).
  var CAMPOS = ['date', 'product', 'qty', 'value', 'sku', 'order', 'status'];
  function columnMap(sel) {
    var m = {};
    CAMPOS.forEach(function (k) {
      var v = sel && sel[k] != null ? String(sel[k]).trim() : '';
      m[k] = /^\d+$/.test(v) ? +v : -1;
    });
    return m;
  }

  // Resumo da importação de vendas, com todos os contadores.
  function resumoVendas(r) {
    var brl = function (n) { return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); };
    var pl = function (n, um, varios) { return n + ' ' + (n === 1 ? um : varios); };
    var dia = function (d) { return d ? d.split('-').reverse().join('/') : '-'; };
    return pl(r.used, 'linha importada', 'linhas importadas') + ', ' +
      pl(r.skipped, 'ignorada', 'ignoradas') + ' (dados incompletos), ' +
      pl(r.returns.rows, 'devolução', 'devoluções') + (r.returns.rows ? ' (' + brl(r.returns.revenue) + ' descontados)' : '') + ', ' +
      pl(r.canceled.rows, 'cancelamento', 'cancelamentos') + (r.canceled.rows ? ' (' + brl(r.canceled.revenue) + ' fora do total)' : '') + ' e ' +
      pl(r.duplicates, 'linha repetida', 'linhas repetidas') + (r.duplicates ? ' (ignoradas)' : '') +
      ', de ' + dia(r.from) + ' a ' + dia(r.to) + '. Total: ' + brl(r.total) + '.';
  }

  // ---- Limites ----
  // Protegem a aba de travar: ~100 mil linhas de pedido cabem em 10 MB.
  var LIMITES = { bytes: 10 * 1024 * 1024, linhas: 100000, posts: 5000 };
  function milhar(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function mb(n) { return (Math.ceil(n / 104857.6) / 10).toFixed(1).replace('.', ',') + ' MB'; }
  // Devolve a mensagem de erro, ou null se estiver dentro do limite.
  function erroTamanho(bytes) {
    return bytes > LIMITES.bytes ? 'O arquivo tem ' + mb(bytes) + ' e o limite é ' + mb(LIMITES.bytes) + '. Exporte um período menor.' : null;
  }
  function erroLinhas(n, max, nome) {
    return n > max ? 'O arquivo tem ' + milhar(n) + ' ' + nome + ' e o limite é ' + milhar(max) + '. Exporte um período menor.' : null;
  }

  // Dados fictícios para demonstração.
  var SAMPLE = 'Data;Produto;Quantidade;Valor unitário\n' + [
    '02/11/2026;Produto A;1;89,90', '03/11/2026;Produto C;2;249,00', '04/11/2026;Produto B;1;129,90',
    '05/11/2026;Produto C;1;249,00', '06/11/2026;Produto E;1;39,90', '09/11/2026;Produto A;2;89,90',
    '10/11/2026;Produto C;3;249,00', '11/11/2026;Produto D;1;159,00', '12/11/2026;Produto C;2;249,00',
    '13/11/2026;Produto E;1;39,90', '16/11/2026;Produto B;2;129,90', '17/11/2026;Produto C;2;249,00',
    '18/11/2026;Produto A;1;89,90', '19/11/2026;Produto D;1;159,00'
  ].join('\n');

  // ---- Posts ----

  function guessPostColumns(headers) {
    var find = finder(headers);
    return {
      date: find(['data', 'date', 'dia', 'publica']),
      platform: find(['plataforma', 'rede', 'platform', 'canal']),
      link: find(['link', 'url']),
      caption: find(['legenda', 'caption', 'texto', 'descricao', 'titulo'])
    };
  }

  // CSV Data;Plataforma;Link;Legenda. Sem cabeçalho, assume essa ordem.
  function parsePosts(text) {
    text = String(text || '');
    var d = detectDelimiter(text), rows = parseCSV(text, d), m = guessPostColumns(rows[0] || []);
    if (m.date >= 0 && m.caption >= 0) rows.shift();
    else m = { date: 0, platform: 1, link: 2, caption: 3 };
    var last = Math.max(m.date, m.platform, m.link, m.caption) === m.caption;
    var posts = [], skipped = 0;
    rows.forEach(function (r) {
      var dt = parseDate(r[m.date]);
      var cap = last ? r.slice(m.caption).join(d) : (r[m.caption] || '');
      var post = {
        date: dt && dt.toISOString().slice(0, 10),
        platform: (r[m.platform] || '').trim(),
        link: (r[m.link] || '').trim(),
        caption: cap.trim()
      };
      if (!dt || (!post.caption && !post.link)) { skipped++; return; }
      posts.push(post);
    });
    return { posts: posts, skipped: skipped };
  }

  function productNames(rows, col) {
    var seen = dict(), out = [];
    rows.forEach(function (r) {
      var n = (r[col] || '').trim();
      if (n && !seen[n]) { seen[n] = 1; out.push(n); }
    });
    return out.sort(function (a, b) { return a.localeCompare(b, 'pt-BR'); });
  }

  var STOP = dict();
  ('a o as os e de da do das dos em no na nos nas um uma uns umas para pra pro por com sem que ' +
   'se ao aos ou the and of').split(' ').forEach(function (w) { STOP[w] = 1; });

  function words(s) {
    return norm(s || '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
      .map(function (w) { return w.length > 3 && w.slice(-1) === 's' ? w.slice(0, -1) : w; });
  }

  function seqIndex(hay, needle) {
    if (!needle.length) return -1;
    for (var i = 0; i + needle.length <= hay.length; i++) {
      for (var j = 0; j < needle.length && hay[i + j] === needle[j]; j++);
      if (j === needle.length) return i;
    }
    return -1;
  }

  // Compara a legenda com o nome de cada produto, sem acentos nem maiúsculas.
  // alta: nome completo na legenda (em sequência, como hashtag ou todas as palavras).
  // media: só parte do nome bate, ou mais de um produto aparece por completo.
  // nenhuma: nada bate ou o empate não permite escolher.
  function suggestProduct(caption, products) {
    var cap = words(caption), none = { product: null, confidence: 'nenhuma' };
    if (!cap.length || !products || !products.length) return none;
    var info = products.map(function (name) {
      var toks = words(name), content = toks.filter(function (w) { return !STOP[w]; });
      return { name: name, toks: toks, content: content };
    });

    var full = [];
    info.forEach(function (p) {
      var pos = seqIndex(cap, p.toks);
      if (pos < 0 && p.toks.length > 1) {
        var compact = p.toks.join('');
        if (compact.length >= 5) pos = cap.indexOf(compact);
      }
      if (pos < 0 && p.content.length > 1 && p.content.every(function (w) { return cap.indexOf(w) >= 0; }))
        pos = Math.min.apply(null, p.content.map(function (w) { return cap.indexOf(w); }));
      if (pos >= 0) full.push({ name: p.name, pos: pos, size: p.toks.length });
    });
    if (full.length) {
      var max = Math.max.apply(null, full.map(function (f) { return f.size; }));
      full = full.filter(function (f) { return f.size === max; }).sort(function (a, b) { return a.pos - b.pos; });
      return { product: full[0].name, confidence: full.length === 1 ? 'alta' : 'media' };
    }

    var df = dict();
    info.forEach(function (p) {
      p.sig = p.content.filter(function (w, i, a) { return a.indexOf(w) === i && (w.length > 1 || /\d/.test(w)); });
      p.sig.forEach(function (w) { df[w] = (df[w] || 0) + 1; });
    });
    var best = null, tie = false;
    info.forEach(function (p) {
      var score = 0;
      p.sig.forEach(function (w) {
        if (cap.indexOf(w) >= 0 && (info.length === 1 || df[w] < info.length)) score += 1 / df[w];
      });
      if (!score) return;
      if (!best || score > best.score + 1e-9) { best = { name: p.name, score: score }; tie = false; }
      else if (Math.abs(score - best.score) < 1e-9) tie = true;
    });
    return best && !tie ? { product: best.name, confidence: 'media' } : none;
  }

  function suggestPosts(posts, products) {
    return posts.map(function (p) {
      var s = suggestProduct(p.caption, products);
      return Object.assign({}, p, { product: s.product, confidence: s.confidence });
    });
  }

  // Posts fictícios coerentes com os Produtos A a E.
  var SAMPLE_POSTS = 'Data;Plataforma;Link;Legenda\n' + [
    '02/11/2026;Instagram;https://example.com/instagram/01;Chegou o Produto E! Corre pra ver as cores.',
    '03/11/2026;TikTok;https://example.com/tiktok/02;Unboxing do Produto E em 30 segundos',
    '03/11/2026;Instagram;https://example.com/instagram/03;Produto A: o queridinho da semana',
    '04/11/2026;TikTok;https://example.com/tiktok/04;3 jeitos de usar o produto b',
    '05/11/2026;Instagram;https://example.com/instagram/05;Bastidores da loja: como embalamos cada pedido',
    '06/11/2026;Instagram;https://example.com/instagram/06;#ProdutoE em promoção até domingo',
    '08/11/2026;TikTok;https://example.com/tiktok/07;Produto D testado na prática',
    '09/11/2026;Instagram;https://example.com/instagram/08;PRODUTO B com frete grátis hoje',
    '09/11/2026;TikTok;https://example.com/tiktok/09;"Produto E combina com tudo, até com o Produto A"',
    '10/11/2026;Instagram;https://example.com/instagram/10;Review sincera do Produto C',
    '11/11/2026;TikTok;https://example.com/tiktok/11;Antes e depois com o Produto A',
    '12/11/2026;Instagram;https://example.com/instagram/12;Produto E: perguntas e respostas',
    '13/11/2026;Instagram;https://example.com/instagram/13;Produto D em 3 cores novas',
    '14/11/2026;TikTok;https://example.com/tiktok/14;Por que o Produto B esgotou?',
    '16/11/2026;Instagram;https://example.com/instagram/15;Promoção relâmpago do Produto E',
    '17/11/2026;TikTok;https://example.com/tiktok/16;Montamos um look com o Produto D',
    '18/11/2026;Instagram;https://example.com/instagram/17;Produto B: vale a pena?',
    '19/11/2026;TikTok;https://example.com/tiktok/18;Último dia do cupom do Produto A'
  ].join('\n');

  // ---- Recomendações ----

  var ACOES = {
    regar: ['Regar', 'Grave mais sobre ele.'],
    manter: ['Manter', 'Conteúdo e venda equilibrados.'],
    podar: ['Podar', 'Troque por outro produto.'],
    insuficiente: ['Dados insuficientes', '']
  };
  var MIN_POSTS = 5, LIMIAR = 0.10;

  function pct(x) { return Math.round(x * 100) + '%'; }

  // produtos: [{ name, revenue }] (como em aggregate().products).
  // posts: [{ product }]; product nulo ou generic: true é ignorado.
  function recomendar(produtos, posts) {
    var by = dict(), order = [];
    function get(name) {
      if (!by[name]) { by[name] = { name: name, posts: 0, revenue: 0 }; order.push(name); }
      return by[name];
    }
    (produtos || []).forEach(function (p) { get(p.name).revenue += p.revenue || 0; });
    var totalPosts = 0;
    (posts || []).forEach(function (p) {
      if (!p || !p.product || p.generic) return;
      get(p.product).posts++; totalPosts++;
    });
    var totalRev = order.reduce(function (s, n) { return s + by[n].revenue; }, 0);
    return order.map(function (n) {
      var r = by[n];
      r.postShare = totalPosts ? r.posts / totalPosts : 0;
      r.salesShare = totalRev ? r.revenue / totalRev : 0;
      r.diff = r.salesShare - r.postShare;
      var eps = 1e-9, base = pct(r.postShare) + ' dos posts, ' + pct(r.salesShare) + ' das vendas.';
      if (totalPosts < MIN_POSTS) { r.action = 'insuficiente'; r.detail = 'menos de ' + MIN_POSTS + ' posts com produto.'; }
      else if (!(r.revenue > 0)) { r.action = 'insuficiente'; r.detail = 'produto sem vendas no período.'; }
      else {
        r.action = r.diff >= LIMIAR - eps ? 'regar' : r.diff <= -LIMIAR + eps ? 'podar' : 'manter';
        r.detail = base + ' ' + ACOES[r.action][1];
      }
      r.label = ACOES[r.action][0];
      r.text = r.label + ': ' + r.detail;
      return r;
    }).sort(function (a, b) { return Math.abs(b.diff) - Math.abs(a.diff); });
  }

  // vendas: resultado de aggregate() ou null. posts: [{ product, generic }].
  function relatorio(vendas, posts) {
    posts = posts || [];
    var faltando = [];
    if (!vendas || !vendas.used) faltando.push('vendas');
    if (!posts.length) faltando.push('posts');
    var comProduto = posts.filter(function (p) { return p && p.product && !p.generic; }).length;
    var r = {
      faltando: faltando, posts: posts.length, postsComProduto: comProduto,
      postsGenericos: posts.filter(function (p) { return p && p.generic; }).length,
      from: null, to: null, total: 0, recomendacoes: []
    };
    if (vendas && vendas.used) { r.from = vendas.from; r.to = vendas.to; r.total = vendas.total; }
    if (!faltando.length) r.recomendacoes = recomendar(vendas.products, posts);
    return r;
  }

  // ---- Série semanal ----
  // Teto de semanas: cobre todo o intervalo ANO_MIN..ANO_MAX e impede laço sem fim.
  var MAX_SEMANAS = 5300;
  // vendas: resultado de aggregate(). posts: [{ date: 'aaaa-mm-dd', product, generic }].
  // Devolve [{ week, posts, revenue }] do produto, semana a semana (começando na segunda),
  // cobrindo todo o período das vendas e dos posts, inclusive semanas sem nada.
  function serieSemanal(vendas, posts, produto) {
    var weeks = dict(), count = dict(), min = null, max = null;
    function add(w) { weeks[w] = 1; if (!min || w < min) min = w; if (!max || w > max) max = w; }
    ((vendas && vendas.weeks) || []).forEach(function (w) { add(w.week); });
    (posts || []).forEach(function (p) {
      var dt = p && parseDate(p.date);
      if (!dt) return;
      var w = weekStart(dt); add(w);
      if (p.product === produto && !p.generic) count[w] = (count[w] || 0) + 1;
    });
    if (!min) return [];
    var prod = ((vendas && vendas.products) || []).filter(function (p) { return p.name === produto; })[0];
    var byWeek = (prod && prod.byWeek) || dict(), out = [], d = parseDate(min);
    if (!d) return [];
    for (var w = min; w <= max && out.length < MAX_SEMANAS; d.setUTCDate(d.getUTCDate() + 7), w = d.toISOString().slice(0, 10))
      out.push({ week: w, posts: count[w] || 0, revenue: byWeek[w] || 0 });
    return out;
  }

  // Versão das regras do núcleo. Entra na impressão digital das importações (mapping_sha256):
  // mude sempre que uma alteração puder dar outro resultado para o mesmo arquivo e mapeamento.
  var VERSION = '1.4.0';

  var api = {
    VERSION: VERSION, norm: norm, decode: decode, detectDelimiter: detectDelimiter, parseCSV: parseCSV, parseNumber: parseNumber,
    parseDate: parseDate, weekStart: weekStart, classify: classify, dedupKey: dedupKey, guessColumns: guessColumns, aggregate: aggregate, SAMPLE: SAMPLE,
    guessPostColumns: guessPostColumns, parsePosts: parsePosts, productNames: productNames,
    suggestProduct: suggestProduct, suggestPosts: suggestPosts, SAMPLE_POSTS: SAMPLE_POSTS,
    recomendar: recomendar, relatorio: relatorio, serieSemanal: serieSemanal,
    ANO_MIN: ANO_MIN, ANO_MAX: ANO_MAX, MAX_SEMANAS: MAX_SEMANAS,
    LIMITES: LIMITES, erroTamanho: erroTamanho, erroLinhas: erroLinhas,
    columnMap: columnMap, resumoVendas: resumoVendas,
    normalizeRows: normalizeRows, CHUNK: CHUNK, chunkBoundaries: chunkBoundaries, verifyChunk: verifyChunk,
    hashChain: hashChain, sha256Hex: sha256Hex, decodeChunk: decodeChunk
  };
  // Node: module.exports. Navegador e Deno (módulo ES, onde this é undefined): globalThis.GarddCore.
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GarddCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
