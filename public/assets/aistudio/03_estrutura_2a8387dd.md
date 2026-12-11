# Documento 03 — Estrutura de pastas definitiva
## CRM Imobiliário | Versão final 1.0

**Stack:** React + Vite + JavaScript + CSS; Node.js + Express; PostgreSQL + `pg`; Zod.  
**Arquitetura:** monorepo npm workspaces, monólito modular, frontend/backend separados.  
**Regra:** não usar TypeScript, Tailwind ou ORM nesta versão, salvo decisão formal posterior.

## 1. Decisões

- `npm` + npm workspaces como único gerenciador.
- Pacote `packages/contracts` como fonte compartilhada de schemas Zod e enums HTTP.
- `apps/web` não importa arquivos internos de `apps/api`; ambos importam apenas `packages/contracts`.
- Backend em camadas routes → middleware → validation → controllers → services → repositories → PostgreSQL.
- Services concentram regras de negócio e recebem dependências explícitas; controllers não executam SQL.
- Migrations são SQL versionado e imutável; runner próprio usa `schema_migrations`, lock e checksum.
- Ao provisionar organização, criar papéis/permissões padrão e um funil default por modalidade, com etapas `open`, `won` e `lost`.
- Sem microserviços no MVP.

## 2. Árvore de diretórios

```text
crm-imobiliario/
├── package.json
├── package-lock.json
├── .gitignore
├── .env.example
├── README.md
├── apps/
│   ├── web/
│   │   ├── package.json
│   │   ├── index.html
│   │   ├── vite.config.js
│   │   ├── public/
│   │   │   ├── manifest.webmanifest
│   │   │   └── icons/
│   │   └── src/
│   │       ├── app/                 # router, providers, bootstrap
│   │       ├── assets/
│   │       ├── components/          # componentes compartilhados
│   │       ├── features/
│   │       │   ├── auth/
│   │       │   ├── organizations/
│   │       │   ├── dashboard/
│   │       │   ├── contacts/
│   │       │   ├── leads/
│   │       │   ├── lead-imports/
│   │       │   ├── properties/
│   │       │   ├── files/
│   │       │   ├── pipelines/
│   │       │   ├── opportunities/
│   │       │   ├── activities/
│   │       │   ├── calendar/
│   │       │   ├── visits/
│   │       │   ├── interactions/
│   │       │   ├── proposals/
│   │       │   ├── transactions/
│   │       │   ├── commissions/
│   │       │   ├── reports/
│   │       │   ├── notifications/
│   │       │   ├── members/
│   │       │   └── settings/
│   │       ├── hooks/
│   │       ├── lib/                 # api client, formatters, query client
│   │       ├── styles/              # tokens, themes, global styles
│   │       └── tests/
│   └── api/
│       ├── package.json
│       ├── src/
│       │   ├── app.js
│       │   ├── server.js
│       │   ├── config/
│       │   ├── database/            # pool, transaction helper, migrations, seeds
│       │   ├── middleware/          # session, csrf, org, permissions, errors
│       │   ├── modules/
│       │   │   ├── auth/
│       │   │   ├── organizations/
│       │   │   ├── members/
│       │   │   ├── contacts/
│       │   │   ├── leads/
│       │   │   ├── lead-imports/
│       │   │   ├── properties/
│       │   │   ├── property-authorizations/
│       │   │   ├── files/
│       │   │   ├── pipelines/
│       │   │   ├── opportunities/
│       │   │   ├── activities/
│       │   │   ├── visits/
│       │   │   ├── interactions/
│       │   │   ├── proposals/
│       │   │   ├── transactions/
│       │   │   ├── commissions/
│       │   │   ├── notifications/
│       │   │   ├── reports/
│       │   │   ├── custom-fields/
│       │   │   ├── audit/
│       │   │   └── idempotency/
│       │   ├── jobs/                # limpeza de sessões/tokens/idempotência
│       │   ├── docs/                # OpenAPI e instruções
│       │   └── tests/
│       └── migrations/
│           └── 001_initial_schema.sql
├── packages/
│   └── contracts/
│       ├── package.json
│       └── src/
│           ├── common/
│           ├── auth/
│           ├── organizations/
│           ├── contacts/
│           ├── leads/
│           ├── properties/
│           ├── opportunities/
│           ├── activities/
│           ├── transactions/
│           ├── files/
│           └── index.js
├── docs/
│   ├── product/
│   ├── architecture/
│   ├── database/
│   ├── api/
│   ├── design-system/
│   ├── backlog/
│   └── testing/
└── scripts/
    ├── check-env.js
    └── validate-openapi.js
```

## 3. Workspaces e dependências

Raiz: `apps/*` e `packages/*` como workspaces. Dependências principais:

- Web: React, React DOM, Vite, React Router, TanStack Query, React Hook Form, Zod, Lucide, Recharts.
- API: Express, `pg`, Zod, Argon2, Helmet, CORS, rate limit, cookie parser, CSRF middleware e logger estruturado.
- Contratos: Zod e `@asteasolutions/zod-to-openapi` para gerar OpenAPI 3.1 a partir dos mesmos schemas.
- Testes: Vitest, Supertest, React Testing Library, Playwright e Axe.

Não duplicar schemas de request/response entre frontend e backend. Schemas do pacote compartilhado não podem conter dependência de browser, Express ou conexão de banco.

## 4. Regras de transação e acesso ao banco

`database/transaction.js` deve fornecer helper que adquire um único `PoolClient`, executa `BEGIN`, repassa o client ao service/repository, executa `COMMIT` ou `ROLLBACK` e sempre chama `release()`.

É proibido usar `pool.query` no meio de uma transação iniciada por outro client. Repositories aceitam `client` opcional para permitir composição transacional.

## 5. PWA e cache

- Cache inicial somente do shell estático e recursos públicos.
- Não cachear respostas autenticadas, contatos, leads, imóveis privados, documentos ou dados financeiros indiscriminadamente.
- Sem criação/edição offline de registros comerciais no MVP.
- Estratégia de atualização do service worker deve evitar servir bundle incompatível com API.
- Logout deve limpar cache local não público e dados em memória.

## 6. Ambientes e configuração

`DATABASE_URL`, segredo de sessão, segredo CSRF e credenciais de storage existem somente no servidor. `.env.example` contém nomes e valores fictícios; nunca versionar `.env`.

Separar `development`, `test` e `production`. Testes de integração usam banco PostgreSQL dedicado e descartável; não usar dados reais.

## 7. Critérios de aceite

- [x] npm workspaces definidos.
- [x] Fronteira frontend/backend e pacote compartilhado definidos.
- [x] Módulos exigidos pelo banco/API final 1.0 incluídos.
- [x] Padrão de transação PostgreSQL documentado.
- [x] Política inicial de cache PWA definida.
- [ ] Criar o repositório e confirmar instalação limpa com `npm ci`.
- [ ] Executar build/teste em ambiente compatível com Google AI Studio.
- [ ] Provar conexão Node/Express com PostgreSQL e migrations.

**Status:** estrutura aprovada para scaffolding; prova de conceito do ambiente ainda pendente.

## 8. Documentos restantes

- Documento 04 — Design System: conferir telas reais, tokens e acessibilidade.
- Documento 05 — Backlog técnico: sincronizar tarefas e dependências.
- Documento 06 — Plano de testes: implementar cenários e gates de release.


## 9. Regras transversais finais

- `packages/contracts` contém schemas Zod compartilhados para Create, Patch e Response; schemas de PATCH são parciais e estritos.
- `custom-fields` é módulo transversal, chamado pelos services de contatos, leads, imóveis e oportunidades na mesma transação do recurso principal.
- Todo repository recebe contexto obrigatório `{ organizationId, memberId, permissions }`; não existe consulta tenant-scoped sem `organizationId`.
- `audit` registra mudanças técnicas/estados; `interactions` registra atividades comerciais humanas. O histórico de tela compõe as duas fontes sem duplicação.
- `database/migrations` usa baseline imutável, SHA-256, lock de execução e registro transacional.
- `files` usa storage privado, URL assinada curta, validação MIME real, checksum e quarentena.
