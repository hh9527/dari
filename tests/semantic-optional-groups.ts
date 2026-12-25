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

    // Projected group keys carry the original text type through a null policy.
    const base=`data base=query! {from(ic::PON_ONU_KPI as k)
      |> connect(allow_none(k->onu) as onu) |> project({label:onu.name})};`;
    for (const policy of ['allow_none','deny_none']) {
        const src = `${base} data rows=query! {base |> group_by({label:${policy}($.label)})
          |> project({label:$.label,n:count()}) |> order_by(asc($.label)) |> top(10)};
          answer tree! {Answer []};`;
        const plan=check(src,bridge.model).bindings.get('rows')!.modelPlan;
        const stmt=bridge.bind(plan,[]);
        const rows=db.prepare(stmt.sql).all(...stmt.bindings).map(r=>[r.label,r.n]);
        assert.deepEqual(rows,policy==='allow_none'?[[null,2],['same',2]]:[['same',2]]);
    }
    const counted=check(`${base} data n=query! {from(base as b) |> count_distinct(b.label)};
        answer tree! {Answer []};`,bridge.model);
    const stmt=bridge.bind(counted.bindings.get('n')!.modelPlan,[]);
    assert.equal(db.prepare(stmt.sql).get(...stmt.bindings)?.count,1);

    db.exec("CREATE TABLE V_SITE(SITE_ID TEXT, NAME TEXT); INSERT INTO V_SITE VALUES ('1',NULL),('2','north'),('3','south')");
    db.exec("INSERT INTO V_SITE VALUES ('4','south')");
    const total=(steps:string)=>{
        const src=`data n=query! {from(ic::SITE as s) |> ${steps}}; answer tree! {Answer []};`;
        const binding=check(src,bridge.model).bindings.get('n')!;
        assert.equal(binding.type.name,'Int');
        const plan=bridge.bind(binding.modelPlan,[]);
        return db.prepare(plan.sql).get(...plan.bindings)?.count;
    };
    assert.equal(total('count_distinct(s.site_name)'),2);
    assert.equal(total('project({label:s.site_name}) |> count_distinct($.label)'),2);
    assert.equal(total('filter(s.site_name == "unknown") |> count_distinct(s.site_name)'),0);
    assert.throws(()=>total('count_distinct(s.missing)'),/Unknown model member/);
    assert.throws(()=>total('count_distinct("constant")'),/requires a column/);
    db.exec("DELETE FROM V_SITE WHERE SITE_ID='4'");
    for(const [predicate,expected] of [
        ['contains(s.site_name |> unwrap_or(""), "north")',['2']],
        ['!contains(s.site_name |> unwrap_or(""), "north")',['1','3']],
        ['contains(s.site_name |> unwrap_or(""), "")',['1','2','3']],
    ] as const){
        const src=`data rows=query! {from(ic::SITE as s) |> filter(${predicate})
            |> project({id:s.id}) |> order_by(asc($.id)) |> top(5)}; answer tree! {Answer []};`;
        const plan=check(src,bridge.model).bindings.get('rows')!.modelPlan;
        const stmt=bridge.bind(plan,[]);
        assert.deepEqual(db.prepare(stmt.sql).all(...stmt.bindings).map(r=>r.id),expected);
    }

    for(const [steps,expected] of [
        ['group_by({}) |> project({n:count_if(s.site_name != "north")})',[1]],
        ['project({n:case_when(s.site_name != "north",1,0)})',[0,0,1]],
    ] as const){
        const src=`data rows=query! {from(ic::SITE as s) |> ${steps} |> order_by(asc($.n)) |> top(5)}; answer tree! {Answer []};`;
        const checked=check(src,bridge.model);
        assert.deepEqual(checked.warnings.map(d=>d.code),['nullable-negation-predicate']);
        const stmt=bridge.bind(checked.bindings.get('rows')!.modelPlan,[]);
        assert.deepEqual(db.prepare(stmt.sql).all(...stmt.bindings).map(r=>r.n),expected);
    }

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
