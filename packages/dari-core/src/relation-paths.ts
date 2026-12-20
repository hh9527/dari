import type {WarnReporter} from './diagnostics.ts';
import type {ModelCheckPort} from './model.ts';
import {Fault,type Node} from './syntax.ts';

// Every path has the same source and endpoint. Only the common outer
// aggregation consumes their combined rows; the backend proves root identity.
export function expandRelationPaths(query:Node,model:ModelCheckPort,warn?:WarnReporter):Node {
  if(query.input?.kind!=='regroup'||query.steps[0]?.name!=='group_by')return query;
  const [branch]=query.input.inputs;
  for(const [index,step] of branch.steps.entries()){
    if(step.name!=='connect')continue;
    const [policy,root,peer]=step.args;
    if(policy?.name==='allow_none'||step.args.length!==3)continue;
    const explicit=policy?.k==='call'&&policy.name==='deny_none';
    if(explicit&&policy.args.length!==1)continue;
    const [symbol]=explicit?policy.args:[policy];
    if(!symbol||symbol.k!=='ref'||root.k!=='ref'||peer.k!=='ref')continue;
    const relation=model.relations?.[symbol.path?.[0]];
    if(!relation?.paths)continue;
    if(symbol.path.length!==1||root.path?.length!==1||root.path[0]!==branch.start.path?.[0]||peer.path?.length!==1)
      throw new Fault('Multi-path relation requires the source as the query root',step.at);
    if(!explicit)warn?.({
      at:symbol.at,end:symbol.end,code:'optional-connect',expression:relation.symbol,
      message:'Connection may have no match; defaults to inner_join (deny_none)',
      reason:'多路径关系 '+relation.symbol+' 默认按 inner_join（deny_none）展开并排除未匹配行。',
      suggestion:step.navHint
       ?'若确认排除未匹配行请用 connect(deny_none('+step.navHint.replace(/ as .*$/,'')+')'+(step.navHint.includes(' as ')?' as '+step.navHint.split(' as ')[1]:'')+') 显式确认。'
       :'若确认排除未匹配行请用 connect(deny_none(node->role) as peer) 显式确认。'
    });
    const required=explicit?policy:{k:'call',name:'deny_none',args:[symbol],at:symbol.at,end:symbol.end};
    const branches=relation.paths.map(([left,right])=>{
      const first=model.relations?.[left], second=model.relations?.[right];
      const dataset=Object.values(model.datasets).find(d=>d.id===first?.to);
      if(!first||!second||!dataset||first.from!==relation.from||second.to!==relation.to||first.to!==second.from)
        throw new Fault('Invalid model relationship path for '+relation.symbol,symbol.at);
      const name='@path_'+index;
      const ref=(key:string)=>({k:'ref',path:[key],at:symbol.at,end:symbol.end});
      const binding={name,value:{k:'call',name:'from',args:[ref(dataset.symbol)],at:symbol.at},at:symbol.at};
      const connect=(key:string,from:Node,to:Node)=>({...step,args:[{...required,args:[ref(key)]},from,to]});
      const steps=[...branch.steps];
      steps.splice(index,1,connect(left,root,ref(name)),connect(right,ref(name),peer));
      return {...branch,bindings:[...branch.bindings,binding],steps};
    });
    return {...query,input:{kind:branches.length===1?'regroup':'union_all',inputs:branches}};
  }
  return query;
}
