import assert from 'node:assert/strict';
import {parseQuery} from '../../lab-ontology/query/src/parser.ts';
import {analyze,check} from '../packages/dari-core/src/index.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';

const model=process.argv[2];
if(!model)throw Error('Usage: node tests/surface-relations.ts <ontology_ic.wasm>');
const sites=`query! {from(ic::SITE as s) |> filter(deny_none(s.site_name == target))
 |> project({id:s.id}) |> distinct()}`;
const devices=`from_union!(ic::AbstractDevice + ic::WithDisk + ic::IsManaged, ic::ALL_DEVICES as d)
 |> filter(exists(d->disks as disk, disk.capacity < TB(1)))
 |> connect(deny_none(d->site) as site)`;
const select=`${devices} |> filter(exists(site.id, sites.id))`;
const source=`data target="site A";
data sites=${sites};
data rows=query! {${select} |> project({label:d.name}) |> order_by(asc($.label)) |> top(2)};
data n=query! {${select} |> count()};
answer tree! {Answer [Table(data=rows),UseValue(ref=n)]};`;
const host=await createIntegration({model,checkOnly:true});
try{
 host.bridge.startProofs();
 const before=host.bridge.stats.requests;
 const program=check(source,host.checker,host.options);
 assert.equal(host.bridge.stats.requests-before,4,'one dependency batch, two query plans, one display validation');
 assert.ok(!program.bindings.has('sites'));
 const proofs=host.bridge.proofs();
 assert.ok(!('templates' in proofs));
 assert.equal(proofs.resolutions.length,4);
 assert.equal(proofs.resolutions.filter(([key])=>JSON.parse(key)[1].display?.component==='Table').length,1);
 for(const [key] of proofs.resolutions){
  const [method,input]=JSON.parse(key);
  if(method==='query_inputs'){
   assert.equal(input.length,2);
   for(const item of input)assert.deepEqual(item.candidates,[{name:'sites',terminal:'distinct'}]);
   continue;
  }
  if(method==='validate_display'){assert.ok(input.evidence.receipt);assert.ok(!input.ast&&!input.evidence.sql);continue;}
  assert.equal(method,'compile_query');
  assert.deepEqual(input.ast.relations.map((r:{name:string})=>r.name),['sites']);
 }
 for(const name of ['rows','n']){
  const result=host.bridge.bind(program.bindings.get(name)!.modelPlan,['site A']);
  assert.ok(result.bindings.includes('site A'));
  assert.ok(result.bindings.includes(1_000_000),'TB to MB');
 }
 for(const bad of [source.replaceAll('sites.id','sites.missing'),source.replaceAll('site.id, sites.id','site.site_name, sites.id'),
   source.replaceAll('ic::AbstractDevice','ic::Disk'),source.replaceAll('d->disks','d->forged')]){
  const findings=analyze(bad,host.checker,host.options).diagnostics;
  assert.ok(findings.some(d=>d.stage==='model'),JSON.stringify(findings));
 }
 const standalone=host.bridge.compileQueryAst(parseQuery(`query! {${devices} |> count()}`,0).node);
 assert.equal(standalone.type.result_kind,'into_scalar');
 const shared=`data base=query! {from(ic::NETWORK_DEVICE as d) |> project({label:d.name})};
 data rows=query! {base |> order_by(asc($.label)) |> top(3)};
 data n=query! {base |> count()};
 answer tree! {Answer [Table(data=rows),UseValue(ref=n)]};`;
 host.bridge.startProofs();
 check(shared,host.checker,host.options);
 assert.equal(host.bridge.proofs().resolutions.filter(([k])=>JSON.parse(k)[0]==='compile_query').length,2);
 assert.ok(!('templates' in host.bridge.proofs()));
 const shadow=shared.replace('answer tree!',`data independent=query! {
  from(ic::NETWORK_DEVICE as base) |> project({label:base.name}) |> order_by(asc($.label)) |> top(3)
 }; answer tree!`);
 const scoped=check(shadow,host.checker,host.options);
 assert.ok(!scoped.bindings.has('base'));
 assert.ok(scoped.bindings.has('independent'));
 console.log('Surface relation sharing, identity checks, union roles and unit bindings passed');
}finally{await host.close();}
