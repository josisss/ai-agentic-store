import {
  batchKeyFor,
  internalDueFrom,
  type NormalizedOrder,
  NormalizedOrderSchema,
  orderFingerprint,
  type ProductionSettings,
} from "@agentic-store/core";
import type { Db } from "./client.ts";
import { loadSettings, notify, recordEvent } from "./common.ts";

export type IntakeResult =
  | { result: "created"; orderId: string; code: string }
  | { result: "duplicate"; orderId: string; code: string }
  | { result: "updated"; orderId: string; code: string; changes: string[] }
  | { result: "cancelled"; orderId: string; code: string; productionStarted: boolean };

interface OrderRow {
  id: string;
  code: string;
  lifecycle: string;
  fingerprint: string;
  platform_status: string;
  ship_by: Date | null;
  paid_at: Date | null;
}

const PLATFORM_LABEL: Record<string, string> = { shopee: "Shopee", tiktok: "TikTok Shop", manual: "Manual" };

/**
 * Entrada única de pedidos (webhook, polling, cadastro manual). Garante:
 * - um pedido por (plataforma, id externo) — duplicado é reconhecido e ignorado;
 * - alteração real (prazo, status, itens) é aplicada com histórico;
 * - cancelamento é registrado e alerta você, com destaque se a produção já começou;
 * - itens não mudam depois que a produção começou: o pedido vai para "atenção".
 */
export async function intakeOrder(db: Db, input: unknown, actor: string): Promise<IntakeResult> {
  const order = NormalizedOrderSchema.parse(input);
  const fingerprint = orderFingerprint(order);
  const settings = await loadSettings(db);

  return db.tx(async (t) => {
    let [existing] = await t.query<OrderRow>(
      `SELECT id, code, lifecycle, fingerprint, platform_status, ship_by, paid_at
         FROM orders WHERE platform = $1 AND external_id = $2 FOR UPDATE`,
      [order.platform, order.externalId],
    );
    if (!existing) {
      const created = await createOrder(t, order, fingerprint, settings, actor);
      if (created) return created;
      // Outra entrega do mesmo pedido gravou primeiro (corrida webhook × polling): segue como existente.
      [existing] = await t.query<OrderRow>(
        `SELECT id, code, lifecycle, fingerprint, platform_status, ship_by, paid_at
           FROM orders WHERE platform = $1 AND external_id = $2 FOR UPDATE`,
        [order.platform, order.externalId],
      );
      if (!existing) throw new Error("Pedido sumiu durante o registro; tente novamente.");
    }
    if (existing.fingerprint === fingerprint) {
      await recordEvent(t, { entityType: "order", entityId: existing.id, type: "order.duplicado_ignorado", actor });
      return { result: "duplicate", orderId: existing.id, code: existing.code };
    }
    return updateOrder(t, existing, order, fingerprint, settings, actor);
  });
}

function notBeforeFor(order: NormalizedOrder, settings: ProductionSettings): Date | null {
  const hold = settings.holdAfterPaymentMinutes[order.platform];
  if (!hold || !order.paidAt) return null;
  return new Date(order.paidAt.getTime() + hold * 60_000);
}

async function createOrder(
  t: Db,
  order: NormalizedOrder,
  fingerprint: string,
  settings: ProductionSettings,
  actor: string,
): Promise<IntakeResult | null> {
  let customerId: string | null = null;
  if (order.buyer) {
    const [c] = await t.query<{ id: string }>(
      `INSERT INTO customers (platform, external_buyer_id, display_name) VALUES ($1, $2, $3)
       ON CONFLICT (platform, external_buyer_id) DO UPDATE SET display_name = COALESCE(EXCLUDED.display_name, customers.display_name)
       RETURNING id`,
      [order.platform, order.buyer.externalId, order.buyer.displayName ?? null],
    );
    customerId = c!.id;
  }

  const attention: string[] = [];
  if (!order.shipBy) attention.push("A plataforma não informou prazo de postagem.");
  const lifecycle = order.isCancelled ? "cancelado" : "ativo";

  const [row] = await t.query<{ id: string; code: string }>(
    `INSERT INTO orders (code, platform, external_id, customer_id, platform_status, lifecycle, needs_attention,
                         attention_reason, placed_at, paid_at, ship_by, internal_due, not_before, fiscal_required,
                         fingerprint, raw)
     VALUES ($16 || '-' || lpad(nextval('order_code_seq')::text, 6, '0'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (platform, external_id) DO NOTHING
     RETURNING id, code`,
    [
      order.platform,
      order.externalId,
      customerId,
      order.platformStatus,
      lifecycle,
      attention.length > 0,
      attention.join(" ") || null,
      order.placedAt,
      order.paidAt ?? null,
      order.shipBy ?? null,
      internalDueFrom(order.shipBy, settings),
      notBeforeFor(order, settings),
      order.fiscalRequired,
      fingerprint,
      JSON.stringify(order.raw ?? null),
      settings.orderCodePrefix,
    ],
  );
  if (!row) return null;
  const { id, code } = row;
  await insertItems(t, id, order);

  const units = order.items.reduce((s, i) => s + i.quantity, 0);
  await recordEvent(t, {
    entityType: "order",
    entityId: id,
    type: "order.registrado",
    actor,
    data: { platform: order.platform, externalId: order.externalId, items: order.items.length, units, lifecycle },
  });
  if (lifecycle === "ativo") {
    const due = order.shipBy ? ` Postar até ${order.shipBy.toLocaleString("pt-BR", { timeZone: settings.timezone })}.` : "";
    await notify(t, {
      kind: "novo_pedido",
      title: `Novo pedido ${code} (${PLATFORM_LABEL[order.platform]})`,
      body: `${units} unidade(s): ${order.items.map((i) => `${i.quantity}× ${i.title}`).join(", ")}.${due}`,
      dedupeKey: `novo_pedido:${id}`,
      data: { orderId: id },
    });
  }
  return { result: "created", orderId: id, code };
}

async function insertItems(t: Db, orderId: string, order: NormalizedOrder): Promise<void> {
  for (const item of order.items) {
    const product = item.sku
      ? (await t.query<{ id: string; franchise: string | null; character: string | null }>(
          `SELECT id, franchise, character FROM products WHERE sku = $1`,
          [item.sku],
        ))[0]
      : undefined;
    const franchise = item.franchise ?? product?.franchise ?? undefined;
    await t.query(
      `INSERT INTO order_items (order_id, line_no, product_id, sku, title, franchise, character, variation, quantity, customization, batch_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        orderId,
        item.lineNo,
        product?.id ?? null,
        item.sku ?? null,
        item.title,
        franchise ?? null,
        item.character ?? product?.character ?? null,
        item.variation ?? null,
        item.quantity,
        item.customization ?? null,
        batchKeyFor({ franchise, title: item.title }),
      ],
    );
  }
}

async function productionStarted(t: Db, orderId: string): Promise<boolean> {
  const [r] = await t.query<{ started: boolean }>(
    `SELECT bool_or(status <> 'aguardando_producao') AS started FROM order_items WHERE order_id = $1`,
    [orderId],
  );
  return Boolean(r?.started);
}

async function updateOrder(
  t: Db,
  existing: OrderRow,
  order: NormalizedOrder,
  fingerprint: string,
  settings: ProductionSettings,
  actor: string,
): Promise<IntakeResult> {
  const started = await productionStarted(t, existing.id);

  if (order.isCancelled && existing.lifecycle !== "cancelado") {
    await t.query(
      `UPDATE orders SET lifecycle = 'cancelado', platform_status = $2, fingerprint = $3, raw = $4,
              needs_attention = $5, attention_reason = $6, updated_at = now() WHERE id = $1`,
      [
        existing.id,
        order.platformStatus,
        fingerprint,
        JSON.stringify(order.raw ?? null),
        started,
        started ? "Cancelado na plataforma depois que a produção começou: separe o material já feito." : null,
      ],
    );
    await recordEvent(t, { entityType: "order", entityId: existing.id, type: "order.cancelado", actor, data: { productionStarted: started, platformStatus: order.platformStatus } });
    await notify(t, {
      kind: "cancelamento",
      title: `Pedido ${existing.code} foi cancelado`,
      body: started
        ? "Atenção: a produção já tinha começado. Pare este pedido e guarde o que já foi feito."
        : "Ainda não tinha começado a produção. Saiu da fila.",
      dedupeKey: `cancelamento:${existing.id}`,
      data: { orderId: existing.id },
    });
    return { result: "cancelled", orderId: existing.id, code: existing.code, productionStarted: started };
  }

  const changes: string[] = [];
  if (existing.platform_status !== order.platformStatus) changes.push("status_plataforma");
  if ((existing.ship_by?.getTime() ?? null) !== (order.shipBy?.getTime() ?? null)) changes.push("prazo_postagem");
  if ((existing.paid_at?.getTime() ?? null) !== (order.paidAt?.getTime() ?? null)) changes.push("pagamento");

  const currentItems = await t.query<{ line_no: number; sku: string | null; title: string; variation: string | null; quantity: number; customization: string | null }>(
    `SELECT line_no, sku, title, variation, quantity, customization FROM order_items WHERE order_id = $1 ORDER BY line_no`,
    [existing.id],
  );
  const sig = (i: { sku?: string | null; title: string; variation?: string | null; quantity: number; customization?: string | null }) =>
    [i.sku ?? "", i.title, i.variation ?? "", i.quantity, i.customization ?? ""].join("|");
  const before = currentItems.map((i) => `${i.line_no}:${sig(i)}`).join(";");
  const after = [...order.items].sort((a, b) => a.lineNo - b.lineNo).map((i) => `${i.lineNo}:${sig(i)}`).join(";");
  const itemsChanged = before !== after;

  let attentionReason: string | null = null;
  if (itemsChanged) {
    if (started) {
      attentionReason = "Os itens mudaram na plataforma depois que a produção começou. Confira antes de continuar.";
      changes.push("itens_alterados_bloqueado");
    } else {
      await t.query(`DELETE FROM order_items WHERE order_id = $1`, [existing.id]);
      await insertItems(t, existing.id, order);
      changes.push("itens");
    }
  }

  await t.query(
    `UPDATE orders SET platform_status = $2, paid_at = $3, ship_by = $4, internal_due = $5, fingerprint = $6, raw = $7,
            needs_attention = needs_attention OR $8, attention_reason = COALESCE($9, attention_reason), updated_at = now()
      WHERE id = $1`,
    [
      existing.id,
      order.platformStatus,
      order.paidAt ?? null,
      order.shipBy ?? null,
      internalDueFrom(order.shipBy, settings),
      fingerprint,
      JSON.stringify(order.raw ?? null),
      attentionReason !== null,
      attentionReason,
    ],
  );
  await recordEvent(t, { entityType: "order", entityId: existing.id, type: "order.atualizado", actor, data: { changes } });
  if (attentionReason) {
    await notify(t, { kind: "atencao", title: `Pedido ${existing.code} precisa de atenção`, body: attentionReason, dedupeKey: `atencao_itens:${existing.id}:${fingerprint}` });
  }
  await recomputeOrderStatus(t, existing.id);
  return { result: "updated", orderId: existing.id, code: existing.code, changes };
}

/** Estado de produção do pedido = estado do item menos avançado. */
export async function recomputeOrderStatus(db: Db, orderId: string): Promise<void> {
  await db.query(
    `UPDATE orders o SET production_status = s.status, updated_at = now()
       FROM (
         SELECT status FROM order_items WHERE order_id = $1
         ORDER BY array_position(ARRAY['aguardando_producao','em_producao','arte_finalizada','aguardando_impressao','impresso',
           'em_acabamento','aguardando_conferencia','pronto_para_embalagem','embalado','aguardando_despacho','despachado']::text[], status)
         LIMIT 1
       ) s
      WHERE o.id = $1 AND o.production_status IS DISTINCT FROM s.status`,
    [orderId],
  );
}

export interface OrderDetail {
  id: string;
  code: string;
  platform: string;
  external_id: string;
  lifecycle: string;
  production_status: string;
  needs_attention: boolean;
  attention_reason: string | null;
  ship_by: Date | null;
  internal_due: Date | null;
  fiscal_required: boolean;
  items: Array<{ id: string; line_no: number; title: string; franchise: string | null; quantity: number; status: string; customization: string | null }>;
}

export async function getOrder(db: Db, idOrCode: string): Promise<OrderDetail | null> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(idOrCode);
  const [o] = await db.query<Omit<OrderDetail, "items">>(
    `SELECT id, code, platform, external_id, lifecycle, production_status, needs_attention, attention_reason,
            ship_by, internal_due, fiscal_required
       FROM orders WHERE ${isUuid ? "id = $1::uuid" : "code = $1 OR external_id = $1"} LIMIT 1`,
    [idOrCode],
  );
  if (!o) return null;
  const items = await db.query<OrderDetail["items"][number]>(
    `SELECT id, line_no, title, franchise, quantity, status, customization FROM order_items WHERE order_id = $1 ORDER BY line_no`,
    [o.id],
  );
  return { ...o, items };
}

export const ORDER_FILTERS = [
  "ativos",
  "atencao",
  "atrasados",
  "proximos_do_prazo",
  "aguardando_producao",
  "em_producao",
  "prontos_para_embalagem",
  "aguardando_despacho",
  "concluidos",
  "cancelados",
] as const;
export type OrderFilter = (typeof ORDER_FILTERS)[number];

const NOT_PACKED = `production_status NOT IN ('embalado','aguardando_despacho','despachado')`;
const FILTER_SQL: Record<OrderFilter, string> = {
  ativos: `lifecycle = 'ativo'`,
  atencao: `needs_attention AND lifecycle <> 'concluido'`,
  atrasados: `lifecycle = 'ativo' AND internal_due < $1 AND ${NOT_PACKED}`,
  proximos_do_prazo: `lifecycle = 'ativo' AND internal_due >= $1 AND internal_due < $1 + make_interval(hours => $2) AND ${NOT_PACKED}`,
  aguardando_producao: `lifecycle = 'ativo' AND production_status = 'aguardando_producao'`,
  em_producao: `lifecycle = 'ativo' AND production_status IN ('em_producao','arte_finalizada','aguardando_impressao','impresso','em_acabamento','aguardando_conferencia')`,
  prontos_para_embalagem: `lifecycle = 'ativo' AND production_status = 'pronto_para_embalagem'`,
  aguardando_despacho: `lifecycle = 'ativo' AND production_status IN ('embalado','aguardando_despacho')`,
  concluidos: `lifecycle = 'concluido'`,
  cancelados: `lifecycle = 'cancelado'`,
};

export interface OrderListRow {
  code: string;
  platform: string;
  external_id: string;
  lifecycle: string;
  production_status: string;
  needs_attention: boolean;
  attention_reason: string | null;
  ship_by: Date | null;
  internal_due: Date | null;
  units: number;
}

/** Lista pedidos por situação, do prazo mais próximo para o mais distante. */
export async function listOrders(
  db: Db,
  args: { filter: OrderFilter; now?: Date; nearHours?: number; limit?: number },
): Promise<OrderListRow[]> {
  return db.query<OrderListRow>(
    `SELECT o.code, o.platform, o.external_id, o.lifecycle, o.production_status, o.needs_attention, o.attention_reason,
            o.ship_by, o.internal_due, (SELECT coalesce(sum(quantity), 0)::int FROM order_items i WHERE i.order_id = o.id) AS units
       FROM orders o
      WHERE ${FILTER_SQL[args.filter]} AND $1::timestamptz IS NOT NULL AND $2::int IS NOT NULL
      ORDER BY o.internal_due NULLS LAST, o.placed_at
      LIMIT $3`,
    [args.now ?? new Date(), args.nearHours ?? 24, Math.min(args.limit ?? 50, 200)],
  );
}
