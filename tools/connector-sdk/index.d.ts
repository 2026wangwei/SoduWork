import type * as database from '../connector-runtime/index';
import type * as network from '../connector-network-runtime/index';

export type { ChangeOperation, ExecutionMode, QueryCapabilities, QueryValidation, Tool as DatabaseTool } from '../connector-runtime/index';

export type Connection = database.Connection | network.Connection;
export type Settings = database.ConnectionSettings | network.Settings;
export type ErrorCode = database.ErrorCode | network.ErrorCode;
export interface Driver {
  driver: string;
  transactions: boolean;
  querySql: boolean;
  writes: 'explicit' | 'native' | 'none';
  fields: string[];
}

/** Database settings are strings, including the choices 'true' and 'false'. */
export interface ConnectionField {
  key: string;
  type: 'string' | 'boolean';
  required: boolean;
  secret: boolean;
  pattern?: string;
  default?: string;
}

export interface ConfigValidation {
  ok: boolean;
  missing: string[];
  invalid: Array<
    { field: string; code: 'INVALID_VALUE' | 'CONFLICT' } |
    { field: null; code: 'UNKNOWN_FIELD' }
  >;
}

export function drivers(): Driver[];
export interface ToolPlan extends Omit<database.Tool, 'execution'> {
  modes: database.ExecutionMode[];
  operationModes?: Record<string, database.ExecutionMode[]>;
}
/** Static database planning information. No account or interpreter required. */
export function describeTools(driver: string): ToolPlan[];
/** Offline discovery for the database drivers only. */
export function describeConnection(driver: string): { driver: string; fields: ConnectionField[] };
/** Checks the local field format and combinations without contacting the target. */
export function validateConfig(driver: string, env: database.ConnectionSettings['env']): ConfigValidation;
export function connect(settings: database.ConnectionSettings, options?: database.RuntimeOptions): database.Connection;
export function connect(settings: network.Settings): network.Connection;
export function connect(settings: Settings): Connection;
