/** Trusted Node.js server or plugin settings. No browser or host account is used. */
export interface Settings {
  /** Original UTF-8 v1alpha1 JSON bytes. */
  readonly declaration: Uint8Array;
  /** Public HTTPS origin for REST or the full HTTPS endpoint for MCP. */
  readonly target: string;
  /** Raw bearer token, without the Bearer prefix. */
  readonly credential: string;
  /** MCP only. Pinned JSON bytes for the reviewed tool or {tools: [...]} catalog. */
  readonly catalog?: Uint8Array;
  /** MCP only. Tool name -> input name -> suffix of Mcp-Param- header. */
  readonly mirrors?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export type Scalar = string | number | boolean;
export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: true };
}

export interface Health {
  ok: true;
  connectionState: 'configured';
  authenticationTested: false;
  connectivityTested: false;
  verificationScope: 'configuration';
  checkedAt: string;
  message: string;
}

export type ErrorCode = 'INVALID_REQUEST' | 'UNSUPPORTED' | 'NOT_ALLOWED' | 'SCHEMA_CHANGED' |
  'LIMIT_EXCEEDED' | 'FAILED' | 'OUTCOME_UNKNOWN' | 'CLOSED';

export class ConnectorError extends Error {
  constructor(code: ErrorCode);
  readonly code: ErrorCode;
}

export interface Connection {
  readonly driver: 'rest.http/1' | 'mcp.http/1';
  listTools(): Promise<Tool[]>;
  capabilities(): { driver: 'rest.http/1' | 'mcp.http/1'; transactions: false; querySql: false; writes: 'none' };
  /** Local configuration check only. No request is sent. */
  health(): Promise<Health>;
  call(name: string, args?: Readonly<Record<string, Scalar>>): Promise<{ rows: Record<string, Scalar>[] }>;
  /** Abort active requests. Subsequent requests are rejected. */
  close(): void;
}

export function connect(settings: Settings): Connection;
