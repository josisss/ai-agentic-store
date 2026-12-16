import { describe, expect, it } from "vitest";
import {
  buildPlan,
  checkTransition,
  parseSettings,
  type PlannableItem,
  prioritize,
  resolveCompletion,
  type MatchCandidate,
} from "../src/index.ts";

// Dados simulados: somente para teste.
const NOW = new Date("2026-12-14T11:00:00Z"); // segunda-feira, 08:00 em São Paulo
const settings = parseSettings({
  minutesPerUnit: { arte: 10, impressao: 2, acabamento: 5, conferencia: 1, embalagem: 3 },
  setupMinutesPerBatch: { arte: 0, impressao: 10, acabamento: 0, conferencia: 0, embalagem: 0 },
  availableMinutesByWeekday: [0, 120, 120, 120, 120, 120, 0],
  batchWindowDays: 2,
});

function item(p: Partial<PlannableItem> & { itemId: string }): PlannableItem {
  return {
    orderId: `o-${p.itemId}`,
    orderCode: `PED-${p.itemId}`,
    lineNo: 1,
    platform: "shopee",
    title: "Photocard",
    franchise: null,
    quantity: 1,
    status: "aguardando_producao",
    batchKey: "x",
    internalDue: null,
    shipBy: null,
    placedAt: new Date("2026-12-10T12:00:00Z"),
    notBefore: null,
    ...p,
  };
}

describe("prioridade", () => {
  it("prazo mais próximo primeiro, e puxa itens do mesmo lote dentro da janela", () => {
    const a = item({ itemId: "a", batchKey: "genshin", internalDue: new Date("2026-12-15T12:00:00Z") });
    const b = item({ itemId: "b", batchKey: "stardew", internalDue: new Date("2026-12-16T12:00:00Z") });
    const c = item({ itemId: "c", batchKey: "genshin", internalDue: new Date("2026-12-17T00:00:00Z") });
    const d = item({ itemId: "d", batchKey: "genshin", internalDue: new Date("2026-12-25T00:00:00Z") });
    expect(prioritize([d, b, c, a], settings).map((i) => i.itemId)).toEqual(["a", "c", "b", "d"]);
  });

  it("no mesmo prazo, pedido mais antigo e depois o que ainda não começou", () => {
    const due = new Date("2026-12-15T12:00:00Z");
    const old = item({ itemId: "old", internalDue: due, placedAt: new Date("2026-12-01T00:00:00Z"), batchKey: "1" });
    const started = item({ itemId: "started", internalDue: due, status: "impresso", batchKey: "2" });
    const fresh = item({ itemId: "fresh", internalDue: due, batchKey: "3" });
    expect(prioritize([started, fresh, old], settings).map((i) => i.itemId)).toEqual(["old", "fresh", "started"]);
  });
});

describe("plano por capacidade", () => {
  it("respeita a capacidade diária, divide atividades e marca risco de prazo", () => {
    // 5 photocards: arte 50 + impressão 10 (+10 preparo) + acabamento 25 + conferência 5 + embalagem 15 = 115 min
    const a = item({ itemId: "a", quantity: 5, batchKey: "stardew", internalDue: new Date("2026-12-14T23:00:00Z") });
    // 10 photocards = 210 min, prazo terça
    const b = item({ itemId: "b", quantity: 10, batchKey: "genshin", internalDue: new Date("2026-12-15T23:00:00Z") });
    const plan = buildPlan([b, a], settings, NOW);

    expect(plan.generatedFor).toBe("2026-12-14");
    for (const d of plan.days) expect(d.usedMinutes).toBeLessThanOrEqual(d.capacityMinutes);
    const monday = plan.days[0]!;
    expect(monday.tasks.filter((t) => t.itemId === "a").map((t) => t.activity)).toEqual([
      "arte",
      "impressao",
      "acabamento",
      "conferencia",
      "embalagem",
    ]);
    expect(monday.usedMinutes).toBe(120);
    // b não termina até terça (precisa 210 min, sobram 5 na segunda + 120 na terça)
    expect(plan.atRisk.map((r) => r.itemId)).toEqual(["b"]);
    expect(plan.totals.units).toBe(15);
  });

  it("não agenda em dia sem disponibilidade e respeita 'não antes de'", () => {
    const sat = new Date("2026-12-19T11:00:00Z"); // sábado
    const a = item({ itemId: "a", quantity: 1, notBefore: new Date("2026-12-22T15:00:00Z") });
    const plan = buildPlan([a], settings, sat);
    const firstWithTasks = plan.days.find((d) => d.tasks.length > 0)!;
    expect(firstWithTasks.date).toBe("2026-12-22");
  });

  it("o que não cabe no horizonte vai para 'não agendado', nunca some", () => {
    const tiny = parseSettings({ ...settings, horizonDays: 2 });
    const big = item({ itemId: "big", quantity: 100 });
    const plan = buildPlan([big], tiny, NOW);
    expect(plan.unscheduled).toHaveLength(1);
    expect(plan.unscheduled[0]!.remainingMinutes).toBeGreaterThan(0);
  });
});

describe("transições", () => {
  it("agente não marca despachado nem volta etapa; você volta com motivo", () => {
    expect(checkTransition("embalado", "despachado", { actor: "agent:expedicao" }).ok).toBe(false);
    expect(checkTransition("impresso", "em_producao", { actor: "agent:producao", reason: "x" }).ok).toBe(false);
    expect(checkTransition("impresso", "em_producao", { actor: "user" }).ok).toBe(false);
    expect(checkTransition("impresso", "em_producao", { actor: "user", reason: "reimprimir" }).ok).toBe(true);
    expect(checkTransition("aguardando_producao", "impresso", { actor: "agent:producao" }).ok).toBe(true);
  });
});

describe("'terminei os 5 photocards de Stardew Valley'", () => {
  const c = (id: string, qty: number, title: string, status: MatchCandidate["status"] = "aguardando_producao"): MatchCandidate => ({
    itemId: id,
    orderCode: `PED-${id}`,
    title,
    franchise: title.includes("Stardew") ? "Stardew Valley" : "Genshin Impact",
    character: null,
    variation: null,
    quantity: qty,
    status,
  });

  it("atualiza direto quando a soma bate exatamente", () => {
    const r = resolveCompletion([c("1", 3, "Abigail Stardew"), c("2", 2, "Sebastian Stardew"), c("3", 4, "Raiden Genshin")], "stardew valley", "arte", 5);
    expect(r.kind).toBe("exact");
  });

  it("pergunta quando há mais itens que o informado, sugerindo pela prioridade", () => {
    const r = resolveCompletion([c("1", 3, "Abigail Stardew"), c("2", 2, "Sebastian Stardew"), c("3", 1, "Leah Stardew")], "stardew", "arte", 5);
    expect(r.kind).toBe("ambiguous");
    if (r.kind === "ambiguous") expect(r.suggestion?.map((s) => s.itemId)).toEqual(["1", "2"]);
  });

  it("sugestão pula o item que estoura a quantidade e pega o que cabe", () => {
    const r = resolveCompletion([c("1", 4, "Sebastian Stardew"), c("2", 3, "Abigail Stardew")], "stardew", "arte", 3);
    expect(r.kind).toBe("ambiguous");
    if (r.kind === "ambiguous") expect(r.suggestion?.map((s) => s.itemId)).toEqual(["2"]);
  });

  it("ignora itens que já passaram da etapa e acentos/maiúsculas", () => {
    const r = resolveCompletion([c("1", 5, "Abigail – Stardew Valley", "impresso")], "STÁRDEW", "arte", 5);
    expect(r.kind).toBe("none");
  });
});
