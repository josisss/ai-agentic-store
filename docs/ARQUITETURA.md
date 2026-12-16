# ai-agentic-store — Análise técnica e arquitetura (Fase 1)

> Modelo agêntico de uso geral para lojas pequenas com **produção própria sob demanda** (ex.: photocards,
> estampas, papelaria personalizada) que vendem em marketplaces. Os dados e a identidade de cada loja
> (nome, prefixo dos pedidos, capacidade, regras fiscais, credenciais) ficam na configuração e no
> banco de quem a opera, nunca no repositório.

> Análise feita em 16/12/2026 sobre o repositório `CopilotKit/OpenBot` (commit `afa6110`, mesmo dia)
> e a documentação em `docs/` do repositório. Tudo o que está marcado **[verificado]** foi lido no
> código ou na documentação oficial. **[a validar]** é hipótese que precisa de teste prático antes
> de virar dependência.

---

## 1. O que o OpenBot é (e o que não é)

O OpenBot é um **workspace de "AI coworkers"** (Bots), MIT, da CopilotKit (criadores do AG-UI).

| Peça | O que é | Status |
| --- | --- | --- |
| Frontends | App React (web), Desktop (Mac/Win, Tauri), Mobile (iOS/Android), Slack/Teams | código aberto [verificado] |
| Servidor | API Hono, gateway de ferramentas, políticas Cedar, auditoria, aprovações, rotinas | **imagem Docker fechada** `ghcr.io/copilotkit/openbot` — o repositório só tem a especificação da API (`api/openapi.yaml`) [verificado] |
| CopilotKit Intelligence | Threads duráveis, memória, aprendizado | licenciado à parte; no Desktop há licença local grátis [verificado] |
| Engines de Bot | LangGraph TS (padrão), e harnesses por framework, incluindo **Claude Agent SDK** (Python, `agent-claude-sdk/`) | código aberto [verificado] |

O caminho recomendado para uma loja de uma pessoa é o **OpenBot Desktop**, que roda a *Personal
Edition* (um usuário, sem login).

### Recursos do OpenBot que vamos aproveitar (não recriar)

1. **Bots com papel fixo** (`/bots`): nome, título e "role description" enviados em todo run. [verificado — `docs/coworkers.md`]
2. **Delegação entre Bots**: um Bot tem a lista de agentes "a quem passa trabalho" (`bot_agents`, `/bots/:id/setup`). Base para o Gerente Geral coordenar os especialistas. [verificado]
3. **Bring your own agent**: qualquer endpoint **AG-UI** vira Bot. No Desktop, um endpoint em `localhost` é discado via `host.docker.internal` (`OPENBOT_THIS_MACHINE_HOST`). [verificado — `desktop/src-tauri/src/env.rs`]
4. **MCP governado**: servidores MCP próprios entram por *Add custom MCP*. Ferramentas de servidor customizado são tratadas como **escrita** (auditadas) e ferramentas com `destructiveHint` pedem aprovação. [verificado — `docs/plugins/mcp-by-url.md`, `docs/approvals.md`]
5. **Aprovações com cartão** (Allow once / conversa / sempre / Deny) e **regras Cedar** que podem inspecionar `mcp.*` e `tool.name`, e exigir pergunta. [verificado]
6. **Auditoria** de toda chamada de ferramenta (`/settings/activity`). [verificado]
7. **Rotinas** agendadas (resumo da manhã/fim do dia), disparadas pelo próprio servidor. Limites: **intervalo mínimo de 15 min, no máximo 20 rotinas ativas**, desliga após 10 falhas seguidas. [verificado — `docs/routines.md`]
8. **Proatividade e notificações** (`/settings/notifications`, Desktop/Mobile). [verificado — doc existe; integração a validar]
9. **Memória** do Bot (Intelligence) — usada só como contexto conversacional, **nunca** como fonte de estado.
10. **Componentes de UI generativa** (`/admin/playground`) — possível para cartões de pedido dentro do chat. [a validar na Personal Edition]
11. **API REST v2** com API key e `Idempotency-Key` — permite o nosso backend criar conversas/rotinas programaticamente. [verificado — `api/openapi.yaml`]

### Limitações encontradas

| # | Limitação | Impacto | Como contornamos |
| --- | --- | --- | --- |
| L1 | Servidor é imagem fechada: não dá para adicionar tabelas/telas no servidor do OpenBot | Regras de negócio não podem morar "dentro" do OpenBot | **Backend próprio** + banco próprio; OpenBot é a camada de conversa/governança |
| L2 | *Add custom MCP* exige **https público**, sem `localhost`; só `OPENBOT_ALLOW_LOOPBACK_MCP=1` (flag de desenvolvimento) libera loopback | O MCP da loja não pode ser registrado só em localhost em uso real | Duas rotas (ver §3.3): (a) MCP anexado diretamente ao nosso agente AG-UI (loopback é permitido para agentes no Desktop); (b) MCP exposto por túnel https com chave Bearer | **Atualização (teste A×B): o OpenBot Desktop 0.90 aceita MCP local por stdio; ver PROGRESSO.md.**
| L3 | Aprovações nativas são acionadas por **nome/verbo** da ferramenta (publish, delete, pay, send…). "emitir_nfe" ou "alterar_preco" não casam sozinhas | Ação sensível poderia passar sem cartão | **Aprovação também no nosso backend** (fonte de verdade): ações sensíveis exigem um registro `approvals` aprovado por você. Cartão do OpenBot é a segunda camada, não a única |
| L4 | Ferramentas **próprias** de um agente remoto não passam pela política do OpenBot (só as ferramentas que o OpenBot fornece) | Mesmo que L3 | Mesmo que L3 |
| L5 | Rotinas: mínimo 15 min, máx. 20 | Lembretes "a cada 5 min" não cabem | Agendador próprio no backend para alertas finos; rotinas do OpenBot para resumos conversacionais |
| L6 | Harness Claude Agent SDK oficial do OpenBot é **Python**; o adaptador TS `@ag-ui/claude-agent-sdk` está em `0.0.10` (pré-lançamento) | Pede cautela ao escolher o runtime | Fase 2 começa por um *spike* comparando as duas opções (§3.3) antes de fixar |
| L7 | Docker não está rodando nesta máquina agora | Não deu para subir Postgres real hoje | Testes rodam em **PGlite** (Postgres real em WASM, mesmo SQL); produção usa PostgreSQL no Docker |

---

## 2. Integrações externas — o que é real

### Shopee — Open Platform v2 [verificado em fontes públicas]
- API oficial para Brasil: `get_order_list`, `get_order_detail`, logística, produtos, **push** (webhook `order_status_push`) assinado com HMAC-SHA256.
- Requer cadastro como desenvolvedor em `open.shopee.com`, app do tipo para loja própria, `partner_id`/`partner_key`, autorização da loja (OAuth) → `access_token`/`refresh_token`.
- A própria Shopee recomenda **pull periódico** como fallback, porque push pode degradar em promoções (aviso 12.12/2026). → nosso conector faz **webhook + polling de reconciliação**.
- Brasil tem fluxo de NF próprio para FBS (`generate_fbs_invoices`) — só relevante se usar Full.

### TikTok Shop — Partner Center Open API [verificado]
- **Custom app** (vendedor desenvolvendo para a própria loja), OAuth, HMAC-SHA256, host `open-api.tiktokglobalshop.com`.
- Order, Product, Fulfillment, Logistics; webhooks; *Development Shop* como sandbox.
- **Brasil: é obrigatório enviar a nota fiscal (Upload Invoice) antes de despachar**, e o cliente pode cancelar sem aprovação na 1ª hora após o pagamento. → o Agente Fiscal e o de Expedição precisam conversar; e o Planejador não deve iniciar produção de pedido TikTok com menos de 1h de pago (configurável).
- [a validar] disponibilidade de cada escopo para a conta BR — depende do cadastro da loja no Partner Center.

### Nota Fiscal Fácil (NFF) [verificado]
- App **gratuito e oficial** (SEFAZ-RS/Procergs, regime ENCAT, Ajuste SINIEF 37/19). Login **gov.br**, **sem certificado digital**, emite NF-e modelo 55/65, módulo MEI.
- **Não há API pública** para sistemas de terceiros.
- **ADB**: tecnicamente possível (UI Automator / `input` / dump de hierarquia), mas:
  - o app pode usar `FLAG_SECURE`/proteções que bloqueiam captura de tela; [a validar no aparelho]
  - automação de app de governo não é um canal suportado; mudanças de layout quebram o script;
  - login gov.br e confirmações **nunca** serão automatizados (regra de segurança deste projeto).
- **Proposta**: *fluxo assistido* em 3 níveis, do mais seguro ao mais automatizado:
  1. **Ficha de emissão** (sempre): o agente monta todos os dados (destinatário, itens, NCM/CFOP configurados, valores) e a pessoa que opera a loja confere e digita/cola no NFF. Depois informa número/chave, ou envia o XML/PDF, e o sistema vincula ao pedido.
  2. **ADB assistido** (opcional, após spike): com a pessoa logada e o app aberto, o agente **só preenche campos**; quem toca em "Emitir" é sempre a pessoa. O sistema lê a tela de sucesso para capturar número e chave.
  3. **Alternativa oficial com API**: se o volume crescer, emissores via API (ex.: webservice SEFAZ direto com certificado A1, ou provedores comerciais). Fica documentado como evolução; não implementamos sem sua decisão.
- **Pendências que dependem de cada loja**: regime (MEI?), UF, se a operação exige NF-e por venda (TikTok BR exige para despachar), NCM/CFOP dos produtos → validar com sua contabilidade. O sistema **não presume** regra fiscal.

---

## 3. Arquitetura proposta

```
 Lojista (Desktop / Mobile / web)
        │  conversa, cartões de aprovação, notificações
        ▼
 ┌─────────────────────────── OpenBot (Desktop, Personal Edition) ───────────────────────────┐
 │  Bots: Gerente Geral ─delega→ Pedidos · Produção · Catálogo · Fiscal · Expedição          │
 │  Rotinas (manhã/fim do dia) · Aprovações · Auditoria · Memória conversacional             │
 └───────────────▲──────────────────────────────────────────────▲─────────────────────────────┘
                 │ AG-UI (endpoint localhost)                    │ MCP (opção b: https + Bearer)
 ┌───────────────┴─────────── ai-agentic-store (este repositório) ───┴─────────────────────────────┐
 │ apps/agents   Agentes Claude Agent SDK expostos via AG-UI (um endpoint por agente)          │
 │ apps/mcp      Servidor MCP "loja" — ferramentas   por domínio, com escopo por agente        │
 │ apps/api      API HTTP: webhooks Shopee/TikTok, painel, aprovações                          │
 │ apps/worker   Agendador: polling de reconciliação, alertas de prazo, lembretes              │
 │ apps/web      Painel "Central de Produção" (React) — rosa pastel/papelaria                  │
 │ packages/core Domínio puro: pedidos, máquina de estados, planejamento, aprovações           │
 │ packages/db   Migrações SQL + repositórios (PostgreSQL)                                     │
 │ packages/connectors  shopee · tiktok · nff (assistido) · adb                                │
 └──────────────────────────────────────────┬──────────────────────────────────────────────────┘
                                            ▼
                         PostgreSQL — FONTE OFICIAL de estado
             (pedidos, itens, produção, tarefas, fiscal, despacho, aprovações,
              histórico de eventos, execuções externas, outbox de notificações)
```

### 3.1 Princípios
1. **O banco é a verdade.** Agentes leem e escrevem só por ferramentas MCP, que leem o banco na hora. Nada de estado em memória de modelo.
2. **Domínio determinístico, LLM nas bordas.** Máquina de estados, deduplicação, prazos e priorização são código testado. O LLM interpreta linguagem ("terminei os 5 de Stardew"), redige textos e organiza. Ele não decide transições inválidas, porque o domínio as recusa.
3. **Toda escrita gera evento** (`order_events`, append-only) com ator (`agent:producao`, `user`, `system:webhook`), antes/depois e motivo.
4. **Ações externas** passam por `external_actions` com `idempotency_key` único, tentativas limitadas e estado (`pending → running → succeeded | failed | needs_manual`).
5. **Aprovação no backend**: ações sensíveis criam `approvals(status=pending)`; a ferramenta que executa só roda com um `approval_id` aprovado **pela pessoa que opera a loja** (painel ou cartão), de uso único.
6. **Modular**: cada marketplace implementa a interface `MarketplaceConnector` (listar pedidos, detalhar, produtos, status de envio). Adicionar Mercado Livre = novo conector.

### 3.2 Agentes e responsabilidades

| Agente | Ferramentas MCP (escopo) | Pode sem aprovação | Exige aprovação |
| --- | --- | --- | --- |
| **Gerente Geral** | leitura de tudo, `painel_resumo`, `plano_do_dia`, `listar_atrasados`, delegação | resumos, prioridades, distribuir tarefas | — (não executa ações externas) |
| **Pedidos** | `sincronizar_pedidos`, `registrar_pedido`, `detalhar_pedido`, `marcar_atencao` | importar, deduplicar, sinalizar cancelamento | cancelar pedido, alterar envio |
| **Produção** | `gerar_tarefas`, `fila_producao`, `plano_do_dia`, `avancar_producao`, `localizar_itens` ("Stardew Valley ×5") | criar/avançar tarefas, reorganizar fila | — (ambiguidade → pergunta a você) |
| **Catálogo** | `rascunho_produto`, `previa_anuncio`, `divergencias_anuncios` | rascunhos, sugestões, prévia | **publicar**, **alterar preço** |
| **Fiscal** | `pendencias_fiscais`, `ficha_emissao`, `registrar_nfe`, (`adb_preencher_nff`) | preparar ficha, validar completude | **emitir** / confirmar operação fiscal |
| **Expedição** | `checklist_despacho`, `marcar_item_checklist`, `confirmar_despacho` | checklist, alertas | despachar só com confirmação real (código de rastreio ou status da plataforma ou sua confirmação explícita) |

Estados de produção (exatamente os 11 pedidos): `aguardando_producao → em_producao → arte_finalizada → aguardando_impressao → impresso → em_acabamento → aguardando_conferencia → pronto_para_embalagem → embalado → aguardando_despacho → despachado`, mais os estados laterais `cancelado` e `em_atencao` (bloqueio).

### 3.3 Decisão em aberto: como os agentes rodam (spike no início da Fase 2)

| | **Opção A — Bots nativos do OpenBot + MCP da loja** | **Opção B — Agentes próprios (Claude Agent SDK, TS) via AG-UI** |
| --- | --- | --- |
| Runtime | Engine escolhida no Desktop (pode ser o harness Claude Agent SDK oficial) | Nosso processo Node, um endpoint AG-UI por agente |
| Ferramentas | MCP da loja registrado como *custom MCP* → governança e auditoria nativas | MCP da loja anexado direto ao agente; ferramentas do OpenBot também chegam via AG-UI |
| Bloqueio | Precisa de **https** (túnel tipo Cloudflare Tunnel/Tailscale Funnel + chave) ou da flag de dev | Adaptador TS AG-UI↔Claude SDK é 0.0.x → escrever o endpoint AG-UI com `@ag-ui/core`/`@ag-ui/encoder` 1.0.5 (estáveis) |
| Prós | Menos código; cartões de aprovação nativos | Controle total do prompt, subagentes e ferramentas; funciona 100% local |

**Recomendação**: o **núcleo** (banco, domínio, MCP, conectores, painel) é igual nas duas opções e é por ele que começamos. O spike testa a Opção A com `OPENBOT_ALLOW_LOOPBACK_MCP=1` (só para medir) e a Opção B com um agente mínimo. A escolha fica registrada em `docs/PROGRESSO.md`.

### 3.4 Tecnologias (e por quê)

| Tecnologia | Por quê |
| --- | --- |
| TypeScript + Node 24 | pedido do projeto; mesmo idioma do MCP SDK e Claude Agent SDK |
| pnpm workspaces | já instalado; monorepo de pacotes pequenos |
| PostgreSQL | fonte de verdade, constraints de unicidade (deduplicação) e transações |
| SQL puro + driver `postgres` | o esquema é pequeno; migrações SQL legíveis, sem ORM a aprender |
| PGlite (só testes) | Postgres real em WASM: testes sem Docker, mesmo SQL |
| Vitest | testes funcionais rápidos |
| Zod | valida entrada das ferramentas MCP e dos webhooks |
| `@modelcontextprotocol/sdk` | servidor MCP oficial |
| Redis | **não agora**: o agendador usa a própria tabela de jobs no Postgres (`FOR UPDATE SKIP LOCKED`). Entra só se o volume pedir |

---

## 4. Plano de execução

| Fase | Entregas | Critério de pronto |
| --- | --- | --- |
| **1 Análise** ✅ | este documento, pesquisa de integrações | arquitetura aprovada |
| **2 Estrutura** | monorepo, esquema SQL, domínio (estados, deduplicação, tarefas, prioridade), testes; spike A×B; MCP com ferramentas de leitura e produção | testes verdes; um Bot no OpenBot responde "o que produzir hoje" com dados do banco |
| **3 Operação** | pedidos manuais/CSV, produção ("terminei…"), catálogo com prévia, painel React | fluxo pedido→despachado completo com pedidos de teste |
| **4 Automações** | agendador, resumo manhã/fim do dia, alertas de prazo, configuração de horários e canais | lembretes chegam no Desktop/Mobile |
| **5 Integrações** | Shopee (OAuth, pull+push), TikTok (custom app, invoice BR), fiscal assistido, spike ADB | pedidos reais entrando com reconciliação |
| **6 Testes** | duplicidade, cancelamento, prazos, falhas, aprovações, consistência | suíte automatizada + roteiro manual |
| **7 Implantação** | instalação, backup (`pg_dump` agendado), manual de uso | a loja opera sem o desenvolvedor |

## 5. O que cada loja precisa configurar
1. Conta de desenvolvedor Shopee Open Platform e TikTok Shop Partner Center (passo a passo será documentado na Fase 5).
2. Regime tributário/UF e orientação da contabilidade sobre NF-e por venda, NCM/CFOP.
3. Parâmetros de produção: minutos por unidade em cada etapa e horas disponíveis por dia da semana (o sistema já nasce configurável).
4. Engine/modelo usado no OpenBot Desktop (Claude via plano ou via API key).
