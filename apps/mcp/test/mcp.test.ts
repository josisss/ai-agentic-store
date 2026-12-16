import type { Server } from "node:http";
import { createTestDb, type Db, migrate, saveSettings } from "@agentic-store/db";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startHttpServer } from "../src/http-server.ts";
import { type AgentName, createStoreMcpServer, toolsFor } from "../src/server.ts";

// Dados simulados: somente para teste.
const NOW = new Date("2026-12-14T11:00:00Z");
let db: Db;

beforeEach(async () => {
  db = await createTestDb();
  await migrate(db);
  await saveSettings(db, { availableMinutesByWeekday: [0, 240, 240, 240, 240, 240, 0] }, "user");
});
afterEach(async () => {
  await db.close();
});

async function connect(agent: AgentName) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createStoreMcpServer(db, agent, { now: () => NOW }).connect(serverSide);
  const client = new Client({ name: "teste", version: "0" });
  await client.connect(clientSide);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
  const text = r.content[0]!.text;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: Boolean(r.isError), text, json: json as any };
}

describe("escopo por agente", () => {
  it("cada agente vê só as ferramentas do seu papel", async () => {
    for (const agent of ["gerente", "producao", "expedicao", "pedidos"] as const) {
      const client = await connect(agent);
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual([...toolsFor(agent)].sort());
    }
    const gerente = await connect("gerente");
    const names = (await gerente.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("concluir_etapa");
    expect(names).not.toContain("confirmar_despacho");
  });

  it("ferramentas de leitura são marcadas como somente leitura", async () => {
    const client = await connect("producao");
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === "plano_producao")!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "concluir_etapa")!.annotations?.readOnlyHint).toBe(false);
  });
});

describe("fluxo pela conversa", () => {
  it("pedido manual → plano → 'terminei' ambíguo → confirmação → histórico com o agente", async () => {
    const pedidos = await connect("pedidos");
    const novo = await call(pedidos, "registrar_pedido_manual", {
      referencia: "feira-dez-01",
      cliente: "Cliente Teste",
      prazo_postagem: "2026-12-17T18:00:00-03:00",
      exige_nota_fiscal: false,
      itens: [
        { titulo: "Abigail", franquia: "Stardew Valley", quantidade: 3 },
        { titulo: "Sebastian", franquia: "Stardew Valley", quantidade: 4 },
      ],
    });
    expect(novo.isError).toBe(false);
    expect(novo.json.code).toMatch(/^PED-\d{6}$/);

    // Repetir a mesma venda não duplica.
    const again = await call(pedidos, "registrar_pedido_manual", {
      referencia: "feira-dez-01",
      cliente: "Cliente Teste",
      prazo_postagem: "2026-12-17T18:00:00-03:00",
      exige_nota_fiscal: false,
      itens: [
        { titulo: "Abigail", franquia: "Stardew Valley", quantidade: 3 },
        { titulo: "Sebastian", franquia: "Stardew Valley", quantidade: 4 },
      ],
    });
    expect(again.json.result).toBe("duplicate");

    const producao = await connect("producao");
    const plano = await call(producao, "plano_producao", { dias: 3 });
    expect(plano.json.hoje).toBe("2026-12-14");
    expect(plano.json.totais.units).toBe(7);

    const amb = await call(producao, "concluir_etapa", { atividade: "arte", busca: "stardew", quantidade: 3 });
    expect(amb.json.kind).toBe("ambiguous");
    const ids = amb.json.suggestion.map((s: { itemId: string }) => s.itemId);

    const done = await call(producao, "concluir_etapa", { atividade: "arte", item_ids: ids });
    expect(done.json).toMatchObject({ kind: "updated", units: 3 });

    const [ev] = await db.query<{ actor: string }>(`SELECT actor FROM events WHERE type = 'item.estado_alterado'`);
    expect(ev!.actor).toBe("agent:producao");
  });

  it("erros de regra voltam como erro legível, sem quebrar o servidor", async () => {
    const pedidos = await connect("pedidos");
    const novo = await call(pedidos, "registrar_pedido_manual", {
      referencia: "v-2",
      exige_nota_fiscal: false,
      itens: [{ titulo: "Raiden", franquia: "Genshin Impact", quantidade: 1 }],
    });
    const expedicao = await connect("expedicao");
    const r = await call(expedicao, "confirmar_despacho", { pedido: novo.json.code });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/confirmação real/);

    const r2 = await call(expedicao, "confirmar_despacho", { pedido: novo.json.code, codigo_rastreio: "BR1" });
    expect(r2.isError).toBe(true);
    expect(r2.text).toMatch(/embalado/);

    const producao = await connect("producao");
    const detalhe = await call(producao, "detalhar_pedido", { pedido: novo.json.code });
    const back = await call(producao, "mover_itens", { item_ids: [detalhe.json.items[0].id], etapa: "despachado" });
    expect(back.isError).toBe(true);
  });

  it("configuração só muda os campos enviados", async () => {
    const producao = await connect("producao");
    const upd = await call(producao, "atualizar_configuracao_producao", { minutos_por_unidade: { arte: 15 } });
    expect(upd.isError, upd.text).toBe(false);
    const cfg = await call(producao, "ver_configuracao_producao");
    expect(cfg.json.minutesPerUnit).toMatchObject({ arte: 15, impressao: 2 });
    expect(cfg.json.availableMinutesByWeekday).toEqual([0, 240, 240, 240, 240, 240, 0]);
  });
});

describe("HTTP", () => {
  let http: { server: Server; url: string };
  const token = "t".repeat(40);
  beforeEach(async () => {
    http = await startHttpServer({ db, token, host: "127.0.0.1", port: 0 });
  });
  afterEach(async () => {
    await new Promise((r) => http.server.close(r));
  });

  it("recusa sem token e com token errado; funciona com o certo", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect((await fetch(`${http.url}/mcp/gerente`, { method: "POST", body })).status).toBe(401);
    expect((await fetch(`${http.url}/mcp/gerente`, { method: "POST", body, headers: { authorization: "Bearer errado" } })).status).toBe(401);
    expect((await fetch(`${http.url}/mcp/intruso`, { method: "POST", body, headers: { authorization: `Bearer ${token}` } })).status).toBe(404);

    const client = new Client({ name: "teste", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${http.url}/mcp/gerente`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }),
    );
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("resumo_painel");
    const r = (await client.callTool({ name: "resumo_painel", arguments: {} })) as { content: Array<{ text: string }> };
    expect(JSON.parse(r.content[0]!.text).totalRecebidos).toBe(0);
    await client.close();
  });
});
