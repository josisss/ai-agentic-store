/**
 * Interface mínima de banco usada por todos os repositórios.
 * Produção: PostgreSQL via driver `postgres`. Testes: PGlite (Postgres em WASM) ou um servidor real
 * com TEST_DATABASE_URL.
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
  const sql = postgres(url, {
    max: 10,
    onnotice: () => {},
    types: {
      // Os repositórios já enviam JSON serializado (texto). O serializador padrão do driver
      // aplicaria JSON.stringify de novo e gravaria uma *string* JSON no jsonb.
      json: {
        to: 114,
        from: [114, 3802],
        serialize: (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x)),
        parse: (x: string) => JSON.parse(x),
      },
    },
  });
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

/**
 * Banco isolado para um teste. Com TEST_DATABASE_URL, cria um banco PostgreSQL novo no servidor
 * real e o apaga ao fechar; sem ela, usa PGlite em memória.
 */
export async function createTestDb(): Promise<Db> {
  const serverUrl = process.env.TEST_DATABASE_URL;
  if (serverUrl) {
    const { default: postgres } = await import("postgres");
    const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
    const name = `teste_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await admin.unsafe(`CREATE DATABASE ${name}`);
    const url = new URL(serverUrl);
    url.pathname = `/${name}`;
    const db = await connectPostgres(url.toString());
    return {
      ...db,
      close: async () => {
        await db.close();
        await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.end();
      },
    };
  }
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
