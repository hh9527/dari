import {resolveIdentityTargetDatasets} from './dataset.ts';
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
  const ds=datasets.get(source);
  if(ds){
   const union=model?.abstractDatasetUnions?.get(ds.id);
   for(const member of union?.names??Object.keys(ds.members))columns.set(member,{source,member});
  }
  return {columns,peers:[source]};
 }

 function join(left:RowLineage,right:RowLineage):RowLineage {
  return {columns:new Map([...right.columns,...left.columns]),peers:[...left.peers,...right.peers]};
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

 // Bind role names from lexical origins. Only a checked plan can establish
 // whether the projected columns still identify one occurrence of a role.
 function endpoints(row:RowLineage):RowEndpoint[]{
  const candidates=new Map<string,RowEndpoint>();
  function add(name:string,dataset?:DatasetSymbol){
   if(dataset)candidates.set(name+'\0'+dataset.id,{name,dataset});
  }
  for(const name of row.peers)add(name,datasets.get(name));
  for(const column of row.columns.values()){
   if(!column)continue;
   const {source,member}=column;
   const dataset=datasets.get(source);
   add(source,dataset);
   if(!model||!dataset)continue;
   for(const {target,targets} of resolveIdentityTargetDatasets(dataset,model)){
    if(target.member===member)for(const peer of targets)add(source,peer);
   }
   const union=model.abstractDatasetUnions?.get(dataset.id);
   if(!union?.referenceTarget||!union.referenceKeys?.includes(member))continue;
   const target=model.abstractDatasetUnions?.get(union.referenceTarget)??
    [...model.abstractDatasetUnions?.values()??[]].find(u=>u.rowType===union.referenceTarget&&u.all);
   if(target)add(source,{id:target.id,symbol:target.id,kind:'dataset',members:{}});
  }
  return [...candidates.values()];
 }
 return {rows,groups,grouping,project,endpoints,peerOrigin,join,sourceRow};
}
