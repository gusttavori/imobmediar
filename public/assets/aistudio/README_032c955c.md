# CRM Imobiliário — documentação final 1.0

Este é o pacote documental único para implementação. Não existem versões 1.1/1.2/1.3 paralelas neste pacote. A baseline SQL e a especificação OpenAPI incluídas são as referências finais do projeto.

## Arquivos

- `00_visao_e_handoff.md` — visão do produto, stack, escopo e instruções ao agente de desenvolvimento.
- `01_banco_de_dados.md` — modelo e regras do banco.
- `01_banco_de_dados.sql` — baseline PostgreSQL para banco vazio.
- `02_api.md` — contratos REST, segurança e regras de integração.
- `02_openapi.yaml` — especificação OpenAPI 3.1.
- `03_estrutura.md` — monorepo, módulos e arquitetura.
- `04_design_system.md` — tokens, componentes, responsividade e acessibilidade.
- `05_backlog.md` — sequência de implementação e escopo do primeiro release.
- `06_plano_testes.md` — testes obrigatórios e gates de liberação.
- `07_regras_negocio.md` — regras normativas de negócio.

## Ordem de leitura

00 → 07 → 01 → 02 → 03 → 04 → 05 → 06.

## Decisões congeladas

- React + Vite + JavaScript + CSS; Node.js + Express; PostgreSQL + `pg`; Zod; npm workspaces; monólito modular.
- Web responsivo + PWA.
- Multi-tenant desde o início; isolamento na camada de aplicação com FKs compostas e testes obrigatórios.
- Sem TypeScript, Tailwind, ORM, microserviços ou integrações automáticas no primeiro release.
- Light Mode padrão, Dark Mode opcional, Inter e paleta azul.
- O primeiro release prioriza CRM operacional. Módulos financeiros têm gates adicionais.

## Limite de validação

A documentação e a validação estática dos arquivos foram concluídas. O ambiente desta sessão não dispõe de servidor/cliente PostgreSQL para executar o DDL de verdade, nem do repositório da aplicação para executar testes de integração/E2E. Portanto, a primeira execução em PostgreSQL real e os testes de runtime são gates de implementação obrigatórios — não uma promessa de que o software já foi executado.

**Regra:** não alterar esta especificação durante a geração inicial do CRM. Se o agente encontrar incompatibilidade real de ambiente ou erro reproduzível, interromper o passo afetado, apresentar evidência e solicitar decisão antes de modificar o contrato.
