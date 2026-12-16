/**
 * Estados de produção de um item de pedido, na ordem em que acontecem.
 * Fluxo padrão para produtos impressos feitos sob demanda (11 estados).
 */
export const PRODUCTION_STATES = [
  "aguardando_producao",
  "em_producao",
  "arte_finalizada",
  "aguardando_impressao",
  "impresso",
  "em_acabamento",
  "aguardando_conferencia",
  "pronto_para_embalagem",
  "embalado",
  "aguardando_despacho",
  "despachado",
] as const;

export type ProductionState = (typeof PRODUCTION_STATES)[number];

export const STATE_LABELS: Record<ProductionState, string> = {
  aguardando_producao: "Aguardando produção",
  em_producao: "Em produção",
  arte_finalizada: "Arte finalizada",
  aguardando_impressao: "Aguardando impressão",
  impresso: "Impresso",
  em_acabamento: "Em acabamento",
  aguardando_conferencia: "Aguardando conferência",
  pronto_para_embalagem: "Pronto para embalagem",
  embalado: "Embalado",
  aguardando_despacho: "Aguardando despacho",
  despachado: "Despachado",
};

export function isProductionState(value: string): value is ProductionState {
  return (PRODUCTION_STATES as readonly string[]).includes(value);
}

export function stateIndex(state: ProductionState): number {
  return PRODUCTION_STATES.indexOf(state);
}

/** O estado menos avançado entre vários itens: é o estado do pedido como um todo. */
export function leastAdvanced(states: ProductionState[]): ProductionState {
  if (states.length === 0) throw new Error("Pedido sem itens não tem estado de produção.");
  return states.reduce((a, b) => (stateIndex(a) <= stateIndex(b) ? a : b));
}

/**
 * Atividades manuais da produção. Cada uma leva o item até `completesTo`
 * e está pendente enquanto o item ainda não chegou lá.
 */
export const ACTIVITIES = ["arte", "impressao", "acabamento", "conferencia", "embalagem"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const ACTIVITY_COMPLETES_TO: Record<Activity, ProductionState> = {
  arte: "arte_finalizada",
  impressao: "impresso",
  acabamento: "aguardando_conferencia",
  conferencia: "pronto_para_embalagem",
  embalagem: "embalado",
};

export const ACTIVITY_LABELS: Record<Activity, string> = {
  arte: "Finalizar arte",
  impressao: "Imprimir",
  acabamento: "Acabamento",
  conferencia: "Conferência",
  embalagem: "Embalar",
};

export function pendingActivities(state: ProductionState): Activity[] {
  return ACTIVITIES.filter((a) => stateIndex(state) < stateIndex(ACTIVITY_COMPLETES_TO[a]));
}

export type TransitionCheck = { ok: true } | { ok: false; reason: string };

/**
 * Regras de transição:
 * - avançar para qualquer estado posterior é permitido (você pode concluir várias etapas de uma vez),
 *   exceto `despachado`, que só é alcançado por confirmarDespacho com evidência real;
 * - voltar exige motivo e só pode ser feito por você (correção manual);
 * - repetir o estado atual não é transição.
 */
export function checkTransition(
  from: ProductionState,
  to: ProductionState,
  opts: { actor: string; reason?: string; viaDispatchConfirmation?: boolean },
): TransitionCheck {
  if (from === to) return { ok: false, reason: `O item já está em "${STATE_LABELS[to]}".` };
  if (from === "despachado") return { ok: false, reason: "Item já despachado não muda de estado." };
  if (to === "despachado" && !opts.viaDispatchConfirmation) {
    return { ok: false, reason: "Despacho só pode ser registrado com confirmação real (confirmarDespacho)." };
  }
  if (stateIndex(to) < stateIndex(from)) {
    if (opts.actor !== "user") return { ok: false, reason: "Só você pode voltar um item para uma etapa anterior." };
    if (!opts.reason?.trim()) return { ok: false, reason: "Voltar etapa exige um motivo." };
  }
  return { ok: true };
}
