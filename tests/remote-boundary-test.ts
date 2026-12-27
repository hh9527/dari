import {fixtureProgram} from '../packages/dari-core/src/testing/model.ts';
import {rowFixture} from './surface-fixture.ts';
import assert from 'node:assert/strict';
import {dariHost} from '../packages/dari-model/src/dari-host.ts';
import {DiagnosticFailure} from '../packages/dari-core/src/diagnostics.ts';
import {check,type Type} from '../packages/dari-core/src/compiler.ts';
import {compile,resolve,closeTestModel,testExecutor} from './support.ts';
import {reply,located,type Ast} from './surface-fixture.ts';
import {ModelCheckFailure,type ModelDiagnostic,storage,type ModelPort,type DatasetSymbol,type ResultColumn} from '../packages/dari-core/src/model.ts';
import type {SqlRow} from '../packages/dari-core/src/database.ts';
import {sharedTypes,instantWireCodec} from '../packages/dari-core/src/index.ts';
const scalar=(name:string):Type=>({kind:'scalar',name});
const phase:Type={kind:'nominal',name:'demo::Phase',inner:scalar('Int'),codec:{variants:['Up','Down'],parse(v){if(v!=='Up'&&v!=='Down')throw Error('Invalid Phase');return v;},encode(v){return v==='Up'?10:v==='Down'?20:assert.fail('Invalid Phase');},decode(v){return v===10?'Up':v===20?'Down':assert.fail('Invalid phase wire');}}};
const fields={optional_phase:{kind:'option',inner:phase} as Type,id:scalar('String'),rate:sharedTypes.Ratio,phase,active:scalar('Bool'),clock:{...sharedTypes.Instant,wireStorage:'DateTimeUtc',codec:instantWireCodec('DateTimeUtc')},epoch:{...sharedTypes.Instant,wireStorage:'EpochMillis',codec:instantWireCodec('EpochMillis')},n:{kind:'option',inner:scalar('Int')} as Type};
const dataset:DatasetSymbol={kind:'dataset',id:'device',symbol:'demo::Device',members:Object.fromEntries(Object.entries(fields).map(([name,type])=>[name,{kind:'dimension',id:name,symbol:name,owner:'device',type}]))};
const sample=(id:string,n:number|null=1):SqlRow=>({id,rate:0.12,phase:10,active:1,clock:'2026-11-16T00:00:00.000Z',epoch:1794787200000,n});
function fixture(rows:SqlRow[]){
 const trace={calls:0};
 const model:ModelPort={contractId:'remote-boundary/v1',implementationId:'remote-boundary/impl1',datasets:{'demo::Device':dataset},types:{'demo::Phase':phase},
  compileProgram:fixtureProgram,
  compileSurface(ast,_environment,origins){
   const steps:Ast[]=ast.steps;
   const start=ast.start.args[0];
   if(start.value?.path[0]!==dataset.symbol)throw new ModelCheckFailure([located(ast,origins,ast.start,'Unknown Dataset')]);
   const errors:ModelDiagnostic[]=[];
   function inspect(node:Ast){
    if(node.k==='ref'&&node.path[0]===start.name&&!Object.hasOwn(dataset.members,node.path[1]))
     errors.push(located(ast,origins,node,'Unknown field '+node.path[1]));
    if(node.k==='call'&&['avg','count'].includes(node.name))errors.push(located(ast,origins,node,'Aggregate requires grouping'));
    for(const child of [node.left,node.right,node.value,...node.args??[],...node.fields??[]])if(child?.k)inspect(child);
   }
   for(const step of steps){
    if(!['filter','project','order_by','top','into_opt'].includes(step.name))
     errors.push(located(ast,origins,step,'Unsupported model query operation '+step.name));
    else inspect(step);
   }
   if(errors.length)throw new ModelCheckFailure(errors);
   const projection=steps.find(s=>s.name==='project')?.args[0];
   assert.equal(projection.k,'object');
   const output:Record<string,Type>={};
   for(const {name,value} of projection.fields){
    assert.equal(value.k,'ref');assert.equal(value.path[0],start.name);
    output[name]=dataset.members[value.path[1]].type;
   }
   const maxRows=steps.find(s=>s.name==='top')?.args[0].value;
   const resultKind=steps.at(-1)?.name==='into_opt'?'into_opt':undefined;
   if(resultKind&&(maxRows===undefined||maxRows>1))throw Error('into_opt requires a proven result bound <= 1');
   const columns=Object.entries(output).map(([name,t])=>({name,...storage(t)}));
   return reply(model.contractId,ast,{resultKind,element:{kind:'schema',fields:output},maxRows,container:'table',
    plan:{request:'REMOTE_ONLY',columns,max_rows:maxRows}});
  },
  execute(plan){trace.calls++;const p=plan as {request:string;columns:ResultColumn[];max_rows:number};assert.equal(p.request,'REMOTE_ONLY');return {rows:rows.map(row=>Object.fromEntries(p.columns.map(c=>[c.name,row[c.name]]))),columns:p.columns,max_rows:p.max_rows};}
 };

 model.compileSurface=rowFixture(model.compileSurface!);
 // The production model owns the executable, demand graph and row bounds.
 // Only the remote decoder fixture has the synthetic Phase codec and mixed clocks.
 function run(source:string,port=model){
  const union=source.includes('data rows=');
  const key=union?'rows':source.includes('data src=')?'src':'raw';
  const fixture=check(source,port,{host:dariHost}).bindings.get(key)!;
  const ic=source.replaceAll('demo::DeviceBase','ic::AbstractDevice')
   .replace('ic::AbstractDevice::ALL','ic::ALL_DEVICES').replace('demo::Phase::Up','ic::ResourceDomain::NetworkDevice')
   .replace('a.kind != excluded','a.resource_domain != excluded')
   .replaceAll('demo::Device','ic::NETWORK_DEVICE').replaceAll('demo::Second','ic::SERVER_DEVICE')
   .replace('a.id == "A"','a.name == "A"').replace('b.n == 1','b.name == "B"')
   .replace('id:merged.id','id:merged.name').replace(/:(?:a\.)(?:optional_phase|id|rate|phase|active|clock|epoch|n)\b/g,':a.name');
  const program=compile(ic);
  for(const binding of program.bindings.values())if(binding.kind==='model'&&binding.result){
   assert.equal(binding.result.maxRows,fixture.result!.maxRows);
   assert.deepEqual(Object.keys(binding.result.element.fields!),Object.keys(fixture.result!.element.fields!));
   binding.result={...binding.result,element:fixture.result!.element};
  }
  return resolve(program,{}, {model:{...testExecutor,execute:(_plan:unknown,parameters:unknown[],total?:boolean)=>
   port.execute(fixture.modelPlan,parameters,total)}});
 }

 return {model,trace,run};
}
const remote=(n:number,columns='id:a.id,rate:a.rate,phase:a.phase,active:a.active,clock:a.clock,epoch:a.epoch,n:a.n')=>`data raw=query! {from(demo::Device as a) |> project({${columns}}) |> order_by(asc($.id)) |> top(${n})};`;
const answer=(body:string)=>'answer tree! {Answer ['+body+']};';
{
 const choose=answer('if let Some(row)=raw [UseValue(ref=row.id)] else ["empty"]');
 const ranked=remote(1,'id:a.id').replace('top(1)','top(1) |> into_opt()');
 for(const [population,expected] of [[[],{tag:'None'}],[[sample('A')],{tag:'Some',value:{id:'A'}}]] as const){
  const f=fixture([...population]);

   assert.deepEqual((await f.run(ranked+choose)).values.raw,expected);
   assert.equal(f.trace.calls,1);
   for(const conversion of ['src |> into_opt()', 'into_opt(src)']){
    const table=(count:number)=>remote(count,'id:a.id').replace('data raw','data src')+'data raw='+conversion+';'+choose;
    assert.deepEqual((await f.run(table(1))).values.raw,expected);
    assert.throws(()=>check(table(2),f.model),/proven result bound/);
   }


   for(const invalid of [ranked.replace('top(1)','top(2)'),ranked.replace('top(1) |> ','')]){
    assert.throws(()=>check(invalid+choose,f.model),/into_opt requires a proven result bound <= 1/);
   }
 }
 const f=fixture([sample('A'),sample('B')]);

  await assert.rejects(()=>f.run(ranked+choose),/exceeds published row bound/);
}
{
 const f=fixture([{...sample('A'),vendor:'A'},{...sample('B'),vendor:null}]);

  await assert.rejects(()=>f.run(remote(2,'vendor:a.id').replace('asc($.id)','asc($.vendor)')+answer('Table(data=raw)')),
   /L1:.*\[raw\].*预期数据类型失配.*第 2 行，列 "vendor"[\s\S]*模型预期 String，远端返回 NULL/);
}
{
 const marker='!unmapped:optional_phase';
 const row={...sample(marker),status:marker};
 const f=fixture([{...sample('A'),status:10},row]);
 const source=remote(2,'id:a.id,status:a.optional_phase')+answer('Table(data=raw)');
 await assert.rejects(()=>f.run(source),(error:Error)=>{
  assert.match(error.message,/\[raw\].*未映射的枚举值.*第 2 行，列 "status"/u);
  assert.match(error.message,/Option\(demo::Phase\).*修正数据或模型后再提交/su);
  assert.doesNotMatch(error.message,/!unmapped:/u);
  const [diagnostic]=Reflect.get(error,'diagnostics');
  assert.equal(diagnostic.code,'remote-result-unmapped-enum');
  assert.equal(diagnostic.asset,'raw');
  assert.equal(diagnostic.stage,'runtime');
  assert.doesNotMatch(JSON.stringify(diagnostic),/!unmapped:|optional_phase/);
  assert.equal(error.cause,undefined);
  return true;
 });
 const plain=await f.run(remote(2,'id:a.id')+answer('Table(data=raw)'));
 assert.deepEqual(plain.values.raw,[{id:'A'},{id:marker}]);
 for(const status of [99,'Unknown','!unmapped:','!unmapped:bad:extra']){
  await assert.rejects(()=>fixture([{...row,status}]).run(source),/预期数据类型失配/u);
 }
 const required=remote(1,'id:a.id,phase:a.phase')+answer('Table(data=raw)');
 await assert.rejects(()=>fixture([{...row,phase:marker}]).run(required),/未映射的枚举值.*第 1 行，列 "phase"/u);
 await assert.rejects(()=>fixture([{...row,phase:null}]).run(required),/预期数据类型失配.*第 1 行，列 "phase"/u);
 const missing=fixture([{...row,status:null}]);
 assert.deepEqual((await missing.run(source)).values.raw,[{id:marker,status:null}]);
}
{
 const f=fixture([sample('Z',null),sample('A'),sample('M')]);

  const direct=await f.run(remote(3)+answer('Table(data=raw)'));assert.equal(f.trace.calls,1);assert.deepEqual(direct.values.raw[0],{id:'Z',rate:0.12,phase:'Up',active:true,clock:Date.parse('2026-11-16T00:00:00.000Z'),epoch:1794787200000,n:null});
  const before=f.trace.calls;await f.run(remote(100)+answer('"unused"'));assert.equal(f.trace.calls,before);
}
{
 const f=fixture(Array.from({length:100},(_,i)=>sample(String(i))));
  assert.throws(()=>check(remote(101)+answer('"unused"'),f.model),/100|bound/);
  const full=remote(100,'id:a.id')+answer('Table(data=raw)');
  assert.equal((await f.run(full)).values.raw.length,100);
  assert.equal(check(remote(50)+answer('Table(data=raw)'),f.model).bindings.get('raw')?.result?.maxRows,50);
}
{
 const f=fixture([sample('a')]);
  const source=remote(1)+answer('Table(data=raw)');
  const invalid={...f.model,async execute(...args:Parameters<typeof f.model.execute>){
   const result=await f.model.execute(...args);result.rows[0].epoch='wrong';return result;
  }};
  await assert.rejects(()=>f.run(source,invalid),/Instant/);
  const single=remote(1,'id:a.id').replace('top(1)','top(1) |> into_opt()')+answer('if let Some(row)=raw [UseValue(ref=row.id)] else ["empty"]');assert.match((await f.run(single)).answer,/a/);
}
{
 const f=fixture([sample('a')]);
  const unsupported=remote(3,'id:a.id').replace('top(3)','top(3) |> unavailable($.id != "x")')+answer('Table(data=raw)');
  assert.throws(()=>check(unsupported,f.model),(error:Error)=>{
   assert.match(error.message,/Unsupported model query operation unavailable/);
   assert.match(error.message,new RegExp('L1:'+ (unsupported.indexOf('unavailable(')+1) + ' '));
   assert.doesNotMatch(error.message,/bound|@block\//);
   return true;
  });
}
console.log('Remote boundary: opaque non-SQL execution, lazy acquisition, ordering, codecs, empty results and unified 100-row bound passed');

{
 const f=fixture([sample('A'),sample('B')]);

  const target='demo::DeviceBase';
  const all=target+'::ALL';
  const peer={...dataset,id:'second',symbol:'demo::Second',members:{n:{...dataset.members.n,owner:'second'}}};
  f.model.datasets={...f.model.datasets,[peer.symbol]:peer};
  f.model.castTargets=new Map([[target,{sources:[dataset.symbol,peer.symbol],
   dimensions:[{name:'id',type_name:'String'},{name:'kind',type_name:'demo::Phase'}],measures:[]}]]);
  f.model.abstractDatasetUnions=new Map([['demo::ALL',{id:'demo::ALL',all,rowType:target,names:[],
   datasets:[dataset.id,peer.id],members:[dataset,peer].map((node,i)=>({dataset:node.id,fields:[['id','id'],['kind','']],constants:[['kind',i?'demo::Phase::Down':'demo::Phase::Up']]}))}]]);
  const element:Type={kind:'schema',fields:{id:scalar('String')}};
  const union=f.model.abstractDatasetUnions.get('demo::ALL')!;
  f.model.compileSurface=(ast,environment)=>{
   const [row,selection]=ast.start.args;
   assert.equal(row.k,'ref');
   if(row.path[0]!==union.rowType)throw Error('No Dataset member contract for '+row.path[0]);
   assert.equal(selection.k,'bind');
   const traits:Ast[]=row.traits;
   if(new Set(traits.map(t=>t.path[0])).size!==traits.length)throw Error('Duplicate union constraint');
   const members=selection.value;
   if(ast.start.name==='from_union!'){
    if(members.k==='ref')assert.equal(members.path[0],union.all);
    else {
     if(!members.items.length)throw Error('Expected nonempty static Dataset list');
     assert.deepEqual(members.items.map((m:Ast)=>f.model.datasets[m.path[0]].id),union.datasets);
    }
   }else{
    assert.equal(ast.start.name,'union_all!');
    assert.equal(members.items.length,2);
    for(const [index,branch] of members.items.entries()){
     const binding=branch.start.args[0];
     const source=f.model.datasets[binding.value.path[0]];
     assert.equal(source.id,union.datasets[index]);
     assert.deepEqual(branch.steps.map((s:Ast)=>s.name),['filter']);
     const [pred]=branch.steps[0].args;
     assert.equal(pred.k,'binary');assert.equal(pred.op,'==');
     assert.deepEqual(pred.left.path,[binding.name,index===0?'id':'n']);
     assert.equal(pred.right.value,index===0?'A':1);
    }
   }
   const projected=ast.steps.at(-3);
   assert.equal(projected.name,'project');
   assert.deepEqual(projected.args[0].fields.map((f:Ast)=>[f.name,f.value.path]),[['id',[selection.name,'id']]]);
   assert.equal(ast.steps.at(-2).name,'order_by');
   assert.equal(ast.steps.at(-1).name,'top');
   const maxRows=ast.steps.at(-1).args[0].value;
   assert.equal(maxRows,2);
   const result=reply(f.model.contractId,ast,{element,container:'table',maxRows,
    plan:{request:'REMOTE_ONLY',columns:[{name:'id',...storage(element.fields!.id)}],max_rows:maxRows}});
   if(environment.length){
    const [filter]=ast.steps;
    assert.equal(filter.name,'filter');
    assert.deepEqual(filter.args[0].left.path,[selection.name,'kind']);
    assert.equal(filter.args[0].op,'!=');
    const [name]=filter.args[0].right.path;
    assert.equal(name,environment[0].name);
    result.dependencies=[name];result.parameters=[{name,logical:environment[0].logical}];
   }
   return result;
  };
  const source=(members:string,type=target)=>`data rows=query! {
   from_union!(${type}, ${members} as a)
    |> project({id:a.id})
    |> order_by(asc($.id)) |> top(2)
  };`+answer('Table(data=rows)');
  assert.deepEqual((await f.run(source(all))).values.rows,[{id:'A'},{id:'B'}]);
  assert.deepEqual((await f.run(source('[demo::Device,demo::Second]'))).values.rows,[{id:'A'},{id:'B'}]);
  assert.equal(f.trace.calls,2);

  assert.throws(()=>check(source(all,'demo::Missing'),f.model),/No Dataset member contract/);
  assert.throws(()=>check(source('[]'),f.model),/nonempty static Dataset list/);
  const members=f.model.abstractDatasetUnions.get('demo::ALL')!.members!;
  members[0].traits=[['demo::WithParts','parts']];
  members[1].traits=[['demo::WithSensors','sensors']];
  check(source(all,target+' + ?demo::Typo'),{...f.model,compileSurface(ast,environment,origins){
   assert.deepEqual(ast.start.args[0].traits.map((t:Ast)=>[t.path[0],t.optional]),[['demo::Typo',true]]);
   return f.model.compileSurface!(ast,environment,origins);
  }});
  assert.throws(()=>check(source(all,target+' + demo::WithParts + ?demo::WithParts'),f.model),/Duplicate union constraint/);
  const dynamic='data excluded=demo::Phase::Up;'+source(all).replace('|> project','|> filter(a.kind != excluded) |> project');
  assert.deepEqual((await f.run(dynamic)).values.rows,[{id:'A'},{id:'B'}]);
  const filtered=`data rows=query! {
   union_all!(demo::DeviceBase, [from(demo::Device as a) |> filter(a.id == "A"), from(demo::Second as b) |> filter(b.n == 1)] as merged)
    |> project({id:merged.id})
    |> order_by(asc($.id)) |> top(2)
  };`+answer('Table(data=rows)');
  assert.deepEqual((await f.run(filtered)).values.rows,[{id:'A'},{id:'B'}]);
  assert.throws(()=>check(`data rows=query_remote! {from(demo::Device as a) |> filter(a.id == "A") |> project({id:a.id})};`+answer('Table(data=rows)'),f.model),/query_remote! has been renamed to query!/);
  assert.throws(()=>check(`data rows=query! {from(demo::Device as a) |> filter(a.id == "A") |> union_all(from(demo::Second)) |> project({id:$.id})};`+answer('Table(data=rows)'),f.model),/Remote union_all requires an explicit row type|union_all/);
  assert.throws(()=>check(`data rows=query! {from(demo::Device as a) |> filter(a.id == "A") |> cast_as!(demo::DeviceBase)};`+answer('Table(data=rows)'),f.model),/Unknown macro cast_as/);
  f.model.castTargets.get(target)!.sources=[dataset.symbol];
  check(filtered,f.model); // The model sees both requested branches despite stale editor metadata.

}

{
 const {model}=fixture([]);
 function locations(body:string,expressions:string[]){
  const source=`data raw=query! {${body}};`+answer('Table(data=raw)');
  assert.throws(()=>check(source,model),(error:unknown)=>{
   assert(error instanceof DiagnosticFailure);
   assert.deepEqual(error.diagnostics.map(item=>item.at),expressions.map(expr=>source.indexOf(expr)));
   return true;
  });
 }
 locations(`from(demo::Device as a)
  |> filter(a.bad_filter == 1) |> project({id:a.bad_field})`,['a.bad_filter','a.bad_field']);
 {
  const two=`data r1=query! {from(demo::Invalid as i) |> project({id:i.id})};\n`+
   `data r2=query! {from(demo::Unknown as u) |> project({id:u.id})};`+answer('Table(data=r1)');
  assert.throws(()=>check(two,model),(error:unknown)=>{
   assert(error instanceof DiagnosticFailure);
   assert.deepEqual(error.diagnostics.map(item=>item.at),[two.indexOf('from(demo::Invalid as i)'),two.indexOf('from(demo::Unknown as u)')]);
   return true;
  });
 }
 locations(`from(demo::Missing as m)
  |> connect(m->ignored as child)`,['from(demo::Missing as m)']);
 locations(`from(demo::Device as a) |> project({id:a.id})
  |> order_by(asc($.id)) |> top(3) |> project({x:count(),y:avg($.id)})`,['count()','avg($.id)']);
}

{
 const f=fixture([]);
 const element:Type={kind:'schema',fields:{score:scalar('Int')}};
 f.model.compileSurface=ast=>{
  const steps:Ast[]=ast.steps;
  assert.equal(ast.start.name,'from');
  assert.deepEqual(steps.map(step=>step.name),['project','order_by','top','project','project']);
  assert.equal(steps[2].args[0].value,2);
  const [increment]=steps[3].args[0].fields;
  assert.equal(increment.name,'incremented');assert.equal(increment.value.k,'binary');
  assert.deepEqual(increment.value.left.path,['n']);assert.equal(increment.value.right.value,1);
  assert.deepEqual(steps[4].args[0].fields[0].value.path,['incremented']);
  return reply(f.model.contractId,ast,{element,maxRows:steps[2].args[0].value,container:'table',plan:{}});
 };
 const source=`data result=query! {
  from(demo::Device as a)
   |> project({id:a.id,n:a.n})
   |> order_by(asc($.id)) |> top(2)
   |> project({incremented:$.n+1})
   |> project({score:$.incremented})
 };`+answer('Table(data=result)');
 assert.equal(check(source,f.model).bindings.get('result')?.result?.maxRows,2);
}

// The scan ends at take. Both dependent projections share one projected stage.
import {fileURLToPath} from 'node:url';
import {openModel} from './legacy-model.ts';
const bridge=await openModel(process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url)),'Sqlite');
try{
 bridge.startProofs();
 const result=check(`data result=query! {from(ic::CURRENT_ALARM as a)
  |> project({id:a.alarm_sequence_number,n:a.alarm_sequence_number})
  |> order_by(asc($.id)) |> top(2)
  |> project({incremented:$.n+1}) |> project({score:$.incremented})
 };answer tree! {Answer []};`,bridge.model);
 assert.equal(result.bindings.get('result')?.result?.maxRows,2);
 const proofs=bridge.proofs().resolutions.filter(([key])=>JSON.parse(key)[0]==='compile_program');
 assert.equal(proofs.length,1);
 const {intent,plan}=JSON.parse(JSON.stringify(proofs[0][1])).queries[0].result;
 assert.equal(intent.source.kind,'regroup');
 assert.equal(intent.source.inputs.length,1);
 const [inner]=intent.source.inputs;
 assert.equal(inner.source.kind,'scan');
 assert.deepEqual(inner.steps.map((s:Ast)=>s.kind),['project','order_by','take']);
 assert.deepEqual(inner.steps[1].body.terms,[{direction:'Asc',value:{kind:'output',name:'id'}}]);
 assert.equal(inner.steps[2].body.count,2);
 assert.deepEqual(intent.steps.map((s:Ast)=>s.kind),['project','project']);
 const [compute,rename]=intent.steps;
 assert.notEqual(compute.id,rename.id);
 assert.deepEqual(plan.receipt.consumedStepIds,[compute.id,rename.id]);
 assert.equal(plan.max_rows,2);
 assert.equal(compute.body.fields.length,1);
 const [inc]=compute.body.fields;
 assert.equal(inc.name,'incremented');
 assert.equal(inc.value.kind,'binary');
 assert.equal(inc.value.op,'+');
 assert.deepEqual(inc.value.left,{kind:'output',name:'n'});
 assert.equal(inc.value.right.kind,'parameter');
 assert.equal(inc.value.right.input_type,'Int');
 assert.equal(inc.value.right.index,0);
 assert.deepEqual(rename.body.fields,[{name:'score',value:{kind:'output',name:'incremented'}}]);
}finally{bridge.close();}

await closeTestModel();
