# Edge Function `import-sales` — contrato HTTP (Etapa 1.4)

Uma única função com 8 operações, todas `POST` em `/functions/v1/import-sales/<operação>`.
O CSV é enviado em blocos de bytes originais (`gardd-chunked-sha256-v1`, blocos de 512 KiB, máximo 2 MiB),
reprocessado no servidor com o mesmo `gardd-core.js` do navegador e gravado numa única transação.

## Autenticação e segurança

- `Authorization: Bearer <JWT do usuário>` em toda chamada. O gateway recusa pedidos sem JWT válido
  (`verify_jwt = true`), e a função confere o usuário no Auth. O id do usuário vem só do JWT.
- A chave `service_role` fica nas secrets da função (`SUPABASE_SERVICE_ROLE_KEY`) e só chama as RPCs
  `public.srv_*`, que nenhum outro papel executa. Ela nunca vai para o frontend.
- Papéis: `owner`, `admin` e `analyst` importam; `viewer` só consulta o status. Só quem iniciou o envio
  manda blocos e finaliza. `replace_period` e `rollback` exigem `owner` ou `admin`.
- Loja inexistente ou de outra organização responde `403 forbidden`, sem distinguir os dois casos.
- Só as colunas mapeadas são lidas. Nome do cliente, CPF, e-mail, telefone e endereço nunca são gravados.
- O CSV original não é guardado: ficam os hashes dos blocos e as linhas normalizadas, apagados no commit.
- Erros respondem `{ "error": "<código>" }`, sem stack trace. Os logs só têm o nome da RPC e o código.
- CORS: desligado por padrão. Defina a secret `GARDD_ALLOWED_ORIGIN` com a origem do frontend para ligar.

## Operações

| Operação | Corpo | Resposta |
|---|---|---|
| `start` | JSON: `store_id`, `file_name`, `file_size`, `column_map`, `unit_price`, `core_version`, `idempotency_key` (UUID), `client_hash_hint` (opcional) | `201 { import, chunk: { scheme, min_bytes, max_bytes } }` |
| `chunk?import_id=…&seq=…&offset=…` | bytes do bloco (`application/octet-stream`) | `200 { next_seq, bytes_received, repeated, chunk_sha256 }` |
| `restart` | JSON: `import_id`, `encoding: "windows-1252"` | `200 { import }` com `next_seq = 0` |
| `finalize` | JSON: `import_id` | `200 { import }` com `status` `staged` ou `awaiting_decision` |
| `commit` | JSON: `import_id`, `overlap_decision` (`append` ou `replace_period`), `overlap_rows_seen`, `replace_import_id` (os três opcionais) | `200 { import }` com `status = completed` |
| `status` | JSON: `import_id` | `200 { import }` |
| `cancel` | JSON: `import_id` | `200 { import }` com `error_code = canceled_by_user` |
| `rollback` | JSON: `import_id` | `200 { import }` com `status = rolled_back` |

`import` é o resumo da importação: `id`, `status`, `next_seq`, `bytes_received`, `file_sha256`, `encoding`,
`period_from`/`period_to`, `pending_reasons`, `overlap_rows`, `replace_candidate_id` e os contadores
`rows_total`, `rows_skipped`, `rows_inserted`, `rows_updated`, `rows_duplicate`, `rows_reidentified`,
`rows_ambiguous`, `rows_deleted`, `rows_returns`, `rows_canceled` e `total_amount` (receita líquida).

- **`column_map`:** índices das colunas (0 = primeira): `date`, `product` e `value` obrigatórios; `qty`,
  `sku`, `order` e `status` opcionais (`-1` ou ausente = sem coluna). Índices repetidos são recusados.
- **`core_version`:** tem de ser igual à `VERSION` do `gardd-core.js` do servidor, para o preview do
  navegador e o servidor usarem as mesmas regras.
- **`idempotency_key`:** repetir o `start` com a mesma chave devolve a mesma importação.
- **`client_hash_hint`:** hash que o navegador calculou com `hashChain`. Serve só para detectar arquivo
  trocado ou corrompido (`hash_mismatch`); o hash que vale é sempre o calculado no servidor.

## Fluxo

1. `start`.
2. Para cada bloco de `GarddCore.chunkBoundaries(bytes)`, em ordem: `chunk` com `seq` e `offset`.
   - A função confere a fronteira canônica, calcula o SHA-256 e normaliza as linhas; o banco confere
     sequência e offset e encadeia o hash.
   - Reenviar um bloco já aceito responde `repeated: true` e não muda nada.
   - Depois de uma queda, `status` informa `next_seq` e `bytes_received` para continuar.
   - `409 encoding_restart_required`: chamar `restart` e reenviar a partir do bloco 0.
3. `finalize`: confere o tamanho, fixa o hash e detecta arquivo repetido, mapeamento diferente e
   sobreposição de período.
4. `commit`, com as decisões se `status = awaiting_decision`:
   - `pending_reasons` contém `overlap` (linhas sem número de pedido num período que já tem vendas):
     enviar `overlap_decision` e `overlap_rows_seen` = `overlap_rows` do resumo.
   - `pending_reasons` contém `mapping_changed` (mesmo arquivo já importado com outro mapeamento):
     enviar `replace_import_id` = `replace_candidate_id`, que desfaz a importação anterior na mesma transação.
   - Quem não quiser decidir chama `cancel`.

## Erros

| Status | Códigos |
|---|---|
| 401 | `not_authenticated` (ou a resposta do gateway, sem JWT) |
| 403 | `forbidden` |
| 404 | `not_found` |
| 405 | `method_not_allowed` |
| 409 | `duplicate_file`, `import_in_progress`, `mapping_changed`, `overlap_requires_decision`, `overlap_changed`, `correction_not_latest`, `correction_rollback_blocked`, `encoding_restart_required`, `invalid_state`, `core_version_mismatch`, `canceled_by_user`, `timeout` |
| 413 | `file_too_large` (mais de 10 MB), `chunk_too_large` (mais de 2 MiB) |
| 422 | `invalid_request`, `invalid_mapping`, `invalid_chunk`, `too_many_rows` (mais de 100.000), `no_valid_rows`, `hash_mismatch`, `invalid_decision`, `invalid_replacement`, `period_too_long`, `invalid_encoding` |
| 500 | `internal` |

`invalid_chunk` traz `next_seq` e `bytes_received`. `overlap_requires_decision` e `overlap_changed` trazem
`overlap_rows`. `mapping_changed` traz `replace_candidate_id`. `correction_rollback_blocked` (rollback de uma importação que
corrigiu um mapeamento; o bloqueio é do banco) traz `message`: "Esta importação corrigiu um mapeamento e não pode
ser desfeita. Para corrigir de novo, faça uma nova importação." Uma importação que falhou no `finalize`
responde com o código em `error` e o resumo em `import`.

## Regras de gravação

- **Produtos:** SKU válido identifica o produto; sem SKU, vale o nome normalizado, só entre produtos sem
  SKU. Dois SKUs com o mesmo nome ficam separados. O nome mais recente vira o nome do produto e os
  anteriores ficam em `product_aliases`.
- **Linhas com número de pedido:** identificadas por pedido, item, movimento e ocorrência. Reimportar
  atualiza a linha e registra a mudança em `sales_item_history`, sem duplicar.
- **Export antigo sem SKU e novo com SKU:** a linha é casada pelo nome dentro do pedido e reidentificada.
  Se o número de linhas não bate, ou os SKUs diferem, a linha é ambígua e não é inserida.
- **Linhas sem número de pedido:** nunca são deduplicadas. Havendo vendas sem pedido no mesmo período,
  o usuário escolhe `append` ou `replace_period` (período de até 400 dias).
- **Tipos:** `sale`, `return` (quantidade e valor negativos) e `canceled` (fora da receita), pelas regras
  de `classify()` do núcleo. A situação original fica em `raw_status`.
- **Linhas ignoradas:** além das que o preview ignora, o servidor ignora linhas com quantidade zero,
  nome acima de 300 caracteres e SKU ou pedido acima de 80. Elas contam em `rows_skipped`.

## Como rodar localmente

```
supabase start -x studio,imgproxy,storage-api,realtime,logflare,vector,supavisor,postgres-meta,mailpit
supabase functions serve &
export $(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY)=' | tr -d '"')
deno test --allow-read supabase/functions/tests/staging_test.js      # regras puras, sem rede
deno test -A supabase/functions/tests/import_sales_test.js           # integração (só aceita URL local)
```

As chaves do ambiente local são as de demonstração da CLI, iguais em toda instalação.
