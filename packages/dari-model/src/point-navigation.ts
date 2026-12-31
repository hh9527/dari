import {encodePart} from './knowledge-graph.ts';
import {unionReferences} from './abstract-dataset-unions.ts';
import {knowledgePoints} from './point-knowledge.ts';
import {knowledgeNode,semanticId} from './semantic-id.ts';
import {lexicalQuery,matchLexical} from './knowledge-match.ts';
import type {SemanticGraph,Subset} from './knowledge-graph.ts';

const record=(v:unknown):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const unique=(ids:string[])=>[...new Set(ids)].sort(compare);
const shortDoc=(s:string)=>[...s.replace(/\s+/g,' ').trim()].slice(0,20).join('');
const queryName=(id:string)=>decodeURIComponent(id.split('/').at(-1)!);
function logicalType(fact:Record<string,any>):string|undefined {
  if(typeof fact.type==='string')return fact.type;
  if(typeof fact.output_type==='string')return ({Integer:'Int',Number:'Float',Text:'String',Boolean:'Bool'} as Record<string,string>)[fact.output_type]??fact.output_type;
  if(fact.aggregate==='Count'||fact.aggregate==='CountDistinct')return 'Int';
  return undefined;
}
export function searchPoints(graph:SemanticGraph,args:Record<string,any>){
  if(!record(args)||Object.keys(args).some(k=>!['q','scope'].includes(k)))throw new Error('search accepts only {q:[...],scope:[...]}');
  if(!Array.isArray(args.q)||!args.q.length||args.q.length>12||args.q.some((q:any)=>typeof q!=='string'||!q.trim()||q.length>200))throw new Error('q requires 1..12 nonempty search terms (at most 200 characters each)');
  if(!Array.isArray(args.scope)||!args.scope.length||args.scope.length>12||args.scope.some((id:any)=>typeof id!=='string'))throw new Error('scope requires 1..12 categories, root IDs, content directories or type references scopes');
  const index=knowledgePoints(graph),scope=unique(args.scope);
  const members:Record<string,string[]>={datasets:['fields','roles','dimensions','measures','time_roles','business_links','relations'],entities:['fields','roles','dimensions','measures','time_roles','business_links','relations'],types:['values']};
  const selected=new Set<string>();
  for(const id of scope){
    if(['datasets','entities','types'].includes(id)){
      for(const p of index.values())if(p.id===p.root&&p.id.startsWith(id+'/'))selected.add(p.id);
      continue;
    }
    const parts=id.split('/'),root=parts.slice(0,2).join('/');
    knowledgeNode(graph,root);const owner=index.get(root);
    if(!owner||owner.id!==owner.root||!members[parts[0]])throw new Error('Unsupported search scope: '+id);
    if(parts.length===2){
      for(const p of index.values())if(p.root===root&&p.id!==root)selected.add(p.id);
    }else if(parts.length===3&&members[parts[0]].includes(parts[2])){
      for(const p of index.values())if(p.id.startsWith(id+'/'))selected.add(p.id);
    }else if(parts.length===3&&parts[0]==='types'&&parts[2]==='references'){
      if(owner.fact.reverse_references!==true)continue;
      const refs:string[]=Array.isArray(owner.fact.reference_locations)
        ?owner.fact.reference_locations.map((site:any)=>semanticId(site.node)+(site.path.length?'/'+site.path[0]+'/'+encodePart(site.path[1]):''))
        :Object.values(owner.fact.referenced_by??{}).flat().filter((v):v is string=>typeof v==='string').map(semanticId);
      for(const ref of refs)if(index.has(ref))selected.add(ref);
    }else throw new Error('Unsupported search scope: '+id);
  }
  const candidates=[...selected].map(id=>index.get(id)!);
  const clauses=args.q.map((q:string)=>({q,scope,take:10,query:lexicalQuery(q)}));
  const results=clauses.map(({q,scope,take,query})=>{
    const ranked=candidates.flatMap(p=>{
      const canonical=(p.fact.canonical_values??[]).flatMap((v:any)=>typeof v==='string'?[v]:[v.id,v.label].filter(x=>typeof x==='string'));
      const fields=[{field:'id',text:queryName(p.id),weight:4},...p.names.map(text=>({field:'name',text,weight:3})),{field:'doc',text:p.doc,weight:1},...canonical.map((text:string)=>({field:'value',text,weight:3}))];
      const {score}=matchLexical(query,fields);return score?[{point:p,score}]:[];
    }).sort((a,b)=>b.score-a.score||compare(a.point.id,b.point.id));
    const items=ranked.slice(0,take).map(({point:p})=>({id:p.id,kind:p.kind,...(logicalType(p.fact)?{type:logicalType(p.fact)}:{}),doc:shortDoc(p.doc||p.fact.description||p.names.find(n=>n!==queryName(p.id))||'')}));
    return {q,scope,items,truncated:ranked.length>items.length};
  });
  return {results};
}

export type RouteIntent = 'filter_source' | 'read_target' | 'count_target';
type Edge={from:string;to:string;relation:string;cardinality:Record<string,unknown>|null;key:unknown;guard:unknown;from_role?:string;to_role?:string;fromNavRole?:string;toNavRole?:string;relationKind?:string;hasGuard?:boolean};
type Path={nodes:string[];edges:Edge[];directions?:('to'|'from')[];filters?:{endpoint:'from'|'to';predicate:Subset['predicate']}[]};
export function isPathNavigable(path:Path):boolean{
  if(path.edges.length===0)return true;
  return path.edges.every((edge,j)=>{
    const forward=path.directions?path.directions[j]==='to':edge.from===path.nodes[j];
    const role=forward?edge.fromNavRole:edge.toNavRole;
    return typeof role==='string'&&role.length>0&&role!=='none';
  });
}
const isManySide=(c:unknown)=>c==='Many0'||c==='Many1'||c==='Many';
const isOneSide=(c:unknown)=>c==='One'||c==='Optional'||c==='One0'||c==='One1';
const isNullUnionEdge=(edge:Edge)=>edge.cardinality===null&&!edge.relation.startsWith('relations/');
const isHighFanoutHub=(node:string,adjacency:Map<string,{to:string;edge:Edge;direction:'from'|'to'}[]>)=>{
  const neighbors=(adjacency.get(node)??[]).filter(step=>step.to!==node);
  const distinct=new Set(neighbors.map(n=>n.to));
  if(distinct.size<3)return false;
  for(const step of neighbors){
    if(isNullUnionEdge(step.edge))continue;
    const selfSide=step.direction==='to'?'from':'to';
    if(!(isOneSide(step.edge.cardinality?.[selfSide])&&isManySide(step.edge.cardinality?.[step.direction])))return false;
  }
  return true;
};
const isVFanout=(prev:{edge:Edge;direction:'from'|'to'},curr:{edge:Edge;direction:'from'|'to'})=>{
  const prevOuter=prev.direction==='to'?'from':'to',currTarget=curr.direction,currDepart=curr.direction==='to'?'from':'to';
  const prevIntoOne=isManySide(prev.edge.cardinality?.[prevOuter])&&isOneSide(prev.edge.cardinality?.[prev.direction]);
  const currOutMany=isOneSide(curr.edge.cardinality?.[currDepart])&&isManySide(curr.edge.cardinality?.[currTarget]);
  return prevIntoOne&&currOutMany;
};
const isHubFanout=(prev:{edge:Edge;direction:'from'|'to'},curr:{edge:Edge;direction:'from'|'to'})=>{
  if(isVFanout(prev,curr))return true;
  const prevOuter=prev.direction==='to'?'from':'to',currTarget=curr.direction,currDepart=curr.direction==='to'?'from':'to';
  const prevIntoOne=isManySide(prev.edge.cardinality?.[prevOuter])&&isOneSide(prev.edge.cardinality?.[prev.direction]);
  const currOutMany=isOneSide(curr.edge.cardinality?.[currDepart])&&isManySide(curr.edge.cardinality?.[currTarget]);
  return (isNullUnionEdge(prev.edge)&&currOutMany)||(prevIntoOne&&isNullUnionEdge(curr.edge));
};
export function pathFanoutScore(path:Path):number{
  let count=0;
  for(let i=0;i+1<path.edges.length;i++){
    const a=path.edges[i],b=path.edges[i+1],mid=path.nodes[i+1];
    const da=path.directions?.[i]??(a.to===mid?'to':'from'),db=path.directions?.[i+1]??(b.from===mid?'to':'from');
    if(isVFanout({edge:a,direction:da},{edge:b,direction:db}))count++;
  }
  return count;
}
export function routePoints(graph:SemanticGraph,args:Record<string,any>){
  const direct=findRoutes(graph,args);
  const matches=direct.via.length?[]:unionReferences(graph.abstractDatasetUnions).filter(link=>
    (link.from===direct.from&&link.to===direct.to)||(link.from===direct.to&&link.to===direct.from));
  const subset=(id:string)=>id.startsWith('datasets/')
    ?graph.virtualSubDatasets?.get(decodeURIComponent(id.slice('datasets/'.length)))
    :undefined;
  const from=subset(direct.from),to=subset(direct.to);
  const compositions=direct.via.length?[]:graph.relationPaths?.filter(p=>
    'datasets/'+encodePart(p.from)===direct.from&&'datasets/'+encodePart(p.to)===direct.to);
  const annotations=compositions?.length?{compositions}:{};
  const alternatives:Path[]=[];
  let incomplete=false,truncated=direct.truncated,extendedSearchIncomplete=Boolean((direct as {extendedSearchIncomplete?:boolean}).extendedSearchIncomplete);
  for(const [start,end] of [[undefined,to],[from,undefined],...(from&&to?[[from,to] as const]:[])] as const){
    if(!start&&!end)continue;
    const routes=findRoutes(graph,{
      ...args,
      from:start?'datasets/'+encodePart(start.parent):direct.from,
      to:end?'datasets/'+encodePart(end.parent):direct.to
    },direct.from===direct.to);
    const filters:NonNullable<Path['filters']>=[];
    if(start)filters.push({endpoint:'from',predicate:start.predicate});
    if(end)filters.push({endpoint:'to',predicate:end.predicate});
    for(const path of routes.paths)alternatives.push({...path,filters});
    truncated ||= routes.truncated;
    incomplete ||= routes.status==='search_incomplete';
    extendedSearchIncomplete ||= Boolean((routes as {extendedSearchIncomplete?:boolean}).extendedSearchIncomplete);
  }
  // Keep a declared parent route visible even when ordinary paths fill the limit.
  const paths=[...direct.paths.slice(0,alternatives.length?19:20),...alternatives]
    .sort((a,b)=>a.edges.length-b.edges.length||pathFanoutScore(a)-pathFanoutScore(b)).slice(0,20);
  const roots=new Set([direct.from,direct.to,...paths.flatMap(path=>path.nodes)]);
  const references=graph.polymorphicReferences?.filter(ref=>roots.has('datasets/'+encodePart(ref.datasetId)));
  return {...direct,...annotations,...(matches.length?{matches}:{}),...(references?.length?{references}:{}),...(extendedSearchIncomplete?{extendedSearchIncomplete:true}:{}),paths,truncated:truncated||direct.paths.length+alternatives.length>20,
    status:paths.length||matches.length?'connected' as const:incomplete?'search_incomplete' as const:direct.status};
}
function findRoutes(graph:SemanticGraph,args:Record<string,any>,requireRelation=args.from===args.to){
  if(Object.keys(args).some(k=>!['from','to','via','extraDepthForNavigable'].includes(k))||typeof args.from!=='string'||typeof args.to!=='string')throw new Error('routes requires from and to root IDs');
  if(args.via!==undefined&&(!Array.isArray(args.via)||args.via.some((id:unknown)=>typeof id!=='string')))throw new Error('routes via must be an ordered array of Dataset/Entity root IDs');
  const extraDepthForNavigable=args.extraDepthForNavigable===true;
  const index=knowledgePoints(graph),maxPaths=20;
  function endpoint(id:string,expandUnions:boolean){
    const union=graph.abstractDatasetUnions?.get(id);
    if(union){
      if(!expandUnions)return [id];
      const expanded=unique(union.datasets.map(ds=>'datasets/'+encodePart(ds)).filter(ds=>index.has(ds)));
      return expanded.length?expanded:[id];
    }

    knowledgeNode(graph,id);const p=index.get(id);
    if(!p||p.id!==p.root||!['Dataset','Entity'].includes(p.kind))throw new Error('routes endpoints must be Dataset/Entity root IDs: '+id);
    if(p.kind==='Dataset')return [id];
    return unique([...index.values()].filter(v=>v.kind==='Role'&&typeof v.fact.entity==='string'&&semanticId(v.fact.entity)===id).map(v=>v.root));
  }
  const via:string[]=args.via??[];
  const baseAdjacency=new Map<string,{to:string;edge:Edge;direction:'from'|'to'}[]>();
  function connectIn(targetMap:Map<string,{to:string;edge:Edge;direction:'from'|'to'}[]>,edge:Edge){
    for(const direction of ['to','from'] as const){
      const from=edge[direction==='to'?'from':'to'],to=edge[direction];
      if(from===to&&direction==='from'&&!(edge.fromNavRole!==edge.toNavRole||edge.from_role!==edge.to_role))continue;
      const list=targetMap.get(from)??[];
      list.push({to,edge,direction});
      targetMap.set(from,list);
    }
  }
  for(const p of index.values())if(p.kind==='Relation'&&p.id===p.root){
    const f=p.fact;if(typeof f.from_dataset!=='string'||typeof f.to_dataset!=='string')continue;
    const from=semanticId(f.from_dataset),to=semanticId(f.to_dataset);if(!index.has(from)||!index.has(to))continue;
    const fromNav=typeof f.nav_from_role==='string'&&f.nav_from_role&&f.nav_from_role!=='none'?f.nav_from_role:undefined;
    const toNav=typeof f.nav_to_role==='string'&&f.nav_to_role&&f.nav_to_role!=='none'?f.nav_to_role:undefined;
    const relKind=typeof f.relation_kind==='string'&&f.relation_kind?f.relation_kind:undefined;
    const hasGuard=f.has_guard===true||f.guard!=null;
    const edge:Edge={from,to,relation:p.id,cardinality:f.cardinality??null,key:f.key??null,guard:f.guard??null,...(f.from_role?{from_role:semanticId(f.from_role)}:{}),...(f.to_role?{to_role:semanticId(f.to_role)}:{}),...(fromNav?{fromNavRole:fromNav}:{}),...(toNav?{toNavRole:toNav}:{}),...(relKind?{relationKind:relKind}:{}),...(hasGuard?{hasGuard:true}:{})};
    connectIn(baseAdjacency,edge);
  }
  // Only introduce requested unions: do not create shortcuts between unrelated concrete endpoints.
  for(const from of new Set<string>([args.from,args.to,...via])){
    const union=graph.abstractDatasetUnions?.get(from);
    for(const relation of union?.relations??[]){
      const to='datasets/'+encodePart(relation.peer);
      const fromNav=relation.fromRole&&relation.fromRole!=='none'?relation.fromRole:undefined;
      const toNav=relation.toRole&&relation.toRole!=='none'?relation.toRole:undefined;
      const edge:Edge={from,to,relation:relation.symbol,cardinality:relation.cardinality??null,key:null,guard:null,...(fromNav?{fromNavRole:fromNav}:{}),...(toNav?{toNavRole:toNav}:{})};
      connectIn(baseAdjacency,edge);
    }
  }
  for(const list of baseAdjacency.values())list.sort((a,b)=>compare(a.edge.relation,b.edge.relation)||compare(a.to,b.to));

  function search(expandUnions:boolean){
    const adjacency=baseAdjacency;
    const sources=endpoint(args.from,expandUnions),targets=new Set(endpoint(args.to,expandUnions));
    const waypoints=via.map(id=>new Set(endpoint(id,expandUnions)));
    const requested=new Set([args.from,args.to,...via,...sources,...targets]);
    function advance(node:string,position:number){
      while(position<waypoints.length&&waypoints[position].has(node))position++;
      return position;
    }
    const paths:Path[]=[];
    const result=(status:'connected'|'not_connected'|'search_incomplete',extendedSearchIncomplete=false)=>{
      const ordered=extraDepthForNavigable
        ?[...paths.filter(isPathNavigable),...paths.filter(p=>!isPathNavigable(p))]
        :paths;
      return {
        from:args.from as string,to:args.to as string,via,
        paths:ordered.slice(0,maxPaths),truncated:ordered.length>maxPaths,status,
        ...(extendedSearchIncomplete?{extendedSearchIncomplete:true}:{}),
      };
    };

    if(!expandUnions&&requireRelation&&args.from===args.to&&!via.length&&index.get(args.from)?.kind==='Dataset'){
      const dataset=graph.datasets[decodeURIComponent(args.from.slice('datasets/'.length))];
      const identitySubjects=(fact:Record<string,unknown>|undefined)=>{
        if(!Array.isArray(fact?.subjects)||!Array.isArray(fact.grain)||fact.grain.length!==1)return [];
        const [grain]=fact.grain;
        return fact.subjects.filter(subject=>typeof subject?.field==='string'&&typeof subject?.entity==='string'&&
          decodeURIComponent(subject.field.split('/').at(-1)!)===grain).map(subject=>semanticId(subject.entity));
      };
      const subjects=new Set(identitySubjects(dataset));
      const peers=new Set([...index.values()].filter(point=>{
        if(point.kind!=='Dataset')return false;
        const peer=graph.datasets[decodeURIComponent(point.id.slice('datasets/'.length))];
        return identitySubjects(peer).some(subject=>subjects.has(subject));
      }).map(point=>point.id));
      peers.add(args.from);
      const seen=new Set<string>();
      for(const source of peers)for(const {edge,direction} of adjacency.get(source)??[]){
        if(!peers.has(edge.from)||!peers.has(edge.to))continue;
        const key=`${edge.relation}\0${direction}`;
        if(seen.has(key))continue;
        seen.add(key);
        paths.push({
          nodes:[direction==='to'?edge.from:edge.to, direction==='to'?edge.to:edge.from],
          edges:[edge],
          directions:[direction],
        });
      }
      if(paths.length)return result('connected');
    }

    function distances(destinations:Set<string>){
      const queue=[...destinations];
      const distance=new Map(queue.map(node=>[node,0]));
      for(const node of queue){
        for(const {to} of adjacency.get(node)??[]){
          if(distance.has(to))continue;
          distance.set(to,distance.get(node)!+1);
          queue.push(to);
        }
      }
      return distance;
    }

    // Distances through the remaining waypoint sets are lower bounds. The
    // actual path must still obey the visited-node constraint.
    const destinations=[...waypoints,targets];
    const remaining=destinations.map(distances);
    const suffix=destinations.map(()=>0);
    for(let i=waypoints.length-1;i>=0;i--){
      let shortest=Infinity;
      for(const node of waypoints[i])shortest=Math.min(shortest,remaining[i+1].get(node)??Infinity);
      suffix[i]=shortest+suffix[i+1];
    }
    const lowerBound=(node:string,position:number)=>(remaining[position].get(node)??Infinity)+suffix[position];
    const allowReturn=requireRelation&&args.from===args.to;
    const starts=sources.map(node=>({node,position:advance(node,0)}));
    const minDepth=starts.reduce((depth,start)=>Math.min(depth,
      Math.max(requireRelation?1:0,lowerBound(start.node,start.position))),Infinity);
    const boundedSearch=requireRelation||via.length>0;
    const maxDepth=boundedSearch
      ?Math.max(0,adjacency.size-(allowReturn?0:1))
      :extraDepthForNavigable&&Number.isFinite(minDepth)
        ?Math.min(Math.max(0,adjacency.size-(allowReturn?0:1)),minDepth+1)
        :minDepth;
    let edgeBudget=100_000;
    for(let depth=minDepth;Number.isFinite(depth)&&depth<=maxDepth;depth++){
      const isExtraLayer=extraDepthForNavigable&&paths.length>0&&depth>minDepth;
      for(const start of starts){
        if(lowerBound(start.node,start.position)>depth)continue;
        const nodes=[start.node],edges:Edge[]=[],steps:{edge:Edge;direction:'from'|'to'}[]=[],visited=new Set(nodes);
        const stack=[{position:start.position,next:0}];
        while(stack.length){
          const frame=stack.at(-1)!;
          const node=nodes.at(-1)!;
          const neighbors=adjacency.get(node)??[];
          if(edges.length===depth&&frame.position===waypoints.length&&targets.has(node)&&(!requireRelation||edges.length>0)){
            paths.push({nodes:[...nodes],edges:[...edges],directions:steps.map(s=>s.direction)});
            if(paths.length>maxPaths&&(!extraDepthForNavigable||paths.some(isPathNavigable)||depth>=minDepth+1))return result('connected');
          }else if(edges.length<depth&&frame.next<neighbors.length){
            if((boundedSearch||isExtraLayer)&&edgeBudget--===0){
              return paths.length?result('connected',true):result('search_incomplete');
            }
            const step=neighbors[frame.next++];
            const position=advance(step.to,frame.position);
            const closesRoute=allowReturn&&step.to===start.node&&position===waypoints.length;
            if(visited.has(step.to)&&!closesRoute)continue;
            const prevStep=steps.at(-1);
            if(prevStep&&!requested.has(node)&&isHighFanoutHub(node,adjacency)&&isHubFanout(prevStep,step))continue;
            // Traversing the same relation back can reach another row only on its many side.
            if(step.edge===edges.at(-1)){
              const cardinality=step.edge.cardinality?.[step.direction];
              if(cardinality!=='Many0'&&cardinality!=='Many1')continue;
            }
            if(lowerBound(step.to,position)>depth-edges.length-1)continue;
            nodes.push(step.to);
            edges.push(step.edge);
            steps.push({edge:step.edge,direction:step.direction});
            visited.add(step.to);
            stack.push({position,next:0});
            continue;
          }
          stack.pop();
          const finished=nodes.pop()!;
          if(finished!==start.node)visited.delete(finished);
          edges.pop();
          steps.pop();
        }
      }
      if(paths.length){
        if(!extraDepthForNavigable||paths.some(isPathNavigable)||depth>=minDepth+1)return result('connected');
      }
    }
    return result('not_connected');
  }

  const direct=search(false);
  const hasUnionEndpoint=[args.from,args.to,...via].some(id=>graph.abstractDatasetUnions?.has(id));
  if(direct.status==='not_connected'&&hasUnionEndpoint)return search(true);
  // A published union route may be a detour. Keep its coverage alongside shorter member routes.
  if(hasUnionEndpoint&&!via.length&&direct.paths[0]?.edges.length>1){
    const members=search(true);
    const shorter=members.paths.filter(p=>p.edges.length>0&&p.edges.length<direct.paths[0].edges.length);
    if(shorter.length){
      const paths=[...shorter.slice(0,maxPaths-1),...direct.paths].slice(0,maxPaths);
      return {...direct,paths,truncated:direct.truncated||members.truncated||shorter.length+direct.paths.length>maxPaths};
    }
  }
  return direct;
}
