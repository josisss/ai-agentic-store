import type { Db } from "./client.ts";
import { DomainError, hashPayload, recordEvent } from "./common.ts";

export const APPROVAL_KINDS = [
  "publicar_anuncio",
  "alterar_preco",
  "cancelar_pedido",
  "emitir_nfe",
  "confirmar_operacao_fiscal",
  "alterar_envio",
  "acao_financeira",
] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export interface Approval {
  id: string;
  kind: ApprovalKind;
  summary: string;
  payload: unknown;
  status: "pending" | "approved" | "rejected" | "consumed" | "expired";
  requested_by: string;
  decided_by: string | null;
  expires_at: Date;
}

/** Um agente pede; fica pendente até você decidir. Pedido idêntico ainda pendente é reaproveitado. */
export async function requestApproval(
  db: Db,
  args: { kind: ApprovalKind; summary: string; payload: unknown; requestedBy: string; ttlHours?: number },
): Promise<Approval> {
  const hash = hashPayload(args.payload);
  return db.tx(async (t) => {
    const [same] = await t.query<Approval>(
      `SELECT * FROM approvals WHERE kind = $1 AND payload_hash = $2 AND status = 'pending' AND expires_at > now()`,
      [args.kind, hash],
    );
    if (same) return same;
    const [a] = await t.query<Approval>(
      `INSERT INTO approvals (kind, summary, payload, payload_hash, requested_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6)) RETURNING *`,
      [args.kind, args.summary, JSON.stringify(args.payload), hash, args.requestedBy, args.ttlHours ?? 48],
    );
    await recordEvent(t, { entityType: "approval", entityId: a!.id, type: "approval.solicitada", actor: args.requestedBy, data: { kind: args.kind, summary: args.summary } });
    return a!;
  });
}

/** Só você decide. Agentes recebem erro se tentarem. */
export async function decideApproval(
  db: Db,
  args: { id: string; decision: "approved" | "rejected"; actor: string; note?: string },
): Promise<Approval> {
  if (args.actor !== "user") throw new DomainError("Apenas você pode aprovar ou recusar.");
  return db.tx(async (t) => {
    const [a] = await t.query<Approval>(
      `UPDATE approvals SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
        WHERE id = $1 AND status = 'pending' AND expires_at > now() RETURNING *`,
      [args.id, args.decision, args.actor, args.note ?? null],
    );
    if (!a) throw new DomainError("Aprovação não está pendente (já decidida, usada ou expirada).");
    await recordEvent(t, { entityType: "approval", entityId: a.id, type: `approval.${args.decision}`, actor: args.actor, data: { note: args.note ?? null } });
    return a;
  });
}

/**
 * Consome uma aprovação de uso único. Falha se não existir, não estiver aprovada, for de outro
 * tipo, ou se o conteúdo a executar for diferente do que você aprovou.
 */
export async function consumeApproval(
  db: Db,
  args: { id: string; kind: ApprovalKind; payload: unknown; actor: string },
): Promise<Approval> {
  return db.tx(async (t) => {
    const [a] = await t.query<Approval>(
      `UPDATE approvals SET status = 'consumed'
        WHERE id = $1 AND kind = $2 AND payload_hash = $3 AND status = 'approved' AND expires_at > now()
        RETURNING *`,
      [args.id, args.kind, hashPayload(args.payload)],
    );
    if (!a) throw new DomainError("Ação bloqueada: não há aprovação válida sua para exatamente esta operação.");
    await recordEvent(t, { entityType: "approval", entityId: a.id, type: "approval.consumida", actor: args.actor });
    return a;
  });
}

export async function listPendingApprovals(db: Db): Promise<Approval[]> {
  return db.query<Approval>(`SELECT * FROM approvals WHERE status = 'pending' AND expires_at > now() ORDER BY created_at`);
}
