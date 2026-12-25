import {checkDisplay} from '../../lab-ontology/query/src/display.ts';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/surface-query.ts <ontology_ic.wasm>');
const bridge=await openModel(artifact,'Sqlite');
const db=new DatabaseSync(':memory:');
const ast=(steps='',fields='label:d.name')=>parseQuery(
 `query! {from(ic::NETWORK_DEVICE as d)${steps} |> project({${fields}}) |> order_by(asc($.label)) |> top(3)}`,0
).node;
const external=(name:string,value?:string)=>({name,logical:'String',nullable:false,...(value===undefined?{}:{value})});
const target="B'42";
type Result=ReturnType<typeof bridge.compileQueryAst>;
function run(result:Result,parameters:unknown[]=[]){
 const {type,plan}=result;
 assert.equal(type.container,'table');
 assert.equal(type.min_rows,0);
 assert.equal(type.max_rows,3);
 assert.deepEqual(type.columns.map(({name,logical,nullable})=>({name,logical,nullable})),
  [{name:'label',logical:'String',nullable:false}]);
 for(const key of ['columns','min_rows','max_rows','key_columns','result_evidence','container'] as const){
  assert.deepEqual(type[key],plan[key],key);
 }
 const bound=bridge.bind(plan,parameters);
 assert.doesNotMatch(bound.sql,/:__dari_/);
 assert.ok(!bound.sql.includes(target));
 return db.prepare(bound.sql).all(...bound.bindings as SQLInputValue[]).map(row=>row.label);
}
try{
 db.exec('CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY,name TEXT NOT NULL,refParentNE INTEGER)');
 for(const name of ['Z',target,'A'])db.prepare('INSERT INTO EntNetworkElementView(name) VALUES (?)').run(name);
 const plain=bridge.compileQueryAst(ast(),[]);
 assert.deepEqual(plain.dependencies,[]);
 assert.deepEqual(run(plain),['A',target,'Z']);

 const display=(kind:string,rows:number,columns:number,series?:string,view=false)=>{
  const node=view?parseQuery(`query! {from(ic::NETWORK_DEVICE as d) |> project({label:d.name})
    |> order_by(asc($.label)) |> fit_to_view()}`,0).node:ast();
  const result=bridge.compileQueryAst(node);
  const shape={container:result.type.container,maxRows:result.type.max_rows??undefined,columns:result.type.result_evidence??undefined};
  checkDisplay(node,shape,{kind,component:series?'LineChart':'Table',rows,columns,series});
  return result;
 };
 assert.deepEqual(display('data',3,3,'label').type.ordering,[{key:'label',direction:'asc'}]);
 assert.throws(()=>display('data',3,2,'label'),/proven series bound/);
 assert.throws(()=>display('data',3,3,'missing'),/Unknown series column/);
 assert.throws(()=>display('data',3,3,'label',true),/long-table series/);
 assert.throws(()=>display('labels',100,10,undefined,true),/bounded Table/);
 assert.throws(()=>display('nodes',2,10),/proven bound/);
 assert.equal(display('labels',3,10).plan.receipt.inputDigest,plain.plan.receipt.inputDigest);

 const filtered=ast(' |> filter(d.name == target)');
 const selected=bridge.compileQueryAst(filtered,[external('unused','Z'),external('target',target)]);
 assert.deepEqual(selected.dependencies,['target']);
 assert.deepEqual(run(selected),[target]);
 const deferred=bridge.compileQueryAst(filtered,[external('target')]);
 assert.throws(()=>bridge.bind(deferred.plan,[]),/Missing model binding/);
 assert.deepEqual(run(deferred,['A']),['A']);

 const twice=bridge.compileQueryAst(ast(' |> filter(d.name == target) |> filter(d.name != excluded) |> filter(d.name == target)'),
  [external('excluded','Z'),external('unused','A'),external('target',target)]);
 assert.deepEqual(twice.dependencies,['target','excluded']);
 assert.deepEqual(run(twice),[target]);

 // Two siblings share the matching parent. A grandchild belongs to a different parent.
 db.prepare('UPDATE EntNetworkElementView SET refParentNE=2 WHERE id IN (1,3)').run();
 db.exec("INSERT INTO EntNetworkElementView(id,name,refParentNE) VALUES (4,'Other',1)");
 const implicit=(predicate:string,limit='top(3)')=>bridge.compileQueryAst(parseQuery(
  `query! {from(ic::NETWORK_DEVICE) |> filter(${predicate}) |> project({label:$.name}) |> order_by(asc($.label)) |> ${limit}}`,0
 ).node,[]);
 assert.deepEqual(run(implicit('exists($->parent_device)')),['A','Other','Z']);
 assert.deepEqual(run(implicit('!exists($->parent_device)')),[target]);
 assert.deepEqual(run(bridge.compileQueryAst(ast(' |> filter(exists(d->parent_device))'))),
  run(bridge.compileQueryAst(ast(' |> filter(exists(d->parent_device as p, True))'))));
 assert.throws(()=>implicit('True','top(0)'),/positive top count/);
 assert.throws(()=>implicit('True','top(3,$.label)'),/asc\/desc/);
 const ranked=bridge.compileQueryAst(parseQuery(
  'query! {from(ic::NETWORK_DEVICE) |> project({id:$.id,label:$.name}) |> order_by(asc($.label)) |> top(2,desc($.id))}',0
 ).node,[]);
 assert.equal(ranked.type.max_rows,2);
 assert.partialDeepStrictEqual(ranked.intent.steps.at(-1),{body:{tie_break:[{value:{name:'id'}}]}});
 const env=[external('target',target)];
 const connect=' |> connect(deny_none(d->parent_device) as p)';
 const inner='exists(c->parent_device as g, g.name == target)';
 const nested=connect+` |> filter(exists(p->child_devices as c, ${inner}))`;
 const navigation=bridge.compileQueryAst(ast(nested),env);
 assert.deepEqual(navigation.dependencies,['target']);
 assert.deepEqual(run(navigation),['A','Z']);
 // Closing the inner predicate removes g even while c is still in scope.
 const escaped=connect+` |> filter(exists(p->child_devices as c, ${inner} && g.name == target))`;
 assert.throws(()=>bridge.compileQueryAst(ast(escaped),env),/expired exists alias g/i);
 for(const alias of ['c','g']){
  const reason=new RegExp(`expired exists alias ${alias}\\b`,'i');
  assert.throws(()=>bridge.compileQueryAst(ast(nested,`label:${alias}.name`),env),reason);
  assert.throws(()=>bridge.compileQueryAst(ast(nested+` |> filter(${alias}.name == target)`),env),reason);
 }
 assert.deepEqual(run(bridge.compileQueryAst(ast(nested+' |> filter(p.name == target)'),env)),['A','Z']);

 assert.throws(()=>bridge.compileQueryAst(filtered,[]),/unknown external name target/i);
 assert.throws(()=>bridge.compileQueryAst(ast('','label:d.name,label:d.name'),[]),/duplicate projection label/i);
 const duplicate=ast(' |> connect(deny_none(d->parent_device) as d)');
 assert.throws(()=>bridge.compileQueryAst(duplicate,[]),/duplicate alias d/i);
 assert.throws(()=>bridge.compileQueryAst(filtered,[external('target'),external('target')]),/duplicate external name/i);
 assert.throws(()=>bridge.compileQueryAst(ast(),[],2),/unsupported query AST version/i);
 console.log('compile_program: result contract, dependency slots, nested exists scope, SQLite execution and rejection cases passed');
}finally{
 db.close();
 await bridge.close();
}
