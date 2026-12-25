import assert from 'node:assert/strict';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';
import {artifact} from './surface-test-model.ts';

// A literal encountered before a nested parameter must not occupy its slot.
const bridge=await openModel(artifact,'Sqlite');
try{
 const {node}=parseQuery(`query! {
  from(ic::PHYSICAL_LINK as l)
  |> filter(deny_none(l.a_device_name != "HQ"))
  |> filter(exists(l->endpoint_sites as s, s.site_name == target))
  |> filter((l.a_device_name != l.z_device_name) |> unwrap_or(False))
  |> project({id:l.id}) |> order_by(asc($.id)) |> top(5)
 }`,0);
 const {plan}=bridge.compileQueryAst(node,[{name:'target',logical:'String',nullable:false}]);
 assert.deepEqual([...plan.constants.values()],['HQ',false,false]);
 assert.ok([...plan.constants.keys()].every(i=>i>0));
 assert.equal(plan.parameterTypes.get(0)?.name,'String');
 const {bindings}=bridge.bind(plan,['Branch']);
 assert.ok(bindings.includes('HQ')&&bindings.includes('Branch'));
}finally{await bridge.close();}
