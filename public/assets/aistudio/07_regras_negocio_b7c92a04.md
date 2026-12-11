# Documento 07 — Regras de negócio e decisões de contrato

**Produto:** CRM Imobiliário SaaS  
**Versão:** 1.0  
**Data:** 06/12/2026  
**Status:** Proposta normativa para consolidar os Documentos 01 (Banco de Dados) e 02 (API)

---

## 1. Objetivo e precedência

Este documento transforma lacunas identificadas na auditoria em regras verificáveis. As regras abaixo devem ser tratadas como fonte normativa para implementação, testes e atualização dos contratos SQL/OpenAPI/Zod.

Em caso de divergência, a regra de negócio deste documento prevalece sobre descrições genéricas anteriores. A implementação não deve inventar comportamentos diferentes para resolver ambiguidades.

## 2. Proprietários e percentuais de titularidade

### RN-OWN-01 — Percentuais individuais
- `ownership_percentage` aceita `NULL` quando a participação ainda não foi informada.
- Quando preenchido, deve estar entre 0,01% e 100,00%. Zero não representa uma participação válida.
- A soma dos percentuais informados para um imóvel não pode ultrapassar 100,00%.
- Não é obrigatório que a soma seja exatamente 100%, pois pode haver titulares ainda não cadastrados ou participações desconhecidas.

### RN-OWN-02 — Consistência transacional
Toda criação, alteração ou remoção de vínculo de proprietário deve:
1. iniciar transação;
2. bloquear a linha do imóvel com `SELECT ... FOR UPDATE`;
3. carregar os percentuais existentes, aplicando a alteração pretendida;
4. validar a soma dos percentuais não nulos;
5. persistir somente se a soma for menor ou igual a 100,00%;
6. confirmar a transação.

A validação deve ser repetida no servidor; não confiar em cálculo feito pelo navegador. Erro de conflito deve retornar HTTP 409 com código estável `OWNERSHIP_PERCENTAGE_EXCEEDED`.

## 3. Autorizações de comercialização e publicação

### RN-AUTH-01 — Modalidades cobertas
- `sale` cobre somente venda.
- `rent` cobre somente locação.
- `sale_and_rent` cobre venda e locação.
- `publication` autoriza publicação/divulgação, mas não substitui autorização para venda ou locação.
- `other` não concede autorização automática para nenhuma modalidade comercial.

### RN-AUTH-02 — Vigência
Uma autorização está vigente na data de referência quando:
- `status = 'authorized'`;
- `valid_from` é nulo ou menor/igual à data de referência;
- `expires_at` é nulo ou maior/igual à data de referência.

A data final é inclusiva. Uma autorização sem `valid_from` vale desde o início do histórico registrado; sem `expires_at`, não possui vencimento automático.

### RN-AUTH-03 — Resultado por modalidade
Uma propriedade pode ser considerada autorizada para venda ou locação se existir ao menos um registro vigente e autorizado que cubra a modalidade solicitada. Registros `pending`, `denied`, `expired` ou `revoked` não concedem autorização.

`not_required` somente dispensa a autorização quando o registro estiver associado explicitamente à modalidade correspondente (`sale`, `rent` ou `sale_and_rent`). Não se aplica a `publication` nem a `other`.

A existência de uma autorização válida não é anulada automaticamente por outro registro pendente, negado ou revogado. A revogação afeta o registro revogado; se houver outra autorização válida independente, ela continua válida. A interface deve exibir todas as autorizações relevantes e a origem documental para evitar falsa impressão de exclusividade.

### RN-AUTH-04 — Bloqueio de operação
- Sem autorização válida ou dispensa explícita, a propriedade pode ser cadastrada e trabalhada internamente, mas não pode ser marcada como pronta para divulgação/comercialização na modalidade correspondente.
- A API deve retornar HTTP 409 com código `PROPERTY_AUTHORIZATION_REQUIRED` ao tentar publicar ou avançar uma operação que exija autorização.
- A regra deve ser aplicada no backend, inclusive em importações e ações em lote.

## 4. Comissões

### RN-COM-01 — Limite total
A soma dos valores de comissões com status diferente de `cancelled`, vinculadas à transação, não pode ultrapassar `commission_total_amount`.

`pending`, `approved` e `paid` comprometem o total. `cancelled` deixa de comprometer o total. O pagamento não libera novamente o valor para redistribuição.

### RN-COM-02 — Concorrência e cálculo
Toda criação, alteração, aprovação, cancelamento ou pagamento deve bloquear a linha da transação com `SELECT ... FOR UPDATE`, recalcular o total comprometido e validar o limite antes de persistir.

- `amount` é o valor monetário efetivo da comissão, armazenado com duas casas decimais.
- `percentage` é informativo/regra de cálculo e não substitui `amount` como valor contabilizado.
- Arredondamento monetário deve ocorrer no servidor para duas casas decimais.
- Alterar `commission_total_amount` para valor inferior ao total já comprometido deve ser rejeitado com HTTP 409 (`COMMISSION_TOTAL_BELOW_ALLOCATED`).
- Excesso de alocação deve retornar HTTP 409 (`COMMISSION_ALLOCATION_EXCEEDED`).

### RN-COM-03 — Transições de status
- `pending` → `approved` ou `cancelled`.
- `approved` → `paid` ou `cancelled`.
- `paid` é estado final; correção financeira posterior deve ser registrada por lançamento de ajuste/estorno, sem apagar o histórico de pagamento.
- `cancelled` é estado final; para reativar uma divisão, criar nova comissão.
- `paid_at` é preenchido exclusivamente ao transicionar para `paid` e removido apenas se a transição for revertida por procedimento administrativo auditado antes da confirmação financeira. A API comum não oferece reversão de pagamento.

## 5. Renovação de locações

### RN-REN-01 — Elegibilidade
Uma renovação somente pode referenciar uma transação de origem que:
- pertença à mesma organização;
- tenha `transaction_type = 'rent'`;
- esteja `status = 'confirmed'`;
- tenha `contract_end_date` preenchida;
- pertença à mesma propriedade;
- esteja vinculada à mesma oportunidade comercial.

A transação renovada também deve ser do tipo `rent`, para a mesma propriedade e oportunidade.

### RN-REN-02 — Datas e continuidade
- `contract_start_date` da renovação deve ser posterior à `contract_end_date` da transação de origem.
- Para continuidade sem intervalo, a data de início deve ser o dia seguinte ao término anterior.
- Intervalo entre contratos é permitido e deve ser explícito; sobreposição não é permitida.
- A renovação não altera nem sobrescreve o contrato anterior.

### RN-REN-03 — Unicidade, cadeia e concorrência
- Uma transação de locação pode ter no máximo uma renovação direta confirmada.
- A renovação deve apontar para a transação imediatamente anterior da cadeia; não pode apontar para uma transação futura nem criar ciclo.
- A criação/confirmacão da renovação deve bloquear a transação de origem e validar novamente elegibilidade, unicidade e datas dentro da mesma transação SQL.
- Renovação de contrato cancelado ou sem data final é proibida.
- Erros de elegibilidade, sobreposição ou duplicidade retornam HTTP 409 com códigos `RENEWAL_SOURCE_INVALID`, `RENTAL_PERIOD_OVERLAP` ou `RENEWAL_ALREADY_EXISTS`.

## 6. Campos personalizados

### RN-CF-01 — Transporte na API
Os valores personalizados serão transportados embutidos nos requests e responses dos recursos compatíveis, sob a propriedade `customFieldValues`.

Formato de cada item:
- `fieldId`: UUID do campo personalizado;
- `value`: valor JSON correspondente ao tipo configurado no campo.

A API não aceitará `organizationId`, `entityType` ou IDs de entidades-alvo dentro do item; esses dados são determinados pelo contexto autenticado e pelo recurso da rota.

### RN-CF-02 — Validação
- O campo deve existir, estar ativo e pertencer à mesma organização.
- `entity_type` do campo deve corresponder ao recurso (contact, property, lead ou opportunity).
- O valor deve respeitar tipo, obrigatoriedade, opções e limites definidos na configuração do campo.
- Campos inativos continuam preservados nos registros antigos, mas não podem receber novos valores nem ser alterados por requests comuns.
- Omitir `customFieldValues` em PATCH significa não alterar valores existentes.
- Enviar `customFieldValues: []` significa não alterar nenhum valor? **Não**: significa limpar todos os valores editáveis daquele recurso. Para evitar remoção acidental, a API deve preferir operação explícita de substituição e documentar essa semântica; o comportamento normativo é substituição integral quando a propriedade estiver presente.
- Para limpar um valor individual, enviar `value: null` para o respectivo `fieldId`, desde que o campo não seja obrigatório.

### RN-CF-03 — Atomicidade
A gravação do recurso principal e dos valores personalizados deve ocorrer na mesma transação. Se qualquer valor falhar, nenhuma parte da atualização deve ser persistida.

## 7. PATCH e contratos de escrita

### RN-API-01 — Atualização parcial
Todo endpoint `PATCH` deve aceitar somente os campos editáveis enviados pelo cliente. Todos os campos de escrita são opcionais no schema de PATCH, mas pelo menos um campo atualizável deve ser informado.

Não reutilizar diretamente schema de criação com campos obrigatórios. Criar schemas separados `Create`, `Patch` e `Response` (ou composições equivalentes verificáveis).

### RN-API-02 — Proteção de propriedades
Schemas de escrita devem rejeitar propriedades desconhecidas (`strict`), incluindo `id`, `organizationId`, `createdAt`, `updatedAt`, campos de auditoria e dados de relacionamento que não pertençam à rota.

### RN-API-03 — Respostas
Toda operação deve documentar envelope, status de sucesso, erros esperados e formato de paginação. Valores monetários devem ser serializados como strings decimais com duas casas, para evitar perda de precisão em JavaScript.

## 8. Isolamento multi-tenant e segurança

### RN-SEC-01 — Estratégia
A versão inicial utilizará isolamento multi-tenant na camada de aplicação, sem Row-Level Security (RLS) no PostgreSQL. Essa decisão reduz a complexidade operacional inicial, mas exige controles obrigatórios:
- `organization_id` obtido exclusivamente da sessão/membership autenticada, nunca do body;
- toda consulta, atualização e exclusão de entidade tenant-scoped filtrada por `organization_id`;
- FKs compostas preservadas para relacionamentos entre entidades da organização;
- repositories recebem contexto de organização obrigatório;
- testes negativos de acesso cruzado para cada módulo e ação;
- transações e jobs em background carregam explicitamente o contexto da organização;
- rotas administrativas globais ficam isoladas e autorizadas por permissão específica.

A adoção futura de RLS pode ser feita como defesa em profundidade, sem alterar o contrato público da API.

## 9. Migrações e integridade operacional

### RN-DB-01 — Imutabilidade
Migration aplicada nunca deve ser editada. Correções posteriores devem ser migrations novas, com versão, checksum e rollback/estratégia de recuperação documentados.

### RN-DB-02 — Checksum
O runner calcula SHA-256 do arquivo antes da execução, registra o checksum e compara com o valor armazenado em toda inicialização. Divergência em migration já aplicada interrompe o processo com erro explícito.

### RN-DB-03 — Atomicidade
Sempre que suportado, cada migration deve executar em transação. O runner deve registrar migration e checksum na mesma transação do DDL. Para operações não transacionais, documentar procedimento de recuperação idempotente.

## 10. Histórico e auditoria

### RN-AUD-01 — Fonte do histórico
O histórico de uma entidade é uma visão cronológica composta por:
- interações registradas pelo usuário (ligações, mensagens, reuniões, visitas e observações);
- mudanças relevantes de estado e campos, oriundas de `audit_logs`;
- eventos de relacionamento relevantes (atribuição, compartilhamento, vínculo/desvínculo).

Não duplicar o mesmo evento em `interactions` e `audit_logs`. `audit_logs` registra mudança técnica/de estado; `interactions` registra atividade comercial humana.

### RN-AUD-02 — Imutabilidade
Eventos de auditoria são append-only na aplicação. Correções são novos eventos, não atualização ou exclusão do evento original, respeitando política LGPD e retenção definida.

## 11. Critérios mínimos de aceite

A implementação só pode ser considerada conforme quando testes automatizados comprovarem:
1. concorrência na soma de percentuais de proprietários;
2. concorrência na alocação de comissões;
3. renovação inválida, duplicada, sobreposta e com cadeia circular rejeitada;
4. autorização correta por modalidade, status e vigência;
5. campos personalizados validados por tipo, organização e entidade;
6. PATCH parcial sem permitir propriedades internas;
7. isolamento entre organizações em leitura, escrita, exclusão, importação e jobs;
8. checksum de migration validado e migration já aplicada não reexecutada;
9. histórico sem duplicação de eventos;
10. valores monetários preservados sem arredondamento indevido.

## 12. Impacto nos documentos existentes

| Documento | Atualização obrigatória |
|---|---|
| 01 — Banco de Dados | Restrições/checks e índices para renovações; estratégia transacional para proprietários/comissões; avaliar trigger/constraint para sobreposição; migration incremental sobre 1.2.1. |
| 02 — API | Schemas/rotas de customFieldValues; schemas PATCH próprios; request bodies das ações que recebem dados; códigos de conflito e respostas completas. |
| 03 — Estrutura | Localizar serviço compartilhado de campos personalizados, política de tenant context e histórico composto. |
| 04 — Design System | Estados de autorização, comissão, locação e campos personalizados; mensagens de conflito e confirmação de ações destrutivas. |
| 05 — Backlog | Incluir testes concorrentes, renovação, autorização e custom fields; confirmar escopo de propostas/transações/comissões no MVP. |
| 06 — Testes | Converter todos os critérios da seção 11 em casos automatizados de integração/concorrência/segurança. |

## 13. Decisões ainda dependentes de validação técnica

As regras deste documento fecham o comportamento funcional proposto, mas não substituem validação real. Permanecem pendentes:
- executar baseline e migrations em PostgreSQL real;
- escolher e configurar runner de migrations;
- gerar OpenAPI a partir dos schemas Zod ou automatizar prova de equivalência;
- validar formalmente OpenAPI 3.1;
- executar testes concorrentes e multi-tenant;
- aprovar se propostas, transações e comissões fazem parte do MVP inicial ou de uma fase posterior.

