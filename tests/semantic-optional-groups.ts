import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {analyze, check} from '@local/dari-core';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact = process.argv[2];
if (!artifact) throw Error('Usage: node tests/semantic-optional-groups.ts <ontology_ic.wasm>');
const bridge = await openModel(artifact, 'Sqlite');
const db = new DatabaseSync(':memory:');
try {
    const query = (key: string, value: string, extra = '') => `data rows = query! {
        from(ic::PON_ONU_KPI as k)
        |> connect(allow_none(k->onu) as onu)
        ${extra}
        |> group_by({device: ${key}})
        |> project({label: ${value}, n: count()})
        |> order_by(asc($.n)) |> top(10)
    }; answer tree! {Answer []};`;
    const optional = 'allow_none(onu)';
    const checked = check(query(optional, 'onu.name'), bridge.model);
    const {sql, bindings} = bridge.bind(checked.bindings.get('rows')!.modelPlan, []);
    db.exec(`CREATE TABLE PonDeviceOnuKPI(resId TEXT);
        CREATE TABLE EntPonElement(id TEXT PRIMARY KEY, name TEXT, classification);
        INSERT INTO PonDeviceOnuKPI VALUES ('a'), ('b'), ('missing1'), ('missing2');`);
    const insert = db.prepare('INSERT INTO EntPonElement VALUES (?, ?, ?)');
    for (const id of ['a', 'b']) insert.run(id, 'same', bindings[0]);
    assert.deepEqual(db.prepare(sql).all(...bindings).map(row => [row.label, row.n]),
        [['same', 1], ['same', 1], [null, 2]]);

    function reject(source: string, code = 'model-grouping') {
        const diagnostics = analyze(source, bridge.model).diagnostics;
        assert.deepEqual(diagnostics.map(d => d.code), [code], JSON.stringify(diagnostics));
    }
    reject(query('onu', 'onu.name'), 'identity-null-policy');
    reject(query('onu.name', 'onu.id'));
    reject(query(optional, 'k.res_id'));
    reject(query(optional, 'other.name', '|> connect(allow_none(k->onu) as other)'));
} finally {
    db.close();
    await bridge.close();
}
