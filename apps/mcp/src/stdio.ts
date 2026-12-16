/**
 * MCP por stdio, para um agente rodando na mesma máquina (ex.: Claude Agent SDK).
 * Uso: DATABASE_URL=... tsx apps/mcp/src/stdio.ts producao
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { connectPostgres } from "@agentic-store/db";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseAgent, requireEnv } from "./config.ts";
import { createStoreMcpServer } from "./server.ts";

// Sem DATABASE_URL no ambiente, usa o .env da raiz do repositório (fica fora do git).
const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));
if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);

const agent = parseAgent(process.argv[2]);
const db = await connectPostgres(requireEnv("DATABASE_URL"));
await createStoreMcpServer(db, agent).connect(new StdioServerTransport());
