import {parentPort, workerData} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {registerCalendarFunctions, registerSqliteRegexp} from '@local/dari-core';

let db;
let startupError;

try {
    const connection = new DatabaseSync(workerData.database, {readOnly: true});
    const functions = {registerFunction: connection.function.bind(connection)};
    registerCalendarFunctions(functions);
    registerSqliteRegexp(functions);
    db = connection;
} catch (error) {
    startupError = error;
}

parentPort.on('message', ({id, page, count, close}) => {
    if (close) {
        try { db?.close(); } finally { parentPort.close(); }
        return;
    }
    try {
        if (startupError) throw startupError;
        if (!count) {
            const rows = db.prepare(page.sql).all(...page.bindings);
            parentPort.postMessage({id, rows});
            return;
        }
        db.exec('SAVEPOINT dari_total_rows');
        try {
            const rows = db.prepare(page.sql).all(...page.bindings);
            const rawTotal = db.prepare(count.sql).get(...count.bindings)?.total;
            const total = typeof rawTotal === 'number' ? rawTotal : Number(rawTotal ?? 0);
            parentPort.postMessage({id, rows, total});
        } finally {
            db.exec('RELEASE dari_total_rows');
        }
    } catch (error) {
        parentPort.postMessage({id, error: error instanceof Error ? error.message : String(error)});
    }
});
