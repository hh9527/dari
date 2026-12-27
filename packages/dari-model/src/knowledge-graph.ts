import type {PolymorphicReference} from "./reference-contracts.ts";
import type { UnionSet as UnionContract, Subset } from '../../dari-core/src/model.ts';
export type UnionSet = UnionContract & {
  description?:string;
  traitCoverage?:{symbol:string;member:string;datasets:string[]}[];
};
export type { Subset };
import { isRecord } from './host.ts';
import type { KnowledgeNode } from './host.ts';

export interface KnowledgeItem { key: string; names: string[]; doc: string }
export const graphRoots = ['entities','datasets','dimension_groups','measure_groups','types','relations','tools'] as const;
export interface SemanticGraph {
  polymorphicReferences?: readonly PolymorphicReference[];
  virtualSubDatasets?: ReadonlyMap<string, Subset>;
  abstractDatasetUnions?: ReadonlyMap<string, UnionSet>;
  relationPaths?: readonly import('./relation-paths.ts').RelationPaths[];
  entities?: Record<string, Record<string, unknown>>;
  dimension_groups?: Record<string, Record<string, unknown>>;
  measure_groups?: Record<string, Record<string, unknown>>;
  datasets: Record<string, Record<string, unknown>>;
  types: Record<string, Record<string, unknown>>;
  relations: Record<string, Record<string, unknown>>;
  tools: Record<string, Record<string, unknown>>;
  items: KnowledgeItem[];
}
export const kindRoles: Record<string,string> = {Entity:'entities',DimensionGroup:'dimension_groups',MeasureGroup:'measure_groups',Binding:'bindings',Role:'roles',Dataset:'datasets',Field:'fields',Dimension:'dimensions',Measure:'measures',Ty:'types',Value:'values',Relation:'relations',TimeRole:'time_roles',BusinessLink:'business_links'};
export const encodePart = (s:string):string => encodeURIComponent(s).replace(/[!'()*]/g,c=>`%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** 独立节点 # 节点内成员；字典键始终使用原始 ID。 */
export function refPath(ref:string):string[] {
  const halves=ref.split('#');
  if (halves.length>2 || halves.some(p=>p==='')) throw new Error(`Invalid knowledge address: ${ref}`);
  const root=halves[0].split('/');
  const member=halves[1]?.split('/') ?? [];
  if (root.length!==2 || !graphRoots.includes(root[0] as typeof graphRoots[number]) || (member.length!==0 && (member.length!==2 || ![...Object.values(kindRoles),'kinds','topics'].includes(member[0])))) throw new Error(`Invalid knowledge address: ${ref}`);
  return [...root,...member].map((s,i)=>{
    if (i%2===0) return s;
    const value=decodeURIComponent(s);
    if (!value || encodePart(value)!==s) throw new Error(`Noncanonical knowledge address: ${ref}`);
    return value;
  });
}
export function resolveFact(graph:SemanticGraph,ref:string):Record<string,unknown> {
  let value:unknown=graph;
  for(const p of refPath(ref)) value=isRecord(value)&&Object.hasOwn(value,p)?value[p]:undefined;
  if(!isRecord(value)) throw new Error(`Unknown knowledge key: ${ref}`);
  return value;
}
const own=(o:Record<string,unknown>,key:string,value:unknown) => Object.defineProperty(o,key,{value,writable:true,enumerable:true,configurable:true});
const unique=(texts:unknown[])=>[...new Set(texts.filter((s):s is string=>typeof s==='string'&&s!==''))];
