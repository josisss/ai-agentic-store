import { normalizeKey } from "./order-input.ts";
import { type Activity, type ProductionState, pendingActivities } from "./states.ts";

export interface MatchCandidate {
  itemId: string;
  orderCode: string;
  title: string;
  franchise: string | null;
  character: string | null;
  variation: string | null;
  quantity: number;
  status: ProductionState;
}

export type MatchResult =
  | { kind: "exact"; items: MatchCandidate[]; units: number }
  | { kind: "ambiguous"; reason: string; candidates: MatchCandidate[]; suggestion: MatchCandidate[] | null }
  | { kind: "none"; reason: string };

export function matchesQuery(c: MatchCandidate, query: string): boolean {
  const haystack = normalizeKey([c.title, c.franchise, c.character, c.variation].filter(Boolean).join(" "));
  const tokens = normalizeKey(query).split(" ").filter((t) => t.length > 1);
  return tokens.length > 0 && tokens.every((t) => haystack.includes(t));
}

/**
 * Interpreta "terminei <atividade> de N unidades de <busca>".
 * Só devolve `exact` quando não há escolha a fazer: os itens encontrados somam exatamente N
 * (ou N não foi dito e só existe um item). Em qualquer outro caso devolve `ambiguous` com os
 * candidatos — e uma sugestão por prioridade, se houver — para o agente confirmar com você.
 * `candidates` já deve vir em ordem de prioridade.
 */
export function resolveCompletion(
  candidates: MatchCandidate[],
  query: string,
  activity: Activity,
  quantity?: number,
): MatchResult {
  const found = candidates.filter((c) => pendingActivities(c.status).includes(activity) && matchesQuery(c, query));
  if (found.length === 0) {
    return { kind: "none", reason: `Nenhum item com "${query}" está com a etapa "${activity}" pendente.` };
  }
  const total = found.reduce((s, c) => s + c.quantity, 0);
  if (quantity === undefined) {
    if (found.length === 1) return { kind: "exact", items: found, units: total };
    return { kind: "ambiguous", reason: `Há ${found.length} itens (${total} unidades) que combinam. Quais você terminou?`, candidates: found, suggestion: null };
  }
  if (total === quantity) return { kind: "exact", items: found, units: total };

  // Sugestão: percorre por prioridade e pega cada item que ainda cabe no total informado.
  let acc = 0;
  const picked: MatchCandidate[] = [];
  for (const c of found) {
    if (acc + c.quantity <= quantity) {
      picked.push(c);
      acc += c.quantity;
    }
    if (acc === quantity) break;
  }
  const suggestion = acc === quantity ? picked : null;
  const reason =
    total < quantity
      ? `Você disse ${quantity}, mas só encontrei ${total} unidades pendentes com "${query}".`
      : `Encontrei ${total} unidades pendentes com "${query}", e você disse ${quantity}. Quais foram?`;
  return { kind: "ambiguous", reason, candidates: found, suggestion };
}
