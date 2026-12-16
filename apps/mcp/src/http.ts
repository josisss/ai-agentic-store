/**
 * MCP por HTTP (Streamable HTTP, sem sessão), um endereço por agente: /mcp/<agente>.
 * Exige `Authorization: Bearer <MCP_TOKEN>`. Escuta em 127.0.0.1 por padrão.
 * Uso: DATABASE_URL=... MCP_TOKEN=... tsx apps/mcp/src/http.ts
 */
import { connectPostgres } from "@agentic-store/db";
import { requireEnv } from "./config.ts";
import { startHttpServer } from "./http-server.ts";

const db = await connectPostgres(requireEnv("DATABASE_URL"));
const token = requireEnv("MCP_TOKEN");
if (token.length < 32) {
  console.error("MCP_TOKEN precisa ter pelo menos 32 caracteres (gere com: openssl rand -hex 32).");
  process.exit(1);
}
const host = process.env.MCP_HOST ?? "127.0.0.1";
const port = Number(process.env.MCP_PORT ?? 4700);
const { url } = await startHttpServer({ db, token, host, port });
console.log(`MCP da loja em ${url}/mcp/<agente>`);
