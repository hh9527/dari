import {isRecord} from './host.ts';

export type PolymorphicReference = {
  datasetId:string;
  dataset:string;
  member:string;
  discriminator:string;
  resolved:string;
  description:string;
  targets:{relation:string;dataset:string;identity:string;kind:string}[];
};

const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
export function readReferences(raw:unknown,hasDataset:(id:string)=>boolean):PolymorphicReference[]{
  if(!Array.isArray(raw))throw Error('Invalid polymorphic references');
  const keys=new Set<string>();
  return raw.map(ref=>{
    if(!isRecord(ref)||!text(ref.datasetId)||!hasDataset(ref.datasetId)||!text(ref.dataset)||
      !text(ref.member)||!text(ref.discriminator)||!text(ref.resolved)||!text(ref.description)||
      !Array.isArray(ref.targets)||!ref.targets.length)throw Error('Invalid polymorphic reference');
    const key=ref.datasetId+'::'+ref.member;
    if(keys.has(key))throw Error('Duplicate polymorphic reference '+key);
    keys.add(key);
    const targets=ref.targets.map(target=>{
      if(!isRecord(target)||!text(target.relation)||!text(target.dataset)||!text(target.identity)||!text(target.kind))
        throw Error('Invalid reference target for '+key);
      return {relation:target.relation,dataset:target.dataset,identity:target.identity,kind:target.kind};
    });
    return {datasetId:ref.datasetId,dataset:ref.dataset,member:ref.member,description:ref.description,
      discriminator:ref.discriminator,resolved:ref.resolved,targets};
  });
}

export function referenceLines(ref:PolymorphicReference):string[]{
  return ['- 多态引用 `'+ref.dataset+'::'+ref.member+'`，判别字段 `'+ref.discriminator+'`，解析结果 `'+ref.resolved+'`',
    '  '+ref.description,
    ...ref.targets.map(t=>'  - `'+t.kind+'` → `'+t.dataset+'::'+t.identity+'`，经 `'+t.relation+'`')];
}

export function matchCount(cardinality:unknown){
  switch(cardinality){
    case 'One':return '恰好一个';
    case 'Optional':return '至多一个';
    case 'Many0':return '零个或多个';
    case 'Many1':return '至少一个';
    default:return '数量未声明的';
  }
}
