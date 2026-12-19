import {datasetKeys,evidenceMembers} from './dataset.ts';
import {checkBindings,type WarnReporter} from './diagnostics.ts';
import {rowLineage,type RowLineage} from './row-lineage.ts';
import {requireTraits,validateTraits} from './union-traits.ts';
import {Fault,type FaultDetails,type Node} from './syntax.ts';
import {findDataset,type ModelCheckPort as ModelPort,type DatasetSymbol,type RelationSymbol} from './model.ts';

export function relationForEndpoints(model:ModelPort, relation:RelationSymbol, from:string, to:string):RelationSymbol|undefined {
 if(relation.from===from&&relation.to===to)return relation;
 const inherited=model.inheritedRelations?.find(candidate=>
  candidate.inherited_from===relation.symbol&&candidate.from===from&&candidate.to===to);
 return inherited&&{...inherited,symbol:relation.symbol,wireSymbol:inherited.symbol};
}

function publicEndpoints(model:ModelPort,symbol:string,currentId?:string){
 const defaults=[...model.abstractDatasetUnions?.values()??[]].filter(candidate=>candidate.all&&candidate.members);
 return defaults.flatMap(candidate=>candidate.relations?.flatMap(edge=>{
  if(edge.symbol!==symbol)return [];
  const member=edge.members.find(item=>item.dataset===currentId&&item.relation);
  return edge.peer===currentId||member?[{candidate,edge,member}]:[];
 })??[]);
}

// Resolve a public edge before the concrete relation checks, including nested exists.
export function resolvePublicEndpoints(query:Node,model:ModelPort):Node {
 const datasets=new Map<string,string>();
 for(const binding of query.bindings){
  const source=binding.value.args?.[0]?.path?.[0];
  const dataset=source&&findDataset(model,source);
  if(dataset)datasets.set(binding.name,dataset.id);
 }
 const steps=query.steps.map((step:Node)=>{
  if(!['connect','exists'].includes(step.name))return step;
  const [arg,from,to,...args]=step.args;
  const symbol=arg?.k==='call'&&['deny_none','allow_none'].includes(arg.name)?arg.args[0]:arg;
  if(symbol?.k!=='ref'||symbol.path.length!==1||model.relations?.[symbol.path[0]])return step;
  const left=datasets.get(from?.path?.[0]),right=datasets.get(to?.path?.[0]);
  if(!left||!right)return step;
  const matches=publicEndpoints(model,symbol.path[0],left).filter(({edge,member})=>member&&edge.peer===right);
  if(matches.length!==1)return step;
  const member=matches[0].member!;
  const concrete={...symbol,path:[member.relation]};
  const policy=arg===symbol?concrete:{...arg,args:[concrete,...arg.args.slice(1)]};
  const parentFrom=member.reversed&&step.parentFrom!==undefined?!step.parentFrom:step.parentFrom;
  return {...step,parentFrom,args:[policy,...(member.reversed?[to,from]:[from,to]),...args]};
 });
 return {...query,steps};
}

export function virtualEndpointSuggestion(model:ModelPort,relation:RelationSymbol,dataset:DatasetSymbol,endpoint?:string):string|undefined {
 const subset=model.virtualSubDatasets?.get(dataset.id);
 if(!subset||(endpoint?subset.parent!==endpoint:![relation.from,relation.to].includes(subset.parent)))return;
 const parent=Object.values(model.datasets).find(candidate=>candidate.id===subset.parent);
 if(!parent)return;
 const {member,equals}=subset.predicate;
 return '将 '+dataset.symbol+' 改为其父数据集 '+parent.symbol+' 以匹配关系端点。'
  +'要保留原子集口径，请在父数据集节点上加筛选 '+member+' == '+equals+'，并显式处理可空谓词。';
}

// Postfix bindings name nodes, while the expression continues to carry a plan.
// Lower to the same explicit endpoints consumed by the model proof ABI.
export function lowerNodeBindings(block:Node,model:ModelPort|undefined,report:(error:unknown)=>void,warn?:WarnReporter):Node {
 if(block.k!=='query')return block;
 // Names are already lexically unique, including inlined query blocks.
 // Resolve pure aliases once, before both role inference and plan binding.
 // A pipeline owns a new plan even when its cursor still points at the
 // original node. Keep the authored path for diagnostics and editor spans.
 const identities=new Map<string,string>();
 function normalizeSource(node:Node):Node {
  if(node.k==='ref'){
   const id=identities.get(node.path[0]);
   return id&&id!==node.path[0]
    ?{...node,path:[id,...node.path.slice(1)],displayPath:node.displayPath??node.path}:node;
  }
  if(node.k==='let'||node.k==='alias'){
   const value=normalizeSource(node.value);
   const source=value.k==='ref'&&value.path.length===1?identities.get(value.path[0]):undefined;
   const terminal=value.k==='pipeline'?value.steps.at(-1):value;
   // A connect alias can name only the peer of the whole result.
   const samePlan=terminal?.k==='alias'&&terminal.value.name!=='connect';
   if(source)identities.set(node.name,source);
   else if(samePlan)identities.set(node.name,identities.get(terminal.name)??terminal.name);
   else if(node.k==='alias'||value.k==='pipeline'||value.k==='call'&&['from','union_all!','project'].includes(value.name))
    identities.set(node.name,node.name);
   return {...node,value};
  }
  if(node.k==='call'&&['from_union!','union_all!'].includes(node.name)){
   const [target,selection]=node.args;
   const unions=[...model?.abstractDatasetUnions?.values()??[]]
    .filter(union=>union.rowType===target.path[0]&&union.members);
   if(node.name==='union_all!'){
    validateTraits(target,unions);
    return {...node,args:[target,normalizeSource(selection)]};
   }
   const primary=unions.find(union=>union.all)??unions[0];
   if(!primary){
    const collection=[...model?.abstractDatasetUnions?.values()??[]].find(u=>(u.all??u.id)===target.path[0]);
    const message=collection?.rowType?'from_union! expects row type '+collection.rowType+' as its first argument; '+target.path[0]+' selects members':
     'No Dataset member contract for '+target.path[0];
    throw new Fault(message,target.at,{end:target.end});
   }
   validateTraits(target,unions);
   const named=selection.k==='ref'&&selection.path.length===1
    ?unions.find(u=>(u.all??u.id)===selection.path[0]):undefined;
   if(named)return {...node,name:'from',unionSource:true,args:[{...target,path:[named.id],scope:selection}]};
   if(selection.k!=='array'||!selection.items.length)
    throw new Fault('Use a nonempty static Dataset list or '+unions.map(u=>u.all??u.id).join(', '),selection.at,{end:selection.end});
   const ids=selection.items.map((item:Node)=>item.k==='ref'&&model?findDataset(model,item.path[0])?.id:undefined);
   const scope=unions.find(u=>ids.every((id:string|undefined)=>id&&u.members?.some(member=>member.dataset===id)))??primary;
   return {...node,name:'from',unionSource:true,args:[{...target,path:[scope.id],scope:selection},...selection.items]};
  }
  return Object.fromEntries(Object.entries(node).map(([key,value])=>[key,
   Array.isArray(value)?value.map(item=>item&&typeof item==='object'&&'k'in item?normalizeSource(item):item):
    value&&typeof value==='object'&&'k'in value?normalizeSource(value as Node):value])) as Node;
 }
 block={...block,bindings:block.bindings.map(normalizeSource),start:normalizeSource(block.start),steps:block.steps.map(normalizeSource)};
 const publicRelations=new Set([...model?.abstractDatasetUnions?.values()??[]].flatMap(u=>u.relations?.map(r=>r.symbol)??[]));
 function isRelationSymbol(arg?:Node):boolean{
  return arg?.k==='ref'&&arg.path.length===1&&(Boolean(model?.relations?.[arg.path[0]])||publicRelations.has(arg.path[0]));
 }
 function needsLowering(node:Node):boolean{
  if(node.k==='alias'||(node.name==='connect'&&(node.args?.length===3||
   node.args?.length===2&&publicRelations.has(node.args[0]?.args?.[0]?.path?.[0])))||
   (node.name==='exists'&&([4,5].includes(node.args?.length)||isRelationSymbol(node.args?.[0])))||
   node.name==='union_all!')return true;
  return Object.values(node).some(value=>[value].flat().some(item=>
   item&&typeof item==='object'&&'k'in item&&needsLowering(item as Node)));
 }
 if(!needsLowering(block))return block;
 const fail=(n:Node,message:string,details?:FaultDetails):never=>{throw new Fault(message,n.at,details);};
 const names=new Set(block.bindings.map((b:Node)=>b.name)),nodes:Node[]=[],datasets=new Map<string,DatasetSymbol>(),currents=new Map<string,string>();
 let next=0;
 const ref=(name:string,at:number):Node=>({k:'ref',path:[name],at});
 function add(name:string,dataset:DatasetSymbol,at:number,binding?:Node,source?:Node){
  if(name==='out'||names.has(name))fail(block,'Duplicate or reserved node binding '+name);
  names.add(name);datasets.set(name,dataset);currents.set(name,name);
  nodes.push({k:'let',name,nameAt:binding?.nameAt,displayName:binding?.displayName,value:source??{k:'call',name:'from',args:[ref(dataset.symbol,at)],at},at});
 }
 function dataset(call:Node):DatasetSymbol{
  const arg=call.args[0];
  const union=arg?.k==='ref'&&arg.path.length===1?model?.abstractDatasetUnions?.get(arg.path[0]):undefined;
  if(union?.members)return {id:union.id,symbol:union.id,kind:'dataset',identityKeys:datasetKeys(union),members:{}};
  if(call.args.length!==1||arg.k!=='ref'||arg.path.length!==1||!model)return fail(call,'from requires a published Dataset symbol');
  return findDataset(model,arg.path[0])??fail(call,'from requires a published Dataset symbol');
 }
 const lineage=rowLineage(datasets,currents);
 const peerMembers=new Map<string,Set<string>>();
 const pendingPeers:Array<()=>void>=[];
 function resolveMember(node:Node){
  if(node.k==='ref'&&node.path.length===2){
   const [name,member]=node.path;
   const row=lineage.rows.get(name);
   if(row?.peers.length&&!row.columns.has(member)){
    const origin=lineage.peerOrigin(row,member);
    if(origin===null)fail(node,'Ambiguous member '+member+'; use the peer binding');
    if(origin){
     node.displayPath??=node.path;
     node.path=[origin.source,member];
    }
   }
   peerMembers.get(node.path[0])?.add(member);
  }
  for(const value of Object.values(node)){
   if(Array.isArray(value)){
    for(const item of value)if(item&&typeof item==='object'&&'k' in item)resolveMember(item);
   }else if(value&&typeof value==='object'&&'k' in value)resolveMember(value as Node);
  }
 }
 type Endpoint=ReturnType<typeof lineage.endpoints>[number];
 function projectedPeer(binding:Node,peer:DatasetSymbol,step:Node,anchor?:Endpoint){
  const keys=peer.identityKeys;
  if(!keys?.length)return fail(step,'The projected relation peer has no published identity');
  const members=evidenceMembers(peer);
  peerMembers.set(binding.name,members);
  datasets.set(binding.name,peer);
  const index=next++,source='@peer/'+index,result='@projected_peer/'+index;
  const prefix='peer_'+index+'_';
  function addSource(name:string,d:DatasetSymbol,peerBinding?:Node){
   const union=model?.abstractDatasetUnions?.has(d.id);
   add(name,d,step.at,peerBinding?{...peerBinding,displayName:peerBinding.displayName??peerBinding.name}:undefined,union?{k:'call',name:'from',args:[ref(d.id,step.at)],unionSource:true,at:step.at}:undefined);
  }
  addSource(source,peer,binding);
  const fields:Node[]=[];
  const steps:Node[]=[];
  let start=source;
  const bridgeKeys:{left:Node,right:string}[]=[];
  if(anchor){
   // Resolve the published edge on its original endpoints. Reattach the
   // resulting pairs by the full anchor key after ranking or projection.
   start='@anchor/'+index;
   addSource(start,anchor.dataset);
   const arg=step.args[0],symbol=arg.k==='call'?arg.args[0]:arg;
   const required={k:'call',name:'deny_none',args:[symbol],at:step.at};
   const ends=[ref(start,step.at),ref(source,step.at)];
   if(model?.abstractDatasetUnions?.has(peer.id))ends.reverse();
   steps.push({...step,args:[required,...ends]});
   for(const key of anchor.dataset.identityKeys!){
    const right='anchor_'+index+'_'+key;
    fields.push({k:'field',name:right,at:step.at,value:{k:'ref',path:[start,key],at:step.at}});
    const alias=anchor.keys.get(key);
    bridgeKeys.push({left:{k:'ref',path:[anchor.name,key],...(alias?{alias}:{}),at:step.at},right});
   }
  }
  pendingPeers.push(()=>{
   for(const member of members)fields.push({k:'field',name:prefix+member,at:step.at,
    value:{k:'ref',path:[source,member],at:step.at}});
  });
  const project={k:'call',name:'project',args:[{k:'object',fields,at:step.at}],at:step.at};
  nodes.push({k:'let',name:result,at:step.at,value:{k:'pipeline',start:ref(start,step.at),steps:[...steps,project],at:step.at}});
  return {result:ref(result,step.at),prefix,peerColumns:keys.map(key=>prefix+key),bridgeKeys};
 }
 // Restrict the published edge to the supplied right input first. The
 // resulting endpoint keys are a semi-join, even for a many-to-many edge.
 function publicMatch(call:Node,anchor?:Node):Node {
  if(call.args.length!==2)return call;
  const [arg,target]=call.args;
  const symbol=anchor?arg.args[0]:arg;
  if(!publicRelations.has(symbol.path?.[0])||target.k!=='ref')return call;
  const at=call.at,index=next++,peer='@endpoint/'+index,name='@matches/'+index;
  const policy={k:'call',name:'deny_none',args:[symbol],at};
  const connect={k:'call',name:'connect',args:[policy],at};
  const part=chain(target,[{k:'alias',name:peer,value:connect,at}]);
  const keys=datasets.get(peer)?.identityKeys;
  if(!keys?.length)return fail(call,'The relation endpoint has no published identity');
  const fields=keys.map(key=>({k:'field',name:key,value:{k:'ref',path:[peer,key],at},at}));
  const project={k:'call',name:'project',args:[{k:'object',fields,at}],at};
  bindings.push({k:'let',name,at,value:{k:'pipeline',start:part.start,steps:[...part.steps,project],at}});
  if(!anchor)return {...call,args:[ref(name,at)]};
  // A join also needs the witness columns. Prefix them separately from
  // the anchor keys so a same-named field cannot change the match.
  const prefix='witness_'+index+'_',role=target.path[0];
  const members=peerMembers.get(role)??new Set<string>();
  peerMembers.set(role,members);
  pendingPeers.push(()=>{
   for(const member of members)fields.push({k:'field',name:prefix+member,at,value:{k:'ref',path:[role,member],at}});
  });
  const anchorRow=lineage.rows.get(anchor.path[0]);
  const endpoint=anchorRow&&lineage.endpoints(anchorRow).find(item=>item.dataset.id===datasets.get(peer)?.id);
  const bridgeKeys=keys.map(key=>{
   const alias=endpoint?.keys.get(key);
   return {left:{k:'ref',path:[anchor.path[0],key],...(alias?{alias}:{}),at},right:key};
  });
  return {...call,args:[{...arg,args:[ref(name,at)]}],bridgeKeys,witness:{role,prefix}};
 }
 // A filtered or projected endpoint denotes its entire plan. Resolve the
 // ordered roles before reducing to the peer form, which is bidirectional.
 const derived=new Set<string>();
 const scopes=new Map<string,ReadonlySet<string>>();
 type PlanScope={
  current:string;
  active:ReadonlySet<string>;
  projected?:RowLineage;
  group?:ReturnType<typeof lineage.grouping>;
 };
 function registerPlan(name:string,{current,active,projected,group}:PlanScope,isDerived:boolean){
  currents.set(name,current);
  if(current)scopes.set(name,new Set(active));
  if(projected)lineage.rows.set(name,projected);
  if(group)lineage.groups.set(name,group);
  if(isDerived)derived.add(name);
 }
 function endpointsOf(name:string){
  const row=lineage.rows.get(name);
  const source=datasets.get(currents.get(name)??name);
  return row?lineage.endpoints(row).map(endpoint=>endpoint.dataset.id):source?[source.id]:[];
 }
 // A model predicate can only bind bare nodes. An independent relation
 // anywhere in the predicate requires its enclosing witness to own a plan.
 function isBoundPlanArg(arg?:Node):boolean{
  if(arg?.k!=='ref'||arg.path.length!==1)return false;
  const name=arg.path[0];
  return Boolean(currents.get(name))||derived.has(name)||lineage.rows.has(name)||name.startsWith('@plan/');
 }
 function isShortRelationExists(node:Node):boolean{
  return node.k==='call'&&node.name==='exists'&&node.args.length>=1&&node.args.length<=3&&
   isRelationSymbol(node.args[0])&&!(node.args.length===2&&isBoundPlanArg(node.args[1]));
 }
 function shortExistsParts(node:Node):{relSymbol:Node;predicate:Node;minCount?:Node}{
  const [relSymbol,second,third]=node.args;
  if(node.args.length===1)return {relSymbol,predicate:{k:'literal',literal:'Bool',value:true,at:node.at}};
  if(node.args.length===2){
   if(second.k==='literal'&&second.literal==='Int')
    return {relSymbol,predicate:{k:'literal',literal:'Bool',value:true,at:node.at},minCount:second};
   return {relSymbol,predicate:second};
  }
  return {relSymbol,predicate:second,minCount:third};
 }
 function needsWitnessPlan(node:Node):boolean {
  if(node.k==='call'){
   if(node.name==='exists'){
    if(isShortRelationExists(node))return needsWitnessPlan(shortExistsParts(node).predicate);
    if(node.args.length<=2)return true;
    if(node.args.slice(1,3).some((endpoint:Node)=>derived.has(endpoint.path?.[0])))return true;
   }
   return node.args.some(needsWitnessPlan);
  }
  if(node.k==='binary')return needsWitnessPlan(node.left)||needsWitnessPlan(node.right);
  if(node.k==='unary')return needsWitnessPlan(node.value);
  return false;
 }
 type ResolvedRelation=
  {kind:'match';resolvedSymbol:Node;peerDataset:DatasetSymbol;forward:boolean;unionSource?:Node;wireSymbol?:string}|
  {kind:'mismatch';relation?:RelationSymbol;reason:string;suggestion?:string};
 function mismatchFault(relSymbol:Node,site:Node,sourceSymbol:string,mismatch:Extract<ResolvedRelation,{kind:'mismatch'}>):Fault{
  return new Fault(
   mismatch.relation
    ?`Relation does not connect the current Dataset ${sourceSymbol}`
    :`Relation ${relSymbol.path[0]} does not connect the current Dataset ${sourceSymbol}`,
   mismatch.relation?site.at:relSymbol.at,
   {code:'relation-endpoint-mismatch',end:mismatch.relation?site.end:relSymbol.end,reason:mismatch.reason,suggestion:mismatch.suggestion}
  );
 }
 function resolveRelationFromDataset(symbol:Node,sourceDataset:DatasetSymbol,site:Node,mode:'connect'|'exists'):ResolvedRelation{
  const symbolName=symbol.path?.[0];
  const union=model?.abstractDatasetUnions?.get(sourceDataset.id);
  const unionRelation=union?.relations?.find(relation=>relation.symbol===symbolName);
  if(unionRelation){
   const peer=Object.values(model!.datasets).find(candidate=>candidate.id===unionRelation.peer);
   if(!peer)return fail(site,'Relation peer must resolve to a published Dataset');
   return {kind:'match',resolvedSymbol:symbol,peerDataset:peer,forward:true};
  }
  let relation=symbol.k==='ref'&&symbol.path.length===1?model?.relations?.[symbolName]:undefined;
  let resolvedSymbol=symbol;
  if(!relation&&model&&symbol.k==='ref'&&symbol.path.length===1){
   const matches=publicEndpoints(model,symbolName,sourceDataset.id);
   if(matches.length>1)fail(symbol,'Ambiguous relation endpoint; declare both nodes explicitly');
   if(matches.length){
    const {candidate,edge,member}=matches[0];
    if(edge.peer===sourceDataset.id){
     if(member)fail(symbol,'Ambiguous relation direction; declare both nodes explicitly');
     const unionSource:Node={k:'call',name:'from',unionSource:true,args:[ref(candidate.id,site.at)],at:site.at};
     return {kind:'match',resolvedSymbol:symbol,peerDataset:dataset(unionSource),forward:false,unionSource};
    }
    if(member?.relation){
     relation=model.relations?.[member.relation];
     resolvedSymbol={...symbol,path:[member.relation]};
    }
   }
  }
  if(!relation&&publicRelations.has(symbolName)){
   return {
    kind:'mismatch',
    reason:mode==='connect'
     ?'单参数 connect 沿当前节点继续。该公共关系需要从其发布的端点出发。'
     :'单端简写 exists 沿当前端点继续。该公共关系需要从其发布的端点出发。',
   };
  }
  if(!relation)return fail(site,mode+' requires a published Relation symbol');
  if(relation.from===relation.to){
   fail(site,mode==='connect'
    ?'Self Relation requires connect(Relation, from_node, to_node); declare each endpoint with from(Dataset), in the Relation’s published from/to order'
    :'Self Relation requires exists(Relation, from_node, to_node, predicate); declare each endpoint with from(Dataset), in the Relation’s published from/to order');
  }
  const forwardEdge=relationForEndpoints(model!,relation,sourceDataset.id,relation.to);
  const reverseEdge=relationForEndpoints(model!,relation,relation.from,sourceDataset.id);
  if(!forwardEdge&&!reverseEdge){
   const publishedDatasets=Object.values(model!.datasets);
   const endpointSymbol=(id:string)=>publishedDatasets.find(candidate=>candidate.id===id)?.symbol??id;
   return {
    kind:'mismatch',
    relation,
    reason:`关系 ${relation.symbol} 的端点为 ${endpointSymbol(relation.from)} → ${endpointSymbol(relation.to)}。`,
    suggestion:virtualEndpointSuggestion(model!,relation,sourceDataset)??(mode==='connect'
     ?'单参数 connect 从管道当前节点继续。若要从当前计划中先前接入的节点分支，请声明所需节点，并按关系发布的端点顺序使用 connect(Relation, from_node, to_node)。'
     :'单端简写 exists 从当前端点出发。若要从先前的节点分支或手动指定端点，请按关系发布方向使用 exists(Relation, from_node, to_node, predicate)。'),
   };
  }
  const forward=forwardEdge!==undefined;
  const peerId=forward?relation.to:relation.from;
  const peers=Object.values(model!.datasets).filter(candidate=>candidate.id===peerId);
  if(peers.length!==1)fail(site,'Relation peer must resolve to exactly one published Dataset');
  return {kind:'match',resolvedSymbol,peerDataset:peers[0],forward,wireSymbol:(forwardEdge??reverseEdge)?.wireSymbol};
 }
 function explicitPeer(call:Node,active:ReadonlySet<string>,root:string|undefined,projected?:RowLineage,independent=false):Node{
  const exists=call.name==='exists';
  if(!model||(exists?![4,5].includes(call.args.length):call.args.length!==3))return call;
  const [policy,from,to,predicate,minCount]=call.args;
  if([from,to].some(node=>node.k!=='ref'||node.path.length!==1))return call;
  const names=[from.path[0],to.path[0]];
  const anchored=names.map(name=>name===root||!projected&&active.has(currents.get(name)??name)||
   !!projected&&(lineage.rows.get(name)===projected||
    lineage.endpoints(projected).some(endpoint=>endpoint.name===currents.get(name))));
  if(anchored[0]===anchored[1])return call;
  const peer=anchored[0]?to:from,anchor=anchored[0]?from:to;
  if(!projected&&!derived.has(peer.path[0])&&!independent)return call;
  const symbol=!exists&&policy.k==='call'&&['allow_none','deny_none'].includes(policy.name)&&policy.args.length===1?policy.args[0]:policy;
  if(symbol.k!=='ref'||symbol.path.length!==1)return call;
  const name=symbol.path[0],relation=model.relations?.[name];
  const [left,right]=names.map(endpointsOf);
  const matches=left.flatMap(a=>right.flatMap(b=>{
   const concrete=relation&&relationForEndpoints(model,relation,a,b);
   if(concrete)return [concrete];
   const union=model.abstractDatasetUnions?.get(a);
   if(union?.relations?.some(edge=>edge.symbol===name&&edge.peer===b))return [undefined];
   return publicEndpoints(model,name,a).filter(({member,edge})=>member&&edge.peer===b)
    .map(({member})=>model.relations?.[member!.relation!]);
  }));
  if(matches.length!==1)throw new Fault('Expected one complete endpoint pair in the published direction of '+name,symbol.at,{
   code:'relation-endpoint-mismatch',end:symbol.end,
   reason:'派生端点（或 union_all! 结果）须保留完整的单表身份并按关系声明方向传入；'+name+' 未能在两端识别出唯一匹配。',
   suggestion:'请按关系声明方向传入完整身份节点；若一端是 projection 或 union_all! 结果，请先绑定对端查询并改用身份匹配 connect(deny_none(right)) / connect(allow_none(right))，或使用值匹配 filter(exists(left.key, right.key))。'
  });
  const edge=matches[0];
  const concrete=edge?{...symbol,path:[edge.symbol]}:symbol;
  if(!exists){
   const wrappedPolicy=policy===symbol?{k:'call',name:'deny_none',args:[concrete],at:policy.at,end:policy.end}:{...policy,args:[concrete]};
   if(policy===symbol)warn?.({
    at:symbol.at,end:symbol.end,code:'optional-connect',expression:name,
    message:'Connection may have no match; defaults to inner_join (deny_none)',
    reason:'通过派生对端进行关系连接 '+name+' 可能存在未匹配行，默认按 inner_join（deny_none）排除未匹配行。',
    suggestion:'若确认排除未匹配行请用 connect(deny_none('+name+'), ...) 显式确认；若需保留未匹配行请改用 connect(allow_none('+name+'), ...)。'
   });
   const join={...call,anchor,args:[wrappedPolicy,peer],wireSymbol:edge?.wireSymbol};
   return edge?join:publicMatch(join,anchor);
  }
  let target=peer;
  if(predicate.k!=='literal'||predicate.value!==true){
   // Restrict the witness before matching. A reference outside this plan
   // must fail scope checking rather than being dropped from the predicate.
   const at=predicate.at,alias='@witness/'+next++;
   const part=chain(peer,[{k:'call',name:'filter',args:[predicate],at}]);
   bindings.push({k:'let',name:alias,at,value:{k:'pipeline',start:part.start,steps:part.steps,at}});
   registerPlan(alias,part,true);
   target=ref(alias,at);
  }
  const match={...call,anchor,minCount,args:[concrete,target],wireSymbol:edge?.wireSymbol};
  return edge?match:publicMatch(match);
 }
 function chain(start:Node,steps:Node[]){
  const bound=start.k==='alias'?start:undefined,first=bound?.value??start;
  let current:string,root:Node;
  if(first.name==='union_all!'&&first.args[1]?.k==='array'){
   const [target,list]=first.args;
   const inputs=list.items.map((item:Node)=>datasets.get(currents.get(item.path?.[0])??''));
   const ids=inputs.map((input:DatasetSymbol|undefined)=>input?.id);
   const sources=model?.castTargets?.get(target.path[0])?.sources;
   const union=[...model?.abstractDatasetUnions?.values()??[]].find(u=>u.rowType===target.path[0]&&
    u.members&&ids.every((id:string)=>u.members?.some(member=>member.dataset===id)));
   if(union&&new Set(ids).size===ids.length&&(!sources||inputs.every((input:DatasetSymbol)=>sources.includes(input.symbol)))){
    inputs.forEach((input:DatasetSymbol,index:number)=>{
     const member=union.members?.find(m=>m.dataset===input.id);
     requireTraits(target.traits??[],member,input.symbol,list.items[index]);
    });
    first.unionId=union.id;
    current=bound?.name??'__union_'+next++;
    datasets.set(current,dataset({k:'call',args:[ref(union.id,first.at)],at:first.at}));
    currents.set(current,current);
    root=bound??{k:'alias',name:current,value:first,at:first.at};
   }else{root=bound??first;current='';}
  }else if(first.k==='call'&&first.name==='from'){
   current=bound?.name??'__node_'+next++;
   const source=dataset(first);
   add(current,source,first.at,bound,model?.abstractDatasetUnions?.has(source.id)?first:undefined);
   root=ref(current,first.at);
  }else if(first.k==='ref'&&first.path.length===1&&currents.has(first.path[0])){
   root=bound??first;current=currents.get(first.path[0])!;
  }else {
   root=bound??first;current='';
  }
  const active=new Set<string>(scopes.get(first.path?.[0]));
  if(current)active.add(current);
  if(bound&&current)currents.set(bound.name,current);
  let projected:RowLineage|undefined=first.k==='ref'?lineage.rows.get(first.path[0]):undefined;
  let group=first.k==='ref'?lineage.groups.get(first.path[0]):undefined;
  const result:Node[]=[];
  function append(step:Node,binding?:Node){
   result.push(binding?{...binding,value:step}:step);
   if(binding)registerPlan(binding.name,{current,active,projected,group},true);
  }
  // Resolve the new role once. The plan binder uses this endpoint even
  // when an earlier role, rather than the cursor, anchors the edge.
  function connectNodes(step:Node,args:Node[],binding?:Node){
   const role=(endpoint:Node)=>currents.get(endpoint.path[0])??endpoint.path[0];
   const peer=args.slice(1).find(endpoint=>!active.has(role(endpoint)));
   if(peer){
    current=role(peer);
    active.add(current);
   }
   append({...step,args,peerName:peer?.path[0]},binding);
  }
  function boundPublicMatch(call:Node):Node{
   if(call.args.length!==2||!model||call.anchor)return call;
   const [arg,target]=call.args;
   const connecting=call.name==='connect';
   const symbol=connecting&&arg.k==='call'&&['allow_none','deny_none'].includes(arg.name)&&arg.args.length===1
    ?arg.args[0]:arg;
   const name=symbol.path?.[0];
   if(!name||!publicRelations.has(name)||target.k!=='ref'||target.path.length!==1)return call;
   const input=projected??(current?lineage.sourceRow(current):undefined);
   const left=input?lineage.endpoints(input):[];
   const right=endpointsOf(target.path[0]);
   const concreteBetween=(from:string,to:string)=>publicEndpoints(model,name,from)
    .flatMap(({edge,member})=>{
     if(edge.peer!==to||!member?.relation)return [];
     const relation=model.relations?.[member.relation];
     if(!relation)return [];
     const concrete=relationForEndpoints(model,relation,member.reversed?to:from,member.reversed?from:to);
     return concrete?[concrete]:[];
    });
   const matches=left.flatMap(({dataset})=>right.flatMap(id=>[
    ...concreteBetween(dataset.id,id),...concreteBetween(id,dataset.id)
   ]));
   if(matches.length===1){
    const [relation]=matches;
    const concrete={...symbol,path:[relation.symbol]};
    return {...call,wireSymbol:relation.wireSymbol,args:[connecting?{...arg,args:[concrete]}:concrete,target]};
   }
   if(matches.length===0){
    const hasUnionEdge=(from:string,to:string)=>model.abstractDatasetUnions?.get(from)?.relations?.some(edge=>edge.symbol===name&&edge.peer===to);
    const unionMatches=left.flatMap(({dataset})=>right.filter(id=>hasUnionEdge(dataset.id,id)||hasUnionEdge(id,dataset.id)));
    if(unionMatches.length===1&&(!connecting||first.k==='ref'))return publicMatch(call,connecting?first:undefined);
   }
   throw new Fault('Published abstract relation '+name+' requires a unique endpoint pair for a bound input',call.at,{
    code:'relation-endpoint-mismatch',end:call.end,
    reason:'绑定结果参与连接时，两个端点须唯一匹配已发布的关系。',
   });
  }
  function rewritePeerPredicate(expr:Node,peerName:string,allowProjection=true):Node{
   if(allowProjection&&expr.k==='projection'&&expr.path.length===1&&!expr.path[0].endsWith('?')){
    return {...expr,k:'ref',path:[peerName,expr.path[0]],displayPath:['$',expr.path[0]]};
   }
   if(isShortRelationExists(expr))return lowerShortExists(expr,peerName);
   if(expr.k==='call'&&expr.name==='exists'&&[4,5].includes(expr.args.length)){
    const peerEndpoint=expr.args.slice(1,3).filter((arg:Node)=>arg.k==='ref'&&arg.path.length===1&&arg.path[0]!==peerName);
    const peerAnchor=peerEndpoint.length===1?(currents.get(peerEndpoint[0].path[0])??peerEndpoint[0].path[0]):undefined;
    if(peerAnchor&&datasets.has(peerAnchor)){
     const args=[...expr.args];
     args[3]=rewritePeerPredicate(args[3],peerAnchor,false);
     return {...expr,args};
    }
    return expr;
   }
   if(expr.k==='binary')return {...expr,left:rewritePeerPredicate(expr.left,peerName,allowProjection),right:rewritePeerPredicate(expr.right,peerName,allowProjection)};
   if(expr.k==='unary')return {...expr,value:rewritePeerPredicate(expr.value,peerName,allowProjection)};
   if(expr.k==='call')return {...expr,args:expr.args.map((arg:Node)=>rewritePeerPredicate(arg,peerName,allowProjection))};
   if(expr.k==='object')return {...expr,fields:expr.fields.map((f:Node)=>({...f,value:rewritePeerPredicate(f.value,peerName,allowProjection)}))};
   if(expr.k==='array')return {...expr,items:expr.items.map((item:Node)=>rewritePeerPredicate(item,peerName,allowProjection))};
   return expr;
  }
  function lowerShortExists(call:Node,anchorName:string,projectedRow?:RowLineage):Node{
   const {relSymbol,predicate,minCount}=shortExistsParts(call);
   if(anchorName){
    const sourceDataset=datasets.get(anchorName);
    if(!sourceDataset)return fail(call,'exists requires a current model node before projection');
    const resolved=resolveRelationFromDataset(relSymbol,sourceDataset,call,'exists');
    if(resolved.kind==='mismatch')throw mismatchFault(relSymbol,call,sourceDataset.symbol,resolved);
    const peerName='__node_'+next++;
    add(peerName,resolved.peerDataset,call.at,undefined,resolved.unionSource);
    const loweredPred=rewritePeerPredicate(predicate,peerName);
    const fromRef=ref(resolved.forward?anchorName:peerName,call.at);
    const toRef=ref(resolved.forward?peerName:anchorName,call.at);
    return {...call,args:minCount?[resolved.resolvedSymbol,fromRef,toRef,loweredPred,minCount]:[resolved.resolvedSymbol,fromRef,toRef,loweredPred]};
   }
   if(projectedRow){
    const endpoints=lineage.endpoints(projectedRow);
    const candidates=endpoints.map(endpoint=>({endpoint,resolved:resolveRelationFromDataset(relSymbol,endpoint.dataset,call,'exists')}));
    const matches=candidates.filter((item):item is {endpoint:Endpoint;resolved:Extract<ResolvedRelation,{kind:'match'}>}=>item.resolved.kind==='match');
    if(matches.length>1)fail(call,'投影结果保留了多个可用的关系端点，请先投影所需端点的身份。');
    if(!matches.length){
     const single=candidates.length===1?candidates[0]:undefined;
     if(single&&single.resolved.kind==='mismatch')throw mismatchFault(relSymbol,call,single.endpoint.dataset.symbol,single.resolved);
     fail(call,'无法从投影列确定关系端点。请核对关系及其端点的完整身份键。');
    }
    const {resolved}=matches[0];
    const peerName='__node_'+next++;
    add(peerName,resolved.peerDataset,call.at,undefined,resolved.unionSource);
    const loweredPred=rewritePeerPredicate(predicate,peerName);
    let targetRef:Node=ref(peerName,call.at);
    if(loweredPred.k!=='literal'||loweredPred.value!==true){
     const at=predicate.at,alias='@witness/'+next++;
     const part=chain(ref(peerName,call.at),[{k:'call',name:'filter',args:[loweredPred],at}]);
     bindings.push({k:'let',name:alias,at,value:{k:'pipeline',start:part.start,steps:part.steps,at}});
     registerPlan(alias,part,true);
     targetRef=ref(alias,at);
    }
    return {...call,minCount,wireSymbol:resolved.wireSymbol,args:[resolved.resolvedSymbol,targetRef]};
   }
   return fail(call,'exists requires a current model node or a projected input with complete endpoint identity');
  }
  for(const wrapped of steps){
   let derivedFilter=false;
   const binding=wrapped.k==='alias'?wrapped:undefined;
   let step=binding?.value??wrapped;
   // Boolean siblings share the same row representation, regardless of order.
   const independent=step.name==='filter'&&step.args.some(needsWitnessPlan);
   const normalize=(node:Node):Node=>{
    if(node.k==='call'&&node.name==='exists'){
     let normalized=isShortRelationExists(node)?lowerShortExists(node,current,projected):node;
     if([4,5].includes(normalized.args.length)&&!isShortRelationExists(node)){
      const peerEndpoint=normalized.args.slice(1,3).find((endpoint:Node)=>
       endpoint.k==='ref'&&endpoint.path.length===1&&!active.has(currents.get(endpoint.path[0])??endpoint.path[0])&&endpoint.path[0]!==first.path?.[0]);
      const peerAnchor=peerEndpoint?(currents.get(peerEndpoint.path[0])??peerEndpoint.path[0]):undefined;
      if(peerAnchor&&datasets.has(peerAnchor)){
       const args=[...normalized.args];
       args[3]=rewritePeerPredicate(args[3],peerAnchor,false);
       normalized={...normalized,args};
      }
     }
     const call=explicitPeer(normalized,active,first.path?.[0],projected,independent);
     if(call.args.length<=2)derivedFilter=true;
     return boundPublicMatch(call);
    }
    if(node.k==='binary')return {...node,left:normalize(node.left),right:normalize(node.right)};
    if(node.k==='unary')return {...node,value:normalize(node.value)};
    if(node.k==='call')return {...node,args:node.args.map(normalize)};
    return node;
   };
   if(step.k!=='call')fail(step,'Expected a plan operation');
   if(step.name!=='connect'){
    const lowered=step.name==='filter'?{...step,args:step.args.map(normalize)}:step;
    if(step.name==='pair'&&step.args[0]?.k==='ref'){
     const peer=currents.get(step.args[0].path[0]);
     if(peer)active.add(peer);
    }
    if(current&&(step.name==='order_by'||derivedFilter)){
     projected=lineage.sourceRow(current);
     current='';
    }
    if(step.name==='group_by'&&step.args[0])group=lineage.grouping(step.args[0],current,projected,group);
    if(step.name==='project'){
     projected=lineage.project(step.args[0],current,projected,group);
     current='';group=undefined;
    }
    append(lowered,binding);
    continue;
   }
   step=explicitPeer(step,active,first.path?.[0],projected);
   step=boundPublicMatch(step);
   if(step.witness){
    projected=projected??lineage.sourceRow(current);
    current='';
    append(step,binding);
    continue;
   }
   const targetRef=step.args.length===2?step.args[1]:step.args.length===1?(step.args[0]?.k==='call'&&['allow_none','deny_none'].includes(step.args[0].name)?step.args[0].args?.[0]:step.args[0]):undefined;
   if(targetRef?.k==='ref'&&currents.has(targetRef.path[0])){
    const peer=targetRef.path[0];
    const peerRow=lineage.rows.get(peer)??lineage.sourceRow(currents.get(peer)!);
    projected=lineage.join(projected??lineage.sourceRow(current),peerRow,step.args.length===1&&step.args[0]?.name!=='allow_none');
    current='';
    append(step,binding);
    continue;
   }
   if(!current&&step.args.length<=2){
    const arg=step.args[0],option=arg?.k==='call'&&['deny_none','allow_none'].includes(arg.name);
    const symbol=option?arg.args[0]:arg;
    const name=symbol?.path?.[0];
    if(!projected||!model||step.args.length!==1||!name||!binding){result.push(wrapped);continue;}
    const endpoints=lineage.endpoints(projected);
    const bridges=endpoints.flatMap(anchor=>{
     const union=model.abstractDatasetUnions?.get(anchor.dataset.id);
     const edge=union?.relations?.find(r=>r.symbol===name);
     if(edge)return [{anchor,peer:Object.values(model.datasets).find(d=>d.id===edge.peer),cardinality:edge.cardinality?.to}];
     return publicEndpoints(model,name,anchor.dataset.id).filter(m=>m.edge.peer===anchor.dataset.id)
      .map(({candidate,edge})=>({anchor,peer:dataset({k:'call',at:step.at,args:[ref(candidate.id,step.at)]}),cardinality:edge.cardinality?.from}));
    });
    const matches=endpoints.flatMap(({dataset:source})=>{
     const published=publicEndpoints(model,name,source.id).find(match=>match.member?.relation);
     const edge=model.relations?.[published?.member?.relation??name];
     if(!edge)return [];
     const forward=relationForEndpoints(model,edge,source.id,edge.to);
     const reverse=relationForEndpoints(model,edge,edge.from,source.id);
     if(forward&&reverse)fail(step,'Cannot identify a unique relation direction from the projected endpoint');
     return forward||reverse?[{edge,forward,reverse}]:[];
    });
    if(matches.length+bridges.length>1)fail(step,'投影结果保留了多个可用的关系端点，请先投影所需端点的身份。');
    if(bridges.length){
     const {anchor,peer,cardinality}=bridges[0];
     if(!peer)return fail(step,'Missing published peer Dataset');
     if(!option&&cardinality!=='One'&&cardinality!=='Many1')warn?.({
      at:symbol.at,end:symbol.end,code:'optional-connect',expression:name,
      message:'Connection may have no match; defaults to inner_join (deny_none)',
      reason:'关系 '+name+' 沿本次方向可能未匹配，当前对端基数为 '+(cardinality??'Optional')+'。默认按 inner_join（deny_none）排除未匹配行。',
      suggestion:'若确认排除未匹配行请用 connect(deny_none('+name+')) 显式确认；若需保留未匹配行请改用 connect(allow_none('+name+'))。'
     });
     const {prefix,result:target,peerColumns,bridgeKeys}=projectedPeer(binding,peer,step,anchor);
     const policy={k:'call',name:option?arg.name:'deny_none',args:[target],at:step.at};
     result.push({...binding,peerPrefix:prefix,peerColumns,value:{...step,args:[policy],bridgeKeys}});
     projected={...projected,peers:[...projected.peers,binding.name]};
     continue;
    }
    if(!matches.length)fail(step,'无法从投影列确定关系端点。请核对关系及其端点的完整身份键。');
    const [{edge,forward,reverse}]=matches;
    const cardinality=forward?edge.toCardinality:edge.fromCardinality;
    if(!option&&(cardinality==='Optional'||cardinality==='Many0'))warn?.({
     at:symbol.at,end:symbol.end,code:'optional-connect',expression:name,
     message:'Connection may have no match; defaults to inner_join (deny_none)',
     reason:'关系 '+name+' 沿本次方向可能未匹配，当前对端基数为 '+cardinality+'。默认按 inner_join（deny_none）排除未匹配行。',
     suggestion:'若确认排除未匹配行请用 connect(deny_none('+name+')) 显式确认；若需保留未匹配行请改用 connect(allow_none('+name+'))。'
    });
    const peer=Object.values(model.datasets).find(d=>d.id===(forward?edge.to:edge.from));
    if(!peer)return fail(step,'Missing published peer Dataset');
    const concrete={...symbol,path:[edge.symbol]};
    const policy=option?{...arg,args:[concrete]}:{k:'call',name:'deny_none',args:[concrete],at:step.at};
    const {prefix,result:target,peerColumns}=projectedPeer(binding,peer,step);
    result.push({...binding,peerPrefix:prefix,peerColumns,value:{...step,args:[policy,target],wireSymbol:(forward??reverse)?.wireSymbol}});
    projected={...projected,peers:[...projected.peers,binding.name]};
    continue;
   }
   if(step.args.length===3){
    if(step.args.slice(1).some((n:Node)=>n.k!=='ref'||n.path.length!==1||!datasets.has(currents.get(n.path[0])??n.path[0])))
     fail(step,'connect(Relation, from_node, to_node) requires two declared model nodes',{
      code:'projected-connect-relation',end:step.end,
      reason:'connect(Relation, from_node, to_node) 只能连接未投影/未合并的原始模型节点；对 union_all! 或 project 后的结果不能按 Relation 符号连接。',
      suggestion:'若其中一端是 projection 或 union_all! 结果，请改用身份匹配 connect(deny_none(right)) / connect(allow_none(right)) 或值匹配 filter(exists(left.key, right.key))；也可在投影或合并前对原始模型节点执行 connect。'
     });
    connectNodes(step,step.args,binding);
    continue;
   }
   if(step.args.length!==1)fail(step,'Use connect(Relation).as!(peer), or connect(Relation, from_node, to_node) with declared endpoints');
   const policy=step.args[0];
   const symbol=policy.k==='call'&&['allow_none','deny_none'].includes(policy.name)?policy.args[0]:policy;
   if(!symbol)fail(policy,'Missing Relation symbol');
   const source=datasets.get(current);
   if(!source)return fail(step,'connect requires a current model node before projection');
   const resolved=resolveRelationFromDataset(symbol,source,step,'connect');
   if(resolved.kind==='mismatch')throw mismatchFault(symbol,step,source.symbol,resolved);
   const peer=binding?.name??'__node_'+next++;
   add(peer,resolved.peerDataset,step.at,binding,resolved.unionSource);
   const nextPolicy=policy===symbol?resolved.resolvedSymbol:{...policy,args:[resolved.resolvedSymbol,...policy.args.slice(1)]};
   const from=ref(resolved.forward?current:peer,step.at),to=ref(resolved.forward?peer:current,step.at);
   connectNodes(step,[nextPolicy,from,to]);
  }
  return {start:root,steps:result,current,projected,group,active};
 }
 const bindings:Node[]=[];
 const final=checkBindings(block,binding=>{
  if(binding.value.k==='call'&&binding.value.name==='from'){
   datasets.set(binding.name,dataset(binding.value));currents.set(binding.name,binding.name);bindings.push(binding);return;
  }
  const value=binding.value;
  const part=chain(value.k==='pipeline'?value.start:value,value.k==='pipeline'?value.steps:[]);
  registerPlan(binding.name,part,part.steps.length>0||derived.has(part.start.path?.[0]));
  bindings.push({...binding,value:part.steps.length?{k:'pipeline',start:part.start,steps:part.steps,at:value.at}:part.start});
 },report,()=>chain(block.start,block.steps));
 const lowered={...block,bindings:[...nodes,...bindings],start:final.start,steps:final.steps};
 if(pendingPeers.length){
  resolveMember(lowered);
  for(const finish of pendingPeers)finish();
 }
 return lowered;
}
