import {discoverConcepts,searchPoints} from '@local/dari-model';
import {readPoints} from '@local/dari-model';
import assert from 'node:assert/strict';
import { fetchWasmGcKnowledge } from '@local/dari-model';
import { derivePublishedKnowledge } from '@local/dari-model';
import { collectProgrammedKnowledge } from '@local/dari-model';
import { encodePart, resolveFact } from '@local/dari-model';

const publication = (facts: unknown[], items: unknown[] = []): unknown => ({ knowledge_contract: 'ontology-knowledge-v4', intent_contract: 'ontology-intent-v1', addressing: 'node-member-uri-v1', revision: 'fixture', facts, items });
const fact = (key: string, value = {}, references: string[] = []): unknown => ({ key, value, references });
const id = 'a/b#%中文'; const ds = `datasets/${encodePart(id)}`;
const group = 'dimension_groups/shared'; const first = `${ds}#bindings/first`; const second = `${ds}#bindings/second`;
const input = publication([fact('entities/customer'), fact(ds, { grain: ['id'] }), fact(group), fact(first, { group }, [group]), fact(second, { group }, [group]), fact(`${ds}#dimensions/one`, { projectable: false, binding: first }, [first]), fact(`${ds}#roles/customer`, { entity: 'entities/customer' }, ['entities/customer'])]);
// Builtins are inline expressions, never graph addresses or reverse-link hubs.
const inline = derivePublishedKnowledge(publication([
  fact('types/Business', { kind: 'Ref', representation: 'Int', reverse_references: true }),
  fact('types/Row', { kind: 'Ref', field_types: [
    { name: 'flag', type: 'Bool' }, { name: 'count', type: 'Option(Int)' },
    { name: 'nested', type: 'Array(Option(Dict(types/Business)))' },
  ] }, ['types/Business']),
  fact('datasets/inline'),
  fact('datasets/inline#fields/value', { type: 'Float' }),
]));
assert.equal(inline.links.length, 2); // One named-type edge and one owned member.
assert.equal(inline.keys.has('types/Int'), false);
assert.equal(inline.keys.has('types/Float'), false);
assert.equal(resolveFact(inline.knowledge, 'datasets/inline#fields/value').type, 'Float');
assert.deepEqual((resolveFact(inline.knowledge, 'types/Business').referenced_by as any).types, ['types/Row']);
assert.throws(() => derivePublishedKnowledge(publication([fact(ds), fact(ds)])), /Duplicate/);
assert.throws(() => derivePublishedKnowledge(publication([fact(ds, {}, ['types/missing'])])), /Unresolved/);
assert.throws(() => derivePublishedKnowledge(publication([fact(`${ds}#bindings/orphan`)])), /Unknown/);
assert.throws(() => derivePublishedKnowledge({}), /contract/);
const enriched = derivePublishedKnowledge(input, { version: 1, items: [{ key: ds, names: ['客户记录'], doc: '外部说明' }] });
assert.equal(enriched.knowledge.items.find(item => item.key === ds)?.names[0], '客户记录');
assert.equal(enriched.knowledge.items.find(item => item.key === ds)?.doc, '外部说明');
assert.equal(resolveFact(enriched.knowledge, `${ds}#dimensions/one`).projectable, false);
assert.throws(() => derivePublishedKnowledge(input, { version: 1, items: [{ key: ds, names: [], doc: '', projectable: true }] }), /presentation item/);
assert.throws(() => derivePublishedKnowledge(input, { version: 1, items: [{ key: 'datasets/missing', names: [], doc: '' }] }), /presentation item/);
const index = derivePublishedKnowledge(input);
assert.equal(resolveFact(index.knowledge, `${ds}#dimensions/one`).projectable, false);
assert.deepEqual((resolveFact(index.knowledge, group).referenced_by as any).bindings, [first, second]);
assert.ok(index.keys.has(first) && index.keys.has(second));
assert.ok(index.knowledge.dimension_groups?.shared);
assert.equal(searchPoints(index.knowledge,{q:['customer'],scope:['entities']}).results[0].items[0].id,'entities/customer');
if (process.argv[2]) {
  const payload = process.argv[2]==='-' ? JSON.parse((await import('node:fs')).readFileSync(0,'utf8')) : await fetchWasmGcKnowledge(process.argv[2]);
  assert.ok(payload.knowledge);
  const collected = await collectProgrammedKnowledge(payload.knowledge) as {graph:unknown;vocabulary:unknown};
  const actual = derivePublishedKnowledge(collected.graph, undefined, collected.vocabulary);
  if(actual.knowledge.datasets.pon_port_kpi || actual.knowledge.datasets.onu_kpi){
    for(const entity of ['NETWORK_OPTICAL_MODULE','ic::NETWORK_OPTICAL_MODULE']){
      const [scope]=discoverConcepts(actual.knowledge,{queries:[{entity,member:['temperature','power','port']}]}).queries;
      assert.ok(scope.unmatched.member.includes('temperature'));
      assert.ok(scope.results.every(hit=>hit.outsideScope||hit.dataset==='datasets/source_EnterpriseOpticalModule'));
      for(const dataset of ['datasets/pon_port_kpi','datasets/onu_kpi']){
        assert.ok(scope.results.some(hit=>hit.outsideScope&&hit.dataset===dataset&&hit.name==='optical_module_temperature'));
      }
    }
    const queries=['optical_module_temperature','transmit_optical_power','opticalModuleTemperature','光模块温度','光模块发送功率'].map(entity=>({entity}));
    const {queries:results}=discoverConcepts(actual.knowledge,{queries});
    for(const [index,result] of results.entries()){
      const expected=index===1||index===4?'transmit_optical_power':'optical_module_temperature';
      assert.ok(result.results.every(hit=>hit.name===expected),queries[index].entity);
      for(const dataset of ['datasets/pon_port_kpi','datasets/onu_kpi']){
        assert.ok(result.results.some(hit=>hit.dataset===dataset),`${queries[index].entity} missing ${dataset}`);
      }
    }
    assert.ok(results[1].results.some(hit=>hit.dataset==='datasets/source_PonDeviceEthernetPortKPI'));
    const power=new Set(results[1].results.map(hit=>hit.dataset));
    assert.deepEqual(results[0].results.filter(hit=>power.has(hit.dataset)).map(hit=>hit.dataset).sort(),
      ['datasets/onu_kpi','datasets/pon_port_kpi']);
  }
  for (const ty of Object.values(actual.knowledge.types)) {
    assert.ok(!['Int', 'Float', 'String', 'Array', 'Dict'].includes(ty.kind as string));
    const variants = Array.isArray(ty.variants) ? ty.variants.map((v: any) => v.name) : [];
    if (ty.name == null) assert.ok(![['False', 'True'], ['None', 'Some']].some(names => JSON.stringify(names) === JSON.stringify(variants)));
  }
  assert.ok(Object.keys(actual.knowledge.datasets).length >= 5);
  assert.ok(Object.keys(actual.knowledge.entities??{}).length > 0);
  assert.ok(Object.values(actual.knowledge.datasets).some(ds=>Object.keys(ds.dimensions??{}).length>0));
  const dataset=Object.keys(actual.knowledge.datasets)[0];
  assert.equal(readPoints(actual.knowledge,{ids:['datasets/'+encodePart(dataset)]}).items.length,1);
  console.log(JSON.stringify({ artifact: process.argv[2], revision: actual.revision, counts: actual.meta.counts, facts: actual.keys.size, links: actual.links.length }));
}
console.log('static knowledge: no discovery calls, strict metadata, closed references, separate bindings and JS navigation passed');

// Domain names and imported type addresses discard source namespaces.
{
 const canonical='a::b::Type1',key='types/'+encodePart(canonical),value=key+'#values/yes';
 const source=publication([fact(key,{name:canonical}),fact(value,{name:'yes'},[key])],[{key,names:[canonical,'业务类型'],doc:''}]);
 const vocabulary=[{key,kind:'Ty',name:canonical,doc:'',aliases:[canonical,'业务类型'],owner:null,ownerValue:null},{key:value,kind:'Value',name:'yes',doc:'',aliases:[],owner:'ty',ownerValue:canonical}];
 for(const index of [derivePublishedKnowledge(source),derivePublishedKnowledge(source,undefined,vocabulary)]){
  const term=index.terms.find(t=>t.key==='types/Type1')!;
  assert.equal(term.name,'Type1');assert.deepEqual(term.aliases,['业务类型']);
  assert.deepEqual(index.knowledge.items.find(t=>t.key==='types/Type1')!.names,['Type1','业务类型']);
  assert.equal(index.terms.find(t=>t.key==='types/Type1#values/yes')!.name,'yes');
  assert.equal(index.terms.find(t=>t.key==='types/Type1#values/yes')!.ownerValue,'Type1');
  assert.equal(resolveFact(index.knowledge,'types/Type1').name,canonical);
 }
}

// Allocate once at import; remap structural references, never business literals.
{
 const a='types/'+encodePart('a::Name'),b='types/'+encodePart('b::Name'),c='types/'+encodePart('c::Name-1');
 const member=a+'#values/yes',field='datasets/sample#fields/value';
 const source=publication([
  fact(b,{name:'b::Name',field_types:[{name:'a',type:'Option('+a+')'}]},[a]),
  fact(a,{name:'a::Name',reverse_references:true,arguments:[b],variants:[{name:'Some',payload:b}],representation:b},[b]),
  fact(c,{name:'c::Name-1'}),fact('datasets/sample'),
  fact(member,{wires:[a],value:a},[a]),
  fact(field,{type:'Array(Option('+b+'))',canonical_values:[{id:a,wires:[a]}],doc:a,source:a},[b]),
  fact('entities/thing',{identity:a},[a]),
 ],[{key:a,names:['a::Name','业务名'],doc:'说明'},{key:member,names:['是'],doc:''}]);
 const presentation={version:1,items:[{key:b,names:['另一个名字'],doc:'外部说明'}]};
 const vocabulary=[{key:a,kind:'Ty',name:'a::Name',aliases:[],doc:'',owner:null,ownerValue:null},{key:member,kind:'Value',name:'yes',aliases:[],doc:'',owner:'ty',ownerValue:'a::Name'}];
 const original=JSON.stringify({source,presentation,vocabulary});
 const index=derivePublishedKnowledge(source,presentation,vocabulary),graph=index.knowledge;
 assert.deepEqual(Object.keys(graph.types).sort(),['Name','Name-1','Name-2']);
 assert.equal(resolveFact(graph,'types/Name').representation,'types/Name-2');
 assert.deepEqual(resolveFact(graph,'types/Name').arguments,['types/Name-2']);
 assert.deepEqual(resolveFact(graph,'types/Name').variants,[{name:'Some',payload:'types/Name-2'}]);
 assert.deepEqual(resolveFact(graph,'types/Name-2').field_types,[{name:'a',type:'Option(types/Name)'}]);
 assert.equal(resolveFact(graph,field).type,'Array(Option(types/Name-2))');
 assert.equal(resolveFact(graph,'entities/thing').identity,'types/Name');
 assert.deepEqual(resolveFact(graph,field).canonical_values,[{id:a,wires:[a]}]);
 assert.equal(resolveFact(graph,field).doc,a);assert.equal(resolveFact(graph,field).source,a);
 assert.deepEqual(resolveFact(graph,'types/Name#values/yes').wires,[a]);
 assert.equal(resolveFact(graph,'types/Name#values/yes').value,a);
 assert(index.keys.has('types/Name#values/yes'));assert(!index.keys.has(member));
 assert.equal(index.terms.find(t=>t.kind==='Value')!.ownerValue,'Name');
 assert.equal(index.terms.find(t=>t.kind==='Value')!.key,'types/Name#values/yes');
 assert(index.knowledge.items.find(t=>t.key==='types/Name-2')!.names.includes('另一个名字'));
 assert(index.links.every(e=>!e.source.includes('%3A')&&!e.target.includes('%3A')));
 const reordered=derivePublishedKnowledge({...source as object,facts:[...(source as any).facts].reverse()},presentation,vocabulary);
 for(const id of ['Name','Name-1','Name-2'])assert.equal(resolveFact(reordered.knowledge,'types/'+id).name,resolveFact(graph,'types/'+id).name);
 assert.equal(JSON.stringify({source,presentation,vocabulary}),original);
 assert.throws(()=>derivePublishedKnowledge(publication([fact(a),fact('datasets/x',{},['types/Name'])])),/Unresolved/);
 assert.throws(()=>derivePublishedKnowledge(publication([fact(a)],[{key:'types/Name',names:[],doc:''}])) ,/presentation item/);
 console.log('Plugin type IDs: deterministic names and collision suffixes, members, nested type expressions, navigation, vocabulary, presentation and business literal preservation passed');
}
