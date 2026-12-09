import {
  AsyncSqlDriver,
  type AsyncSQLStatement,
  type AsyncSQLiteDB,
  type SqlValue,
  logAsyncSqlDriverDebugEvent,
} from "@will-be-done/hyperdb/drivers/sqlite";
import { getEnvConfig } from "../env";
import { State } from "../utils/State";

type TursodValue =
  | { type: "null" }
  | { type: "integer"; value: number }
  | { type: "real"; value: number }
  | { type: "text"; value: string }
  | { type: "blob"; value: number[] };

type TursodResult = {
  cols: Array<{ name: string; declType: string }>;
  rows: TursodValue[][];
  affectedRowCount: number;
};

type TransactionState = "autocommit" | "active";

type TursodExecuteResponse = {
  results: TursodResult[];
  transactionStateAfter: TransactionState;
};

type TursodErrorBody = {
  code: string;
  message: string;
  transactionStateAfter?: TransactionState | null;
};

type TursodFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type TursodDriverDependencies = {
  fetch: TursodFetch;
  createConnectionId: () => string;
};

export type TursodDriverConfig = {
  authToken: string;
  requestTimeoutMs: number;
};

type SqlJob = {
  sql: string;
  params: SqlValue[];
  resolve: (value: TursodResult) => void;
  reject: (error: unknown) => void;
};

type ExecutorState = {
  jobs: SqlJob[];
  closing: boolean;
};

function isTransactionState(value: unknown): value is TransactionState {
  return value === "autocommit" || value === "active";
}

function isTursodErrorBody(value: unknown): value is TursodErrorBody {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string" &&
    (!("transactionStateAfter" in value) ||
      value.transactionStateAfter === null ||
      isTransactionState(value.transactionStateAfter))
  );
}

export class TursodHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly transactionStateAfter?: TransactionState | null,
  ) {
    super(message);
    this.name = "TursodHttpError";
  }
}

function isRollbackStatement(sql: string): boolean {
  const words = sql.trim().replace(/;$/, "").trimEnd().split(/\s+/);
  return (
    (words.length === 1 && words[0]?.toUpperCase() === "ROLLBACK") ||
    (words.length === 2 &&
      words[0]?.toUpperCase() === "ROLLBACK" &&
      words[1]?.toUpperCase() === "TRANSACTION")
  );
}

function isSavepointCleanup(sql: string): boolean {
  return /^(?:ROLLBACK\s+(?:TRANSACTION\s+)?TO|RELEASE)\s/i.test(sql.trim());
}

export function isStaleSnapshotRollback(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof TursodHttpError) {
      return (
        cause.code === "BUSY_SNAPSHOT" &&
        cause.transactionStateAfter === "autocommit"
      );
    }
  }
  return false;
}

function emptyResult(): TursodResult {
  return {
    cols: [],
    rows: [],
    affectedRowCount: 0,
  };
}

function encodeValue(value: SqlValue): TursodValue {
  if (value === null) return { type: "null" };
  if (value instanceof Uint8Array) {
    return { type: "blob", value: Array.from(value) };
  }
  if (typeof value === "string") return { type: "text", value };
  if (!Number.isFinite(value)) {
    throw new Error("tursod cannot encode a non-finite SQLite number");
  }
  return Number.isInteger(value)
    ? { type: "integer", value }
    : { type: "real", value };
}

function decodeValue(value: TursodValue): SqlValue {
  switch (value.type) {
    case "null":
      return null;
    case "integer":
    case "real":
      return value.value;
    case "text":
      return value.value;
    case "blob":
      return Uint8Array.from(value.value);
  }
}

class TursodAsyncStatement implements AsyncSQLStatement {
  constructor(
    private readonly execute: (values: SqlValue[]) => Promise<SqlValue[][]>,
  ) {}

  values(values: SqlValue[]): Promise<SqlValue[][]> {
    return this.execute(values);
  }

  finalize(): void {
    // Statements are prepared and finalized inside tursod for each request.
  }
}

export class TursodSqlExecutor implements AsyncSQLiteDB {
  private readonly baseUrl: string;
  private connectionId: string;
  private transactionState: TransactionState = "autocommit";
  private abortedTransactionError: TursodHttpError | undefined;
  private readonly state = new State<ExecutorState>({
    jobs: [],
    closing: false,
  });
  private readonly loopPromise: Promise<void>;

  constructor(
    baseUrl: string,
    private readonly databaseName: string,
    private readonly config: TursodDriverConfig,
    private readonly dependencies: TursodDriverDependencies = {
      fetch,
      createConnectionId: () => crypto.randomUUID(),
    },
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.connectionId = dependencies.createConnectionId();
    this.loopPromise = this.runLoop();
  }

  private get connectionUrl(): string {
    return `${this.baseUrl}/dbs/${encodeURIComponent(this.databaseName)}/conn/${encodeURIComponent(this.connectionId)}`;
  }

  private rotateConnection(): void {
    this.connectionId = this.dependencies.createConnectionId();
    this.transactionState = "autocommit";
    this.abortedTransactionError = undefined;
  }

  private async responseError(response: Response): Promise<TursodHttpError> {
    const body: unknown = await response.json().catch(() => undefined);
    if (isTursodErrorBody(body)) {
      return new TursodHttpError(
        response.status,
        body.code,
        body.message,
        body.transactionStateAfter,
      );
    }
    return new TursodHttpError(
      response.status,
      undefined,
      `tursod request failed with status ${response.status}`,
    );
  }

  private async executeRequest(
    sql: string,
    params: SqlValue[],
  ): Promise<TursodResult> {
    if (this.abortedTransactionError) {
      // The server already rolled back the savepoint and its outer transaction.
      if (isSavepointCleanup(sql)) {
        return emptyResult();
      }
      if (!isRollbackStatement(sql)) throw this.abortedTransactionError;
      this.abortedTransactionError = undefined;
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.config.requestTimeoutMs,
    );

    try {
      let response: Response;
      try {
        response = await this.dependencies.fetch(`${this.connectionUrl}/exec`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.authToken}`,
            "Content-Type": "application/json",
          },
          signal: controller.signal,
          body: JSON.stringify({
            expectedTransactionState: this.transactionState,
            statements: [
              {
                sql,
                args: params.map(encodeValue),
              },
            ],
          }),
        });
      } catch (error) {
        this.rotateConnection();
        if (isRollbackStatement(sql)) return emptyResult();
        throw error;
      }

      if (!response.ok) {
        const error = await this.responseError(response);
        if (
          this.transactionState === "active" &&
          error.transactionStateAfter === "autocommit"
        ) {
          this.abortedTransactionError = error;
        }
        if (isTransactionState(error.transactionStateAfter)) {
          this.transactionState = error.transactionStateAfter;
        }
        if (
          error.code === "TRANSACTION_STATE_MISMATCH" ||
          error.transactionStateAfter !== "autocommit"
        ) {
          this.rotateConnection();
        }
        if (isRollbackStatement(sql)) return emptyResult();
        throw error;
      }

      let payload: TursodExecuteResponse;
      try {
        payload = (await response.json()) as TursodExecuteResponse;
      } catch (error) {
        this.rotateConnection();
        if (isRollbackStatement(sql)) return emptyResult();
        throw error;
      }
      const result = payload.results?.[0];
      if (
        !result ||
        !Array.isArray(result.rows) ||
        !isTransactionState(payload.transactionStateAfter)
      ) {
        this.rotateConnection();
        if (isRollbackStatement(sql)) return emptyResult();
        throw new Error("tursod returned an invalid execute response");
      }
      this.transactionState = payload.transactionStateAfter;
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }

  async open(): Promise<void> {
    await this.enqueue("PRAGMA foreign_keys = ON", []);
  }

  private takeNextJob(): SqlJob | undefined {
    let job: SqlJob | undefined;
    this.state.modify((state) => {
      job = state.jobs[0];
      return { ...state, jobs: state.jobs.slice(1) };
    });
    return job;
  }

  private async runLoop(): Promise<void> {
    while (true) {
      await this.state.when((state) => state.closing || state.jobs.length > 0);
      const job = this.takeNextJob();
      if (!job) break;

      try {
        job.resolve(await this.executeRequest(job.sql, job.params));
      } catch (error) {
        job.reject(error);
      }
    }
  }

  private enqueue(sql: string, params: SqlValue[]): Promise<TursodResult> {
    if (this.state.get().closing) {
      return Promise.reject(new Error("tursod database connection is closed"));
    }
    return new Promise<TursodResult>((resolve, reject) => {
      this.state.modify((state) => ({
        ...state,
        jobs: [...state.jobs, { sql, params, resolve, reject }],
      }));
    });
  }

  async exec(sql: string, params?: SqlValue[] | null): Promise<void> {
    await this.enqueue(sql, params ?? []);
  }

  prepare(sql: string): AsyncSQLStatement {
    return new TursodAsyncStatement(async (values) => {
      const result = await this.enqueue(sql, values);
      return result.rows.map((row) => row.map(decodeValue));
    });
  }

  async close(): Promise<void> {
    if (!this.state.get().closing) {
      this.state.modify((state) => ({ ...state, closing: true }));
    }
    await this.loopPromise;
  }
}

export async function createTursodSqlDriver(
  databaseName: string,
  baseUrl: string,
  config: TursodDriverConfig,
): Promise<{ driver: AsyncSqlDriver; close: () => Promise<void> }> {
  const executor = new TursodSqlExecutor(baseUrl, databaseName, config);
  await executor.open();
  return {
    driver: new AsyncSqlDriver(
      executor,
      getEnvConfig().WBD_SQL_DEBUG === "true"
        ? { debug: logAsyncSqlDriverDebugEvent }
        : {},
    ),
    close: () => executor.close(),
  };
}
