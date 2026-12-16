/**
 * Agentes da loja como endpoints AG-UI: POST /agents/<agente>.
 * Escuta em 127.0.0.1. Com AGENT_TOKEN definido, exige `Authorization: Bearer <AGENT_TOKEN>`
 * (no OpenBot, é o cabeçalho de autorização do Bot, guardado só para escrita).
 * Credencial do modelo: ANTHROPIC_API_KEY válida, ou CLAUDE_CODE_OAUTH_TOKEN de `claude setup-token`.
 */
import { AGENTS } from "./roles.ts";
import { runAgentTurn } from "./runner.ts";
import { createAgentsServer } from "./server.ts";

const host = process.env.AGENT_HOST ?? "127.0.0.1";
const port = Number(process.env.AGENT_PORT ?? 4710);

createAgentsServer({ run: runAgentTurn, token: process.env.AGENT_TOKEN?.trim() || undefined }).listen(port, host, () =>
  console.log(`Agentes da loja em http://${host}:${port}/agents/<${AGENTS.join("|")}>`),
);
