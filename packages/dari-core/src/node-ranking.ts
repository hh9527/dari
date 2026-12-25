import {Fault,type Node} from './syntax.ts';

// Bind rank operands and later reads to named columns in their lexical scope.
// The model resolves partition identities and reconnects ranked rows.
export function bindNodeRanking(query:Node):Node {
 if(query.rankedScope||query.input||query.start.k!=='ref')return query;
 const steps:Node[]=query.steps;
 const index=steps.findIndex(s=>['top_per','truncate_per','project','group_by'].includes(s.name));
 const rank=steps[index];
 if(!rank||!['top_per','truncate_per'].includes(rank.name))return query;
 const counted=rank.name==='truncate_per';
 const prefix=steps.slice(0,index);
 const active=new Set<string>([query.start.path[0]]);
 for(const step of prefix)if(step.name==='connect'||step.name==='exists')
  for(const ref of step.args.slice(1,3))active.add(ref.path[0]);
 const project=(fields:Node[]):Node=>({...rank,name:'project',args:[{k:'object',at:rank.at,fields}]});
 const output=(v:Node,key:string):Node=>({...v,k:'ref',path:['out',key]});
 const scopes=new Map<string,string>();
 for(const step of steps.slice(index+1)){
  if(step.name==='project')break;
  const key=step.args[0];
  if(['group_by','top_per','wide_per','truncate_per'].includes(step.name)&&key?.k==='ref'&&key.path.length===1&&!scopes.has(key.path[0]))
   scopes.set(key.path[0],'rank_scope_'+scopes.size+'_');
 }
 // asColumns inserts a private projection for a derived join. Its identity
 // exports need scan aliases, which no longer exist in the regroup scope.
 const joinIndex=steps.findIndex((s,i)=>i>index&&s.name==='project');
 const join=steps[joinIndex];
 const forward=join?.identityProjection&&steps.slice(index+1,joinIndex).every(s=>s.name==='filter');
 const columnSet=(tag:string,initial:Node[]=[])=>{
  const fields=new Map<string,Node>();
  for(const field of initial)if(!field.value.identityMembers)fields.set(field.value.path.join('.'),field);
  function add(v:Node):Node{
   const id=v.path.join('.');
   let field=fields.get(id);
   if(!field){
    const scope=scopes.get(v.path[0]);
    field={k:'field',name:scope?scope+v.path[1]:tag+fields.size,value:v,at:v.at,end:v.end};
    fields.set(id,field);
    projection.args[0].fields.push(field);
   }
   return output(v,field.name);
  }
  const projection=project([...initial]);
  return {add,projection};
 };
 const inputs=columnSet('rank_input_',forward?join.args[0].fields:[]);
 const sources=new Map([...active].map(name=>[name,inputs]));
 let groupedSource:string|undefined;
 function rewrite(v:Node):Node{
  if(v.k==='ref'&&v.path.length===2){
   const source=v.path[0]==='out'?groupedSource:v.path[0];
   const set=source&&sources.get(source);
   if(set)return set.add({...v,path:[source,v.path[1]]});
  }
  if(v.k==='object')return {...v,fields:v.fields.map((f:Node)=>({...f,value:rewrite(f.value)}))};
  if(v.k==='call')return {...v,args:v.args.map(rewrite)};
  if(v.k==='binary')return {...v,left:rewrite(v.left),right:rewrite(v.right)};
  if(v.k==='unary')return {...v,value:rewrite(v.value)};
  if(v.k==='array')return {...v,items:v.items.map(rewrite)};
  return v;
 }
 const ranked=rewrite(rank);
 const partition=rank.args[0];
 const identity=partition?.k==='ref'&&partition.path.length===1&&active.has(partition.path[0]);
 if(identity)ranked.args[0]={...partition,path:['out'],rankNode:partition.path[0]};
 const scope={...query,rankedScope:true,steps:[...prefix,{...inputs.projection,name:'rank_input',identity:identity?partition:undefined},ranked]};
 const plan:Node={...query,bindings:[],input:{kind:'regroup',inputs:[scope]},steps:[]};
 let projected=false;
 for(let i=index+1;i<steps.length;i++){
  const step=steps[i];
  if(projected){plan.steps.push(step);continue;}
  if(step.name==='connect'){
   const [,a,b]=step.args;
   const other=(sources.has(a.path[0])?b:a).path[0];
   const right=columnSet('rank_peer_'+sources.size+'_');
   sources.set(other,right);
   scope.steps.push(...plan.steps,step);
   plan.steps=[];
   const alignment=steps[i+1];
   const outputStep=steps[i+2];
   if(alignment?.unionAlignment&&alignment.current?.path[0]===other&&outputStep?.name==='project'){
    const fields=outputStep.args[0].fields.map((field:Node)=>{
     if(field.value.k!=='ref'||field.value.path.length!==2)
      throw new Fault('Expected a common member of the aligned endpoint',field.value.at);
     return {...field,value:right.add(field.value)};
    });
    scope.steps.push(alignment);
    plan.steps.push({...outputStep,args:[{...outputStep.args[0],fields}]});
    projected=true;
    i+=2;
   }
   scope.steps.push(right.projection);
   continue;
  }
  if(step.unionAlignment){
   const projection=steps[i+1];
   if(projection?.name!=='project')throw new Fault('Expected aligned output fields',step.at);
   scope.steps.push(...plan.steps,step,projection);
   plan.steps=[{...projection,args:[{...projection.args[0],fields:projection.args[0].fields.map((f:Node)=>({...f,value:output(f.value,f.name)}))}]}];
   projected=true;
   i++;
   continue;
  }
  if(forward&&step===join){projected=true;continue;}
  const next=rewrite(step);
  const key=step.args[0];
  if(step.name==='group_by')groupedSource=undefined;
  if(['group_by','top_per','wide_per','truncate_per'].includes(step.name)&&key?.k==='ref'&&key.path.length===1&&sources.has(key.path[0])){
   const name=key.path[0];
   if(step.name==='group_by')groupedSource=name;
   const fields=sources.get(name)!.projection.args[0].fields;
   const prefix=scopes.get(name)!;
   if(!fields.some((f:Node)=>f.name===prefix))fields.push({k:'field',name:prefix,at:key.at,value:{k:'ref',path:[name],identityMembers:true,at:key.at}});
   next.args[0]={...key,path:['out'],identityScope:['@'+prefix]};
  }
  if(step.name==='project'){
   projected=true;
   if(counted&&next.args[0]?.k==='object'){
    for(const name of ['partition_total_count','partition_fetched_count']){
     next.args[0].fields.push({k:'field',name,at:step.at,value:output({k:'ref',at:step.at},name)});
    }
   }
  }
  plan.steps.push(next);
 }
 if(!projected)throw new Fault(rank.name+' on model nodes requires a following project',rank.at);
 return plan;
}
