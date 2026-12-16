import { z } from "zod";
import { ACTIVITIES } from "./states.ts";

/**
 * Parâmetros de produção. Nada é fixo: tudo vem daqui e é editável por você.
 * Os valores padrão são só um ponto de partida e aparecem como "não configurado" no painel.
 */
export const ProductionSettingsSchema = z.object({
  timezone: z.string().default("America/Sao_Paulo"),
  /** Prefixo do código interno dos pedidos (ex.: "PED" → PED-000001). */
  orderCodePrefix: z.string().regex(/^[A-Z0-9]{1,8}$/).default("PED"),
  /** Minutos por unidade em cada atividade. */
  minutesPerUnit: z.record(z.enum(ACTIVITIES), z.number().nonnegative()).default({
    arte: 10,
    impressao: 2,
    acabamento: 5,
    conferencia: 1,
    embalagem: 3,
  }),
  /** Minutos fixos por lote e por dia (ex.: preparar a impressora). */
  setupMinutesPerBatch: z.record(z.enum(ACTIVITIES), z.number().nonnegative()).default({
    arte: 0,
    impressao: 10,
    acabamento: 0,
    conferencia: 0,
    embalagem: 0,
  }),
  /** Minutos disponíveis por dia da semana (0 = domingo … 6 = sábado). */
  availableMinutesByWeekday: z.array(z.number().nonnegative()).length(7).default([0, 240, 240, 240, 240, 240, 120]),
  /** Datas específicas (YYYY-MM-DD) com disponibilidade diferente: folga = 0. */
  availabilityOverrides: z.record(z.string(), z.number().nonnegative()).default({}),
  /** Folga antes do prazo da plataforma: prazo interno = prazo de postagem − margem. */
  safetyMarginHours: z.number().nonnegative().default(24),
  /** Itens do mesmo lote podem ser adiantados se o prazo deles estiver até N dias depois. */
  batchWindowDays: z.number().nonnegative().default(2),
  /** Pedido TikTok BR pode ser cancelado sem aprovação na 1ª hora após o pagamento. */
  holdAfterPaymentMinutes: z.record(z.string(), z.number().nonnegative()).default({ tiktok: 60 }),
  /** Quantos dias para frente o planejador olha. */
  horizonDays: z.number().int().positive().default(21),
});

export type ProductionSettings = z.infer<typeof ProductionSettingsSchema>;

export function parseSettings(value: unknown): ProductionSettings {
  return ProductionSettingsSchema.parse(value ?? {});
}

export function internalDueFrom(shipBy: Date | undefined | null, settings: ProductionSettings): Date | null {
  if (!shipBy) return null;
  return new Date(shipBy.getTime() - settings.safetyMarginHours * 3_600_000);
}
