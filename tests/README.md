# Testes do núcleo em Node, Deno e navegador — Etapa 1.3

O mesmo `gardd-core.js` roda nos três ambientes, sem cópia: `module.exports` no Node e
`globalThis.GarddCore` no navegador (`window.GarddCore`) e no Deno (módulo ES, onde `this` é `undefined`).

| Arquivo | O que faz |
|---|---|
| `blocos.js` | suíte comum (normalizeRows, fronteiras, hash encadeado, codificação, paridade) e gerador de CSV fictício |
| `vetores-blocos.json` | vetores do `gardd-chunked-sha256-v1`, gerados por uma implementação independente em Python (`hashlib`) |
| `core_test.js` | testes no Deno |
| `navegador.html` | testes no navegador |
| `bench_blocos.js` | benchmark por bloco no Deno |

## Como rodar

```
node gardd-core.test.js                      # 294 testes
deno test --allow-read tests/                # Deno 2.1.4 (versão do Edge Runtime do Supabase CLI 2.122.1)
python3 -m http.server 8765                  # e abra http://127.0.0.1:8765/tests/navegador.html (título: OK)
deno run -A tests/bench_blocos.js            # benchmark (todos os cenários)
```

Resultados locais na Etapa 1.3: Node 20, 292 ok e 0 falhas. Deno 2.1.4, 3 testes ok com 72 verificações.
Chrome 156 (headless), 73 ok e 0 falhas. A Etapa 1.4 somou 2 verificações (294 no Node). Um dos vetores também foi conferido no PostgreSQL local com `sha256()`
nativo, igual ao que `app.stage_import_chunk` fará.

## Esquema `gardd-chunked-sha256-v1` (sem mudança em relação à revisão 2.1)

- **Fronteiras (`chunkBoundaries`)**
  - O bloco 0 começa no byte 0.
  - Cada bloco termina no primeiro LF (`0x0A`) fora de aspas na posição ≥ início + 524.288, ou no fim
    do arquivo.
  - Um bloco tem no máximo 2.097.152 bytes. Acima disso, a resposta é `invalid_chunk`.
  - `verifyChunk` confere a regra usando só os bytes de um bloco.
- **Cadeia (`hashChain`)**
  - `H0 = SHA-256(UTF-8("gardd-chunked-sha256-v1:" + tamanho))`.
  - `H(i+1) = SHA-256(H(i) ‖ SHA-256(bloco_i))`, com digests binários de 32 bytes.
  - Usa `crypto.subtle`, sem dependências.
- **Codificação (`decodeChunk`)**
  - O estado do arquivo começa em `ascii` e muda para `utf-8` ou `windows-1252`.
  - Se aparecer windows-1252 depois de um bloco UTF-8 com acentos, a resposta é
    `encoding_restart_required`, e o envio recomeça do bloco 0 com windows-1252 fixado.
  - Um `U+FFFD` literal conta como inválido, igual a `decode()`.
  - O BOM só é removido no bloco 0 (`parseCSV(text, d, keepBom)`).
- **Paridade**
  - Linhas, cabeçalho, delimitador e `normalizeRows` dão o mesmo resultado no arquivo inteiro e em blocos.
  - Casos testados: os CSVs de `exemplos/`, aspas com quebra de linha, linhas vazias, CRLF, BOM,
    windows-1252 depois de 600 KB de ASCII e UTF-8 seguido de windows-1252 (1 reinício).

## Benchmark (Deno 2.1.4, V8 13.0, Linux 6.8 x86_64, Xeon de 8 vCPUs, máquina ociosa)

Cada bloco passa por SHA-256, `decodeChunk`, `parseCSV`, `normalizeRows` e `JSON.stringify` das linhas.
- **Tempo:** o tempo de relógio por bloco é um teto da CPU da thread JS, porque esse trabalho é síncrono.
- **CPU do processo:** vem de `/proc/self/stat`, com resolução de 10 ms, e inclui a inicialização do Deno.
- **Pico de RSS:** vem de `/usr/bin/time -v`.
- **Dados:** CSVs fictícios no formato do Bling, gerados por `blocos.js`.

**Um bloco por processo** (como numa requisição; o RSS de um Deno vazio é 53,7 MB):

| Bloco | Bytes | Linhas | Tempo do bloco | CPU do processo | Pico de RSS | Heap no fim | JSON das linhas |
|---|---|---|---|---|---|---|---|
| 0 do arquivo de 10 MB | 524.320 | 8.029 | 86,8 ms | 160 ms | 89,8 MB | 21,0 MB | 1.769 KB |
| 10 do arquivo de 10 MB | 524.314 | 8.020 | 82,1 ms | 150 ms | 92,1 MB | 21,0 MB | 1.768 KB |
| 19 (último) | 523.566 | 7.999 | 80,4 ms | 150 ms | 90,8 MB | 20,9 MB | 1.764 KB |
| 2 MiB de linhas comuns (pior caso do esquema) | 2.095.689 | 33.065 | 283,7 ms | 440 ms | 145,4 MB | 46,8 MB | 7.246 KB |

**Arquivo inteiro num só processo** (o arquivo e o gerador também ficam na memória):

| Cenário | Bytes | Blocos | Linhas | Bloco mais lento | Média por bloco | Total | `hashChain` do arquivo | Pico de RSS |
|---|---|---|---|---|---|---|---|---|
| 1 MB | 1.048.434 | 2 | 16.048 | 77,5 ms | 70,8 ms | 148 ms | 9 ms | 131 MB |
| 5 MB | 5.242.781 | 10 | 80.203 | 79,5 ms | 57,3 ms | 595 ms | 43 ms | 207 MB |
| 10 MB (limite) | 10.485.648 | 20 | 160.325 | 113,9 ms | 60,8 ms | 1.281 ms | 67 ms | 254 MB |
| 100.000 linhas (limite) | 6.537.014 | 13 | 99.999 | 73,6 ms | 54,0 ms | 727 ms | 43 ms | 191 MB |
| 10 MB com reinício por windows-1252 | 10.478.420 | 20 | 165.330 | 73,2 ms | 56,4 ms | 2.199 ms | 72 ms | 219 MB |

O cenário de 10 MB passa do limite de 100 mil linhas da importação. Ele só mede o tamanho em bytes.

## Tamanho definitivo do bloco: 524.288 bytes (512 KiB), mantido no `v1`

- **Metas:** um bloco de 512 KiB levou até 114 ms (meta < 1 s) e ficou em até 92 MB de RSS por processo
  (meta < 128 MB), contando os 54 MB do próprio Deno.
- **Requisições:** um arquivo de 10 MB gera 20 blocos.
- **Pior caso de 2 MiB:** levou 284 ms, mas passou da meta de memória, com 145 MB de RSS. Esse bloco só
  aparece quando um campo entre aspas atravessa mais de 1,5 MiB, o que não acontece num export normal.
  Mesmo assim, ficou abaixo dos 256 MB de um worker.
- **Por que não aumentar:** blocos maiores reduzem as requisições, mas aproximam o bloco médio do pior
  caso de memória.
- **Por que não diminuir:** blocos menores dobram as requisições sem necessidade.

O `hash_scheme` continua `gardd-chunked-sha256-v1`; nada mudou no protocolo.

## Riscos

- **Máquina e runtime:** o benchmark rodou no Deno CLI desta máquina, não no Edge Runtime hospedado do
  Supabase, cuja CPU pode ser mais lenta. Ainda há 8× de folga até 1 s, e a medição precisa ser
  repetida na Etapa 1.4.
- **Tamanho do JSON:** as linhas normalizadas em JSON ocupam cerca de 3,4× o bloco (1,7 MB por bloco).
  Isso afeta o tamanho do payload da RPC na 1.4.
- **Arquivos só com CR:** um arquivo que usa só CR (Mac antigo) como fim de linha não tem LF. Acima de
  2 MiB, ele dá `invalid_chunk`.
- **Navegador e Node antigos:** `crypto.subtle` exige contexto seguro (HTTPS ou localhost) no navegador
  e Node 20+ no servidor de testes.
