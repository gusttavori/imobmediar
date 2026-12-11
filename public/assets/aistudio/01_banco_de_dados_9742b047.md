# Documento 01 — DDL SQL completo
## CRM Imobiliário | Versão 1.0

**Status:** consolidação técnica para validação em PostgreSQL 15+. Não declarar pronto para produção antes da execução real e dos testes de integração.  
**Banco:** PostgreSQL 15+  
**Identificadores:** UUID  
**Backend:** Node.js + Express + `pg`  
**Arquitetura:** monólito modular, multi-tenant por organização.

## 1. Objetivo e escopo

Esta versão substitui o DDL 1.1 como referência de implementação. O esquema atende corretores autônomos e equipes, múltiplas organizações por usuário, compra, venda e locação, leads, contatos, imóveis, carteiras individuais, compartilhamento seletivo, funis, oportunidades, atividades, visitas, propostas, transações, comissões, importação CSV, arquivos privados e evolução SaaS.

O SQL executável está no arquivo `documento_01_ddl_v1_2.sql`. Ele é um baseline para banco vazio, não uma migration incremental para uma instalação 1.1 já populada.

## 2. Decisões consolidadas

| Tema | Decisão |
|---|---|
| Multi-tenancy | FKs compostas para impedir relações entre organizações diferentes; autorização no serviço continua obrigatória |
| Usuários | Cadastro global, vínculo por `organization_members`; e-mail armazenado normalizado em minúsculas |
| Sessões | Hash do token, expiração/revogação e FK composta que garante organização ativa pertencente ao usuário |
| Recuperação de senha | `password_reset_tokens`, armazenando somente hash, expiração e uso/revogação |
| Leads | Um lead pode gerar no máximo uma oportunidade por fluxo de conversão; `lead_conversions` persiste o vínculo |
| Histórico de leads | `lead_status_history`, complementado por interações e eventos de conversão |
| Funis | Etapa pertence ao funil; histórico de etapa também referencia o mesmo funil |
| Oportunidades | Estado terminal deve corresponder ao tipo da etapa; trigger valida a coerência |
| Imóveis | Cidade, bairro, UF e CEP em colunas consultáveis; demais detalhes em `address` JSONB |
| Autorizações | `property_authorizations` é a fonte de verdade da autorização de publicação/comercialização |
| Transações | Venda confirmada única por oportunidade; locação aceita períodos e renovações identificadas |
| Comissões | `transactions.commission_total_amount` define o teto financeiro; soma das comissões validada em transação com lock |
| Campos personalizados | `is_active` permite desativação sem apagar valores históricos |
| Importação | `lead_import_rows` registra status e erros por linha, com invariantes de estado |
| Arquivos | Metadados centralizados; conteúdo em storage privado, fora do banco |

## 3. Entidades

O DDL contém 44 tabelas:

- **Organização e acesso:** `organizations`, `users`, `roles`, `permissions`, `role_permissions`, `organization_members`, `organization_invitations`, `user_sessions`, `password_reset_tokens`.
- **Contatos e captação:** `contacts`, `contact_roles`, `lead_sources`, `leads`, `lead_imports`, `lead_import_rows`, `lead_conversions`, `lead_status_history`.
- **Arquivos:** `files`.
- **Imóveis:** `properties`, `property_owners`, `property_sources`, `property_authorizations`, `property_assignments`, `property_media`.
- **Negociação:** `pipelines`, `pipeline_stages`, `opportunities`, `opportunity_contacts`, `opportunity_properties`, `opportunity_participants`, `opportunity_stage_history`.
- **Rotina:** `activities`, `visits`, `interactions`.
- **Fechamento:** `proposals`, `transactions`, `commissions`.
- **Acesso e configuração:** `entity_shares`, `notifications`, `custom_fields`, `custom_field_values`, `audit_logs`, `idempotency_keys`.
- **Infraestrutura:** `schema_migrations`.

## 4. Correções incorporadas desde 1.1

1. Criada `lead_conversions`, com unicidade por lead e oportunidade e FK que exige que a oportunidade tenha sido originada daquele lead.
2. Criada `lead_status_history` para transições auditáveis de status.
3. Criada `password_reset_tokens` para recuperação de senha segura.
4. Sessões agora só podem apontar para organização da qual o usuário é membro.
5. Chaves de idempotência agora exigem vínculo usuário-organização válido.
6. `custom_fields` ganhou `is_active` e `updated_at`.
7. `transactions` ganhou `commission_total_amount`, período contratual e vínculo de renovação.
8. Índice parcial impede mais de uma venda confirmada por oportunidade.
9. Histórico de etapa passou a validar o mesmo funil da oportunidade.
10. Trigger valida coerência entre `opportunities.status` e `pipeline_stages.stage_type`; etapas possuem `is_active` e funil default é único por modalidade.
11. `lead_import_rows` impede estado importado sem lead, falha sem erro e estado final sem processamento.
12. Endereço de imóvel ganhou campos indexáveis `city`, `neighborhood`, `state` e `postal_code`.
13. Estados de lead, oportunidade, proposta e convite passaram a exigir timestamps compatíveis.
14. E-mail de usuário e convite é normalizado e protegido contra duplicidade por caixa.
15. Entidades editáveis relevantes ganharam `updated_at` e triggers.
16. Baseline registra a versão inicial em `schema_migrations`.

## 5. Regras obrigatórias na camada de serviço

As constraints não substituem a lógica transacional. Implementar:

- **Proprietários:** bloquear `properties` com `SELECT ... FOR UPDATE`; somar participações e rejeitar total acima de 100%.
- **Comissões:** bloquear `transactions`; somar valores não cancelados e rejeitar distribuição acima de `commission_total_amount`. Para `percentage`, calcular `amount` sobre o total de comissão disponível; para `fixed`, exigir `percentage = NULL`.
- **Conversão:** bloquear o lead, criar oportunidade e `lead_conversions`, atualizar status/timestamp e registrar histórico na mesma transação.
- **Mudança de etapa:** bloquear oportunidade; validar transição; atualizar estado, etapa e `opportunity_stage_history` na mesma transação.
- **Fechamento:** marcar oportunidade como ganha, criar transação e registrar evento de auditoria em uma transação idempotente.
- **Renovação:** somente para locação; registrar datas de vigência e `renewal_of_transaction_id`; validar sobreposição de períodos e estado do contrato anterior.
- **Autorização:** não publicar/ofertar imóvel de terceiro sem autorização válida para modalidade e período correspondentes.
- **Finalidade:** compatibilizar `properties.purpose`, `opportunities.operation_type` e `transactions.transaction_type`.
- **Arquivos:** verificar MIME real, extensão, tamanho, checksum, antivírus/quarentena e autorização de acesso.
- **Idempotência:** chave única por organização/usuário; mesma chave + mesmo hash retorna resultado anterior; hash diferente gera conflito; concorrência deve ser serializada.
- **Acesso:** todas as consultas aplicam organização, permissão funcional e ACL/compartilhamento. Não confiar em `organization_id` enviado pelo cliente.
- **Histórico:** interações, status e auditoria são append-only para usuários comuns; correções devem ser eventos complementares.

## 6. Contrato de endereço de imóvel

`properties.address` mantém dados de logradouro e complemento. Os filtros usam colunas normalizadas:

```json
{
  "street": "Rua Exemplo",
  "number": "120",
  "complement": "Apto 302",
  "reference": "Próximo à praça"
}
```

Campos separados:
- `city`: cidade;
- `neighborhood`: bairro;
- `state`: UF em duas letras maiúsculas;
- `postal_code`: CEP normalizado.

Não duplicar cidade/bairro dentro de JSONB e nas colunas como fontes concorrentes. A API grava e lê os campos normalizados e o objeto complementar de forma coordenada.

## 7. Política de transações

- **Venda:** no máximo uma transação confirmada por oportunidade, garantida por índice parcial.
- **Locação:** pode haver transações de períodos diferentes; `contract_start_date` é obrigatório e `contract_end_date` não pode antecedê-la. Renovação referencia o contrato anterior.
- **Comissão:** o teto é `commission_total_amount`. A soma de `commissions.amount` não pode ultrapassar esse valor. Para cálculo percentual, `amount` corresponde a `commission_total_amount × percentage / 100`; a soma de valores ativos nunca pode ultrapassar o teto.
- **Cancelamento:** preservar registros e histórico; cancelamento não apaga comissões pagas nem eventos anteriores.

## 8. Migrations

O arquivo é um baseline de instalação em banco vazio. Para a evolução, criar migrations numeradas e imutáveis, por exemplo:

1. `001_initial_schema_v1_2.sql`
2. `002_indexes_and_query_tuning.sql`
3. `003_future_integrations.sql`

O runner deve usar lock, checksum, transação quando possível, registro em `schema_migrations` e falha segura. O baseline insere a versão `001` com checksum nulo dentro da própria transação; após o commit, o runner calcula e grava o checksum, e qualquer execução futura deve rejeitar divergência. Nunca editar migration já aplicada; criar uma migration corretiva.

## 9. Correção 1.0 — cobertura de `updated_at`

A revisão identificou que cinco tabelas recebiam triggers que tentavam atualizar uma coluna inexistente. A versão 1.0 adiciona `updated_at` em `lead_imports`, `lead_import_rows`, `files`, `property_owners` e `property_media`, mantendo a rotina dinâmica consistente. A versão 1.0 substitui o baseline 1.2 para novas instalações; não aplicar sobre banco já criado sem migration incremental específica.

## 10. Validação técnica executada nesta revisão

Verificações estáticas realizadas no SQL:

- 44 tabelas detectadas;
- 91 declarações de FKs;
- 45 índices explícitos;
- referências entre tabelas verificadas quanto à existência e ordem de criação;
- colunas referenciadas verificadas;
- chaves primárias/únicas de destino verificadas pelo analisador estrutural;
- uma transação `BEGIN`/`COMMIT` no baseline;
- verificações específicas para os novos objetos e invariantes.

**Limitação importante:** não há cliente/servidor PostgreSQL disponível neste ambiente. Portanto, não foi possível executar `psql`, criar o banco, validar o comportamento do PL/pgSQL ou rodar testes de concorrência. O arquivo está revisado estaticamente, mas ainda precisa passar por execução real em PostgreSQL 15+ antes de liberar persistência funcional.

## 11. Critérios de aceite do Documento 01

- [x] Modelo revisado e decisões explícitas.
- [x] Novas estruturas para conversão, histórico e recuperação de senha.
- [x] Integridade multi-organização reforçada.
- [x] Regras de transações, comissões e locação definidas.
- [x] Endereço consultável e estados com timestamps.
- [x] Verificação estática estrutural concluída.
- [ ] Execução em PostgreSQL 15+ limpo.
- [ ] Testes automatizados de constraints, migrations e concorrência.
- [ ] Backup e restauração validados.

**Status:** pronto para validação em PostgreSQL de desenvolvimento; ainda não aprovado para implementação funcional conectada nem produção.

## 12. Próximos documentos

1. **Documento 02 — API REST v1.2:** alinhado a este esquema e acompanhado de OpenAPI 3.1.
2. **Documento 03 — Estrutura de pastas:** atualizar workspaces, pacote compartilhado e módulos.
3. **Documento 05 — Backlog:** incluir as tarefas DB/API e gates de segurança.
4. **Documento 06 — Testes:** cobrir invariantes, concorrência, migrations e fluxos críticos.
5. **Documento 04 — Design System:** validação visual em telas reais, sem bloqueio de banco/API.


## Regras de integridade complementares

As regras de soma de titularidade, alocação de comissões, renovação de locação e autorização por modalidade são garantidas por serviços transacionais no backend, conforme o Documento 07. Não confiar em validação do cliente. Os serviços devem usar `SELECT ... FOR UPDATE` na linha-pai apropriada.

**Baseline:** aplicar somente em banco PostgreSQL vazio. Para qualquer banco que já tenha recebido outro schema, fazer backup e planejar migração específica; não reaplicar este arquivo.
