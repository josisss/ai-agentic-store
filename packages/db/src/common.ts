import { createHash } from "node:crypto";
import { parseSettings, type ProductionSettings } from "@agentic-store/core";
import type { Db } from "./client.ts";

/** Erro de regra de negócio: a mensagem é para você ler (e o agente repassar), em português. */
export class DomainError extends Error {
  constructor(
    message: string,
    readonly details: unknown = undefined,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export async function recordEvent(
  db: Db,
  e: { entityType: string; entityId: string; type: string; actor: string; data?: unknown },
): Promise<void> {
  await db.query(`INSERT INTO events (entity_type, entity_id, type, actor, data) VALUES ($1, $2, $3, $4, $5)`, [
    e.entityType,
    e.entityId,
    e.type,
    e.actor,
    JSON.stringify(e.data ?? {}),
  ]);
}

export async function notify(
  db: Db,
  n: { kind: string; title: string; body: string; dedupeKey?: string; data?: unknown },
): Promise<void> {
  await db.query(
    `INSERT INTO notifications (kind, title, body, dedupe_key, data) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [n.kind, n.title, n.body, n.dedupeKey ?? null, JSON.stringify(n.data ?? {})],
  );
}

export async function loadSettings(db: Db): Promise<ProductionSettings> {
  const rows = await db.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'production'`);
  return parseSettings(rows[0]?.value);
}

export async function saveSettings(db: Db, value: unknown, actor: string): Promise<ProductionSettings> {
  const parsed = parseSettings(value);
  await db.query(
    `INSERT INTO settings (key, value) VALUES ('production', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(parsed)],
  );
  await recordEvent(db, {
    entityType: "settings",
    entityId: "00000000-0000-0000-0000-000000000000",
    type: "settings.alterado",
    actor,
    data: parsed,
  });
  return parsed;
}

/** JSON com chaves ordenadas: o mesmo conteúdo dá sempre o mesmo hash. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

export function hashPayload(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}
