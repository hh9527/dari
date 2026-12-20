import {isRecord} from './host.ts';

export type RelationPaths={symbol:string;from:string;to:string;fromRole?:string;toRole?:string;description:string;paths:[string,string][]};
export function readRelationPaths(raw:unknown):RelationPaths[]{
  if(!Array.isArray(raw))throw Error('Invalid relationship paths');
  const seen=new Set<string>();
  return raw.map(entry=>{
    if(!isRecord(entry)||typeof entry.symbol!=='string'||!entry.symbol||seen.has(entry.symbol)||
       typeof entry.from!=='string'||!entry.from||typeof entry.to!=='string'||!entry.to||
       typeof entry.description!=='string'||!Array.isArray(entry.paths)||!entry.paths.length||
       entry.paths.some(pair=>!Array.isArray(pair)||pair.length!==2||pair.some(value=>typeof value!=='string'||!value)))
      throw Error('Invalid relationship path declaration');
    seen.add(entry.symbol);
    return {
      symbol:entry.symbol,from:entry.from,to:entry.to,
      ...(typeof entry.from_role==='string'&&entry.from_role?{fromRole:entry.from_role}:{}),
      ...(typeof entry.to_role==='string'&&entry.to_role?{toRole:entry.to_role}:{}),
      description:entry.description,paths:entry.paths
    };
  });
}
