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

### Próximos passos (Fase 2, continuação)
1. **Spike A×B** (arquitetura §3.3): Bot nativo do OpenBot + MCP × agente próprio (Claude Agent SDK) via AG-UI.
   Registrar decisão aqui.
2. Os 6 Bots com papéis e delegação no OpenBot Desktop.
3. Painel web (Central de Produção) sobre o mesmo banco, incluindo aprovar ações e confirmar despacho pessoalmente.

### Configuração pendente da loja piloto
- Parâmetros reais de produção (minutos por etapa, horas por dia).
- Regime tributário/UF e orientação contábil para NF-e.
- Contas de desenvolvedor Shopee/TikTok.
