/**
 * Interface mínima de banco usada por todos os repositórios.
 * Produção: PostgreSQL via driver `postgres`. Testes: PGlite (Postgres real em WASM).
 */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** Executa SQL com vários comandos (migrações). Sem parâmetros. */
  exec(text: string): Promise<void>;
  /** Abre uma transação; dentro de uma transação, apenas reutiliza a atual. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function connectPostgres(url: string): Promise<Db> {
  const { default: postgres } = await import("postgres");
  const sql = postgres(url, { max: 10, onnotice: () => {} });
  type Runner = { unsafe: (text: string, params?: never[]) => Promise<unknown> };
  const wrap = (runner: Runner, inTx: boolean): Db => ({
    query: async <T>(text: string, params: unknown[] = []) => (await runner.unsafe(text, params as never[])) as T[],
    exec: async (text) => {
      await runner.unsafe(text);
    },
    tx: (fn) => (inTx ? fn(wrap(runner, true)) : (sql.begin((t) => fn(wrap(t as unknown as Runner, true))) as never)),
    close: () => sql.end(),
  });
  return wrap(sql as unknown as Runner, false);
}

export async function createTestDb(): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  type Runner = {
    query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    exec: (text: string) => Promise<unknown>;
  };
  const wrap = (runner: Runner, inTx: boolean): Db => ({
    query: async <T>(text: string, params: unknown[] = []) => (await runner.query<T>(text, params)).rows,
    exec: async (text) => {
      await runner.exec(text);
    },
    tx: (fn) => (inTx ? fn(wrap(runner, true)) : pg.transaction((t) => fn(wrap(t as unknown as Runner, true)))),
    close: () => pg.close(),
  });
  return wrap(pg as unknown as Runner, false);
}
