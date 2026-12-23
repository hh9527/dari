import {readPoints} from '@local/dari-model';
import assert from 'node:assert/strict';
import {discoverConcepts,renderConcepts} from '@local/dari-model';
import type {SemanticGraph} from '@local/dari-model';

const member=(name:string,dimension:string[],measure:string[]=[],counter:string[]=[],types:string[]=[])=>({name,field:'datasets/device#fields/'+name,dimensions:dimension.map(x=>'datasets/device#dimensions/'+x),measures:measure.map(x=>'datasets/device#measures/'+x),counters:counter.map(x=>'datasets/device#measures/'+x),types});
const graph:SemanticGraph={
 entities:{Device:{},Ssid:{}},
 datasets:{device:{subjects:[{entity:'entities/Device',field:'datasets/device#fields/id'}],members:[member('cpu',['cpu_raw'],['cpu_mean']),member('severity',['severity'],[],[],['types/AlarmSeverity']),member('count',[],[],['device_count'])],fields:{id:{},cpu:{},severity:{},count:{}},dimensions:{cpu_raw:{type:'Float'},severity:{type:'types/AlarmSeverity'}},measures:{cpu_mean:{aggregate:'Avg'},device_count:{aggregate:'Count'}}},
 ssid:{subjects:[{entity:'entities/Ssid',field:'datasets/ssid#fields/id'}],members:[{name:'cpu',field:'datasets/ssid#fields/cpu',dimensions:[],measures:['datasets/ssid#measures/cpu_mean'],counters:[],types:[]}],fields:{id:{},cpu:{}},measures:{cpu_mean:{aggregate:'Avg'}}}},
 types:{AlarmSeverity:{values:{Critical:{names:['Critical','紧急'],wires:[{Int:1}]}}}},relations:{},tools:{},
 items:[{key:'entities/Device',names:['设备'],doc:''},{key:'types/AlarmSeverity#values/Critical',names:['Critical','紧急'],doc:''}]
};
const root=readPoints(graph,{ids:['datasets/device']}).items[0];
assert.equal(root.facts.members,undefined,'Dataset exact read must not dump the discovery index');
assert.equal(root.facts.subjects[0].field,'datasets/device/fields/id');
const discoverOne=(graph:SemanticGraph,args:Record<string,unknown>)=>discoverConcepts(graph,{queries:[args]}).queries[0];
const omitted=discoverOne(graph,{entity:'devcie',member:['cpu']});
assert.equal(omitted.results.length,1);
assert.equal(omitted.results[0].entity,'entities/Device');
assert.deepEqual(omitted.results[0].measures,['datasets/device/measures/cpu_mean']);
assert.deepEqual(omitted.results,discoverOne(graph,{entity:'devcie',member:['cpu'],value:[]}).results);
const combined=discoverOne(graph,{entity:'设备',member:['cpu'],value:['紧急']});
assert.deepEqual(combined.results.map(p=>p.name),['cpu','severity']);
assert.deepEqual(combined.results[0].matched.members,['cpu']);
assert.equal('props' in combined.results[0].matched,false);
assert.equal(combined.results[1].matched.values[0].id,'types/AlarmSeverity/values/Critical');
assert.deepEqual(combined.results[1].matched.values[0].facts.wires,[{Int:1}]);
assert.deepEqual(discoverOne(graph,{entity:'Device',member:[],value:['Critical']}).results.map(p=>p.name),['severity']);
assert.deepEqual(discoverOne(graph,{entity:'Device',member:['count']}).results[0].counters,['datasets/device/measures/device_count']);
assert.equal(discoverOne(graph,{entity:'Ssid',member:[],value:['Critical']}).results.length,0);
assert.deepEqual(discoverOne(graph,{entity:'missing',member:['cpu']}).unmatched.entity,['missing']);
assert.throws(()=>discoverOne(graph,{entity:[],member:['cpu']}),/entity/);
const summary=discoverOne(graph,{entity:'devcie',member:[],value:[]});
assert.deepEqual(summary.datasets,['datasets/device']);
assert.deepEqual(summary.results,[]);
const mixed=discoverConcepts(graph,{queries:[
  {entity:'unmatchable'}, {entity:'Device'}, {entity:'Ssid',member:['cpu','no_such_member']},
]});
assert.deepEqual(mixed.queries[0].datasets,[]);
assert.deepEqual(mixed.queries[1].datasets,['datasets/device']);
assert.equal(mixed.queries[2].results[0].entity,'entities/Ssid');
const summaryText=renderConcepts({}, {data:mixed,contracts:{
  'datasets/device':{dataset:'test::DEVICE',rowType:'test::Device'},
}})[0].text;
assert.match(summaryText,/`test::DEVICE` · Dataset\(test::Device\)/);
assert.match(summaryText,/datasets\/ssid\/measures\/cpu_mean/);
assert.match(summaryText,/未命中项：entity: unmatchable；member: no_such_member/);
assert.doesNotMatch(summaryText,/cpu_raw/);
assert.match(renderConcepts({}, {domain:'demo',data:{queries:[mixed.queries[0]]}})[0].text,/未找到匹配项。\n未命中项：entity: unmatchable\n可用 `dari_kg_info\(\{ids:\["help::demo::DATASETS"\]\}\)` 查看完整目录。/);
assert.throws(()=>discoverOne(graph,{entity:'Device',member:['cpu'],scope:['datasets']}),/accepts/);
assert.throws(()=>discoverOne(graph,{entity:'Device',props:['cpu']}),/accepts/);
assert.throws(()=>discoverOne(graph,{entity:'Device',member:['cpu'],value:null}),/value/);
assert.match(renderConcepts({}, {data:{queries:[combined]}})[0].text,/- measure datasets\/device\/measures\/cpu_mean: /);
const decorated=renderConcepts({}, {
 data:{queries:[combined]},
 contracts:{'datasets/device/measures/cpu_mean':{
  dataset:'test::DEVICE',rowType:'test::Device',symbol:'cpu_mean',type:'Float',
 }},
})[0].text;
assert.match(decorated,/`test::Device::cpu_mean`/);
assert.doesNotMatch(decorated,/可筛选|可分组|可排序/);
const many=structuredClone(graph);
for(let i=0;i<15;i++){
 (many.datasets.device.fields as any)['cpu'+i]={};
 (many.datasets.device.dimensions as any)['cpu'+i]={};
 (many.datasets.device.members as any[]).push(member('cpu'+i,['cpu'+i]));
}
const capped=discoverOne(many,{entity:'Device',member:['cpu']});
assert.equal(capped.results.length,16);
assert.doesNotMatch(renderConcepts({}, {data:{queries:[capped]}})[0].text,/截断/);
console.log('concept discovery: fuzzy entities/properties/values, optional values, counters, Type filtering, complementary matches, scope isolation and bounds passed');
