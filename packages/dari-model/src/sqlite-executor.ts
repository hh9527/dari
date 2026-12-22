import {Worker} from 'node:worker_threads';

type Query = {sql: string; bindings: unknown[]};

export interface SqliteExecutor {
    read(page: Query, count?: Query): Promise<{rows: Record<string, unknown>[]; total?: number}>;
    close(): Promise<void>;
}

export function openSqlite(database: string): SqliteExecutor {
    const worker = new Worker(new URL('./sqlite-worker.mjs', import.meta.url), {
        execArgv: [],
        workerData: {database}
    });
    let closed = false;
    let nextId = 1;
    const pending = new Map<number, {
        resolve: (value: {rows: Record<string, unknown>[]; total?: number}) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
    }>();
    const failAll = (error: Error) => {
        for (const entry of pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(error);
        }
        pending.clear();
    };
    const exited = new Promise<void>(resolve => worker.once('exit', code => {
        closed = true;
        failAll(Error('SQLite worker exited ' + code));
        resolve();
    }));
    worker.on('error', error => {
        closed = true;
        failAll(error instanceof Error ? error : Error(String(error)));
    });
    worker.on('message', (message: {id?: number; rows?: Record<string, unknown>[]; total?: number; error?: string}) => {
        if (typeof message?.id !== 'number') return;
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error !== undefined) entry.reject(Error(message.error));
        else entry.resolve({rows: message.rows ?? [], ...(message.total !== undefined ? {total: message.total} : {})});
    });
    return {
        read(page: Query, count?: Query): Promise<{rows: Record<string, unknown>[]; total?: number}> {
            if (closed) return Promise.reject(Error('SQLite executor is closed'));
            const id = nextId++;
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(Error('SQLite execution timed out'));
                }, 60000);
                pending.set(id, {resolve, reject, timer});
                try {
                    worker.postMessage({id, page, count});
                } catch (error) {
                    clearTimeout(timer);
                    pending.delete(id);
                    reject(error instanceof Error ? error : Error(String(error)));
                }
            });
        },
        async close() {
            if (!closed) {
                closed = true;
                try { worker.postMessage({close: true}); } catch {}
            }
            await exited;
        }
    };
}
