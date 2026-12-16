import { AGENTS, type AgentName } from "./server.ts";

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Defina ${name} (veja .env.example).`);
    process.exit(1);
  }
  return value;
}

export function parseAgent(value: string | undefined): AgentName {
  if (value && (AGENTS as readonly string[]).includes(value)) return value as AgentName;
  console.error(`Agente inválido: "${value ?? ""}". Use um de: ${AGENTS.join(", ")}.`);
  process.exit(1);
}
