import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";
import { AGENTS, type AgentName } from "./roles.ts";

export type TurnRunner = (agent: AgentName, input: RunAgentInput, emit: (e: BaseEvent) => void) => Promise<void>;

function authorized(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) return true;
  const header = req.headers.authorization ?? "";
  const offered = Buffer.from(header.startsWith("Bearer ") ? header.slice(7).trim() : "");
  const expected = Buffer.from(token);
  return offered.length === expected.length && timingSafeEqual(offered, expected);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 2_000_000) throw new Error("Corpo da requisição grande demais.");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

/** Servidor AG-UI: POST /agents/<agente> responde com o fluxo de eventos do turno. */
export function createAgentsServer(opts: { run: TurnRunner; token?: string }): Server {
  return createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, agents: AGENTS }));
      return;
    }
    const match = /^\/agents\/([a-z]+)\/?$/.exec(path);
    if (!match || !(AGENTS as readonly string[]).includes(match[1]!)) {
      res.writeHead(404).end();
      return;
    }
    if (!authorized(req, opts.token)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    let input: RunAgentInput;
    try {
      input = RunAgentInputSchema.parse(await readJson(req)) as RunAgentInput;
    } catch {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "Entrada AG-UI inválida." }));
      return;
    }
    const encoder = new EventEncoder({ accept: req.headers.accept });
    res.writeHead(200, { "content-type": encoder.getContentType(), "cache-control": "no-cache", connection: "keep-alive" });
    await opts.run(match[1] as AgentName, input, (e) => res.write(encoder.encode(e)));
    res.end();
  });
}
