import {unionTraits} from './abstract-dataset-unions.ts';
import {encodePart,type SemanticGraph,type UnionSet} from './knowledge-graph.ts';
import {knowledgePoints} from './point-knowledge.ts';
import {semanticId} from './semantic-id.ts';
import {lexicalQuery,matchLexical,normalizeLexical} from './knowledge-match.ts';

const record=(v:unknown):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const fields=(texts:string[])=>texts.map(text=>({field:'name',text,weight:1}));
const unique=(texts:string[])=>[...new Set(texts)];
function extensionFields(dataset:Record<string,unknown>):string[]{
  const extension=dataset.extension;
  return record(extension)&&Array.isArray(extension.fields)?extension.fields.filter(name=>typeof name==='string'):[];
}
function traitSummary(union:UnionSet){
  const traits=unionTraits(union).map(t=>'`'+t.symbol+'`');
  return traits.length?' · Trait '+traits.join('、'):'';
}
export function datasetCatalog(graph:SemanticGraph,namespace:string,contracts:Record<string,unknown>){
  const prefix=namespace+'::';
  const unions:string[]=[],datasets:string[]=[];
  const symbol=(id:string)=>{
    const contract=contracts[id];
    return record(contract)&&typeof contract.dataset==='string'?contract.dataset:undefined;
  };
  for(const union of graph.abstractDatasetUnions?.values()??[]){
    const name=union.all??union.id;
    if(!name.startsWith(prefix))continue;
    const members=union.datasets.map(symbol).filter(Boolean).map(id=>'`'+id+'`');
    unions.push('- `'+name+'` · '+(union.names.find(n=>/\p{Script=Han}/u.test(n))??union.names[0]??union.rowType)+traitSummary(union)+
      (members.length?'\n  - '+members.join('、'):''));
  }
  for(const [id,dataset] of Object.entries(graph.datasets)){
    const name=symbol(id);
    if(!name?.startsWith(prefix))continue;
    const subset=graph.virtualSubDatasets?.get(id);
    const parent=subset&&symbol(subset.parent);
    const fields=extensionFields(dataset);
    const label=Array.isArray(dataset.names)?dataset.names[0]:undefined;
    const extension=fields.length?' · Extension `'+fields.join('`、`')+'`':'';
    datasets.push('- `'+name+'`'+(label?' · '+label:'')+(parent?' · Subset ← `'+parent+'`':'')+extension);
  }
  return [unions.length?['### UnionSet',...unions].join('\n'):'',
    datasets.length?['### Dataset 与 Subset',...datasets.sort()].join('\n'):''].filter(Boolean).join('\n\n');
}
type Points=ReturnType<typeof knowledgePoints>;
type Point=Points extends Map<string,infer P>?P:never;
type Property={name:string;field:string;dimensions:string[];measures:string[];counters:string[];types:string[]};
type Candidate={entity:string;dataset:string;subject:string;property:Property;words:string[]};
type DiscoveryIndex={points:Points;entities:Map<string,string[]>;datasets:Map<string,string[]>;datasetsByEntity:Map<string,Set<string>>;properties:Candidate[];values:Point[]};
const cache=new WeakMap<SemanticGraph,DiscoveryIndex>();
function discoveryIndex(graph:SemanticGraph):DiscoveryIndex {
  const cached=cache.get(graph);if(cached)return cached;
  const points=knowledgePoints(graph),entities=new Map<string,string[]>(),properties:Candidate[]=[];
  const datasets=new Map<string,string[]>();
  const datasetsByEntity=new Map<string,Set<string>>();
  for(const p of points.values())if(p.kind==='Entity')entities.set(p.id,p.words);
  for(const [name,dataset] of Object.entries(graph.datasets)){
    if(!Array.isArray(dataset.subjects))continue;
    const datasetId=semanticId('datasets/'+encodePart(name));
    const point=points.get(datasetId);
    const extension=extensionFields(dataset);
    datasets.set(datasetId,unique([...(point?.words??[]),...(extension.length?['Extension',...extension]:[]),...(typeof dataset.source==='string'?[dataset.source]:[])]));
    for(const subject of dataset.subjects){
      if(!record(subject)||typeof subject.entity!=='string'||typeof subject.field!=='string')throw new Error('Invalid conceptual subject in '+datasetId);
      const entity=semanticId(subject.entity),subjectField=semanticId(subject.field);
      if(!entities.has(entity)||!points.has(subjectField))throw new Error('Unresolved conceptual subject in '+datasetId);
      let datasets=datasetsByEntity.get(entity);
      if(!datasets)datasetsByEntity.set(entity,datasets=new Set());
      datasets.add(datasetId);
      for(const raw of Array.isArray(dataset.props)?dataset.props:[]){
        if(!record(raw)||typeof raw.name!=='string'||typeof raw.field!=='string'||['dimensions','measures','counters','types'].some(k=>!Array.isArray(raw[k])||raw[k].some((s:unknown)=>typeof s!=='string')))throw new Error('Invalid conceptual property in '+datasetId);
        const property:Property={name:raw.name,field:semanticId(raw.field),dimensions:raw.dimensions.map(semanticId),measures:raw.measures.map(semanticId),counters:raw.counters.map(semanticId),types:raw.types};
        const refs=[property.field,...property.dimensions,...property.measures,...property.counters];
        if(refs.some(ref=>!points.has(ref)))throw new Error('Unresolved conceptual property in '+datasetId);
        properties.push({entity,dataset:datasetId,subject:subjectField,property,words:unique([property.name,...refs.flatMap(ref=>points.get(ref)?.words??[])])});
      }
    }
  }
  const result={points,entities,datasets,datasetsByEntity,properties,values:[...points.values()].filter(p=>p.kind==='Value')};cache.set(graph,result);return result;
}
function terms(raw:unknown,key:string,optional=false):string[]{
  if(raw===undefined&&optional)return [];
  if(!Array.isArray(raw)||raw.length>12||raw.some(s=>typeof s!=='string'||!s.trim()||s.length>200))throw new Error(key+' requires an array of at most 12 nonempty terms (200 characters each)');
  return unique(raw.map(s=>s.trim()));
}
/** Conceptual discovery returns existing query addresses; it never invents joins or grants operations. */
function discoverQuery(graph:SemanticGraph,args:Record<string,unknown>){
  if(!record(args)||Object.keys(args).some(k=>!['entity','member','value'].includes(k)))throw new Error('each query accepts {entity:string,member?:[...],value?:[...]}');
  if(typeof args.entity!=='string'||!args.entity.trim()||args.entity.length>200)throw new Error('query entity requires one nonempty term (at most 200 characters)');
  const entity=[args.entity],props=terms(args.member,'member',true),values=terms(args.value,'value',true);
  const phrase=normalizeLexical(args.entity.trim());
  const matchesSymbol=(name?:string)=>name!==undefined&&[name,name.split('::').at(-1)!]
    .some(term=>normalizeLexical(term)===phrase);
  const unions=[...graph.abstractDatasetUnions?.values()??[]];
  const exact=unions.filter(union=>[union.id,union.all].some(name=>name&&normalizeLexical(name)===phrase)||
    matchesSymbol(union.rowType)||unionTraits(union).some(t=>matchesSymbol(t.symbol)));
  const abstractDatasetUnions=(exact.length?exact:unions.filter(union=>
    union.names.some(name=>normalizeLexical(name)===phrase)
  )).map(union=>({...union,datasets:union.datasets.map(id=>'datasets/'+encodePart(id))}));
  const summaryOnly=!props.length&&!values.length;
  const index=discoveryIndex(graph),matchedEntities=new Map<string,{q:string;score:number}[]>();
  const unmatched:{entity:string[];member:string[];value:string[]}={entity:[],member:[],value:[]};
  let classificationMatches: {candidate:Candidate; dimension:string; value:Point}[]=[];
  // A union alias can coincide with a subject name. Only an exact union
  // address constrains the query to its published member list.
  const scores=new Map<string,number>();
  const scopes=new Set<string>();
  const scopeKey=(entity:string,dataset:string)=>entity+'\n'+dataset;
  for(const q of exact.length?[]:entity){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.entity.push(q);continue;}
    const query=lexicalQuery(q);
    const datasetScore=new Map([...index.datasets].map(([id,words])=>[id,matchLexical(query,fields(words)).score]));
    for(const [id,words] of index.entities){
      const entityScore=matchLexical(query,fields(words)).score;
      let score=entityScore;
      for(const dataset of index.datasetsByEntity.get(id)??[]){
        const hit=Math.max(entityScore,datasetScore.get(dataset)??0);
        if(hit){
          scores.set(dataset,Math.max(hit,scores.get(dataset)??0));
          scopes.add(scopeKey(id,dataset));
        }
        score=Math.max(hit,score);
      }
      if(score)matchedEntities.set(id,[{q,score}]);
    }
    if(!matchedEntities.size){
      const exactValues=index.values.filter(value=>
        [decodeURIComponent(value.id.split('/').at(-1)!),...value.names]
          .some(name=>normalizeLexical(name.trim())===query.phrase));
      classificationMatches=index.properties.flatMap(candidate=>exactValues
        .filter(value=>candidate.property.types.includes(value.root))
        .flatMap(value=>candidate.property.dimensions
          .filter(id=>{
            const fact=index.points.get(id)!.fact;
            return fact.filterable===true&&fact.type===value.root&&fact.ops?.includes('Eq');
          })
          .map(dimension=>({candidate,dimension,value}))));
      for(const {candidate} of classificationMatches){
        scores.set(candidate.dataset,1);
        scopes.add(scopeKey(candidate.entity,candidate.dataset));
        matchedEntities.set(candidate.entity,[{q,score:1}]);
      }
      if(!classificationMatches.length&&!abstractDatasetUnions.length)unmatched.entity.push(q);
    }
  }
  const unionDatasets=new Set(abstractDatasetUnions.flatMap(union=>union.datasets));
  const candidates=index.properties.filter(p=>unionDatasets.has(p.dataset)||
    scopes.has(scopeKey(p.entity,p.dataset)));
  const selected=new Map<Candidate,{props:string[];values:{q:string;id:string;type:string;facts:Record<string,any>}[]}>();
  const select=(p:Candidate)=>{let match=selected.get(p);if(!match)selected.set(p,match={props:[],values:[]});return match;};
  if(!summaryOnly)for(const {candidate} of classificationMatches)select(candidate);
  for(const q of props){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.member.push(q);continue;}
    const query=lexicalQuery(q);
    const hits=candidates.map(p=>({p,matched:matchLexical(query,fields(p.words)).hits.length})).filter(hit=>hit.matched);
    if(!hits.length)unmatched.member.push(q);
    // Preserve fuzzy hits when a compound term has no complete match.
    const complete=hits.some(hit=>hit.matched===query.terms.length);
    for(const hit of hits)if(!complete||hit.matched===query.terms.length)select(hit.p).props.push(q);
  }
  for(const q of values){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.value.push(q);continue;}
    const query=lexicalQuery(q),hits=index.values.map(p=>({p,score:matchLexical(query,fields(p.words)).score})).filter(h=>h.score>0&&candidates.some(c=>c.property.types.includes(h.p.root))).sort((a,b)=>b.score-a.score||compare(a.p.id,b.p.id));
    if(!hits.length)unmatched.value.push(q);
    for(const hit of hits)for(const p of candidates)if(p.property.types.includes(hit.p.root))select(p).values.push({q,id:hit.p.id,type:hit.p.root,facts:hit.p.fact});
  }
  const results=[...selected].map(([p,matched])=>({
    ...p.property,entity:p.entity,dataset:p.dataset,subject:p.subject,matched,
    classifications:classificationMatches.filter(match=>match.candidate===p).map(({dimension,value})=>({dimension,variant:decodeURIComponent(value.id.split('/').at(-1)!)})),
    entries:unique([...p.property.dimensions,...p.property.measures,...p.property.counters]).map(id=>{
      const fact=index.points.get(id)!.fact;
      const type=typeof fact.type==='string'?fact.type
        :['Count','CountDistinct'].includes(fact.aggregate)?'Int'
        :typeof fact.output_type==='string'?({Integer:'Int',Number:'Float',Text:'String',Boolean:'Bool'} as Record<string,string>)[fact.output_type]??fact.output_type
        :p.property.types.length===1?p.property.types[0]:'未声明类型';
      const label=index.points.get(id)!.names.find(name=>name!==p.property.name);
      return {id,type,...(label?{label}:{}),kind:id.includes('/dimensions/')?'dimension':'measure'};
    })
  })).sort((a,b)=>(scores.get(b.dataset)??0)-(scores.get(a.dataset)??0)||compare(a.entity+'/'+a.dataset+'/'+a.name,b.entity+'/'+b.dataset+'/'+b.name));
  const datasets=summaryOnly
    ? [...scores.keys()].filter(id=>!unionDatasets.has(id)).sort((a,b)=>scores.get(b)!-scores.get(a)!||compare(a,b))
    : [];
  const extensions=unique([...datasets,...results.map(result=>result.dataset)]).flatMap(dataset=>{
    const fields=extensionFields(graph.datasets[decodeURIComponent(dataset.slice('datasets/'.length))]);
    return fields.length?[{dataset,fields}]:[];
  });
  return {extensions,abstractDatasetUnions,entities:[...matchedEntities].map(([id,matched])=>({id,matched})),datasets,results,unmatched};
}

export function discoverConcepts(graph:SemanticGraph,args:Record<string,unknown>){
  if(!record(args)||Object.keys(args).some(k=>k!=='queries')||!Array.isArray(args.queries)||!args.queries.length||args.queries.length>12)throw new Error('discover accepts {queries:[{entity:string,member?:[...],value?:[...]}]} with 1..12 queries');
  return {queries:args.queries.map(query=>{
    if(!record(query))throw new Error('each discovery query must be an object');
    return {query,...discoverQuery(graph,query)};
  })};
}

export function renderConcepts(_args:unknown,value:{data:ReturnType<typeof discoverConcepts>;contracts?:Record<string,{dataset?:string;parentType?:string;rowType?:string;symbol?:string;type?:string;variants?:string[]}>}){
  const lines:string[]=[];
  const contracts=value.contracts??{};
  const queries=value.data.queries;
  const unions=new Map(queries.flatMap(query=>query.abstractDatasetUnions.map(union=>[union.id,union] as const)));
  for(const union of unions.values()){
    const summary=union.description?.split(/[。\n]/)[0]??union.names[0];
    const target=union.referenceTarget?' → `'+union.referenceTarget+'`':'';
    lines.push('- `'+(union.all??union.id)+'` · UnionSet · '+summary+target+traitSummary(union));
  }
  const extensions=new Map(queries.flatMap(query=>query.extensions.map(e=>[e.dataset,e.fields] as const)));
  const hits=new Map<string,Set<string>>();
  const details=new Set<string>();
  for(const query of queries)for(const item of query.results){
    details.add(item.dataset);
    const dataset=item.entries.map(entry=>contracts[entry.id]?.dataset).find(Boolean)??item.dataset;
    const names=hits.get(dataset)??new Set<string>();
    if(extensions.has(item.dataset))names.add('Extension');
    for(const {dimension,variant} of item.classifications){
      const contract=contracts[dimension];
      const symbol=contract?.variants?.find(name=>name.endsWith('::'+variant));
      if(contract?.symbol&&symbol)names.add('`'+contract.symbol+' == '+symbol+'`');
    }
    for(const entry of item.entries){
      const contract=contracts[entry.id];
      if(!contract?.symbol){
        names.add('- '+entry.kind+' '+entry.id+': '+entry.type);
        continue;
      }
      const symbol=contract.rowType?contract.rowType+'::'+contract.symbol:contract.symbol;
      const label=entry.label&&entry.label!==contract.symbol?' '+entry.label.replace(/[\r\n`]/g,' '):'';
      names.add('`'+symbol+'`'+label);
    }
    if(names.size)hits.set(dataset,names);
  }
  for(const [dataset,names] of hits)lines.push('- `'+dataset+'` · '+[...names].join('、'));
  for(const id of unique(queries.flatMap(query=>query.datasets))){
    if(details.has(id))continue;
    const contract=contracts[id];
    const type=contract?.parentType?'Subset('+contract.parentType+')':contract?.rowType?'Dataset('+contract.rowType+')':'';
    const fields=extensions.get(id);
    lines.push('- `'+(contract?.dataset??id)+'`'+(type?' · '+type:'')+(fields?' · Extension `'+fields.join('`、`')+'`':''));
  }
  if(!lines.length)lines.push('未找到匹配项。');
  return [{type:'text' as const,text:lines.join('\n')}];
}
