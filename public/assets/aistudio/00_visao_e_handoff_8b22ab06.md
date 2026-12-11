# CRM Imobiliário — visão do produto e instruções de implementação
## Especificação final 1.0

## Objetivo

Construir um CRM imobiliário SaaS genérico para corretores autônomos e pequenas equipes, cobrindo compra, venda e locação. O produto deve organizar leads, contatos, imóveis, proprietários, oportunidades, rotina comercial, documentos e indicadores. Deve suportar múltiplas organizações desde o início, mesmo que o primeiro uso seja por uma equipe pequena.

## Princípios

1. Multi-tenant desde o início, com isolamento rigoroso por organização.
2. Web responsivo + PWA; sem aplicativo nativo no primeiro release.
3. Entrada manual e importação CSV autorizada; integrações automáticas ficam fora do primeiro release.
4. Imóveis podem ser próprios, captados via imobiliária, parceiros ou terceiros; visibilidade individual e compartilhamento seletivo.
5. O CRM não pode presumir que todo lead veio de um único canal: registrar origem e permitir indicação, WhatsApp, Instagram, portal, carteira, agência ou outros.
6. Toda ação comercial relevante tem responsável, data, status e histórico.
7. Dados pessoais e documentos são privados; aplicar minimização, controle de acesso, retenção e trilha de auditoria conforme LGPD.

## Stack obrigatória

- Frontend: React + Vite + JavaScript + CSS.
- Backend: Node.js + Express.
- Banco: PostgreSQL + `pg`.
- Validação: Zod compartilhado em npm workspaces.
- Arquitetura: monólito modular; sem microserviços no MVP.
- Não usar TypeScript, Tailwind ou ORM. Não introduzir outra stack sem autorização explícita.

## Módulos

Autenticação; organizações e membros; contatos; leads e fontes; importação; imóveis; proprietários; autorizações; atribuições e compartilhamentos; arquivos; funis; oportunidades; atividades; agenda e visitas; interações; propostas; transações; renovações; comissões; notificações; relatórios; campos personalizados; auditoria; configurações.

## Escopo do primeiro release

Implementar primeiro autenticação/organizações, contatos, leads/conversão/importação, imóveis/proprietários/autorizações/arquivos, funis/oportunidades, atividades/visitas/interações e dashboard operacional. Propostas, transações, renovações e comissões ficam previstos na arquitetura, mas não devem ser liberados sem concluir testes financeiros e de autorização. Integrações automáticas e sincronização offline de dados privados ficam fora.

## Ordem obrigatória de implementação

1. Ler integralmente os Documentos 01–07 e este documento.
2. Criar monorepo e workspaces conforme Documento 03.
3. Configurar PostgreSQL e executar `01_banco_de_dados.sql` apenas em banco vazio.
4. Implementar runner de migrations com lock e SHA-256; baseline aplicada torna-se imutável.
5. Implementar contracts Zod (Create/Patch/Response) e validar contra `02_openapi.yaml`.
6. Implementar sessão segura, CSRF, organização ativa, permissões e isolamento tenant.
7. Implementar módulos na ordem do backlog.
8. Executar os testes do Documento 06 antes de habilitar cada módulo.
9. Implementar interface conforme tokens e componentes do Documento 04.
10. Só liberar produção após todos os gates de banco, contratos, segurança, UX e backup.

## Regras para o agente de desenvolvimento

- Não inventar requisitos nem alterar regras normativas. Em caso de conflito, prevalece Documento 07, depois Documento 01 (banco), Documento 02 (API), Documento 03 (arquitetura), Documento 04 (UI), Documento 05 (ordem de execução) e Documento 06 (aceite).
- Não gerar uma aplicação demonstrativa com dados hardcoded como se fosse produto funcional. Persistência real via API/PostgreSQL é obrigatória.
- Não criar endpoints sem contrato, schema Zod, autorização e teste.
- Não usar dados de uma organização em outra, nem mesmo em buscas, contadores, dashboards, relatórios, exportações, jobs ou arquivos.
- Não armazenar tokens/sessões em localStorage. Não expor chaves, URLs permanentes ou storage keys.
- Não implementar offline para dados privados.
- Não apagar histórico financeiro/auditoria.
- Se uma dependência externa não estiver configurada, construir interface de integração por adaptador e deixar a função explicitamente indisponível; não simular sucesso.
- Não parar após criar telas: completar API, banco, validação, testes e estados de erro.

## Definição de pronto do produto

O CRM está pronto para release quando os fluxos do primeiro release forem executáveis de ponta a ponta com persistência PostgreSQL, permissões, isolamento entre organizações, auditoria, responsividade, acessibilidade básica, backup/restauração e testes automatizados aprovados.
