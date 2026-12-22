declare module 'pg' {
  export interface QueryResult<R = Record<string, unknown>> {
    rows: R[];
  }
  export interface TypesConfig {
    getTypeParser(oid: number, format?: string): (value: string) => unknown;
  }
  export interface PoolConfig {
    connectionString: string;
    max?: number;
    connectionTimeoutMillis?: number;
    statement_timeout?: number;
    types?: TypesConfig;
  }
  export interface PoolClient {
    query<R = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
    release(err?: Error | boolean): void;
  }
  export class Pool {
    constructor(config: PoolConfig);
    connect(): Promise<PoolClient>;
    on(event: 'error', listener: (err: Error) => void): this;
    end(): Promise<void>;
  }
  export const types: TypesConfig;
  const pg: { Pool: typeof Pool; types: TypesConfig };
  export default pg;
}
