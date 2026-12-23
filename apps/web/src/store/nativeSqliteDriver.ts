import {
  AsyncSqlDriver,
  type AsyncSQLiteDB,
  type SqlValue,
  logAsyncSqlDriverDebugEvent,
} from "@will-be-done/hyperdb/drivers/sqlite";
import type { MobileShellSQLite } from "@will-be-done/slices/mobile";
import { getDevtoolsEnabled } from "@/lib/devtools";

type WireValue = number | string | null | { $b: string };

const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const fromBase64 = (text: string) =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const encode = (value: SqlValue): WireValue =>
  value instanceof Uint8Array ? { $b: toBase64(value) } : value;

const decode = (value: WireValue): SqlValue =>
  value !== null && typeof value === "object" ? fromBase64(value.$b) : value;

const deferrable = /^(BEGIN TRANSACTION|SAVEPOINT \w+|RELEASE \w+)$/;

// SQLite in the iOS app (apps/ios/WillBeDone/Web/NativeSQLite.swift). Each
// statement is one bridge call carrying JSON both ways. Columns listed in `json`
// hold stored row JSON, which the shell embeds in its reply as is, so it is
// parsed once here instead of arriving as a string to parse again.
export const openNativeSqliteDB = async (
  sqlite: MobileShellSQLite,
  name: string,
): Promise<AsyncSQLiteDB> => {
  const handle = await sqlite.open(name);
  // Statements that return nothing and only fail on a driver bug ride along
  // with the next one, saving a bridge round trip each. A failure surfaces
  // there and fails the transaction.
  let deferred: string[] = [];
  const run = async (
    sql: string,
    params?: SqlValue[] | null,
    json: readonly number[] = [],
  ) => {
    const before = deferred;
    deferred = [];
    return JSON.parse(
      await sqlite.run(
        handle,
        JSON.stringify({
          before,
          sql,
          params: params?.map(encode) ?? [],
          json,
        }),
      ),
    ) as unknown[][];
  };

  return {
    async exec(sql, params) {
      if (!params?.length && deferrable.test(sql)) {
        deferred.push(sql);
        return;
      }
      await run(sql, params);
    },
    prepare: (sql) => ({
      values: async (params, options) => {
        const json = options?.jsonColumns ?? [];
        return (await run(sql, params, json)).map((row) =>
          row.map((value, i) =>
            json.includes(i) ? value : decode(value as WireValue),
          ),
        );
      },
      finalize: () => {},
    }),
  };
};

export const initNativeSqliteDriver = async (
  sqlite: MobileShellSQLite,
  name: string,
) =>
  new AsyncSqlDriver(await openNativeSqliteDB(sqlite, name), {
    debug:
      getDevtoolsEnabled() || process.env.NODE_ENV === "development"
        ? logAsyncSqlDriverDebugEvent
        : undefined,
  });
