# @agentic-store/mcp — servidor MCP da loja

Expõe o domínio (`@agentic-store/db`) como ferramentas MCP, **com escopo por agente**: cada agente
recebe só as ferramentas do seu papel, e tudo o que ele grava aparece no histórico como `agent:<nome>`.
As regras (transições, despacho, aprovações) estão no domínio: o MCP não tem como contorná-las.

| Agente | Ferramentas |
| --- | --- |
| `gerente` | resumo_painel, listar_pedidos, detalhar_pedido, plano_producao, ver_configuracao_producao, listar_aprovacoes_pendentes |
| `pedidos` | resumo_painel, listar_pedidos, detalhar_pedido, registrar_pedido_manual |
| `producao` | resumo_painel, listar_pedidos, detalhar_pedido, plano_producao, concluir_etapa, mover_itens, ver/atualizar_configuracao_producao |
| `expedicao` | resumo_painel, listar_pedidos, detalhar_pedido, marcar_checklist_despacho, confirmar_despacho |
| `fiscal`, `catalogo` | leitura por enquanto (ferramentas próprias nas Fases 3 e 5) |

## Dois transportes

**stdio**: para um agente na mesma máquina, por exemplo um agente próprio com Claude Agent SDK (opção B da arquitetura):

```bash
DATABASE_URL=postgres://... pnpm --filter @agentic-store/mcp stdio producao
```

**HTTP** (Streamable HTTP, sem sessão): um endereço por agente, `/mcp/<agente>`, com `Authorization: Bearer <MCP_TOKEN>` obrigatório:

```bash
DATABASE_URL=postgres://... MCP_TOKEN=$(openssl rand -hex 32) pnpm --filter @agentic-store/mcp http
# → http://127.0.0.1:4700/mcp/<agente>
```

## Ligando ao OpenBot (opção A)

O *Add custom MCP* do OpenBot aceita só **https público**. Endereços locais só entram com a
variável de desenvolvimento `OPENBOT_ALLOW_LOOPBACK_MCP=1` (ver `docs/plugins/mcp-by-url.md` no
OpenBot). Para uso real:

1. Exponha `http://127.0.0.1:4700` por um túnel https (Cloudflare Tunnel, Tailscale Funnel…).
2. Em OpenBot → Connections → **Add custom MCP**, informe `https://<seu-túnel>/mcp/<agente>`.
3. Quando o OpenBot pedir a chave, cole o `MCP_TOKEN`.
4. Dê o app só ao Bot do papel correspondente.

Ferramentas de servidor customizado são tratadas como escrita e auditadas pelo OpenBot. As
aprovações obrigatórias, porém, ficam no banco da loja (veja `docs/ARQUITETURA.md`, L3).
