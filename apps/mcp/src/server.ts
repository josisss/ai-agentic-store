import { ACTIVITIES, ACTIVITY_LABELS, PRODUCTION_STATES, STATE_LABELS } from "@agentic-store/core";
import {
  CHECKLIST_ITEMS,
  completeActivity,
  confirmDispatch,
  dashboardSummary,
  type Db,
  DomainError,
  getOrder,
  intakeOrder,
  listOrders,
  listPendingApprovals,
  loadSettings,
  markChecklist,
  moveItems,
  ORDER_FILTERS,
  productionPlan,
  saveSettings,
} from "@agentic-store/db";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export const AGENTS = ["gerente", "pedidos", "producao", "catalogo", "fiscal", "expedicao"] as const;
export type AgentName = (typeof AGENTS)[number];

const INSTRUCTIONS: Record<AgentName, string> = {
  gerente:
    "Você é o Gerente Geral da loja. Use as ferramentas para ver o estado real (o banco é a fonte oficial; nunca responda de memória). Organize prioridades, aponte atrasos e pendências, e peça aprovação humana quando uma ação exigir.",
  pedidos:
    "Você é o agente de Pedidos. Registre e consulte pedidos. Pedidos de marketplace chegam pelos conectores; registre manualmente só o que a pessoa ditar. Nunca invente dados.",
  producao:
    "Você é o Planejador de Produção. Quando a pessoa disser que terminou algo, use concluir_etapa. Se vier 'ambiguous', mostre os candidatos e pergunte antes de confirmar com item_ids. Nunca adivinhe.",
  catalogo:
    "Você é o agente de Catálogo. Prepare rascunhos e prévias. Publicar e alterar preço sempre exigem aprovação humana.",
  fiscal:
    "Você é o agente Fiscal. Prepare os dados da emissão e confira se estão completos. Nunca emita ou confirme documento fiscal sem aprovação humana e dados conferidos.",
  expedicao:
    "Você é o agente de Expedição. Acompanhe o checklist. Só confirme despacho com código de rastreio ou status de postagem da plataforma; a confirmação pessoal é feita pela pessoa no painel.",
};

/** Quais ferramentas cada agente recebe. Menos ferramentas = menos chance de agir fora do papel. */
const TOOLS_BY_AGENT: Record<AgentName, readonly string[]> = {
  gerente: ["resumo_painel", "listar_pedidos", "detalhar_pedido", "plano_producao", "ver_configuracao_producao", "listar_aprovacoes_pendentes"],
  pedidos: ["resumo_painel", "listar_pedidos", "detalhar_pedido", "registrar_pedido_manual"],
  producao: ["resumo_painel", "listar_pedidos", "detalhar_pedido", "plano_producao", "concluir_etapa", "mover_itens", "ver_configuracao_producao", "atualizar_configuracao_producao"],
  catalogo: ["resumo_painel", "detalhar_pedido"],
  fiscal: ["resumo_painel", "listar_pedidos", "detalhar_pedido"],
  expedicao: ["resumo_painel", "listar_pedidos", "detalhar_pedido", "marcar_checklist_despacho", "confirmar_despacho"],
};

export function toolsFor(agent: AgentName): readonly string[] {
  return TOOLS_BY_AGENT[agent];
}

function ok(data: unknown, timeZone: string): CallToolResult {
  const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
  const text = JSON.stringify(data, (_k, v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? fmt.format(new Date(v)) : v), 2);
  return { content: [{ type: "text", text }] };
}

function fail(err: unknown): CallToolResult {
  if (err instanceof DomainError) {
    const details = err.details === undefined ? "" : `\n${JSON.stringify(err.details, null, 2)}`;
    return { isError: true, content: [{ type: "text", text: `${err.message}${details}` }] };
  }
  if (err instanceof z.ZodError) {
    return { isError: true, content: [{ type: "text", text: `Dados inválidos: ${err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` }] };
  }
  throw err;
}

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

/**
 * Servidor MCP da loja para um agente. O ator gravado no histórico é `agent:<nome>`.
 * As regras (transições, aprovações, despacho) estão no domínio: o MCP só expõe e traduz erros.
 */
export function createStoreMcpServer(db: Db, agent: AgentName, opts: { now?: () => Date } = {}): McpServer {
  const now = opts.now ?? (() => new Date());
  const actor = `agent:${agent}`;
  const allowed = new Set(TOOLS_BY_AGENT[agent]);
  const server = new McpServer({ name: `loja-${agent}`, version: "0.1.0" }, { instructions: INSTRUCTIONS[agent] });

  const run = async (fn: (tz: string) => Promise<unknown>): Promise<CallToolResult> => {
    try {
      const tz = (await loadSettings(db)).timezone;
      return ok(await fn(tz), tz);
    } catch (err) {
      return fail(err);
    }
  };
  type Register = McpServer["registerTool"];
  const tool: Register = ((name: string, config: never, cb: never) =>
    allowed.has(name) ? server.registerTool(name, config, cb) : undefined) as unknown as Register;

  tool(
    "resumo_painel",
    {
      title: "Resumo do painel",
      description: "Números atuais da operação: pedidos por etapa, próximos do prazo, atrasados, concluídos, que precisam de atenção.",
      inputSchema: { horas_proximo_prazo: z.number().int().positive().max(168).default(24).describe("Janela para 'próximo do prazo'.") },
      annotations: READ,
    },
    async ({ horas_proximo_prazo }) => run(() => dashboardSummary(db, now(), horas_proximo_prazo)),
  );

  tool(
    "listar_pedidos",
    {
      title: "Listar pedidos",
      description: "Lista pedidos por situação, do prazo interno mais próximo para o mais distante.",
      inputSchema: {
        filtro: z.enum(ORDER_FILTERS),
        limite: z.number().int().positive().max(200).default(30),
      },
      annotations: READ,
    },
    async ({ filtro, limite }) => run(() => listOrders(db, { filter: filtro, now: now(), limit: limite })),
  );

  tool(
    "detalhar_pedido",
    {
      title: "Detalhar pedido",
      description: "Pedido completo com itens e etapa de cada item. Aceita o código interno (ex.: PED-000012) ou o id da plataforma.",
      inputSchema: { pedido: z.string().min(1) },
      annotations: READ,
    },
    async ({ pedido }) =>
      run(async () => {
        const o = await getOrder(db, pedido);
        if (!o) throw new DomainError(`Pedido "${pedido}" não encontrado.`);
        return { ...o, items: o.items.map((i) => ({ ...i, etapa: STATE_LABELS[i.status as keyof typeof STATE_LABELS] })) };
      }),
  );

  tool(
    "plano_producao",
    {
      title: "Plano de produção",
      description:
        "Calendário de produção pela capacidade configurada: o que fazer em cada dia, itens em risco de prazo, atrasados e o que não coube.",
      inputSchema: { dias: z.number().int().positive().max(21).default(7) },
      annotations: READ,
    },
    async ({ dias }) =>
      run(async () => {
        const plan = await productionPlan(db, now());
        return {
          hoje: plan.generatedFor,
          totais: plan.totals,
          atrasados: plan.overdue,
          em_risco: plan.atRisk,
          nao_agendados: plan.unscheduled,
          dias: plan.days.slice(0, dias).map((d) => ({
            data: d.date,
            capacidade_min: d.capacityMinutes,
            ocupado_min: d.usedMinutes,
            tarefas: d.tasks.map((t) => ({
              pedido: t.orderCode,
              item: t.title,
              item_id: t.itemId,
              atividade: t.activityLabel,
              unidades: t.units,
              minutos: t.minutes,
              continua_outro_dia: t.partial,
            })),
          })),
        };
      }),
  );

  tool(
    "concluir_etapa",
    {
      title: "Concluir etapa de produção",
      description:
        `Registra que a pessoa terminou uma atividade (${ACTIVITIES.map((a) => `${a} = ${ACTIVITY_LABELS[a]}`).join(", ")}). ` +
        "Informe 'busca' (personagem, franquia, título ou código do pedido) e 'quantidade' como a pessoa disse. " +
        "Se a resposta vier com kind 'ambiguous' ou 'none', NADA foi alterado: mostre os candidatos e pergunte. " +
        "Depois da escolha, chame de novo com 'item_ids'.",
      inputSchema: {
        atividade: z.enum(ACTIVITIES),
        busca: z.string().optional(),
        quantidade: z.number().int().positive().optional(),
        item_ids: z.array(z.string().uuid()).optional().describe("Somente depois de a pessoa confirmar quais itens."),
      },
      annotations: WRITE,
    },
    async ({ atividade, busca, quantidade, item_ids }) =>
      run(() => completeActivity(db, { activity: atividade, query: busca, quantity: quantidade, itemIds: item_ids, actor })),
  );

  tool(
    "mover_itens",
    {
      title: "Mover itens para uma etapa",
      description:
        "Avança itens para uma etapa posterior (ex.: 'em_producao' ao começar). Voltar etapa e marcar 'despachado' não são permitidos a agentes.",
      inputSchema: {
        item_ids: z.array(z.string().uuid()).min(1),
        etapa: z.enum(PRODUCTION_STATES),
        motivo: z.string().optional(),
      },
      annotations: WRITE,
    },
    async ({ item_ids, etapa, motivo }) => run(() => moveItems(db, { itemIds: item_ids, to: etapa, actor, reason: motivo })),
  );

  tool(
    "ver_configuracao_producao",
    {
      title: "Ver configuração de produção",
      description: "Capacidade por dia da semana, minutos por unidade em cada atividade, margem de segurança, fuso e prefixo dos pedidos.",
      inputSchema: {},
      annotations: READ,
    },
    async () => run(() => loadSettings(db)),
  );

  tool(
    "atualizar_configuracao_producao",
    {
      title: "Atualizar configuração de produção",
      description:
        "Altera a configuração de produção. Use somente quando a pessoa pedir explicitamente, com os valores que ela disse. Envie apenas os campos a mudar.",
      inputSchema: {
        minutos_por_unidade: z.partialRecord(z.enum(ACTIVITIES), z.number().nonnegative()).optional(),
        minutos_disponiveis_por_dia_semana: z.array(z.number().nonnegative()).length(7).optional().describe("Domingo a sábado."),
        excecoes_disponibilidade: z.record(z.string().regex(/^\d{4}-\d\d-\d\d$/), z.number().nonnegative()).optional().describe("Datas específicas; 0 = folga."),
        margem_seguranca_horas: z.number().nonnegative().optional(),
      },
      annotations: WRITE,
    },
    async (args) =>
      run(async () => {
        const current = await loadSettings(db);
        return saveSettings(
          db,
          {
            ...current,
            minutesPerUnit: { ...current.minutesPerUnit, ...args.minutos_por_unidade },
            availableMinutesByWeekday: args.minutos_disponiveis_por_dia_semana ?? current.availableMinutesByWeekday,
            availabilityOverrides: { ...current.availabilityOverrides, ...args.excecoes_disponibilidade },
            safetyMarginHours: args.margem_seguranca_horas ?? current.safetyMarginHours,
          },
          actor,
        );
      }),
  );

  tool(
    "listar_aprovacoes_pendentes",
    {
      title: "Aprovações pendentes",
      description: "Ações sensíveis aguardando decisão humana. Agentes não aprovam: só informam a pessoa.",
      inputSchema: {},
      annotations: READ,
    },
    async () => run(() => listPendingApprovals(db)),
  );

  tool(
    "registrar_pedido_manual",
    {
      title: "Registrar pedido manual",
      description:
        "Registra um pedido feito fora dos marketplaces (venda direta), com os dados que a pessoa informou. Pedidos de Shopee/TikTok chegam pelos conectores e não devem ser registrados aqui.",
      inputSchema: {
        referencia: z.string().min(1).describe("Identificador da venda dado pela pessoa (evita duplicar)."),
        cliente: z.string().optional(),
        prazo_postagem: z.string().datetime({ offset: true }).optional().describe("ISO 8601 com fuso."),
        exige_nota_fiscal: z.boolean(),
        itens: z
          .array(
            z.object({
              titulo: z.string().min(1),
              franquia: z.string().optional(),
              personagem: z.string().optional(),
              variacao: z.string().optional(),
              quantidade: z.number().int().positive(),
              personalizacao: z.string().optional(),
            }),
          )
          .min(1),
      },
      annotations: WRITE,
    },
    async (a) =>
      run(() =>
        intakeOrder(
          db,
          {
            platform: "manual",
            externalId: a.referencia,
            platformStatus: "registrado_manual",
            buyer: a.cliente ? { externalId: a.cliente, displayName: a.cliente } : undefined,
            placedAt: now(),
            shipBy: a.prazo_postagem,
            fiscalRequired: a.exige_nota_fiscal,
            items: a.itens.map((i, n) => ({
              lineNo: n + 1,
              title: i.titulo,
              franchise: i.franquia,
              character: i.personagem,
              variation: i.variacao,
              quantity: i.quantidade,
              customization: i.personalizacao,
            })),
          },
          actor,
        ),
      ),
  );

  tool(
    "marcar_checklist_despacho",
    {
      title: "Marcar item do checklist de despacho",
      description: "Marca ou desmarca um item do checklist de embalagem/despacho de um pedido.",
      inputSchema: { pedido: z.string().min(1), item: z.enum(CHECKLIST_ITEMS), feito: z.boolean().default(true) },
      annotations: WRITE,
    },
    async ({ pedido, item, feito }) =>
      run(async () => {
        const o = await getOrder(db, pedido);
        if (!o) throw new DomainError(`Pedido "${pedido}" não encontrado.`);
        await markChecklist(db, { orderId: o.id, item, done: feito, actor });
        return { pedido: o.code, item, feito };
      }),
  );

  tool(
    "confirmar_despacho",
    {
      title: "Confirmar despacho",
      description:
        "Registra o despacho de um pedido embalado. Exige evidência real: código de rastreio ou status de postado da plataforma. Também exige nota emitida quando o pedido pede nota.",
      inputSchema: {
        pedido: z.string().min(1),
        codigo_rastreio: z.string().optional(),
        plataforma_confirmou_postagem: z.boolean().optional(),
      },
      annotations: WRITE,
    },
    async ({ pedido, codigo_rastreio, plataforma_confirmou_postagem }) =>
      run(async () => {
        const o = await getOrder(db, pedido);
        if (!o) throw new DomainError(`Pedido "${pedido}" não encontrado.`);
        return confirmDispatch(db, {
          orderId: o.id,
          actor,
          evidence: { trackingCode: codigo_rastreio, platformShipped: plataforma_confirmou_postagem },
        });
      }),
  );

  return server;
}
