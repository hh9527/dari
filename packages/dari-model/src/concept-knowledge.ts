import {unionTraits} from './abstract-dataset-unions.ts';
import {encodePart,type SemanticGraph,type UnionSet} from './knowledge-graph.ts';
import {knowledgePoints} from './point-knowledge.ts';
import {semanticId} from './semantic-id.ts';
import {lexicalQuery,lexicalWords,matchLexical,normalizeLexical} from './knowledge-match.ts';
import {sharedTypes,show,type Type} from '@local/dari-core';

type QuantUnitSummary={name:string;representation:string;quantity?:string;suffix?:string;convertibleTo:string[];calculations:readonly string[]};
function quantUnitsList():QuantUnitSummary[]{
  const types=Object.values(sharedTypes).filter((t):t is Type&{name:string}=>
    t.kind==='nominal'&&typeof t.name==='string'&&(!!t.conversionUnit||['Percent'].includes(t.name)));
  return types.map(t=>{
    const quantity=t.conversionUnit?.quantity;
    const convertibleTo=quantity
      ?types.filter(other=>other.conversionUnit?.quantity===quantity&&other.name!==t.name&&other.inner?.name===t.inner?.name).map(other=>other.name).sort()
      :[];
    return {
      name:t.name,
      representation:t.inner?show(t.inner):'Float',
      ...(quantity?{quantity}:{}),
      ...(t.presentation?.suffix?{suffix:t.presentation.suffix}:{}),
      convertibleTo,
      calculations:t.codec?.operations??[],
    };
  }).sort((a,b)=>compare(a.quantity??'~',b.quantity??'~')||compare(a.name,b.name));
}
export function unitCatalog(namespace?:string){
  const units=quantUnitsList();
  const byQuantity=new Map<string,QuantUnitSummary[]>();
  for(const u of units){
    const key=u.quantity??'dimensionless';
    const list=byQuantity.get(key)??[];
    list.push(u);
    byQuantity.set(key,list);
  }
  const lines:string[]=[
    '内置量纲类型（Quant）可直接以短名'+(namespace?'或带命名空间形式':'')+'使用（如 `MB(1024)`、`TB(1)`、`Percent(98)`'+(namespace?' 或 `'+namespace+'::MB(1024)`':'')+'）。',
    '多数 Quant 底层为 `Float`（同时接受整数或浮点字面量）；同量纲族的不同单位（如 `MB` 与 `TB`、`BytesPerSecond` 与 `MegabitsPerSecond`、`Percent` 与 `Ratio`）可直接比较，显式单位换算使用 `convert!(expr, TargetUnit)`。',
    '',
  ];
  for(const [quantity,list] of [...byQuantity.entries()].sort((a,b)=>compare(a[0],b[0]))){
    lines.push('### '+quantity);
    for(const u of list){
      const extra=[
        u.suffix?'suffix `'+u.suffix+'`':'',
        u.convertibleTo.length?'可换算 `'+u.convertibleTo.join('`、`')+'`':'',
        u.calculations.length?'支持 '+u.calculations.join(', '):'',
      ].filter(Boolean).join(' · ');
      lines.push('- `'+u.name+'('+u.representation+')`'+(extra?' · '+extra:''));
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}
export function typeCatalog(graph:SemanticGraph,namespace:string,contracts:Record<string,any>){
  const prefix=namespace+'::';
  const enums:string[]=[],values:string[]=[];
  for(const id of Object.keys(graph.types)){
    const key='types/'+encodePart(id);
    const c=contracts[key];
    const symbol=record(c)?(typeof c.typeSymbol==='string'?c.typeSymbol:typeof c.type==='string'?c.type:undefined):undefined;
    if(!symbol?.startsWith(prefix))continue;
    if(Array.isArray(c?.variants)&&c.variants.length){
      const sample=c.variants.slice(0,5).map((v:string)=>v.split('::').at(-1)!).join(', ');
      enums.push('- `'+symbol+'` · Enum ('+c.variants.length+': '+sample+(c.variants.length>5?', ...':'')+')');
    }else if(c?.cast){
      values.push('- `'+symbol+'` · AbstractDataset');
    }else{
      const repr=typeof c?.representation==='string'?'('+c.representation+')':'';
      values.push('- `'+symbol+repr+'` · ValueType');
    }
  }
  return [
    '内置量纲单位详见 `help::UNITS`（或 `help::'+namespace+'::UNITS`）。',
    enums.length?['### 枚举类型',...enums.sort()].join('\n'):'',
    values.length?['### 抽象与值类型',...values.sort()].join('\n'):'',
  ].filter(Boolean).join('\n\n');
}
export function relationCatalog(graph:SemanticGraph,namespace:string,contracts:Record<string,any>){
  const prefix=namespace+'::';
  const items=new Map<string,string>();
  for(const id of Object.keys(graph.relations)){
    const key='relations/'+encodePart(id);
    const c=contracts[key];
    if(!record(c)||typeof c.symbol!=='string'||!c.symbol.startsWith(prefix))continue;
    const endpoints=c.from&&c.to?' · `'+c.from+'` → `'+c.to+'`':'';
    const card=c.fromCardinality&&c.toCardinality?' ('+c.fromCardinality+'→'+c.toCardinality+')':'';
    if(!items.has(c.symbol))items.set(c.symbol,'- `'+c.symbol+'`'+endpoints+card);
  }
  for(const union of graph.abstractDatasetUnions?.values()??[]){
    for(const r of union.relations??[]){
      if(!r.symbol.startsWith(prefix)||items.has(r.symbol))continue;
      const peer=(contracts['datasets/'+encodePart(r.peer)] as {dataset?:string}|undefined)?.dataset??r.peer;
      items.set(r.symbol,'- `'+r.symbol+'` · `'+(union.all??union.id)+'` → `'+peer+'`');
    }
  }
  return items.size?['### 公开关系列表',...[...items.keys()].sort().map(k=>items.get(k)!)].join('\n'):'';
}

const record=(v:unknown):v is Record<string,any>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const fields=(texts:string[])=>texts.map(text=>({field:'name',text,weight:1}));
const unique=(texts:string[])=>[...new Set(texts)];
function extensionFields(dataset:Record<string,unknown>):string[]{
  const extension=dataset.extension;
  return record(extension)&&Array.isArray(extension.fields)?extension.fields.filter(name=>typeof name==='string'):[];
}
function traitSummary(union:UnionSet){
  const traits=unionTraits(union).map(t=>'`'+t.symbol+'`');
  return traits.length?' · Trait '+traits.join('、'):'';
}
function fmtCardinality(card:unknown):string{
  if(card==='One')return '1';
  if(card==='Optional')return '0..1';
  if(card==='Many0')return '0..*';
  if(card==='Many1')return '1..*';
  return '';
}
function dotNode(sym:string,prefix:string):string{
  const stripped=sym.startsWith(prefix)?sym.slice(prefix.length):sym;
  const short=stripped.endsWith('::SOURCE')?stripped.slice(0,-'::SOURCE'.length):stripped;
  return /^[A-Za-z_][A-Za-z_0-9]*$/.test(short)?short:'"'+short.replace(/"/g,'\\"')+'"';
}
function escapeDot(text:string):string{
  return text.replace(/\\/g,'\\\\').replace(/"/g,'\\"');
}
function escapeCell(text:string):string{
  return text.replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
}
export function datasetCatalog(graph:SemanticGraph,namespace:string,contracts:Record<string,unknown>){
  const prefix=namespace+'::';
  const symbol=(id:string)=>{
    const contract=contracts[id];
    return record(contract)&&typeof contract.dataset==='string'?contract.dataset:undefined;
  };
  const unionRows:string[]=[];
  const allUnions=[...(graph.abstractDatasetUnions?.values()??[])];
  for(const union of allUnions){
    const name=union.all??union.id;
    if(!name.startsWith(prefix))continue;
    const desc=escapeCell(union.names.find(n=>/\p{Script=Han}/u.test(n))??union.names[0]??union.rowType??'');
    const members=union.datasets.map(symbol).filter((s):s is string=>!!s).map(id=>'`'+id+'`').join('、')||'—';
    const traits=unionTraits(union).map(t=>'`'+t.symbol+'`').join('、')||'—';
    unionRows.push(`| \`${name}\` | ${desc} | ${members} | ${traits} |`);
  }
  const datasetEntries:{name:string;row:string}[]=[];
  for(const [id,dataset] of Object.entries(graph.datasets)){
    const name=symbol(id);
    if(!name?.startsWith(prefix))continue;
    const subset=graph.virtualSubDatasets?.get(id);
    const parent=subset&&symbol(subset.parent);
    const fields=extensionFields(dataset);
    const label=escapeCell(Array.isArray(dataset.names)&&typeof dataset.names[0]==='string'?dataset.names[0]:'');
    const kind=parent?`Subset ← \`${parent}\``:fields.length?'Extension':'Dataset';
    const ext=fields.length?fields.map(f=>'`'+f+'`').join('、'):'—';
    datasetEntries.push({name,row:`| \`${name}\` | ${label||'—'} | ${kind} | ${ext} |`});
  }
  datasetEntries.sort((a,b)=>compare(a.name,b.name));

  // Collect non-inherited dataset relations and union-level relations for UML-style DOT.
  const dotLines:string[]=[];
  const seenEdges=new Set<string>();
  const formatEdge=(fromSym:string,toSym:string,fromRole?:string,toRole?:string,fromCard?:unknown,toCard?:unknown,fallbackLabel?:string,note?:string):string=>{
    const a=dotNode(fromSym,prefix),b=dotNode(toSym,prefix);
    const fc=fmtCardinality(fromCard),tc=fmtCardinality(toCard);
    const tailText=[toRole,fc].filter(Boolean).join(' ');
    const headText=[fromRole,tc].filter(Boolean).join(' ');
    const attrs:string[]=[];
    if(fromRole&&toRole){
      attrs.push('dir=both',`taillabel="${escapeDot(tailText)}"`,`headlabel="${escapeDot(headText)}"`);
      if(note)attrs.push(`label="${escapeDot(note)}"`);
    }else if(fromRole){
      attrs.push(`headlabel="${escapeDot(headText)}"`);
      if(note)attrs.push(`label="${escapeDot(note)}"`);
    }else if(toRole){
      attrs.push('dir=back',`taillabel="${escapeDot(tailText)}"`);
      if(note)attrs.push(`label="${escapeDot(note)}"`);
    }else{
      if(fc)attrs.push(`taillabel="${escapeDot(fc)}"`);
      if(tc)attrs.push(`headlabel="${escapeDot(tc)}"`);
      const label=[fallbackLabel,note].filter(Boolean).join(' · ');
      if(label)attrs.push(`label="${escapeDot(label)}"`);
    }
    return `  ${a} -> ${b}${attrs.length?' ['+attrs.join(', ')+']':''}`;
  };
  const directEdges:{key:string;line:string}[]=[];
  for(const [key,contract] of Object.entries(contracts)){
    if(!key.startsWith('relations/')||!record(contract))continue;
    const sym=contract.symbol,from=contract.from,to=contract.to;
    if(typeof sym!=='string'||!sym.startsWith(prefix)||typeof from!=='string'||typeof to!=='string')continue;
    if(contract.inherited_from)continue;
    const fromRole=typeof contract.fromRole==='string'&&contract.fromRole?contract.fromRole:undefined;
    const toRole=typeof contract.toRole==='string'&&contract.toRole?contract.toRole:undefined;
    const dedup=[from,to,fromRole??'',toRole??'',sym].join('\0');
    if(seenEdges.has(dedup))continue;
    seenEdges.add(dedup);
    directEdges.push({key:dedup,line:formatEdge(from,to,fromRole,toRole,contract.fromCardinality,contract.toCardinality,sym)});
  }
  directEdges.sort((a,b)=>compare(a.key,b.key));
  for(const e of directEdges)dotLines.push(e.line);

  const allByRowType=new Map<string,string>();
  for(const u of allUnions){
    if(u.all&&u.rowType){
      const sig=(u.relations??[]).map(r=>`${r.symbol}:${r.peer}`).sort().join('|');
      allByRowType.set(u.rowType,sig);
    }
  }
  const unionLines:string[]=[];
  for(const u of allUnions){
    const name=u.all??u.id;
    if(!name.startsWith(prefix)||!u.relations?.length)continue;
    const sig=u.relations.map(r=>`${r.symbol}:${r.peer}`).sort().join('|');
    if(!u.all&&u.rowType&&allByRowType.get(u.rowType)===sig)continue;
    for(const r of u.relations){
      const peer=symbol('datasets/'+encodePart(r.peer))??symbol(r.peer);
      if(!peer||!peer.startsWith(prefix))continue;
      const absent=r.members.filter(m=>m.absent).map(m=>{
        const ds=symbol('datasets/'+encodePart(m.dataset))??symbol(m.dataset)??m.dataset;
        return dotNode(ds,prefix);
      });
      const note=absent.length?'不含 '+absent.join('、'):undefined;
      unionLines.push(formatEdge(name,peer,r.fromRole,r.toRole,r.cardinality?.from,r.cardinality?.to,r.symbol,note));
    }
  }

  const sections:string[]=[];
  if(unionRows.length){
    sections.push(['### UnionSet 与 Trait','| UnionSet | 说明 | 成员 | Trait |','|---|---|---|---|',...unionRows].join('\n'));
  }
  if(datasetEntries.length){
    sections.push(['### Dataset、Subset 与 Extension','| 数据集 | 说明 | 形态 / 继承 | Extension 字段 |','|---|---|---|---|',...datasetEntries.map(e=>e.row)].join('\n'));
  }
  const totalEdges=dotLines.length+unionLines.length;
  if(totalEdges>200){
    sections.push(`### 关系拓扑\n\n基础与联合关系共 ${totalEdges} 条，超出全图展开上限；请使用 \`dari_kg_routes\` 按需查询路径与 \`->role\`。`);
  }else if(totalEdges>0){
    const graphLines=[
      '```dot',
      `digraph ${namespace} {`,
      `  // 节点短名加前缀 ${prefix} 即为公开符号（Subset 自动继承父集关系）`,
      '  // UML 端点示例：A -> B [dir=both, taillabel="as 0..*", headlabel="b 0..1"]',
      '  //   a->b 得 0..1 个 B；b->as 得 0..* 个 A（无 taillabel 仅支持起点->终点单向导航）',
      ...dotLines,
      ...(unionLines.length?['','  // UnionSet 公共关系',...unionLines]:[]),
      '}',
      '```',
    ];
    sections.push(['### 关系拓扑（UML 风格 DOT）',graphLines.join('\n')].join('\n\n'));
  }
  return sections.join('\n\n');
}
type Points=ReturnType<typeof knowledgePoints>;
type Point=Points extends Map<string,infer P>?P:never;
type DiscoveryMember={name:string;field:string;dimensions:string[];measures:string[];counters:string[];types:string[]};
type Candidate={entity:string;dataset:string;subject:string;member:DiscoveryMember;names:string[];words:string[]};
type DiscoveryIndex={points:Points;entities:Map<string,string[]>;datasets:Map<string,string[]>;datasetsByEntity:Map<string,Set<string>>;members:Candidate[];values:Point[]};
const cache=new WeakMap<SemanticGraph,DiscoveryIndex>();
function discoveryIndex(graph:SemanticGraph):DiscoveryIndex {
  const cached=cache.get(graph);if(cached)return cached;
  const points=knowledgePoints(graph),entities=new Map<string,string[]>(),members:Candidate[]=[];
  const datasets=new Map<string,string[]>();
  const datasetsByEntity=new Map<string,Set<string>>();
  for(const p of points.values())if(p.kind==='Entity')entities.set(p.id,p.words);
  for(const [name,dataset] of Object.entries(graph.datasets)){
    if(!Array.isArray(dataset.subjects))continue;
    const datasetId=semanticId('datasets/'+encodePart(name));
    const point=points.get(datasetId);
    const extension=extensionFields(dataset);
    datasets.set(datasetId,unique([...(point?.words??[]),...(extension.length?['Extension',...extension]:[]),...(typeof dataset.source==='string'?[dataset.source]:[])]));
    for(const subject of dataset.subjects){
      if(!record(subject)||typeof subject.entity!=='string'||typeof subject.field!=='string')throw new Error('Invalid conceptual subject in '+datasetId);
      const entity=semanticId(subject.entity),subjectField=semanticId(subject.field);
      if(!entities.has(entity)||!points.has(subjectField))throw new Error('Unresolved conceptual subject in '+datasetId);
      let datasets=datasetsByEntity.get(entity);
      if(!datasets)datasetsByEntity.set(entity,datasets=new Set());
      datasets.add(datasetId);
      for(const raw of Array.isArray(dataset.members)?dataset.members:[]){
        if(!record(raw)||typeof raw.name!=='string'||typeof raw.field!=='string'||['dimensions','measures','counters','types'].some(k=>!Array.isArray(raw[k])||raw[k].some((s:unknown)=>typeof s!=='string')))throw new Error('Invalid conceptual member in '+datasetId);
        const member:DiscoveryMember={name:raw.name,field:semanticId(raw.field),dimensions:raw.dimensions.map(semanticId),measures:raw.measures.map(semanticId),counters:raw.counters.map(semanticId),types:raw.types};
        const refs=[member.field,...member.dimensions,...member.measures,...member.counters];
        if(refs.some(ref=>!points.has(ref)))throw new Error('Unresolved conceptual member in '+datasetId);
        const metricNames=refs.flatMap(ref=>{const metric=points.get(ref)?.fact?.metric;return typeof metric==='string'&&metric?[metric]:[];});
        const names=unique([member.name,...refs.flatMap(ref=>[decodeURIComponent(ref.split('/').at(-1)!),...points.get(ref)!.names]),...metricNames]);
        members.push({entity,dataset:datasetId,subject:subjectField,member,names,words:unique([member.name,...refs.flatMap(ref=>points.get(ref)?.words??[]),...metricNames])});
      }
    }
  }
  const result={points,entities,datasets,datasetsByEntity,members,values:[...points.values()].filter(p=>p.kind==='Value')};cache.set(graph,result);return result;
}
function terms(raw:unknown,key:string,optional=false):string[]{
  if(raw===undefined&&optional)return [];
  if(!Array.isArray(raw)||raw.length>12||raw.some(s=>typeof s!=='string'||!s.trim()||s.length>200))throw new Error(key+' requires an array of at most 12 nonempty terms (200 characters each)');
  return unique(raw.map(s=>s.trim()));
}

// Preserve token boundaries and order across camelCase, snake_case and spaced names.
const memberKey=(name:string)=>lexicalWords(name.replace(/([A-Z])([A-Z][a-z])/g,'$1 $2')).join(' ').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu,'');

function matchesToken(tokens:string[],term:string){
  return /\p{Script=Han}/u.test(term)?tokens.some(token=>token.includes(term)):tokens.includes(term);
}

// Cross-dataset suggestions require the complete member term in one published name.
// The entity term ranks suggestions without expanding the requested entity's scope.
function memberCandidates(members:Candidate[], scoped:ReadonlySet<Candidate>, entity:string, member:string[]):Candidate[]{
  const scope=entity.replace(/::(?:ALL|SOURCE)$/iu,'').split('::').at(-1)!;
  const context=lexicalWords(scope);
  const hits=members.flatMap(p=>{
    if(scoped.has(p))return [];
    let score=0;
    for(const name of p.names){
      const tokens=memberKey(name).split(' ');
      const matches=(term:string)=>matchesToken(tokens,term);
      if(!member.every(matches))continue;
      const overlap=context.filter(matches).length;
      const exact=tokens.join(' ')===member.join(' ');
      if((overlap>0&&context.length>1)||overlap===context.length||exact)score=Math.max(score,overlap*2+Number(exact)+1);
    }
    return score?[{p,score}]:[];
  }).sort((a,b)=>b.score-a.score||compare(a.p.dataset+'/'+a.p.member.name,b.p.dataset+'/'+b.p.member.name));
  const seen=new Set<string>();
  return hits.filter(({p,score})=>{
    const key=p.dataset+'/'+p.member.field;
    if(score!==hits[0].score||seen.has(key))return false;
    seen.add(key);
    return true;
  }).map(({p})=>p);
}
/** Conceptual discovery returns existing query addresses; it never invents joins or grants operations. */
function discoverQuery(graph:SemanticGraph,args:Record<string,unknown>){
  if(!record(args)||Object.keys(args).some(k=>!['entity','member','value'].includes(k)))throw new Error('each query accepts {entity:string,member?:[...],value?:[...]}');
  if(typeof args.entity!=='string'||!args.entity.trim()||args.entity.length>200)throw new Error('query entity requires one nonempty term (at most 200 characters)');
  const entity=[args.entity],memberTerms=terms(args.member,'member',true),values=terms(args.value,'value',true);
  const phrase=normalizeLexical(args.entity.trim());
  const matchesSymbol=(name?:string)=>name!==undefined&&[name,name.split('::').at(-1)!]
    .some(term=>normalizeLexical(term)===phrase);
  const unions=[...graph.abstractDatasetUnions?.values()??[]];
  const exact=unions.filter(union=>[union.id,union.all].some(matchesSymbol)||
    matchesSymbol(union.rowType)||unionTraits(union).some(t=>matchesSymbol(t.symbol)));
  const abstractDatasetUnions=(exact.length?exact:unions.filter(union=>
    union.names.some(name=>normalizeLexical(name)===phrase)
  )).map(union=>({...union,datasets:union.datasets.map(id=>'datasets/'+encodePart(id))}));
  const summaryOnly=!memberTerms.length&&!values.length;
  // An explicit dataset address constrains member discovery even if unrelated
  // subjects share a word with its name. Preserve fuzzy free-text searches.
  const addressed=new Set(!summaryOnly&&!exact.length?Object.entries(graph.datasets)
    .filter(([,d])=>typeof d.symbol==='string'&&matchesSymbol(d.symbol))
    .map(([name])=>semanticId('datasets/'+encodePart(name))):[]);
  const index=discoveryIndex(graph),matchedEntities=new Map<string,{q:string;score:number}[]>();
  const unmatched:{entity:string[];member:string[];value:string[]}={entity:[],member:[],value:[]};
  let classificationMatches: {candidate:Candidate; dimension:string; value:Point}[]=[];
  // A union alias can coincide with a subject name. Only an exact union
  // address constrains the query to its published member list.
  const scores=new Map<string,number>();
  const scopes=new Set<string>();
  const scopeKey=(entity:string,dataset:string)=>entity+'\n'+dataset;
  for(const q of exact.length?[]:entity){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.entity.push(q);continue;}
    const query=lexicalQuery(q);
    const datasetScore=new Map([...index.datasets].map(([id,words])=>[id,matchLexical(query,fields(words)).score]));
    for(const [id,words] of index.entities){
      const entityScore=matchLexical(query,fields(words)).score;
      let score=addressed.size?0:entityScore;
      for(const dataset of index.datasetsByEntity.get(id)??[]){
        const hit=addressed.size?Number(addressed.has(dataset)):Math.max(entityScore,datasetScore.get(dataset)??0);
        if(hit){
          scores.set(dataset,Math.max(hit,scores.get(dataset)??0));
          scopes.add(scopeKey(id,dataset));
        }
        score=Math.max(hit,score);
      }
      if(score)matchedEntities.set(id,[{q,score}]);
    }
    if(!matchedEntities.size){
      const exactValues=index.values.filter(value=>
        [decodeURIComponent(value.id.split('/').at(-1)!),...value.names]
          .some(name=>normalizeLexical(name.trim())===query.phrase));
      classificationMatches=index.members.flatMap(candidate=>exactValues
        .filter(value=>candidate.member.types.includes(value.root))
        .flatMap(value=>candidate.member.dimensions
          .filter(id=>{
            const fact=index.points.get(id)!.fact;
            return fact.filterable===true&&fact.type===value.root&&fact.ops?.includes('Eq');
          })
          .map(dimension=>({candidate,dimension,value}))));
      for(const {candidate} of classificationMatches){
        scores.set(candidate.dataset,1);
        scopes.add(scopeKey(candidate.entity,candidate.dataset));
        matchedEntities.set(candidate.entity,[{q,score:1}]);
      }
      if(!classificationMatches.length&&!abstractDatasetUnions.length)unmatched.entity.push(q);
    }
  }
  const allUnits=quantUnitsList();
  const quantityAlias:Record<string,string>={bit_rate:'data_rate',byte_rate:'data_rate',data_size_dec:'data_size',data_size_bin:'data_size'};
  const unitQuery=/[\p{L}\p{N}]/u.test(args.entity)?lexicalQuery(args.entity):undefined;
  const unitQueryMatched=memberTerms.length>0?[]:phrase==='quant'?allUnits:allUnits.filter(u=>{
    const targets=[
      u.name,
      ...(u.quantity?[u.quantity]:[]),
      ...(u.quantity&&quantityAlias[u.quantity]?[quantityAlias[u.quantity]]:[]),
      ...(u.suffix?[u.suffix]:[]),
    ];
    return targets.some(t=>normalizeLexical(t)===phrase);
  });
  // A published compound member name can otherwise match unrelated datasets
  // on a single word. Keep exact entity, union, enum and unit lookups intact.
  const requestedKey=memberKey(args.entity);
  const directMembers=summaryOnly&&unitQuery&&(requestedKey.includes(' ')||/\p{Script=Han}/u.test(phrase))&&
    !abstractDatasetUnions.length&&!classificationMatches.length&&!unitQueryMatched.length&&
    ![...index.datasets.values(),...index.entities.values()].some(names=>names.some(matchesSymbol))
    ?index.members.filter(p=>p.names.some(name=>memberKey(name)===requestedKey)):[];
  const metricMatchedCandidates:Candidate[]=[];
  if(unitQuery&&!directMembers.length&&!matchedEntities.size&&!classificationMatches.length&&!abstractDatasetUnions.length){
    for(const p of index.members){
      const memberRefs=[...p.member.dimensions,...p.member.measures];
      const matchesSemantic=memberRefs.some(ref=>{
        const fact=index.points.get(ref)?.fact;
        if(!fact)return false;
        const sem=[fact.metric,fact.quant,fact.quant_name,fact.unit,fact.type]
          .filter((s):s is string=>typeof s==='string'&&!!s.trim())
          .flatMap(s=>[s,s.split('/').at(-1)!]);
        return sem.length>0&&matchLexical(unitQuery,fields(sem)).score>0;
      });
      if(!matchesSemantic)continue;
      metricMatchedCandidates.push(p);
      scores.set(p.dataset,Math.max(1,scores.get(p.dataset)??0));
      scopes.add(scopeKey(p.entity,p.dataset));
      matchedEntities.set(p.entity,[{q:args.entity,score:1}]);
    }
  }
  const unitNamesInMetricHits=new Set<string>();
  for(const p of metricMatchedCandidates){
    for(const ref of [...p.member.dimensions,...p.member.measures]){
      const fact=index.points.get(ref)?.fact;
      for(const s of [fact?.quant,fact?.quant_name,fact?.unit,fact?.type]){
        if(typeof s==='string')unitNamesInMetricHits.add(s.split('/').at(-1)!);
      }
    }
  }
  const quantUnits=unique([...unitQueryMatched.map(u=>u.name),...allUnits.filter(u=>unitNamesInMetricHits.has(u.name)).map(u=>u.name)])
    .map(name=>allUnits.find(u=>u.name===name)!);
  if(quantUnits.length||metricMatchedCandidates.length){
    const idx=unmatched.entity.indexOf(args.entity);
    if(idx!==-1)unmatched.entity.splice(idx,1);
  }
  // Exact declared navigation roles always surface their owning dataset(s),
  // even if the role name is a near-word (e.g. "ports" vs entity "Port").
  if(summaryOnly&&!classificationMatches.length&&!abstractDatasetUnions.length&&!quantUnits.length&&!metricMatchedCandidates.length){
    const roleDatasets=new Set<string>();
    const addOwner=(ref?:unknown)=>{
      if(typeof ref!=='string'||!ref)return;
      const dsId=ref.startsWith('datasets/')?semanticId(ref):semanticId('datasets/'+encodePart(ref));
      if(index.datasets.has(dsId))roleDatasets.add(dsId);
    };
    for(const rel of Object.values(graph.relations??{})){
      if(!record(rel))continue;
      if(typeof rel.nav_from_role==='string'&&rel.nav_from_role!=='none'&&normalizeLexical(rel.nav_from_role)===phrase)addOwner(rel.from_dataset);
      if(typeof rel.nav_to_role==='string'&&rel.nav_to_role!=='none'&&normalizeLexical(rel.nav_to_role)===phrase)addOwner(rel.to_dataset);
    }
    for(const dsId of roleDatasets){
      scores.set(dsId,Math.max(2,scores.get(dsId)??0));
      for(const [entId,dsSet] of index.datasetsByEntity){
        if(dsSet.has(dsId)){
          scopes.add(scopeKey(entId,dsId));
          if(!matchedEntities.has(entId))matchedEntities.set(entId,[{q:args.entity,score:2}]);
        }
      }
    }
    if(roleDatasets.size){
      const idx=unmatched.entity.indexOf(args.entity);
      if(idx!==-1)unmatched.entity.splice(idx,1);
    }
  }
  if(directMembers.length){
    scores.clear();
    matchedEntities.clear();
    scopes.clear();
    unmatched.entity=[];
    for(const p of directMembers){
      scopes.add(scopeKey(p.entity,p.dataset));
      matchedEntities.set(p.entity,[{q:args.entity,score:1}]);
    }
  }
  const unionDatasets=new Set(abstractDatasetUnions.flatMap(union=>union.datasets));
  const candidates=index.members.filter(p=>unionDatasets.has(p.dataset)||
    scopes.has(scopeKey(p.entity,p.dataset)));
  const scoped=new Set(candidates);
  const selected=new Map<Candidate,{members:string[];values:{q:string;id:string;type:string;facts:Record<string,any>}[]}>();
  const select=(p:Candidate)=>{let match=selected.get(p);if(!match)selected.set(p,match={members:[],values:[]});return match;};
  if(!summaryOnly)for(const {candidate} of classificationMatches)select(candidate);
  if(summaryOnly)for(const candidate of directMembers.length?directMembers:metricMatchedCandidates)select(candidate);
  for(const q of memberTerms){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.member.push(q);continue;}
    const key=memberKey(q);
    const query=lexicalQuery(key);
    const exactHits=query.terms.length>1?candidates.filter(p=>p.names.some(name=>memberKey(name)===key)):[];
    const hits=exactHits.length?exactHits:candidates.filter(p=>query.terms.length===1&&!addressed.size
      ? matchLexical(query,fields(p.words)).score>0
      : p.names.some(name=>{
          const tokens=memberKey(name).split(' ');
          return query.terms.every(term=>matchesToken(tokens,term));
        }));
    if(!hits.length){
      unmatched.member.push(q);
      for(const candidate of memberCandidates(index.members,scoped,args.entity,query.terms))select(candidate).members.push(q);
    }
    for(const hit of hits)select(hit).members.push(q);
  }
  for(const q of values){
    if(!/[\p{L}\p{N}]/u.test(q)){unmatched.value.push(q);continue;}
    const query=lexicalQuery(q),hits=index.values.map(p=>({p,score:matchLexical(query,fields(p.words)).score})).filter(h=>h.score>0&&candidates.some(c=>c.member.types.includes(h.p.root))).sort((a,b)=>b.score-a.score||compare(a.p.id,b.p.id));
    if(!hits.length)unmatched.value.push(q);
    for(const hit of hits)for(const p of candidates)if(p.member.types.includes(hit.p.root))select(p).values.push({q,id:hit.p.id,type:hit.p.root,facts:hit.p.fact});
  }
  const results=[...selected].map(([p,matched])=>({
    ...p.member,entity:p.entity,dataset:p.dataset,subject:p.subject,matched,
    ...(!scoped.has(p)&&{outsideScope:true}),
    classifications:classificationMatches.filter(match=>match.candidate===p).map(({dimension,value})=>({dimension,variant:decodeURIComponent(value.id.split('/').at(-1)!)})),
    entries:unique([...p.member.dimensions,...p.member.measures,...p.member.counters]).map(id=>{
      const fact=index.points.get(id)!.fact;
      const type=typeof fact.type==='string'?fact.type
        :['Count','CountDistinct'].includes(fact.aggregate)?'Int'
        :typeof fact.output_type==='string'?({Integer:'Int',Number:'Float',Text:'String',Boolean:'Bool'} as Record<string,string>)[fact.output_type]??fact.output_type
        :p.member.types.length===1?p.member.types[0]:'未声明类型';
      const label=index.points.get(id)!.names.find(name=>name!==p.member.name);
      return {id,type,...(label?{label}:{}),kind:id.includes('/dimensions/')?'dimension':'measure'};
    })
  })).sort((a,b)=>(scores.get(b.dataset)??0)-(scores.get(a.dataset)??0)||compare(a.entity+'/'+a.dataset+'/'+a.name,b.entity+'/'+b.dataset+'/'+b.name));
  const datasets=summaryOnly
    ? [...scores.keys()].filter(id=>!unionDatasets.has(id)).sort((a,b)=>scores.get(b)!-scores.get(a)!||compare(a,b))
    : [];
  const extensions=unique([...datasets,...results.map(result=>result.dataset)]).flatMap(dataset=>{
    const fields=extensionFields(graph.datasets[decodeURIComponent(dataset.slice('datasets/'.length))]);
    return fields.length?[{dataset,fields}]:[];
  });
  return {extensions,abstractDatasetUnions,entities:[...matchedEntities].map(([id,matched])=>({id,matched})),datasets,results,unmatched,...(quantUnits.length?{quantUnits}:{})};
}

function suggestNearCandidates(graph:SemanticGraph,term:string):{id:string;kind:'dataset'|'union'|'type'|'value';fallback:string}[]{
  if(!/[\p{L}\p{N}]/u.test(term))return [];
  const expanded=term.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_::/]+/g,' ');
  const query=lexicalQuery(expanded);
  const index=discoveryIndex(graph);
  const pool:{id:string;kind:'dataset'|'union'|'type'|'value';fallback:string;texts:string[]}[]=[];
  for(const [name,ds] of Object.entries(graph.datasets)){
    const id=semanticId('datasets/'+encodePart(name));
    const names=Array.isArray(ds.names)?ds.names.filter((x):x is string=>typeof x==='string'):[];
    pool.push({id,kind:'dataset',fallback:name,texts:[name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' '),...names]});
  }
  for(const union of graph.abstractDatasetUnions?.values()??[]){
    const sym=union.all??union.id;
    pool.push({id:union.id,kind:'union',fallback:sym,texts:[sym.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_::]+/g,' '),...union.names]});
  }
  for(const name of Object.keys(graph.types)){
    const id=semanticId('types/'+encodePart(name));
    const point=index.points.get(id);
    pool.push({id,kind:'type',fallback:name,texts:[name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' '),...(point?.names??[])]});
  }
  for(const value of index.values){
    const short=decodeURIComponent(value.id.split('/').at(-1)!);
    pool.push({id:value.id,kind:'value',fallback:value.id,texts:[short.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' '),...value.names]});
  }
  const seen=new Set<string>();
  return pool
    .map(item=>({item,score:matchLexical(query,item.texts.map((text,i)=>({field:i===0?'id':'name',text,weight:i===0?2:1}))).score}))
    .filter(hit=>hit.score>0)
    .sort((a,b)=>b.score-a.score||compare(a.item.fallback,b.item.fallback))
    .filter(hit=>{if(seen.has(hit.item.id))return false;seen.add(hit.item.id);return true;})
    .slice(0,5)
    .map(({item})=>({id:item.id,kind:item.kind,fallback:item.fallback}));
}

export function discoverConcepts(graph:SemanticGraph,args:Record<string,unknown>){
  if(!record(args)||Object.keys(args).some(k=>!['queries'].includes(k))||!Array.isArray(args.queries)||!args.queries.length||args.queries.length>12)throw new Error('discover accepts {queries:[{entity:string,member?:[...],value?:[...]}]} with 1..12 queries');
  return {queries:args.queries.map(query=>{
    if(!record(query))throw new Error('each discovery query must be an object');
    const result=discoverQuery(graph,query);
    const nearCandidates=result.unmatched.entity.length
      ?unique(result.unmatched.entity.flatMap(term=>suggestNearCandidates(graph,term).map(c=>JSON.stringify(c)))).slice(0,5).map(s=>JSON.parse(s) as {id:string;kind:'dataset'|'union'|'type'|'value';fallback:string})
      :[];
    return {query,...result,...(nearCandidates.length?{nearCandidates}:{})};
  })};
}

export function renderConcepts(_args:unknown,value:{domain?:string;manualHints?:string[];data:ReturnType<typeof discoverConcepts>;contracts?:Record<string,{dataset?:string;parentType?:string;rowType?:string;symbol?:string;type?:string;typeSymbol?:string;variants?:string[]}>}){
  const lines:string[]=[];
  const contracts=value.contracts??{};
  const queries=value.data.queries;
  const seenUnits=new Set<string>();
  for(const query of queries)for(const unit of (query as any).quantUnits??[] as QuantUnitSummary[]){
    if(seenUnits.has(unit.name))continue;
    seenUnits.add(unit.name);
    const meta=[
      'Quant',
      unit.quantity?'量 `'+unit.quantity+'`':'',
      unit.suffix?'单位 `'+unit.suffix+'`':'',
      unit.convertibleTo.length?'可换算 `'+unit.convertibleTo.join('`、`')+'`':'',
    ].filter(Boolean).join(' · ');
    lines.push('- `'+unit.name+'('+unit.representation+')` · '+meta+'（详情 `dari_kg_info({ids:["'+unit.name+'","help::UNITS"]})`）');
  }
  const unions=new Map(queries.flatMap(query=>query.abstractDatasetUnions.map(union=>[union.id,union] as const)));
  for(const union of unions.values()){
    const summary=union.description?.split(/[。\n]/)[0]??union.names[0];
    const target=union.referenceTarget?' → `'+union.referenceTarget+'`':'';
    lines.push('- `'+(union.all??union.id)+'` · UnionSet · '+summary+target+traitSummary(union));
  }
  if([...unions.values()].some(u=>u.rowType))lines.push('全集查询用 `from(UnionSet as d)`；保留全集按成员或 Trait 分域筛选见 `ops::filter_in!`，按能力收窄成员见 `ops::narrow`。');
  const extensions=new Map(queries.flatMap(query=>query.extensions.map(e=>[e.dataset,e.fields] as const)));
  const hits=new Map<string,Set<string>>();
  const relatedHits=new Map<string,Set<string>>();
  const details=new Set<string>();
  for(const query of queries)for(const item of query.results){
    details.add(item.dataset);
    const dataset=item.entries.map(entry=>contracts[entry.id]?.dataset).find(Boolean)??item.dataset;
    const destination=item.outsideScope?relatedHits:hits;
    const names=destination.get(dataset)??new Set<string>();
    if(extensions.has(item.dataset))names.add('Extension');
    for(const {dimension,variant} of item.classifications){
      const contract=contracts[dimension];
      const symbol=contract?.variants?.find(name=>name.endsWith('::'+variant));
      if(contract?.symbol&&symbol)names.add('`'+contract.symbol+' == '+symbol+'`');
    }
    for(const entry of item.entries){
      const contract=contracts[entry.id];
      if(!contract?.symbol){
        names.add('- '+entry.kind+' '+entry.id+': '+entry.type);
        continue;
      }
      const symbol=contract.rowType?contract.rowType+'::'+contract.symbol:contract.symbol;
      const label=entry.label&&entry.label!==contract.symbol?' '+entry.label.replace(/[\r\n`]/g,' '):'';
      names.add('`'+symbol+'`'+label);
    }
    if(names.size)destination.set(dataset,names);
  }
  for(const [dataset,names] of hits)lines.push('- `'+dataset+'` · '+[...names].join('、'));
  const hadFallback = relatedHits.size > 0;
  // A batched query can discover the same member both directly and as a fallback.
  for(const [dataset,names] of relatedHits){
    for(const name of hits.get(dataset)??[])names.delete(name);
    if(!names.size)relatedHits.delete(dataset);
  }
  if(relatedHits.size){
    lines.push('其他数据集中的指标候选（请核对数据集范围及关联关系）：');
    for(const [dataset,names] of relatedHits)lines.push('- `'+dataset+'` · '+[...names].join('、'));
  }
  for(const id of unique(queries.flatMap(query=>query.datasets))){
    if(details.has(id))continue;
    const contract=contracts[id];
    const type=contract?.parentType?'Subset('+contract.parentType+')':contract?.rowType?'Dataset('+contract.rowType+')':'';
    const fields=extensions.get(id);
    lines.push('- `'+(contract?.dataset??id)+'`'+(type?' · '+type:'')+(fields?' · Extension `'+fields.join('`、`')+'`':''));
  }
  const unmatchedParts:string[]=[];
  for(const q of queries){
    if(q.unmatched.entity.length)unmatchedParts.push('entity: '+q.unmatched.entity.join(', '));
    if(q.unmatched.member.length)unmatchedParts.push('member: '+q.unmatched.member.join(', '));
    if(q.unmatched.value.length)unmatchedParts.push('value: '+q.unmatched.value.join(', '));
  }
  const nearSeen=new Set<string>();
  const nearSymbols:string[]=[];
  for(const q of queries){
    for(const cand of q.nearCandidates??[]){
      const contract=contracts[cand.id];
      const sym=cand.kind==='dataset'?(contract?.dataset??cand.fallback)
        :cand.kind==='type'?(contract?.typeSymbol??contract?.symbol??cand.fallback)
        :cand.kind==='value'?(contract?.symbol??cand.fallback)
        :cand.fallback;
      if(nearSeen.has(sym))continue;
      nearSeen.add(sym);
      nearSymbols.push('`'+sym+'`');
    }
  }
  if(value.manualHints?.length)lines.push('相关语法与组件手册可直接查阅 `dari_kg_info({ids:'+JSON.stringify(value.manualHints)+'})`。');
  const helpDatasetsId=value.domain ? `help::${value.domain}::DATASETS` : undefined;
  if(!lines.length){
    lines.push('未找到匹配项。');
    if(unmatchedParts.length)lines.push('未命中项：'+unmatchedParts.join('；'));
    if(nearSymbols.length)lines.push('相近候选：'+nearSymbols.slice(0,5).join('、'));
    if(helpDatasetsId)lines.push('可用 `dari_kg_info({ids:["'+helpDatasetsId+'"]})` 查看完整目录。');
  }else if(unmatchedParts.length){
    lines.push((hadFallback?'原检索范围内未命中项：':'未命中项：')+unmatchedParts.join('；'));
    if(nearSymbols.length)lines.push('相近候选：'+nearSymbols.slice(0,5).join('、'));
    if(queries.some(query=>query.unmatched.member.length)){
      if(helpDatasetsId)lines.push('可用 `dari_kg_info({ids:["'+helpDatasetsId+'"]})` 核对指标所属数据集。');
    }
  }
  return [{type:'text' as const,text:lines.join('\n')}];
}
