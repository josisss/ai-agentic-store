# ai-agentic-store — equipe de agentes de IA para lojas com produção própria

Modelo agêntico de **uso geral** para lojas pequenas que fabricam o que vendem, sob demanda
(photocards, estampas, papelaria personalizada…), e vendem em marketplaces como **Shopee** e
**TikTok Shop**. Ele organiza tanto as vendas quanto a rotina de produção: arte, impressão,
acabamento, conferência, embalagem, nota fiscal e despacho.

Nada de uma loja específica vive no código. Nome, prefixo dos pedidos, fuso, capacidade de produção,
regras fiscais e credenciais são configuração de quem opera.

A conversa com os agentes, as aprovações e a auditoria ficam no [OpenBot](https://github.com/CopilotKit/OpenBot)
(AG-UI + MCP). As regras do negócio e o estado oficial dos pedidos ficam neste repositório, em PostgreSQL.

> **Status:** Fase 2 em andamento: domínio, banco e servidor MCP prontos e testados. Veja
> [docs/PROGRESSO.md](docs/PROGRESSO.md) e a análise/arquitetura completa em
> [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Agentes

| Agente | Papel |
| --- | --- |
| Gerente Geral | coordena, prioriza, gera resumos e pede sua aprovação |
| Pedidos | centraliza Shopee/TikTok, deduplica, detecta cancelamentos |
| Produção | transforma pedidos em tarefas, planeja por capacidade, entende "terminei os 5 de Stardew Valley" |
| Catálogo | prepara anúncios com prévia; nunca publica ou muda preço sem aprovação humana |
| Fiscal | prepara a emissão no Nota Fiscal Fácil (fluxo assistido), registra número/chave |
| Expedição | checklist de embalagem; só marca despachado com confirmação real |

## O que já funciona

- **`@agentic-store/core`**: as regras puras.
  - Os 11 estados de produção e as regras de transição.
  - Normalização de pedidos.
  - Priorização: prazo, idade e lotes.
  - Planejamento diário pela capacidade configurada.
  - Interpretação de "terminei…" com detecção de ambiguidade.
- **`@agentic-store/db`**: esquema PostgreSQL e as operações de dados.
  - Entrada de pedidos idempotente, com webhook e polling sem duplicar.
  - Cancelamentos e alterações vindos da plataforma.
  - Histórico de eventos append-only.
  - Aprovações humanas de uso único, presas ao conteúdo aprovado.
  - Guardas de despacho.
  - Números do painel.
- **`@agentic-store/mcp`** ([apps/mcp](apps/mcp/README.md)): servidor MCP com ferramentas por agente
  (stdio e HTTP com token). Os agentes consultam o painel e o plano, registram pedidos manuais,
  concluem etapas ("terminei…") e confirmam despacho com evidência.

## Rodando

Requisitos: Node 22+, pnpm, Docker (para o Postgres local).

```bash
pnpm install
pnpm test            # testes funcionais (Postgres real em WASM via PGlite, sem Docker)
pnpm typecheck
```

Banco local:

```bash
cp .env.example .env     # e troque a senha
docker compose up -d postgres
pnpm db:migrate
```

## Princípios

1. O banco é a fonte de verdade, nunca a memória do modelo.
2. As regras são código determinístico e testado. O LLM interpreta, redige e organiza.
3. Toda mudança gera evento, com quem fez, o que mudou e por quê.
4. Ações sensíveis (publicar, preço, cancelar, emitir nota, financeiro) exigem aprovação humana, registrada no banco.
5. Só integrações oficiais e autorizadas. Sem scraping. Segredos só em variáveis de ambiente.

## Licença

[MIT](LICENSE).
