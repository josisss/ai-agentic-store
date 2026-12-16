import { createHash } from "node:crypto";
import { z } from "zod";

export const PLATFORMS = ["shopee", "tiktok", "manual"] as const;
export type Platform = (typeof PLATFORMS)[number];

/**
 * Pedido normalizado: o formato que todo conector (Shopee, TikTok, manual, CSV…) entrega ao núcleo.
 * O conector traduz a API da plataforma; o núcleo nunca conhece o formato bruto.
 */
export const NormalizedOrderSchema = z.object({
  platform: z.enum(PLATFORMS),
  externalId: z.string().trim().min(1),
  platformStatus: z.string().trim().min(1),
  isCancelled: z.boolean().default(false),
  buyer: z
    .object({ externalId: z.string().min(1), displayName: z.string().optional() })
    .optional(),
  placedAt: z.coerce.date(),
  paidAt: z.coerce.date().optional(),
  /** Prazo de postagem informado pela plataforma. */
  shipBy: z.coerce.date().optional(),
  fiscalRequired: z.boolean().default(true),
  items: z
    .array(
      z.object({
        lineNo: z.number().int().positive(),
        sku: z.string().optional(),
        title: z.string().trim().min(1),
        franchise: z.string().trim().optional(),
        character: z.string().trim().optional(),
        variation: z.string().trim().optional(),
        quantity: z.number().int().positive(),
        customization: z.string().trim().optional(),
      }),
    )
    .min(1),
  raw: z.unknown().optional(),
});

export type NormalizedOrder = z.infer<typeof NormalizedOrderSchema>;

/** Impressão digital do conteúdo relevante: detecta reenvio idêntico (duplicado) x alteração real. */
export function orderFingerprint(order: NormalizedOrder): string {
  const relevant = {
    platformStatus: order.platformStatus,
    isCancelled: order.isCancelled,
    shipBy: order.shipBy?.toISOString() ?? null,
    paidAt: order.paidAt?.toISOString() ?? null,
    items: [...order.items]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((i) => [i.lineNo, i.sku ?? "", i.title, i.variation ?? "", i.quantity, i.customization ?? ""]),
  };
  return createHash("sha256").update(JSON.stringify(relevant)).digest("hex");
}

export function normalizeKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Chave de lote: itens da mesma franquia podem ser impressos juntos. */
export function batchKeyFor(item: { franchise?: string; title: string }): string {
  return normalizeKey(item.franchise || item.title);
}
