import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/core";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { type AgentName, allowedToolsFor, MCP_SERVER_NAME, systemPromptFor } from "./roles.ts";

const MCP_LAUNCHER = fileURLToPath(new URL("../../mcp/bin/mcp-stdio", import.meta.url));

/** Conversa do OpenBot (threadId) → sessão do Claude Agent SDK, para continuar o contexto. */
const sessions = new Map<string, string>();

type Content = RunAgentInput["messages"][number]["content"];

function textOf(content: Content): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : ""))
      .join("");
  }
  return "";
}

/**
 * Executa um turno de um agente da loja e traduz o que o Claude Agent SDK produz em eventos AG-UI.
 * As ferramentas da loja são do próprio agente (MCP por stdio): aparecem como passos (STEP_*),
 * não como TOOL_CALL_*, que no AG-UI são chamadas para o cliente executar.
 */
export async function runAgentTurn(agent: AgentName, input: RunAgentInput, emit: (e: BaseEvent) => void): Promise<void> {
  const { threadId, runId } = input;
  emit({ type: EventType.RUN_STARTED, threadId, runId } as BaseEvent);

  const lastUser = [...input.messages].reverse().find((m) => m.role === "user");
  const prompt = lastUser ? textOf(lastUser.content).trim() : "";
  if (!prompt) {
    emit({ type: EventType.RUN_ERROR, message: "Nenhuma mensagem da pessoa neste turno." } as BaseEvent);
    return;
  }
  // Papel e orientações que o OpenBot manda (mensagens de sistema e contexto) entram no prompt de sistema.
  const fromClient = [
    ...input.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOf(m.content)),
    ...(input.context ?? []).map((c) => `${c.description}:\n${c.value}`),
  ];

  const openSteps = new Map<string, string>();
  try {
    const stream = query({
      prompt,
      options: {
        systemPrompt: systemPromptFor(agent, fromClient),
        // Nenhuma ferramenta embutida (Bash, arquivos, web): só as da loja.
        tools: [],
        mcpServers: { [MCP_SERVER_NAME]: { type: "stdio", command: MCP_LAUNCHER, args: [agent] } },
        allowedTools: allowedToolsFor(agent),
        permissionMode: "dontAsk",
        // Não carrega configurações, hooks ou CLAUDE.md de pastas: o agente é só isto aqui.
        settingSources: [],
        maxTurns: 12,
        resume: sessions.get(threadId),
        ...(process.env.AGENT_MODEL ? { model: process.env.AGENT_MODEL } : {}),
      },
    });

    for await (const msg of stream) {
      if (msg.type === "system" && "session_id" in msg && msg.session_id) {
        sessions.set(threadId, msg.session_id);
      } else if (msg.type === "assistant" && !msg.parent_tool_use_id) {
        for (const block of msg.message.content) {
          if (block.type === "text" && block.text.trim()) {
            const messageId = randomUUID();
            emit({ type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" } as BaseEvent);
            emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: block.text } as BaseEvent);
            emit({ type: EventType.TEXT_MESSAGE_END, messageId } as BaseEvent);
          } else if (block.type === "tool_use") {
            const stepName = block.name.replace(`mcp__${MCP_SERVER_NAME}__`, "");
            openSteps.set(block.id, stepName);
            emit({ type: EventType.STEP_STARTED, stepName } as BaseEvent);
          }
        }
      } else if (msg.type === "user") {
        const content = msg.message.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === "tool_result" && openSteps.has(block.tool_use_id)) {
              emit({ type: EventType.STEP_FINISHED, stepName: openSteps.get(block.tool_use_id)! } as BaseEvent);
              openSteps.delete(block.tool_use_id);
            }
          }
        }
      } else if (msg.type === "result") {
        sessions.set(threadId, msg.session_id);
        if (msg.subtype !== "success") {
          emit({ type: EventType.RUN_ERROR, message: `O agente parou: ${msg.subtype}.` } as BaseEvent);
          return;
        }
      }
    }
    emit({ type: EventType.RUN_FINISHED, threadId, runId } as BaseEvent);
  } catch (err) {
    emit({ type: EventType.RUN_ERROR, message: err instanceof Error ? err.message : String(err) } as BaseEvent);
  }
}
