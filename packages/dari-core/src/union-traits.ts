import {Fault,type Node} from './syntax.ts';
import type {UnionSet} from './model.ts';

type Member=NonNullable<UnionSet['members']>[number];

export function validateTraits(base:Node,scopes:UnionSet[]){
 const seen=new Set([base.path[0]]);
 for(const trait of base.traits??[]){
  const name=trait.path[0];
  if(seen.has(name))throw new Fault('Duplicate union constraint '+name,trait.at,{end:trait.end});
  seen.add(name);
  if(!scopes.some(scope=>scope.members?.some(member=>implementsTrait(member,trait))))
   throw new Fault(base.path[0]+' 未发布能力 '+name,trait.at,{code:'union-trait',end:trait.end});
 }
}

function implementsTrait(member:Member|undefined,trait:Node){
 return member?.traits?.some(([name])=>name===trait.path[0]);
}

export function collectionCount(value:Node,owner:string,members:Member[]):Node|undefined {
 if(value.k!=='call'||value.name!=='count'||value.args.length!==1)return;
 const input=value.args[0];
 if(input.k!=='ref'||input.path.length!==2||input.path[0]!==owner)return;
 const member=input.path[1];
 const declaration=members.flatMap(m=>m.traits??[]).find(([,field])=>field===member);
 if(!declaration)return;
 return {k:'collection_count',member,at:value.at,end:value.end};
}
