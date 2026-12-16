import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Db } from "@agentic-store/db";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AGENTS, type AgentName, createStoreMcpServer } from "./server.ts";

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const offered = Buffer.from(header.startsWith("Bearer ") ? header.slice(7).trim() : "");
  const expected = Buffer.from(token);
  return offered.length === expected.length && timingSafeEqual(offered, expected);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error("Corpo da requisição grande demais.");
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}

export async function startHttpServer(opts: { db: Db; token: string; host: string; port: number }): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const match = /^\/mcp\/([a-z]+)\/?$/.exec(new URL(req.url ?? "/", "http://x").pathname);
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      return;
    }
    if (!match || !(AGENTS as readonly string[]).includes(match[1]!)) {
      res.writeHead(404).end();
      return;
    }
    if (!authorized(req, opts.token)) {
      res.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    try {
      const body = await readJson(req);
      // Sem sessão: um servidor e um transporte por requisição.
      const mcp = createStoreMcpServer(opts.db, match[1] as AgentName);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" }).end('{"error":"requisição inválida"}');
    }
  });
  await new Promise<void>((resolve) => server.listen(opts.port, opts.host, resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : opts.port;
  return { server, url: `http://${opts.host}:${port}` };
}
