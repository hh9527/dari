import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {check} from '@local/dari-core';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const wasm=process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
const bridge=await openModel(wasm,'Sqlite');
const db=new DatabaseSync(':memory:');
try {
 const dataset=bridge.model.datasets['ic::NETWORK_DEVICE'];
 assert(dataset.dimensions?.some(d=>d.keys.length===1&&d.nullable_keys?.includes('manufacturer')));
 db.exec('CREATE TABLE EntNetworkElementView(manufacturer TEXT)');
 for(const policy of ['deny_none','allow_none'])for(const key of [
  `${policy}(a.manufacturer)`,`${policy}({manufacturer:a.manufacturer})`,`{manufacturer:${policy}(a.manufacturer)}`
 ]){
  bridge.startProofs();
  const result=check(`data result=query! {from(ic::NETWORK_DEVICE as a)
   |> group_by(${key}) |> project({manufacturer:$.manufacturer,total:count()})
   |> order_by(desc($.total)) |> top(5)};answer tree! {Answer []};`,bridge.model);
  const proof=bridge.proofs().resolutions.find(([k])=>JSON.parse(k)[0]==='compile_program');
  assert(proof,key);
  const {intent}=JSON.parse(JSON.stringify(proof[1])).queries[0].result;
  bridge.resetProofs();
  assert.equal(intent.source.kind,'regroup');
  const projection=intent.source.inputs[0].steps[0];
  assert.equal(projection.kind,'project');
  assert.equal(projection.body.kind,'record');
  const [input]=projection.body.fields;
  assert.deepEqual(input.value,{kind:'member',node:'node_0',member:'manufacturer'});
  // The wire applies the policy to the materialized key before grouping.
  const group=intent.steps[0];
  assert.equal(group.kind,'group_by');
  const column={kind:'output',name:input.name};
  assert.deepEqual(group.body.fields,[{name:'manufacturer',value:policy==='deny_none'?{kind:'call',name:policy,args:[column]}:column}]);
  const {sql,bindings}=bridge.bind(result.bindings.get('result')!.modelPlan,[]);
  db.exec('DELETE FROM EntNetworkElementView; INSERT INTO EntNetworkElementView VALUES(NULL),(NULL)');
  db.prepare('INSERT INTO EntNetworkElementView VALUES(?)').run(bindings[0]);
  const rows=db.prepare(sql).all(...bindings).map(row=>[row.manufacturer===null,row.total]);
  assert.deepEqual(rows,policy==='deny_none'?[[false,1]]:[[true,2],[false,1]],key);
 }
}finally{db.close();bridge.close();}
