import type * as database from '../connector-runtime/index';
import type * as network from '../connector-network-runtime/index';

export type { ChangeOperation, ExecutionMode, QueryCapabilities, Tool as DatabaseTool } from '../connector-runtime/index';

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

export function drivers(): Driver[];
export function connect(settings: database.ConnectionSettings, options?: database.RuntimeOptions): database.Connection;
export function connect(settings: network.Settings): network.Connection;
export function connect(settings: Settings): Connection;
