import type { Db } from "./client.ts";

export interface DashboardSummary {
  totalRecebidos: number;
  aguardandoProducao: number;
  emProducao: number;
  aguardandoImpressao: number;
  prontosParaEmbalagem: number;
  aguardandoDespacho: number;
  proximosDoPrazo: number;
  atrasados: number;
  concluidos: number;
  cancelados: number;
  precisamAtencao: number;
}

/**
 * Números da Central de Produção. "Em produção" agrupa as etapas entre começar e conferir;
 * próximos do prazo = prazo interno nas próximas `nearHours` horas; atrasado = prazo interno
 * vencido e ainda não embalado.
 */
export async function dashboardSummary(db: Db, now = new Date(), nearHours = 24): Promise<DashboardSummary> {
  const [r] = await db.query<Record<keyof DashboardSummary, number>>(
    `SELECT
       count(*)::int AS "totalRecebidos",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND production_status = 'aguardando_producao')::int AS "aguardandoProducao",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND production_status IN ('em_producao','arte_finalizada','impresso','em_acabamento','aguardando_conferencia'))::int AS "emProducao",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND production_status = 'aguardando_impressao')::int AS "aguardandoImpressao",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND production_status = 'pronto_para_embalagem')::int AS "prontosParaEmbalagem",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND production_status IN ('embalado','aguardando_despacho'))::int AS "aguardandoDespacho",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND internal_due >= $1 AND internal_due < $1 + make_interval(hours => $2)
                        AND production_status NOT IN ('embalado','aguardando_despacho'))::int AS "proximosDoPrazo",
       count(*) FILTER (WHERE lifecycle = 'ativo' AND internal_due < $1
                        AND production_status NOT IN ('embalado','aguardando_despacho'))::int AS "atrasados",
       count(*) FILTER (WHERE lifecycle = 'concluido')::int AS "concluidos",
       count(*) FILTER (WHERE lifecycle = 'cancelado')::int AS "cancelados",
       count(*) FILTER (WHERE needs_attention AND lifecycle <> 'concluido')::int AS "precisamAtencao"
     FROM orders`,
    [now, nearHours],
  );
  return r as DashboardSummary;
}
