import assert from 'node:assert/strict';
import {copyFile, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'dari-model-worker-'));
try {
    const workerModule = join(directory, 'plugin-worker.ts');
    await copyFile(new URL('../packages/dari-model/src/plugin-worker.ts', import.meta.url), workerModule);
    await writeFile(join(directory, 'index.mjs'), `
        import {parentPort, workerData} from 'node:worker_threads';
        parentPort.on('message', ({request}) => {
            if (workerData.model === 'timed-out') {
                parentPort.postMessage({error:'Model ABI request timed out', abiTimeout:'transform'});
            } else if (request.invalid) {
                parentPort.postMessage({error:'invalid expression'});
            } else {
                parentPort.postMessage({result:'ok'});
            }
        });
    `);
    const {PluginWorker} = await import(pathToFileURL(workerModule).href);
    const logs: unknown[] = [];
    const originalError = console.error;
    console.error = message => logs.push(JSON.parse(message));
    let evictions = 0;
    const worker = new PluginWorker('timed-out', {}, () => evictions++);
    try {
        const active = worker.request({}, undefined, {tool:'dari_check', args:{src_path:'probe.dari'}, callId:'call-1'});
        const queued = worker.request({}, undefined, {tool:'dari_submit', args:{src_path:'queued.dari'}});
        await Promise.all([
            assert.rejects(active, /Model ABI request timed out/),
            assert.rejects(queued, /Model ABI request timed out/),
        ]);
        assert.equal(evictions, 1);
        assert.deepEqual(logs, [{event:'dari.model_abi_timeout', operation:'transform', tool:'dari_check', args:{src_path:'probe.dari'}, callId:'call-1'}]);
    } finally {
        console.error = originalError;
        worker.close();
    }
    const replacement = new PluginWorker('healthy', {}, () => evictions++);
    try {
        await assert.rejects(replacement.request({invalid:true}), /invalid expression/);
        assert.equal(await replacement.request({}), 'ok');
        assert.equal(evictions, 1);
    } finally {
        replacement.close();
    }
} finally {
    await rm(directory, {recursive:true, force:true});
}
