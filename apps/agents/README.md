# @agentic-store/agents: agentes próprios via AG-UI (opção B)

Cada agente da loja vira um endpoint AG-UI (`POST /agents/<agente>`). Ele roda no Claude Agent SDK
**sem ferramentas embutidas** e só com as ferramentas MCP do seu papel, iniciadas por
`apps/mcp/bin/mcp-stdio`.

```bash
pnpm --filter @agentic-store/agents start   # http://127.0.0.1:4710/agents/<agente>
```

- Credencial do modelo: `ANTHROPIC_API_KEY` válida, ou `CLAUDE_CODE_OAUTH_TOKEN` gerado por `claude setup-token`.
- `AGENT_TOKEN` opcional: se definido, exige `Authorization: Bearer <AGENT_TOKEN>`.
- `AGENT_MODEL` opcional: modelo usado pelos agentes.
- No OpenBot, registre o endereço como agente AG-UI externo, se a sua versão oferecer isso.
