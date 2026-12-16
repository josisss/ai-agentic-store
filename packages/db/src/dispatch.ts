import type { Db } from "./client.ts";
import { DomainError, recordEvent } from "./common.ts";
import { moveItems } from "./production.ts";

export const CHECKLIST_ITEMS = [
  "produto_produzido",
  "acabamento_realizado",
  "produto_conferido",
  "embalagem_preparada",
  "protecao_do_produto",
  "etiqueta_conferida",
  "documento_fiscal_conferido",
] as const;
export type ChecklistItem = (typeof CHECKLIST_ITEMS)[number];

export interface DispatchEvidence {
  /** Código de rastreio da etiqueta/postagem. */
  trackingCode?: string;
  /** A plataforma informou que o pacote foi postado/coletado. */
  platformShipped?: boolean;
  /** Você confirmou pessoalmente (só vale quando o ator é "user"). */
  userConfirmed?: boolean;
}

export async function markChecklist(db: Db, args: { orderId: string; item: ChecklistItem; done: boolean; actor: string }) {
  await db.query(
    `INSERT INTO shipments (order_id, checklist) VALUES ($1, jsonb_build_object($2::text, $3::boolean))
     ON CONFLICT (order_id) DO UPDATE SET checklist = shipments.checklist || jsonb_build_object($2::text, $3::boolean), updated_at = now()`,
    [args.orderId, args.item, args.done],
  );
  await recordEvent(db, { entityType: "order", entityId: args.orderId, type: "despacho.checklist", actor: args.actor, data: { item: args.item, done: args.done } });
}

/**
 * Registra o despacho. Nunca acontece sem confirmação real: código de rastreio, status da
 * plataforma ou sua confirmação explícita. Também exige produção concluída (embalado) e,
 * quando o pedido pede nota, documento fiscal emitido.
 */
export async function confirmDispatch(db: Db, args: { orderId: string; actor: string; evidence: DispatchEvidence }) {
  const ev = args.evidence;
  const hasEvidence = Boolean(ev.trackingCode?.trim()) || ev.platformShipped === true || (ev.userConfirmed === true && args.actor === "user");
  if (!hasEvidence) {
    throw new DomainError("Não marquei como despachado: falta confirmação real (rastreio, status da plataforma ou confirmação sua).");
  }
  return db.tx(async (t) => {
    const [order] = await t.query<{ id: string; code: string; lifecycle: string; fiscal_required: boolean }>(
      `SELECT id, code, lifecycle, fiscal_required FROM orders WHERE id = $1 FOR UPDATE`,
      [args.orderId],
    );
    if (!order) throw new DomainError("Pedido não encontrado.");
    if (order.lifecycle !== "ativo") throw new DomainError(`Pedido ${order.code} está ${order.lifecycle}.`);

    const items = await t.query<{ id: string; title: string; status: string }>(`SELECT id, title, status FROM order_items WHERE order_id = $1`, [order.id]);
    const notReady = items.filter((i) => !["embalado", "aguardando_despacho"].includes(i.status));
    if (notReady.length) {
      throw new DomainError(`Pedido ${order.code} ainda não está embalado.`, { pendentes: notReady.map((i) => `${i.title}: ${i.status}`) });
    }
    if (order.fiscal_required) {
      const [doc] = await t.query(`SELECT 1 FROM fiscal_documents WHERE order_id = $1 AND status = 'emitida'`, [order.id]);
      if (!doc) throw new DomainError(`Pedido ${order.code} precisa de documento fiscal emitido antes do despacho.`);
    }

    await moveItems(t, { itemIds: items.map((i) => i.id), to: "despachado", actor: args.actor, viaDispatchConfirmation: true });
    await t.query(
      `INSERT INTO shipments (order_id, tracking_code, evidence, confirmed_by, confirmed_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (order_id) DO UPDATE SET tracking_code = EXCLUDED.tracking_code, evidence = EXCLUDED.evidence,
         confirmed_by = EXCLUDED.confirmed_by, confirmed_at = now(), updated_at = now()`,
      [order.id, ev.trackingCode?.trim() || null, JSON.stringify(ev), args.actor],
    );
    await t.query(`UPDATE orders SET lifecycle = 'concluido', updated_at = now() WHERE id = $1`, [order.id]);
    await recordEvent(t, { entityType: "order", entityId: order.id, type: "order.despachado", actor: args.actor, data: ev });
    return { orderId: order.id, code: order.code };
  });
}
