# Gardd

[![Testes](https://github.com/JpFernandes77/gardd-mvp/actions/workflows/test.yml/badge.svg)](https://github.com/JpFernandes77/gardd-mvp/actions/workflows/test.yml)

**Plante conteúdo. Colha vendas.**

> **🇬🇧 English summary.** Gardd tells small online retailers **which products deserve more social media content**. It cross-references posts (Instagram/TikTok) with sales exported from the store's ERP, then recommends, per product, to **water** (more content), **keep** or **prune**. Built solo for **Hack Brasil 2026**.
>
> **Engineering highlights:** a pure, deterministic JavaScript core with **220+ automated tests** run in CI (Node and Deno). The CSV parser treats input as untrusted and handles Brazilian number and date formats and Windows encodings. A **Supabase backend in progress** has PostgreSQL migrations, row-level security, `SECURITY DEFINER` functions with a fixed `search_path`, pgTAP tests and an Edge Function for chunked, SHA-256-verified sales imports. A written **threat model** is in [`SECURITY_MODEL.md`](SECURITY_MODEL.md).
>
> **Live demo:** https://jpfernandes77.github.io/gardd-mvp/ · **Video:** https://youtu.be/_eM__FgIqg0

O Gardd cruza os posts que o lojista publica com as vendas de cada produto e mostra, com uma regra simples e transparente, quais produtos merecem mais conteúdo (regar), quais já têm excesso (podar) e quais estão equilibrados (manter).

- **Página do projeto e demonstração:** (https://jpfernandes77.github.io/gardd-mvp/)
- **Vídeo de apresentação**: (https://youtu.be/_eM__FgIqg0)
- **Protótipo do onboarding (dados fictícios):** (https://jpfernandes77.github.io/gardd-mvp/prototipo/). O arquivo escolhido é lido só no navegador.
- **Trilha:** Logística & automação

## O problema

Todo lojista que produz conteúdo para Instagram e TikTok faz a mesma pergunta: qual desses posts realmente vende? O ERP conhece as vendas, as redes conhecem os posts, e nenhum dos dois conhece o outro. Hoje o cruzamento é feito na mão, em planilhas, quando é feito. Lojas grandes têm analista para isso. O lojista pequeno não tem.

## A solução

O lojista importa o CSV de pedidos exportado do ERP e a lista de posts. O Gardd reconhece as colunas, sugere de qual produto cada post fala, compara a parte do conteúdo com a parte das vendas de cada produto e entrega uma decisão, não um painel:

- **Regar:** produto que vende muito e aparece pouco. Grave mais sobre ele.
- **Manter:** conteúdo e venda equilibrados.
- **Podar:** muito conteúdo e pouca venda. Troque por outro produto.

O relatório mostra associação entre conteúdo e venda, não prova de causa. Ele pode ser impresso ou salvo em PDF.

## Demonstração

**Forma rápida.** Abra a página do projeto, vá até **Teste o importador de vendas** e clique em **Ver demonstração completa**. O relatório aparece pronto, com dados fictícios.

**Com arquivos.** A pasta [`exemplos/`](exemplos/) tem dois CSVs fictícios de uma loja imaginária de tênis de mesa:

1. Em **Teste o importador de vendas**, escolha `exemplos/vendas-teste.csv` e clique em **Importar**. Resultado esperado: 88 linhas importadas, 2 ignoradas (de propósito, por dados incompletos) e total de R$ 26.986,30.
2. Na seção **Posts**, escolha `exemplos/posts-teste.csv` e clique em **Sugerir produtos**. Troque a legenda "Qual produto você mais usa: raquete ou borracha?" para **genérico**.
3. No **Relatório**, a Raquete Pro Carbono aparece como **regar** e a Bolinha 3 Estrelas como **podar**.

Para usar um arquivo seu, exporte os pedidos do ERP em CSV, escolha o arquivo e confira as colunas sugeridas.

## Como a recomendação é calculada

Para cada produto, o Gardd calcula duas fatias:

- **parte dos posts** = posts do produto ÷ total de posts com produto (os genéricos ficam de fora)
- **parte das vendas** = receita do produto ÷ receita total

A diferença entre elas define o resultado: **+10 pontos ou mais = regar**, **−10 pontos ou menos = podar**, o resto é **manter**. Com menos de 5 posts com produto, o resultado é "dados insuficientes".

Exemplo com os dados de teste: a Raquete Pro Carbono tem 3 dos 26 posts com produto (cerca de 12%) e 39% da receita, uma diferença de cerca de +27 pontos: regar. A Bolinha 3 Estrelas tem 8 posts (cerca de 31%) e 4% da receita: podar. A regra é determinística: os mesmos dados dão sempre o mesmo resultado, e o limite de 10 pontos é uma escolha inicial que precisa ser calibrada com dados reais.

## Trilha

**Logística & automação.** O Gardd conecta sistemas que hoje ficam separados e automatiza a análise que o lojista faz manualmente. Na prática, ele lê as vendas que já estão no ERP do lojista (arquivo exportado do Bling ou de outro sistema, com datas e valores em formato brasileiro) e as cruza com o conteúdo publicado nas redes, transformando dois sistemas isolados em uma decisão: o que gravar a seguir. Estoque entra na sequência, usando a mesma base de produtos.

## Como funciona (MVP)

1. Importa vendas por produto (CSV exportado do Bling ou de outro ERP). Reconhece as colunas automaticamente, aceita separador `;` ou `,`, vírgula decimal, datas `dd/mm/aaaa` e acentuação do Windows. Linhas incompletas são ignoradas, com aviso. Tudo roda no navegador, sem enviar o arquivo a um servidor. Sem dados de clientes.
2. Importa a lista de posts (data, plataforma, link e legenda).
3. Sugere, por palavras-chave na legenda, de qual produto cada post fala, com nível de confiança. O lojista confirma ou marca como genérico.
4. Cruza posts e vendas por produto e por semana, com gráfico semanal por produto.
5. Gera as recomendações (regar, manter, podar) e o relatório para impressão.

## Status

Protótipo funcional, desenvolvido para o Hack Brasil 2026 (4 a 30 de novembro).

- [x] Identidade visual e página do projeto
- [x] Importação de vendas por CSV
- [x] Importação de posts, com sugestão de produto por palavras-chave
- [x] Painel de cruzamento e gráfico semanal por produto
- [x] Recomendações por produto (regar, manter, podar)
- [x] Relatório para impressão ou PDF
- [x] 220 testes automáticos, executados a cada commit
- [ ] Marcação de posts por IA
- [ ] Link rastreável por post
- [ ] Conexão automática com o ERP

## Limitações

- Mostra associação entre conteúdo e venda, não causa. Preço, anúncio pago, promoção, sazonalidade e estoque também influenciam as vendas.
- Compara receita, então produtos de ticket alto pesam mais mesmo vendendo poucas unidades.
- A sugestão de produto é por palavras-chave. Legendas que não citam o produto, ou que usam apelidos, precisam de confirmação do lojista.
- Não considera margem, estoque nem o tempo entre o post e a compra.
- A importação é por arquivos (CSV). Ainda não há conexão automática com o ERP nem com Instagram ou TikTok.
- Foi testado com dados fictícios e ainda não foi validado com lojistas reais.
- Regras da importação de vendas:
  - Números como `1.234` são lidos como milhar (mil duzentos e trinta e quatro). Formatos ambíguos, como `1,234,567`, são ignorados em vez de virar um valor errado.
  - Datas precisam existir (31/02 é ignorada) e estar entre 2000 e 2100.
  - Valor ou quantidade negativa é tratado como devolução e descontado da receita. Se houver coluna de situação, pedidos cancelados ficam fora do total e devolvidos são descontados.
  - Linhas repetidas só são removidas quando há número de pedido: mesmo pedido, item (SKU ou nome), data, quantidade e valor. Sem número de pedido, compras idênticas são mantidas, porque podem ser legítimas. Duas linhas realmente iguais dentro do mesmo pedido contam uma vez. Reimportar o mesmo arquivo em outra sessão não é detectado, já que nada é salvo.
  - Limites: arquivos de até 10 MB, até 100.000 linhas de vendas e até 5.000 posts.
  - SKU, número do pedido e situação são colunas opcionais no importador: o Gardd sugere cada uma pelo cabeçalho e você pode trocar ou deixar "(sem coluna)". Pedido vazio, só com zeros ou sem letra ou dígito (como `-`) não conta como pedido válido para remover repetidas.
  - Os produtos continuam agrupados pelo nome. O SKU é guardado no resultado, mas o mesmo produto com nomes diferentes aparece separado, e SKUs diferentes com o mesmo nome aparecem juntos. A identidade do produto por SKU fica para a próxima evolução da arquitetura de dados.

## Próximos passos (fora desta entrega)

1. **Marcação de posts por IA**, para entender legendas e apelidos de produtos, mantendo a confirmação do lojista. Exige um backend para proteger as chaves.
2. **Link rastreável por post**, para dar mais confiança à relação entre conteúdo e venda.
3. **Conexão automática com o ERP** (Bling e outros) e com Instagram e TikTok, sem precisar exportar arquivos.
4. Em seguida: histórico de recomendações e resultados, alertas de estoque e relatório por WhatsApp.

Esses passos serão construídos com os primeiros lojistas, independentemente do resultado do hackathon.

## Tecnologias e como foi construído

- HTML, CSS e JavaScript puro, sem frameworks e sem backend.
- Lógica em funções puras (`gardd-core.js`), cobertas por testes em Node.js.
- GitHub Pages para publicação e GitHub Actions para os testes automáticos.
- Desenvolvido por uma pessoa, com apoio de IA (Devin) para gerar código a partir de tarefas especificadas, com revisão e testes.

## Estrutura do repositório

- `index.html`: página do projeto com o importador (precisa de `gardd-core.js` na mesma pasta)
- `gardd-core.js`: importação, agregação, sugestão de produto por post e recomendações
- `gardd-core.test.js`: testes da lógica (`node gardd-core.test.js`)
- `exemplos/`: CSVs fictícios para testar
- `assets/`: ícone da marca
- `.github/workflows/`: publicação no GitHub Pages e testes automáticos
- `supabase/`: ambiente local do backend em preparação (Supabase CLI, testes do banco); veja `supabase/README.md`

## Sobre os dados

Este repositório e a demonstração usam apenas **dados fictícios**. Nenhum dado real de lojas ou de clientes é publicado.

## Licença

Código publicado para avaliação do Hack Brasil 2026. Todos os direitos reservados. Para outros usos, entre em contato.

## Núcleo em blocos (Etapa 1.3)

O `gardd-core.js` também roda no Deno e ganhou `normalizeRows`, `chunkBoundaries`, `verifyChunk`, `hashChain` (`gardd-chunked-sha256-v1`) e `decodeChunk`, que serão usados no envio em blocos. O frontend não mudou. Testes, paridade e benchmark estão em `tests/README.md`.

## Importação de vendas no servidor (Etapa 1.4)

A Edge Function `import-sales` recebe o CSV em blocos, reprocessa com o mesmo `gardd-core.js` e grava as vendas no Supabase. O frontend ainda não a usa. O contrato está em `supabase/functions/import-sales/README.md` e os resultados em `supabase/README.md`.

## Autor

João Fernandes, criador do Gardd. LinkedIn: (https://www.linkedin.com/in/joaopedrofernandes7/)
