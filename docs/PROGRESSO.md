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

### Próximos passos (Fase 2, continuação)
1. Servidor MCP da loja (ferramentas por agente) sobre `@agentic-store/db`.
2. **Spike A×B** (arquitetura §3.3): Bot nativo do OpenBot + MCP × agente próprio (Claude Agent SDK) via AG-UI.
   Registrar decisão aqui.
3. Os 6 Bots com papéis e delegação no OpenBot Desktop.
4. Cadastro manual de pedidos, para operar antes das integrações.

### Configuração pendente da loja piloto
- Parâmetros reais de produção (minutos por etapa, horas por dia).
- Regime tributário/UF e orientação contábil para NF-e.
- Contas de desenvolvedor Shopee/TikTok.
