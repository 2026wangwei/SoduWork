/** Server-side SDK. Supply settings from the application, never from a browser. */
export interface ConnectionSettings {
  readonly provider: string;
  /** Database connection settings only. The caller owns business authorization. */
  readonly env: Readonly<Record<string, string>>;
}

export interface RuntimeOptions {
  /** Absolute path to a Python 3.11+ interpreter. Defaults to python3 (python.exe on Windows). */
  readonly python?: string;
}

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export type ExecutionMode = 'call' | 'autocommit' | 'transaction';

export interface ChangeOperation {
  modes: ExecutionMode[];
  required: string[];
  optional: string[];
}

export type QueryCapabilities = {
  placeholder: '?';
  maxSqlChars: number;
  maxParams: number;
  maxRows: number;
} & ({
  grammar: 'sqlite-select';
  dialect: 'sqlite';
} | {
  grammar: 'bounded-select';
  dialect: 'mysql' | 'postgres';
  maxSources: number;
  maxOutputs: number;
  maxCtes: number;
  maxUnionBranches: number;
  windowFunctions: string[];
});

export type QueryValidation = { ok: true; connectivityTested: false } & (
  { dialect: 'sqlite'; verificationScope: 'parameters' } |
  { dialect: 'mysql' | 'postgres'; verificationScope: 'compiled' }
);

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, Json>;
  annotations: { readOnlyHint: boolean };
  /** For database_change use the modes of the selected operation. */
  execution: {
    modes: ExecutionMode[];
    operations?: Record<string, ChangeOperation>;
    query?: QueryCapabilities;
  };
}

export interface Health {
  ok: boolean;
  connectionState: string;
  authenticationTested: boolean;
  connectivityTested: boolean;
  verificationScope: string;
  checkedAt: string;
  message: string;
}

export type ErrorCode = 'INVALID_REQUEST' | 'NOT_ALLOWED' | 'OUTCOME_UNKNOWN' | 'FAILED' | 'CLOSED';

export class ConnectorError extends Error {
  constructor(code: ErrorCode);
  readonly code: ErrorCode;
}

export interface Transaction {
  /** Both reads use this transaction. Changes remain pending until the caller commits. */
  call(tool: 'database_change' | 'read_rows' | 'query_sql', args: Readonly<Record<string, Json>>): Promise<Json>;
  /** Ends this transaction. Never retry an OUTCOME_UNKNOWN commit. */
  commit(): Promise<void>;
  /** Also safe to call in finally after the transaction has ended. */
  rollback(): Promise<void>;
}

export interface Connection {
  readonly driver: string;
  capabilities(): { driver: string; transactions: boolean; querySql: boolean; writes: 'explicit' | 'native' };
  /** Finish any in-flight independent requests and release uncommitted transaction sessions. */
  close(): Promise<void>;
  /** Driver capabilities. Database privileges are checked during execution. */
  listTools(): Promise<Tool[]>;
  health(): Promise<Health>;
  /** Offline query_sql checks. SQLite defers SQL parsing to execution. */
  validateQuery(args: Readonly<Record<string, Json>>): Promise<QueryValidation>;
  /** Large integers outside the JS safe range use strings. Never replay an unknown outcome. */
  call(tool: string, args?: Readonly<Record<string, Json>>): Promise<Json>;
  /** SQLite, PostgreSQL and MySQL. One private worker, closed after 60 seconds idle. */
  begin(): Promise<Transaction>;
  /** Explicitly execute and commit one SQL change, including DDL. */
  autocommit(change: Readonly<Record<string, Json>>): Promise<Json>;
}

export function connect(settings: ConnectionSettings, options?: RuntimeOptions): Connection;
