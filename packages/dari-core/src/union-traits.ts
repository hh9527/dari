import {Fault,type Node} from './syntax.ts';
export function validateTraits(base:Node){
 const seen=new Set([base.path[0]]);
 for(const trait of base.traits??[]){
  const name=trait.path[0];
  if(seen.has(name))throw new Fault('Duplicate union constraint '+name,trait.at,{end:trait.end});
  seen.add(name);
 }
}

export function collectionCount(value:Node,owner:string):Node|undefined {
 if(value.k!=='call'||value.name!=='count'||value.args.length!==1)return;
 const input=value.args[0];
 if(input.k!=='ref'||input.path.length!==2||input.path[0]!==owner)return;
 const member=input.path[1];
 return {k:'collection_count',member,at:value.at,end:value.end};
}
