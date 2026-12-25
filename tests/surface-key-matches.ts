import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {check} from '../packages/dari-core/src/index.ts';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2]??new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url).pathname;
const db=new DatabaseSync(':memory:');
const bridge=await openModel(artifact,'Sqlite');
const parents=`data parents=query! {from(ic::NETWORK_DEVICE as p)
 |> filter(p.name == "parent") |> project({key:p.id})};`;
const leaves=`data leaves=query! {from(ic::NETWORK_DEVICE as l)
 |> filter(l.name == "leaf") |> project({key:l.id})};`;
const selected='filter(exists(d.id,parents.key))';
const child='connect(deny_none(d->child_devices) as c)';
const nested='exists(d->child_devices as c,exists(c->child_devices as g,exists(g.id,leaves.key)))';
function compile(inputs:string,body:string){
 const source=`${inputs}\ndata rows=query! {from(ic::NETWORK_DEVICE as d) |> ${body}
  |> order_by(asc($.label)) |> top(20)}; answer tree! {Answer [Table(data=rows)]};`;
 const program=check(source,bridge.model);
 return bridge.bind(program.bindings.get('rows')!.modelPlan,[]);
}
function rows(inputs:string,body:string){
 const {sql,bindings}=compile(inputs,body);
 return db.prepare(sql).all(...bindings as SQLInputValue[]).map(row=>Object.values(row));
}
try {
 db.exec(`CREATE TABLE EntNetworkElementView(id INTEGER PRIMARY KEY,refParentNE INTEGER,name TEXT NOT NULL);
 INSERT INTO EntNetworkElementView VALUES
 (1,NULL,'parent'),(2,1,'branch'),(3,1,'branch'),(4,2,'leaf'),(5,2,'leaf'),(6,3,'other'),
 (7,NULL,'parent'),(8,7,'leaf'),(9,NULL,'other'),(10,9,'branch'),(11,10,'leaf'),
 (12,NULL,'parent'),(13,12,'branch');`);
 // The key is checked before another role is introduced. Its private column
 // must not split groups or change the number of rows in the aggregate.
 assert.deepEqual(rows(parents,`${selected} |> ${child} |> filter(c.name == "branch")
  |> group_by({label:c.name}) |> project({label:$.label,n:count()})`),[['branch',3]]);
 assert.deepEqual(rows(parents,`${child} |> filter(exists(c.id,parents.key))
  |> filter(d.name == "parent") |> project({label:d.id})`),[]);
 const both=parents+leaves;
 assert.deepEqual(rows(both,`${selected} |> ${child} |> filter(exists(c.id,leaves.key))
  |> project({label:d.id})`),[[7]]);
 // Two qualifying grandchildren produce one parent. A direct leaf cannot
 // witness a two-hop predicate, and an unrelated root cannot enter the result.
 const tail='project({label:d.id})';
 assert.deepEqual(rows(both,`${selected} |> filter(${nested}) |> ${tail}`),[[1]]);
 assert.deepEqual(rows(leaves+parents,`filter(${nested}) |> ${selected} |> ${tail}`),[[1]]);
 assert.deepEqual(rows(both,`${selected} |> filter(!${nested}) |> ${tail}`),[[7],[12]]);
 assert.deepEqual(rows(both,`${selected} |> filter(${nested}) |> ${child}
  |> group_by({label:d.id}) |> project({label:$.label,n:count()})`),[[1,2]]);
 for(const [bad,error] of [
  [nested.replace('g.id','d.id'),/enclosing peer column/],
  [nested.replace('c->','d->'),/enclosing peer/],
  [nested.replace('leaves.key','leaves.missing'),/unknown external column/],
  [nested.replace('as g','as c'),/duplicate alias/],
  [nested.replace('exists(g.id','!exists(g.id'),/expected exists/],
 ] as const)assert.throws(()=>compile(both,`${selected} |> filter(${bad}) |> ${tail}`),error);
 assert.throws(()=>compile(leaves,`filter(${nested}) |> project({label:g.id})`),/expired exists alias/);
 assert.throws(()=>compile(parents,`filter(exists(c.id,parents.key)) |> ${child} |> ${tail}`),/Unknown exists column/);
 console.log('Surface keyed existence, nested witnesses and pre-aggregate matching passed');
} finally {db.close();await bridge.close();}

// D2-014 uses the same site population both inside a navigation predicate
// and after a required site connection. D2-036 consumes the two-source
// switch population as a third input immediately before hourly grouping.
const cases=`
 data sites=query! {from(ic::SITE as s) |> filter(s.site_name == "HQ") |> project({id:s.id})};
 data devices=query! {
  from_union!(ic::AbstractDevice + ic::WithDisk,[ic::SERVER_DEVICE,ic::STORAGE_DEVICE] as d)
  |> filter(exists(d->site as s,exists(s.id,sites.id)))
  |> filter(exists(d->disks as k,k.capacity < TB(1)))
  |> connect(deny_none(d->site) as s) |> project({device:d.name,site:s.site_name})
  |> order_by(asc($.device)) |> top(5)
 };
 data disks=query! {
  from_union!(ic::AbstractDevice + ic::WithDisk,[ic::SERVER_DEVICE,ic::STORAGE_DEVICE] as d)
  |> connect(deny_none(d->site) as s) |> filter(exists(s.id,sites.id))
  |> connect(deny_none(d->disks) as k) |> filter(k.capacity < TB(1))
  |> project({disk:k.component_name}) |> order_by(asc($.disk)) |> top(5)
 };
 data switches=query! {from(ic::NETWORK_DEVICE as d)
  |> filter(d.device_class == ic::DeviceClass::Lsw) |> project({device:d.id})};
 data aps=query! {from(ic::NETWORK_DEVICE as a)
  |> filter(a.device_class == ic::DeviceClass::Ap) |> project({device:a.id})};
 data attached=query! {from(ic::NETWORK_DEVICE as d)
  |> filter(exists(d.id,switches.device))
  |> filter(exists(d->links as l,exists(l->attached_network_devices as a,exists(a.id,aps.device))))
  |> project({id:d.id})};
 data hourly=query! {from(ic::NETWORK_INTERFACE_KPI as k)
  |> connect(deny_none(k->port) as p) |> connect(deny_none(p->device) as d)
  |> filter(exists(d.id,attached.id))
  |> group_by({port:p.id,hour:time_bucket(k.ts,BucketUnit::Hour)})
  |> project({port:$.port,hour:$.hour,util:avg(k.inbound_bandwidth_utilization),samples:count()})
  |> order_by(asc($.hour),asc($.port)) |> top(10)};
 answer tree! {Answer [Table(data=devices),Table(data=disks),Table(data=hourly)]};`;
for(const dialect of ['Sqlite','Uql','Postgres'] as const){
 const model=await openModel(artifact,dialect);
 try {
  const program=check(cases,model.model);
  for(const name of ['devices','disks','hourly']){
   const statement=model.bind(program.bindings.get(name)!.modelPlan,[]);
   assert.ok(statement.sql.length>0);
  }
  for(const name of ['sites','switches','aps','attached'])assert.ok(!program.bindings.has(name));
 } finally {await model.close();}
}
console.log('D2-014 and D2-036 relation matches compiled and bound in all three dialects');
