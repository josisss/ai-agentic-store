import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { type BaseEvent, EventType } from "@ag-ui/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentsServer, type TurnRunner } from "../src/server.ts";
import { allowedToolsFor } from "../src/roles.ts";

// O modelo não entra aqui: este teste cobre o protocolo e a porta de entrada.
// O turno com o Claude Agent SDK de verdade é verificado à mão (docs/PROGRESSO.md, teste A×B).
const echo: TurnRunner = async (agent, input, emit) => {
  emit({ type: EventType.RUN_STARTED, threadId: input.threadId, runId: input.runId } as BaseEvent);
  emit({ type: EventType.TEXT_MESSAGE_START, messageId: "x", role: "assistant" } as BaseEvent);
  emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "x", delta: `${agent} ouviu` } as BaseEvent);
  emit({ type: EventType.TEXT_MESSAGE_END, messageId: "x" } as BaseEvent);
  emit({ type: EventType.RUN_FINISHED, threadId: input.threadId, runId: input.runId } as BaseEvent);
};

const input = { threadId: "t1", runId: "r1", state: {}, messages: [{ id: "m1", role: "user", content: "oi" }], tools: [], context: [], forwardedProps: {} };
let server: Server;
let base: string;

async function start(token?: string) {
  server = createAgentsServer({ run: echo, token });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await new Promise((r) => server.close(r));
});

describe("endpoint AG-UI", () => {
  beforeEach(() => start("s".repeat(40)));

  it("transmite os eventos do turno como SSE", async () => {
    const res = await fetch(`${base}/agents/producao`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${"s".repeat(40)}` },
      body: JSON.stringify(input),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = (await res.text())
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => JSON.parse(l.slice(5)));
    expect(events.map((e) => e.type)).toEqual(["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
    expect(events[2].delta).toBe("producao ouviu");
  });

  it("recusa sem token, agente desconhecido e entrada inválida", async () => {
    const post = (path: string, body: unknown, auth = true) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${"s".repeat(40)}` } : {}) },
        body: JSON.stringify(body),
      });
    expect((await post("/agents/producao", input, false)).status).toBe(401);
    expect((await post("/agents/intruso", input)).status).toBe(404);
    expect((await post("/agents/producao", { messages: "x" })).status).toBe(400);
  });
});

describe("escopo do agente", () => {
  beforeEach(() => start());
  it("cada agente só pode usar as ferramentas MCP do seu papel", () => {
    expect(allowedToolsFor("gerente")).not.toContain("mcp__loja__concluir_etapa");
    expect(allowedToolsFor("producao")).toContain("mcp__loja__concluir_etapa");
    expect(allowedToolsFor("producao").every((t) => t.startsWith("mcp__loja__"))).toBe(true);
  });
});
