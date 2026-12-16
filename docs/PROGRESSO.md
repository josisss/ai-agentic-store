# Progresso do projeto

## 2026-12-16 — Fase 1 concluída, Fase 2 iniciada

### Feito
- Análise do OpenBot (repositório no commit `afa6110` + docs) → [ARQUITETURA.md](ARQUITETURA.md).
- Pesquisa das integrações: Shopee Open Platform v2, TikTok Shop Partner Center (custom app; BR exige
  nota antes do despacho), Nota Fiscal Fácil (sem API pública → fluxo assistido).
- Monorepo pnpm + TypeScript.
- Repositório genérico: nada de uma loja específica no código; identidade (prefixo dos pedidos, fuso,
  capacidade) vem da configuração no banco.
- `@agentic-store/core`: estados, transições, normalização de pedidos, prioridade, plano por capacidade,
  interpretação de "terminei…".
- `@agentic-store/db`: migração `001_inicial.sql` (pedidos, itens, produtos, anúncios, clientes, eventos,
  aprovações, ações externas, documentos fiscais, despachos, notificações, configurações) e
  repositórios.
- **27 testes passando**:
  - duplicidade, inclusive entregas simultâneas;
  - cancelamento antes e depois de iniciar a produção;
  - alteração de itens bloqueada após início;
  - recálculo de prazo e janela de 1h do TikTok;
  - "terminei" exato e ambíguo;
  - capacidade e risco de prazo;
  - guardas de despacho;
  - aprovações (só você, conteúdo exato, uso único);
  - números do painel.

### Limitações encontradas (detalhes na arquitetura, §1)
- Servidor do OpenBot é imagem fechada → regras ficam no nosso backend.
- *Custom MCP* no OpenBot exige https público (localhost só com flag de desenvolvimento).
- Aprovações nativas do OpenBot reconhecem verbos (publish/delete/pay…); por isso a aprovação
  obrigatória mora no nosso banco.
- Rotinas do OpenBot: mínimo 15 min, máx. 20 → alertas finos ficam no nosso agendador.
- Docker não estava rodando na máquina → testes em PGlite; `docker-compose.yml` pronto para o Postgres real.

### Servidor MCP (`apps/mcp`) — feito
- Ferramentas por agente (gerente, pedidos, produção, expedição; fiscal e catálogo só leitura por enquanto).
- Transportes stdio e HTTP (`/mcp/<agente>`, Bearer obrigatório, mínimo de 32 caracteres, escuta em 127.0.0.1).
- Erros de regra voltam como erro legível para o agente repassar.
- **33 testes passando**: os 27 anteriores mais 6 do MCP com cliente MCP real.
  - escopo por agente;
  - fluxo pedido manual → plano → "terminei" ambíguo → confirmação;
  - despacho recusado sem evidência;
  - configuração parcial;
  - autenticação HTTP.
- Bug encontrado e corrigido: no zod 4, `z.record` com chaves enum exige todas as chaves, e a
  atualização parcial de minutos era recusada. Corrigido com `z.partialRecord` e coberto por teste.

## 2026-12-16 — Teste A×B (em andamento) e PostgreSQL real

### PostgreSQL real
- Docker + `docker compose up -d postgres` + `pnpm db:migrate`: ok.
- `pnpm test:pg` roda a suíte inteira num banco novo do servidor real (3 execuções seguidas, 34/34).
- **Dois bugs que o PGlite escondia, corrigidos:**
  1. o driver `postgres` re-serializava o JSON, e o `jsonb` era gravado como string;
  2. o desempate da prioridade era pelo UUID aleatório, o que deixava a sugestão do "terminei"
     instável. Agora desempata por pedido e linha, e a sugestão pega os itens que cabem na quantidade.
- `pnpm seed:simulado`: pedidos `SIMULADO-*`, só com `SEED_SIMULADO=1`.

### Opção A — Bot do OpenBot Desktop + MCP da loja
- **A versão instalada do OpenBot Desktop (0.90, Electron) é diferente da documentação do repositório**
  (Desktop em Tauri, servidor em Docker). Ela tem Marketplace → Apps → **Adicionar personalizado** →
  "Conectar a um MCP próprio", com **MCP local por stdio**: comando, argumentos, variáveis e pasta de
  trabalho. Também tem um botão "Testar a conexão" que não salva nada.
- Portanto, **a limitação L2 (MCP só em https público) não vale para esta versão**. Não precisa de
  túnel nem de token.
- Lançador `apps/mcp/bin/mcp-stdio <agente>`: acha o node sozinho (apps de interface não herdam o PATH
  do shell) e lê o `.env` da raiz. Testado com PATH mínimo.
- Pendente: preencher no formulário (comando = lançador, argumento = agente), testar a conexão,
  criar um agente no OpenBot com esse app e conversar.

### Opção B — agentes próprios (Claude Agent SDK) via AG-UI
- `apps/agents`: endpoint AG-UI `POST /agents/<agente>`. Cada agente roda no Claude Agent SDK
  **sem ferramentas embutidas** (sem Bash, arquivos ou web), com acesso só às ferramentas MCP do seu
  papel, e sem carregar configurações de pasta (`settingSources: []`).
- Ferramentas da loja aparecem como `STEP_STARTED/FINISHED`, não como `TOOL_CALL_*`, que no AG-UI
  é chamada para o cliente executar.
- Protocolo verificado de ponta a ponta com uma requisição AG-UI real: `RUN_STARTED`, texto e
  `RUN_ERROR` chegam corretamente. 3 testes automatizados cobrem SSE, token, agente desconhecido e
  entrada inválida.
- **Bloqueio:** precisa de credencial válida da Anthropic. A `ANTHROPIC_API_KEY` do ambiente é
  recusada ("Invalid API key"), e um programa iniciado de dentro do app do Claude não usa o login do
  app.

### Leitura parcial
A Opção A já se mostra melhor nesta versão do OpenBot. Ela tem MCP local, governança, aprovações e
auditoria nativas, e não precisa de credencial extra. A Opção B fica como alternativa quando for
preciso orquestração própria. A decisão final sai depois da conversa real com um Bot na Opção A.

### Próximos passos (Fase 2, continuação)
1. **Spike A×B** (arquitetura §3.3): Bot nativo do OpenBot + MCP × agente próprio (Claude Agent SDK) via AG-UI.
   Registrar decisão aqui.
2. Os 6 Bots com papéis e delegação no OpenBot Desktop.
3. Painel web (Central de Produção) sobre o mesmo banco, incluindo aprovar ações e confirmar despacho pessoalmente.

### Configuração pendente da loja piloto
- Parâmetros reais de produção (minutos por etapa, horas por dia).
- Regime tributário/UF e orientação contábil para NF-e.
- Contas de desenvolvedor Shopee/TikTok.
