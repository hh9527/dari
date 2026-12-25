import {relationFixture} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {check,type Type} from '../packages/dari-core/src/compiler.ts';
import {reply,located,type Ast} from './surface-fixture.ts';
import {type ModelDiagnostic,type DatasetSymbol,type ModelCheckPort} from '../packages/dari-core/src/model.ts';
import {createFixtureModel} from '../packages/dari-core/src/testing/model.ts';

import {fileURLToPath} from 'node:url';
import {openModel} from '../packages/dari-model/src/telora-model.ts';
const bridge=await openModel(process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url)),'Sqlite');
try{
const {model: baseModel} = createFixtureModel();
const baseDataset = baseModel.datasets['demo::DeviceKpi'];

const statusCodec={variants:['Up','Down'],parse:status,encode:status,decode:status};
function status(value:unknown){assert(value==='Up'||value==='Down');return value;}
const dataset:DatasetSymbol = {
 ...baseDataset,
 identityKeys: ['device_id'],
 grainKeys: ['device_id'],
 members: {
  ...baseDataset.members,
  opt_tag: {
   kind: 'dimension' as const, id: 'opt_tag', symbol: 'opt_tag', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'String'}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne', 'Contains', 'NotContains', 'StartsWith', 'EndsWith'], orderable: true}
  },
  opt_flag: {
   kind: 'dimension' as const, id: 'opt_flag', symbol: 'opt_flag', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'Bool'}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: false}
  },
  ipv4: {
   kind: 'dimension' as const, id: 'ipv4', symbol: 'ipv4', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'scalar' as const, name: 'String'}},
   capabilities: {projectable: true, groupable: true, filters: ['Subnet'], orderable: false}
  },
  status: {
   kind: 'dimension' as const, id: 'status', symbol: 'status', owner: baseDataset.id,
   type: {kind: 'option' as const, inner: {kind: 'nominal' as const, name: 'demo::Status', displayName: 'demo::Status', inner: {kind: 'scalar' as const, name: 'String'}, codec:statusCodec}},
   capabilities: {projectable: true, groupable: true, filters: ['Eq', 'Ne'], orderable: false}
  }
 }
};

const captured:Ast[]=[];

const permissiveModel: ModelCheckPort = {
 ...baseModel,
 compileProgram:relationFixture('rhs'),
 types: {
  ...baseModel.types,
  'demo::Status': {kind: 'nominal', name: 'demo::Status', displayName: 'demo::Status', inner: {kind: 'scalar', name: 'String'}, codec:statusCodec}
 },
 datasets: {'demo::DeviceKpi': dataset},
 relations: {
  'demo::OptPeer': {
   kind: 'relation', id: 'opt_peer', symbol: 'demo::OptPeer', from: dataset.id, to: dataset.id,
   fromCardinality: 'Optional', toCardinality: 'Many0', fromRole: 'opt_peer', toRole: 'opt_source'
  },
  'demo::ReqPeer': {
   kind: 'relation', id: 'req_peer', symbol: 'demo::ReqPeer', from: dataset.id, to: dataset.id,
   fromCardinality: 'One', toCardinality: 'One', fromRole: 'req_peer', toRole: 'req_source'
  }
 },
 compileSurface(ast,_environment,origins) {
  captured.push(ast);
  const warnings:ModelDiagnostic[]=[];
  const optionalRows=new Set<string>();
  function nullable(node:Ast):boolean {
   if(node.k==='ref'&&node.path.length===2){
    const [alias,key]=node.path;
    return optionalRows.has(alias)||dataset.members[key]?.type.kind==='option';
   }
   if(node.k==='binary')return nullable(node.left)||nullable(node.right);
   if(node.k==='unary')return nullable(node.value);
   if(node.k==='call'&&!['exists','is_some','is_none','allow_none','deny_none','unwrap_or'].includes(node.name))
    return node.args.some(nullable);
   return false;
  }
  function inspect(node:Ast){
   if(node.k==='call'&&['allow_none','deny_none','unwrap_or'].includes(node.name))return;
   const negative=node.k==='binary'&&['!=','not_in'].includes(node.op)||node.k==='unary'&&node.op==='!'||
    node.k==='call'&&['not_contains','not_in_subnet'].includes(node.name);
   if(negative&&nullable(node))warnings.push(located(ast,origins,node,'Negation on an optional operand','nullable-negation-predicate'));
   for(const child of [node.left,node.right,node.value,...node.args??[],...node.fields??[]])if(child?.k)inspect(child);
  }
  for(const step of ast.steps){
   if(step.name!=='connect'){inspect(step);continue;}
   const [binding]=step.args;
   const raw=binding.k==='bind'?binding.value:binding;
   const policy=raw.k==='call'?raw.name:undefined;
   const target=policy?raw.args[0]:raw;
   let mayMiss:boolean;
   if(target.k==='nav'){
    const relation=Object.values(permissiveModel.relations!).find(r=>r.fromRole===target.role);
    assert(relation);
    mayMiss=optionalRows.has(target.base.path[0])||['Optional','Many0'].includes(relation.toCardinality);
   }else{
    assert(ast.relations.some((r:Ast)=>r.name===target.path[0]));
    mayMiss=true;
   }
   if(policy==='allow_none')optionalRows.add(binding.name);
   if(!policy&&mayMiss)warnings.push(located(ast,origins,step,'Implicit connection may discard unmatched rows','optional-connect'));
  }
  const fields:Record<string,Type>={};
  const projection=ast.steps.find((step:Ast)=>step.name==='project');
  for(const {name,value} of projection.args[0].fields){
   const member=dataset.members[value.path?.at(-1)];
   fields[name]=member?.type??{kind:'scalar',name:value.name==='count_if'||value.name==='case_when'?'Int':'String'};
  }
  const maxRows=ast.steps.find((s:Ast)=>s.name==='top')?.args[0].value;
  return {...reply(baseModel.contractId,ast,{element:{kind:'schema',fields},container:'table',maxRows,plan:null}),warnings};
 }
};

function compile(body: string, decl = '') {
 captured.length = 0;
 return check(`${decl}\ndata res = query! {\n${body}\n};\nanswer tree! { Answer [] };`, permissiveModel);
}

// 1. Bare positive nullable predicates emit 0 warnings.
assert.deepEqual(compile(`
 from(demo::DeviceKpi as a)
  |> filter(a.opt_tag == "x" && a.opt_flag)
  |> project({id: a.device_id})
  |> order_by(asc($.id)) |> top(5)
`).warnings, []);

assert.deepEqual(compile(`
 from(demo::DeviceKpi as a)
  |> filter(contains(a.opt_tag, "x") || a.status in [demo::Status::Up])
  |> project({id: a.device_id})
  |> order_by(asc($.id)) |> top(5)
`).warnings, []);

// 2. Non-nullable negation + is_some/exists negations emit 0 warnings.
assert.deepEqual(compile(`
 from(demo::DeviceKpi as a)
  |> filter(a.device_id != demo::DeviceId("self") && !is_some(a.opt_tag) && !exists(a->req_peer as b, b.opt_tag == "ok"))
  |> project({id: a.device_id})
  |> order_by(asc($.id)) |> top(5)
`).warnings, []);

// 3. Bare negated nullable predicates emit 'nullable-negation-predicate' warning across filter, exists, count_if, case_when.
for (const [label, body, expectedExpr] of [
 ['!=', `from(demo::DeviceKpi as a) |> filter(a.opt_tag != "x") |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, 'a.opt_tag != "x"'],
 ['mapped Ne', `from(demo::DeviceKpi as a) |> filter(a.status != demo::Status::Down) |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, 'a.status != demo::Status::Down'],
 ['!', `from(demo::DeviceKpi as a) |> filter(!(a.opt_tag == "x")) |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, '!(a.opt_tag == "x")'],
 ['not_contains', `from(demo::DeviceKpi as a) |> filter(not_contains(a.opt_tag, "x")) |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, 'not_contains(a.opt_tag, "x")'],
 ['not_in_subnet', `from(demo::DeviceKpi as a) |> filter(not_in_subnet(a.ipv4, "10.0.0.0/8")) |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, 'not_in_subnet(a.ipv4, "10.0.0.0/8")'],
 ['not_in', `from(demo::DeviceKpi as a) |> filter(a.status not_in [demo::Status::Down]) |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, 'a.status not_in [demo::Status::Down]'],
 ['exists', `from(demo::DeviceKpi as a) |> filter(exists(a->req_peer as b, b.opt_tag != "x")) |> project({id: a.device_id}) |> order_by(asc($.id)) |> top(5)`, 'b.opt_tag != "x"'],
 ['count_if', `from(demo::DeviceKpi as a) |> group_by({k: a.device_id}) |> project({k: $.k, n: count_if(a.opt_tag != "x")}) |> order_by(asc($.k)) |> top(5)`, 'a.opt_tag != "x"'],
 ['case_when', `from(demo::DeviceKpi as a) |> project({id: a.device_id, c: case_when(a.opt_tag != "x", 1, 0)}) |> order_by(asc($.id)) |> top(5)`, 'a.opt_tag != "x"'],
] as const) {
 const prog = compile(body);
 assert.equal(prog.warnings.length, 1, `${label}: expected 1 warning, got ${JSON.stringify(prog.warnings)}`);
 assert.equal(prog.warnings[0].code, 'nullable-negation-predicate', label);
 assert.equal(prog.warnings[0].expression, expectedExpr, label);
}

// 4. Explicit deny_none / allow_none / unwrap_or silences the warning.
assert.deepEqual(compile(`
 from(demo::DeviceKpi as a)
  |> filter(deny_none(a.opt_tag != "x") && allow_none(!(a.status == demo::Status::Down)) && ((a.opt_flag != True) |> unwrap_or(False)))
  |> project({id: a.device_id})
  |> order_by(asc($.id)) |> top(5)
`).warnings, []);

// 5. Bare connect defaults to inner_join (required: true), warns only on Optional/Many0/optional-anchor/derived peers.
const optConnect = compile(`
 from(demo::DeviceKpi as a)
  |> connect(a->opt_peer as b)
  |> filter(b.device_id != demo::DeviceId("x"))
  |> project({id: a.device_id})
  |> order_by(asc($.id)) |> top(5)
`);
assert.equal(optConnect.warnings.length, 1);
assert.equal(optConnect.warnings[0].code, 'optional-connect');
assert.equal(captured.length,1);
const connectStep=captured[0].steps.find((s:Ast)=>s.name==='connect');
assert.equal(connectStep.args[0].value.k,'nav');
assert.equal(connectStep.args[0].value.role,'opt_peer');
assert.equal(connectStep.args[0].value.required,undefined);
assert.equal(optConnect.warnings[0].expression,'connect(a->opt_peer as b)');

// Explicit deny_none / allow_none on OptPeer silences optional-connect; One/One relation emits 0 warnings.
for (const edge of ['deny_none(a->opt_peer) as b', 'allow_none(a->opt_peer) as b', 'a->req_peer as b']) {
 const p = compile(`
  from(demo::DeviceKpi as a)
   |> connect(${edge})
   |> project({id: a.device_id})
   |> order_by(asc($.id)) |> top(5)
 `);
 assert.deepEqual(p.warnings, [], `expected 0 warnings for connect(${edge})`);
}

// After allow_none connect, a.member or b.member negation IS nullable and emits nullable-negation-predicate!
const afterAllow = compile(`
 from(demo::DeviceKpi as a)
  |> connect(allow_none(a->opt_peer) as b)
  |> filter(b.device_id != demo::DeviceId("x"))
  |> project({id: a.device_id})
  |> order_by(asc($.id)) |> top(5)
`);
assert.equal(afterAllow.warnings.length, 1);
assert.equal(afterAllow.warnings[0].code, 'nullable-negation-predicate');

// Projected connect(right) defaults to inner_join and emits optional-connect warning; deny_none(right) emits 0 warnings.
const projBare = check(`
 data rhs = query! {
  from(demo::DeviceKpi as b)
   |> project({id: b.device_id, tag: b.opt_tag})
 };
 data res = query! {
  from(demo::DeviceKpi as a)
   |> connect(rhs)
   |> project({id: a.device_id, tag: rhs.tag})
   |> order_by(asc($.id)) |> top(5)
 };
 answer tree! { Answer [] };
`, permissiveModel);
assert.equal(projBare.warnings.length, 1);
assert.equal(projBare.warnings[0].code, 'optional-connect');

const projExplicit = check(`
 data rhs = query! {
  from(demo::DeviceKpi as b)
   |> project({id: b.device_id, tag: b.opt_tag})
 };
 data res = query! {
  from(demo::DeviceKpi as a)
   |> connect(deny_none(rhs))
   |> project({id: a.device_id, tag: rhs.tag})
   |> order_by(asc($.id)) |> top(5)
 };
 answer tree! { Answer [] };
`, permissiveModel);
assert.deepEqual(projExplicit.warnings, []);

// 6. Local tree! `if` condition still strictly rejects Option(Bool).
assert.throws(() => check(`
 data req: Schema({flag: Option(Bool)}) = input();
 answer tree! { Answer [if req.flag ["yes"] else ["no"]] };
`, permissiveModel), /Predicate requires Bool; got Option\(Bool\)/);

console.log('Nullable predicate and optional connect Clippy warning tests passed');

// Verify the implicit connection policy through the executable IC plan.
 bridge.startProofs();
 const program=check(`data rows=query! {from(ic::NETWORK_DEVICE as a)
  |> connect(a->slots as b) |> project({id:a.id}) |> order_by(asc($.id)) |> top(5)
 };answer tree! {Answer []};`,bridge.model);
 const proofs=bridge.proofs().resolutions.filter(([key])=>JSON.parse(key)[0]==='compile_program');
 assert.equal(proofs.length,1);
 const {intent}=JSON.parse(JSON.stringify(proofs[0][1])).queries[0].result;
 const [connection]=intent.steps;
 assert.equal(connection.kind,'connect_default');
 assert.equal(connection.body.edge.required,null);
 assert.equal(connection.body.edge.allow_missing,null);
 assert.match(bridge.bind(program.bindings.get('rows')!.modelPlan,[]).sql,/INNER JOIN/i);
}finally{bridge.close();}
