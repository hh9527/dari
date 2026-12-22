import type {UnionSet, DatasetSymbol, IdentityTarget, ModelCheckPort} from './model.ts';
import {Fault,type Node} from './syntax.ts';

// Lexical view of the Dataset. The model checks types, grain, identities and
// bounds on the same input tree, before rendering an execution plan.
export type Dataset = {
 schema:'members'|'columns';
 // An already aligned row survives selection, but not an authored projection.
 alignedType?:string;
 columns?:ReadonlySet<string>;
 container:'table'|'option'|'one'|'scalar'|'pivot'|'viewport';
 counts?:'page'|'partition';
};

// A reference supports matching but never makes a row unique. A subject
// partitions observations without determining their measured attributes.
export function datasetKeys(union:UnionSet|undefined){
 return union?.subjectKeys??union?.identityKeys;
}

// Internal projections must retain the evidence needed by later consumers.
// A reference or observation subject supplies match columns, never uniqueness.
export function evidenceMembers(dataset?:DatasetSymbol,union?:UnionSet,includeTargets=true){
 const members=new Set([
  ...dataset?.identityKeys??[],
  ...union?.identityKeys??[],
  ...union?.subjectKeys??[],
  ...union?.referenceKeys??[],
 ]);
 for(const dimension of dataset?.dimensions??[]){
  if(dimension.lookup_domain&&dimension.lookup_identity){
   members.add(dimension.lookup_domain);
   members.add(dimension.lookup_identity);
  }
 }
 if(includeTargets)for(const target of dataset?.identityTargets??[]){
  const member=dataset?.members[target.member];
  if(member?.kind==='dimension'&&member.capabilities?.projectable!==false)members.add(target.member);
 }
 return members;
}

export function resolveIdentityTargetDatasets(
 dataset:DatasetSymbol|undefined,
 model:ModelCheckPort,
):{target:IdentityTarget & {role:'subject'|'reference'};targets:DatasetSymbol[]}[]{
 if(!dataset?.identityTargets?.length)return [];
 const concrete=Object.values(model.datasets).filter(d=>!model.virtualSubDatasets?.has(d.id));
 const results:{target:IdentityTarget & {role:'subject'|'reference'};targets:DatasetSymbol[]}[]=[];
 for(const target of dataset.identityTargets){
  if(target.role!=='subject'&&target.role!=='reference')continue;
  const seen=new Set<string>();
  const targets:DatasetSymbol[]=[];
  for(const d of concrete){
   if(d.identityKeys?.length!==1||seen.has(d.id))continue;
   if(!d.identityTargets?.some(t=>t.member===d.identityKeys![0]&&t.role==='record'&&t.logical===target.logical))continue;
   seen.add(d.id);
   targets.push(d);
  }
  if(targets.length)results.push({target:target as IdentityTarget & {role:'subject'|'reference'},targets});
 }
 return results;
}

export const sourceDataset:Dataset={schema:'members',container:'table'};
export const columnDataset:Dataset={schema:'columns',container:'table'};

export function joinDataset(left:Dataset,right:Dataset):Dataset {
 const columns=left.columns&&right.columns?new Set([...left.columns,...right.columns]):undefined;
 return {...columnDataset,columns};
}

export function inferDataset(input:Dataset,operation:Node):Dataset {
 if(input.container!=='table'&&!(input.container==='pivot'&&operation.name==='fit_to_view'))throw new Fault(input.container==='pivot'?'pivot is terminal or followed by fit_to_view()':input.container==='viewport'?'fit_to_view() must end the query':input.container==='scalar'?'count and count_distinct return Int directly and must end the query':input.container==='one'?'into_one must end the query':'into_opt must end the query',operation.at);
 const name=operation.name;
 if(input.counts&&!['project','order_by','into_opt','into_one','lookup_identity','pivot'].includes(name)){
  if(input.counts==='partition'&&['top','truncate'].includes(name))return input;
  const alternative=input.counts==='page'?'top':'top_per';
  throw new Fault('截取后不能执行 '+name+'，该操作可能改变计数对应的行集',operation.at,{
   code:'remote-ranked-filter',end:operation.end,
   reason:'截取计数对应当前页面。',
   suggestion:'若需要全量输入，将截取移到最终展示分支。仅对入选行继续计算时用 '+alternative+'。见 faq::INTERMEDIATE_QUERY。'
  });
 }
 switch(name){
  case 'project':{
   const fields=operation.args[0]?.fields;
   const columns=fields?new Set<string>(fields.map((field:Node)=>field.name)):undefined;
   return {...columnDataset,columns,counts:input.counts};
  }
  case 'lookup_identity':{
   const label=operation.args[2];
   if(!input.columns||label?.k!=='literal'||typeof label.value!=='string')return input;
   return {...input,columns:new Set([...input.columns,label.value])};
  }
  case 'connect':case 'group_by':return {...input,alignedType:undefined};
  case 'cast_as':case 'wide_per':return columnDataset;
  case 'count_distinct':return {...columnDataset,columns:new Set(['count']),container:'scalar'};
  case 'truncate':return {...input,counts:'page'};
  case 'truncate_per':return {...input,counts:'partition'};
  case 'pivot':return {...input,container:'pivot'};
  case 'fit_to_view':return {...input,container:'viewport'};
  case 'into_opt':return {...input,container:'option'};
  case 'into_one':return {...input,container:'one'};
  case 'into_scalar':return {...input,container:'scalar'};
  default:return input;
 }
}
