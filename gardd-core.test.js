// Rodar com: node gardd-core.test.js
const C = require('./gardd-core.js');
let ok = 0, bad = 0;
function t(nome, obtido, esperado) {
  const r = JSON.stringify(obtido) === JSON.stringify(esperado);
  r ? ok++ : bad++;
  if (!r) console.log('FALHOU', nome, JSON.stringify(obtido), 'esperado', JSON.stringify(esperado));
}
t('número com milhar e vírgula', C.parseNumber('R$ 1.234,56'), 1234.56);
t('número com vírgula', C.parseNumber('89,90'), 89.9);
t('número com ponto', C.parseNumber('12.50'), 12.5);
t('número inválido', Number.isNaN(C.parseNumber('abc')), true);
// Números no formato brasileiro
t('milhar sem decimais', C.parseNumber('1.234'), 1234);
t('milhões sem decimais', C.parseNumber('1.234.567'), 1234567);
t('milhões com decimais', C.parseNumber('1.234.567,89'), 1234567.89);
t('vírgula com 3 casas', C.parseNumber('1,234'), 1.234);
t('zero com ponto é decimal', C.parseNumber('0.500'), 0.5);
t('formato americano completo', C.parseNumber('1,234.56'), 1234.56);
t('negativo', C.parseNumber('-5,00'), -5);
t('negativo com R$', C.parseNumber('R$ -1.234,50'), -1234.5);
t('espaço não separável', C.parseNumber('R$\u00a089,90'), 89.9);
t('inteiro', C.parseNumber('42'), 42);
['1.23.4', '1,234,567', '12,34,5', ',5', '5,', '.5', '1.2,3', '1e3', '--5', 'R$', '', ' ', '12a', '1.234,5.6', 'NaN', 'Infinity']
  .forEach(v => t('número inválido: ' + JSON.stringify(v), Number.isNaN(C.parseNumber(v)), true));
t('número nulo', Number.isNaN(C.parseNumber(null)), true);
t('data com hora', C.parseDate('05/11/2026 14:30').toISOString().slice(0, 10), '2026-11-05');
t('data ISO', C.parseDate('2026-11-05').toISOString().slice(0, 10), '2026-11-05');
t('data inválida', C.parseDate('xx'), null);
// Datas
const iso = d => d && d.toISOString().slice(0, 10);
t('31/02 não existe', C.parseDate('31/02/2026'), null);
t('mês 13 não existe', C.parseDate('13/13/2026'), null);
t('dia 0 não existe', C.parseDate('00/01/2026'), null);
t('29/02 em ano bissexto', iso(C.parseDate('29/02/2028')), '2028-02-29');
t('29/02 fora de ano bissexto', C.parseDate('29/02/2026'), null);
t('ISO inexistente', C.parseDate('2026-02-30'), null);
t('ISO mês 00', C.parseDate('2026-00-10'), null);
t('ano mínimo', iso(C.parseDate('01/01/2000')), '2000-01-01');
t('ano máximo', iso(C.parseDate('31/12/2100')), '2100-12-31');
t('antes de 2000', C.parseDate('31/12/1999'), null);
t('depois de 2100', C.parseDate('01/01/2101'), null);
t('ano 1000', C.parseDate('01/01/1000'), null);
t('ano 9999 ISO', C.parseDate('9999-12-31'), null);
t('ano com 5 dígitos', C.parseDate('01/01/20261'), null);
t('ISO com hora', iso(C.parseDate('2026-11-05T14:30:00')), '2026-11-05');
t('data vazia', C.parseDate(''), null);
t('semana começa na segunda (domingo)', C.weekStart(C.parseDate('08/11/2026')), '2026-11-02');
t('semana começa na segunda (segunda)', C.weekStart(C.parseDate('09/11/2026')), '2026-11-09');
t('separador ;', C.detectDelimiter('a;b;c'), ';');
t('separador ,', C.detectDelimiter('a,b,c'), ',');
// Separadores
t('separador tab', C.detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
t('vírgula decimal não engana o ;', C.detectDelimiter('Data;Produto;Valor\n01/11/2026;Camiseta, azul;1,50\n02/11/2026;Boné;2,00'), ';');
t('; dentro de aspas não engana a ,', C.detectDelimiter('Data,Produto,Valor\n01/11/2026,"Kit; 2 peças",10.5\n02/11/2026,"Bola; azul",3'), ',');
t('cabeçalho com aspas e vírgula', C.detectDelimiter('"Valor, total";Data;Produto\n10;01/11/2026;A'), ';');
t('maioria das linhas consistente', C.detectDelimiter('Data,Legenda\n01/11/2026,Oi; tudo bem\n02/11/2026,Olá'), ',');
t('cabeçalho com vírgula e coluna final omitida', C.detectDelimiter('Data;Produto;Valor (R$, total);Obs\n01/11/2026;Bola;10,50\n02/11/2026;Rede;20,00'), ';');
t('cabeçalho sozinho', C.detectDelimiter('Data,Produto,Valor'), ',');
t('texto sem separador usa ;', C.detectDelimiter('só uma coluna'), ';');
t('texto vazio usa ;', C.detectDelimiter(''), ';');
t('BOM no início', C.detectDelimiter('\uFEFFa,b\n1,2'), ',');
t('aspas e quebra de linha', C.parseCSV('a;b\n"x;y";"z ""q"""\r\n1;2', ';'), [['a', 'b'], ['x;y', 'z "q"'], ['1', '2']]);
t('Windows-1252', C.decode(Buffer.from('Descrição;Qtd\nCamiseta Pé;1\n', 'latin1')).split('\n')[1], 'Camiseta Pé;1');
const rows = C.parseCSV(C.SAMPLE, C.detectDelimiter(C.SAMPLE)), m = C.guessColumns(rows.shift());
t('colunas sugeridas', [m.date, m.product, m.qty, m.value, m.unitPrice], [0, 1, 2, 3, true]);
// Cabeçalhos
const G = h => { const g = C.guessColumns(h); return [g.date, g.product, g.qty, g.value]; };
t('data exata vence data de entrega', C.guessColumns(['Data de entrega', 'Data', 'Produto', 'Valor']).date, 1);
t('produto exato vence descrição do frete', C.guessColumns(['Descrição do frete', 'Produto', 'Valor']).product, 1);
t('nome do cliente não é produto', C.guessColumns(['Data', 'Nome do cliente', 'Item', 'Valor']).product, 2);
t('valor do frete não é valor', C.guessColumns(['Data', 'Produto', 'Valor do frete', 'Valor']).value, 3);
t('valor total vence valor unitário', C.guessColumns(['Data', 'Produto', 'Valor unitário', 'Valor total']).value, 3);
t('sem alternativa, ainda sugere', C.guessColumns(['Data de entrega', 'Nome do cliente', 'Valor']).date, 0);
t('mesma coluna não serve a dois campos', new Set(G(['Data', 'Produto', 'Quantidade', 'Total'])).size, 4);
t('SKU sozinho vira produto', C.guessColumns(['SKU', 'Data', 'Valor']).product, 0);
t('cabeçalho com acento e pontuação', G(['Emissão', 'Descrição', 'Qtd.', 'Preço']), [0, 1, 2, 3]);
t('nada reconhecido', G(['x', 'y']), [-1, -1, -1, -1]);
const gb = C.guessColumns(['Número do pedido', 'Data', 'Código (SKU)', 'Descrição', 'Quantidade', 'Valor unitário', 'Valor total']);
t('exportação do Bling', [gb.order, gb.date, gb.sku, gb.product, gb.qty, gb.value, gb.unitPrice], [0, 1, 2, 3, 4, 6, false]);
t('data do pedido não é número do pedido', C.guessColumns(['Data do pedido', 'Produto', 'Valor']).order, -1);
t('valor total do item vence valor', C.guessColumns(['Data', 'Produto', 'Quantidade', 'Valor', 'Valor total do item']).value, 4);
t('descrição do produto vence SKU', [C.guessColumns(['Data', 'SKU', 'Descrição do produto', 'Valor']).product, C.guessColumns(['Data', 'SKU', 'Descrição do produto', 'Valor']).sku], [2, 1]);
t('total de itens não é valor', C.guessColumns(['Data', 'Produto', 'Valor', 'Total de itens']).value, 2);
t('total de itens fica para correção manual da quantidade', C.guessColumns(['Data', 'Produto', 'Valor', 'Total de itens']).qty, -1);
t('tipo de pedido não é número do pedido', C.guessColumns(['Data', 'Produto', 'Valor', 'Tipo de pedido']).order, -1);
t('status do pagamento não é situação', C.guessColumns(['Data', 'Produto', 'Valor', 'Status do pagamento']).status, -1);
t('situação do pedido é situação', C.guessColumns(['Data', 'Produto', 'Valor', 'Status do pagamento', 'Situação do pedido']).status, 4);
t('posts: legenda exata', C.guessPostColumns(['Data', 'Texto alternativo', 'Legenda']).caption, 2);
const a = C.aggregate(rows, m, m.unitPrice);
t('linhas usadas', [a.used, a.skipped], [14, 0]);
t('produto campeão', a.products[0].name, 'Produto C');
t('receita do campeão', a.products[0].revenue, 249 * 10);
t('semanas', a.weeks.map(w => w.week), ['2026-11-02', '2026-11-09', '2026-11-16']);
t('participações somam 1', Math.round(a.products.reduce((s, p) => s + p.share, 0) * 1000) / 1000, 1);
t('período', [a.from, a.to], ['2026-11-02', '2026-11-19']);
const b = C.aggregate([['', 'x', '1', '10'], ['01/11/2026', 'P', '1', '1,5']], { date: 0, product: 1, qty: 2, value: 3 }, false);
t('ignora linhas incompletas', [b.used, b.skipped], [1, 1]);
// Devoluções e cancelamentos
const M5 = { date: 0, product: 1, qty: 2, value: 3, status: 4 };
t('classifica venda', C.classify('', 1, 10), 'venda');
t('classifica negativo como devolução', [C.classify('', -1, 10), C.classify('', 1, -10)], ['devolucao', 'devolucao']);
t('classifica pela situação', [C.classify('Cancelado', 1, 10), C.classify('Devolvido', 1, 10), C.classify('Estornado', 1, 10), C.classify('Atendido', 1, 10)],
  ['cancelamento', 'devolucao', 'devolucao', 'venda']);
const dv = C.aggregate([['01/11/2026', 'P', '2', '100'], ['02/11/2026', 'P', '-1', '-50']], { date: 0, product: 1, qty: 2, value: 3 }, false);
t('devolução negativa entra líquida (como antes)', [dv.used, dv.total, dv.products[0].units], [2, 50, 1]);
t('devolução é contada', dv.returns, { rows: 1, units: 1, revenue: 50 });
const dvu = C.aggregate([['01/11/2026', 'P', '2', '50'], ['02/11/2026', 'P', '-1', '-50']], { date: 0, product: 1, qty: 2, value: 3 }, true);
t('devolução com preço unitário não vira receita positiva', [dvu.total, dvu.products[0].units, dvu.returns.revenue], [50, 1, 50]);
const st = C.aggregate([['01/11/2026', 'P', '2', '100', 'Atendido'], ['02/11/2026', 'P', '1', '50', 'Cancelado'], ['03/11/2026', 'P', '1', '30', 'Devolvido']], M5, false);
t('cancelado fica fora do total', [st.used, st.total, st.canceled], [2, 70, { rows: 1, revenue: 50 }]);
t('devolvido pela situação subtrai', [st.products[0].units, st.returns], [1, { rows: 1, units: 1, revenue: 30 }]);
t('sem situação mapeada nada muda', C.aggregate([['01/11/2026', 'P', '1', '50', 'Cancelado']], { date: 0, product: 1, qty: 2, value: 3 }, false).total, 50);
t('sem devoluções: contadores zerados', [a.returns, a.canceled], [{ rows: 0, units: 0, revenue: 0 }, { rows: 0, revenue: 0 }]);
t('coluna de situação sugerida', C.guessColumns(['Data', 'Produto', 'Valor', 'Situação']).status, 3);
// Deduplicação
const MD = { order: 0, date: 1, sku: 2, product: 3, qty: 4, value: 5 };
const linha = (o, d, sku, n, q, v) => [o, d, sku, n, q, v];
t('chave com pedido e SKU', C.dedupKey(linha('48211', '26/10/2026', 'BOL-003', 'Bolinha', '3', '119,70'), MD), '48211|bol-003|2026-10-26|3|119.7|venda');
t('chave sem SKU usa o nome', C.dedupKey(linha('1', '26/10/2026', '', 'Bolinha Ç', '1', '10'), MD), '1|bolinha c|2026-10-26|1|10|venda');
t('sem pedido não há chave', C.dedupKey(linha('', '26/10/2026', 'X', 'Y', '1', '10'), MD), null);
t('sem coluna de pedido não há chave', C.dedupKey(linha('1', '26/10/2026', 'X', 'Y', '1', '10'), { date: 1, product: 3, qty: 4, value: 5 }), null);
const dup = [linha('1', '01/11/2026', 'A1', 'A', '1', '10'), linha('1', '01/11/2026', 'A1', 'A', '1', '10'), linha('1', '01/11/2026', 'B1', 'B', '1', '10'), linha('2', '01/11/2026', 'A1', 'A', '1', '10')];
const dd = C.aggregate(dup, MD, false);
t('linha repetida do mesmo pedido conta uma vez', [dd.used, dd.duplicates, dd.total], [3, 1, 30]);
t('produto guarda o SKU', dd.products.map(p => [p.name, p.sku]), [['A', 'A1'], ['B', 'B1']]);
const semPedido = C.aggregate(dup.map(r => ['', ...r.slice(1)]), MD, false);
t('sem número de pedido, compras idênticas são mantidas', [semPedido.used, semPedido.duplicates, semPedido.total], [4, 0, 40]);
t('sem mapear pedido, nada é deduplicado', C.aggregate(dup, { date: 1, product: 3, qty: 4, value: 5 }, false).used, 4);
t('exemplo sem pedido: zero duplicadas', a.duplicates, 0);
// Limites
t('arquivo dentro do limite', C.erroTamanho(C.LIMITES.bytes), null);
t('arquivo grande demais', C.erroTamanho(C.LIMITES.bytes + 1), 'O arquivo tem 10,1 MB e o limite é 10,0 MB. Exporte um período menor.');
t('arquivo de 25 MB', C.erroTamanho(25 * 1024 * 1024), 'O arquivo tem 25,0 MB e o limite é 10,0 MB. Exporte um período menor.');
t('linhas dentro do limite', C.erroLinhas(C.LIMITES.linhas, C.LIMITES.linhas, 'linhas'), null);
t('linhas demais', C.erroLinhas(123456, C.LIMITES.linhas, 'linhas'), 'O arquivo tem 123.456 linhas e o limite é 100.000. Exporte um período menor.');
t('posts demais', C.erroLinhas(5001, C.LIMITES.posts, 'posts'), 'O arquivo tem 5.001 posts e o limite é 5.000. Exporte um período menor.');
t('limites definidos', C.LIMITES, { bytes: 10485760, linhas: 100000, posts: 5000 });
// Nomes perigosos como chave
const perigo = C.aggregate([['01/11/2026', '__proto__', '1', '10'], ['02/11/2026', 'constructor', '2', '5'], ['03/11/2026', 'toString', '1', '1'],
  ['04/11/2026', 'hasOwnProperty', '1', '1'], ['04/11/2026', '__proto__', '1', '10']], { date: 0, product: 1, qty: 2, value: 3 }, false);
t('__proto__ e constructor viram produtos', perigo.products.map(p => [p.name, p.units, p.revenue]),
  [['__proto__', 2, 20], ['constructor', 2, 5], ['toString', 1, 1], ['hasOwnProperty', 1, 1]]);
t('Object.prototype não é poluído', [({}).units, ({}).revenue, ({}).byWeek, typeof ({}).toString], [undefined, undefined, undefined, 'function']);
t('total com nomes perigosos', [perigo.used, perigo.total], [5, 27]);
t('productNames com __proto__', C.productNames([['__proto__'], ['constructor'], ['__proto__'], ['A']], 0), ['__proto__', 'A', 'constructor']);
const recP = C.recomendar(perigo.products, [1, 2, 3, 4, 5].map(() => ({ product: '__proto__' })).concat([{ product: 'constructor' }, { product: 'valueOf' }]));
t('recomendar com __proto__', recP.map(r => [r.name, r.posts]).sort(), [['__proto__', 5], ['constructor', 1], ['hasOwnProperty', 0], ['toString', 0], ['valueOf', 1]]);
t('sugestão com produto constructor', C.suggestProduct('novo constructor chegou', ['constructor', 'Bola']), { product: 'constructor', confidence: 'alta' });
t('palavra constructor pesa como as outras', C.suggestProduct('o constructor azul', ['Kit constructor verde', 'Bola azul grande']), { product: null, confidence: 'nenhuma' });
t('semanal com __proto__', C.serieSemanal(perigo, [{ date: '2026-11-02', product: '__proto__' }], '__proto__'), [{ week: '2026-10-26', posts: 0, revenue: 10 }, { week: '2026-11-02', posts: 1, revenue: 10 }]);
t('Object.prototype segue limpo', Object.keys(Object.prototype), []);
// Posts
const pp = C.parsePosts(C.SAMPLE_POSTS);
t('posts de exemplo lidos', [pp.posts.length, pp.skipped], [18, 0]);
t('campos do post', pp.posts[0], { date: '2026-11-02', platform: 'Instagram', link: 'https://example.com/instagram/01', caption: 'Chegou o Produto E! Corre pra ver as cores.' });
t('legenda entre aspas com vírgula', pp.posts[8].caption, 'Produto E combina com tudo, até com o Produto A');
t('posts sem cabeçalho', C.parsePosts('05/11/2026;TikTok;https://example.com/x;Oi').posts[0].caption, 'Oi');
t('legenda com ; sem aspas', C.parsePosts('Data;Plataforma;Link;Legenda\n05/11/2026;TikTok;;a; b').posts[0].caption, 'a; b');
t('cabeçalho em outra ordem', C.parsePosts('Legenda,Data,Rede\nOlá,2026-11-05,Instagram').posts[0], { date: '2026-11-05', platform: 'Instagram', link: '', caption: 'Olá' });
t('ignora post sem data', C.parsePosts('Data;Plataforma;Link;Legenda\nontem;TikTok;;Oi\n01/11/2026;TikTok;;Oi').skipped, 1);
const prods = C.productNames(rows, m.product);
t('produtos da planilha', prods, ['Produto A', 'Produto B', 'Produto C', 'Produto D', 'Produto E']);
const S = (cap, list) => C.suggestProduct(cap, list || prods);
t('nome completo: alta', S('Review do Produto C'), { product: 'Produto C', confidence: 'alta' });
t('ignora maiúsculas', S('PRODUTO B com frete grátis'), { product: 'Produto B', confidence: 'alta' });
t('hashtag', S('#ProdutoE em promoção'), { product: 'Produto E', confidence: 'alta' });
t('letra solta não conta como produto', S('o produto ama sol'), { product: null, confidence: 'nenhuma' });
t('dois produtos: média no primeiro', S('Produto E combina com o Produto A'), { product: 'Produto E', confidence: 'media' });
t('sem menção: nenhuma', S('Bastidores da loja'), { product: null, confidence: 'nenhuma' });
t('sem produtos: nenhuma', S('Produto A', []), { product: null, confidence: 'nenhuma' });
const cat = ['Camiseta Básica Preta', 'Camiseta Básica', 'Calça de Linho', 'Boné Aba Reta', 'Tênis Runner'];
t('ignora acentos', S('Nova calca de linho', cat), { product: 'Calça de Linho', confidence: 'alta' });
t('palavras fora de ordem', S('linho na calça, perfeito', cat), { product: 'Calça de Linho', confidence: 'alta' });
t('plural', S('CAMISETAS BASICAS PRETAS chegaram', cat), { product: 'Camiseta Básica Preta', confidence: 'alta' });
t('prefere o nome mais longo', S('camiseta basica preta', cat), { product: 'Camiseta Básica Preta', confidence: 'alta' });
t('nome curto', S('Look com camiseta básica branca', cat), { product: 'Camiseta Básica', confidence: 'alta' });
t('parte do nome: média', S('tenis pra correr', cat), { product: 'Tênis Runner', confidence: 'media' });
t('parte do nome empatada: nenhuma', S('camiseta nova', cat), { product: null, confidence: 'nenhuma' });
const count = {};
C.suggestPosts(pp.posts, prods).forEach(p => { const k = p.product || '(nenhum)'; count[k] = (count[k] || 0) + 1; });
t('exemplo: posts por produto', count, { 'Produto E': 6, 'Produto A': 3, 'Produto B': 4, '(nenhum)': 1, 'Produto D': 3, 'Produto C': 1 });

// Recomendações
const sug = C.suggestPosts(pp.posts, prods);
const rec = C.recomendar(a.products, sug);
const acao = {}; rec.slice().sort((x, y) => x.name < y.name ? -1 : 1).forEach(r => { acao[r.name] = r.action; });
t('exemplo: recomendações', acao, { 'Produto A': 'manter', 'Produto B': 'podar', 'Produto C': 'regar', 'Produto D': 'manter', 'Produto E': 'podar' });
t('ordenado por |diferença|', rec.map(r => r.name), ['Produto C', 'Produto E', 'Produto B', 'Produto D', 'Produto A']);
t('ignora posts sem produto', rec.reduce((s, r) => s + r.posts, 0), 17);
t('texto do Regar', rec[0].text, 'Regar: 6% dos posts, 68% das vendas. Grave mais sobre ele.');
t('texto do Podar', rec[1].text, 'Podar: 35% dos posts, 2% das vendas. Troque por outro produto.');
t('texto do Manter', rec[4].text, 'Manter: 18% dos posts, 10% das vendas. Conteúdo e venda equilibrados.');
const P = (n, r) => ({ name: n, revenue: r });
const posts = (spec) => Object.entries(spec).flatMap(([n, k]) => Array(k).fill({ product: n }));
const r2 = C.recomendar([P('X', 60), P('Y', 40)], posts({ X: 5, Y: 5 }).concat([{ product: 'X', generic: true }, { product: null }]));
t('limiar +0,10 é Regar e -0,10 é Podar', r2.map(r => [r.name, r.action]), [['X', 'regar'], ['Y', 'podar']]);
t('partes', [r2[0].postShare, r2[0].salesShare], [0.5, 0.6]);
t('perto do limiar é Manter', C.recomendar([P('X', 59), P('Y', 41)], posts({ X: 5, Y: 5 })).map(r => r.action), ['manter', 'manter']);
t('menos de 5 posts: dados insuficientes', C.recomendar([P('X', 90), P('Y', 10)], posts({ X: 1, Y: 3 })).map(r => r.action), ['insuficiente', 'insuficiente']);
const r3 = C.recomendar([P('X', 100)], posts({ X: 3, Z: 3 }));
t('produto sem vendas: dados insuficientes', r3.map(r => [r.name, r.action]), [['X', 'regar'], ['Z', 'insuficiente']]);
t('texto de dados insuficientes', r3[1].text, 'Dados insuficientes: produto sem vendas no período.');
t('sem dados', C.recomendar([], []), []);

// Relatório
const rel = C.relatorio(a, sug.map(p => ({ product: p.product })));
t('relatório completo', [rel.faltando, rel.from, rel.to, rel.total, rel.posts, rel.postsComProduto, rel.recomendacoes.length],
  [[], '2026-11-02', '2026-11-19', a.total, 18, 17, 5]);
t('relatório: genéricos não contam', C.relatorio(a, [{ product: 'Produto A', generic: true }, { product: 'Produto B' }]).postsComProduto, 1);
t('relatório sem vendas', C.relatorio(null, sug).faltando, ['vendas']);
t('relatório sem posts', C.relatorio(a, []).faltando, ['posts']);
t('relatório vazio', [C.relatorio(null, null).faltando, C.relatorio(null, null).recomendacoes], [['vendas', 'posts'], []]);
t('relatório com vendas inválidas', C.relatorio(C.aggregate([], m, false), sug).faltando, ['vendas']);

// Série semanal
const ps = sug.map(p => ({ date: p.date, product: p.product }));
t('semanal: Produto C', C.serieSemanal(a, ps, 'Produto C'),
  [{ week: '2026-11-02', posts: 0, revenue: 747 }, { week: '2026-11-09', posts: 1, revenue: 1245 }, { week: '2026-11-16', posts: 0, revenue: 498 }]);
t('semanal: Produto E', C.serieSemanal(a, ps, 'Produto E').map(w => [w.posts, w.revenue]), [[3, 39.9], [2, 39.9], [1, 0]]);
t('semanal: soma posts e receita', ['Produto A', 'Produto B', 'Produto C', 'Produto D', 'Produto E'].map(n => {
  const s = C.serieSemanal(a, ps, n); return [s.reduce((x, w) => x + w.posts, 0), Math.round(s.reduce((x, w) => x + w.revenue, 0) * 100) / 100];
}), [[3, 359.6], [4, 389.7], [1, 2490], [3, 318], [6, 79.8]]);
t('semanal: domingo conta na semana anterior', C.serieSemanal(null, [{ date: '2026-11-08', product: 'X' }], 'X'), [{ week: '2026-11-02', posts: 1, revenue: 0 }]);
t('semanal: preenche semanas vazias', C.serieSemanal(null, [{ date: '2026-11-02', product: 'X' }, { date: '2026-11-25', product: 'Y' }], 'X').map(w => [w.week, w.posts]),
  [['2026-11-02', 1], ['2026-11-09', 0], ['2026-11-16', 0], ['2026-11-23', 0]]);
t('semanal: ignora genéricos e sem produto', C.serieSemanal(null, [{ date: '2026-11-02', product: 'X', generic: true }, { date: '2026-11-03', product: null }, { date: 'xx', product: 'X' }], 'X'),
  [{ week: '2026-11-02', posts: 0, revenue: 0 }]);
t('semanal: produto sem vendas', C.serieSemanal(a, ps, 'Produto Z').map(w => w.revenue), [0, 0, 0]);
t('semanal: intervalo máximo tem teto', C.serieSemanal(null, [{ date: '2000-01-03', product: 'X' }, { date: '2100-12-31', product: 'X' }], 'X').length <= C.MAX_SEMANAS, true);
t('semanal: intervalo máximo cobre o fim', C.serieSemanal(null, [{ date: '2000-01-03', product: 'X' }, { date: '2100-12-31', product: 'X' }], 'X').slice(-1)[0], { week: '2100-12-27', posts: 1, revenue: 0 });
t('semanal: datas fora da faixa são ignoradas', C.serieSemanal(null, [{ date: '1000-01-01', product: 'X' }, { date: '9999-12-31', product: 'X' }, { date: '2026-11-02', product: 'X' }], 'X'), [{ week: '2026-11-02', posts: 1, revenue: 0 }]);
t('semanal: semana inválida nas vendas', C.serieSemanal({ weeks: [{ week: 'xx' }], products: [] }, [], 'X'), []);
t('agregação ignora datas inexistentes', C.aggregate([['31/02/2026', 'P', '1', '10'], ['01/01/1500', 'P', '1', '10'], ['01/03/2026', 'P', '1', '10']], { date: 0, product: 1, qty: 2, value: 3 }, false).skipped, 2);
t('semanal: sem dados', C.serieSemanal(null, [], 'X'), []);

// Mapeamento do importador (Etapa 0.1)
t('columnMap converte os seletores', C.columnMap({ date: '1', product: '3', qty: '4', value: '6', sku: '2', order: '0', status: '7' }),
  { date: 1, product: 3, qty: 4, value: 6, sku: 2, order: 0, status: 7 });
t('columnMap: opcional sem coluna', C.columnMap({ date: '0', product: '1', qty: '-1', value: '2', sku: '-1' }),
  { date: 0, product: 1, qty: -1, value: 2, sku: -1, order: -1, status: -1 });
t('columnMap: valores inválidos', C.columnMap({ date: 'x', product: '', qty: '1.5', value: '__proto__', sku: null, order: ' 3 ' }),
  { date: -1, product: -1, qty: -1, value: -1, sku: -1, order: 3, status: -1 });
t('columnMap: vazio', C.columnMap(), { date: -1, product: -1, qty: -1, value: -1, sku: -1, order: -1, status: -1 });
t('dedup: pedido "-" não é válido', C.dedupKey(['-', '01/11/2026', 'A1', 'A', '1', '10'], MD), null);
t('dedup: pedido "0000" não é válido', C.dedupKey(['0000', '01/11/2026', 'A1', 'A', '1', '10'], MD), null);
t('dedup: pedido com letras é válido', C.dedupKey(['PED-7', '01/11/2026', 'A1', 'A', '1', '10'], MD), 'PED-7|a1|2026-11-01|1|10|venda');
t('dedup: pedidos inválidos mantêm compras idênticas', C.aggregate([['-', '01/11/2026', 'A1', 'A', '1', '10'], ['-', '01/11/2026', 'A1', 'A', '1', '10'], ['0', '01/11/2026', 'A1', 'A', '1', '10'], ['0', '01/11/2026', 'A1', 'A', '1', '10']], MD, false).used, 4);

const MDS = Object.assign({ status: 6 }, MD);
const vd = C.aggregate([['9', '01/11/2026', 'A1', 'A', '1', '10', 'Atendido'], ['9', '01/11/2026', 'A1', 'A', '1', '10', 'Devolvido'], ['9', '01/11/2026', 'A1', 'A', '1', '10', 'Atendido']], MDS, false);
t('dedup: devolução no mesmo pedido não é cópia da venda', [vd.used, vd.duplicates, vd.returns.rows, vd.total], [2, 1, 1, 0]);
const semSku = C.aggregate([['9', '01/11/2026', '-', 'A', '1', '10'], ['9', '01/11/2026', '-', 'B', '1', '10'], ['9', '01/11/2026', '', 'B', '1', '10']], MD, false);
t('dedup: SKU "-" usa o nome do produto', [semSku.used, semSku.duplicates, semSku.products.map(p => p.sku)], [2, 1, [undefined, undefined]]);
const CSV01 = [
  'Pedido;Data;SKU;Produto;Qtd;Valor total;Situação',
  '1001;03/11/2026;CAM-01;Camiseta Lisa;2;100,00;Atendido',
  '1001;03/11/2026;CAM-01;Camiseta Lisa;2;100,00;Atendido',
  '1002;04/11/2026;BON-02;Boné Aba Reta;1;50,00;Cancelado',
  '1003;05/11/2026;CAM-01;Camiseta Lisa;1;50,00;Devolvido',
  '1004;06/11/2026;MEI-03;Meia Esportiva;3;30,00;Em aberto',
  ';06/11/2026;MEI-03;Meia Esportiva;1;10,00;Atendido',
  ';06/11/2026;MEI-03;Meia Esportiva;1;10,00;Atendido',
  '1005;31/02/2026;MEI-03;Meia Esportiva;1;10,00;Atendido'
].join('\n');
const r01 = C.parseCSV(CSV01, C.detectDelimiter(CSV01)), h01 = r01.shift(), g01 = C.guessColumns(h01);
t('0.1: sugestões incluem sku, pedido e situação', [g01.order, g01.date, g01.sku, g01.product, g01.qty, g01.value, g01.status], [0, 1, 2, 3, 4, 5, 6]);
const m01 = C.columnMap({ date: g01.date, product: g01.product, qty: g01.qty, value: g01.value, sku: g01.sku, order: g01.order, status: g01.status });
const a01 = C.aggregate(r01, m01, g01.unitPrice);
t('0.1: contadores', [a01.used, a01.skipped, a01.duplicates, a01.returns.rows, a01.canceled.rows], [5, 1, 1, 1, 1]);
t('0.1: total líquido', a01.total, 100 - 50 + 30 + 10 + 10);
t('0.1: devolução e cancelamento', [a01.returns, a01.canceled], [{ rows: 1, units: 1, revenue: 50 }, { rows: 1, revenue: 50 }]);
t('0.1: produtos seguem agrupados por nome', a01.products.map(p => [p.name, p.sku, p.units]), [['Camiseta Lisa', 'CAM-01', 1], ['Meia Esportiva', 'MEI-03', 5]]);
t('0.1: resumo completo', C.resumoVendas(a01),
  '5 linhas importadas, 1 ignorada (dados incompletos), 1 devolução (R$\u00a050,00 descontados), 1 cancelamento (R$\u00a050,00 fora do total) e 1 linha repetida (ignoradas), de 03/11/2026 a 06/11/2026. Total: R$\u00a0100,00.');
const corrigido = C.aggregate(r01, Object.assign({}, m01, { order: -1, status: -1 }), false);
t('0.1: correção manual sem pedido nem situação', [corrigido.used, corrigido.duplicates, corrigido.canceled.rows, corrigido.returns.rows, corrigido.total], [7, 0, 0, 0, 350]);
const mesmoNome = C.aggregate([['1', '01/11/2026', 'X-1', 'Kit', '1', '10'], ['2', '01/11/2026', 'X-2', 'Kit', '1', '20']], MD, false);
t('0.1: SKUs diferentes com o mesmo nome continuam juntos', [mesmoNome.products.length, mesmoNome.products[0].revenue, mesmoNome.products[0].sku], [1, 30, 'X-1']);

const amostra = C.parseCSV(C.SAMPLE, C.detectDelimiter(C.SAMPLE)), hA = amostra.shift(), gA = C.guessColumns(hA);
t('0.1: demonstração não tem sku, pedido nem situação', [gA.sku, gA.order, gA.status], [-1, -1, -1]);
const aA = C.aggregate(amostra, C.columnMap(gA), gA.unitPrice);
t('0.1: demonstração com o mapeamento completo', [aA.used, aA.duplicates, Math.round(aA.total * 100) / 100], [14, 0, 3637.1]);
t('0.1: resumo da demonstração', C.resumoVendas(aA),
  '14 linhas importadas, 0 ignoradas (dados incompletos), 0 devoluções, 0 cancelamentos e 0 linhas repetidas, de 02/11/2026 a 19/11/2026. Total: R$\u00a03.637,10.');
const antigo = 'data,produto,valor\n01/11/2026,Bola,10.50\n01/11/2026,Bola,10.50';
const rO = C.parseCSV(antigo, C.detectDelimiter(antigo)), gO = C.guessColumns(rO.shift());
t('0.1: CSV antigo sem colunas novas', (x => [x.used, x.total, x.duplicates])(C.aggregate(rO, C.columnMap(gO), gO.unitPrice)), [2, 21, 0]);

// CSVs de demonstração (exemplos/)
const fs = require('fs'), path = require('path');
const ler = f => C.decode(fs.readFileSync(path.join(__dirname, 'exemplos', f)));
const vt = ler('vendas-teste.csv'), pt = ler('posts-teste.csv');
t('exemplo vendas: separador', C.detectDelimiter(vt), ';');
const vr = C.parseCSV(vt, ';'), vh = vr.shift(), vg = C.guessColumns(vh);
const vm = { date: vg.date, product: vg.product, qty: vg.qty, value: vg.value };
const va = C.aggregate(vr, vm, vg.unitPrice);
t('exemplo vendas: 88 importadas, 2 ignoradas', [va.used, va.skipped], [88, 2]);
t('exemplo vendas: total R$ 26.986,30', Math.round(va.total * 100) / 100, 26986.3);
t('exemplo vendas: sem devoluções nem duplicadas', [va.returns.rows, va.canceled.rows, va.duplicates], [0, 0, 0]);
t('exemplo vendas: mapeamento completo do importador', (b => [b.used, b.skipped, Math.round(b.total * 100) / 100, b.duplicates, b.returns.rows, b.canceled.rows])(C.aggregate(vr, C.columnMap(vg), vg.unitPrice)), [88, 2, 26986.3, 0, 0, 0]);
t('exemplo vendas: com pedido e SKU, mesmo resultado', (b => [b.used, Math.round(b.total * 100) / 100, b.duplicates])(C.aggregate(vr, vg, vg.unitPrice)), [88, 26986.3, 0]);
const vn = C.productNames(vr, vm.product);
t('exemplo vendas: 6 produtos', vn.length, 6);
const vp = C.parsePosts(pt);
t('exemplo posts: separador', C.detectDelimiter(pt), ';');
t('exemplo posts: 30 lidos, 1 sem data ignorado', [vp.posts.length, vp.skipped], [30, 1]);
const vs = C.suggestPosts(vp.posts, vn).map(p => ({ date: p.date, product: p.product, generic: /raquete ou borracha/i.test(p.caption) }));
const vrel = C.relatorio(va, vs);
t('exemplo: 26 posts com produto', vrel.postsComProduto, 26);
const vac = {}; vrel.recomendacoes.forEach(r => { vac[r.name] = r.action; });
t('exemplo: Raquete Pro Carbono é regar', vac['Raquete Pro Carbono'], 'regar');
t('exemplo: Bolinha 3 Estrelas é podar', vac['Bolinha 3 Estrelas'], 'podar');
t('exemplo: série semanal da raquete soma a receita', Math.round(C.serieSemanal(va, vs, 'Raquete Pro Carbono').reduce((x, w) => x + w.revenue, 0) * 100) / 100,
  Math.round(va.products.filter(p => p.name === 'Raquete Pro Carbono')[0].revenue * 100) / 100);

// Etapa 1.3: normalizeRows, blocos, hash encadeado e codificação (suíte comum a Node, Deno e navegador)
const B = require('./tests/blocos.js');
B.rodar(t, require('./tests/vetores-blocos.json'), f => Promise.resolve(new Uint8Array(fs.readFileSync(path.join(__dirname, f)))))
  .then(() => { console.log(ok + ' ok, ' + bad + ' falhas'); process.exit(bad ? 1 : 0); },
    e => { console.log('ERRO', e); process.exit(1); });
