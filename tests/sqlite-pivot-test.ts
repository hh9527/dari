import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';

const model = process.argv[2] ?? fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm', import.meta.url));
const host = await createIntegration({model, dialect:'Sqlite', checkOnly:true});
after(() => host.close());
const source = (rank = '') => `data grid=query! {from(ic::NETWORK_DEVICE_KPI as k)
  |> group_by({hour:k.ts,device:k.res_id})
  |> project({hour:$.hour,device:$.device,rate:${rank==='sum'?'count()':'avg(k.cpu_usage)'}})
  |> pivot({index:$.hour,columns:$.device,values:$.rate,max_columns:${rank?2:12}
    ${rank?`,rank_columns:[desc(${rank}($.rate)),asc($.device)]`:''}})
}; data rows=grid.fetched_count; answer tree! {Answer [p [UseValue(ref=rows)]]};`;
function statement(rank = '') {
    const plan = host.checkProgram(source(rank)).statement('grid');
    const {sql,bindings} = host.prepare(plan,[]);
    assert.deepEqual(bindings,[]);
    return sql;
}
const sql = statement();
const axis = (hour:number) => new Date(Date.UTC(2026,0,1,hour)).toISOString();
function query(samples:(number|null)[][], statement = sql) {
    const db = new DatabaseSync(':memory:');
    try {
        db.exec('CREATE TABLE NetworkDeviceKPI(ts TEXT, resId INTEGER, cpuUsage REAL, tenantId TEXT)');
        const insert = db.prepare("INSERT INTO NetworkDeviceKPI VALUES (?, ?, ?, 't')");
        for (const [hour,device,value] of samples) insert.run(axis(hour!),device,value);
        return db.prepare(statement).all();
    } finally { db.close(); }
}
for (const [hours, devices] of [[48,12],[48,8],[24,24],[100,1],[101,1],[0,0]]) {
    test(`SQLite packed pivot preserves axis budgets for ${hours} × ${devices}`, () => {
        const samples = [];
        for (let hour=0;hour<hours;hour++) for(let device=0;device<devices;device++) {
            const value = hour*100+device;
            samples.push([hour,device,value-1],[hour,device,value+1]);
        }
        const rows=query(samples);
        assert.ok(rows.every(r=>r.row_count===hours && r.column_count===devices));
        if(hours>100||devices>12||hours===0){assert.deepEqual(rows.map(r=>r.cells),[null]);return;}
        assert.equal(rows.length,hours);
        for(const [index,row] of rows.entries()){
            assert.equal(row.pivot_index,axis(index));
            assert.deepEqual(JSON.parse(String(row.cells)),Array.from({length:devices},(_,device)=>[device,index*100+device]));
        }
    });
}
test('SQLite packed pivot preserves zero, null and absent coordinates',()=>{
    const rows=query([[0,0,0],[0,1,null],[1,1,2]]);
    assert.deepEqual(rows.map(r=>JSON.parse(String(r.cells))),[[[0,0],[1,null]],[[1,2]]]);
});
test('SQLite packed pivot suppresses data if an axis key is null',()=>{
    assert.deepEqual(query([[0,null,1],[1,1,2]]).map(r=>[r.cells,r.null_axes]),[[null,1]]);
});
test('Pivot requires unique coordinates before packing',()=>{
    assert.throws(()=>host.checkProgram(source().replace('device:k.res_id','device:k.res_id,tenant:k.tenant_id')), /complete projected group key|unique coordinates/);
});
test('Sum ranking selects one set across the window and breaks ties by key',()=>{
    const rows=query([[0,9,8],[1,9,8],[0,1,10],[1,2,10],[1,4,0]],statement('sum'));
    assert.equal(rows[0].column_count,2);
    assert.deepEqual(rows.map(r=>JSON.parse(String(r.cells))),[[[1,1],[9,1]],[[9,1]]]);
});
test('Decline ranking uses first and last nonnull values',()=>{
    const rows=query([[0,1,null],[1,1,8],[3,1,3],[0,2,9],[1,2,null],[2,2,2],
        [0,3,8],[2,3,3],[0,4,100],[2,4,null],[0,5,1],[3,5,10]],statement('first_last_decline'));
    assert.deepEqual(rows.map(r=>JSON.parse(String(r.cells))),[[[1,null],[2,9]],[[1,8],[2,null]],[[2,2]],[[1,3]]]);
});
