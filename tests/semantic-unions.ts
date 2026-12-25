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
 let calls=0;
 const selections:string[][]=[];
 function run(text:string,relations=edges){
  const unions=new Map(model.abstractDatasetUnions);
  unions.set(id,{...union,relations});
  const sql:string[]=[];
  const port:ModelCheckPort={...model,abstractDatasetUnions:unions,check_type(intent,input){
   calls++;
   JSON.parse(input.json,(key,value)=>{
    if(key==='union'&&value?.id===id&&value.datasets)selections.push(value.datasets);
    return value;
   });
   const result=model.check_type(intent,input);
   sql.push(bridge.bind(result.plan,[]).sql);
   return result;
  }};
  check(text,port);
  return sql.join('\n');
 }
 const baseline=run(nav('main_alarms'));
 assert.match(baseline,/T_CURRENT_ALARM/);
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
 const joinedSql=run(joined);
 // 自动命名的源会多占一个内部编号。
 const witnessSql=(sql:string)=>sql.replace(/witness_\d+_name/g,'witness_name');
 assert.equal(witnessSql(run(joined.replace(' as d)',')'))),witnessSql(joinedSql));
 assert.equal(joinedSql.match(/LEFT JOIN __rel_\d+ AS r/g)?.length,1);
 assert.throws(()=>run(bare.replace('id:a.main_device_id','csn:a.alarm_sequence_number')),/published composite dimension/);
 console.log('bare from_union! OK');
 // 只替换前端发布视图，模型服务保留原始关系定义。
 const site=edges.find(e=>e.fromRole==='site')!;
 const wrongPeer=edges.map(e=>e.fromRole==='main_alarms'?{...e,peer:site.peer}:e);
 const strip=edges.filter(e=>e.fromRole!=='main_alarms');
 const rename=edges.map(e=>e.fromRole==='main_alarms'?{...e,fromRole:'invented'}:e);
 const collision=edges.map(e=>e.fromRole==='site'?{...e,fromRole:'main_alarms'}:e);
 assert.throws(()=>run(nav('invented')),/role|navigation/i);
 if ('resolveNavigation' in model && typeof model.resolveNavigation==='function') {
  for(const view of [wrongPeer,strip,collision,[...collision].reverse()])assert.equal(run(nav('main_alarms'),view),baseline);
  assert.throws(()=>run(nav('invented'),rename),/role|navigation/i);
 } else {
  // 复现本地裁决路径的缺陷，不能用这些断言验收新协议。
  calls=0;
  assert.throws(()=>run(nav('main_alarms'),wrongPeer),/Invalid peer Dataset/);
  assert.ok(calls>0);
  calls=0;
  assert.throws(()=>run(nav('main_alarms'),strip),/role|navigation/i);
  assert.equal(calls,0);
  assert.equal(run(nav('invented'),rename),baseline);
  assert.equal(run(nav('main_alarms'),collision),baseline);
  assert.equal(run(nav('main_alarms'),[...collision].reverse()),run(nav('site')));
 }
 // Specializing the union must bind site before testing its concrete self-relation.
 const anchored=`from_union!(ic::AbstractDevice + ic::WithDisk + ic::IsManaged, ic::ALL_DEVICES as d)
  |> connect(deny_none(d->site) as site)
  |> filter(((site.site_name == "A") |> unwrap_or(False))
     || exists(site->parent_site as p, exists(p->parent_site as g, g.site_name == "A")))
  |> filter(exists(d->disks as disk, disk.capacity < TB(1)))`;
 check(query(`${anchored} |> project({n:d.name})`),model);
 check(`data n=query! {${anchored} |> count()}; answer tree! {Answer []};`,model);
 console.log('union audit OK');
} finally { await bridge.close(); }
