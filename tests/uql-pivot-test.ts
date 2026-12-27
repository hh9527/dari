import assert from 'node:assert/strict';
import {MODEL_ABI_VERSION} from '@local/dari-core';
import {createIntegration} from './legacy-model.ts';

const hour = {name:'hour', type:'Int', nullable:false};
const device = {name:'device', type:'String', nullable:false};
const rate = {name:'rate', type:'Int', nullable:false};
const columns = [hour, device, rate];
const max_rows = 48;
const plan = {
  checked: {
    sql:'SELECT * FROM packed_samples',
    pivot_packed:true,
    bindings:[],
    columns,
    pivot:{index:'hour', columns:'device', values:'rate', max_rows, max_columns:10},
  },
  constants:new Map(),
  parameterTypes:new Map(),
};
let packed: Record<string, unknown>[] = [];
const integration = await createIntegration({
  dialect:'Uql',
  proofs:{
    contract:{
      abi_version:MODEL_ABI_VERSION, contract_id:'pivot-test', datasets:[], relations:[], types:[],
      codec_descriptors:{meanResults:[],codecs:[],presentations:[],semantics:[],types:[],mappingDefinitions:[],mappings:[]},
    },
    implementationId:'pivot-test',
    dialect:'Uql',
    templates:[],
  },
  uql:{
    read:query => {assert.equal(query.sql,plan.checked.sql);return {rows:packed};},
    close:async () => {},
  },
});

try {
  for(const flag of [undefined,false]){
    await assert.rejects(async()=>integration.executor.execute({...plan,checked:{...plan.checked,pivot_packed:flag}},[]),/packed model plan/);
  }
  const execute = async () => await integration.executor.execute(plan, []);
  const empty = {rows:[], columns, max_rows, pivot:[]};
  assert.deepEqual(await execute(), empty);
  packed = [{pivot_index:null, row_count:0, column_count:0, null_axes:0, duplicate_coordinates:0}];
  assert.deepEqual(await execute(), empty);

  const populated = {pivot_index:10, row_count:1, column_count:1, null_axes:0, duplicate_coordinates:0, k0:'d0', v0:0};
  packed = [populated];
  assert.deepEqual(await execute(), {...empty, pivot:[{index:10, cells:[['d0', 0]]}]});
  packed = [{...populated, row_count:49}];
  await assert.rejects(execute, /Pivot index exceeds max_rows/);
  packed = [{...populated, duplicate_coordinates:1}];
  await assert.rejects(execute, /Pivot requires unique coordinates/);
} finally {
  await integration.close();
}
