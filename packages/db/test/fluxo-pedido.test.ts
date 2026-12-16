import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completeActivity,
  confirmDispatch,
  consumeApproval,
  createTestDb,
  dashboardSummary,
  type Db,
  decideApproval,
  getOrder,
  intakeOrder,
  migrate,
  moveItems,
  productionPlan,
  requestApproval,
  saveSettings,
} from "../src/index.ts";

// Dados simulados: somente para teste. Nada aqui representa pedido real.
const NOW = new Date("2026-12-14T11:00:00Z");

function shopeeOrder(externalId: string, overrides: Record<string, unknown> = {}) {
  return {
    platform: "shopee",
    externalId,
    platformStatus: "READY_TO_SHIP",
    buyer: { externalId: `buyer-${externalId}`, displayName: "Cliente Teste" },
    placedAt: "2026-12-13T15:00:00Z",
    paidAt: "2026-12-13T15:05:00Z",
    shipBy: "2026-12-16T21:00:00Z",
    fiscalRequired: true,
    items: [
      { lineNo: 1, title: "Photocard Abigail", franchise: "Stardew Valley", character: "Abigail", quantity: 3 },
      { lineNo: 2, title: "Photocard Sebastian", franchise: "Stardew Valley", character: "Sebastian", quantity: 2 },
    ],
    ...overrides,
  };
}

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  await migrate(db);
  await saveSettings(db, { availableMinutesByWeekday: [0, 240, 240, 240, 240, 240, 0] }, "user");
});
afterEach(async () => {
  await db.close();
});

async function count(table: string, where = "true", params: unknown[] = []) {
  const [r] = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params);
  return r!.n;
}

describe("entrada de pedidos", () => {
  it("registra com código interno, mantém o id da plataforma, calcula prazo interno e notifica", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-1"), "system:teste");
    expect(r.result).toBe("created");
    const o = (await getOrder(db, r.code))!;
    expect(o.code).toMatch(/^PED-\d{6}$/);
    expect(o.external_id).toBe("SHP-1");
    expect(o.internal_due!.toISOString()).toBe("2026-12-15T21:00:00.000Z"); // 24h de margem padrão
    expect(o.items.map((i) => i.status)).toEqual(["aguardando_producao", "aguardando_producao"]);
    expect(await count("notifications", "kind = 'novo_pedido'")).toBe(1);
  });

  it("o mesmo pedido entregue duas vezes (webhook + polling) não duplica", async () => {
    const a = await intakeOrder(db, shopeeOrder("SHP-2"), "system:webhook");
    const b = await intakeOrder(db, shopeeOrder("SHP-2"), "system:polling");
    expect(b).toEqual({ result: "duplicate", orderId: a.orderId, code: a.code });
    expect(await count("orders")).toBe(1);
    expect(await count("order_items")).toBe(2);
    expect(await count("notifications")).toBe(1);
  });

  it("entregas simultâneas do mesmo pedido também não duplicam", async () => {
    const results = await Promise.all([1, 2, 3].map(() => intakeOrder(db, shopeeOrder("SHP-3"), "system:webhook")));
    expect(results.filter((r) => r.result === "created")).toHaveLength(1);
    expect(await count("orders")).toBe(1);
  });

  it("mesmo id externo em plataformas diferentes são pedidos diferentes", async () => {
    await intakeOrder(db, shopeeOrder("X-1"), "system:teste");
    await intakeOrder(db, { ...shopeeOrder("X-1"), platform: "tiktok" }, "system:teste");
    expect(await count("orders")).toBe(2);
  });

  it("pedido sem prazo entra marcado para atenção, sem inventar prazo", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-4", { shipBy: undefined }), "system:teste");
    const o = (await getOrder(db, r.code))!;
    expect(o.needs_attention).toBe(true);
    expect(o.internal_due).toBeNull();
  });

  it("TikTok: não entra no plano antes de 1h após o pagamento (janela de arrependimento)", async () => {
    await intakeOrder(db, shopeeOrder("TT-1", { platform: "tiktok", paidAt: "2026-12-14T10:30:00Z" }), "system:teste");
    const [o] = await db.query<{ not_before: Date }>(`SELECT not_before FROM orders`);
    expect(o!.not_before.toISOString()).toBe("2026-12-14T11:30:00.000Z");
  });
});

describe("alterações e cancelamentos vindos da plataforma", () => {
  it("cancelamento antes da produção: sai da fila e avisa", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-10"), "system:teste");
    const c = await intakeOrder(db, shopeeOrder("SHP-10", { isCancelled: true, platformStatus: "CANCELLED" }), "system:teste");
    expect(c).toMatchObject({ result: "cancelled", productionStarted: false });
    const plan = await productionPlan(db, NOW);
    expect(plan.totals.items).toBe(0);
    expect((await getOrder(db, r.code))!.needs_attention).toBe(false);
    expect(await count("notifications", "kind = 'cancelamento'")).toBe(1);
  });

  it("cancelamento depois de começar: alerta com destaque e marca atenção", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-11"), "system:teste");
    const o = (await getOrder(db, r.code))!;
    await moveItems(db, { itemIds: [o.items[0]!.id], to: "impresso", actor: "agent:producao" });
    const c = await intakeOrder(db, shopeeOrder("SHP-11", { isCancelled: true, platformStatus: "CANCELLED" }), "system:teste");
    expect(c).toMatchObject({ result: "cancelled", productionStarted: true });
    expect((await getOrder(db, r.code))!.needs_attention).toBe(true);
  });

  it("itens alterados depois que a produção começou não são sobrescritos", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-12"), "system:teste");
    const o = (await getOrder(db, r.code))!;
    await moveItems(db, { itemIds: [o.items[0]!.id], to: "em_producao", actor: "agent:producao" });
    const changed = shopeeOrder("SHP-12");
    changed.items[0]!.quantity = 7;
    const u = await intakeOrder(db, changed, "system:teste");
    expect(u.result).toBe("updated");
    const after = (await getOrder(db, r.code))!;
    expect(after.items[0]!.quantity).toBe(3);
    expect(after.needs_attention).toBe(true);
  });

  it("novo prazo da plataforma recalcula o prazo interno", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-13"), "system:teste");
    await intakeOrder(db, shopeeOrder("SHP-13", { shipBy: "2026-12-18T21:00:00Z" }), "system:teste");
    expect((await getOrder(db, r.code))!.internal_due!.toISOString()).toBe("2026-12-17T21:00:00.000Z");
  });
});

describe("produção conversada", () => {
  it("'terminei a arte dos 5 de Stardew Valley' atualiza os dois itens e o pedido", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-20"), "system:teste");
    const out = await completeActivity(db, { activity: "arte", query: "Stardew Valley", quantity: 5, actor: "agent:producao" });
    expect(out.kind).toBe("updated");
    const o = (await getOrder(db, r.code))!;
    expect(o.items.map((i) => i.status)).toEqual(["arte_finalizada", "arte_finalizada"]);
    expect(o.production_status).toBe("arte_finalizada");
    expect(await count("events", "type = 'item.estado_alterado'")).toBe(2);
  });

  it("com ambiguidade não altera nada e devolve candidatos; depois confirma pelos ids", async () => {
    await intakeOrder(db, shopeeOrder("SHP-21"), "system:teste");
    await intakeOrder(db, shopeeOrder("SHP-22", { shipBy: "2026-12-20T21:00:00Z" }), "system:teste");
    const out = await completeActivity(db, { activity: "impressao", query: "stardew", quantity: 5, actor: "agent:producao" });
    expect(out.kind).toBe("ambiguous");
    expect(await count("order_items", "status <> 'aguardando_producao'")).toBe(0);
    if (out.kind !== "ambiguous") return;
    // Sugestão segue a prioridade: os itens do pedido com prazo mais próximo.
    const ids = out.suggestion!.map((s) => s.itemId);
    const confirmed = await completeActivity(db, { activity: "impressao", itemIds: ids, actor: "agent:producao" });
    expect(confirmed).toMatchObject({ kind: "updated", units: 5 });
    expect(await count("order_items", "status = 'impresso'")).toBe(2);
  });

  it("planejamento usa a disponibilidade configurada", async () => {
    await intakeOrder(db, shopeeOrder("SHP-23"), "system:teste");
    const plan = await productionPlan(db, NOW);
    expect(plan.days[0]!.capacityMinutes).toBe(240);
    expect(plan.totals.units).toBe(5);
    expect(plan.atRisk).toHaveLength(0);
  });
});

describe("despacho", () => {
  async function packedOrder(id: string, fiscalRequired = true) {
    const r = await intakeOrder(db, shopeeOrder(id, { fiscalRequired }), "system:teste");
    const o = (await getOrder(db, r.code))!;
    await moveItems(db, { itemIds: o.items.map((i) => i.id), to: "embalado", actor: "agent:producao" });
    return o;
  }

  it("agente sem evidência não despacha; produção incompleta bloqueia", async () => {
    const r = await intakeOrder(db, shopeeOrder("SHP-30", { fiscalRequired: false }), "system:teste");
    await expect(confirmDispatch(db, { orderId: r.orderId, actor: "agent:expedicao", evidence: { userConfirmed: true } })).rejects.toThrow(/confirmação real/);
    await expect(confirmDispatch(db, { orderId: r.orderId, actor: "agent:expedicao", evidence: { trackingCode: "BR123" } })).rejects.toThrow(/embalado/);
  });

  it("exige documento fiscal quando o pedido pede nota", async () => {
    const o = await packedOrder("SHP-31", true);
    await expect(confirmDispatch(db, { orderId: o.id, actor: "user", evidence: { userConfirmed: true } })).rejects.toThrow(/documento fiscal/);
    await db.query(`INSERT INTO fiscal_documents (order_id, status, number, access_key) VALUES ($1, 'emitida', '1', $2)`, [o.id, "3".repeat(44)]);
    const ok = await confirmDispatch(db, { orderId: o.id, actor: "user", evidence: { userConfirmed: true } });
    expect(ok.code).toBe(o.code);
    expect((await getOrder(db, o.code))!.lifecycle).toBe("concluido");
  });

  it("estado 'despachado' não pode ser setado por fora da confirmação", async () => {
    const o = await packedOrder("SHP-32", false);
    await expect(moveItems(db, { itemIds: [o.items[0]!.id], to: "despachado", actor: "user" })).rejects.toThrow();
  });
});

describe("aprovações", () => {
  it("só você aprova; execução exige o conteúdo exato aprovado; uso único", async () => {
    const payload = { listingId: "L1", priceCents: 1990 };
    const a = await requestApproval(db, { kind: "alterar_preco", summary: "Preço para R$ 19,90", payload, requestedBy: "agent:catalogo" });
    const again = await requestApproval(db, { kind: "alterar_preco", summary: "Preço para R$ 19,90", payload, requestedBy: "agent:catalogo" });
    expect(again.id).toBe(a.id);

    await expect(consumeApproval(db, { id: a.id, kind: "alterar_preco", payload, actor: "agent:catalogo" })).rejects.toThrow(/bloqueada/);
    await expect(decideApproval(db, { id: a.id, decision: "approved", actor: "agent:gerente" })).rejects.toThrow(/Apenas você/);
    await decideApproval(db, { id: a.id, decision: "approved", actor: "user" });

    await expect(consumeApproval(db, { id: a.id, kind: "alterar_preco", payload: { ...payload, priceCents: 990 }, actor: "agent:catalogo" })).rejects.toThrow(/bloqueada/);
    await consumeApproval(db, { id: a.id, kind: "alterar_preco", payload: { priceCents: 1990, listingId: "L1" }, actor: "agent:catalogo" });
    await expect(consumeApproval(db, { id: a.id, kind: "alterar_preco", payload, actor: "agent:catalogo" })).rejects.toThrow(/bloqueada/);
  });
});

describe("painel", () => {
  it("conta pedidos por situação, prazos e atrasos", async () => {
    await intakeOrder(db, shopeeOrder("D-1", { shipBy: "2026-12-15T20:00:00Z" }), "system:teste"); // prazo interno 14/12 20:00Z → próximo
    await intakeOrder(db, shopeeOrder("D-2", { shipBy: "2026-12-14T09:00:00Z" }), "system:teste"); // prazo interno vencido → atrasado
    const r3 = await intakeOrder(db, shopeeOrder("D-3"), "system:teste");
    await intakeOrder(db, shopeeOrder("D-4", { isCancelled: true }), "system:teste");
    const o3 = (await getOrder(db, r3.code))!;
    await moveItems(db, { itemIds: o3.items.map((i) => i.id), to: "pronto_para_embalagem", actor: "agent:producao" });

    const s = await dashboardSummary(db, NOW);
    expect(s).toMatchObject({
      totalRecebidos: 4,
      aguardandoProducao: 2,
      prontosParaEmbalagem: 1,
      proximosDoPrazo: 1,
      atrasados: 1,
      cancelados: 1,
    });
  });
});
