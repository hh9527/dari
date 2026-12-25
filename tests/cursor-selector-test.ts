import {reply,type Ast} from './surface-fixture.ts';
import type {DatasetSymbol,Type} from '../packages/dari-core/src/index.ts';
import assert from 'node:assert/strict';
import {check} from '../packages/dari-core/src/compiler.ts';
import {type ModelCheckPort} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

const {model: baseModel} = createFixtureModel();
const baseDataset = baseModel.datasets['demo::DeviceKpi'];

const dataset = {
 ...baseDataset,
 identityKeys: ['device_id'],
 grainKeys: ['device_id'],
 members: {
  ...baseDataset.members,
  opt_tag: {
   kind: 'dimension' as const, id: 'opt_tag', symbol: 'opt_tag', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'String'}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne', 'Contains'], orderable: true}
  }
 }
};

const queries: Ast[] = [];

const peerDataset = {
 ...dataset,
 id: 'demo::DeviceInfo',
 symbol: 'demo::DeviceInfo',
 members: Object.fromEntries(Object.entries(dataset.members).map(([k, m]) => [k, {...m, owner: 'demo::DeviceInfo'}])),
};

const cursorModel: ModelCheckPort = {
 ...baseModel,
 queryInputs:([{candidates}])=>{assert.deepEqual(candidates,[{name:'rhs',terminal:'project'}]);return [[['rhs'],[]]];},
 datasets: {'demo::DeviceKpi': dataset, 'demo::DeviceInfo': peerDataset},
 relations: {
  'demo::ReqPeer': {
   kind: 'relation', id: 'req_peer', symbol: 'demo::ReqPeer', from: dataset.id, to: peerDataset.id,
   fromCardinality: 'One', toCardinality: 'One', fromRole: 'req_peer', toRole: 'kpi_source'
  }
 },
 compileSurface(ast) {
  queries.push(ast);
  type Fields=Record<string,Type>;
  const schema=(ds:DatasetSymbol):Fields=>Object.fromEntries(Object.entries(ds.members).map(([k,m])=>[k,m.type]));
  function project(query:Ast):Fields {
   const root=query.start.args[0];
   assert.equal((root.value??root).path[0],dataset.symbol);
   const initial=schema(dataset);
   let cursor=initial;
   const related=new Map<string,Fields>((query.relations??[]).map((r:Ast)=>[r.name,project(r.ast)]));
   function read(expr:Ast, input=cursor):Type {
    if(expr.k==='projection')return input[expr.path[0]]??assert.fail('Unknown cursor field '+expr.path[0]);
    if(expr.k==='ref'){
     const [alias,key]=expr.path;
     return (alias===root.name?initial:related.get(alias))?.[key]??assert.fail('Unknown reference '+expr.path);
    }
    if(expr.k==='literal')return {kind:'scalar',name:expr.literal};
    if(expr.k==='binary'){
     read(expr.left,input);read(expr.right,input);
     return {kind:'scalar',name:'Bool'};
    }
    assert.equal(expr.k,'call');
    const args=expr.args.map((arg:Ast)=>read(arg,input));
    switch(expr.name){
     case 'exists':assert.deepEqual(args[0],args[1]);return {kind:'scalar',name:'Bool'};
     case 'count_if':assert.equal(args[0].name,'Bool');return {kind:'scalar',name:'Int'};
     case 'count':return {kind:'scalar',name:'Int'};
     case 'avg':assert.equal(args[0].inner?.name,'Float');return args[0].inner;
     case 'asc':case 'desc':return args[0];
     default:assert.fail('Unexpected call '+expr.name);
    }
   }
   let keys:Fields={};
   for(const step of query.steps){
    const [arg]=step.args;
    switch(step.name){
     case 'filter':assert.equal(read(arg).name,'Bool');break;
     case 'group_by':keys=arg.k==='object'?Object.fromEntries(arg.fields.map((f:Ast)=>[f.name,read(f.value)])):{[arg.path[0]]:read(arg)};break;
     case 'project':cursor=Object.fromEntries(arg.fields.map((f:Ast)=>[f.name,read(f.value,{...cursor,...keys})]));break;
     case 'order_by':for(const term of step.args)read(term);break;
     case 'connect':
      if(arg.k==='bind'){
       assert.equal(arg.value.role,'req_peer');assert.equal(arg.value.base.path[0],root.name);
       cursor=schema(peerDataset);
      }else{
       assert.equal(arg.name,'deny_none');
       cursor=related.get(arg.args[0].path[0])??assert.fail('Missing relation');
      }
      break;
     case 'top':break;
     default:assert.fail('Unexpected operation '+step.name);
    }
   }
   return cursor;
  }
  const top=ast.steps.at(-1);
  assert.equal(top.name,'top');
  return reply(baseModel.contractId,ast,{container:'table',element:{kind:'schema',fields:project(ast)},maxRows:top.args[0].value,plan:null});
 }
};

function compile(source: string) {
 queries.length = 0;
 return check(source, cursorModel);
}

// 1. Single-pipeline scan -> filter($.col) -> project({.. $.col}) -> order_by(asc($.col)) -> top(5)
const scanProg = compile(`
data res = query! {
 from(demo::DeviceKpi)
  |> filter($.opt_tag == "x")
  |> project({id: $.device_id, name: $.name})
  |> order_by(asc($.name), asc($.id))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(scanProg.warnings, []);
assert.equal(queries[0].start.name, 'from');
assert.deepEqual(queries[0].steps.map((s:Ast) => s.name), ['filter', 'project', 'order_by', 'top']);

// 2. Shorthand group_by($.name) + project({name: $.name, n: count(), hi: count_if($.opt_tag == "x")}) + filter + order_by($.n)
const grpProg = compile(`
data res = query! {
 from(demo::DeviceKpi)
  |> group_by($.name)
  |> project({name: $.name, n: count(), hi: count_if($.opt_tag == "x")})
  |> filter($.n > 0)
  |> order_by(desc($.n), asc($.name))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(grpProg.warnings, []);
assert.equal(grpProg.bindings.get('res')?.type?.inner?.fields?.hi?.name, 'Int');

// 3. Explicit group_by({k: $.device_id}) + measure avg($.cpu_usage) inside the same pipeline
const avgProg = compile(`
data res = query! {
 from(demo::DeviceKpi)
  |> group_by({k: $.device_id})
  |> project({k: $.k, peak: avg($.cpu_usage)})
  |> order_by(desc($.peak), asc($.k))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(avgProg.warnings, []);
assert.equal(avgProg.bindings.get('res')?.type?.inner?.fields?.peak?.name, 'Float');

// 4. Row lineage survives project({id: $.device_id}) into top-level data rhs for exists($.device_id, rhs.id) and connect(rhs)
const joinProg = compile(`
data rhs = query! {
 from(demo::DeviceKpi)
  |> filter($.opt_tag == "hit")
  |> project({id: $.device_id})
};
data res = query! {
 from(demo::DeviceKpi)
  |> filter(exists($.device_id, rhs.id))
  |> connect(deny_none(rhs))
  |> project({id: $.id})
  |> order_by(asc($.id))
  |> top(5)
};
answer tree! { Answer [Table(data = res)] };
`);
assert.deepEqual(joinProg.warnings, []);
assert.deepEqual(joinProg.bindings.get('res')!.type.inner!.fields!.id,baseDataset.members.device_id.type);

// 5. Connect cursor advances to peer for $.member while keeping explicit left binding usable
const peerProg = compile(`
data res = query! {
 from(demo::DeviceKpi as a)
   |> connect(a->req_peer as p)
   |> filter($.opt_tag == "ok")
   |> project({id: a.device_id, pname: $.name})
   |> order_by(asc($.pname), asc($.id))
   |> top(5)
};
answer tree! { Answer [] };
`);
assert.deepEqual(peerProg.warnings, []);
assert.deepEqual(peerProg.bindings.get('res')!.type.inner!.fields,{id:baseDataset.members.device_id.type,pname:peerDataset.members.name.type});

// 6. Local expressions outside query! still reject $.col
assert.throws(() => compile(`
data bad = $.name;
answer tree! { Answer [] };
`), /\$\.field requires an input row context/);

console.log('Cursor $.col selector across query! pipelines passed');
