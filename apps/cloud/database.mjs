import { AsyncLocalStorage } from "node:async_hooks";
import pg from "pg";

export function database(file, databaseUrl) {
  const postgres = !!databaseUrl;
  if (postgres) {
    const url = new URL(databaseUrl);
    if (url.searchParams.getAll("host").length > 1) throw new Error("Choose a single database host.");
    const host = url.searchParams.get("host") ?? url.hostname;
    if (!host.startsWith("/") && !["localhost", "127.0.0.1", "[::1]"].includes(host)) {
      url.searchParams.set("sslmode", "verify-full");
      databaseUrl = url.href;
    }
  }
  const db = postgres ? new pg.Pool({ connectionString: databaseUrl, max: 8, connectionTimeoutMillis: 10000 }) : new (process.getBuiltinModule("node:sqlite").DatabaseSync)(file);
  const clients = new Set();
  if (postgres) db.on("connect", client => {
    clients.add(client);
    client.once("end", () => clients.delete(client));
  });
  else db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
  async function close() {
    if (!postgres) return db.close();
    await db.end();
    await Promise.all([...clients].map(client => new Promise(resolve => client.once("end", resolve))));
  }
  const transactions = new AsyncLocalStorage();
  let idle = Promise.resolve();
  async function query(sql, values, write) {
    const client = transactions.getStore();
    if (postgres) {
      let n = 0;
      const result = await (client ?? db).query(sql.replaceAll("?", () => "$" + ++n), values);
      return write ? { changes: result.rowCount } : result.rows;
    }
    if (!client) await idle;
    const statement = db.prepare(sql);
    return write ? statement.run(...values) : statement.all(...values);
  }
  async function atomic(action) {
    if (transactions.getStore()) return action();
    let release;
    if (!postgres) {
      const previous = idle;
      idle = new Promise(resolve => { release = resolve; });
      await previous;
    }
    const client = postgres ? await db.connect() : db;
    const execute = sql => postgres ? client.query(sql) : db.exec(sql);
    try {
      await execute(postgres ? "BEGIN" : "BEGIN IMMEDIATE");
      const result = await transactions.run(client, action);
      await execute("COMMIT");
      return result;
    } catch (e) {
      await execute("ROLLBACK");
      throw e;
    } finally {
      if (postgres) client.release();
      else release();
    }
  }
  return {
    db, postgres, atomic,
    lock: postgres ? " FOR UPDATE" : "",
    exec: sql => postgres ? db.query(sql) : db.exec(sql),
    one: async (sql, ...args) => (await query(sql, args, false))[0],
    all: (sql, ...args) => query(sql, args, false),
    run: (sql, ...args) => query(sql, args, true),
    close,
  };
}
