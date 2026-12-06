# Ambiente local do backend (Supabase) — Etapa 1.1

Esta pasta prepara o backend descrito em `gardd-etapa2-backend-database-revisao-2.1.md`.
Na Etapa 1.1 **não há tabelas, migrations, autenticação nem Edge Functions**: só a estrutura,
o PostgreSQL local e os testes do ambiente. O frontend (`index.html`) e o núcleo (`gardd-core.js`)
continuam funcionando sem backend.

```
supabase/
├── config.toml       configuração do ambiente local (gerada por `supabase init`, sem segredos)
├── migrations/       migrations SQL (vazio até a Etapa 1.2)
├── functions/        Edge Functions (vazio até a Etapa 1.4)
├── tests/            testes pgTAP (`supabase test db`)
│   └── 000_ambiente_test.sql   premissas do ambiente (versão, papéis, timeouts, pg_cron)
└── seed.sql          dados locais de teste (vazio; só dados fictícios)
```

## Pré-requisitos

- Docker em execução (Docker Desktop ou Docker Engine), com ~5 GB livres para as imagens.
- Supabase CLI **2.122.1** (versão fixada também no CI):
  - macOS/Linux com Homebrew: `brew install supabase/tap/supabase@2.122.1`, ou
  - binário do release: <https://github.com/supabase/cli/releases/tag/v2.122.1>
    (`supabase_linux_amd64.tar.gz`; confira o SHA-256 em `checksums.txt` do mesmo release), ou
  - `npx supabase@2.122.1 <comando>` sem instalar.
- Node.js 20+ para `node gardd-core.test.js`.

## Comandos

| O que | Comando |
|---|---|
| Iniciar tudo (Postgres, API, Auth, Studio…) | `supabase start` |
| Iniciar só o PostgreSQL (como no CI) | `supabase db start` |
| Ver URLs e chaves locais | `supabase status` |
| Recriar o banco do zero (migrations + seed) | `supabase db reset` |
| Rodar os testes do banco (pgTAP) | `supabase test db` |
| Rodar os testes do núcleo | `node gardd-core.test.js` |
| Abrir o psql local | `psql postgresql://postgres:postgres@127.0.0.1:54322/postgres` |
| Parar e apagar os dados locais | `supabase stop --no-backup` |
| Parar mantendo os dados | `supabase stop` |

Portas locais: API `54321`, PostgreSQL `54322`, Studio `54323`, Mailpit `54324`.

## Segurança

- As chaves mostradas por `supabase start`/`supabase status` são **chaves de demonstração do
  ambiente local**, iguais em todas as instalações. Não as copie para o repositório nem para o frontend.
- Nenhuma chave de projeto real (`service_role`, `sb_secret_…`) entra no repositório. Elas
  serão secrets das Edge Functions, configuradas fora do Git.
- Não use `supabase link`, `supabase db push` ou `--linked` nesta etapa: nada é executado
  em banco remoto.

## Verificações da Etapa 1.1 (ambiente local, CLI 2.122.1)

| Item | Resultado | Consequência para a revisão 2.1 |
|---|---|---|
| Versão do PostgreSQL | 17.11 (`major_version = 17`) | `on delete set null (coluna)` disponível (exige 15+) |
| `postgres.rolbypassrls` | `true` (não é superusuário) | FORCE RLS pode ser usado sem quebrar as funções `security definer` |
| `service_role` | `BYPASSRLS`, sem `statement_timeout` próprio (herda 8 s do `authenticator`) | — |
| `authenticated` / `anon` | `statement_timeout` 8 s / 3 s | — |
| `alter role service_role set statement_timeout = '60s'` | permitido para `postgres` | opção escolhida para operações pesadas |
| `set statement_timeout` na definição da função | **não estende** o timeout em vigor (só reduz) | timeout por função descartado |
| pg_cron | 1.6.4 disponível, em `shared_preload_libraries`; `create extension` e `cron.schedule` funcionam | agendamentos da limpeza viáveis |
| Privilégios padrão | o Supabase concede `EXECUTE` em funções novas a `anon` e `authenticated` (privilégio padrão de `public` + `PUBLIC` global) | a migration 001 precisa de `alter default privileges for role postgres revoke execute on functions from public` (global), não só por schema |

Os itens que podem mudar com uma atualização do Supabase estão em `tests/000_ambiente_test.sql`.
O ambiente local não é idêntico ao projeto hospedado: as mesmas consultas devem ser repetidas no
projeto real antes da primeira migration remota (fora do escopo desta etapa).

## CI

O workflow `Testes` (`.github/workflows/test.yml`) tem dois jobs:

1. `test`: `node gardd-core.test.js` (como antes).
2. `database`: valida o nome dos arquivos em `supabase/migrations/` (`AAAAMMDDHHMMSS_nome.sql`),
   instala a CLI 2.122.1, sobe só o PostgreSQL (`supabase db start`), roda `supabase db reset` e
   `supabase db lint` **quando houver migrations**, e sempre roda `supabase test db`. Não usa
   secrets nem acessa projeto remoto.
