# Modelo de ameaças — Gardd (JpFernandes77/gardd-mvp)

## Visão geral e fronteiras de confiança
O Gardd é um app 100% estático publicado no GitHub Pages (`https://jpfernandes77.github.io/gardd-mvp/`). Não há backend, contas, login, API nem segredos. Toda a lógica roda no navegador: `index.html` (UI, script inline) chama as funções puras de `gardd-core.js` (parser CSV, agregação, sugestão de produto, recomendações). Fronteiras de confiança:
1. **Arquivo CSV → navegador**: o conteúdo de vendas e posts é escolhido pelo usuário e é **não confiável** (o usuário informou: pode ser qualquer arquivo baixado da internet).
2. **Repositório → GitHub Actions → Pages**: o que é publicado vem do `main` via `.github/workflows/static.yml`.
3. **Página → terceiros**: Google Fonts (`fonts.googleapis.com`/`fonts.gstatic.com`), links `mailto:` e links de posts abertos em nova aba.

## Componentes
| Nome | Código | Descrição |
|---|---|---|
| **Core** | `gardd-core.js` | Parser CSV (`parseCSV`, `detectDelimiter`, `decode`), `parseNumber`, `parseDate`, `guessColumns`, `aggregate`, `parsePosts`, `suggestProduct`, `recomendar`, `relatorio`, `serieSemanal`. |
| **UI** | `index.html` (script inline, CSS, SVG) | Importação de arquivos, tabelas, gráfico SVG, relatório impresso, exportação JSON (`gardd-vendas.json`). |
| **Deploy** | `.github/workflows/static.yml`, `.github/workflows/test.yml` | Publicação do repositório inteiro no Pages e testes em CI. |
| **Conteúdo estático** | `assets/`, `exemplos/`, `README.md` | Ícones, CSVs fictícios, documentação. |

## Pontos de entrada e quem os alcança
- Upload de CSV de vendas (Bling/ERP) e de posts — qualquer pessoa que convença a vítima a importar um arquivo (fato do usuário).
- Fragmentos de URL/âncoras (`#vendas`, `#posts`, `#relatorio`) — qualquer visitante; não são usados como dados.
- Push no `main` / execução manual do workflow — apenas mantenedores do repositório; ações de terceiros (`actions/*@vN`) executam no deploy.

## Ativos e sensibilidade
- **Integridade e reputação da página** na origem `jpfernandes77.github.io` (phishing, adulteração).
- **Dados importados**: o usuário informou que são de baixa sensibilidade (protótipo com dados fictícios). Ficam só na memória do navegador; nada é enviado a servidor.
- **Disponibilidade da aba** (travamento por arquivo malicioso) — impacto baixo.
- E-mail de contato no `mailto:` é público por design.

## Perfis de atacante relevantes
- **Autor de CSV malicioso** (fato do usuário: o arquivo pode vir de qualquer lugar da internet): controla cabeçalhos, nomes de produto, links, legendas, tamanho e codificação.
- **Cadeia de suprimentos**: comprometimento de uma GitHub Action referenciada por tag ou do Google Fonts.
- **Visitante anônimo** da página — não tem entradas além do próprio navegador.
O usuário informou que **nada está fora de escopo**: todos os atacantes acima importam.

## Controles existentes
- Renderização via `textContent`, `document.createElement`, `new Option(...)` e `setAttribute` em SVG (`cell`, `table`, `svgEl` em `index.html`); não há `innerHTML`, `eval` nem `document.write`.
- Links de posts só viram `<a>` quando passam em `/^https?:\/\//i` (`renderPosts`), com `target=_blank` e `rel="noopener noreferrer"`.
- `parseNumber`/`parseDate` validam por regex ancorada; linhas inválidas são ignoradas.
- Workflows com `permissions` mínimas (`contents: read`; `pages: write`/`id-token: write` só no deploy).
- Exportação JSON via `Blob` + `JSON.stringify` (sem montagem manual de texto).

## Invariantes de segurança
- **XSS / injeção de DOM (CWE-79)** — Todo dado vindo de CSV é inserido no DOM apenas por `textContent`, `createTextNode`, `new Option(text, value)` ou `setAttribute` em atributos não executáveis. Escape hatches proibidos: `innerHTML`/`outerHTML`/`insertAdjacentHTML`, `href`/`src`/`xlink:href` com valor do usuário sem validar esquema, atributos `on*` e `style` montados com texto do CSV. O padrão seguro é o helper `cell()`/`svgEl()`; o anti-padrão seria concatenar HTML em template string.
- **Esquemas de URL perigosos (CWE-79/CWE-601)** — `p.link` só vira `href` após o teste `^https?://`; `javascript:`, `data:` e `vbscript:` caem em texto puro. Qualquer novo uso de links do CSV deve reutilizar essa verificação.
- **Prototype pollution / chaves especiais (CWE-1321)** — Mapas indexados por texto do CSV (nome de produto em `aggregate().byP`, `productNames().seen`, `recomendar().by`) devem usar `Object.create(null)` ou `Map`. **Lacuna**: hoje usam `{}`; um produto chamado `__proto__` ou `constructor` faz `byP[name]` resolver para `Object.prototype`/funções herdadas, corrompendo os totais e potencialmente gravando `units`/`revenue`/`byWeek` em `Object.prototype`.
- **Esgotamento de recursos / ReDoS (CWE-400, CWE-1333)** — O parser e o casamento por palavras-chave (`words`, `seqIndex`, `suggestProduct`) devem ser lineares no tamanho da entrada; regexes ancoradas e sem quantificadores aninhados. Não há limite de tamanho de arquivo — lacuna de baixa gravidade (afeta só a aba da vítima).
- **Injeção em arquivos exportados (CWE-1236)** — Exportação é JSON via `JSON.stringify`; se for adicionada exportação CSV/planilha, valores iniciados por `= + - @` precisam ser neutralizados.
- **Integridade de recursos de terceiros (CWE-829, CWE-353)** — Fontes externas carregadas sem CSP nem SRI; scripts só locais (`gardd-core.js`). Nenhum `<script>` externo deve ser adicionado sem SRI. Não há Content-Security-Policy (`<meta http-equiv>`) — lacuna.
- **Cadeia de suprimentos do CI/CD (CWE-1357, CWE-494)** — Actions referenciadas por tag móvel (`actions/checkout@v4`, `configure-pages@v5`, `upload-pages-artifact@v3`, `deploy-pages@v5`, `setup-node@v4`), não por SHA — lacuna. `upload-pages-artifact` publica `path: '.'` (repositório inteiro): nada sensível deve ser commitado, pois vira público.
- **Segredos e criptografia** — Não se aplicam: o app não tem segredos, chaves, autenticação nem armazenamento (`localStorage` não é usado). Nenhuma chave de API deve ser adicionada ao cliente.
- Classes não aplicáveis: SQLi, SSRF, CSRF, IDOR, path traversal no servidor, desserialização — não há servidor.

## Fora de escopo / risco aceito
Nada (resposta do usuário: "tudo importa").

## Perguntas em aberto
- A página deve ganhar uma CSP via `<meta>`? (GitHub Pages não permite cabeçalhos HTTP próprios.)
- Há planos de backend, IA (marcação de posts) ou conexão com ERP que mudariam este modelo?
