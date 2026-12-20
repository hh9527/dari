import {evidenceMembers} from './dataset.ts';
import type {DatasetSymbol,ModelCheckPort} from './model.ts';
import type {Node} from './syntax.ts';

// A source is a lexical node, not a dataset id. Two occurrences of the same
// dataset cannot contribute different parts of a composite identity.
type Origin = {source:string; member:string};
type Columns = Map<string,Origin|undefined>;
export type RowLineage = {
 columns:Columns;
 peers:string[];
};
export type RowEndpoint = {
 dataset:DatasetSymbol;
 name:string;
 keys:Map<string,string>;
 rank:0|1|2;
};

export function rowLineage(datasets:ReadonlyMap<string,DatasetSymbol>,sources:ReadonlyMap<string,string>,model?:ModelCheckPort){
 const rows=new Map<string,RowLineage>();
 const groups=new Map<string,Columns>();

 function origin(value:Node,current?:string,projected?:RowLineage,activeGroup?:Columns):Origin|undefined {
  if(value.k==='call'&&['allow_none','deny_none'].includes(value.name))
   return value.args[0]&&origin(value.args[0],current,projected,activeGroup);
  if(value.k==='projection'&&value.path.length===1&&!value.path[0].endsWith('?')){
   const col=value.path[0];
   if(activeGroup)return activeGroup.get(col);
   if(projected)return projected.columns.has(col)?projected.columns.get(col):peerOrigin(projected,col)??undefined;
   const source=current&&(sources.get(current)??current);
   if(source&&datasets.has(source))return {source,member:col};
   return;
  }
  if(value.k!=='ref'||value.path.length<2)return;
  const [name,...path]=value.path;
  const group=groups.get(name);
  if(group)return group.get(path.join('.'));
  const row=rows.get(name);
  if(row)return row.columns.has(path[0])?row.columns.get(path[0]):peerOrigin(row,path[0])??undefined;
  if(projected?.peers.includes(name))return {source:name,member:path[0]};
  const source=sources.get(name)??name;
  if(datasets.has(source))return {source,member:path[0]};
 }

 function peerOrigin(row:RowLineage,member:string){
  const matches=row.peers.filter(peer=>{
   const ds=datasets.get(peer);
   return ds&&Object.hasOwn(ds.members,member);
  });
  if(matches.length>1)return null;
  if(matches.length===1)return {source:matches[0],member};
 }

 function sourceRow(source:string):RowLineage {
  const columns:Columns=new Map();
  for(const member of evidenceMembers(datasets.get(source)))columns.set(member,{source,member});
  return {columns,peers:[]};
 }

 function join(left:RowLineage,right:RowLineage,identityMatch:boolean):RowLineage {
  const columns=new Map([...right.columns,...left.columns]);
  // Only an inner identity match with a single role on each side identifies
  // both occurrences. Outer joins and named edges keep independent roles.
  if(identityMatch){
   const a=endpoints(left),b=endpoints(right);
   if(a.length===1&&b.length===1&&a[0].dataset.id===b[0].dataset.id){
    for(const [alias,column] of columns){
     if(column?.source===b[0].name)columns.set(alias,{...column,source:a[0].name});
    }
   }
  }
  // A shared join key is emitted once, using the left column's provenance.
  return {columns,peers:[...left.peers,...right.peers]};
 }

 function grouping(arg:Node,current?:string,projected?:RowLineage,parentGroup?:Columns):Columns {
  const columns:Columns=new Map();
  function add(name:string,value:Node):void{
   if(value.k==='call'&&['deny_none','allow_none'].includes(value.name)&&value.args.length===1)return add(name,value.args[0]);
   if(value.k==='object'){
    for(const field of value.fields)add(name?name+'.'+field.name:field.name,field.value);
   }else if(value.k==='projection'&&value.path.length===1&&!value.path[0].endsWith('?')){
    columns.set(name||value.path[0],origin(value,current,projected,parentGroup));
   }else if(value.k==='ref'&&value.path.length===1){
    const source=sources.get(value.path[0])??value.path[0];
    const row=rows.get(value.path[0]);
    if(row){
     for(const [key,column] of row.columns)columns.set(name?name+'.'+key:key,column);
     return;
    }
    const keys=datasets.get(source)?.identityKeys??[];
    if(name&&keys.length===1)columns.set(name,{source,member:keys[0]});
    for(const member of keys){
     columns.set(name?name+'.'+member:member,{source,member});
    }
   }else columns.set(name,origin(value,current,projected,parentGroup));
  }
  add('',arg);
  // A unique flat spelling denotes the same component as the nested key.
  // Never substitute a component for a declared top-level field.
  const flat:Columns=new Map();
  for(const field of arg.fields??[]){
   const value=field.value;
   const record=value.k==='call'&&['deny_none','allow_none'].includes(value.name)?value.args[0]:value;
   for(const part of record?.fields??[]){
    const key=part.name;
    flat.set(key,flat.has(key)?undefined:columns.get(field.name+'.'+key));
   }
  }
  for(const [key,column] of flat)if(!columns.has(key))columns.set(key,column);
  return columns;
 }

 function project(record:Node,current?:string,projected?:RowLineage,group?:Columns):RowLineage {
  const columns:Columns=new Map();
  for(const field of record?.fields??[])columns.set(field.name,origin(field.value,current,projected,group));
  return {columns,peers:[]};
 }

 // Candidates only. All proof and validation (nullability, key provenance,
 // compatibility, and multiplicity) live in lab-ontology.
 function endpoints(row:RowLineage):RowEndpoint[]{
  const bySource=new Map<string,Map<string,string>>();
  for(const [alias,column] of row.columns){
   if(!column)continue;
   const keys=bySource.get(column.source)??new Map<string,string>();
   if(!keys.has(column.member))keys.set(column.member,alias);
   bySource.set(column.source,keys);
  }
  const result:RowEndpoint[]=row.peers
   .filter(peer=>datasets.has(peer))
   .map(peer=>({dataset:datasets.get(peer)!,name:peer,keys:new Map<string,string>(),rank:0}));
  const primarySeen=new Set<string>();
  for(const [name,keys] of bySource){
   const dataset=datasets.get(name);
   if(!dataset)continue;
   if(dataset.identityKeys?.length&&dataset.identityKeys.every(key=>keys.has(key))){
    primarySeen.add(name+'\0'+dataset.id);
    result.push({dataset,name,keys,rank:0});
   }
  }
  if(model){
   const concreteDatasets=Object.values(model.datasets).filter(ds=>!model.virtualSubDatasets?.has(ds.id));
   for(const [alias,column] of row.columns){
    if(!column)continue;
    const sourceDs=datasets.get(column.source);
    const target=sourceDs?.identityTargets?.find(t=>t.member===column.member&&(t.role==='subject'||t.role==='reference'));
    if(!target)continue;
    for(const targetDs of concreteDatasets){
     if(targetDs.identityKeys?.length!==1)continue;
     const targetKey=targetDs.identityKeys[0];
     if(!targetDs.identityTargets?.some(t=>t.member===targetKey&&t.role==='record'&&t.logical===target.logical))continue;
     if(primarySeen.has(column.source+'\0'+targetDs.id))continue;
     result.push({
      dataset:targetDs,
      name:column.source,
      keys:new Map([[targetKey,alias]]),
      rank:target.role==='subject'?1:2,
     });
    }
   }
   for(const [name,keys] of bySource){
    const sourceDs=datasets.get(name);
    if(!sourceDs)continue;
    const union=model.abstractDatasetUnions?.get(sourceDs.id);
    if(!union?.referenceKeys?.length||!union.referenceTarget)continue;
    if(!union.referenceKeys.every(key=>keys.has(key)))continue;
    const targetUnion=model.abstractDatasetUnions?.get(union.referenceTarget)??
     [...model.abstractDatasetUnions?.values()??[]].find(u=>u.rowType===union.referenceTarget&&u.all);
    if(!targetUnion?.identityKeys?.length||targetUnion.identityKeys.length!==union.referenceKeys.length)continue;
    const targetKeys=new Map(targetUnion.identityKeys.map((k,i)=>[k,keys.get(union.referenceKeys![i])!]));
    result.push({
     dataset:{id:targetUnion.id,symbol:targetUnion.id,kind:'dataset',identityKeys:targetUnion.identityKeys,members:{}},
     name,
     keys:targetKeys,
     rank:union.subjectKeys?.length?1:2,
    });
   }
  }
  return result;
 }
 return {rows,groups,grouping,project,endpoints,peerOrigin,join,sourceRow};
}
