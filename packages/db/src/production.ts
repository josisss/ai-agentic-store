import {
  ACTIVITY_COMPLETES_TO,
  type Activity,
  buildPlan,
  checkTransition,
  type MatchCandidate,
  type MatchResult,
  type PlannableItem,
  type PlanResult,
  type ProductionState,
  prioritize,
  resolveCompletion,
  STATE_LABELS,
  stateIndex,
} from "@agentic-store/core";
import type { Db } from "./client.ts";
import { DomainError, loadSettings, recordEvent } from "./common.ts";
import { recomputeOrderStatus } from "./orders.ts";

interface ItemRow {
  item_id: string;
  order_id: string;
  order_code: string;
  line_no: number;
  platform: string;
  title: string;
  franchise: string | null;
  character: string | null;
  variation: string | null;
  quantity: number;
  status: ProductionState;
  batch_key: string;
  internal_due: Date | null;
  ship_by: Date | null;
  placed_at: Date;
  not_before: Date | null;
}

export type OpenItem = PlannableItem & { character: string | null; variation: string | null };

/** Itens de pedidos ativos que ainda têm produção/embalagem pela frente. */
export async function loadOpenItems(db: Db): Promise<OpenItem[]> {
  const rows = await db.query<ItemRow>(
    `SELECT i.id AS item_id, o.id AS order_id, o.code AS order_code, i.line_no, o.platform, i.title, i.franchise, i.character,
            i.variation, i.quantity, i.status, i.batch_key, o.internal_due, o.ship_by, o.placed_at, o.not_before
       FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.lifecycle = 'ativo' AND i.status NOT IN ('embalado', 'aguardando_despacho', 'despachado')`,
  );
  return rows.map((r) => ({
    itemId: r.item_id,
    orderId: r.order_id,
    orderCode: r.order_code,
    lineNo: r.line_no,
    platform: r.platform,
    title: r.title,
    franchise: r.franchise,
    quantity: r.quantity,
    status: r.status,
    batchKey: r.batch_key,
    internalDue: r.internal_due,
    shipBy: r.ship_by,
    placedAt: r.placed_at,
    notBefore: r.not_before,
    character: r.character,
    variation: r.variation,
  }));
}

export async function productionPlan(db: Db, now = new Date()): Promise<PlanResult> {
  const [settings, items] = await Promise.all([loadSettings(db), loadOpenItems(db)]);
  return buildPlan(items, settings, now);
}

/**
 * Move itens para um estado. Tudo ou nada: se algum item não puder mudar, nada muda e o erro
 * diz qual e por quê.
 */
export async function moveItems(
  db: Db,
  args: { itemIds: string[]; to: ProductionState; actor: string; reason?: string; viaDispatchConfirmation?: boolean },
): Promise<Array<{ itemId: string; from: ProductionState; to: ProductionState }>> {
  if (args.itemIds.length === 0) throw new DomainError("Nenhum item informado.");
  return db.tx(async (t) => {
    const rows = await t.query<{ id: string; status: ProductionState; order_id: string; lifecycle: string; title: string }>(
      `SELECT i.id, i.status, i.order_id, o.lifecycle, i.title
         FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE i.id = ANY($1::uuid[]) FOR UPDATE OF i`,
      [args.itemIds],
    );
    const missing = args.itemIds.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw new DomainError("Itens não encontrados.", { missing });

    const problems: string[] = [];
    for (const r of rows) {
      if (r.lifecycle !== "ativo") problems.push(`${r.title}: o pedido está ${r.lifecycle}.`);
      const check = checkTransition(r.status, args.to, args);
      if (!check.ok) problems.push(`${r.title}: ${check.reason}`);
    }
    if (problems.length) throw new DomainError("Não atualizei nada.", { problems });

    const moved = [];
    for (const r of rows) {
      await t.query(`UPDATE order_items SET status = $2, updated_at = now() WHERE id = $1`, [r.id, args.to]);
      await recordEvent(t, {
        entityType: "order_item",
        entityId: r.id,
        type: "item.estado_alterado",
        actor: args.actor,
        data: { from: r.status, to: args.to, reason: args.reason ?? null, orderId: r.order_id },
      });
      moved.push({ itemId: r.id, from: r.status, to: args.to });
    }
    for (const orderId of new Set(rows.map((r) => r.order_id))) await recomputeOrderStatus(t, orderId);
    return moved;
  });
}

export type CompletionOutcome =
  | { kind: "updated"; activity: Activity; to: ProductionState; units: number; items: Array<{ itemId: string; orderCode: string; title: string; quantity: number }> }
  | Exclude<MatchResult, { kind: "exact" }>;

/**
 * "Terminei de <atividade> as N unidades de <busca>".
 * Sem `itemIds`: só atualiza quando não há ambiguidade; senão devolve os candidatos para você escolher.
 * Com `itemIds` (sua confirmação): atualiza exatamente esses itens.
 */
export async function completeActivity(
  db: Db,
  args: { activity: Activity; actor: string; query?: string; quantity?: number; itemIds?: string[] },
): Promise<CompletionOutcome> {
  const to = ACTIVITY_COMPLETES_TO[args.activity];
  const settings = await loadSettings(db);
  const open = prioritize(await loadOpenItems(db), settings) as OpenItem[];
  const candidates: MatchCandidate[] = open.map((i) => ({
    itemId: i.itemId,
    orderCode: i.orderCode,
    title: i.title,
    franchise: i.franchise,
    character: i.character,
    variation: i.variation,
    quantity: i.quantity,
    status: i.status,
  }));

  let chosen: MatchCandidate[];
  if (args.itemIds?.length) {
    chosen = args.itemIds.map((id) => {
      const c = candidates.find((x) => x.itemId === id);
      if (!c) throw new DomainError(`Item ${id} não está aberto na produção.`);
      if (stateIndex(c.status) >= stateIndex(to)) {
        throw new DomainError(`"${c.title}" (${c.orderCode}) já passou de "${STATE_LABELS[to]}".`);
      }
      return c;
    });
  } else {
    if (!args.query) throw new DomainError("Diga o que foi concluído (ex.: personagem, jogo ou pedido).");
    const match = resolveCompletion(candidates, args.query, args.activity, args.quantity);
    if (match.kind !== "exact") return match;
    chosen = match.items;
  }

  await moveItems(db, { itemIds: chosen.map((c) => c.itemId), to, actor: args.actor });
  return {
    kind: "updated",
    activity: args.activity,
    to,
    units: chosen.reduce((s, c) => s + c.quantity, 0),
    items: chosen.map((c) => ({ itemId: c.itemId, orderCode: c.orderCode, title: c.title, quantity: c.quantity })),
  };
}
