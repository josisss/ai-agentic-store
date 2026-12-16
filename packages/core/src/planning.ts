import type { ProductionSettings } from "./settings.ts";
import {
  ACTIVITY_LABELS,
  type Activity,
  type ProductionState,
  pendingActivities,
  stateIndex,
} from "./states.ts";

/** Item de pedido como o planejador o enxerga (vem do banco). */
export interface PlannableItem {
  itemId: string;
  orderId: string;
  orderCode: string;
  /** Posição do item no pedido: desempate estável entre itens do mesmo pedido. */
  lineNo: number;
  platform: string;
  title: string;
  franchise: string | null;
  quantity: number;
  status: ProductionState;
  batchKey: string;
  internalDue: Date | null;
  shipBy: Date | null;
  placedAt: Date;
  /** Não pode começar antes disto (ex.: 1ª hora de arrependimento do TikTok). */
  notBefore: Date | null;
}

export interface PlannedTask {
  itemId: string;
  orderId: string;
  orderCode: string;
  title: string;
  batchKey: string;
  activity: Activity;
  activityLabel: string;
  units: number;
  minutes: number;
  /** true quando a atividade foi dividida e continua em outro dia. */
  partial: boolean;
}

export interface PlannedDay {
  date: string; // YYYY-MM-DD no fuso configurado
  weekday: number;
  capacityMinutes: number;
  usedMinutes: number;
  tasks: PlannedTask[];
}

export interface PlanResult {
  generatedFor: string;
  days: PlannedDay[];
  /** Itens cuja última atividade termina depois do prazo interno. */
  atRisk: Array<{ itemId: string; orderCode: string; title: string; finishesOn: string; dueOn: string }>;
  /** Itens já atrasados (prazo interno antes de hoje) e ainda não embalados. */
  overdue: Array<{ itemId: string; orderCode: string; title: string; dueOn: string }>;
  /** Itens que não couberam no horizonte de planejamento. */
  unscheduled: Array<{ itemId: string; orderCode: string; title: string; remainingMinutes: number }>;
  totals: { items: number; units: number; minutes: number };
}

export function localDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

function capacityFor(day: string, settings: ProductionSettings): number {
  return settings.availabilityOverrides[day] ?? settings.availableMinutesByWeekday[weekdayOf(day)] ?? 0;
}

const FAR = Number.MAX_SAFE_INTEGER;

/**
 * Ordem de prioridade:
 * 1. prazo interno mais próximo (sem prazo vai para o fim);
 * 2. pedido mais antigo;
 * 3. item ainda não iniciado antes de item em andamento (mesmo prazo) — evita que nada comece;
 * Depois, itens do mesmo lote cujo prazo cai até `batchWindowDays` após o do líder são puxados
 * para junto dele, para produzir em lote sem furar prazo de ninguém.
 */
export function prioritize(items: PlannableItem[], settings: ProductionSettings): PlannableItem[] {
  const sorted = [...items].sort((a, b) => {
    const da = a.internalDue?.getTime() ?? FAR;
    const db = b.internalDue?.getTime() ?? FAR;
    if (da !== db) return da - db;
    const pa = a.placedAt.getTime();
    const pb = b.placedAt.getTime();
    if (pa !== pb) return pa - pb;
    const sa = stateIndex(a.status) === 0 ? 0 : 1;
    const sb = stateIndex(b.status) === 0 ? 0 : 1;
    if (sa !== sb) return sa - sb;
    if (a.orderCode !== b.orderCode) return a.orderCode.localeCompare(b.orderCode);
    return a.lineNo - b.lineNo;
  });

  const windowMs = settings.batchWindowDays * 86_400_000;
  const emitted = new Set<string>();
  const out: PlannableItem[] = [];
  for (const leader of sorted) {
    if (emitted.has(leader.itemId)) continue;
    emitted.add(leader.itemId);
    out.push(leader);
    const limit = (leader.internalDue?.getTime() ?? FAR) + windowMs;
    for (const other of sorted) {
      if (emitted.has(other.itemId) || other.batchKey !== leader.batchKey) continue;
      if ((other.internalDue?.getTime() ?? FAR) <= limit) {
        emitted.add(other.itemId);
        out.push(other);
      }
    }
  }
  return out;
}

/**
 * Distribui as atividades pendentes de cada item pelos dias, respeitando a capacidade diária
 * configurada. As atividades de um item são sequenciais (nunca antes da anterior), podem dividir
 * entre dias, e o tempo de preparação de lote é contado uma vez por lote/atividade/dia.
 */
export function buildPlan(items: PlannableItem[], settings: ProductionSettings, now: Date): PlanResult {
  const tz = settings.timezone;
  const today = localDate(now, tz);
  const days: PlannedDay[] = [];
  for (let i = 0; i < settings.horizonDays; i++) {
    const date = addDays(today, i);
    days.push({ date, weekday: weekdayOf(date), capacityMinutes: capacityFor(date, settings), usedMinutes: 0, tasks: [] });
  }
  const setupDone = new Set<string>(); // `${date}|${batch}|${activity}`

  const result: PlanResult = {
    generatedFor: today,
    days,
    atRisk: [],
    overdue: [],
    unscheduled: [],
    totals: { items: 0, units: 0, minutes: 0 },
  };

  for (const item of prioritize(items, settings)) {
    const activities = pendingActivities(item.status);
    if (activities.length === 0) continue;
    result.totals.items += 1;
    result.totals.units += item.quantity;

    const dueOn = item.internalDue ? localDate(item.internalDue, tz) : null;
    if (dueOn && dueOn < today) {
      result.overdue.push({ itemId: item.itemId, orderCode: item.orderCode, title: item.title, dueOn });
    }

    let dayIdx = 0;
    if (item.notBefore && item.notBefore > now) {
      const start = localDate(item.notBefore, tz);
      dayIdx = Math.max(0, days.findIndex((d) => d.date >= start));
    }
    let lastDay: string | null = null;
    let remainingTotal = 0;
    let failed = false;

    for (const activity of activities) {
      const perUnit = settings.minutesPerUnit[activity] ?? 0;
      let remaining = perUnit * item.quantity;
      result.totals.minutes += remaining;
      if (failed) {
        remainingTotal += remaining;
        continue;
      }
      while (remaining > 0 && dayIdx < days.length) {
        const day = days[dayIdx]!;
        const setupKey = `${day.date}|${item.batchKey}|${activity}`;
        const setup = setupDone.has(setupKey) ? 0 : (settings.setupMinutesPerBatch[activity] ?? 0);
        const free = day.capacityMinutes - day.usedMinutes - setup;
        if (free <= 0) {
          dayIdx++;
          continue;
        }
        const minutes = Math.min(free, remaining);
        if (setup > 0) {
          setupDone.add(setupKey);
          day.usedMinutes += setup;
          result.totals.minutes += setup;
        }
        day.usedMinutes += minutes;
        remaining -= minutes;
        const units = Math.round((minutes / perUnit) * 100) / 100;
        day.tasks.push({
          itemId: item.itemId,
          orderId: item.orderId,
          orderCode: item.orderCode,
          title: item.title,
          batchKey: item.batchKey,
          activity,
          activityLabel: ACTIVITY_LABELS[activity],
          units,
          minutes: minutes + setup,
          partial: remaining > 0,
        });
        lastDay = day.date;
        if (remaining > 0) dayIdx++;
      }
      if (remaining > 0) {
        failed = true;
        remainingTotal += remaining;
      }
    }

    if (failed) {
      result.unscheduled.push({ itemId: item.itemId, orderCode: item.orderCode, title: item.title, remainingMinutes: remainingTotal });
    } else if (dueOn && lastDay && lastDay > dueOn) {
      result.atRisk.push({ itemId: item.itemId, orderCode: item.orderCode, title: item.title, finishesOn: lastDay, dueOn });
    }
  }
  return result;
}
