import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {canonicalIntent,check,type EncodedIntent,type IntentType} from '@local/dari-core';
import {compileQuery} from '../../lab-ontology/query/src/compiler.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/semantic-scan-roles.ts <ontology_ic.wasm>');
const bridge=await openModel(artifact,'Sqlite');
const db=new DatabaseSync(':memory:');
const query=(body:string)=>`data rows=query! {from(ic::NETWORK_DEVICE as d) |> ${body}
 |> order_by(asc($.id)) |> top(5)}; answer tree! {Answer [Table(data=rows)]};`;
type Navigation={role:string;anchor:string;edge:{relation:string;from:string;to:string;parent?:string}};
function compile(body:string){
 let request:{intent:IntentType;encoded:EncodedIntent;sql:string};
 check(query(body),{...bridge.model,check_type(intent,encoded){
  const checked=bridge.model.check_type(intent,encoded);
  assert.equal(checked.receipt.inputDigest,encoded.digest);
  request={intent,encoded,sql:bridge.bind(checked.plan,[]).sql};
  return checked;
 }});
 assert.ok(request);
 return request;
}
// 重算请求摘要，直接检查模型裁决，避免把回执不匹配当作语义拒绝。
function reject(request:ReturnType<typeof compile>,role:string,edit:(nav:Navigation)=>void,reason:RegExp){
 const {intent,encoded}=request;
 let hits=0;
 const wire=JSON.parse(encoded.json,(key,value)=>{
  if(key==='body'&&value?.role===role&&value.edge){edit(value);hits++;}
  return value;
 });
 assert.equal(hits,1);
 const json=canonicalIntent(wire);
 const digest=createHash('sha256').update(json).digest('hex');
 assert.notEqual(digest,encoded.digest);
 assert.throws(()=>bridge.model.check_type(intent,{...encoded,wire,json,digest}),reason);
}
try {
 const source=query('project({id:d.id})');
 const {type,plan}=compileQuery(source,source.indexOf('query!'),bridge.model);
 assert.equal(type.evidence?.columns?.[0].member?.member,'id');
 assert.equal(type.evidence?.columns?.[0].nullable,false);
 assert.equal(type.evidence?.maxRows,5);
 assert.ok(plan.sql&&Array.isArray(plan.bindings));
 assert.throws(()=>compile('filter(exists(d.child_devices as c, True)) |> project({id:d.id})'),/d->child_devices as c/);

 db.exec(`CREATE TABLE EntNetworkElementView(id INTEGER,refParentNE INTEGER);
 INSERT INTO EntNetworkElementView VALUES (1,NULL),(2,1),(3,2),(4,2)`);
 const rows=(sql:string)=>db.prepare(sql).all().map(r=>[r.id,r.peer]).sort();
 for(const role of ['parent_device','child_devices']){
  const parent=role==='parent_device';
  const opposite=parent?'child_devices':'parent_device';
  const joined=compile(`connect(deny_none(d->${role}) as p) |> project({id:d.id,peer:p.id})`);
  assert.deepEqual(rows(joined.sql),parent?[[2,1],[3,2],[4,2]]:[[1,2],[2,3],[2,4]]);
  const projected=compile(`project({id:d.id}) |> connect(deny_none($->${role}) as p) |> project({id:$.id,peer:p.id})`);
  assert.deepEqual(rows(projected.sql),rows(joined.sql));
  const exists=compile(`filter(exists(d->${role} as p, True)) |> project({id:d.id})`);
  assert.deepEqual(db.prepare(exists.sql).all().map(r=>r.id),parent?[2,3,4]:[1,2]);
  for(const plan of [joined,exists]){
   reject(plan,role,n=>{n.role=opposite},/导航角色/);
   reject(plan,role,n=>{[n.edge.from,n.edge.to]=[n.edge.to,n.edge.from]},/导航角色/);
   reject(plan,role,n=>{n.anchor=parent?n.edge.to:n.edge.from;n.role=opposite},/导航锚点/);
  }
 }
 const implicit=compile('connect(d->parent_device as p) |> connect(deny_none(p->child_devices) as c) |> project({id:d.id,peer:c.id})');
 assert.deepEqual(rows(implicit.sql),[[2,2],[3,3],[3,4],[4,3],[4,4]]);
 reject(implicit,'child_devices',n=>{n.anchor='unknown'},/unknown navigation anchor/);
 const grouped=compile('connect(deny_none(d->parent_device) as p) |> group_by(d) |> project({id:d.id,n:count()})');
 reject(grouped,'parent_device',n=>{n.edge.relation='ic::relations::SITE_BELONGS_TO_PARENT_SITE'},/导航角色/);
 const nested=compile('filter(exists(d->child_devices as c, exists(c->parent_device as p, True))) |> project({id:d.id})');
 reject(nested,'parent_device',n=>{n.anchor=n.edge.to;n.role='child_devices'},/导航锚点/);
 reject(nested,'parent_device',n=>{n.anchor=n.edge.to;n.edge.parent=n.anchor;n.role='child_devices'},/outside its parent predicate/);
 assert.throws(()=>compile(`connect(allow_none(d->kpis) as k) |> connect(allow_none(d->ports) as p)
  |> group_by(d) |> project({id:d.id,avg_cpu:avg(k.cpu_usage)})`),/关联可能展开记录，无法证明 avg 的输入粒度/);
 console.log('Scan role checks passed');
} finally { db.close(); await bridge.close(); }
