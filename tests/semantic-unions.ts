import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {check,type ModelCheckPort} from '@local/dari-core';
import {openModel} from '../packages/dari-model/src/telora-model.ts';

const artifact=process.argv[2];
if(!artifact)throw Error('Usage: node tests/semantic-unions.ts <ontology_ic.wasm>');
const bridge=await openModel(artifact, 'Sqlite');
try {
 const model=bridge.model;
 const id='ic::ALL_DEVICES';
 const union=model.abstractDatasetUnions!.get(id)!;
 const edges=union.relations!;
 const query=(body:string)=>`data rows=query! {${body} |> order_by(asc($.n)) |> top(5)}; answer tree! {Answer [Table(data=rows)]};`;
 const source='from_union!(ic::AbstractDevice,[ic::NETWORK_DEVICE,ic::SERVER_DEVICE] as d)';
 const nav=(role:string)=>query(`${source} |> filter(exists(d->${role} as p, True)) |> project({n:d.name})`);
 assert.ok(model.compileSurface);
 const selections:string[][]=[];
 function run(text:string,relations=edges,execute?:(statement:ReturnType<typeof bridge.bind>)=>void){
  const unions=new Map(model.abstractDatasetUnions);
  unions.set(id,{...union,relations});
  const sql:string[]=[];
  const port:ModelCheckPort={...model,abstractDatasetUnions:unions,compileSurface(ast,environment,origins,display){
   const result=model.compileSurface!(ast,environment,origins,display);
   if(display)return result;
   const statement=bridge.bind(result.shape.plan,[]);
   execute?.(statement);
   sql.push(statement.sql);
   return result;
  }};
  bridge.startProofs();
  try {
   check(text,port);
   for(const [key,response] of bridge.proofs().resolutions){
    const [method,input]=JSON.parse(key);
    if(method!=="compile_query"||input.display)continue;
    const {intent}=response as {intent:unknown};
    JSON.stringify(intent,(key,value)=>{
     if(key==='union'&&value?.id===id&&value.datasets)selections.push(value.datasets);
     return value;
    });
   }
  } finally { bridge.resetProofs(); }
  return sql.join('\n');
 }
 const baseline=run(nav('main_alarms'));
 assert.match(baseline,/T_CURRENT_ALARM/);
 assert.match(baseline,/EntNetworkElementView/);
 assert.match(baseline,/PhysicalServerView/);
 assert.doesNotMatch(baseline,/EntCollaborationElement/);
 assert.deepEqual(selections,[['ic::NETWORK_DEVICE','ic::SERVER_DEVICE']]);
 const count=`data n=query! {${source} |> count()}; answer tree! {Answer []};`;
 assert.equal(run(count.replace(' as d)',')')),run(count));
 assert.throws(()=>run(nav('main_alarms').replace('ic::NETWORK_DEVICE,ic::SERVER_DEVICE','')),/nonempty/i);
 assert.throws(()=>run(nav('main_alarms').replace('ic::SERVER_DEVICE','ic::CURRENT_ALARM')),/concrete member/i);
 assert.throws(()=>run(nav('fans')),/trait|WithFan/i);
 assert.match(run(nav('fans').replace('ic::AbstractDevice','ic::AbstractDevice + ic::WithFan')),/EXISTS/);
 assert.throws(()=>run(nav('main_alarms').replace('SERVER_DEVICE','NETWORK_DEVICE')),/at most once/);
 assert.match(run(query(`${source} |> group_by(d) |> project({n:d.name,total:count()})`)),/GROUP BY/);
 const symbol=(id:string)=>Object.values(model.datasets).find(d=>d.id===id)!.symbol;
 const pon=nav('main_alarms').replace('ic::NETWORK_DEVICE,ic::SERVER_DEVICE',`${symbol('pon_device')},${symbol('pon_olt_role')}`);
 assert.throws(()=>run(pon),/overlapping or unproven/);
 assert.match(run(pon.replace(symbol('pon_device'),symbol('pon_onu_role'))),/EXISTS/);
 const absent=nav('site').replace('ic::NETWORK_DEVICE,ic::SERVER_DEVICE','ic::COLLABORATION_DEVICE');
 const db=new DatabaseSync(':memory:');
 try {
  db.exec("CREATE TABLE EntCollaborationElement(id TEXT,name TEXT); INSERT INTO EntCollaborationElement VALUES ('1','sample')");
  assert.deepEqual(db.prepare(run(absent)).all(),[]);
  assert.deepEqual(db.prepare(run(absent.replace('exists(', '!exists('))).all().map(row=>row.n),['sample']);
 } finally { db.close(); }
 const keys=(id:string)=>model.unionFields!({id}).groupKeys;
 assert.deepEqual(keys(id),['device_id']);
 assert.deepEqual(keys('ic::DEVICE_CPU_SAMPLES'),['device_id']);
 assert.deepEqual(keys('ic::FANS'),[]);
 // 只替换前端发布视图，模型服务保留原始关系定义。
 const site=edges.find(e=>e.fromRole==='site')!;
 const wrongPeer=edges.map(e=>e.fromRole==='main_alarms'?{...e,peer:site.peer}:e);
 const strip=edges.filter(e=>e.fromRole!=='main_alarms');
 const rename=edges.map(e=>e.fromRole==='main_alarms'?{...e,fromRole:'invented'}:e);
 const collision=edges.map(e=>e.fromRole==='site'?{...e,fromRole:'main_alarms'}:e);
 assert.throws(()=>run(nav('invented')),/role|navigation/i);
 for(const view of [wrongPeer,strip,collision,[...collision].reverse()])assert.equal(run(nav('main_alarms'),view),baseline);
 assert.throws(()=>run(nav('invented'),rename),/role|navigation/i);
 // Specializing the union must bind site before testing its concrete self-relation.
 const anchored=`from_union!(ic::AbstractDevice + ic::WithDisk + ic::IsManaged, ic::ALL_DEVICES as d)
  |> connect(deny_none(d->site) as site)
  |> filter(((site.site_name == "A") |> unwrap_or(False))
     || exists(site->parent_site as p, exists(p->parent_site as g, g.site_name == "A")))
  |> filter(exists(d->disks as disk, disk.capacity < TB(1)))`;
 run(query(`${anchored} |> project({n:d.name})`));
 run(`data n=query! {${anchored} |> count()}; answer tree! {Answer []};`);
 console.log('union audit OK');
 const devices=`data devices=query! {from_union!(ic::AbstractDevice,ic::ALL_DEVICES as d) |> filter(True)};`;
 const matched=devices+query(`from(ic::CURRENT_ALARM as a) |> filter(exists(a->main_device,devices))
  |> group_by({device:deny_none({kind:a.main_resource_domain,id:a.main_device_id})})
  |> project({id:$.id,kind:$.kind,n:count()}) |> filter(exists(devices))`);
 assert.match(run(matched),/GROUP BY/);
 const bare=matched.replace(' |> filter(True)','');
 const bareSql=run(bare);
 assert.match(bareSql,/GROUP BY/);
 assert.equal(run(bare.replace(' as d)',')')),bareSql);
 const selected=bare.replace('ic::ALL_DEVICES','[ic::NETWORK_DEVICE,ic::SERVER_DEVICE]');
 selections.length=0;
 const selectedSql=run(selected);
 assert.equal(run(selected.replace(' as d)',')')),selectedSql);
 assert.ok(selections.length>0);
 for(const selection of selections)assert.deepEqual(selection,['ic::NETWORK_DEVICE','ic::SERVER_DEVICE']);
 assert.throws(()=>run(selected.replace('SERVER_DEVICE','NETWORK_DEVICE')),/at most once/);
 const joined=`data devices=query! {${source}};`+query(`from(ic::CURRENT_ALARM as a)
  |> connect(allow_none(a->main_device),devices as dev) |> project({n:a.alarm_sequence_number,device:dev.name})`);
 assert.throws(()=>run(selected.replace('kind:a.main_resource_domain','id:a.main_resource_domain')),/duplicate/i);
 assert.throws(()=>run(joined.replace('devices as dev','devices as a')),/shadowed|duplicate/i);
 assert.throws(()=>run(joined.replace('device:dev.name','device:d.name')),/unknown alias d/i);
 const joinedSql=run(joined);
 // 自动命名的源会多占一个内部编号。
 const witnessSql=(sql:string)=>sql.replace(/witness_\d+_name/g,'witness_name');
 assert.equal(witnessSql(run(joined.replace(' as d)',')'))),witnessSql(joinedSql));
 assert.equal(joinedSql.match(/LEFT JOIN __rel_\d+ AS r/g)?.length,1);
 assert.throws(()=>run(bare.replace('id:a.main_device_id','csn:a.alarm_sequence_number')),/published composite dimension/);
 const alarms=new DatabaseSync(':memory:');
 try {
  alarms.exec(`CREATE TABLE T_CURRENT_ALARM(CSN INTEGER PRIMARY KEY,MEDN TEXT);
   CREATE TABLE EntNetworkElementView(id TEXT PRIMARY KEY,name TEXT);
   CREATE TABLE PhysicalServerView(id TEXT PRIMARY KEY,name TEXT);
   CREATE TABLE HuaweiStorageDevice(id TEXT PRIMARY KEY);
   CREATE TABLE EntPonElement(id TEXT PRIMARY KEY,classification TEXT);
   CREATE TABLE EntCollaborationElement(id TEXT PRIMARY KEY,sn TEXT);
   INSERT INTO EntNetworkElementView VALUES ('net','Router');
   INSERT INTO PhysicalServerView VALUES ('srv','Server');
   INSERT INTO HuaweiStorageDevice VALUES ('disk');
   INSERT INTO T_CURRENT_ALARM VALUES (1,'net'),(2,'srv'),(3,'net'),(4,'disk'),(5,NULL)`);
  function rows(text:string){
   const results:unknown[][]=[];
   run(text,edges,({sql,bindings})=>results.push(alarms.prepare(sql).all(...bindings).map(row=>({...row}))));
   assert.equal(results.length,1);
   return results[0];
  }
  assert.deepEqual(rows(selected),[{id:'srv',kind:'Server',n:1},{id:'net',kind:'NetworkDevice',n:2}]);
  assert.deepEqual(rows(selected.replace(' as d)}',' as d) |> filter(d.name == "Router")}')),[{id:'net',kind:'NetworkDevice',n:2}]);
  assert.deepEqual(rows(selected.replace('filter(exists(devices))','filter(!exists(devices))')),[]);
  assert.deepEqual(rows(joined),[{n:1,device:'Router'},{n:2,device:'Server'},{n:3,device:'Router'},{n:4,device:null},{n:5,device:null}]);
  assert.deepEqual(rows(joined.replace('allow_none','deny_none')),[{n:1,device:'Router'},{n:2,device:'Server'},{n:3,device:'Router'}]);
 } finally { alarms.close(); }
 console.log('bare from_union! OK');
} finally { await bridge.close(); }
