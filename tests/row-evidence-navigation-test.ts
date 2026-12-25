import assert from 'node:assert/strict';
import {DiagnosticFailure} from '../packages/dari-core/src/index.ts';
import {surfaceTestModel} from './surface-test-model.ts';

const {compile,captured,close}=await surfaceTestModel();
const site='ic::relations::NETWORK_DEVICE_LOCATED_AT_SITE';
function run(body:string){
 compile(`data r=query! {${body} |> order_by(asc($.key)) |> top(5)}; answer tree! {Answer []};`);
 assert.equal(captured.length,1);
 return captured[0];
}
function joined(body:string,relation=site,mode='connect'){
 const intent=run(body);
 assert.equal(intent.source.kind,'identity_join');
 const step=intent.steps[0];
 assert.equal(step.kind,'identity_join');
 assert.equal(step.body.mode,mode);
 assert.equal(step.body.relation,relation);
 assert.deepEqual(step.body.keys,[]);
 return intent;
}
const navigate=` |> connect(deny_none($->site) as st) |> project({key:$.key,sname:st.site_name})`;
const device='from(ic::NETWORK_DEVICE as h)';
const projected=`${device} |> project({key:h.id})`;
try {
 joined(`${device} |> filter(h.name == "A") |> project({key:h.id})${navigate}`);
 const filtered=joined(`${projected} |> filter(exists($->site as st, st.site_name == "HQ"))`,site,'exists');
 assert.equal(filtered.source.inputs[1].steps[0].kind,'filter');
 assert.throws(()=>run(`${projected} |> connect(deny_none($->key) as st)`),error=>{
  assert(error instanceof DiagnosticFailure);
  assert.equal(error.diagnostics[0].code,'role-is-projected-column');
  assert.match(error.diagnostics[0].suggestion??'',/导航角色：[^。]*site/);
  return true;
 });
 joined(`${device} |> project({site:h.id}) |> connect(deny_none($->site) as st)
  |> project({key:$.site,sname:st.site_name})`);
 for(const key of ['h.id','h.device_class']){
  const grouped=`${device} |> group_by({key:${key}}) |> project({key:$.key,n:count()})
   |> connect(deny_none($->site) as st) |> project({key:$.key,sname:st.site_name,n:$.n})`;
  if(key==='h.id')joined(grouped);
  else assert.throws(()=>run(grouped),/端点完整身份/);
 }
 const port='from(ic::NETWORK_PORT as p)';
 joined(`${port} |> project({key:deny_none(p.parent_device_id)})${navigate}`);
 joined(`${port} |> project({key:p.id,h:p.parent_device_id}) |> connect(deny_none($->device) as v)
  |> project({key:$.key,vname:v.name})`,'ic::relations::PORT_BELONGS_TO_NETWORK_DEVICE');
 joined(`from(ic::NETWORK_DEVICE_KPI as k) |> project({key:k.res_id,r:k.project_id})${navigate}`);
 joined(`from(ic::DEVICE_MEMORY_SAMPLES as u) |> project({key:u.device_id})${navigate}`,'ic::relations::DEVICE_BELONGS_TO_SITE');
 const chain=joined(`${projected} |> connect(deny_none($->ports) as p) |> connect(deny_none(p->device) as v)
  |> project({key:$.key,pname:p.name,vname:v.name})`,'ic::relations::PORT_BELONGS_TO_NETWORK_DEVICE');
 assert.equal(chain.source.inputs[0].steps[0].body.navigation_role,'ports');
 assert.equal(run(`${device} |> connect(deny_none($->site) as st) |> project({key:h.name,sname:st.site_name})`).source.kind,'scan');
 for(const key of ['h.id','h.name']){
  const wide=`${device} |> project({key:${key},other:${key==='h.id'?'h.device_class':'h.id'}})
   |> wide_per({key:$.key},asc($.key),1)${navigate}`;
  if(key==='h.id')assert.equal(joined(wide).source.inputs[0].steps[0].kind,'wide_per');
  else assert.throws(()=>run(wide),/端点完整身份/);
 }
 // The isolated surface tests also inspect the unchecked join for rejected identities.
 assert.throws(()=>run(`${projected} |> connect(allow_none($->ports) as p) |> connect(deny_none(p->device) as v)
  |> project({key:$.key,vname:v.name})`),/端点完整身份|可空|nullable/);
 assert.throws(()=>run(`${port} |> project({key:p.parent_device_id})${navigate}`),/端点完整身份|可空|nullable/);
 console.log('Row evidence navigation passed');
} finally {await close();}
