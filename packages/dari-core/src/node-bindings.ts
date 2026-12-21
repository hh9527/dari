import {datasetKeys,evidenceMembers} from './dataset.ts';
import {checkBindings,type WarnReporter} from './diagnostics.ts';
const displayBinding=(n:Node)=>String((n.displayPath??n.path)[0]).replace(/^@local\/\d+\/\d+\//,'');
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

export function datasetNavRoles(model:ModelPort,datasetId:string):string[]{
 const roles=new Set<string>();
 const union=model.abstractDatasetUnions?.get(datasetId);
 for(const edge of union?.relations??[])if(edge.fromRole)roles.add(edge.fromRole);
 for(const r of [...Object.values(model.relations??{}),...(model.inheritedRelations??[])]){
  if(r.from===datasetId&&r.fromRole)roles.add(r.fromRole);
  if(r.to===datasetId&&r.toRole)roles.add(r.toRole);
 }
 for(const u of model.abstractDatasetUnions?.values()??[]){
  if(!u.all||!u.members)continue;
  for(const edge of u.relations??[])if(edge.peer===datasetId&&edge.toRole)roles.add(edge.toRole);
 }
 return [...roles].sort();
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
 if(block.k!=='query'||block.loweredBindings)return block;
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
  if(node.k==='nav')return {...node,base:normalizeSource(node.base)};
  if(node.k==='bind')return {...node,value:normalizeSource(node.value)};
  if(node.k==='call'&&node.name==='from'&&node.args.length===1){
   const arg=node.args[0],bind=arg?.k==='bind'?arg:undefined,target=bind?bind.value:arg;
   const union=target?.k==='ref'&&target.path.length===1?model?.abstractDatasetUnions?.get(target.path[0]):undefined;
   if(union?.rowType){
    const scopeTarget={...target,path:[union.id],scope:target};
    return {...node,unionSource:true,args:[bind?{...bind,value:scopeTarget}:scopeTarget]};
   }
   return {...node,args:[normalizeSource(arg)]};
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
   const [target,selectionArg]=node.args;
   const selBind=selectionArg?.k==='bind'?selectionArg:undefined;
   const selection=selBind?selBind.value:selectionArg;
   const unions=[...model?.abstractDatasetUnions?.values()??[]]
    .filter(union=>union.rowType===target.path[0]&&union.members);
   if(node.name==='union_all!'){
    validateTraits(target,unions);
    return {...node,args:[target,normalizeSource(selectionArg)]};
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
   if(named){
    const wrappedTarget={...target,path:[named.id],scope:selection};
    return {...node,name:'from',unionSource:true,args:[selBind?{...selBind,value:wrappedTarget}:wrappedTarget]};
   }
   if(selection.k!=='array'||!selection.items.length)
    throw new Fault('Use a nonempty static Dataset list or '+unions.map(u=>u.all??u.id).join(', '),selection.at,{end:selection.end});
   const ids=selection.items.map((item:Node)=>item.k==='ref'&&model?findDataset(model,item.path[0])?.id:undefined);
   const scope=unions.find(u=>ids.every((id:string|undefined)=>id&&u.members?.some(member=>member.dataset===id)))??primary;
   const wrappedTarget={...target,path:[scope.id],scope:selection};
   return {...node,name:'from',unionSource:true,args:[selBind?{...selBind,value:wrappedTarget}:wrappedTarget,...selection.items]};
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
  if(node.k==='alias'||node.k==='bind'||node.k==='nav'||
   (node.k==='call'&&['connect','exists','union_all!','pair','from'].includes(node.name)))return true;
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
 const lineage=rowLineage(datasets,currents,model);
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
  const targetDs=datasets.get(currents.get(target.path[0])??target.path[0]);
  const unionRel=targetDs&&[...model?.abstractDatasetUnions?.values()??[]].flatMap(u=>
   (u.relations??[]).map(r=>({u,r}))).find(({u,r})=>r.symbol===symbol.path[0]&&
   (r.peer===targetDs.id||u.id===targetDs.id||u.datasets.includes(targetDs.id)));
  const roleName=unionRel?(unionRel.r.peer===targetDs?.id?unionRel.r.toRole:unionRel.r.fromRole):undefined;
  if(!roleName)return call;
  const policy={k:'call',name:'deny_none',args:[{k:'nav',base:target,role:roleName,at,roleAt:at}],at};
  const connect={k:'call',name:'connect',args:[{k:'bind',name:peer,value:policy,at}],at};
  const part=chain(target,[connect]);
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
 function existsNavigation(arg?:Node):Node|undefined{
  const value=arg?.k==='bind'?arg.value:arg;
  const nav=value?.k==='call'&&value.name==='deny_none'&&value.args.length===1?value.args[0]:value;
  return nav?.k==='nav'?nav:undefined;
 }
 function isNavExists(node:Node):boolean{
  return node.k==='call'&&node.name==='exists'&&existsNavigation(node.args[0])!==undefined;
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
    if(isNavExists(node)){
     if(existsNavigation(node.args[0])?.base.k==='current')return true;
     if(node.args.length===2&&node.args[1]?.k==='ref'&&node.args[1].path.length===1&&(derived.has(node.args[1].path[0])||lineage.rows.has(node.args[1].path[0])))return true;
     if(node.args.length>=2&&!(node.args.length===2&&node.args[1]?.k==='literal'&&node.args[1].literal==='Int'))return needsWitnessPlan(node.args[1]);
     return false;
    }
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
 function resolveNavRole(nav:Node,sourceDataset:DatasetSymbol,site:Node):Extract<ResolvedRelation,{kind:'match'}>|undefined{
  const role=nav.role;
  const union=model?.abstractDatasetUnions?.get(sourceDataset.id);
  const unionRelation=union?.relations?.find(relation=>relation.fromRole===role);
  if(unionRelation){
   const peer=Object.values(model!.datasets).find(candidate=>candidate.id===unionRelation.peer);
   if(!peer)return fail(site,'Relation peer must resolve to a published Dataset');
   return {kind:'match',resolvedSymbol:{...ref(unionRelation.symbol,nav.roleAt??site.at),end:nav.end},peerDataset:peer,forward:true};
  }
  const byId=new Map<string,RelationSymbol>();
  for(const relation of [...Object.values(model?.relations??{}),...(model?.inheritedRelations??[])]){
   if(!byId.has(relation.id)||model?.relations?.[relation.symbol])byId.set(relation.id,relation);
  }
  const matches=[...byId.values()].filter(r=>
   (r.from===sourceDataset.id&&r.fromRole===role)||(r.to===sourceDataset.id&&r.toRole===role));
  if(matches.length>1)fail(nav,'Ambiguous navigation role ->'+role+' on '+sourceDataset.symbol);
  if(matches.length===1){
   const relation=matches[0];
   const forward=relation.from===sourceDataset.id&&relation.fromRole===role;
   const peerId=forward?relation.to:relation.from;
   const peer=Object.values(model!.datasets).find(candidate=>candidate.id===peerId);
   if(!peer)return fail(site,'Relation peer must resolve to a published Dataset');
   const resolvedName=model?.relations?.[relation.symbol]?relation.symbol:(relation.inherited_from??relation.symbol);
   return {
    kind:'match',
    resolvedSymbol:{...ref(resolvedName,nav.roleAt??site.at),end:nav.end},
    peerDataset:peer,
    forward,
    wireSymbol:model?.relations?.[relation.symbol]?undefined:relation.symbol
   };
  }
  for(const candidate of model?.abstractDatasetUnions?.values()??[]){
   if(!candidate.all||!candidate.members)continue;
   const edge=candidate.relations?.find(relation=>relation.peer===sourceDataset.id&&relation.toRole===role);
   if(!edge)continue;
   const unionSource:Node={k:'call',name:'from',unionSource:true,args:[ref(candidate.id,site.at)],at:site.at};
   return {
    kind:'match',
    resolvedSymbol:{...ref(edge.symbol,nav.roleAt??site.at),end:nav.end},
    peerDataset:dataset(unionSource),
    forward:false,
    unionSource
   };
  }
  return undefined;
 }
 function requireNavRole(nav:Node,sourceDataset:DatasetSymbol,site:Node):Extract<ResolvedRelation,{kind:'match'}>{
  const match=resolveNavRole(nav,sourceDataset,site);
  if(match)return match;
  const available=model?datasetNavRoles(model,sourceDataset.id):[];
  throw new Fault(`Unknown navigation role ->${nav.role} on ${sourceDataset.symbol}`,nav.roleAt??site.at,{
   code:'unknown-nav-role',end:nav.end,
   reason:`${sourceDataset.symbol} 上没有名为 ->${nav.role} 的关系导航。`,
   suggestion:available.length
    ?`可用关系导航：${available.slice(0,12).join('、')}${available.length>12?'…':''}`
    :`${sourceDataset.symbol} 没有已发布的关系导航。`
  });
 }
 function selectRowEndpoint(row:RowLineage,nav:Node,site:Node){
  const endpoints=lineage.endpoints(row);
  const matches=endpoints.flatMap(endpoint=>{
   const r=resolveNavRole(nav,endpoint.dataset,site);
   return r?[{endpoint,resolved:r}]:[];
  });
  if(matches.length>0){
   const minRank=Math.min(...matches.map(item=>item.endpoint.rank));
   const ranked=matches.filter(item=>item.endpoint.rank===minRank);
   const seen=new Map<string,typeof ranked[number]>();
   for(const item of ranked){
    const sig=item.endpoint.dataset.id+'\0'+[...item.endpoint.keys.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,v])=>k+'='+v).join(',');
    if(!seen.has(sig))seen.set(sig,item);
   }
   const best=[...seen.values()];
   if(best.length>1)return fail(site,'投影结果保留了多个可用的关系端点，请先投影所需端点的身份。');
   return best[0];
  }
  if(endpoints.length===1)requireNavRole(nav,endpoints[0].dataset,site);
  return fail(site,'无法从投影列确定关系端点 ->'+nav.role+'。请核对关系及其端点的完整身份键或引用键。');
 }
 function derivedRowForNav(nav:Node,projectedRow?:RowLineage,requireInactive=false):RowLineage|undefined{
  if(nav.base.k==='current')return projectedRow;
  if(nav.base.k==='ref'&&nav.base.path.length===1){
   if(projectedRow?.peers.includes(nav.base.path[0]))return {columns:new Map(),peers:[nav.base.path[0]]};
   const baseId=currents.get(nav.base.path[0])??nav.base.path[0];
   if((!requireInactive||!activeHas(baseId))&&!datasets.has(baseId)&&lineage.rows.has(nav.base.path[0])){
    return lineage.rows.get(nav.base.path[0]);
   }
  }
  return undefined;
 }
 let currentActive:ReadonlySet<string>|undefined;
 function activeHas(id:string){return Boolean(currentActive?.has(id));}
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
  let first=start.k==='alias'?start.value:start;
  let bound=start.k==='alias'?start:undefined;
  let current:string='',root:Node=start;
  let preProjected:RowLineage|undefined,preGroup:ReturnType<typeof lineage.grouping>|undefined;
  if(first.k==='call'&&first.name==='union_all!'){
   const [target,selArg]=first.args;
   const selBind=selArg?.k==='bind'?selArg:undefined;
   let list=selBind?selBind.value:selArg;
   if(list?.k==='array'){
    const hoistedItems=list.items.map((item:Node)=>{
     if(item.k==='pipeline'||(item.k==='call'&&['from','union_all!'].includes(item.name))){
      const branchStart=item.k==='pipeline'?item.start:item;
      const branchSteps=item.k==='pipeline'?item.steps:[];
      const part=chain(branchStart,branchSteps);
      const branchName='@branch/'+next++;
      bindings.push({k:'let',name:branchName,at:item.at,value:part.steps.length?{k:'pipeline',start:part.start,steps:part.steps,at:item.at}:part.start});
      registerPlan(branchName,part,part.steps.length>0||derived.has(part.start.path?.[0]));
      return ref(branchName,item.at);
     }
     return item;
    });
    list={...list,items:hoistedItems};
   }
   const cleanFirst={...first,args:[target,list]};
   if(selBind&&!bound)bound={k:'alias',name:selBind.name,nameAt:selBind.nameAt,displayName:selBind.displayName,value:cleanFirst,at:first.at};
   if(cleanFirst.args[1]?.k==='array'){
    const inputs=cleanFirst.args[1].items.map((item:Node)=>datasets.get(currents.get(item.path?.[0])??''));
    const ids=inputs.map((input:DatasetSymbol|undefined)=>input?.id);
    const sources=model?.castTargets?.get(target.path[0])?.sources;
    const union=[...model?.abstractDatasetUnions?.values()??[]].find(u=>u.rowType===target.path[0]&&
     u.members&&ids.every((id:string)=>u.members?.some(member=>member.dataset===id)));
    if(union&&new Set(ids).size===ids.length&&(!sources||inputs.every((input:DatasetSymbol)=>sources.includes(input.symbol)))){
     inputs.forEach((input:DatasetSymbol,index:number)=>{
      const member=union.members?.find(m=>m.dataset===input.id);
      requireTraits(target.traits??[],member,input.symbol,cleanFirst.args[1].items[index]);
     });
     cleanFirst.unionId=union.id;
     current=bound?.name??'__union_'+next++;
     datasets.set(current,dataset({k:'call',args:[ref(union.id,first.at)],at:first.at}));
     currents.set(current,current);
     root=bound?{...bound,value:cleanFirst}:{k:'alias',name:current,value:cleanFirst,at:first.at};
    }else{root=bound?{...bound,value:cleanFirst}:cleanFirst;current='';}
   }else{root=bound?{...bound,value:cleanFirst}:cleanFirst;current='';}
  }else if(first.k==='call'&&first.name==='from'){
   if(!first.unionSource&&first.args.length!==1)return fail(first,'from requires one Dataset or query source argument');
   const arg=first.args[0],argBind=arg?.k==='bind'?arg:undefined,rawTarget=argBind?argBind.value:arg;
   if(rawTarget?.k==='ref'&&rawTarget.path.length===1&&!first.unionSource&&
     (currents.has(rawTarget.path[0])||lineage.rows.has(rawTarget.path[0])||derived.has(rawTarget.path[0]))){
    const targetName=rawTarget.path[0];
    current=currents.get(targetName)??'';
    preProjected=lineage.rows.get(targetName);
    preGroup=lineage.groups.get(targetName);
    if(argBind){
     bound={k:'alias',name:argBind.name,nameAt:argBind.nameAt,displayName:argBind.displayName,value:rawTarget,at:first.at};
     if(current)currents.set(argBind.name,current);
     if(preProjected)lineage.rows.set(argBind.name,preProjected);
     if(preGroup)lineage.groups.set(argBind.name,preGroup);
     if(derived.has(targetName))derived.add(argBind.name);
     root=bound;
    }else{
     root=rawTarget;
    }
   }else{
    const cleanFirst={...first,args:[rawTarget,...first.args.slice(1)]};
    current=bound?.name??argBind?.name??'__node_'+next++;
    const source=dataset(cleanFirst);
    const bindMeta=bound??argBind;
    add(current,source,first.at,bindMeta,model?.abstractDatasetUnions?.has(source.id)?cleanFirst:undefined);
    root=ref(current,first.at);
   }
  }else if(first.k==='ref'&&first.path.length===1&&currents.has(first.path[0])){
   root=bound??first;current=currents.get(first.path[0])!;
  }else {
   root=bound??first;current='';
  }
  const sourceSeed=root.k==='alias'?root.value.path?.[0]:root.path?.[0];
  const active=new Set<string>(scopes.get(first.path?.[0]??sourceSeed));
  if(current)active.add(current);
  if(bound&&current)currents.set(bound.name,current);
  let projected:RowLineage|undefined=preProjected??(first.k==='ref'?lineage.rows.get(first.path[0]):undefined);
  let group=preGroup??(first.k==='ref'?lineage.groups.get(first.path[0]):undefined);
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
   if(expr.k==='call'&&expr.name==='exists'){
    if(isLegacyRelationExists(expr))rejectLegacyExists(expr);
    if(isNavExists(expr))return lowerNavExists(expr,peerName,undefined);
    if([4,5].includes(expr.args.length)){
     const peerEndpoint=expr.args.slice(1,3).filter((arg:Node)=>arg.k==='ref'&&arg.path.length===1&&arg.path[0]!==peerName);
     const peerAnchor=peerEndpoint.length===1?(currents.get(peerEndpoint[0].path[0])??peerEndpoint[0].path[0]):undefined;
     if(peerAnchor&&datasets.has(peerAnchor)){
      const args=[...expr.args];
      args[3]=rewritePeerPredicate(args[3],peerAnchor,false);
      return {...expr,args};
     }
     return expr;
    }
   }
   if(expr.k==='binary')return {...expr,left:rewritePeerPredicate(expr.left,peerName,allowProjection),right:rewritePeerPredicate(expr.right,peerName,allowProjection)};
   if(expr.k==='unary')return {...expr,value:rewritePeerPredicate(expr.value,peerName,allowProjection)};
   if(expr.k==='call')return {...expr,args:expr.args.map((arg:Node)=>rewritePeerPredicate(arg,peerName,allowProjection))};
   if(expr.k==='object')return {...expr,fields:expr.fields.map((f:Node)=>({...f,value:rewritePeerPredicate(f.value,peerName,allowProjection)}))};
   if(expr.k==='array')return {...expr,items:expr.items.map((item:Node)=>rewritePeerPredicate(item,peerName,allowProjection))};
   return expr;
  }
  function isLegacyRelationExists(node:Node):boolean{
   return node.k==='call'&&node.name==='exists'&&isRelationSymbol(node.args?.[0]);
  }
  function rejectLegacyExists(node:Node):never{
   const sym=node.args[0]?.path?.[0]??'Relation';
   throw new Fault('exists no longer takes a Relation symbol '+sym+'; use anchor->role navigation syntax',node.at,{
    code:'removed-relation-exists',end:node.end,
    suggestion:'请改用 node->role 导航语法，例如 filter(exists(dev->main_alarms as al, al.alarm_severity == ...)) 或 filter(exists(dev->main_alarms))。'
   });
  }
  function lowerPathExists(call:Node,anchor:string,peer:string,binding:Node|undefined,
                           predicate:Node,minCount:Node|undefined,resolved:Extract<ResolvedRelation,{kind:'match'}>,
                           paths:NonNullable<RelationSymbol['paths']>):Node{
   if(minCount&&(minCount.k!=='literal'||minCount.literal!=='Int'||minCount.value!==1))
    return fail(minCount,'Multi-path exists only supports testing for at least one match',{
     code:'multi-path-exists-count',end:minCount.end,
     suggestion:'用 exists(node->role as peer, predicate) 判断任一路径是否匹配。多条路径可能到达同一对端，不能直接累加匹配数。'
    });
   const branches=paths.map(([left,right],index)=>{
    const [first,second]=resolved.forward?[left,right]:[right,left];
    const a=model!.relations?.[first],b=model!.relations?.[second];
    const via=resolved.forward?a?.to:a?.from;
    const intermediate=Object.values(model!.datasets).find(dataset=>dataset.id===via);
    if(!a||!b||a.paths||b.paths||!intermediate||
      (resolved.forward?a.from:a.to)!==datasets.get(anchor)?.id||
      (resolved.forward?b.from:b.to)!==via||
      (resolved.forward?b.to:b.from)!==resolved.peerDataset.id)
     return fail(call,'Invalid model relationship path for '+resolved.resolvedSymbol.path[0]);
    const hop='@path/'+next++;
    const target=index?'@path/'+next++:peer;
    add(hop,intermediate,call.at);
    add(target,resolved.peerDataset,call.at,index?undefined:binding);
    const aliases=new Map([[peer,target]]);
    function copy(value:Node):Node{
     if(value.k==='ref'&&aliases.has(value.path[0]))
      return {...value,displayPath:value.displayPath??value.path,path:[aliases.get(value.path[0]),...value.path.slice(1)]};
     if(value.k==='bind'){
      const name='@path/'+next++;
      aliases.set(value.name,name);
      return {...value,name,value:copy(value.value)};
     }
     return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,
      Array.isArray(item)?item.map(copyChild):copyChild(item)])) as Node;
    }
    const copyChild=(value:unknown)=>value&&typeof value==='object'&&'k'in value?copy(value as Node):value;
    const exists=(symbol:string,from:string,to:string,condition:Node):Node=>{
     const endpoints=resolved.forward?[from,to]:[to,from];
     return {...call,args:[{...resolved.resolvedSymbol,path:[symbol]},...endpoints.map(name=>ref(name,call.at)),condition]};
    };
    const lowered=rewritePeerPredicate(index?copy(predicate):predicate,target);
    return exists(first,anchor,hop,exists(second,hop,target,lowered));
   });
   if(!branches.length)return fail(call,'Multi-path relation requires at least one declared path');
   // OR combines witnesses without turning matched peers into input rows.
   return branches.reduce((left,right)=>({...call,k:'binary',op:'||',left,right}));
  }
  function lowerNavExists(call:Node,anchorName:string,projectedRow?:RowLineage,activeSet?:ReadonlySet<string>):Node{
   const arg0=call.args[0],argBind=arg0?.k==='bind'?arg0:undefined,nav=existsNavigation(arg0)!;
   if(call.args.length===2&&!argBind&&call.args[1]?.k==='ref'&&call.args[1].path.length===1&&
     (derived.has(call.args[1].path[0])||lineage.rows.has(call.args[1].path[0]))){
    const rightPlan=call.args[1];
    const pred={k:'literal',literal:'Bool',value:true,at:call.at};
    const row=derivedRowForNav(nav,projectedRow);
    if(row){
     const {endpoint,resolved}=selectRowEndpoint(row,nav,call);
     return {...call,args:[resolved.resolvedSymbol,ref(resolved.forward?endpoint.name:rightPlan.path[0],call.at),ref(resolved.forward?rightPlan.path[0]:endpoint.name,call.at),pred]};
    }
    if(nav.base.k==='current'&&!projectedRow){
     if(anchorName&&datasets.has(anchorName)){
      const resolved=requireNavRole(nav,datasets.get(anchorName)!,call);
      return {...call,args:[resolved.resolvedSymbol,ref(resolved.forward?anchorName:rightPlan.path[0],call.at),ref(resolved.forward?rightPlan.path[0]:anchorName,call.at),pred]};
     }
     return fail(call,'exists($->'+nav.role+') requires a single active node or projected row; use node->'+nav.role);
    }
    if(nav.base.k==='ref'){
     const baseId=currents.get(nav.base.path[0])??nav.base.path[0];
     const src=datasets.get(baseId);
     if(!src)return fail(call,'Unknown exists anchor '+displayBinding(nav.base));
     const resolved=requireNavRole(nav,src,call);
     return {...call,args:[resolved.resolvedSymbol,ref(resolved.forward?baseId:rightPlan.path[0],call.at),ref(resolved.forward?rightPlan.path[0]:baseId,call.at),pred]};
    }
   }
   if(call.args.length>3)fail(call,'exists(anchor->role as peer, predicate[, min_count]) accepts at most 3 arguments');
   const arg1Int=call.args.length===2&&call.args[1]?.k==='literal'&&call.args[1].literal==='Int';
   const pred=call.args.length>=2&&!arg1Int?call.args[1]:{k:'literal',literal:'Bool',value:true,at:call.at};
   const minCount=arg1Int?call.args[1]:call.args.length>=3?call.args[2]:undefined;
   const peerAlias=argBind?.name??'__node_'+next++;
   const targetRow=derivedRowForNav(nav,projectedRow);
   if(targetRow){
    const {resolved}=selectRowEndpoint(targetRow,nav,call);
    if(model?.relations?.[resolved.resolvedSymbol.path[0]]?.paths)
     return fail(call,'Multi-path exists requires a model node before projection',{
      code:'multi-path-exists-scope',end:call.end,
      suggestion:'请把多路径 filter(exists(...)) 放到投影和分组之前。'
     });
    add(peerAlias,resolved.peerDataset,call.at,argBind,resolved.unionSource);
    const loweredPred=rewritePeerPredicate(pred,peerAlias);
    let targetRef:Node=ref(peerAlias,call.at);
    if(loweredPred.k!=='literal'||loweredPred.value!==true){
     const at=pred.at,alias='@witness/'+next++;
     const part=chain(ref(peerAlias,call.at),[{k:'call',name:'filter',args:[loweredPred],at}]);
     bindings.push({k:'let',name:alias,at,value:{k:'pipeline',start:part.start,steps:part.steps,at}});
     registerPlan(alias,part,true);
     targetRef=ref(alias,at);
    }
    return {...call,minCount,wireSymbol:resolved.wireSymbol,args:[resolved.resolvedSymbol,targetRef]};
   }
   if(nav.base.k==='current'){
    if(anchorName&&datasets.has(anchorName)&&(!activeSet||activeSet.size===1)){
     const resolved=requireNavRole(nav,datasets.get(anchorName)!,call);
     const paths=model?.relations?.[resolved.resolvedSymbol.path[0]]?.paths;
     if(paths)return lowerPathExists(call,anchorName,peerAlias,argBind,pred,minCount,resolved,paths);
     add(peerAlias,resolved.peerDataset,call.at,argBind,resolved.unionSource);
     const loweredPred=rewritePeerPredicate(pred,peerAlias);
     const fromRef=ref(resolved.forward?anchorName:peerAlias,call.at);
     const toRef=ref(resolved.forward?peerAlias:anchorName,call.at);
     return {...call,args:minCount?[resolved.resolvedSymbol,fromRef,toRef,loweredPred,minCount]:[resolved.resolvedSymbol,fromRef,toRef,loweredPred]};
    }
    return fail(call,'exists($->'+nav.role+') requires a single active node or projected row; use node->'+nav.role);
   }
   if(nav.base.k!=='ref'||nav.base.path.length!==1)return fail(nav,'Expected a bound model node before ->'+nav.role);
   const resolvedAnchor=currents.get(nav.base.path[0])??nav.base.path[0];
   const sourceDataset=datasets.get(resolvedAnchor);
   if(!sourceDataset)return fail(nav.base,'Unknown model node '+displayBinding(nav.base)+' in exists');
   if(anchorName&&resolvedAnchor!==anchorName)
    fail(call,'Nested exists must start from the enclosing peer',{code:'nested-exists',end:call.end});
   const resolved=requireNavRole(nav,sourceDataset,call);
   const paths=model?.relations?.[resolved.resolvedSymbol.path[0]]?.paths;
   if(paths)return lowerPathExists(call,resolvedAnchor,peerAlias,argBind,pred,minCount,resolved,paths);
   add(peerAlias,resolved.peerDataset,call.at,argBind,resolved.unionSource);
   const loweredPred=rewritePeerPredicate(pred,peerAlias);
   const fromRef=ref(resolved.forward?resolvedAnchor:peerAlias,call.at);
   const toRef=ref(resolved.forward?peerAlias:resolvedAnchor,call.at);
   return {...call,args:minCount?[resolved.resolvedSymbol,fromRef,toRef,loweredPred,minCount]:[resolved.resolvedSymbol,fromRef,toRef,loweredPred]};
  }
  for(const wrapped of steps){
   let derivedFilter=false;
   const binding=wrapped.k==='alias'?wrapped:undefined;
   let step=binding?.value??wrapped;
   // Boolean siblings share the same row representation, regardless of order.
   const independent=step.name==='filter'&&step.args.some(needsWitnessPlan);
   const normalize=(node:Node):Node=>{
    if(node.k==='call'&&node.name==='exists'){
     if(isLegacyRelationExists(node))rejectLegacyExists(node);
     let normalized=isNavExists(node)?lowerNavExists(node,active.size===1?current:'',projected,active):node;
     if(normalized.k==='binary')return normalized;
     if([4,5].includes(normalized.args.length)&&!isNavExists(node)){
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
    let nextStep=step;
    if(step.name==='pair'&&step.args[0]?.k==='call'&&step.args[0].name==='from'){
     const rightFrom=step.args[0];
     if(rightFrom.args.length!==1)fail(rightFrom,'from requires one Dataset argument');
     const pArg=rightFrom.args[0],pBind=pArg?.k==='bind'?pArg:undefined,pTarget=pBind?pBind.value:pArg;
     const cleanFrom={...rightFrom,args:[pTarget]};
     const pSource=dataset(cleanFrom);
     const pName=pBind?.name??'__node_'+next++;
     add(pName,pSource,rightFrom.at,pBind,model?.abstractDatasetUnions?.has(pSource.id)?cleanFrom:undefined);
     nextStep={...step,args:[ref(pName,rightFrom.at)]};
    }
    const lowered=nextStep.name==='filter'?{...nextStep,args:nextStep.args.map(normalize)}:nextStep;
    if(nextStep.name==='pair'&&nextStep.args[0]?.k==='ref'){
     const peer=currents.get(nextStep.args[0].path[0]);
     if(peer)active.add(peer);
    }
    if(current&&(nextStep.name==='order_by'||derivedFilter)){
     projected=lineage.sourceRow(current);
     current='';
    }
    if(nextStep.name==='group_by'&&nextStep.args[0])group=lineage.grouping(nextStep.args[0],current,projected,group);
    if(nextStep.name==='project'){
     projected=lineage.project(nextStep.args[0],current,projected,group);
     current='';group=undefined;
    }
    if(nextStep.name==='wide_per'){
     const part=nextStep.args[0];
     if(part?.k==='object'){
      const nextProjected=lineage.project(part,current,projected,group);
      projected=nextProjected;
      current='';group=undefined;
     }else if(part?.k==='ref'&&part.path.length===1){
      const row=projected??(current?lineage.sourceRow(current):undefined);
      if(row)projected={columns:row.columns,peers:[]};
      current='';group=undefined;
     }else{
      projected={columns:new Map(),peers:[]};
      current='';group=undefined;
     }
    }
    if(nextStep.name==='cast_as'){
     projected={columns:new Map(),peers:[]};
     current='';group=undefined;
    }
    append(lowered,binding);
    continue;
   }
   // Lower connect(...) forms:
   // 1) connect(policy?(anchor->role) [as peer])
   // 2) connect(policy?(anchor->role), right_plan [as peer])
   // 3) connect(policy?(right_plan) [as peer])
   if(step.args.length<1||step.args.length>2){
    const sym=step.args[0]?.k==='call'?step.args[0].args?.[0]:step.args[0];
    if(step.args.length===3&&isRelationSymbol(sym))
     throw new Fault('connect no longer takes a Relation symbol; use anchor->role navigation',step.at,{
      code:'removed-relation-connect',end:step.end,
      suggestion:'请改用 node->role 导航语法：connect(deny_none(a->role) as b)。'
     });
    fail(step,'connect requires (policy?(anchor->role) as peer), (policy?(anchor->role), right_plan as peer), or (policy?(right_plan) as peer)');
   }
   if(step.args.length===2){
    const [arg0,arg1]=step.args;
    if(arg0.k==='bind')fail(arg0,'Put "as ident" on the right plan argument, e.g. connect(deny_none(a->role), right as peer)');
    const policy=arg0.k==='call'&&['allow_none','deny_none'].includes(arg0.name)?arg0:undefined;
    const nav=policy?policy.args[0]:arg0;
    const rightBind=arg1.k==='bind'?arg1:undefined;
    const rightRef=rightBind?rightBind.value:arg1;
    if(nav?.k!=='nav'||rightRef?.k!=='ref'||rightRef.path.length!==1)
     fail(step,'2-arg connect requires (policy?(anchor->role), right_plan [as peer])');
    const rightAlias=rightBind?{k:'alias',name:rightBind.name,nameAt:rightBind.nameAt,displayName:rightBind.displayName,value:step,at:rightBind.at}:undefined;
    let loweredStep:Node;
    currentActive=active;
    const targetRow=derivedRowForNav(nav,projected,true);
    if(targetRow){
     const {endpoint,resolved}=selectRowEndpoint(targetRow,nav,step);
     const nextPolicy=policy?{...policy,args:[resolved.resolvedSymbol]}:resolved.resolvedSymbol;
     const from=ref(resolved.forward?endpoint.name:rightRef.path[0],step.at);
     const to=ref(resolved.forward?rightRef.path[0]:endpoint.name,step.at);
     loweredStep={...step,args:[nextPolicy,from,to],navHint:`${nav.base.k==='current'?'$':displayBinding(nav.base)}->${nav.role}`};
    }else if(nav.base.k==='current'){
     if(!current||active.size!==1||!datasets.has(current))
      return fail(step,'connect($->'+nav.role+') requires a single active node or projected row; use node->'+nav.role);
     const resolved=requireNavRole(nav,datasets.get(current)!,step);
     const nextPolicy=policy?{...policy,args:[resolved.resolvedSymbol]}:resolved.resolvedSymbol;
     const from=ref(resolved.forward?current:rightRef.path[0],step.at);
     const to=ref(resolved.forward?rightRef.path[0]:current,step.at);
     loweredStep={...step,args:[nextPolicy,from,to],navHint:`$->${nav.role}`};
    }else if(nav.base.k==='ref'&&nav.base.path.length===1){
     const anchorId=currents.get(nav.base.path[0])??nav.base.path[0];
     const source=datasets.get(anchorId);
     if(!source||!active.has(anchorId))
      return fail(nav.base,'Relation anchor '+displayBinding(nav.base)+' is not active in this plan',{code:'relation-scope',end:nav.base.end});
     const resolved=requireNavRole(nav,source,step);
     const nextPolicy=policy?{...policy,args:[resolved.resolvedSymbol]}:resolved.resolvedSymbol;
     const from=ref(resolved.forward?anchorId:rightRef.path[0],step.at);
     const to=ref(resolved.forward?rightRef.path[0]:anchorId,step.at);
     loweredStep={...step,args:[nextPolicy,from,to],navHint:`${displayBinding(nav.base)}->${nav.role}`};
    }else{
     return fail(nav,'Expected a bound model node before ->'+nav.role);
    }
    loweredStep=explicitPeer(loweredStep,active,first.path?.[0],projected);
    loweredStep=boundPublicMatch(loweredStep);
    if(loweredStep.witness){
     if(rightBind){
      const members=peerMembers.get(loweredStep.witness.role);
      if(members)peerMembers.set(rightBind.name,members);
      loweredStep.witness={...loweredStep.witness,role:rightBind.name};
     }
     projected=projected??lineage.sourceRow(current);
     current='';
     append(loweredStep,rightAlias);
     continue;
    }
    const targetRef=loweredStep.args.length===2?loweredStep.args[1]:undefined;
    if(targetRef?.k==='ref'&&currents.has(targetRef.path[0])){
     const peer=targetRef.path[0];
     const peerRow=lineage.rows.get(peer)??lineage.sourceRow(currents.get(peer)!);
     projected=lineage.join(projected??lineage.sourceRow(current),peerRow,loweredStep.args[0]?.name!=='allow_none');
     current='';
     append(loweredStep,rightAlias);
     continue;
    }
    connectNodes(loweredStep,loweredStep.args,rightAlias);
    continue;
   }
   // 1-arg connect(arg0)
   const arg0=step.args[0];
   const argBind=arg0.k==='bind'?arg0:undefined;
   const rawArg0=argBind?argBind.value:arg0;
   const policy=rawArg0.k==='call'&&['allow_none','deny_none'].includes(rawArg0.name)?rawArg0:undefined;
   const inner=policy?policy.args[0]:rawArg0;
   const stepBinding=argBind?{k:'alias',name:argBind.name,nameAt:argBind.nameAt,displayName:argBind.displayName,value:step,at:argBind.at}:undefined;
   if(isRelationSymbol(inner))
    throw new Fault('connect no longer takes a Relation symbol; use anchor->role navigation',step.at,{
     code:'removed-relation-connect',end:step.end,
     suggestion:'请改用 node->role 导航语法：connect(deny_none(a->role) as b)。'
    });
   if(inner?.k==='ref'){
    // Identity join to a top-level data right plan
    const peer=inner.path[0];
    if(currents.has(peer)||lineage.rows.has(peer)){
     const peerRow=lineage.rows.get(peer)??lineage.sourceRow(currents.get(peer)!);
     projected=lineage.join(projected??lineage.sourceRow(current),peerRow,policy?.name!=='allow_none');
     current='';
     append({...step,args:[rawArg0]},stepBinding);
     continue;
    }
    fail(inner,'Unknown connect target '+displayBinding(inner)+'; use anchor->role for model navigation or a top-level data plan',{code:'relation-scope',end:inner.end});
   }
   if(inner?.k!=='nav')fail(step,'connect requires anchor->role or a top-level data plan');
   const nav=inner;
   currentActive=active;
   const targetRow=derivedRowForNav(nav,projected,true);
   if(targetRow){
    if(!model)return fail(step,'connect($->'+nav.role+') requires a loaded model');
    const {endpoint,resolved}=selectRowEndpoint(targetRow,nav,step);
    const relSym=resolved.resolvedSymbol;
    const isUnion=resolved.unionSource||model.abstractDatasetUnions?.has(endpoint.dataset.id);
    const unionEdge=isUnion
     ?(model.abstractDatasetUnions?.get(endpoint.dataset.id)?.relations?.find(r=>r.symbol===relSym.path[0])
      ??publicEndpoints(model,relSym.path[0],endpoint.dataset.id).find(m=>m.edge.peer===endpoint.dataset.id)?.edge)
     :undefined;
    const concrete=model.relations?.[relSym.path[0]];
    const cardinality=unionEdge?(resolved.forward?unionEdge.cardinality?.to:unionEdge.cardinality?.from)
     :concrete?(resolved.forward?concrete.toCardinality:concrete.fromCardinality):'Optional';
    const navLabel=`${nav.base.k==='current'?'$':displayBinding(nav.base)}->${nav.role}`;
    if(!policy&&(cardinality==='Optional'||cardinality==='Many0'))warn?.({
     at:nav.roleAt??nav.at,end:nav.end,code:'optional-connect',expression:navLabel,
     message:'Connection may have no match; defaults to inner_join (deny_none)',
     reason:'导航 '+navLabel+' 沿本次方向可能未匹配，当前对端基数为 '+cardinality+'。默认按 inner_join（deny_none）排除未匹配行。',
     suggestion:'若确认排除未匹配行请用 connect(deny_none('+navLabel+') as '+(argBind?.displayName??'peer')+') 显式确认；若需保留未匹配行请改用 connect(allow_none('+navLabel+') as '+(argBind?.displayName??'peer')+')。'
    });
    const peerBind=stepBinding??{k:'alias',name:'__peer_'+next++,at:step.at};
    const nextPolicy={k:'call',name:policy?policy.name:'deny_none',args:[relSym],at:step.at};
    const baseRow=projected??targetRow;
    if(unionEdge){
     const {prefix,result:target,peerColumns,bridgeKeys}=projectedPeer(peerBind,resolved.peerDataset,{...step,args:[nextPolicy]},resolved.unionSource?undefined:endpoint);
     const rewrittenPolicy={...nextPolicy,args:[target]};
     result.push({...peerBind,peerPrefix:prefix,peerColumns,value:{...step,args:[rewrittenPolicy],bridgeKeys}});
     projected={...baseRow,peers:[...baseRow.peers,peerBind.name]};
     continue;
    }
    const {prefix,result:target,peerColumns}=projectedPeer(peerBind,resolved.peerDataset,step);
    result.push({...peerBind,peerPrefix:prefix,peerColumns,value:{...step,args:[nextPolicy,target],wireSymbol:resolved.wireSymbol}});
    projected={...baseRow,peers:[...baseRow.peers,peerBind.name]};
    continue;
   }
   if(nav.base.k==='current'){
    if(!current||active.size!==1||!datasets.has(current))
     return fail(step,'connect($->'+nav.role+') requires a single active node or projected row; use node->'+nav.role);
    const resolved=requireNavRole(nav,datasets.get(current)!,step);
    const peer=stepBinding?.name??'__node_'+next++;
    add(peer,resolved.peerDataset,step.at,stepBinding,resolved.unionSource);
    const nextPolicy=policy?{...policy,args:[resolved.resolvedSymbol]}:resolved.resolvedSymbol;
    const from=ref(resolved.forward?current:peer,step.at),to=ref(resolved.forward?peer:current,step.at);
    const navHint=`$->${nav.role}`+(stepBinding?` as ${stepBinding.displayName??stepBinding.name}`:'');
    connectNodes({...step,navHint},[nextPolicy,from,to]);
    continue;
   }
   if(nav.base.k!=='ref'||nav.base.path.length!==1)return fail(nav,'Expected a bound model node before ->'+nav.role);
   const anchorId=currents.get(nav.base.path[0])??nav.base.path[0];
   const source=datasets.get(anchorId);
   if(!source||!active.has(anchorId)){
    return fail(nav.base,'Relation anchor '+displayBinding(nav.base)+' is not in the active node scope',{
     code:'relation-scope',end:nav.base.end,
     reason:'导航起点 '+displayBinding(nav.base)+' 不在当前节点作用域内。'
    });
   }
   const resolved=requireNavRole(nav,source,step);
   const peer=stepBinding?.name??'__node_'+next++;
   add(peer,resolved.peerDataset,step.at,stepBinding,resolved.unionSource);
   const nextPolicy=policy?{...policy,args:[resolved.resolvedSymbol]}:resolved.resolvedSymbol;
   const from=ref(resolved.forward?anchorId:peer,step.at),to=ref(resolved.forward?peer:anchorId,step.at);
   const navHint=`${displayBinding(nav.base)}->${nav.role}`+(stepBinding?` as ${stepBinding.displayName??stepBinding.name}`:'');
   connectNodes({...step,navHint},[nextPolicy,from,to]);
  }
  return {start:root,steps:result,current,projected,group,active};
 }
 const bindings:Node[]=[];
 const final=checkBindings(block,binding=>{
  try{
   if(binding.value.k==='call'&&binding.value.name==='from'){
    datasets.set(binding.name,dataset(binding.value));currents.set(binding.name,binding.name);bindings.push(binding);return;
   }
   const value=binding.value;
   const part=chain(value.k==='pipeline'?value.start:value,value.k==='pipeline'?value.steps:[]);
   registerPlan(binding.name,part,part.steps.length>0||derived.has(part.start.path?.[0]));
   bindings.push({...binding,value:part.steps.length?{k:'pipeline',start:part.start,steps:part.steps,at:value.at}:part.start});
  }catch(error){
   if(error instanceof Fault&&binding.planOwner&&!error.details.asset)
    throw new Fault(error.message,error.at,{...error.details,asset:binding.planOwner});
   throw error;
  }
 },report,()=>chain(block.start,block.steps));
 const lowered={...block,bindings:[...nodes,...bindings],start:final.start,steps:final.steps};
 if(pendingPeers.length){
  resolveMember(lowered);
  for(const finish of pendingPeers)finish();
 }
 return lowered;
}
