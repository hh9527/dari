/// <reference path="./pg.d.ts" />
import pg from 'pg';

type Query = {sql: string; bindings: unknown[]};

export interface PostgresExecutor {
    read(page: Query, count?: Query): Promise<{rows: Record<string, unknown>[]; total?: number}>;
    close(): Promise<void>;
}

const safeNumber = (value: string): number => {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw Error('PostgreSQL integer exceeds the Dari Int range');
    return number;
};

export function openPostgres(connectionString: string, maxConnections = 8): PostgresExecutor {
    const pool = new pg.Pool({
        connectionString,
        max: maxConnections,
        connectionTimeoutMillis: 10000,
        statement_timeout: 30000,
        types: {
            getTypeParser(oid: number, format?: string) {
                if (oid === 20) return safeNumber;
                if (oid === 1700) return Number;
                if (oid === 1184) return (value: string) => new Date(value).toISOString();
                return pg.types.getTypeParser(oid, format);
            }
        }
    });
    pool.on('error', () => {});
    let closed = false;
    let closing: Promise<void> | undefined;
    return {
        async read(page: Query, count?: Query): Promise<{rows: Record<string, unknown>[]; total?: number}> {
            if (closed) throw Error('PostgreSQL executor is closed');
            const client = await pool.connect();
            let inTx = false;
            try {
                await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
                inTx = true;
                const {rows} = await client.query(page.sql, page.bindings);
                const total = count
                    ? (await client.query<{total: number}>(count.sql, count.bindings)).rows[0]?.total
                    : undefined;
                await client.query('COMMIT');
                inTx = false;
                return {rows, total};
            } catch (error) {
                if (inTx) await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }
        },
        async close() {
            closed = true;
            closing ??= pool.end();
            await closing;
        }
    };
}
