import {columnDataset,datasetKeys,evidenceMembers,inferDataset,joinDataset,sourceDataset,type Dataset} from './dataset.ts';
import {findDataset,type ModelCheckPort} from './model.ts';
import {Fault,type Node} from './syntax.ts';
import {checkBindings,requireComposableRelation,type Diagnostic,type WarnReporter} from './diagnostics.ts';

// Resolve lexical relation bindings to a DAG of ordinary typed query plans.
// This phase resolves names and input dependencies; the compiler/model still owns typing.
type Scope=Map<string,Node>;
export type PlanInput=
 {kind:'regroup'|'lookup_identity';inputs:[Node]}|
 {kind:'identity_join';inputs:[Node,Node]}|
 {kind:'union_all';inputs:Node[]};

type Stage={
 projected?:boolean;
 ordered?:boolean;
 limit?:Node;
 closed?:boolean;
 expanded?:boolean;
 grouped?:boolean;
};
const partitionOperators=new Set(['top_per','wide_per','truncate_per']);
function advanceStage(stage:Stage,operation:Node,expands=false):Stage {
 const name=operation.name;
 return {
  ...stage,
  projected:stage.projected||name==='project'||name==='cast_as',
  ordered:name==='order_by'||stage.ordered&&['project','top','nth'].includes(name),
  limit:stage.limit??(['top','nth'].includes(name)?operation:undefined),
  closed:stage.closed||['top','nth','count_distinct'].includes(name),
  expanded:stage.expanded||expands,
  grouped:stage.grouped||name==='group_by'||name==='identity_group',
 };
}
function requiresInput(stage:Stage,hasInput:boolean,operation:Node):boolean {
 const name=operation.name;
 if(['into_opt','into_one','into_scalar','fit_to_view'].includes(name))return false;
 if(stage.closed)return true;
 if(!hasInput&&name==='distinct')return true;
 if(!hasInput&&stage.projected){
  return partitionOperators.has(name)||['group_by','project','filter'].includes(name)||
   name==='count_distinct'&&stage.ordered||
   name==='order_by'&&(stage.ordered||!!stage.expanded&&!stage.grouped);
 }
 return false;
}
export type Selection={
 origin?:Node;
 source:string; names:Map<string,string>; fields:Node[]; columns:Set<string>; reserved?:Set<string>;
};
export function selectMember(selection:Selection,value:Node):string{
 const {source,names,fields,columns,reserved}=selection;
 const member=value.path[1];
 const prior=names.get(member);
 if(prior)return prior;
 let name=member;
 while(reserved?.has(name)||columns.has(name))name='input_'+name;
 reserved?.add(name);
 names.set(member,name);
 columns.add(name);
 fields.push({k:'field',name,at:value.at,value:{...value,path:[source,member]}});
 return name;
}
type Relation={
 kind:'relation';bindings:Node[];start:Node;steps:Node[];stage:Stage;
 dataset:Dataset;input?:PlanInput;editorBindings?:Node[];scope:Scope;orderingScope?:Scope;
 existsPeers?:ReadonlySet<string>;projectedInputs?:ReadonlySet<string>;row:Node;preGroupRow?:Node;key:object;
};
type Local=Relation|{kind:'value';name:string}|{kind:'rowExpression';expression:Node};
const ref=(name:string,at:number):Node=>({k:'ref',path:[name],at});
const call=(name:string,args:Node[],at:number):Node=>({k:'call',name,args,at});
function fail(n:Node,message:string,details:import('./syntax.ts').FaultDetails={}):never{throw new Fault(message,n.at,details);}
export const displayBinding=(n:Node)=>String((n.displayPath??n.path)[0]).replace(/^@local\/\d+\/\d+\//,'');
const visibleBindings=(scope:Scope):string[]=>{
 const names:string[]=[];
 for(const key of scope.keys()){
  if(key==='out'||key.startsWith('__'))continue;
  const label=key.replace(/^@plan\//,'').replace(/^@local\/\d+\/\d+\//,'');
  if(label&&!names.includes(label))names.push(label);
 }
 return names;
};
const parts=(n:Node)=>n.k==='pipeline'?n:{start:n,steps:[],at:n.at};
const sets=new Set(['union','union_all','intersect','except']);

function findExists(node:Node):Node|undefined{
 if(node.k==='call'&&node.name==='not_exists')
  fail(node,'Use !exists(...) inside filter',{code:'exists-negation',end:node.end});
 if(node.k==='call')return node.name==='exists'?node:findIn(node.args);
 if(node.k==='binary')return findExists(node.left)??findExists(node.right);
 if(node.k==='unary'||node.k==='alias'||node.k==='bind')return findExists(node.value);
 if(node.k==='nav')return findExists(node.base);
 if(node.k==='object')return findIn(node.fields.map((field:Node)=>field.value));
 if(node.k==='array')return findIn(node.items);
 if(node.k==='pipeline')return findExists(node.start)??findIn(node.steps);
 function findIn(nodes:Node[]):Node|undefined{
  for(const child of nodes){
   const found=findExists(child);
   if(found)return found;
  }
 }
}

export const aggregateNames=new Set(['count','count_distinct','count_if','sum','avg','min','max']);

function mapChildren(n:Node,expression:(node:Node)=>Node):Node{
  if(n.k==='alias'||n.k==='bind')return {...n,value:expression(n.value)};
  if(n.k==='nav')return {...n,base:expression(n.base)};
  if(n.k==='pipeline'){const start=expression(n.start),steps=n.steps.map(expression);return {...n,start,steps};}
  if(n.k==='call'){
   const args=n.args.map(expression);
   return {...n,args};
  }
  if(n.k==='binary')return {...n,left:expression(n.left),right:expression(n.right)};
  if(n.k==='unary')return {...n,value:expression(n.value)};
  if(n.k==='object')return {...n,fields:n.fields.map((f:Node)=>({...f,value:expression(f.value)}))};
  if(n.k==='array')return {...n,items:n.items.map(expression)};
  return n;
}

// Give every lexical binding its own identity before plans are expanded or
// model nodes are hoisted. Resolve each RHS before publishing its new name.
export function resolvePlanNames(block:Node,_report?:(diagnostic:Diagnostic)=>void):Node{
 if(block.k!=='query'||block.loweredBindings||block.resolvedNames)return block;
 const names=new Map<string,string>();let next=0;
 const bindIn=(scope:Map<string,string>,name:string,at?:number)=>{if(scope.has(name))_report?.({at:at??block.at,message:'Duplicate alias '+name+' in query!',stage:'type',severity:'error',code:'duplicate-alias',suggestion:'同一条流式查询或嵌套 exists 内请使用不同的 as 别名。'});const id='@local/'+block.at+'/'+next+++'/'+name;scope.set(name,id);return id;};
 const bind=(name:string,at?:number)=>bindIn(names,name,at);
 function resolveNode(n:Node,scope:Map<string,string>):Node{
  if(n.k==='ref'){const id=scope.get(n.path[0]);return id?{...n,path:[id,...n.path.slice(1)],displayPath:n.displayPath??n.path}:n;}
  if(n.k==='nav')return {...n,base:resolveNode(n.base,scope)};
  if(n.k==='alias'){const value=resolveNode(n.value,scope);return {...n,value,displayName:n.name,name:bindIn(scope,n.name,n.nameAt??n.at)};}
  if(n.k==='bind'){const value=resolveNode(n.value,scope);return {...n,value,displayName:n.name,name:bindIn(scope,n.name,n.nameAt??n.at)};}
  if(n.k==='pipeline'){
   const start=resolveNode(n.start,scope);
   const steps=n.steps.map((step:Node)=>resolveNode(step,scope));
   return {...n,start,steps};
  }
  if(n.k==='call'){
   if(n.name==='exists'&&n.args[0]?.k==='bind'){
    const [first,...rest]=n.args;
    const value=resolveNode(first.value,scope);
    const child=new Map(scope);
    const id=bindIn(child,first.name,first.nameAt??first.at);
    return {...n,args:[{...first,value,displayName:first.name,name:id},...rest.map((arg:Node)=>resolveNode(arg,child))]};
   }
   if(n.name==='union_all!'&&n.args.length===2){
    const [target,sel]=n.args;
    const selBind=sel.k==='bind'?sel:undefined;
    const raw=selBind?selBind.value:sel;
    const resolvedRaw=raw.k==='array'
     ?{...raw,items:raw.items.map((item:Node)=>resolveNode(item,new Map(scope)))}
     :resolveNode(raw,scope);
    const resolvedSel=selBind?{...selBind,value:resolvedRaw,displayName:selBind.name,name:bindIn(scope,selBind.name,selBind.nameAt??selBind.at)}:resolvedRaw;
    return {...n,args:[resolveNode(target,scope),resolvedSel]};
   }
   if(n.name==='connect'){
    const resolvedArgs=n.args.map((arg:Node)=>arg.k==='bind'?{...arg,value:resolveNode(arg.value,scope)}:resolveNode(arg,scope));
    const args=resolvedArgs.map((arg:Node)=>arg.k==='bind'?{...arg,displayName:arg.name,name:bindIn(scope,arg.name,arg.nameAt??arg.at)}:arg);
    return {...n,args};
   }
   return {...n,args:n.args.map((arg:Node)=>resolveNode(arg,scope))};
  }
  return mapChildren(n,child=>resolveNode(child,scope));
 }
 const bindings=block.bindings.map((b:Node)=>{
  const value=resolveNode(b.value,names);
  return {...b,value,displayName:b.name,name:bind(b.name)};
 });
 const start=resolveNode(block.start,names),steps=block.steps.map((s:Node)=>resolveNode(s,names));
 return {...block,bindings,start,steps,resolvedNames:true};
}

// A named query used as a relation denotes its plan. Only a value consumer
// needs a separately materialized result. Resolve local names before sharing
// plans so that extracting a subquery cannot capture a caller's bindings.
export function composeRemotePlans(declarations:Node[],warn:(name:string,d:Diagnostic)=>void):Node[]{
 const plans=new Map<string,Node>();
 const relationTerminals=new Map<string,string>();
 const dependencies=new Map<Node,Set<Node>>();
 const consumed=new Set<Node>();
 const materialized=new Set<Node>();
 const declared=new Set<string>();
 function visit(value:unknown,reference:(node:Node)=>void){
  if(!value||typeof value!=='object')return;
  if('k' in value&&value.k==='ref'){reference(value as Node);return;}
  for(const child of Object.values(value))visit(child,reference);
 }
 for(const declaration of declarations){
  const {name,value}=declaration;
  const duplicate=declared.has(name);
  declared.add(name);
  if(duplicate&&plans.has(name))materialized.add(plans.get(name)!);
  if(declaration.k!=='declaration')continue;
  const query=value.k==='query';
  if(query)declaration.value=resolvePlanNames(value,d=>warn(name,d));
  const inputs=new Set<Node>();
  visit(declaration.value,node=>{
   const source=plans.get(node.path[0]);
   if(!source){
    if(query){
     const terminal=relationTerminals.get(node.path[0]);
     if(terminal)node.relationTerminal=terminal;
    }
    return;
   }
   if(!query||typeof node.path[1]==='number'||['total_count','fetched_count','has_boundary_tie'].includes(node.path[1])){
    materialized.add(source);
    return;
   }
   inputs.add(source);
   consumed.add(source);
   node.displayPath=node.path;
   node.path=['@plan/'+source.name,...node.path.slice(1)];
  });
  if(inputs.size)dependencies.set(declaration,inputs);
  if(!query||duplicate||declaration.declarationKind!=='data'||declaration.annotation)continue;
  const terminal=value.steps.at(-1)?.name;
  if(['into_opt','into_one','fit_to_view','count','count_distinct','pivot'].includes(terminal))relationTerminals.set(name,terminal);
  else plans.set(name,declaration);
 }
 const outputs=declarations.filter(d=>!consumed.has(d)||materialized.has(d));
 return outputs.map(d=>{
  if(!dependencies.has(d))return d;
  const bindings:Node[]=[];
  const seen=new Set<Node>();
  function include(plan:Node){
   if(seen.has(plan))return;
   seen.add(plan);
   for(const source of dependencies.get(plan)??[])include(source);
   const {start,steps,bindings:locals,at}=plan.value;
   const value=steps.length?{k:'pipeline',start,steps,at:start.at}:start;
   bindings.push(...locals.map((b:Node)=>({...b,planOwner:(b as any).planOwner??plan.name})),{k:'let',name:'@plan/'+plan.name,displayName:plan.name,planOwner:plan.name,value,at,nameAt:plan.at});
  }
  for(const source of dependencies.get(d)!)include(source);
  return {...d,value:{...d.value,bindings:[...structuredClone(bindings),...d.value.bindings]}};
 });
}

export function hasPlanBindings(n:Node):boolean{
 return n.k==='query'&&!n.loweredBindings;
}

export function lowerPlanBindings(declaration:Node,fresh:()=>string,globals:ReadonlySet<string>,model:ModelCheckPort,report:(error:unknown)=>void,settle:<T,R>(items:T[],work:(item:T)=>R)=>R[],expandGroup:(origin:Node,group:Node,project:Node,selections:Map<string,Selection>)=>Node[],warn?:WarnReporter):Node[]{
 const block=declaration.value,locals=new Map<string,Local>(),definitions:Node[]=[];
 const displayOf=new Map<string,string>(block.bindings.filter((b:Node)=>b.displayName).map((b:Node)=>[b.name,b.displayName]));
 let aliasIndex=0;const captures=new Map<string,string>();
 const alias=(at:number)=>ref('r'+aliasIndex++,at);
 function emit(value:Node,label:string):string{
  const name=fresh();definitions.push({k:'internal_plan',name,value,at:value.at,internal:true,owner:declaration.owner??declaration.name,label});return name;
 }
 function ast(r:Relation):Node{return {k:'query',bindings:r.bindings,start:r.start,input:r.input,steps:r.steps,editorBindings:r.editorBindings,at:block.at,end:block.end,loweredBindings:true};}
 function observe(r:Relation,b:Node){
  if(b.nameAt===undefined)return;
  r.editorBindings=[...r.editorBindings??[],{k:'ref',path:r.row.path,displayPath:[b.displayName??b.name],at:b.nameAt,after:r.steps.length}];
 }
 // Substitute lexically resolved row expressions before any operator inspects
 // its operands. Endpoints acquire their row scope only at the consumer.
 function normalizeRows(value:Node){
  let needsRow=false;
  const withExpansionSite=(node:Node,expandedAt:number,expandedEnd?:number):Node=>{
   const annotated=mapChildren(node,child=>withExpansionSite(child,expandedAt,expandedEnd));
   return annotated.expandedAt===undefined?{...annotated,expandedAt,expandedEnd}:annotated;
  };
  function expand(node:Node):Node{
   if(node.k==='projection')needsRow=true;
   if(node.k==='call'&&aggregateNames.has(node.name))needsRow=true;
   if(node.k!=='ref')return mapChildren(node,expand);
   const local=locals.get(node.path[0]);
   if(local?.kind==='relation')needsRow=true;
   if(local?.kind!=='rowExpression')return node;
   if(node.path.length!==1)fail(node,'Expected a scalar row expression');
   needsRow=true;
   return withExpansionSite(local.expression,node.at,node.end);
  }
  return {value:expand(value),needsRow};
 }
 function rewrite(n:Node,scope:Scope,onMissing?:(reference:Node,local?:Relation)=>void,cursor?:Node,aggCursor?:Node):Node{
  const child=(value:Node)=>rewrite(value,scope,onMissing,cursor,aggCursor);
  if(n.k==='projection'&&cursor&&n.path.length===1&&!n.path[0].endsWith('?')){
   const member=n.path[0];
   if(cursor.selection){
    const name=cursor.explicit?.has(member)?member:selectMember(cursor.selection,{...n,k:'ref',path:['$',member],displayPath:['$',member]});
    return {...n,k:'ref',path:['out',name],displayPath:['$',member]};
   }
   if(cursor.columns&&!cursor.peerPrefix&&!cursor.columns.has(member))
    fail(n,'Expected a column projected by current row: $.'+member,{end:n.end});
   if(cursor.peerPrefix)return {...n,k:'ref',path:['out',cursor.peerPrefix+member],displayPath:['$',member]};
   return {...n,k:'ref',path:[...cursor.path,member],displayPath:['$',member]};
  }
  if(n.k==='ref'){
   if(n.internalMarker)return n;
   const replacement=scope.get(n.path[0]);
   if(replacement?.selection&&n.path.length===2){
    const member=n.path[1];
    const name=replacement.explicit?.has(member)?member:selectMember(replacement.selection,n);
    return {...n,path:['out',name],displayPath:n.displayPath??n.path};
   }
   if(replacement?.columns&&!replacement.peerPrefix&&n.path.length>1&&!replacement.columns.has(n.path[1]))
    fail(n,'Expected a column projected by '+displayBinding(n),{end:n.end});
   if(replacement?.columns&&n.path.length===1)
    return {...n,path:replacement.path,identityScope:[...replacement.columns],displayPath:n.displayPath??n.path};
   if(replacement?.peerPrefix&&n.path.length===2)
    return {...n,path:['out',replacement.peerPrefix+n.path[1]],displayPath:n.displayPath??n.path};
   if(replacement)return {...n,path:[...replacement.path,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   const local=locals.get(n.path[0]);
   if(local?.kind==='value')return {...n,path:[local.name,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   if(local?.kind==='relation'){
    onMissing?.(n,local);
    if(n.path[0].startsWith('@plan/')&&n.path.length===2){
     const column=(n.displayPath??n.path).join('.');
     fail({...n,at:n.expandedAt??n.at},'Column '+column+' belongs to another query and cannot be used directly as a scalar here',{
      code:'cross-query-scalar-unsupported',end:n.expandedEnd??n.end,
      reason:'另一条关系查询的投影列可以有多行。当前表达式需要本查询列或一个标量值。',
      suggestion:'若要按值相等筛选，请将参照查询的匹配列投影出来，再用 filter(exists(当前列, '+column+'))。若需要聚合阈值，请先在参照查询中计算聚合。证明恰好一行时可用 into_one()，再将所需字段绑定为标量参数。'
     });
    }
    const visible=visibleBindings(scope);
    fail({...n,at:n.expandedAt??n.at},'Relation '+displayBinding(n)+' is not an input of this plan',{
     code:'relation-scope',end:n.expandedEnd??n.end,
     reason:'关系绑定 '+displayBinding(n)+' 不在当前管道的作用域内'+(visible.length?'；当前可见的关系绑定：'+visible.join('、'):'')+'。',
     suggestion:'请使用当前管道已引入的节点绑定（'+(visible.length?visible.join('、')+' 或 ':'')+'$.列名），或先用 connect(node->role as ...) 引入 '+displayBinding(n)+'。'
    });
   }
   if(globals.has(n.path[0])){
    let name=captures.get(n.path[0]);if(!name){name=emit(ref(n.path[0],n.at),n.path[0]);captures.set(n.path[0],name);}
    return {...n,path:[name,...n.path.slice(1)],displayPath:n.displayPath??n.path};
   }
   if(n.path[0]==='out')fail(n,'Unknown binding out; use $.field to read columns from the current projection');
   onMissing?.(n);
   return n;
  }
  if(n.k==='call'){
   if(aggCursor&&aggregateNames.has(n.name))return {...n,args:n.args.map((arg:Node)=>rewrite(arg,scope,onMissing,aggCursor))};
   return {...n,args:n.args.map(child)};
  }
  if(n.k==='binary')return {...n,left:child(n.left),right:child(n.right)};
  if(n.k==='unary')return {...n,value:child(n.value)};
  if(n.k==='object')return {...n,fields:settle(n.fields,(f:Node)=>({...f,value:child(f.value)}))};
  if(n.k==='array')return {...n,items:n.items.map(child)};
  return {...n};
 }
 function groupStart(n:Node):never{
  const input=n.args[0],name=input?.k==='ref'?(input.displayPath??input.path).join('.'):'rows';
  throw new Fault('group_by requires a pipeline input',n.at,{
   code:'group-by-input',reason:'group_by 是关系计划算子；输入关系放在 |> 左侧，括号内填写身份节点或分组键对象',
   suggestion:'按键分组写为 from(... as '+name+') |> group_by({key: '+name+'.field}) |> project({...})；全表计数使用 |> count()'
  });
 }
 function useRelation(name:string,n:Node):Relation{
  const local=locals.get(name);
  if(!local||local.kind!=='relation'){
   requireComposableRelation(n,displayBinding(n));
   fail(n,'Unknown relation binding '+displayBinding(n),{code:'relation-input',reason:'此算子需要当前查询块中的关系绑定',suggestion:'使用 from(Dataset as x) 绑定源节点，或在顶层 data 声明可复用的子查询。'});
  }
  // Bindings are immutable: composing a plan never alters its sibling branches.
  // A deferred projection shares its field array with the input plan. Fork
  // that graph together so a sibling cannot add fields to this consumer.
  if(local.row.selection||[...local.scope.values()].some(row=>row.selection))
   return {...structuredClone(local),key:local.key};
  return {...local,scope:new Map(local.scope),steps:[...local.steps],bindings:[...local.bindings]};
 }
 function inputForProjection(n:Node):Relation{
  const found=new Set<string>();
  function scan(v:Node){
   if(v.k==='ref'&&v.path.length>1&&locals.get(v.path[0])?.kind==='relation')found.add(v.path[0]);
   if(v.k==='nav')scan(v.base);
   if(v.k==='bind')scan(v.value);
   if(v.k==='call')v.args.forEach(scan);
   if(v.k==='object')v.fields.forEach((f:Node)=>scan(f.value));
   if(v.k==='binary'){scan(v.left);scan(v.right);}if(v.k==='unary')scan(v.value);if(v.k==='array')v.items.forEach(scan);
  }
  n.args.forEach(scan);
  if(found.size!==1)fail(n,found.size?'project references multiple input relations; bind their join/Relation explicitly, then use joined |> project({...})':'project has no unambiguous input relation; use input |> project({...})');
  const name=[...found][0];return useRelation(name,n);
 }
 function pair(left:Relation,n:Node):Relation{
  const right=n.args[0];
  if(n.args.length!==1||right?.k!=='ref'||right.path.length!==1)fail(n,'pair requires a pipeline input and a bound right relation');
  const inputs=[left,useRelation(right.path[0],right)];
  if(inputs[0].key===inputs[1].key||inputs.some(r=>r.dataset.schema==='columns'||r.steps.length))fail(n,'pair requires two independent bound model nodes',{
   reason:'pair 对齐两个独立总体的分组聚合。两端须分别从原始模型节点开始。',
   suggestion:'若只需筛选共同引用相同实体的行，两侧投影完整引用后可用 filter(exists(right))，见 faq::JOIN_AFTER_PROJECT。'
  });
  const scope=new Map<string,Node>(),bindings=inputs.flatMap(r=>r.bindings);
  inputs.forEach(r=>{for(const [key,value]of r.scope)scope.set(key,value);});
  return {kind:'relation',bindings,start:call('pair',inputs.map(r=>r.row),n.at),steps:[],stage:{},scope,row:inputs[0].row,dataset:sourceDataset,key:{}};
 }
 // Export the identity and the members read by subsequent consumers. All
 // aliases of one node share a selection, scoped to this input of the join.
 function asColumns(input:Relation,site:Node,reserved?:Set<string>,matchIdentity=false,matchScope?:ReadonlySet<string>):Relation{
  if(input.dataset.container!=='table')fail(site,'Identity matching requires a table');
  if(input.dataset.schema==='columns')return input;
  const fields:Node[]=[];
  const columns=new Set<string>();
  const scope=new Map<string,Node>();
  const rows=new Map<string,Node>();
  const origin=ast(input);
  function exportRow(row:Node):Node{
   const id=row.path[0];
   const existing=rows.get(id);
   if(existing)return existing;
   const selection:Selection={origin,source:id,names:new Map(),fields,columns,reserved};
   const identity=new Set<string>();
   if(!matchScope||matchScope.has(id)){
    const source=input.bindings.find(b=>b.name===id)?.value.args[0].path[0];
    if(!source)fail(site,'Project the grouped keys before matching a grouped input');
    const dataset=findDataset(model,source),union=model.abstractDatasetUnions?.get(source);
    const primary=datasetKeys(union)??dataset?.identityKeys;
    const identityMembers=primary?.length?new Set(primary):evidenceMembers(dataset,union,false);
    for(const key of evidenceMembers(dataset,union,matchIdentity&&!site.wireSymbol)){
     const column=selectMember(selection,{...ref(id,site.at),path:[id,key]});
     if(identityMembers.has(key))identity.add(column);
    }
   }
   const result={...ref('out',site.at),selection,columns:identity};
   rows.set(id,result);
   return result;
  }
  const row=exportRow(input.row);
  for(const [name,source] of input.scope)scope.set(name,exportRow(source));
  if(matchIdentity&&!columns.size)fail(site,'Matching a model input requires a published identity');
  const project=call('project',[{k:'object',fields,at:site.at}],site.at);
  return {...input,scope,row,steps:[...input.steps,project],stage:advanceStage(input.stage,project),dataset:{...columnDataset,columns,alignedType:input.dataset.alignedType}};
 }
 function derivedRelation(left:Relation,operation:Node):Relation|undefined{
  const connecting=operation.name==='connect';
  const predicate=operation.args[0];
  const negative=predicate?.k==='unary'&&predicate.op==='!';
  const op=connecting?operation:negative?predicate.value:predicate;
  if(!connecting&&(operation.name!=='filter'||operation.args.length!==1||op?.k!=='call'||op.name!=='exists'))return;
  if(op.args.length<1||op.args.length>2)return;
  const policy=connecting?op.args[0]:undefined;
  const explicitPolicy=connecting&&policy?.k==='call'&&['allow_none','deny_none'].includes(policy.name)&&policy.args.length===1?policy:undefined;
  if(connecting&&!explicitPolicy&&policy?.k!=='ref')
   fail(op,'Projected connect requires connect(right), connect(deny_none(right)) or connect(allow_none(right))');
  const byValue=!connecting&&op.args.length===2&&(op.args[0]?.k==='ref'&&op.args[0].path.length===2||op.args[0]?.k==='projection'&&op.args[0].path.length===1&&!op.args[0].path[0].endsWith('?'))&&op.args[1]?.k==='ref'&&op.args[1].path.length===2;
  const edge=!byValue&&op.args.length===2?(connecting?(explicitPolicy?explicitPolicy.args[0]:policy):op.args[0]):undefined;
  if(edge&&(edge.k!=='ref'||edge.path.length!==1))fail(edge,'Expected a published Relation symbol',connecting?{}:{
   code:'exists-endpoints',end:edge.end,
   reason:'关系形式的 exists 需要发布的 Relation 或导航角色，不能在此给查询结果起别名。',
   suggestion:'按列匹配使用 exists(当前输入.列, 参照结果.列)。按模型关系匹配使用 exists(node->role as peer, predicate)。',
  });
  const peer=byValue?{...op.args[1],path:[op.args[1].path[0]]}:connecting&&!edge?(explicitPolicy?explicitPolicy.args[0]:policy):op.args.at(-1);
  if(peer.k!=='ref'||peer.path.length!==1)fail(peer,'Expected a projected result binding',connecting?{}:{
   code:'exists-endpoints',end:peer.end,
   reason:'此处需要已绑定的参照结果名。exists(结果集, 谓词) 不是受支持的参数形态。',
   suggestion:'按列匹配使用 exists(当前输入.列, 参照结果.列)，先在参照结果中投影匹配列。对已投影的当前输入，使用 $.列。按模型关系匹配使用 exists(node->role as peer, predicate)。',
  });
  if(connecting&&!edge&&(peer.path[0].includes('::')||model.relations?.[peer.path[0]]))
   fail(peer,'Cannot connect model relation '+displayBinding(peer)+' directly on a projected or union_all! result',{
    code:'projected-connect-relation',end:peer.end,
    reason:'投影或 union_all! 后的结果已不再是单一原始模型节点，不能直接按模型 Relation 符号连接。',
    suggestion:'请将所有模型关系导航 connect(deny_none(anchor->role) as peer) 放在 connect(other_table) / project / union_all! 之前；若需关联已投影结果，请将对端声明为顶层 data right = ...; 后改用单参 connect(deny_none(right) as r) / filter(exists(right)) 做身份匹配。'
   });
  if(!connecting&&!edge&&peer.path[0].includes('::'))
   fail(peer,'exists requires a navigation role or bound result',{code:'exists-endpoints',
    reason:'exists('+peer.path[0]+') 需要导航语法（anchor->role）或顶层 data 结果集。',
    suggestion:'按关系导航过滤写为 filter(exists(node->role as peer, peer.field == ...))，或传入顶层 data 结果集 filter(exists(right))。'});
  if(connecting&&!explicitPolicy){
   const targetName=(edge??peer).path[0];
   warn?.({
    at:op.at,end:op.end,code:'optional-connect',expression:targetName,
    message:'Connection may have no match; defaults to inner_join (deny_none)',
    reason:'关联 '+targetName+' 可能存在未匹配行，默认按 inner_join（deny_none）排除未匹配行。',
    suggestion:'若确认排除未匹配行请用 connect(deny_none(...)) 显式确认；若需保留左行请改用 connect(allow_none(...))。'
   });
  }
  if(op.anchor&&!left.scope.has(op.anchor.path[0]))
   fail(op.anchor,'Relation endpoint '+displayBinding(op.anchor)+' is not in the input scope');
  const target=useRelation(peer.path[0],peer);
  // Both sides can export members lazily, in either order. Allocate each
  // (source occurrence, member) once in the joined row's namespace.
  const reserved=new Set([...left.dataset.columns??[],...target.dataset.columns??[]]);
  for(const side of [left,target]){
   for(const row of side.scope.values()){
    if(row.selection)row.selection.reserved=reserved;
   }
  }
  left=asColumns(left,op,reserved,!byValue,operation.matchScope);
  const right=asColumns(target,peer,reserved);
  const leftOuter=explicitPolicy?.name==='allow_none';
  const mode=connecting?(leftOuter?'left_join':'inner_join'):(negative?'anti_join':'semi_join');
  const columnName=(column:Node,side:Relation)=>{
   const output=rewrite(column,side.scope,undefined,side.row);
   if(output.path?.[0]!=='out'||output.path.length!==2)fail(column,'Expected one column of the matching input',{
    code:'exists-column',end:column.end,
    reason:'值匹配 exists(left.col, right.col) 需要左右两端均为当前作用域内可见的列；右端若是子查询须在顶层 data 中先 project 所需列。',
    suggestion:'请先在顶层 data 中用 project({...}) 投影匹配列，左端用已绑定的节点名或 $.列名（例如 filter(exists($.res_id, olt_ids.id))），或按关系导航写 filter(exists(node->role as peer, ...))。'
   });
   return output.path[1];
  };
  const keys=byValue?[{left:columnName(op.args[0],left),right:columnName(op.args[1],right)}]:op.bridgeKeys?.map(({left:column,right}:Node)=>({
   left:column.path[0]==='out'
    ?column.path[1]
    :column.alias&&left.dataset.columns?.has(column.alias)
     ?column.alias
     :left.scope.has(column.path[0])
      ?rewrite(column,left.scope).path[1]
      :(column.alias??column.path[1]),
   right
  }))??[];
  const step={...op,name:'identity_join',keys,mode:connecting&&keys.length?(leftOuter?'expand_optional':'expand'):mode,edge,args:[],peerRow:right.row};
  // A derived join publishes one flat row. Preserve qualified references
  // only for columns actually projected by that side of the join.
  const scope=new Map(left.scope);
  if(connecting){
   for(const side of op.wirePeer?[left]:[left,right]){
    for(const [name,row] of side.scope){
     scope.set(name,row.columns||!side.dataset.columns?row:{...row,columns:side.dataset.columns});
    }
   }
  }
  if(op.witness){
   step.peerRow={...ref('out',op.at),peerPrefix:op.witness.prefix};
   scope.set(op.witness.role,step.peerRow);
  }
  let row=left.row;
  if(connecting){
   const selected=left.row.selection?left:right;
   const explicit=selected===left?right:left;
   row=selected.row.selection?{...selected.row,explicit:explicit.dataset.columns,columns:undefined}:ref('out',op.at);
  }
  return {...left,row,bindings:[],input:{kind:'identity_join',inputs:[ast(left),ast(right)]},steps:[step],stage:advanceStage({},step),
   scope,dataset:connecting?joinDataset(left.dataset,right.dataset):left.dataset,orderingScope:undefined,key:{}};
 }
 function remoteUnsupported(operation:Node):never{
  return fail(operation,'Unsupported remote query operator '+operation.name,{
   code:'remote-unsupported-operator',end:operation.end
  });
 }
 // Bind each independent peer in its own scope, leaving a Boolean reference
 // in the original predicate. Slots are resolved after abstract expansion.
 let nextSlot=0;
 function existenceFilter(input:Relation,filter:Node,term:Node):Relation{
  let rows=input;
  let marked=false;
  function bind(node:Node,parent?:string):Node{
   const child=(v:Node)=>bind(v,parent);
   if(node.k==='call'&&node.name==='exists'){
    if(node.args.length===3)fail(node,'exists does not accept three arguments',{
     code:'exists-arity',end:node.end,
     reason:'两列半连接只接收当前输入列与独立参照列。显式的 Relation 写法需要两个绑定节点和对端谓词。',
     suggestion:'将 exists(参照结果, 当前输入.列, 参照结果.列) 改为 exists(当前输入.列, 参照结果.列)。也可以使用 exists(node->role as peer, predicate) 按模型关系匹配。',
    });
    if(node.args.length===1||node.args.length===2){
     if(parent)fail(node,'A projected existence check cannot reference a nested model peer');
     rows=derivedRelation(rows,{...filter,args:[node]})!;
     const step=rows.steps[0];
     let marker='exists_match_'+nextSlot++;
     while(rows.dataset.columns?.has(marker))marker+='_';
     step.marker=marker;
     marked=true;
     return {...ref('out',node.at),path:['out',marker],internalMarker:true};
    }
    const slot=String(nextSlot++);
    const args=[...node.args];
    const endpoints=args.slice(1,3).map(v=>v.path?.[0]);
    const anchors=endpoints.filter(name=>parent?name===parent:input.scope.has(name));
    if(parent&&anchors.length!==1)fail(node,'Nested exists must bind the enclosing peer',{code:'nested-exists',end:node.end});
    if(!parent&&endpoints.length===2&&endpoints.every(Boolean)&&anchors.length===0){
     const previousPeer=args.slice(1,3).find(endpoint=>rows.existsPeers?.has(endpoint.path[0]));
     fail(node,'exists requires an endpoint from the input relation',{code:'exists-endpoints',end:node.end,
      reason:previousPeer
       ?`对端 ${displayBinding(previousPeer)} 只在先前 exists 的谓词内可见。该 exists 筛选原输入行，此处的两个端点都不属于当前输入。`
       :'两个端点都不属于当前输入。exists 需要从当前输入的一端出发匹配对端。',
      suggestion:previousPeer
       ?`把这一跳的 exists 放进引入 ${displayBinding(previousPeer)} 的 exists 谓词，并用同一对端作为锚点。若后续管道需要引用该对端，改用 connect 引入绑定，并核对一对多关系是否会展开行。`
       :'按发布的关系方向传入一个当前输入端点和一个绑定好的对端。沿同一对端继续匹配时，把下一跳 exists 写在谓词内。'});
    }
    const peer=endpoints.find(name=>name!==anchors[0]);
    if(args[3]&&findExists(args[3])){
     if(!peer||anchors.length!==1)fail(node,'Expected one input and one independent peer');
     args[3]=bind(args[3],peer);
    }
    rows=apply(rows,{...node,args,slot,...(parent?{parentFrom:endpoints[0]===parent}:{})});
    return {k:'exists_ref',slot,at:node.at,end:node.end};
   }
   if(node.k==='binary')return {...node,left:child(node.left),right:child(node.right)};
   if(node.k==='unary')return {...node,value:child(node.value)};
   if(node.k==='call')return {...node,args:node.args.map(child)};
   if(findExists(node))fail(node,'Expected a Boolean filter expression');
   return node;
  }
  const predicate=bind(term);
  const filtered=apply(rows,{...filter,args:[predicate]});
  if(!marked)return filtered;
  const columns=rows.dataset.columns;
  if(!columns)fail(filter,'Projected existence requires named input columns');
  // Downstream member references can still extend an implicit projection.
  const project=call('project',[{k:'object',fields:[],retainColumns:columns,at:filter.at}],filter.at);
  filtered.steps.push(project);
  filtered.stage=advanceStage(filtered.stage,project);
  return filtered;
 }
 function apply(input:Relation,operation:Node):Relation{
  if(operation.name==='count'){
   inferDataset(input.dataset,operation);
   if(operation.args.length>1)fail(operation,'count accepts at most one column argument');
   if(input.steps.at(-1)?.name==='group_by')fail(operation,'group_by must be followed by project');
   const grouped=apply(input,{k:'call',name:'group_by',args:[{k:'object',fields:[],at:operation.at,end:operation.end}],at:operation.at,end:operation.end});
   const projected=apply(grouped,{k:'call',name:'project',args:[{k:'object',fields:[{k:'field',name:'count',at:operation.at,value:operation}],at:operation.at,end:operation.end}],at:operation.at,end:operation.end});
   return apply(projected,{k:'call',name:'into_scalar',args:[],at:operation.at,end:operation.end,scalarKind:'count'});
  }
  if(operation.name==='exists'&&!operation.slot)
   fail(operation,'Use filter(exists(...)) for an existence predicate',{code:'exists-expression',end:operation.end});
  if(operation.name==='not_exists')
   fail(operation,'Use filter(!exists(...)) for a negative existence predicate',{code:'exists-negation',end:operation.end});
  const key=operation.args[0];
  const groupKey=key?.k==='call'&&['allow_none','deny_none'].includes(key.name)&&key.args.length===1?key.args[0]:key;
  if(operation.name==='group_by'&&operation.args.length===1&&(groupKey?.k==='ref'&&groupKey.path.length===2||groupKey?.k==='projection'&&groupKey.path.length===1&&!groupKey.path[0].endsWith('?'))){
   const fieldName=groupKey.k==='projection'?groupKey.path[0]:groupKey.path[1];
   const field={k:'field',name:fieldName,at:key.at,value:key};
   operation={...operation,args:[{k:'object',fields:[field],at:key.at,end:key.end}]};
  }
  if(input.dataset.schema==='members'&&['order_by','count_distinct'].includes(operation.name))input=asColumns(input,operation);
  const dataset=inferDataset(input.dataset,operation);
  if(operation.name==='connect'||operation.name==='filter'){
   const derived=derivedRelation(input,operation);
   if(derived)return derived;
   if(operation.name==='connect'&&input.dataset.schema==='columns'){
    const relArg=operation.args[0];
    const relSym=relArg?.k==='call'&&['allow_none','deny_none'].includes(relArg.name)?relArg.args[0]:relArg;
    const relLabel=relSym?.k==='ref'?displayBinding(relSym):'relation';
    fail(operation,'Cannot connect model relation '+relLabel+' directly on a projected or union_all! result',{
     code:'projected-connect-relation',end:operation.end,
     reason:'投影或 union_all! 后的结果已不再是单一原始模型节点，不能直接按模型 Relation 符号连接。',
     suggestion:'请将所有模型关系导航 connect(deny_none(anchor->role) as peer) 放在 connect(other_table) / project / union_all! 之前；若需关联已投影结果，请将对端声明为顶层 data right = ...; 后改用单参 connect(deny_none(right) as r) / filter(exists(right)) 做身份匹配。'
    });
   }
  }
  if(operation.name==='filter'&&operation.args.length===1&&findExists(operation.args[0]))
   return existenceFilter(input,operation,operation.args[0]);
  if(operation.name==='union_all'){
   fail(operation,'Remote union_all requires an explicit row type',{
    code:'remote-union-type',end:operation.end,
    suggestion:'同一公共类型的多个数据集用 from_union!(Type, [Dataset, ...])。分支需要独立筛选时，用 union_all!(Type, [a, b, ...])，随后投影公共字段。'
   });
  }
  if(operation.name==='pair')return pair(input,operation);
  if(sets.has(operation.name))return remoteUnsupported(operation);
  if(operation.name==='truncate'){
   fail(operation,'truncate has been removed',{
    code:'truncate-removed',
    end:operation.end,
    reason:'不再支持静态截断算子 truncate(N)；大结果集不应由查询手动截断。',
    suggestion:'浏览有序明细或长列表请改用 order_by(...) |> fit_to_view()（自动按视口展示并报告精确总数）；业务排名取前 N 请改用 order_by(...) |> top(N)（N <= 100）。',
   });
  }
  if(operation.name==='pivot'){
   const limit=input.stage.limit;
   if(limit){
    const options=operation.args[0];
    const fields:Node[]=options?.k==='object'?options.fields:[];
    const hasRanking=fields.some(field=>field.name==='rank_columns');
    const series=fields.find(field=>field.name==='columns')?.value;
    const metric=fields.find(field=>field.name==='values')?.value;
    const ranking=series?.k==='projection'&&series.path.length===1&&metric?.k==='projection'&&metric.path.length===1
     ?'rank_columns: [desc(window_measure($.'+metric.path[0]+')), asc($.'+series.path[0]+')]'
     :'rank_columns，见 ops::pivot';
    fail(operation,'Remote pivot cannot follow '+limit.name+' in the same query',{
     code:'pivot-after-row-limit',end:operation.end,
     reason:'前面的 '+limit.name+' 限制的是整个结果的行数。按时间桶和序列分组时，每行只代表一个时间桶中的一个序列。',
     suggestion:'若要按完整窗口选线，移除 pivot 前的全局排序和限行，用 max_columns（1..100，默认 10）声明选线数量，并在点数可能超过 100 时后接 |> fit_to_view()。'+
      (hasRanking?'保留 pivot 已声明的 rank_columns。':'按窗口度量排名可用 '+ranking+'。')
    });
   }
  }
  let r={...input,steps:[...input.steps],scope:new Map(input.scope)};
  if(operation.name==='lookup_identity'){
   if(r.dataset.schema==='members')
    fail(operation,'lookup_identity requires a projected remote result');
   const step=rewrite(operation,r.scope,undefined,r.row);
   const steps=[step];
   return {...r,dataset,bindings:[],input:{kind:'lookup_identity',inputs:[ast(r)]},steps,
    stage:steps.reduce((stage,step)=>advanceStage(stage,step),{}),key:{}};
  }
  if(operation.name==='distinct'&&operation.args.length)fail(operation,'distinct accepts no arguments');
  const endpoints=new Set<string>();
  if((operation.name==='connect'||operation.name==='exists')&&r.dataset.schema==='members'){
   const args=operation.args;
   if((operation.name==='exists'?![4,5].includes(args.length):args.length!==3)||args.slice(1,3).some((v:Node)=>v.k!=='ref'||v.path.length!==1))fail(operation,operation.name+' requires a Relation symbol and two bound nodes'+(operation.name==='exists'?' followed by a peer predicate':''));
   for(const endpoint of args.slice(1,3)){
    const name=endpoint.path[0];
    if(!r.scope.has(name)){
     if(operation.name==='exists'&&locals.get(name)?.kind!=='relation')
      fail(endpoint,'Unknown exists endpoint '+displayBinding(endpoint),{code:'exists-endpoints',end:endpoint.end,
       suggestion:'使用 node->role 导航写法 filter(exists(node->role as peer, ...))。'});
     const other=useRelation(name,endpoint);
     if(other.dataset.schema==='columns'||other.steps.length)fail(endpoint,operation.name+' endpoints must be bound model nodes');
     if(operation.name==='connect'&&input.existsPeers?.has(name)){
      // The predicate's witness and the subsequently joined row have independent scopes.
      const fresh='__connected_'+r.bindings.length;
      const binding=other.bindings.find((item:Node)=>item.name===other.row.path[0])!;
      r.bindings.push({...binding,name:fresh});
      r.scope.set(name,ref(fresh,endpoint.at));
     }else{
      r.bindings.push(...other.bindings.filter((b:Node)=>!r.bindings.some((a:Node)=>a.name===b.name)));
      r.scope.set(name,other.row);
     }
    }
    endpoints.add(name);
   }
  }
  const countPair=operation.name==='count_distinct'&&r.start.name==='pair';
  if(r.dataset.schema==='columns'&&(countPair||requiresInput(r.stage,!!r.input,operation))){
   // Sort preserves rows. Carry it into the projected plan so the consumer
   // sees the same order and the sort keys remain in scope.
   const selection=r.steps.length;
   const before=r.steps[selection-1];
   const carrySort=before?.name==='order_by'&&before.args.every((term:Node)=>term.args[0]?.path?.[0]==='out');
   const boundary=selection-(carrySort?1:0);
   const steps=r.steps.slice(boundary);
   const source={...r,steps:r.steps.slice(0,boundary)};
   r={...r,bindings:[],input:{kind:'regroup',inputs:[ast(source)]},steps,stage:steps.reduce((state,step)=>advanceStage(state,step),{})};
  }
  const operationScope=['order_by','top'].includes(operation.name)?new Map([...r.orderingScope??[],...r.scope]):r.scope;
  const predicateScope=new Map(operationScope);
  // Implicit projections are transparent to grouping. Keep the lexical
  // sources until identity and dimension keys have been proved together.
  const prior=r.steps.at(-1);
  const grouping=operation.name==='group_by'||(operation.name==='project'&&prior?.name==='group_by');
  const selections=new Map<string,Selection>();
  const origin=operation.name==='group_by'
   ?(groupKey?.k==='ref'?r.scope.get(groupKey.path[0]):r.row)?.selection?.origin
   :prior?.groupOrigin;
  if(grouping&&origin){
   for(const [name,row] of predicateScope){
    const selection:Selection|undefined=row.selection;
    if(!selection||selection.origin!==origin)continue;
    selections.set(selection.source,selection);
    predicateScope.set(name,ref(selection.source,row.at));
   }
  }
  const mapCursor=(node?:Node)=>node&&grouping&&origin&&node.selection?.origin===origin?ref(node.selection.source,node.at):node;
  const cursor=operation.name==='pivot'||operation.name==='fit_to_view'?undefined:mapCursor(r.row);
  const aggCursor=operation.name==='project'&&prior?.name==='group_by'?mapCursor(r.preGroupRow):undefined;
  const step=rewrite(operation,predicateScope,(reference)=>{
   const name=reference.path[0];
   if(input.existsPeers?.has(name))fail(reference,'The exists endpoint '+displayBinding(reference)+' is only in scope inside its predicate',{
    code:'exists-peer-scope',end:reference.end,
    reason:'exists 只按是否存在匹配筛选输入行，对端绑定仅在谓词内可见。',
    suggestion:'需要对端明细时用 connect 引入对端，并核对一对多关系是否会展开输入行。'
   });
   if(input.projectedInputs?.has(name)){
    const visible=visibleBindings(predicateScope);
    fail({...reference,at:reference.expandedAt??reference.at},'Relation '+displayBinding(reference)+' is not an input of this plan',{
     code:'relation-scope',end:reference.expandedEnd??reference.end,
     reason:'投影后的字段属于新的结果，投影前的模型节点 '+displayBinding(reference)+' 已离开当前作用域'+(visible.length?'；当前可见的关系绑定：'+visible.join('、'):'')+'。',
     suggestion:'绑定 project 的结果，或使用当前可见绑定（'+(visible.length?visible.join('、')+' 或 ':'')+'$.列名）引用投影列。'
    });
   }
  },cursor,aggCursor);
  if((operation.name==='order_by'||operation.name==='top')&&r.stage.projected){
   const projection=r.steps.findLast(step=>step.name==='project');
   const fields:Node[]=projection?.args[0]?.fields??[];
   const remapTerm=(term:Node)=>{
    const ref=term.args?.[0];
    if(ref?.k!=='ref'||ref.path.length!==2||ref.path[0]==='out')return term;
    const field=fields.find(({value})=>value.k==='ref'&&value.path.length===2&&
     value.path[0]===ref.path[0]&&value.path[1]===ref.path[1]);
    if(field)return {...term,args:[{...ref,path:['out',field.name]}]};
    if(r.input||r.bindings.some(binding=>binding.value.unionSource))
     fail(ref,'排序字段 '+(ref.displayPath??ref.path).join('.')+' 未投影，请先将该成员投影为结果列。',{end:ref.end});
    return term;
   };
   step.args=operation.name==='top'?[step.args[0],...step.args.slice(1).map(remapTerm)]:step.args.map(remapTerm);
  }
  if(operation.name==='exists'){
   const removed=new Set(input.existsPeers);
   for(const name of endpoints){
    if(input.scope.has(name))continue;
    removed.add(name);
    const display=displayOf.get(name);if(display)removed.add(display);
    r.scope.delete(name);
   }
   if(removed.size)r.existsPeers=removed;
  }
  if(operation.name==='connect'&&operation.peerName)r.row=r.scope.get(operation.peerName)!;
  if(grouping&&origin&&operation.name==='project'){
   r.steps.pop();
   r.steps.push(...expandGroup(origin,prior!,step,selections));
  }else r.steps.push(grouping&&origin?{...step,groupOrigin:origin}:step);
  const symbol=operation.name==='connect'&&operation.args[0];
  const relation=symbol&&model.relations?.[(symbol.k==='call'?symbol.args[0]:symbol).path?.[0]];
  const expands=relation&&(
   input.scope.has(operation.args[1]?.path?.[0])?relation.toCardinality:relation.fromCardinality
  ).startsWith('Many');
  r.stage=advanceStage(r.stage,step,!!expands);
  if(operation.name==='group_by'){r.preGroupRow=r.row;r.row=ref('out',operation.at);}
  if(['project','cast_as','count_distinct','wide_per'].includes(operation.name)){
   r.projectedInputs=new Set([...r.projectedInputs??[],...r.scope.keys()]);
   r.orderingScope=r.scope;r.row=ref('out',operation.at);r.preGroupRow=undefined;
   // A projected relation has only its own named output; source row names
   // remain lexical bindings but cannot silently turn into projected columns.
   r.scope=new Map();
  }
  if(operation.name!=='project'&&operation.name!=='order_by')r.orderingScope=undefined;
  r.dataset=dataset;
  r.key={};return r;
 }
 function expression(value:Node):Relation{
  const part=parts(value),binding=part.start.k==='alias'?part.start:undefined;
  const start=binding?.value??part.start,steps=part.steps;let relation:Relation;
  if(start.k==='call'&&start.name==='group_by')groupStart(start);
  if(start.k==='alias')relation=expression(start);
  else if(start.k==='ref'&&start.path.length===1)relation=useRelation(start.path[0],start);
  else if(start.k==='call'&&start.name==='union_all!'){
   const [target,list]=start.args;
   if(start.args.length!==2||target.k!=='ref'||target.path.length!==1||
      list.k!=='array'||list.items.length<2)
    fail(start,'Use union_all!(Type, [branch_a, branch_b, ...]) in query!');
   const tryAlignExistenceBranch=(input:Relation,branch:Node,target:Node):Node|undefined=>{
    if(input.input?.kind!=='identity_join'||input.stage.limit||input.stage.closed||input.stage.grouped||input.stage.expanded||input.dataset.counts)return;
    const frames:{node:Node;steps:Node[]}[]=[];
    let cur:Node=ast(input);
    while(cur.input?.kind==='identity_join'){
     if(!cur.steps.every((s:Node)=>s.name==='filter'||(s.name==='project'&&s.args?.[0]?.retainColumns)||(s.name==='identity_join'&&(s.mode==='semi_join'||s.mode==='anti_join'))))return;
     frames.push({node:cur,steps:cur.steps});
     cur=cur.input.inputs[0];
    }
    if(cur.input||cur.start?.k!=='ref'||!cur.bindings?.length)return;
    const tail=cur.steps.at(-1);
    if(tail?.name!=='project'||tail.args?.[0]?.k!=='object'||!Array.isArray(tail.args[0].fields))return;
    if(!cur.steps.slice(0,-1).every((s:Node)=>['filter','exists','connect'].includes(s.name)))return;
    const colToMember=new Map<string,{nodeId:string;member:string;at:number}>();
    for(const f of tail.args[0].fields){
     if(f.k!=='field'||f.value?.k!=='ref'||f.value.path?.length!==2||f.value.path[0]==='out')return;
     colToMember.set(f.name,{nodeId:f.value.path[0],member:f.value.path[1],at:f.at});
    }
    const neededCols:string[]=[];
    const need=(col:string)=>{if(!neededCols.includes(col))neededCols.push(col);};
    let needsIdentityKeys=false;
    for(const {steps:fSteps} of frames){
     for(const s of fSteps){
      if(s.name!=='identity_join')continue;
      if(s.keys?.length){
       for(const k of s.keys){if(!colToMember.has(k.left))return;need(k.left);}
      }else if(s.edge)needsIdentityKeys=true;
     }
    }
    if(needsIdentityKeys){
     const nodeKeys=new Map<string,Set<string>>();
     for(const b of cur.bindings){
      const dsSym=b.value?.args?.[0]?.path?.[0];
      const ds=dsSym?findDataset(model,dsSym):undefined;
      if(ds?.identityKeys?.length)nodeKeys.set(b.name,new Set(ds.identityKeys));
     }
     for(const [col,info] of colToMember){
      if(nodeKeys.get(info.nodeId)?.has(info.member))need(col);
     }
    }
    const peerNames=new Map<string,string>();
    const keepKeys=neededCols.map((col,idx)=>{
     const peerName='dari_cast_peer_'+idx;
     peerNames.set(col,peerName);
     const info=colToMember.get(col)!;
     return {name:peerName,value:{k:'ref',path:[info.nodeId,info.member],at:info.at}};
    });
    const cast={...call('cast_as',[target],branch.at),end:branch.end,unionAlignment:true,branch,keepKeys};
    let rebuilt:Node={...cur,steps:[...cur.steps.slice(0,-1),cast]};
    const castSpec=model.castTargets?.get(target.path[0]);
    const alignedCols=castSpec?new Set([...castSpec.dimensions.map(d=>d.name),...castSpec.measures.map(m=>m.name)]):undefined;
    for(let i=frames.length-1;i>=0;i--){
     const frame=frames[i],outermost=i===0;
     const hasRetainProject=frame.steps.some((s:Node)=>s.name==='project'&&s.args?.[0]?.retainColumns);
     if(outermost&&hasRetainProject&&!alignedCols)return;
     const lastJoinIndex=frame.steps.findLastIndex((s:Node)=>s.name==='identity_join'&&!s.marker);
     const steps=frame.steps.map((s:Node,idx:number)=>{
      if(s.name==='identity_join'){
       const remapped=s.keys?.map((k:{left:string;right:string})=>({...k,left:peerNames.get(k.left)??k.left}))??[];
       const stripPeers=outermost&&!hasRetainProject&&idx===lastJoinIndex;
       return {...s,keys:remapped,...(stripPeers?{stripPeers:true}:{})};
      }
      if(s.name==='project'&&s.args?.[0]?.retainColumns){
       return outermost?{...s,args:[{...s.args[0],retainColumns:alignedCols}]}:s;
      }
      return s;
     });
     rebuilt={...frame.node,input:{...frame.node.input,inputs:[rebuilt,frame.node.input.inputs[1]]},steps};
    }
    return {...rebuilt,at:branch.at,end:branch.end};
   };
   const unionFailure=(input:Relation)=>{
    const hasExistence=(node:Node|undefined):boolean=>!!node&&(
     node.steps?.some((s:Node)=>s.name==='identity_join'&&['semi_join','anti_join'].includes(s.mode))||
     node.input?.inputs?.some(hasExistence)
    );
    const branchHasExistence=hasExistence({steps:input.steps,input:input.input} as unknown as Node);
    if(input.stage.grouped)
     return {reason:'该分支已按分组聚合，丢失了源数据集的行粒度身份。',suggestion:'在合并前保留源数据集粒度与筛选，union_all! 合并后再统一 group_by 和 project。'};
    if(input.stage.limit||input.dataset.counts)
     return {reason:'该分支已包含 top / nth / fit_to_view 限行或视口操作，不再处于源身份粒度。',suggestion:'先合并各分支，再对合并后的结果排序和限行。'};
    if(input.input?.kind==='identity_join'||(input.input?.kind==='regroup'&&branchHasExistence)){
     if(branchHasExistence)
      return {
       reason:'该分支包含跨查询 exists / 身份连接，破坏了源数据集的原始身份粒度，无法直接并入 union_all!。',
       suggestion:'若过滤条件来自单行标量（如参照设备字段），请先用 into_opt + map_opt 提取标量参数传入各分支；若是集合筛选，可将 filter(exists(...)) 移到 union_all! 合并之后再执行。'
      };
     return {reason:'该分支包含多表值连接或扩展后的衍生计划，无法保持源数据集身份粒度。',suggestion:'若只需过滤是否存在关联行，请使用 filter(exists(...)) / filter(!exists(...))；不要在合并前展开或重分组。'};
    }
    if(input.input?.kind==='regroup')
     return {reason:'该分支包含需要重分阶段的子查询，不再处于源数据集的原始身份粒度。',suggestion:'在合并前保留源数据集粒度与筛选，union_all! 合并后再统一后续投影、分组和排序。'};
    if(input.dataset.schema==='columns')
     return {reason:'该分支已经执行 project 投影，不再是原始模型数据集节点。',suggestion:'不要在 union_all! 前投影字段；只在各分支编写筛选或存在性检查，合并后再投影公共字段。'};
    return {suggestion:'在合并前为各数据集编写筛选，合并后再投影公共字段。'};
   };
   const branches=list.items.map((branch:Node)=>{
    if(branch.k!=='ref'||branch.path.length!==1)fail(branch,'union_all! branches must be inline pipelines (from(...) |> ...) or top-level data bindings');
    const input=useRelation(branch.path[0],branch);
    if(input.dataset.alignedType===target.path[0]&&!target.traits?.length&&!input.dataset.counts&&input.dataset.container==='table'){
     const aligned=asColumns(input,branch);
     return {...ast(aligned),alignedSelection:aligned.row.selection,at:branch.at,end:branch.end};
    }
    if(input.input?.kind==='identity_join'){
     const aligned=tryAlignExistenceBranch(input,branch,target);
     if(aligned)return aligned;
    }
    if(input.input||input.dataset.schema==='columns'||input.start.k!=='ref')
     fail(branch,'union_all! requires a remote Dataset branch at its source identity grain',{
      code:'union-alignment',end:branch.end,
      ...unionFailure(input)
     });
    const cast={...call('cast_as',[target],branch.at),end:branch.end,unionAlignment:true,branch,current:input.row};
    const plan=ast(apply(input,cast));
    return {...plan,at:branch.at,end:branch.end};
   });
   if(start.unionId&&branches.every((branch:Node)=>branch.bindings.length===1&&branch.steps.at(-1)?.unionAlignment&&
      branch.steps.slice(0,-1).every((step:Node)=>step.name==='filter'))){
    const row=alias(start.at);
    const selection=branches.map((branch:Node)=>({...branch.bindings[0].value.args[0],
     branchAlias:branch.start.path[0],branchFilters:branch.steps.slice(0,-1)}));
    const source={...start,name:'from',unionSource:true,args:[{...target,path:[start.unionId]},...selection]};
    relation={kind:'relation',bindings:[{k:'let',name:row.path[0],value:source,at:start.at}],start:row,steps:[],stage:{},
     scope:new Map(),row,dataset:{...sourceDataset,alignedType:target.path[0]},key:{}};
   }else relation={kind:'relation',bindings:[],start,input:{kind:'union_all',inputs:branches},steps:[],stage:{},
    scope:new Map(),row:ref('out',start.at),dataset:columnDataset,key:{}};
  }
  else if(start.k==='call'&&start.name==='from'){
   const alignedType=model.abstractDatasetUnions?.get(start.args[0]?.path?.[0])?.rowType;
   const a=alias(start.at);relation={kind:'relation',bindings:[{k:'let',name:a.path[0],value:start,at:start.at}],start:a,steps:[],stage:{},scope:new Map(),row:a,dataset:alignedType?{...sourceDataset,alignedType}:sourceDataset,key:{}};
  }else if(start.k==='call'&&start.name==='project')relation=apply(inputForProjection(start),start);
  else if(start.k==='call'&&start.name==='union_all')
   fail(start,'Use union_all!(Type, [branch_a, branch_b, ...]) in query!');
  else if(start.k==='call'&&(sets.has(start.name)||start.name==='pair'))fail(start,start.name+' requires a pipeline input; use left |> '+start.name+'(right'+')');
  else fail(start,'A relation plan starts with a bound relation, from(...) or an unambiguous project({...})');
  if(binding){
   relation.scope.set(binding.name,relation.row);observe(relation,binding);locals.set(binding.name,relation);
  }
  const isDerivedExistsExpr=(node:Node|undefined):boolean=>{
   if(!node)return false;
   if(node.k==='call'&&node.name==='exists'&&(node.args.length===1||node.args.length===2))return true;
   if(node.k==='binary')return isDerivedExistsExpr(node.left)||isDerivedExistsExpr(node.right);
   if(node.k==='unary')return isDerivedExistsExpr(node.value);
   if(node.k==='call')return node.args.some(isDerivedExistsExpr);
   return false;
  };
  const isModelExistsExpr=(node:Node|undefined):boolean=>{
   if(!node)return false;
   if(node.k==='call'&&node.name==='exists'&&(node.args.length===4||node.args.length===5))return true;
   if(node.k==='binary')return isModelExistsExpr(node.left)||isModelExistsExpr(node.right);
   if(node.k==='unary')return isModelExistsExpr(node.value);
   if(node.k==='call')return node.args.some(isModelExistsExpr);
   return false;
  };
  const reorderLeadingDerivedExists=(ops:Node[],initial:Relation):Node[]=>{
   if(initial.dataset.schema!=='members'||ops.length<2)return ops;
   const modelSteps:Node[]=[];
   const derivedSteps:Node[]=[];
   const prefixAliases=new Set<string>(initial.scope.keys());
   let sawDerived=false;
   let movedAfterDerived=false;
   let stop=ops.length;
   for(let i=0;i<ops.length;i++){
    const raw=ops[i];
    let step=raw;const aliases:string[]=[];
    while(step.k==='alias'){aliases.push(step.name);step=step.value;}
    if(step.k!=='call'){stop=i;break;}
    if(step.name==='filter'&&step.args.length===1){
     const derived=isDerivedExistsExpr(step.args[0]);
     const modeled=isModelExistsExpr(step.args[0]);
     if(derived&&modeled){stop=i;break;}
     if(derived){
      sawDerived=true;
      derivedSteps.push({...step,matchScopeAliases:new Set(prefixAliases)});
      continue;
     }
     modelSteps.push(raw);
     if(sawDerived)movedAfterDerived=true;
     continue;
    }
    if(step.name==='connect'&&step.args.length===3){
     modelSteps.push(raw);
     if(sawDerived)movedAfterDerived=true;
     else for(const a of aliases)prefixAliases.add(a);
     continue;
    }
    stop=i;break;
   }
   if(!movedAfterDerived)return ops;
   // Record matchScope using exact internal node IDs later when executing derived steps.
   return [...modelSteps,...derivedSteps,...ops.slice(stop)];
  };
  const orderedSteps=reorderLeadingDerivedExists(steps,relation);
  const snapshotMatchScope=(rel:Relation,aliases:ReadonlySet<string>|undefined):Set<string>|undefined=>{
   if(!aliases)return undefined;
   const ids=new Set<string>();
   for(const [name,row] of rel.scope){
    if(aliases.has(name)&&row.path?.[0])ids.add(row.path[0]);
   }
   if(!ids.size&&rel.row.path?.[0])ids.add(rel.row.path[0]);
   return ids;
  };
  for(const operation of orderedSteps){
   let step=operation;const bindings:Node[]=[];
   while(step.k==='alias'){bindings.unshift(step);step=step.value;}
   if(bindings.some(binding=>binding.peerPrefix))step={...step,wirePeer:true};
   if(step.matchScopeAliases)step={...step,matchScope:snapshotMatchScope(relation,step.matchScopeAliases)};
   relation=apply(relation,step);
   for(const binding of bindings){
    const peer=step.name==='connect'?relation.steps.at(-1)?.peerRow:undefined;
    const row=binding.peerPrefix
     ?{...ref('out',binding.at),peerPrefix:binding.peerPrefix,columns:binding.peerColumns}
     :peer??relation.row;
    relation.scope.set(binding.name,row);
    observe(relation,binding);
    locals.set(binding.name,relation);
   }
  }
  return relation;
 }
 const result=checkBindings(block,definition=>{
  try{
   const {value,needsRow}=normalizeRows(definition.value);
   const binding:Node={...definition,value};
   const {start}=parts(binding.value);
   const plan= binding.value.k==='pipeline'||start.k==='alias'||start.k==='call'&&['from','project','pair','union_all!',...sets].includes(start.name)||start.k==='ref'&&start.path.length===1&&locals.get(start.path[0])?.kind==='relation';
   if(!plan&&needsRow){
    locals.set(binding.name,{kind:'rowExpression',expression:binding.value});
    return;
   }
   if(!plan){if(start.k==='call'&&start.name==='group_by')groupStart(start);const name=emit(rewrite(binding.value,new Map()),binding.name);definitions.at(-1)!.editorBinding=binding;locals.set(binding.name,{kind:'value',name});return;}
   const relation=expression(binding.value);
   relation.scope.set(binding.name,relation.row);
   observe(relation,binding);locals.set(binding.name,relation);
  }catch(error){
   if(error instanceof Fault&&definition.planOwner&&!error.details.asset)
    throw new Fault(error.message,error.at,{...error.details,asset:definition.planOwner});
   throw error;
  }
 },report,()=>expression(normalizeRows({k:'pipeline',start:block.start,steps:block.steps,at:block.at}).value));
 if(result.dataset.schema==='members'||result.row.selection)fail(block,'Return a projected relation with named output fields');
 function finalizeSelections(plan:Node){
  for(const branch of plan.input?.inputs??[])finalizeSelections(branch);
  for(const step of plan.steps){
   const record=step.args?.[0];
   if(!record?.retainColumns)continue;
   record.fields=Array.from(record.retainColumns,(name)=>({k:'field',name,at:step.at,value:{k:'ref',path:['out',name],at:step.at}}));
   delete record.retainColumns;
  }
 }
 const plan=ast(result);
 finalizeSelections(plan);
 return [...definitions,{...declaration,value:plan}];
}
