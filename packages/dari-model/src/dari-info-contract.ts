import {encodePart} from './knowledge-graph.ts';
import {publicSymbols,resolveUnionFieldType} from './public-symbols.ts';
import {unionTraits} from './abstract-dataset-unions.ts';
import {semanticId} from './semantic-id.ts';
import {resolveIdentityTargetDatasets,sharedTypes,show,type Type} from '@local/dari-core';
import type {MemberSymbol,ModelCheckPort} from '@local/dari-core';

export type InfoPoint={id:string;kind:string;symbol?:string;member?:string;dataset?:string;dimension?:string;measure?:string;relation?:string;type?:string;variant?:string;datasets?:string[];members?:{id:string;kind:string}[]};
function omitUndefined<T extends Record<string,unknown>>(value:T):Partial<T>{
 return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined)) as Partial<T>;
}
/** Resolve exact knowledge identities against published contracts, never derive symbols from IDs. */
export function infoContracts(model:ModelCheckPort,points:InfoPoint[]){
 const typeId=(name:string|undefined)=>!name?undefined:name.startsWith('types/')?semanticId(name):semanticId('types/'+encodePart(name));
 const datasets=Object.values(model.datasets),relations=Object.values(model.relations??{});
 const qTypes=model?.quantityTypes??sharedTypes;
 const typeContract=(type:Type,includeLabels=false):any=>{
  const nullable=type.kind==='option',base=nullable?type.inner!:type;
  if(base.displayName?.startsWith('Reference('))return {type:show(type)};
  const builtin=base.name!==undefined&&Object.hasOwn(qTypes,base.name);
  const names=Object.entries(builtin?{}:model.types??{}).filter(([,t])=>t===base).map(([name])=>name).sort((a,b)=>a.length-b.length||a.localeCompare(b));
  const symbol=base.displayName && names.includes(base.displayName)?base.displayName:names[0];
  const convertTargets=base.conversionUnit?.quantity?Object.values(qTypes)
   .filter((t):t is Type&{name:string}=>t.kind==='nominal'&&typeof t.name==='string'&&t.inner?.kind==='scalar'&&t.inner.name==='Float'&&t.conversionUnit?.quantity===base.conversionUnit!.quantity&&t.name!==base.name)
   .map(t=>t.name).sort():[];
  return {type:nullable?'Option('+(symbol??show(base))+')':symbol??show(base),...(symbol?{typeSymbol:symbol}:{}),...(base.semantic?{semantic:base.semantic}:{}),...(base.measure?{measure:base.measure}:{}),...(convertTargets.length?{convertTargets}:{}),...(base.presentation?{presentation:base.presentation}:{}),...(base.codec?.operations?{calculations:base.codec.operations}:{}),...(symbol&&base.codec?.variants?{variants:base.codec.variants.map(name=>symbol+'::'+name)}:{}),
   ...(includeLabels&&symbol&&base.kind==="nominal"&&!base.codec?.variants&&base.inner?.kind==="scalar"?{representation:show(base.inner)}:{}),
   ...((includeLabels||(base.codec?.variants&&base.codec.variants.length<=8))&&base.codec?.variantLabels?{variantLabels:base.codec.variantLabels}:{})};
 };
 const memberContract=(m:MemberSymbol)=>({symbol:m.symbol,kind:m.kind,...(m.observation?{observation:true}:{}),...(m.latest?{latest:true}:{}),
  ...(m.capabilities?{capabilities:m.capabilities}:{}),...typeContract(m.type)});
 return Object.fromEntries(points.map(point=>{
  if(point.kind==='UnionSet'&&point.symbol){
   const cast=model.castTargets?.get(point.symbol);
   if(!cast)return [point.id,{available:false}];
   const scope=[...model.abstractDatasetUnions?.values()??[]].find(u=>u.rowType===point.symbol&&u.all);
   const fieldEntry=(field:{name:string;type_name:string},kind:'dimension'|'measure')=>{
    const resolvedType=resolveUnionFieldType(model,scope,field);
    const base=resolvedType.match(/^Option\((.+)\)$/)?.[1]??resolvedType;
    const t=model.types?.[base];
    const variantLabels=t?.codec?.variants&&t.codec.variants.length<=8&&t.codec.variantLabels?t.codec.variantLabels:undefined;
    return {name:field.name,kind,type:resolvedType,...(variantLabels?{variantLabels}:{})};
   };
   return [point.id,{unionFields:[...cast.dimensions.map(d=>fieldEntry(d,'dimension')),...cast.measures.map(m=>fieldEntry(m,'measure'))]}];
  }
  if(point.kind==='DatasetSymbol'&&point.symbol){
   const dataset=datasets.find(item=>item.symbol===point.symbol);
   return [point.id,dataset?{knowledgeId:semanticId('datasets/'+encodeURIComponent(dataset.id))}:{available:false}];
  }
  if(point.kind==='Symbol'&&point.symbol){
   const qualified=point.member?point.symbol+'::'+point.member:point.symbol;
   const facts=publicSymbols(model).get(qualified);
   if(facts?.knowledgeId)return [point.id,{knowledgeId:facts.knowledgeId}];
   if(facts?.kind)return [point.id,{typeContract:{symbol:qualified,...facts}}];
   const type=model.types?.[point.symbol];
   const cast=model.castTargets?.get(point.symbol);
   const scopes=[...model.abstractDatasetUnions?.values()??[]].filter(item=>item.rowType===point.symbol);
   const union=scopes.find(item=>item.all);
   const short=point.symbol.split('::').at(-1)!;
   const shared=!point.member&&!type&&!cast
    ?(Object.hasOwn(qTypes,point.symbol)?qTypes[point.symbol]:Object.hasOwn(qTypes,short)?qTypes[short]:undefined)
    :undefined;
   if(shared){
    const baseContract=typeContract(shared,true);
    const convertTargets=shared.conversionUnit?.quantity?Object.values(qTypes)
     .filter((t):t is Type&{name:string}=>t.kind==='nominal'&&typeof t.name==='string'&&t.inner?.kind==='scalar'&&t.inner.name==='Float'&&t.conversionUnit?.quantity===shared.conversionUnit!.quantity&&t.name!==shared.name)
     .map(t=>t.name).sort():[];
    return [point.id,{typeContract:{...baseContract,type:shared.name??show(shared),typeSymbol:shared.name??show(shared),
     ...(shared.conversionUnit?{conversionUnit:shared.conversionUnit}:{}),
     ...(convertTargets.length?{convertTargets}:{}),
     ...(shared.inner?{representation:show(shared.inner)}:{})}}];
   }
   const knowledgeId=type&&typeId(type.name);
   const memberList=union?{symbol:union.all,source:union.id,identityKeys:union.identityKeys??[],traits:unionTraits(union).map(t=>t.symbol),scopes:scopes.filter(item=>!item.all).map(item=>item.id),members:union.datasets.map(id=>datasets.find(d=>d.id===id)?.symbol??id)}:undefined;
   return [point.id,{...(knowledgeId?{knowledgeId}:{}),...(!point.member&&cast?{typeContract:{type:point.symbol,cast,...(memberList?{memberList}:{})}}:!point.member&&type?{typeContract:typeContract(type,true)}:{})}];
  }
  const dataset=datasets.find(d=>d.id===point.dataset);
  let value:unknown;
  if(point.relation){
   const relation=relations.find(r=>r.id===point.relation)??model.inheritedRelations?.find(r=>r.id===point.relation);
   if(relation)value=omitUndefined({...relation,
    symbol:relation.symbol.includes('::')?relation.symbol:(relation.inherited_from??relation.symbol),
    from:datasets.find(d=>d.id===relation.from)?.symbol??relation.from,
    to:datasets.find(d=>d.id===relation.to)?.symbol??relation.to});
  }
  else if(dataset){
   const id=point.dimension??point.measure;
   const source={dataset:dataset.symbol,...(dataset.rowType?{rowType:dataset.rowType}:{})};
   const castTargets=[...model.castTargets??[]].filter(([,cast])=>cast.sources.includes(dataset.symbol)).map(([target])=>target);
   if(id!==undefined){
    const member=Object.values(dataset.members).find(m=>m.id===id&&m.kind===(point.dimension?'dimension':'measure'));
    if(member){
     const dimensions=dataset.dimensions?.filter(d=>d.keys.includes(member.symbol));
     value={...source,...memberContract(member),castTargets,...(dimensions?.length?{dimensions}:{})};
    }
   }
   else if(point.kind==='Field'&&point.members)value={...source,members:Object.values(dataset.members).filter(m=>point.members!.some(p=>p.kind===m.kind&&p.id===m.id)).map(memberContract)};
   else if(point.kind==='Dataset'){
    const datasetSymbol=(id:string)=>datasets.find(d=>d.id===id)?.symbol??id;
    const directRelations=model.virtualSubDatasets?.has(dataset.id)
     ?relations.filter(r=>!r.inherited_from&&(r.from===dataset.id||r.to===dataset.id))
        .map(r=>({symbol:r.symbol,from:datasetSymbol(r.from),to:datasetSymbol(r.to),fromCardinality:r.fromCardinality,toCardinality:r.toCardinality})):undefined;
    const inheritedRelations=model.virtualSubDatasets?.has(dataset.id)
     ?model.inheritedRelations?.flatMap(r=>r.inherited_from&&(r.from===dataset.id||r.to===dataset.id)
       ?[{symbol:r.inherited_from,from:datasetSymbol(r.from),to:datasetSymbol(r.to)}]:[]) : undefined;
    const alignments=[...model.abstractDatasetUnions?.values()??[]].flatMap(union=>{
     if(!union.all||!union.rowType)return [];
     const member=union.members?.find(m=>m.dataset===dataset.id);
     const fields=member?.fields.filter(([target,source])=>source&&source!==target&&Object.hasOwn(dataset.members,source));
     return fields?.length?[{target:union.rowType,fields}]:[];
    });
    const subset=model.virtualSubDatasets?.get(dataset.id);
    const parentType=subset&&datasets.find(d=>d.id===subset.parent)?.rowType;
    const byId=new Map<string,typeof relations[number]>();
    for(const r of [...relations,...(model.inheritedRelations??[])]){
     if(!byId.has(r.id)||relations.some(pub=>pub.symbol===r.symbol))byId.set(r.id,r);
    }
    const navigations:{role:string;peer:string;cardinality:string;relation:string;coverage?:{absent:string[];unmodeled:string[]}}[]=[];
    for(const r of byId.values()){
     if(r.from===dataset.id&&r.fromRole)navigations.push({role:r.fromRole,peer:datasetSymbol(r.to),cardinality:r.toCardinality,relation:r.symbol});
     if(r.to===dataset.id&&r.toRole)navigations.push({role:r.toRole,peer:datasetSymbol(r.from),cardinality:r.fromCardinality,relation:r.symbol});
    }
    for(const union of model.abstractDatasetUnions?.values()??[]){
     if(!union.all||!union.members)continue;
     for(const edge of union.relations??[]){
      if(edge.peer===dataset.id&&edge.toRole){
       const byMember=new Map(edge.members.map(m=>[m.dataset,m]));
       const absent:string[]=[],unmodeled:string[]=[];
       for(const id of union.datasets){
        const m=byMember.get(id);
        if(!m)unmodeled.push(datasetSymbol(id));
        else if(m.absent)absent.push(datasetSymbol(id));
       }
       const coverage=absent.length||unmodeled.length?{absent,unmodeled}:undefined;
       navigations.push({role:edge.toRole,peer:union.all,cardinality:edge.cardinality?.from??'Optional',relation:edge.symbol,...(coverage?{coverage}:{})});
      }
     }
    }
    navigations.sort((a,b)=>a.role.localeCompare(b.role));
    const evidenceSeen=new Set<string>();
    const evidenceTargets:{member:string;role:'subject'|'reference';nullable:boolean;targets:string[]}[]=[];
    for(const {target,targets:targetDatasets} of resolveIdentityTargetDatasets(dataset,model)){
     const targets=[...new Set(targetDatasets.map(d=>d.symbol))].sort();
     const key=target.role+'\0'+target.member+'\0'+targets.join(',');
     if(evidenceSeen.has(key))continue;
     evidenceSeen.add(key);
     evidenceTargets.push({member:target.member,role:target.role as 'subject'|'reference',nullable:dataset.members[target.member]?.type?.kind==='option',targets});
    }
    evidenceTargets.sort((a,b)=>(a.role===b.role?0:a.role==='subject'?-1:1)||a.member.localeCompare(b.member));
    value={...source,...(parentType?{parentType}:{}),
     ...(alignments.length?{alignments}:{}),
     ...(dataset.grainKeys?{grainKeys:dataset.grainKeys}:{}),
     ...(dataset.identityKeys?{identityKeys:dataset.identityKeys}:{}),
     ...(dataset.dimensions?{dimensions:dataset.dimensions}:{}),
     castTargets,members:Object.values(dataset.members).map(memberContract),
     relations:relations.filter(r=>r.from===dataset.id||r.to===dataset.id).map(omitUndefined),
     ...(evidenceTargets.length?{evidenceTargets}:{}),
     ...(navigations.length?{navigations}:{}),
     ...(directRelations?.length?{directRelations}:{}),
     ...(inheritedRelations?.length?{inheritedRelations}:{})};
   }
  }else if(point.datasets)value={datasets:point.datasets.flatMap(id=>datasets.filter(d=>d.id===id).map(d=>({id:d.id,symbol:d.symbol})))};
  else if(point.type){const type=Object.values(model.types??{}).find(t=>typeId(t.name)===point.type);if(type){const c=typeContract(type,true);if(point.variant){if(type.codec?.variants?.includes(point.variant)&&c.typeSymbol)value={symbol:c.typeSymbol+'::'+point.variant,type:c.type};}else value=c;}}
  return [point.id,value??{available:false}];
 }));
}
