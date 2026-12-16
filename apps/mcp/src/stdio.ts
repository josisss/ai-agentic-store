/**
 * MCP por stdio, para um agente rodando na mesma máquina (ex.: Claude Agent SDK).
 * Uso: DATABASE_URL=... tsx apps/mcp/src/stdio.ts producao
 */
import { connectPostgres } from "@agentic-store/db";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseAgent, requireEnv } from "./config.ts";
import { createStoreMcpServer } from "./server.ts";

const agent = parseAgent(process.argv[2]);
const db = await connectPostgres(requireEnv("DATABASE_URL"));
await createStoreMcpServer(db, agent).connect(new StdioServerTransport());
