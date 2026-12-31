import {unionMatchLines} from './abstract-dataset-unions.ts';
import {matchCount,referenceLines} from './reference-contracts.ts';
import type {GroupingDimension} from "../../dari-core/src/model.ts";
import {enumHint,memberDirectory,memberRole,type DirectoryMember} from './member-directory.ts';
import {isDeepStrictEqual} from 'node:util';
import type {RenderBlock} from './host.ts';
import type {readPoints} from './point-knowledge.ts';

const scopedFilter = '公共条件用 `filter`。保留全集且仅限制某类成员时，用 `filter_in!(Dataset as x, predicate)` 或 `filter_in!(Trait as x, predicate)`（域内筛选，域外保留，在投影、排名前调用，局部别名 `x` 仅在本次谓词内有效，连续调用时重叠范围的条件叠加，见 `ops::filter_in!`）。需要按能力收窄全集（排除未实现成员）时再使用 `|> narrow(...)`，不要把 `filter_in!` 与 `narrow` 混用。';

// Cardinality belongs to the reached end, including when following a reverse role.
function matchGrain(cardinality?:string) {
  switch(cardinality){
    case 'One': return '恰好匹配一行，不扩行';
    case 'Optional': return '匹配零或一行，不扩行';
    case 'Many0': case 'Many1': return '匹配'+matchCount(cardinality)+'对端，`connect` 每个匹配展开一行';
    default: return '';
  }
}

function dimensionLabel(dimension: GroupingDimension) {
  const prefix=dimension.temporal?'time_dimension ':'dimension ';
  if(dimension.keys.length===1&&dimension.keys[0]===dimension.name)return prefix+dimension.name;
  return prefix+dimension.keys.join(', ')+' (dim: '+dimension.name+')';
}

function publicDeclaration(item:ReturnType<typeof readPoints>['items'][number], heading:string):string[]|undefined {
  const c=item.dari;
  if(!c || c.available===false)return;
  const facts=item.facts;
  const name=heading.split('::').at(-1)!;
  const singleLine=(value:string)=>value.replace(/[\r\n`]/g,' ').trim();
  const lines:string[]=[];
  if(item.kind==='Dataset')return lines;
  if(item.kind==='Dimension'||item.kind==='Measure'){
    const role=memberRole({kind:item.kind==='Measure'?'measure':'dimension',observation:c.observation});
    lines.push('# '+role+' '+name+': '+c.type);
    if(c.latest)lines.push('# 分组后用 latest(k.'+name+') 取最新采样值，保留空值。见 ops::latest。');
    const values=enumHint(c);
    if(values)lines.push('# '+singleLine(values));
    const metricName=typeof facts.metric==='string'&&facts.metric?facts.metric:c.measure?.metric;
    const quantName=c.measure?.quant??(typeof facts.quant==='string'&&facts.quant?facts.quant:typeof facts.unit==='string'&&facts.unit?facts.unit:undefined);
    if(metricName){
      lines.push('# metric = '+singleLine(metricName)+(quantName?', quant = '+singleLine(quantName):''));
    }
    if(Array.isArray(c.convertTargets)&&c.convertTargets.length)lines.push('# 可换算单位 convert!(..., Target): '+c.convertTargets.map(singleLine).join(', '));
    for(const dimension of c.dimensions??[])lines.push('# '+dimensionLabel(dimension));
    if(!c.dimensions?.length && (c.capabilities?.groupable??facts.groupable))lines.push('# dimension '+name+' ['+name+']');
    if(item.kind==='Dimension'){
      const capabilities=c.capabilities;
      for(const key of ['projectable','filterable']){
        if((capabilities?(key==='filterable'?capabilities.filters.length>0:capabilities[key]):facts[key])===true)lines.push('# @'+key);
      }
      const ops=capabilities?.filters??facts.ops??facts.filters;
      if(Array.isArray(ops)&&ops.length){
        lines.push('# filters = '+ops.map(String).map(singleLine).join(', '));
        if(ops.length===1&&ops[0]==='Eq')
          lines.push('# 过滤限制：仅声明 Eq 精确匹配，明确禁止未声明的 Contains 或范围比较');
      }
      const groupable=capabilities?.groupable??facts.groupable;
      if(groupable===false)lines.push('# 明确禁止：未声明 group_by 授权');
      const orderable=capabilities?.orderable??facts.orderable;
      if(orderable===false)lines.push('# 明确禁止：未声明 order_by 授权');
      if((typeof c.type==='string'&&c.type.startsWith('Option('))||facts.nullable===true)
        lines.push('# 需条件证明：可空字段，过滤/否定比较须注意三值逻辑，分组请显式选择 deny_none/allow_none');
    }
    if(item.origin?.length)lines.push('# @origin('+item.origin.map((source:{symbol:string})=>singleLine(source.symbol)).join(', ')+')');
    if(c.capabilities?.orderable)lines.push('# @orderable');
    if(item.kind==='Measure'&&facts.computed){
      const {op,left,right}=facts.computed;
      const operator=op==='Add'?'+':op==='Sub'?'-':undefined;
      if(operator&&typeof left==='string'&&typeof right==='string')
        lines.push('# 计算口径 '+singleLine(left)+' '+operator+' '+singleLine(right));
      return lines;
    }
    if(item.kind==='Measure'&&Array.isArray(facts.allowed_reductions)){
      const verbMap:Record<string,string>={Mean:'avg',Sum:'sum',Min:'min',Max:'max',Count:'count',CountDistinct:'count_distinct',Latest:'latest'};
      const formatted=facts.allowed_reductions.map((r:unknown)=>{const s=String(r);return verbMap[s]??s.toLowerCase();});
      const stateNote=facts.allow_state==='forbidden'?'（显式禁止）':facts.allow_state==='undeclared'?'（未声明授权）':facts.allow_state==='explicit'?'（显式声明）':'';
      lines.push('# 声明允许归约 = '+(formatted.length?formatted.join(', '):'无')+stateNote);
      if(!facts.allowed_reductions.includes('Sum'))lines.push('# 明确禁止：未声明 sum 归约（不提供 sum）');
      lines.push('# 需条件证明：当前分组和连接仍须保留合法观测贡献');
      if(Array.isArray(facts.additive_axes)&&facts.additive_axes.length){
        lines.push('# 可加轴 = '+facts.additive_axes.map(String).map(singleLine).join(', ')+'（可加轴只描述哪一维可以相加，不能单凭此项推荐 sum，须同时核对声明允许归约）');
      }
    }else{
      for(const key of ['aggregate','statistic']){
        if(typeof facts[key]==='string')lines.push('# '+key+' = '+singleLine(facts[key]));
      }
    }
  }else if(item.kind==='Type'&&c.cast){
    for(const dimension of c.cast.dimensions)lines.push('attribute '+dimension.name+': '+dimension.type_name);
    for(const measure of c.cast.measures)lines.push('measure '+measure.name+': '+measure.type_name);
    if(c.memberList){
      lines.push('AbstractDataset `'+c.type+'`');
      if(c.memberList.identityKeys?.length)lines.push('完整身份 `'+c.memberList.identityKeys.join(' + ')+'`，每个身份一行。');
      lines.push('全量成员清单 `'+c.memberList.symbol+'`');
      lines.push('全量查询 `from('+c.memberList.symbol+' as d)`');
      lines.push('成员 '+c.memberList.members.map((member:string)=>'`'+member+'`').join('、'));
      const extra=c.cast.sources.filter((symbol:string)=>!c.memberList.members.includes(symbol));
      if(extra.length)lines.push('另可显式选择的实现 '+extra.map((id:string)=>'`'+id+'`').join('、'));
      for(const scope of c.memberList.scopes??[])lines.push('指定范围 `'+scope+'`');
      if(c.memberList.traits?.length)lines.push('可组合的能力 '+c.memberList.traits.map((name:string)=>'`'+name+'`').join('、')+'；需要额外能力时按需收窄 `from('+c.memberList.symbol+' as d) |> narrow('+c.type+' + Trait)`（会排除未实现成员）');
      lines.push(scopedFilter);
      lines.push('公共关系覆盖见 `'+c.memberList.symbol+'`');
    }
  }else if(item.kind==='Type'&&c.variants?.length){
    const labels=new Map<string,string>();
    if(Array.isArray(facts.variants))for(const variant of facts.variants){
      const label=variant.names?.find((value:unknown)=>typeof value==='string'&&value!==variant.name);
      if(typeof variant.name==='string'&&label)labels.set(variant.name,singleLine(label));
    }
    for(const [variant,label] of Object.entries(c.variantLabels??{})){
      if(typeof label==='string'&&label)labels.set(variant,singleLine(label));
    }
    if(Object.keys(c.variantLabels??{}).length)lines.push('# 枚举注释为默认展示名');
    lines.push('type '+name+' = enum {');
    for(const symbol of c.variants){
      const variant=symbol.split('::').at(-1)!;
      lines.push('    '+variant+','+(labels.get(variant)?' # '+labels.get(variant):''));
    }
    lines.push('};');
  }else if(item.kind==='Type'){
    const representation=c.representation??(typeof facts.representation==='string'?facts.representation.replace(/^types\//,'').replace(/^Newtype\(([^()]+)\)$/,'$1'):undefined);
    if(representation&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(representation)){
      lines.push('type '+name+' = struct('+representation+');');
    }else lines.push('# Value type '+name);
    const unit=(typeof facts.unit==='string'?facts.unit:facts.unit?.symbol)??c.presentation?.suffix;
    if(typeof unit==='string'&&unit)lines.push('# unit = '+singleLine(unit));
    if(typeof c.conversionUnit?.quantity==='string'&&c.conversionUnit.quantity)lines.push('# quantity = '+singleLine(c.conversionUnit.quantity));
    if(Array.isArray(c.convertTargets)&&c.convertTargets.length)lines.push('# 可换算单位 convert!(..., Target): '+c.convertTargets.map(singleLine).join(', '));
  }else if(item.kind==='Value'){
    lines.push('# '+name+': '+c.type);
  }else return;
  if(c.calculations?.length)lines.push('# 类型计算能力 '+c.calculations.map(singleLine).join(', '));
  if(item.kind==='Dimension'&&Array.isArray(facts.canonical_order)&&facts.canonical_order.length){
    lines.push('# 支持按模型定义的顺序排序');
  }
  return lines;
}

/** Preserve exact definitions, presenting only nonredundant public metadata. */
export function renderInfo(args:unknown,value:{detail?:'brief'|'full';data:ReturnType<typeof readPoints> & {manuals?: {id:string; title:string; body:string}[]}}):RenderBlock[]{
  const detail=((args&&typeof args==='object'&&'detail' in args?(args as {detail?:unknown}).detail:value.detail)==='brief')?'brief':'full';
  const sections:string[]=[];
  const datasets = new Map(value.data.items
    .filter(item => item.kind === 'Dataset' && item.dari?.dataset && item.dari.available !== false)
    .map(item => [item.id, item]));
  const addManual = (manual: {id:string; title:string; body:string}) =>
    sections.push(`## ${manual.title}

\`${manual.id}\`

${manual.body}`);
  const literal=(v:unknown)=>JSON.stringify(v);
  for(const item of value.data.items){
    const c=item.dari;
    const heading=(item.kind==='Dataset'?c?.dataset:undefined)??item.requestedSymbol??(c?.dataset&&c?.symbol?(c.rowType??c.dataset)+'::'+c.symbol:c?.symbol??c?.typeSymbol??c?.dataset??item.id);
    if(item.kind==='UnionTrait'){
      const traits:{symbol:string;rowTypes:string[]}[]=item.facts.traits;
      sections.push([`## ${heading} · Trait`,
        '类型约束 '+traits.flatMap(({symbol,rowTypes})=>rowTypes.map(type=>'`'+type+' + '+symbol+'`')).join('、'),
        '实现成员 '+(item.facts.datasetSymbols??item.facts.datasets).map((id:string)=>'`'+id+'`').join('、'),
        '分域筛选 '+traits.map(({symbol})=>'`filter_in!('+symbol+' as x, predicate)`').join('、'),
        scopedFilter,
        '逐行投影 `count(d.'+item.facts.member+')`，无关联项时返回 0。',
        ...traits.map(({symbol,rowTypes})=>rowTypes.length
          ? '按能力收窄 `|> narrow('+rowTypes[0]+' + '+symbol+')`（会排除未实现该能力的成员）。'
          : '按能力收窄 `|> narrow('+symbol+')`（会排除未实现该能力的成员）。')].join('\n'));
      continue;
    }
    if(item.kind==='UnionSet'||item.kind==='UnionSetRelation'){
      const relations=(item.facts.relations??[]).flatMap((relation:{
        symbol:string;fromRole?:string;toRole?:string;cardinality?:{from?:string;to?:string};peer:string;peerSymbol?:string;description?:string;coverage:{dataset:string;symbol?:string;status:string}[]
      })=>{
        const labels:Record<string,string>={mapped:'已建模',absent:'明确无此关系',unmodeled:'尚未建模'};
        const nav=relation.fromRole?`\`d->${relation.fromRole}\`（\`${relation.symbol}\`）`:`\`${relation.symbol}\``;
        const grain=relation.fromRole?matchGrain(relation.cardinality?.to):'';
        return ['- '+nav+' → `'+(relation.peerSymbol??relation.peer)+'`'+(grain?'，'+grain+'。':'')+(relation.description?' '+relation.description:''),
          ...Object.entries(labels).flatMap(([status,label])=>{
            const members=relation.coverage.filter(member=>member.status===status);
            if(!members.length)return [];
            const scope=members.length===relation.coverage.length?'全部成员':members.map(member=>'`'+(member.symbol??member.dataset)+'`').join('、');
            return ['  - '+label+' '+scope];
          })];
      });
      if(item.kind==='UnionSetRelation'){
        const relation=item.facts.relations[0];
        const endpoint=relation.peerSymbol??relation.peer;
        const fwdNav=relation.fromRole&&`d->${relation.fromRole}`;
        const revNav=relation.toRole&&`peer->${relation.toRole}`;
        const reverseGrain=matchGrain(relation.cardinality?.from);
        sections.push([`## ${heading}`,'',
          ...(fwdNav?['从 `'+item.facts.source+'` 沿 `'+fwdNav+'` 导航至 `'+endpoint+'`（展开明细时须按总体口径显式选择 `connect(allow_none('+fwdNav+') as target)` 保留无匹配主体或 `connect(deny_none('+fwdNav+') as target)` 仅保留有匹配主体）。',
            '`filter(exists('+fwdNav+' as target, target.字段 == ...))` 只筛选集合行，不展开。']:[]),
          ...(revNav?['从 `'+endpoint+'` 反向沿 `'+revNav+'` 导航至 `'+(item.facts.defaultScope??item.facts.source)+'`'+(reverseGrain?'，'+reverseGrain:'')+'（展开明细时按总体口径显式选择 `allow_none` 或 `deny_none`）。']:[]),
          ...relations].join('\n'));
        continue;
      }
      const constantsByMember:[string,string][][]=item.facts.datasets.map((id:string)=>item.facts.constants?.[id]??[]);
      const attributes:Record<string,string[]>=item.facts.attributeSymbols??item.facts.attributes??{};
      const common=Object.keys(attributes).filter(name=>attributes[name].length===item.facts.datasets.length);
      const coverage=['成员数据集 '+constantsByMember.length+' 个'];
      for(const [name] of constantsByMember[0]??[]){
        const values=constantsByMember.map(fields=>fields.find(([field])=>field===name)?.[1]);
        if(values.every(value=>value!==undefined))coverage.push('`'+name+'` 有 '+new Set(values).size+' 个不同的成员常量值');
      }
      const unionFields=(item.dari?.unionFields??[]) as {name:string;kind:string;type:string;variantLabels?:Record<string,string>}[];
      const fieldNames=new Set(unionFields.map(f=>f.name));
      const allCovered=unionFields.length>0&&common.every(name=>fieldNames.has(name));
      const unionFieldLines=unionFields.length?['### 公共字段',...unionFields.map(f=>{
        const labels=f.variantLabels&&Object.keys(f.variantLabels).length
          ?' · 取值 '+Object.entries(f.variantLabels).map(([k,v])=>`${k}(${v})`).join(' / ')
          :'';
        return `- \`${f.name}\`: \`${f.type}\`${labels}`;
      })]:[];
      sections.push([`## ${heading} · UnionSet`,'',
        ...(item.facts.rowType?['`'+heading+' : UnionSet('+item.facts.rowType+')`','']:[]),
        ...(item.facts.rowType && (item.facts.all || item.facts.attributes)
          ? ['全量查询 `from('+(item.facts.all??heading)+' as d)`。需要额外能力时再接 `|> narrow('+item.facts.rowType+' + Trait)`（会排除未实现成员）；保留全集仅限某类成员时使用 `filter_in!`。', scopedFilter]
          : ['使用成员数据集构造查询。']),
        ...(item.facts.description?[item.facts.description]:[]),
        ...(item.facts.otherScopes??[]).map((scope:{id:string;description:string})=>'同类型其他范围 `'+scope.id+'` '+scope.description),
        ...(item.facts.referenceKeys?.length&&!item.facts.matches?.length?['所属对象引用 `'+item.facts.referenceKeys.join(' + ')+'`，同一对象可对应多行。']:[]),
        ...(item.facts.subjectAttributes?.length?['`group_by(node)` 按主体分组后可直接投影 `'+item.facts.subjectAttributes.join('`、`')+'`。']:[]),
        ...(item.facts.subjectKeys?.length?['`top_per(node, …)` 按采样主体 `'+item.facts.subjectKeys.join(' + ')+'` 分区。']:[]),
        ...(item.facts.identityKeys?.length?['`group_by(node)` 按完整身份 `'+item.facts.identityKeys.join(' + ')+'` 归并。']:[]),
        ...(item.facts.traits??[]).map((t:{symbol:string;member:string;datasets:string[];datasetSymbols?:string[]})=>
          '`+ '+t.symbol+'` 支持 `count(d.'+t.member+')`，当前范围选中 '+
            (t.datasetSymbols??t.datasets).map(id=>'`'+id+'`').join('、')),
        ...unionMatchLines(item.facts.matches??[],id=>id),
        ...unionFieldLines,
        '### 成员覆盖',coverage.join('，'),
        ...item.facts.datasets.map((id:string,index:number)=>{
          const symbol=item.facts.datasetSymbols?.[index]??id;
          const constants=(item.facts.constants?.[id]??[]) as [string,string][];
          return '- `'+symbol+'`'+(constants.length?' · '+constants.map(([name,value])=>'`'+name+' = '+value+'`').join('、'):'');
        }),
        ...(common.length&&!allCovered?['全部成员共有 `'+common.join('`、`')+'`']:[]),
        ...Object.entries(attributes).filter(([name])=>!common.includes(name)).map(([name,members])=>
          '- `'+name+'` · '+members.map(id=>'`'+id+'`').join('、')),
        ...(relations.length?['','### 关系',...relations]:[])].join('\n'));
      continue;
    }
    if(item.kind==='Relation'&&c?.symbol&&c.from&&c.to){
      const paths: [string,string][]=item.facts.paths??[];
      const direction=(label:string,from:string,to:string,alias:string,role:string|undefined,cardinality:string)=>{
        const grain=matchGrain(cardinality);
        return '- '+label+' `'+from+'` → `'+to+'`'+(role?' 用 `'+alias+'->'+role+'`':'')+(grain?'，'+grain:'');
      };
      const kindLines:string[]=[];
      if(item.facts.relation_kind==='priority')
        kindLines.push('- 关系形态：优先级链（priority），按模型声明顺序优先匹配首个命中分支。');
      else if(item.facts.relation_kind==='disj')
        kindLines.push('- 关系形态：析取多条件（disj），多条连接条件平权并列，无先后顺序（可能产生多重匹配）。');
      if(item.facts.has_guard===true)
        kindLines.push('- 模型守卫：含限定条件（guard），仅满足守卫的关联行参与连接。');
      sections.push([`## ${c.symbol}`,'',...(item.doc?.trim()?[item.doc.trim(),'']:[]),
        direction('正向',c.from,c.to,'a',c.fromRole,c.toCardinality),
        direction('反向',c.to,c.from,'b',c.toRole,c.fromCardinality),
        ...kindLines,
        ...(paths.length?[
          ...(c.fromRole?['`filter(exists(source->'+c.fromRole+' as target, ...))` 只筛选来源行，不展开。']:[]),
          ...paths.map(([a,b])=>'- `'+a+'` → `'+b+'`')
        ]:[])].join("\n"));
      continue;
    }
    const declaration=publicDeclaration(item,heading);
    if(declaration){
      const facts=item.facts;
      const description=item.doc?.trim()||facts.description||facts.doc;
      const label=description||item.names?.[0]||(item.kind==='Dataset'?'可查询数据集。':undefined);
      const details:string[]=[];
      for(const source of c.sources??[]){
        const value=source.absent?'None':source.constant??source.member??'模型派生';
        details.push('- `'+source.dataset+'` → `'+value+'`');
      }
      for(const entry of c.normalization??[]){
        details.push('- `'+entry.member+'` 已归一化 '+entry.count+' 个来源值，枚举比较覆盖全部已声明别名。');
      }
      for(const mapping of c.mappings??[]){
        details.push('- 对应 `'+mapping.member+'` 的 `'+mapping.value+'`');
      }
      let directory:string[]=[];
      for(const ref of item.references??[]){
        if(item.kind==='Dataset'||[ref.member,ref.discriminator,ref.resolved].includes(c.symbol))
          details.push(...referenceLines(ref));
      }
      if(facts.inheritedFrom)details.push('继承自 `'+facts.inheritedFrom+'`。');
      if(item.kind==='Dataset'){
        const parent=facts.virtualSubDataset;
        const datasetType=parent?.rowType?'Subset('+parent.rowType+')':c.rowType?'Dataset('+c.rowType+')':undefined;
        if(datasetType)details.push('`'+c.dataset+' : '+datasetType+'`');
        const predicateText=({member,equals}:{member:string;equals:string})=>'`'+member+' == '+equals+'`';
        if(parent)details.push('- Subset 的父数据集为 `'+(parent.parentSymbol??parent.parent)+'`，筛选条件为 '+predicateText(parent.predicate));
        const children: {dataset:string;datasetSymbol?:string;predicate:{member:string;equals:string}}[]=facts.virtualSubDatasets??[];
        if(children.length>1){
          const disjoint=children.every(child=>child.predicate.member===children[0].predicate.member)&&
            new Set(children.map(child=>child.predicate.equals)).size===children.length;
          details.push('- 子集覆盖关系'+(disjoint?'为互斥，':'未证明互斥，')+'未证明穷尽父集。完整范围用 `'+c.dataset+'`。');
        }
        for(const child of children){
          const subset=datasets.get(child.dataset)?.facts.virtualSubDataset;
          const predicateShown=subset?.parent===item.id && isDeepStrictEqual(subset.predicate,child.predicate);
          details.push('- Subset 子集 `'+(child.datasetSymbol??child.dataset)+'`'+
            (predicateShown?'':'，筛选条件为 '+predicateText(child.predicate)));
        }
        if(facts.abstractDatasets?.length)details.push('- 所属抽象类型 '+facts.abstractDatasets.map((id:string)=>'`'+id+'`').join('、'));
        if(facts.implements?.length)details.push('- 实现 Trait '+facts.implements.map((id:string)=>'`'+id+'`').join('、'));
        if(facts.extension)details.push('- Extension 按完整身份一对一补充 '+facts.extension.fields.map((name:string)=>'`'+name+'`').join('、')+'（从 `'+c.dataset+'` 读取，父集不自动获得这些字段）');
        if(facts.abstractDatasetUnions?.length)
          details.push('- 所属 UnionSet '+facts.abstractDatasetUnions.map((id:string)=>'`'+id+'`').join('、'));
        if(facts.kind==='Event')details.push('每行是一条事件记录。');
        const grainKeys:readonly string[] = c.grainKeys??[];
        const identityKeys:readonly string[] = c.identityKeys??[];
        const keyList=(keys:readonly string[])=>keys.map(key=>'`'+key+'`').join(' + ');
        if(grainKeys.length&&identityKeys.length&&!isDeepStrictEqual(grainKeys,identityKeys)){
          details.push('源记录唯一键（grain）为 '+keyList(grainKeys)+'，主体身份键（subject）为 '+keyList(identityKeys)+'（按节点身份分组 `group_by(node)` 使用 '+keyList(identityKeys)+'；同主体可能有多条源记录，聚合前须区分主体口径与源行口径）。');
        }else{
          if(grainKeys.length)details.push('源记录唯一键为 '+keyList(grainKeys)+'。');
          if(identityKeys.length)details.push('按节点身份分组 `group_by(node)` 使用'+
            (isDeepStrictEqual(grainKeys,identityKeys)?'源记录唯一键':keyList(identityKeys))+'。');
        }
        if(facts.clock&&facts.kind==='Event')details.push('时间口径为事件发生时间。');
        const members:DirectoryMember[]=c.members??[];
        const bySymbol=new Map(members.map(m=>[m.symbol,m]));
        // Keep the directory complete. Only the first occurrence of an enum needs its value list.
        const shownEnums=new Set<string>();
        function enumDetails(member:DirectoryMember){
          if(!member.variants?.length)return;
          const type=member.type.replace(/^Option\((.+)\)$/,'$1');
          const key=JSON.stringify([type,member.variants,member.variantLabels]);
          if(shownEnums.has(key))return;
          shownEnums.add(key);
          return enumHint(member)??member.variants.length+' 个取值，完整清单见 `'+type+'` 的 info';
        }
        const dimensions:readonly GroupingDimension[] = c.dimensions??[];
        if(detail!=='brief'){
          if(dimensions.some(d=>d.temporal))details.push('时间粒度与周期位置见 `ops::time_bucket`。');
          if(dimensions.length){
            details.push('', '### 分组维度', '');
            for(const dimension of dimensions){
              const [identity,domain]=[dimension.lookup_identity,dimension.lookup_domain];
              // A dimension name can denote a classification over a differently typed raw key.
              const field=dimension.keys.length===1?bySymbol.get(dimension.keys[0]):undefined;
              const values=field&&enumDetails(field);
              const policy=dimension.keys.length>1&&dimension.nullable_keys.length
                ? '，`group_by(deny_none({'+dimension.keys.map(key=>key+': node.'+key).join(', ')+'}))` 排空，保留空组换用 `allow_none`'
                :field?' · `'+field.type+'`'+(values?' · '+values:''):dimension.nullable_keys.length?'，可空':'';
              details.push('- `'+dimensionLabel(dimension)+'`'+policy+
                (dimension.description?'。'+dimension.description:'')+
                (identity&&domain?' 排除空值并保留完整键后，可用 `lookup_identity(rows.'+identity+', rows.'+domain+', "label")` 补实体名称。':''));
            }
          }
        }

        const parentCard=parent&&datasets.get(parent.parent);
        const parentMembers: DirectoryMember[] = parentCard?.dari.members??[];
        const parentBySymbol=new Map(parentMembers.map(member=>[member.symbol,member]));
        const differences=members.filter(member=>!isDeepStrictEqual(parentBySymbol.get(member.symbol),member));
        const sharedCount=members.length-differences.length;
        if(sharedCount){
          const memberSymbols=new Set(members.map(member=>member.symbol));
          const absent=parentMembers.filter(member=>!memberSymbols.has(member.symbol)).map(member=>'`'+member.symbol+'`');
          details.push('- '+sharedCount+' 个同名同契约成员见父数据集 `'+parentCard.dari.dataset+'`，引用时使用当前数据集的行类型。');
          if(absent.length)details.push('- 父数据集独有成员 '+absent.join('、'));
        }
        for(const alignment of c.alignments??[]){
          const mappings=alignment.fields.map(([target,source]:[string,string])=>'`'+source+'` → `'+target+'`');
          details.push('- 本集字段 → `'+alignment.target+'` 联合字段　'+mappings.join('、'));
        }
        const incoming:{symbol:string;source:string;description?:string}[]=facts.incomingUnionRelations??[];
        const paths:{symbol:string;fromRole?:string;to:string;toSymbol?:string;description?:string}[]=facts.relationPaths??[];
        const navs:{role:string;peer:string;cardinality:string;relation:string;coverage?:{absent:string[];unmodeled:string[]}}[]=c.navigations??[];
        if(navs.length||paths.length||incoming.length){
          details.push('', '### 关系导航', '');
          if(navs.some(n=>n.cardinality==='Optional'||n.cardinality==='Many0'))
            details.push('处理未匹配行时，`connect` 需显式 `deny_none`/`allow_none`，分别丢弃或保留来源行。');
          if(navs.some(n=>n.cardinality==='Many0'||n.cardinality==='Many1'))
            details.push('只筛选来源行用 `filter(exists(...))`，不展开。展开后 `count()` 统计结果行。');
          const lines=new Set<string>();
          for(const nav of navs){
            const edge=incoming.find(e=>e.symbol===nav.relation&&e.source===nav.peer);
            const path=paths.find(p=>p.symbol===nav.relation&&p.fromRole===nav.role);
            const relation=c.relations?.find((r:{symbol:string})=>r.symbol===nav.relation);
            const forward=path||relation?.fromRole===nav.role;
            const reverse=edge||relation?.toRole===nav.role;
            const direction=!!forward===!!reverse?'':forward?'正向':'反向';
            const hints=[direction,matchGrain(nav.cardinality),(path?'组合路径 ':'')+'`'+nav.relation+'`'];
            if(nav.coverage?.absent.length)hints.push('无此关系：'+nav.coverage.absent.map(s=>'`'+s+'`').join('、'));
            if(nav.coverage?.unmodeled.length)hints.push('未建模：'+nav.coverage.unmodeled.map(s=>'`'+s+'`').join('、'));
            lines.add('- `node->'+nav.role+'` → `'+nav.peer+'`（'+hints.filter(Boolean).join('，')+'）'+(edge?.description??path?.description??''));
          }
          for(const edge of incoming)if(!navs.some(n=>n.relation===edge.symbol&&n.peer===edge.source))
            lines.add('- `'+edge.source+'` → `'+edge.symbol+'` → 当前数据集。'+(edge.description??''));
          for(const path of paths)if(!navs.some(n=>n.relation===path.symbol&&n.role===path.fromRole)){
            const target=datasets.get('datasets/'+path.to)?.dari?.dataset??path.toSymbol??path.to;
            lines.add('- '+(path.fromRole?'`node->'+path.fromRole+'` → ':'')+'`'+target+'`（组合路径 `'+path.symbol+'`）'+(path.description??''));
          }
          details.push(...lines);
        }
        if(c.evidenceTargets?.length){
          details.push('', '### 行证据与引用桥接（仅跨 project 阶段继续导航时使用；常规关联请直接用上方关系导航）', '');
          for(const target of c.evidenceTargets as {member:string;role:string;nullable:boolean;targets:string[]}[]){
            const nullHint=target.nullable?'，可空，投影时须用 `deny_none`':'';
            details.push('- `'+target.member+'`（'+target.role+nullHint+'）→ 指向 '+target.targets.map(t=>'`'+t+'`').join('、')+'，投影后可沿 `$->role` 继续导航目标关系（不能直接读取目标字段）');
          }
        }
        if(c.directRelations?.length){
          details.push('', '### 子集直接关系', '');
          for(const r of c.directRelations)
            details.push('- `'+r.symbol+'` · `'+r.from+'` ('+r.fromCardinality+') → `'+r.to+'` ('+r.toCardinality+')');
        }
        if(c.inheritedRelations?.length){
          details.push('', '### 继承的关系', '');
          for(const relation of c.inheritedRelations)
            details.push('- `'+relation.symbol+'` · `'+relation.from+'` → `'+relation.to+'`');
        }
        if(detail==='brief'){
          const dimCount=members.filter(m=>m.kind==='dimension').length;
          const measureCount=members.filter(m=>m.kind==='measure').length;
          details.push('- 成员概览：共 '+dimCount+' 个维度、'+measureCount+' 个指标、'+navs.length+' 条导航；完整成员清单与精确能力请调用 `dari_kg_info({ids:["'+c.dataset+'"], detail:"full"})` 或点读具体成员。');
          directory=[];
        }else{
          const entries=differences.map(member=>{
            if(!member.variants?.length)return member;
            const values=enumDetails(member);
            if(!values)return {...member,variants:undefined};
            if(enumHint(member))return member;
            return {...member,badges:[...member.badges??[],values]};
          });
          const example=members.find(m=>m.variants?.length)?.variants?.[0];
          const notes=example?['枚举常量写作 `类型::取值`，例如 `'+example+'`。']:[];
          directory=memberDirectory(c.rowType??c.dataset,entries,3,false,notes);
        }
      }
      if(item.kind==='Measure'&&Array.isArray(facts.same_metric_providers)&&facts.same_metric_providers.length){
        const metricLabel=typeof facts.metric==='string'?facts.metric:(c.measure?.metric??'');
        const list=facts.same_metric_providers.map((p:{dataset:string;symbol?:string;measure:string})=>'`'+(p.symbol??p.dataset)+'::'+p.measure+'`').join('、');
        details.push('同指标 `'+metricLabel+'` 其他提供方：'+list+'（同指标不等于同一统计口径，选字段前请确认口径与数据集范围）。');
      }
      if(item.kind==='Value'){
        const owning=typeof c.type==='string'?c.type.replace(/^Option\((.+)\)$/,'$1'):facts.owning_type;
        if(owning)details.push('所属域 `'+owning+'`。');
        if(Array.isArray(facts.used_in)&&facts.used_in.length){
          const used=facts.used_in.map((u:{dataset:string;symbol?:string;dimension:string;nullable?:boolean})=>'`'+(u.symbol??u.dataset)+'.'+u.dimension+'`'+(u.nullable?'（可空）':'')).join('、');
          details.push('使用位置：'+used+'。');
        }
        if(Array.isArray(facts.related_subsets)&&facts.related_subsets.length){
          const subs=facts.related_subsets.map((s:{dataset:string;symbol?:string})=>'`'+(s.symbol??s.dataset)+'`').join('、');
          details.push('相关子集：'+subs+'。');
        }
        details.push('枚举比较写作 `field == '+heading+'`；比较产生可空条件时须明确缺失值是否入选。');
      }
      if(item.kind==='Measure' && facts.sampling && facts.aggregate==='Avg' && item.origin?.length===1 && item.origin[0].kind==='dimension'){
        details.push('按实际采样时刻绘图时，投影逐点观测成员 `'+item.origin[0].symbol+'` 与采样时间。');
      }
      if(item.kind==='Measure'&&!description&&!facts.computed&&facts.aggregate==='Count'){
        const predicate=facts.predicate;
        if(!predicate)details.push('统计查询范围内的记录数。');
        else details.push('统计符合模型预设条件的记录数。');
      }
      if(item.kind==='Type'&&c.representation&&c.typeSymbol){
        const hint=c.representation==='Float'?'（整数请写成 `100.0` 等浮点字面量）':'';
        details.push('底层类型 `'+c.representation+'`。用 `'+c.typeSymbol+'(value)` 构造常量，value 须为该类型的值'+hint+'。');
      }
      const body=item.kind==='Type'&&declaration.some(line=>line.startsWith('type '))
        ?['```telora',...declaration,'```']
        :declaration.map(line=>'- '+line.replace(/^# /,''));
      sections.push([`## ${heading}`,...(label?['',String(label)]:[]),...(details.length?['',...details]:[]),
        ...(body.length?['',...body]:[]),
        ...(directory.length?['',...directory]:[])].join('\n'));
      continue;
    }
    const lines=[`## ${heading}`,'',`- kind: ${item.kind}`];
    const query=['dataset','entity','relation','field','dimension','measure','role'].filter(k=>Object.hasOwn(item,k));
    if(query.length)lines.push('- query: '+query.map(k=>`${k}=${literal(item[k])}`).join(', '));
    if(item.names?.length)lines.push('- names: '+literal(item.names));
    if(item.doc?.trim())lines.push('',item.doc);
    const facts={...item.facts};
    if(c && c.available!==false){
      for(const key of ['wire','wires','canonical_values','canonical_aliases'])delete facts[key];
      if(c?.type)delete facts.type;
      if(c?.variants?.length&&item.kind==='Type'){
        for(const key of ['variants','representation','arguments','field_types'])delete facts[key];
      }
    }
    // Suppress aliases only when the complete values agree; conflicts remain visible.
    for(const [alias,primary] of [['filters','ops'],['order','canonical_order']])
      if(Object.hasOwn(facts,alias)&&Object.hasOwn(facts,primary)&&isDeepStrictEqual(facts[alias],facts[primary]))delete facts[alias];
    for(const [key,v] of Object.entries(facts)){
      if(v===null||v===undefined||((key==='doc'||key==='description')&&v===''))continue;
      // Nested nulls, empty containers and literal values may affect expressions.
      if(typeof v==='object'&&!Array.isArray(v)||Array.isArray(v)&&v.some(x=>x!==null&&typeof x==='object')){
        const json=JSON.stringify(v),fence='`'.repeat(Math.max(3,...[...json.matchAll(/`+/g)].map(m=>m[0].length+1)));
        lines.push('',`### ${key}`,'',fence+'json',json,fence);
      }else lines.push(`- ${key}: ${literal(v)}`);
    }
    if(item.dari){
      lines.push('', '### .dari', '');

      if(c.available===false)lines.push('此知识点没有公开的 .dari 源码契约');
      else {
        if(c.dataset)lines.push('- dataset: `'+c.dataset+'`');
        if(c.symbol)lines.push('- symbol: `'+c.symbol+'`');
        if(c.type)lines.push('- type: `'+c.type+'`');
        for(const d of c.datasets??[])lines.push('- dataset: `'+d.symbol+'`');
        for(const m of c.members??[])lines.push('- '+m.kind+' `'+m.symbol+'`: `'+m.type+'`');
        for(const r of c.relations??(c.kind==='relation'?[c]:[]))lines.push('- relation `'+r.symbol+'`: '+r.from+' ('+r.fromCardinality+') → '+r.to+' ('+r.toCardinality+')');
      }
    }
    sections.push(lines.join('\n'));
  }
  for(const manual of value.data.manuals??[])addManual(manual);
  for(const error of value.data.errors??[])sections.push(`## ${error.id}\n\n读取失败：${error.error}`);
  return [{type:'text',text:sections.join('\n\n')}];
}
