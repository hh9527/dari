import {Worker} from 'node:worker_threads';
import type {ModelDialect} from './dialect.ts';

export type ModelToolCall = {tool: string; args: unknown; callId?: string; sessionId?: string};

export function logModelAbiTimeout(operation: string, toolCall?: ModelToolCall) {
    console.error(JSON.stringify({event:'dari.model_abi_timeout', operation, ...toolCall}));
}

type Task = {
    toolCall?: ModelToolCall;
    request: unknown;
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    signal?: AbortSignal;
    abort?: () => void;
};

export class PluginWorker {
    private readonly thread: Worker;
    private readonly waiting: Task[] = [];
    private active?: Task;
    private timer?: ReturnType<typeof setTimeout>;
    private closed = false;

    private readonly onClose: () => void;

    constructor(model: string, remote: {postgresEnv?: string; dialect?: ModelDialect; uqlExecutor?: string}, onClose: () => void, execution = false) {
        this.onClose = onClose;
        this.thread = new Worker(new URL('./index.mjs', import.meta.url), {
            execArgv: [],
            workerData: {dariModelWorker: !execution, dariExecutionWorker: execution, model, ...remote}
        });
        this.thread.on('message', ({result, error, abiTimeout}) => {
            const task = this.active;
            if (!task) return;
            if (typeof abiTimeout === 'string') {
                logModelAbiTimeout(abiTimeout, task.toolCall);
                this.close(Error(error));
                return;
            }
            clearTimeout(this.timer);
            this.active = undefined;
            if (task.abort) task.signal?.removeEventListener('abort',task.abort);
            if (task.signal?.aborted) task.reject(Error('DARI worker request cancelled'));
            else if (error !== undefined) task.reject(Error(error));
            else task.resolve(result);
            this.dispatch();
        });
        this.thread.on('error', error => this.close(error instanceof Error ? error : Error(String(error))));
        this.thread.on('exit', code => this.close(Error('DARI worker exited ' + code)));
    }

    get idle() { return !this.active && !this.waiting.length; }

    request(request: unknown, signal?: AbortSignal, toolCall?: ModelToolCall): Promise<any> {
        signal?.throwIfAborted();
        if (this.closed || this.waiting.length >= 16) throw Error('DARI worker queue is unavailable');
        return new Promise((resolve, reject) => {
            const task: Task = {request, resolve, reject, signal, toolCall};
            task.abort = () => {
                const index = this.waiting.indexOf(task);
                if (index >= 0) {
                    this.waiting.splice(index, 1);
                    reject(Error('DARI worker request cancelled'));
                }
            };
            signal?.addEventListener('abort', task.abort, {once: true});
            this.waiting.push(task);
            this.dispatch();
        });
    }

    private dispatch() {
        if (this.closed || this.active) return;
        const task = this.waiting.shift();
        if (!task) return;
        this.active = task;
        this.timer = setTimeout(() => this.close(Error('DARI worker request timed out')), 65000);
        try {
            this.thread.postMessage({request: task.request});
        } catch (error) {
            this.close(error instanceof Error ? error : Error(String(error)));
        }
    }

    close(error = Error('DARI worker closed')) {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.timer);
        const tasks = this.waiting.splice(0);
        if (this.active) tasks.push(this.active);
        this.active = undefined;
        for (const task of tasks) {
            if (task.abort) task.signal?.removeEventListener('abort', task.abort);
            task.reject(error);
        }
        this.onClose();
        void this.thread.terminate();
    }
}
