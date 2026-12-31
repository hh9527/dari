import {unionMatchLines} from './abstract-dataset-unions.ts';
import {matchCount,referenceLines} from './reference-contracts.ts';
import type {RenderBlock} from './host.ts';
import type {searchPoints,routePoints,RouteIntent} from './point-navigation.ts';
import type {PathRiskSummary,UnionEdgeCoverage,ReferenceBridgeHint,RouteInputError} from './dataset-routes.ts';
import {semanticId} from './semantic-id.ts';
const line=(s:string)=>s.replace(/[\r\n]+/g,' ');
export function renderSearch(_args:unknown,value:{data:ReturnType<typeof searchPoints>}):RenderBlock[]{
  const sections=value.data.results.map(result=>{
    const lines=[`# ${line(result.q)}`,''];
    const groups=new Map<string,typeof result.items>();
    for(const item of result.items){const parent=item.id.slice(0,item.id.lastIndexOf('/'));const group=groups.get(parent)??[];group.push(item);groups.set(parent,group);}
    for(const [parent,items] of groups){
      lines.push(`## ${parent}`,'');
      for(const item of items){const name=item.id.slice(item.id.lastIndexOf('/')+1),root=['datasets','entities','types'].includes(parent);
        lines.push(`- ${name}${root?(item.doc?': '+item.doc:''):': '+(item.type??'未声明类型')+(item.doc?' — '+item.doc:'')}`);
      }
      lines.push('');
    }
    if(!result.items.length)lines.push('✗ 无命中');
    if(result.truncated)lines.push('结果已截断；请缩小范围或细化 q');
    return lines.join('\n').trim();
  });
  return [{type:'text',text:sections.join('\n\n')}];
}
const ref=(v:unknown):string=>{
  if(typeof v==='string'){try{return semanticId(v);}catch{return JSON.stringify(v);}}
  return JSON.stringify(v);
};
function keyText(value:any):string{
  if(value?.op==='eq'&&Object.hasOwn(value,'from')&&Object.hasOwn(value,'to'))return `${ref(value.from)} = ${ref(value.to)}`;
  return JSON.stringify(value);
}
export function renderRoutes(_args:unknown,value:
  | {
      data:ReturnType<typeof routePoints>;
      labels?:Record<string,string>;
      intent?:RouteIntent;
      preserveSource?:boolean;
      pathSummaries?:PathRiskSummary[];
      unionCoverage?:Record<string,UnionEdgeCoverage>;
      referenceBridges?:ReferenceBridgeHint[];
    }
  | {error: Pick<RouteInputError, 'code' | 'parameter' | 'message'>}
):RenderBlock[]{
  if ('error' in value) return [{type:'text', text:`[${value.error.code}] ${value.error.message}`}];
  const label=(id:string)=>value.labels?.[id]??id;
  const r=value.data,lines=[`## ${label(r.from)} → ${label(r.to)}`,''];
  lines.push(...unionMatchLines(r.matches??[],label));
  for(const ref of r.references??[])lines.push(...referenceLines(ref),'');
  if(r.via.length)lines.push(`必经节点（依次）：${r.via.map(label).join(' → ')}`,'');
  for(const path of r.compositions??[]){
    const nav=path.fromRole?`导航 \`node->${path.fromRole}\`（组合路径 \`${path.symbol}\`）。`:`组合关系 \`${path.symbol}\`。`;
    lines.push('- '+nav+path.description+' 仅用于按目标分组后去重统计来源，详见 info。','');
  }
  for(let i=0;i<r.paths.length;i++){
    const p=r.paths[i];if(r.paths.length>1)lines.push(`### 路径 ${i+1}`,'');
    if(r.from!==p.nodes[0]&&!p.filters?.some(filter=>filter.endpoint==='from'))lines.push(`起点承载：${label(r.from)} in ${label(p.nodes[0])}`,'');
    if(!p.edges.length)lines.push(`- 同一数据集：${label(p.nodes[0])}（无需跨表连接）`);
    const navRoles:string[]=[];
    p.edges.forEach((edge,j)=>{
      const forward=p.directions?p.directions[j]==='to':edge.from===p.nodes[j],card=edge.cardinality;
      const cardinality=card?`${card[forward?'from':'to']}→${card[forward?'to':'from']}，沿路径每行匹配${matchCount(card[forward?'to':'from'])}对端记录`:'未声明';
      const published=label(edge.relation)!==edge.relation||edge.relation.includes('::');
      const navRole=forward?edge.fromNavRole:edge.toNavRole;
      if(navRole)navRoles.push(navRole);
      const edgeText=navRole
        ?`->${navRole} →`
        :`${forward?'--[':'<--['}${label(edge.relation)}${forward?']-->':']--'}`;
      lines.push(`- ${label(p.nodes[j])} ${edgeText} ${label(p.nodes[j+1])} · ${cardinality}${published?'':' · key: '+keyText(edge.key)}`);
      const cov=value.unionCoverage?.[`${edge.from}\0${edge.relation}`]??value.unionCoverage?.[`${edge.to}\0${edge.relation}`];
      if(cov){
        const parts:string[]=[];
        if(cov.mapped?.length)parts.push('已建模：'+cov.mapped.map(s=>'`'+s+'`').join('、'));
        if(cov.absent.length)parts.push('明确无此关系：'+cov.absent.map(s=>'`'+s+'`').join('、'));
        if(cov.unmodeled.length)parts.push('尚未建模：'+cov.unmodeled.map(s=>'`'+s+'`').join('、'));
        if(parts.length){
          const unmodeledNote=cov.unmodeled.length?'（未建模不等于无匹配，不能用于证明否定存在 `!exists`）':'';
          lines.push('  联合覆盖提示：'+parts.join('，')+unmodeledNote);
        }
      }
      if(edge.relationKind==='priority')lines.push('  关系形态：优先级链（priority），按模型声明顺序优先匹配首个命中分支。');
      else if(edge.relationKind==='disj')lines.push('  关系形态：析取多条件（disj），多条连接条件平权并列，无先后顺序（可能产生多重匹配）。');
      if(edge.hasGuard||edge.guard!==null)lines.push(published?'  关系带有模型限定条件（guard）。':`  guard: ${JSON.stringify(edge.guard)}`);
      if(!published&&(edge.from_role||edge.to_role))lines.push(`  roles: ${edge.from_role??'未声明'} → ${edge.to_role??'未声明'}`);
    });
    const summary:PathRiskSummary=value.pathSummaries?.[i]??{
      navigable:p.edges.length===0||navRoles.length===p.edges.length,
      canExpand:p.edges.some((edge,j)=>{const fwd=p.directions?p.directions[j]==='to':edge.from===p.nodes[j];const c=edge.cardinality?.[fwd?'to':'from'];return c==='Many0'||c==='Many1'||c==='Many';}),
      canDropSource:p.edges.some((edge,j)=>{const fwd=p.directions?p.directions[j]==='to':edge.from===p.nodes[j];const c=edge.cardinality?.[fwd?'to':'from'];return c==='Optional'||c==='Many0';}),
      hasGuard:p.edges.some(edge=>Boolean(edge.hasGuard||edge.guard!==null)),
      hasDisj:p.edges.some(edge=>edge.relationKind==='disj'),
      hasPriority:p.edges.some(edge=>edge.relationKind==='priority'),
      hasSubsetFilter:Boolean(p.filters?.length),
      mappedMembers:[],
      absentMembers:[...new Set(p.edges.flatMap(edge=>(value.unionCoverage?.[`${edge.from}\0${edge.relation}`]??value.unionCoverage?.[`${edge.to}\0${edge.relation}`])?.absent??[]))],
      unmodeledMembers:[...new Set(p.edges.flatMap(edge=>(value.unionCoverage?.[`${edge.from}\0${edge.relation}`]??value.unionCoverage?.[`${edge.to}\0${edge.relation}`])?.unmodeled??[]))],
    };
    if(p.edges.length>=1){
      if(summary.canExpand)lines.push('- 扩行提示：沿途存在多对端（0..* / 1..*）步，展开后单条来源主体可能占多行。');
      if(summary.canDropSource)lines.push('- 总体风险：沿途存在可选（0..1 / 0..*）步，仅保留匹配（deny_none）会丢弃无匹配来源主体。');
    }
    if(p.edges.length>=1&&navRoles.length<p.edges.length){
      lines.push('- 导航提示：此路径包含未发布公开导航角色的图边，可解释关系但不能直接生成可复制导航代码；请选用带公开角色的路径或点读关系定义。');
    }else if(p.edges.length>=1&&!p.filters?.length&&navRoles.length===p.edges.length){
      const chain=navRoles.map((role,idx)=>`->${role} (${label(p.nodes[idx+1])})`).join(' ');
      lines.push(`- 导航链：\`${label(p.nodes[0])}\` ${chain}（\`connect\` 须按总体口径显式选择 \`allow_none\` 保留无匹配主体或 \`deny_none\` 仅保留有匹配主体；仅按对端存在性筛选可用 \`filter(exists(...))\` 不展开行）`);
      if(value.intent==='filter_source'){
        lines.push('  当前要求：按目标存在性筛选来源主体（保留来源行重数，不展开）');
        if(navRoles.length===1){
          lines.push(`  存在匹配：\`filter(exists(d->${navRoles[0]}))\``);
          if(summary.unmodeledMembers.length===0){
            lines.push(`  不存在匹配：\`filter(!exists(d->${navRoles[0]}))\``);
          }else{
            lines.push(`  注意：存在尚未建模的联合成员（${summary.unmodeledMembers.map(s=>'`'+s+'`').join('、')}），未建模不等于无匹配，禁止直接用 \`!exists\` 证明这些成员“没有”关联目标。`);
          }
        }else{
          lines.push('  多跳路径请逐跳核对存在性条件（不直接编造单箭头语法）。');
          if(summary.unmodeledMembers.length>0){
            lines.push(`  注意：存在尚未建模的联合成员（${summary.unmodeledMembers.map(s=>'`'+s+'`').join('、')}），未建模不等于无匹配，禁止直接用 \`!exists\` 证明这些成员“没有”关联目标。`);
          }
        }
      }else if(value.intent==='read_target'){
        if(value.preserveSource===true){
          lines.push('  当前要求：保留全部来源主体并读取目标明细');
          lines.push('  展开方式：沿导航链使用 `connect(allow_none(...))`（保留无匹配来源主体，目标字段为可空 Option）'+(summary.canExpand?'；多对端展开后单条主体可能占多行。':'。'));
        }else{
          lines.push('  当前要求：读取匹配目标明细');
          lines.push('  展开方式：`connect(deny_none(...))` 仅保留有匹配来源主体，`connect(allow_none(...))` 保留无匹配来源主体（目标字段可空）'+(summary.canExpand?'；多对端展开后单条主体可能占多行。':'。'));
        }
      }else if(value.intent==='count_target'){
        if(value.preserveSource===true){
          lines.push('  当前要求：保留全部来源主体，按主体统计匹配目标');
          lines.push('  需要保留无匹配主体，并只统计真实匹配的目标。');
          lines.push('  补空（connect(allow_none(...))）后直接 count() 会把无匹配主体误计为 1 行。');
          lines.push('  主体身份、目标计数键和沿途重复贡献仍须查询证明；在确认已验证口径前，不生成未证明的保零统计模板。');
        }else{
          lines.push('  当前要求：按主体统计匹配目标');
          const notes:string[]=[];
          if(summary.canDropSource)notes.push('未声明 `preserve_source: true` 时，`deny_none` 会排除无匹配主体');
          if(summary.canExpand)notes.push('多对端展开后须按主体分组并核对去重与重复贡献证明');
          if(notes.length)lines.push('  注意：'+notes.join('；')+'。');
        }
      }
    }
    if(r.to!==p.nodes.at(-1)&&!p.filters?.some(filter=>filter.endpoint==='to'))lines.push('',`终点承载：${label(r.to)} in ${label(p.nodes.at(-1)!)}`);
    for(const {endpoint,predicate} of p.filters??[]){
      const dataset=endpoint==='from'?p.nodes[0]:p.nodes.at(-1)!;
      const requested=endpoint==='from'?r.from:r.to;
      lines.push(`  ${label(requested)} 的父数据集为 ${label(dataset)}。在该数据集节点应用 \`${predicate.member} == ${predicate.equals}\`。`);
    }
    lines.push('');
  }
  if(value.referenceBridges?.length){
    lines.push('### 行证据桥接提示（仅跨 project 阶段继续导航目标关系时使用；常规单查询请直接用上方路径的导航骨架）','');
    for(const bridge of value.referenceBridges){
      const proj=bridge.nullable?`deny_none(node.${bridge.member})`:`node.${bridge.member}`;
      const nav=bridge.nextRole?`，投影后可沿 \`$->${bridge.nextRole}\` 继续导航`:'（不能直接读取目标字段；需读目标字段请仍沿上方路径 `connect`）';
      lines.push(`- \`${proj}\`（${bridge.role}）携带 \`${bridge.targetSymbol}\` 身份证据${nav}。`);
    }
    lines.push('');
  }
  if(r.paths.length>0&&value.pathSummaries?.every(s=>!s.navigable))
    lines.push('以上候选仅存在图路径但无完整公开导航角色；如需可执行的 `->role` 导航请改选端点或核对模型关系发布。');
  if((r as {extendedSearchIncomplete?:boolean}).extendedSearchIncomplete)
    lines.push('扩展一跳寻找可导航路径时达到搜索预算，已保留当前最短路径（搜索不完整）。');
  if(r.status==='search_incomplete')lines.push('达到搜索预算，路径搜索未完成。可缩小范围后重试。');
  else if(!r.paths.length&&!r.matches?.length)lines.push('✗ 未找到满足约束的关系路径');
  else if(r.truncated)lines.push('路径超过返回上限，最多展示 20 条（列表已截断，不保证包含全局最优路径）。');
  return [{type:'text',text:lines.join('\n').trim()}];
}
