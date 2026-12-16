/**
 * Dados SIMULADOS para desenvolvimento e testes manuais. Nunca use em produção.
 * Todo pedido criado aqui tem referência "SIMULADO-…" e plataforma "manual".
 * Uso: SEED_SIMULADO=1 DATABASE_URL=... tsx scripts/seed-simulado.ts
 */
import { connectPostgres, intakeOrder, saveSettings } from "@agentic-store/db";

if (process.env.SEED_SIMULADO !== "1") {
  console.error("Recusado: defina SEED_SIMULADO=1 para confirmar que este banco é de desenvolvimento.");
  process.exit(1);
}
const db = await connectPostgres(process.env.DATABASE_URL ?? "");
const day = 86_400_000;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

await saveSettings(db, { availableMinutesByWeekday: [0, 180, 180, 180, 180, 180, 60] }, "system:seed-simulado");

const pedidos = [
  { ref: "SIMULADO-001", prazo: 1, itens: [["Abigail", "Stardew Valley", 3], ["Sebastian", "Stardew Valley", 2]] },
  { ref: "SIMULADO-002", prazo: 2, itens: [["Raiden Shogun", "Genshin Impact", 4]] },
  { ref: "SIMULADO-003", prazo: 2, itens: [["Leah", "Stardew Valley", 1]] },
  { ref: "SIMULADO-004", prazo: 4, itens: [["Furina", "Genshin Impact", 2], ["Zhongli", "Genshin Impact", 2]] },
  { ref: "SIMULADO-005", prazo: 0.3, itens: [["Isabelle", "Animal Crossing", 6]] },
] as const;

for (const p of pedidos) {
  const r = await intakeOrder(
    db,
    {
      platform: "manual",
      externalId: p.ref,
      platformStatus: "simulado",
      placedAt: iso(now - day),
      shipBy: iso(now + p.prazo * day),
      fiscalRequired: false,
      items: p.itens.map(([title, franchise, quantity], i) => ({ lineNo: i + 1, title, franchise, character: title, quantity })),
    },
    "system:seed-simulado",
  );
  console.log(`${p.ref}: ${r.result} ${r.code}`);
}
await db.close();
