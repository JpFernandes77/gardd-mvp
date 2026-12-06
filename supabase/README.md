# Ambiente local do backend (Supabase) — Etapas 1.1 e 1.2

Esta pasta prepara o backend descrito em `gardd-etapa2-backend-database-revisao-2.1.md`.
A Etapa 1.1 criou a estrutura, o PostgreSQL local e os testes do ambiente. A Etapa 1.2 adiciona as
migrations 001–004 (organizações, convites, lojas e RLS). Ainda **não há produtos, vendas, importação,
Edge Functions nem wrappers `public.*`** (migration 012). O frontend (`index.html`) e o núcleo
(`gardd-core.js`) continuam funcionando sem backend.

```
supabase/
├── config.toml       configuração do ambiente local (gerada por `supabase init`, sem segredos)
├── migrations/
│   ├── 20261206180001_base.sql           schema app, platform_admins, audit_log, privilégios padrão
│   ├── 20261206180002_organizations.sql  organizations, organization_members, papéis, último owner
│   ├── 20261206180003_invitations.sql    convites, tokens (só hash), aceite, criação de organização
│   └── 20261206180004_stores.sql         stores (nome único por organização, plataformas, BRL)
├── functions/        Edge Functions (vazio até a Etapa 1.4)
├── tests/            testes pgTAP (`supabase test db`)
│   ├── _helpers.psql                     fixtures (incluído com \ir; não é um arquivo de teste)
│   ├── 000_ambiente_test.sql             premissas do ambiente (versão, papéis, timeouts, pg_cron)
│   ├── 001_catalogo_seguranca_test.sql   varredura: RLS, FORCE RLS, search_path, grants, anon
│   ├── 002_organizacoes_test.sql         criação, papéis, membros, último owner, isolamento
│   ├── 003_convites_test.sql             emissão, substituição, expiração, aceite, tokens, limite 24 h
│   └── 004_lojas_test.sql                criação, nome único, plataformas, isolamento, DELETE proibido
└── seed.sql          dados locais fictícios (2 organizações, 6 usuários, 3 lojas, 1 convite)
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

## Etapa 1.2 — organizações, convites, lojas e RLS

### Tabelas

| Tabela | Schema | Quem lê (authenticated) | Quem grava (authenticated) |
|---|---|---|---|
| `platform_admins` | `app` | ninguém | ninguém (só o dono do banco) |
| `audit_log` | `app` | ninguém | só via `app.audit()` dentro das funções |
| `invitation_tokens` | `app` | ninguém | só via funções de convite |
| `organizations` | `public` | membros | UPDATE só de `name` por owner/admin; DELETE por owner; sem INSERT |
| `organization_members` | `public` | membros da mesma organização | UPDATE só de `role` (owner; admin só fora de owner); DELETE por owner, admin (não owner) ou o próprio membro; sem INSERT |
| `organization_invitations` | `public` | owner/admin da organização | nenhuma escrita direta |
| `stores` | `public` | membros | INSERT/UPDATE por owner/admin; sem DELETE (futuro `app.delete_store`); `organization_id` imutável |

### Funções (todas no schema `app`, todas com `set search_path = ''`)

| Função | Tipo | Quem executa nesta etapa |
|---|---|---|
| `touch_updated_at()` | trigger | — |
| `is_platform_admin(uuid)`, `member_has_role(uuid, uuid, text[])` | definer | só o dono do banco/funções |
| `is_member(uuid)`, `has_role(uuid, text[])` | definer | `authenticated` (usadas pelas políticas RLS) |
| `keep_one_owner()` | trigger definer | — |
| `audit(...)` | definer | só funções |
| `issue_invitation(...)` | definer | servidor (futura Edge Function com `service_role`) |
| `claim_invitation(text, text)` | definer | só `accept_invitation`/`create_organization` |
| `accept_invitation(text)`, `create_organization(text, text)`, `revoke_invitation(uuid)` | definer | ninguém via API até os wrappers `public.*` da migration 012 |
| `expire_invitations()` | definer | servidor/pg_cron (agendamento fica para etapa futura) |

### Decisões de segurança

- **RLS desde a criação** em todas as tabelas de `public` e `app`. **FORCE RLS** aplicado só quando o
  dono das migrations tem `BYPASSRLS` (local: `postgres.rolbypassrls = true`, então FORCE está ligado).
- **Privilégios padrão fechados:** `EXECUTE` é revogado de `PUBLIC` globalmente e tudo é revogado de
  `anon`/`authenticated` em objetos novos de `public`. Cada grant é explícito, por coluna quando é UPDATE.
- **`anon`** não tem nenhum privilégio em tabelas nem funções do projeto e não usa o schema `app`.
- **Último owner:** o trigger `keep_one_owner` impede remover ou rebaixar o último owner (inclusive ao
  excluir a conta em `auth.users`). Excluir a organização inteira continua permitido.
- **Onboarding sem cadastro aberto:** só um admin da plataforma emite o convite `create_organization`
  (`organization_id` nulo, papel owner). Membros só entram por convite de owner/admin; admin não convida
  owner nem altera/revoga o que é de owner.
- **Convites:** status explícito (`pending`, `accepted`, `revoked`, `expired`, `superseded`), um único
  pendente por e-mail e organização (índice parcial), reenvio substitui o anterior e apaga seu token,
  vencidos não bloqueiam novos convites, limite de 20 convites por organização em 24 h (substituídos
  contam) com advisory lock. O aceite exige token válido, convite pendente e não vencido, e-mail
  confirmado e igual ao convidado; qualquer falha responde só `invalid_invitation`.
- **Tokens:** só o SHA-256 (64 hex) fica em `app.invitation_tokens`; o token em texto nunca é gravado
  nem auditado. A auditoria também não guarda e-mails.
- **Lojas:** nome único por `(organization_id, lower(btrim(name)))`, plataformas
  `bling/nuvemshop/shopify/tray/outra`, moeda padrão `BRL`, e `unique (id, organization_id)` como alvo
  das FKs compostas das próximas tabelas.

### Seed local

`supabase db reset` cria 2 organizações fictícias (Floricultura Exemplo, com os 4 papéis, e Papelaria
Exemplo), 6 usuários `@*.test` sem senha, `equipe@gardd.test` como admin da plataforma, 3 lojas e 1
convite pendente cujo token de demonstração está comentado no próprio `seed.sql` (vale só localmente).

### Resultados locais (CLI 2.122.1, PostgreSQL 17)

| Comando | Resultado |
|---|---|
| `supabase db reset` | 4 migrations e seed aplicados sem erro |
| `supabase db lint --local --level warning` | nenhum erro |
| `supabase test db` | 5 arquivos, 163 testes, todos passando |
| `node gardd-core.test.js` | 220 ok, 0 falhas |

### Limitações

- Os testes simulam o JWT com `request.jwt.claims` e `set role authenticated`; o login real (Auth) e as
  chamadas pela API REST só existirão com os wrappers da migration 012.
- As funções de convite ainda não são acessíveis pelo frontend nem por Edge Function (Etapas futuras).
- `expire_invitations()` existe, mas o agendamento no pg_cron fica para uma etapa futura.
- O FORCE RLS foi decidido pelo ambiente local; no projeto hospedado a migration decide de novo pelo
  `rolbypassrls` do papel que a executa. Nada foi executado em banco remoto.

## CI

O workflow `Testes` (`.github/workflows/test.yml`) tem dois jobs:

1. `test`: `node gardd-core.test.js` (como antes).
2. `database`: valida o nome dos arquivos em `supabase/migrations/` (`AAAAMMDDHHMMSS_nome.sql`),
   instala a CLI 2.122.1, sobe só o PostgreSQL (`supabase db start`), roda `supabase db reset` e
   `supabase db lint` **quando houver migrations**, e sempre roda `supabase test db`. Não usa
   secrets nem acessa projeto remoto.
