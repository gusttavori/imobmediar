# Documento 06 — Plano de testes automatizados
## CRM Imobiliário | Versão final 1.0

**Ferramentas:** Vitest, Supertest, React Testing Library, Playwright e Axe.  
**Banco de integração:** PostgreSQL 15+ real, isolado e descartável.  
**Objetivo:** testar regras, invariantes, segurança e contratos; cobertura percentual não substitui testes críticos.

## 1. Camadas de teste

- **Unitários:** services, validações Zod, normalização, cálculo de comissão, transições de estado e helpers.
- **Integração:** repositories, transações PostgreSQL, constraints, triggers, migrations e jobs.
- **API:** rotas Express com Supertest, sessão, CSRF, permissões, erros e OpenAPI.
- **Frontend:** componentes, formulários, estados de carregamento/erro/vazio e acessibilidade.
- **E2E:** fluxos completos com Playwright em navegador.
- **Segurança:** isolamento de organização, ACL, upload/download, sessão, CSRF, rate limit e idempotência.

## 2. Banco e migrations — bloqueadores

- Executar baseline final 1.0 em banco vazio.
- Reexecutar runner e confirmar que migration não reaplica.
- Confirmar checksum; checksum divergente bloqueia inicialização.
- Simular falha no meio da migration e confirmar rollback/ausência de registro falso.
- Validar todas as FKs compostas com registros de organizações diferentes.
- Testar unique constraints e índices parciais (proprietário principal, capa de imóvel, venda confirmada).
- Validar triggers `updated_at` e coerência de estágio/status.
- Testar backup e restauração em banco separado.

## 3. Autenticação e multi-tenancy

- Cadastro cria usuário, organização, membro, papel e permissões padrão atomicamente.
- Login normaliza e-mail; senha errada retorna erro genérico.
- Sessão expira, revoga e invalida cookie.
- Organização ativa da sessão precisa pertencer ao usuário.
- Remover/inativar membro revoga suas sessões.
- Convite expirado/revogado/aceito não pode ser reutilizado.
- Token de recuperação é armazenado como hash, expira e só pode ser usado uma vez.
- CSRF, CORS, cookie, rate limit e tentativas automatizadas são testados.
- Usuário de A não lê/escreve/baixa/exporta recurso de B, inclusive por sub-recurso, dashboard e relatório.
- Compartilhamento concede apenas `view`, `edit` ou `manage` definido; não permite escalar permissão.

## 4. Leads e importação

- Lead não convertido não possui conversão; lead convertido possui `converted_at` e linha em `lead_conversions`.
- Conversão cria oportunidade com mesmo lead e organização, histórico e status na mesma transação.
- Duas conversões simultâneas do mesmo lead produzem uma única oportunidade.
- Retry com mesma `Idempotency-Key` e corpo igual retorna resultado original.
- Mesma chave com corpo diferente retorna conflito.
- Histórico lista transições, interações e conversão em ordem temporal estável.
- Importação testa cabeçalho inválido, mapeamento, linha vazia, duplicidade, falha parcial, retry e idempotência.
- `imported` exige lead e `processed_at`; `failed` exige erros e `processed_at`; `pending` não pode ter `processed_at`.

## 5. Imóveis, proprietários, autorização e arquivos

- Filtros por cidade/bairro/UF/CEP usam colunas normalizadas.
- FK impede proprietário, arquivo, autorização, mídia e membro de outra organização.
- Soma de participações de proprietários não ultrapassa 100%, inclusive com duas gravações concorrentes.
- Apenas um proprietário principal por imóvel.
- Autorização vencida, revogada ou incompatível com modalidade impede publicação/oferta.
- Upload valida tamanho, MIME real, extensão, checksum e estado de quarentena.
- Download exige autorização atual; URL temporária expira; arquivo privado não pode ser enumerado.
- Remoção de mídia não apaga arquivo compartilhado/referenciado sem política explícita.

## 6. Funis e oportunidades

- Etapa pertence ao funil da oportunidade e ao mesmo tenant.
- Histórico só aceita etapas do mesmo funil.
- Status `open/won/lost` deve corresponder a etapa `open/won/lost`.
- Oportunidade perdida exige motivo; datas de ganho/perda são mutuamente coerentes.
- Mudança de etapa e histórico são atômicos.
- Duas chamadas de fechamento simultâneas não criam duas transações.
- Lead convertido não pode ser convertido novamente.

## 7. Propostas, transações e comissões

- Transições inválidas de proposta são rejeitadas; aceite/recusa exigem envio prévio e timestamp.
- Venda: no máximo uma transação confirmada por oportunidade.
- Locação: início obrigatório, fim não anterior ao início, renovação vinculada ao contrato anterior.
- Períodos de locação não podem se sobrepor indevidamente; testar concorrência no mesmo imóvel/contrato.
- `commission_total_amount` não pode ser negativo.
- Soma de comissões ativas não ultrapassa total disponível, inclusive sob concorrência.
- Comissão percentual exige percentual válido; fixa não recebe percentual.
- Comissão paga exige `paid_at`; pagamento não pode ser repetido nem apagado.
- Cancelamento preserva histórico e pagamentos já realizados.
- Todos os valores monetários da API são strings decimais e não sofrem arredondamento binário.

## 8. Agenda, notificações e campos personalizados

- Agenda agrega atividades e visitas sem duplicar a mesma entidade.
- Fuso horário e limites de intervalo são testados.
- Membro só lê/edita suas notificações.
- Desativar campo personalizado preserva valores existentes.
- Alterar tipo de campo usado exige migração/conversão explícita.
- Valores tipados não podem ser associados a entidade de tipo diferente.

## 9. Frontend e acessibilidade

- Formulários validam com schemas compartilhados e mostram erros associados aos campos.
- Estados loading, empty, error e success cobertos.
- Navegação por teclado e foco visível.
- Axe sem violações críticas/serias nas telas principais.
- Testes em viewport mobile, tablet e desktop; Light/Dark.
- PWA não armazena dados privados/autenticados em cache offline.

## 10. Contratos e CI

- Validar `02_openapi.yaml` sintaticamente.
- Validar referências e schemas sem referências quebradas.
- Comparar schemas Zod com OpenAPI gerado.
- Testar status HTTP, envelopes, erros e paginação.
- Cada endpoint implementado deve ter teste de autorização e ao menos um cenário negativo.
- CI bloqueia merge quando testes de banco, contratos ou segurança críticos falham.

## 11. Critérios de liberação

**Não liberar módulo comercial** sem:
- migration aprovada em PostgreSQL real;
- testes de isolamento multi-tenant;
- testes de permissão e acesso a registros;
- testes de sucesso, erro e concorrência da regra central;
- contrato OpenAPI/Zod validado;
- logs sem segredos/dados sensíveis;
- revisão de UX responsiva e acessível.

Cobertura sugerida como meta inicial: 80% de linhas nos services/repositories, 90% nas regras críticas. Essas metas não substituem os testes de invariantes listados acima.

## 12. Gates de liberação

**Status:** plano de testes revisado; execução dos testes e validação em PostgreSQL ainda pendentes.

- PRD: rastreabilidade final RF/RN → endpoint → tabela → teste.
- Documento 01: executar DDL final 1.0 em PostgreSQL real.
- Documento 02: validar OpenAPI e schemas Zod no CI.
- Documento 03: validar build e conectividade no Google AI Studio.
- Documento 04: inspecionar telas reais e contraste.
- Documento 05: estimar e acompanhar execução das tarefas.
