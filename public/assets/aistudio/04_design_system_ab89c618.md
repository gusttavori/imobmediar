# Documento 04 — Design System
## CRM Imobiliário | Especificação final 1.0

**Status:** direção visual congelada para implementação. A conformidade visual real será verificada nos testes de interface; este documento define tokens e comportamento normativos.

## 1. Direção

SaaS imobiliário profissional, confiável, organizado e contemporâneo. Light Mode é o padrão; Dark Mode é suportado. Tipografia Inter. Interface desktop-first responsiva, sem sacrificar a experiência mobile. A cor primária é azul, com estados semânticos consistentes. Evitar gradientes decorativos, excesso de sombras e excesso de informação por card.

## 2. Tokens de cor

| Token | Light | Dark | Uso |
|---|---|---|---|
| `bg.canvas` | `#F7F9FC` | `#0B1220` | Fundo geral |
| `bg.surface` | `#FFFFFF` | `#111B2E` | Cards e painéis |
| `bg.subtle` | `#EEF2F7` | `#1A2740` | Superfícies secundárias |
| `text.primary` | `#172033` | `#F3F6FC` | Texto principal |
| `text.secondary` | `#5B667A` | `#A9B5C9` | Texto auxiliar |
| `border.default` | `#DCE3ED` | `#293750` | Bordas |
| `brand.primary` | `#2563EB` | `#60A5FA` | Ação primária e links |
| `brand.hover` | `#1D4ED8` | `#93C5FD` | Hover |
| `state.success` | `#15803D` | `#4ADE80` | Sucesso |
| `state.warning` | `#B45309` | `#FBBF24` | Atenção |
| `state.danger` | `#B91C1C` | `#F87171` | Erro e destrutivo |
| `state.info` | `#0369A1` | `#38BDF8` | Informação |

Texto normal deve atingir contraste WCAG AA (4.5:1); componentes gráficos e texto grande, no mínimo 3:1. Se uma combinação falhar, ajustar o tom no componente, não reduzir o contraste.

## 3. Tipografia e escala

- Família: Inter, fallback `system-ui, sans-serif`.
- Escala: 12, 14, 16, 20, 24, 30 e 36 px.
- Corpo padrão: 14 px em tabelas/densidade operacional e 16 px em formulários/conteúdo.
- Peso: 400 regular, 500 medium, 600 semibold, 700 bold.
- Altura de linha: 1.4 para corpo; 1.2 para títulos.

## 4. Espaçamento, raio e elevação

- Base de espaçamento: 4 px; escala recomendada 4, 8, 12, 16, 20, 24, 32, 40, 48.
- Raios: 6 px (controles), 10 px (cards), 14 px (modais/painéis).
- Bordas de 1 px; sombras discretas apenas para menus, popovers e modais.
- Conteúdo desktop com largura fluida e limite de leitura; formulários extensos usam colunas apenas quando houver ganho real.

## 5. Componentes obrigatórios

- Botões: primary, secondary, ghost, danger; tamanhos sm/md/lg; estados hover, focus-visible, active, disabled e loading.
- Campos: label persistente, hint, erro associado, required visível; nunca depender de placeholder como rótulo.
- Tabelas: cabeçalho claro, ordenação explícita, filtros, paginação, seleção em lote com confirmação; mobile usa cards ou tabela com rolagem controlada.
- Cards de imóvel: imagem, finalidade/modalidade, título, localização, preço, status e responsável; imagem sem proporção variável dentro da mesma listagem.
- Kanban: colunas por etapa, contagem e valor agregado; arrastar e soltar com alternativa acessível via menu/teclado.
- Badges: status textual + cor; cor nunca é o único indicador.
- Modal/drawer: foco preso, Escape quando seguro, retorno de foco ao acionador.
- Toast: feedback breve; erro persistente deve permanecer junto ao contexto.
- Skeleton, empty state, error state e loading state em todas as telas de listagem.

## 6. Layout e navegação

Desktop: navegação lateral persistente, topo com busca/contexto da organização/usuário, área de conteúdo. Mobile: navegação compacta, ações primárias acessíveis e filtros em drawer; tabelas extensas tornam-se cards ou listas responsivas.

Telas mínimas: login, cadastro, seleção de organização, dashboard, contatos, leads, importação, imóveis, detalhe de imóvel, funil Kanban, oportunidade, agenda/visitas, arquivos, membros e configurações. Propostas e comissões seguem os mesmos padrões de formulário, status e histórico quando habilitadas.

## 7. Padrões de UX e acessibilidade

- Navegação por teclado, foco visível e ordem de tabulação lógica.
- Formulário mantém dados em erro recuperável; ao falhar, foco no primeiro campo inválido.
- Ações destrutivas exigem confirmação com consequência explícita.
- Status e permissões são explicados em texto, não apenas por cor/ícone.
- Datas exibidas em formato brasileiro; persistência em ISO 8601/UTC quando instante e `YYYY-MM-DD` quando data civil.
- Valores monetários exibidos em `pt-BR`, mantendo string decimal no contrato.
- Dark Mode respeita preferência do usuário e não altera semântica de estados.

## 8. Critério de aceite

Inspecionar 360–390 px, tablet e desktop; Light e Dark; teclado; Axe sem violações críticas/serias nas telas principais; contraste AA; estados loading/empty/error/success. O design está especificado; a aprovação de acessibilidade só ocorre após executar essa inspeção no produto.
