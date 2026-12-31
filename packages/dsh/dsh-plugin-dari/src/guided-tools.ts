import {encodePart,semanticId,infoContracts} from '@local/dari-model';
import {ENABLE_KNOWLEDGE_SEARCH} from '@local/dari-model';
import {datasetCatalog,unitCatalog,typeCatalog,relationCatalog,discoverConcepts,renderConcepts} from '@local/dari-model';
import {lexicalQuery,matchLexical} from '@local/dari-model';
import {renderInfo} from '@local/dari-model';
import {renderSearch,renderRoutes} from '@local/dari-model';
import {searchPoints,routesByDatasetSymbol,isRouteInputError} from '@local/dari-model';
import { readPoints } from '@local/dari-model';
import { isRecord, type ToolDefinition, type ToolExec, type ModelToolCall } from '@local/dari-model';
import type { Knowledge } from '@local/dari-model';
import {canonicalManualId, isManualId, type Manual} from './help-files.ts';
import { OBJECT_OUTPUT } from '@local/dari-model';

type InfoContracts = (points:any[],exec:ToolExec,call?:ModelToolCall)=>Promise<Record<string,unknown>>;

/** Agent surface: fixed knowledge queries and built-in technical manuals. */
export function guidedTools(definitions: ToolDefinition[], knowledge: Knowledge, manuals: ReadonlyMap<string, Manual>, requestContracts?: InfoContracts): ToolDefinition[] {
  const check = (args: unknown, allowed: string[]): Record<string, unknown> => {
    if (!isRecord(args) || Object.keys(args).some(k => !allowed.includes(k))) throw new Error('Use only the declared tool parameters: ' + allowed.join(', '));
    return args;
  };
  const contractsFor = (tool:string,args:unknown,exec:ToolExec) => requestContracts
    ? (points:any[]) => requestContracts(points,exec,{tool,args,callId:exec.callId,sessionId:exec.agent?.session?.id})
    : undefined;
  const contractsForIndex = (index:Awaited<ReturnType<Knowledge['ensureIndex']>>,tool:string,args:unknown,exec:ToolExec) => index.contractModel
    ? async (points:any[]) => infoContracts(index.contractModel!,points)
    : contractsFor(tool,args,exec);
  const modelInfo = async (ids:string[],exec:ToolExec,tool:string,args:unknown) => {
    const entry=knowledge.ensureWorkspace(exec);
    const index=await knowledge.ensureIndex(entry);
    const infoContracts=contractsForIndex(index,tool,args,exec);
    exec.signal?.throwIfAborted();
    let data=readPoints(index.knowledge,{ids});
    const requests=new Map<string,string>();
    const publishedTypes=new Map<string,{kind?:string;label?:string}>();
    if(infoContracts){
      const symbols=data.errors?.filter(error=>(error.id.includes('::')||/^[A-Za-z_][A-Za-z0-9_]*$/.test(error.id))&&!error.id.includes('/')&&error.id.split('.').length<=2&&!error.id.endsWith('.'))??[];
      if(symbols.length){
        const publicTypes=new Map(Array.from(index.canonicalTypeIds??[],([id,canonical])=>['types/'+encodePart(canonical),id]));
        const publicId=(id:string)=>{
          const [root,type,...path]=id.split('/');
          if(root!=='types')return id;
          return [publicTypes.get(root+'/'+type)??root+'/'+type,...path].join('/');
        };
        const locations=await infoContracts(symbols.map(({id})=>{
          const [symbol,member]=id.split('.');
          return {id,kind:'Symbol',symbol,member};
        })) as Record<string,{knowledgeId?:string;typeContract?:{kind?:string;label?:string}}>;
        for(const id of ids){
          const location=locations[id]?.knowledgeId;
          if(location)requests.set(id,publicId(location));
          const contract=locations[id]?.typeContract;
          if(contract)publishedTypes.set(id,contract);
        }
        data=readPoints(index.knowledge,{ids:ids.map(id=>requests.get(id)??id)});
      }
    }
    if(infoContracts&&data.items.length){
      const points=data.items.map(item=>{
        const point:any={id:item.id,kind:item.kind};
        for(const key of ['dataset','dimension','measure','relation'])if(item[key]!==undefined)point[key]=item[key];
        if(item.kind==='Entity')point.datasets=Object.entries(index.knowledge.datasets).filter(([,d])=>Array.isArray(d.subjects)&&d.subjects.some((s:any)=>semanticId(s.entity)===item.id)).map(([id])=>id);
        if(item.kind==='UnionSet'&&typeof item.facts.rowType==='string')point.symbol=item.facts.rowType;
        if(item.kind==='Type')point.type=item.id;
        if(item.kind==='Value'&&item.id.startsWith('types/')){const parts=item.id.split('/');point.type=parts.slice(0,2).join('/');point.variant=decodeURIComponent(parts[3]);}
        const canonical=point.type&&index.canonicalTypeIds?.get(point.type);
        if(canonical)point.type='types/'+encodePart(canonical);
        if(item.kind==='Field'&&item.dataset){
          const d=index.knowledge.datasets[item.dataset];point.members=[];
          for(const [section,kind] of [['dimensions','dimension'],['measures','measure']])for(const [id,m] of Object.entries((d?.[section]??{}) as Record<string,any>))if(typeof m.field==='string'&&semanticId(m.field)===item.id)point.members.push({id,kind});
        }
        return point;
      });
      const relatedDatasets=new Set<string>();
      for(const item of data.items){
        if(item.kind==='UnionSet'||item.kind==='UnionTrait'){
          for(const id of item.facts.datasets)relatedDatasets.add(id);
        }
        if(item.kind==='UnionSet'){
          for(const trait of item.facts.traits??[])for(const id of trait.datasets)relatedDatasets.add(id);
        }
        if(item.kind==='UnionSet'||item.kind==='UnionSetRelation'){
          for(const relation of item.facts.relations??[]){
            relatedDatasets.add(relation.peer);
            for(const entry of relation.coverage)relatedDatasets.add(entry.dataset);
          }
        }
        if(item.facts.virtualSubDataset)relatedDatasets.add(item.facts.virtualSubDataset.parent);
        for(const child of item.facts.virtualSubDatasets??[])relatedDatasets.add(child.dataset);
      }
      const relatedPoints=[...relatedDatasets].map(id=>({
        id,kind:'Dataset',dataset:decodeURIComponent(id.slice('datasets/'.length))
      }));
      const origins = [...new Set<string>(data.items.flatMap(item => item.facts.origin ?? []))];
      const originPoints = origins.flatMap(id => {
        const [root, dataset, kind, member] = id.split('/').map(decodeURIComponent);
        if (root !== 'datasets' || !member || !['dimensions','measures'].includes(kind)) return [];
        return [{id,dataset,kind:kind==='dimensions'?'Dimension':'Measure',[kind.slice(0,-1)]:member}];
      });
      const contracts=await infoContracts([...new Map([...relatedPoints,...originPoints,...points].map(point=>[point.id,point])).values()]);
      for(const item of data.items){
        if(Object.hasOwn(contracts,item.id))item.dari=contracts[item.id];
        const datasetSymbol=(id:string)=>(contracts[id] as {dataset?:string}|undefined)?.dataset??id;
        if(item.kind==='UnionSet'||item.kind==='UnionTrait'){
          item.facts.datasetSymbols=item.facts.datasets.map(datasetSymbol);
          if(item.kind==='UnionSet'){
            for(const trait of item.facts.traits??[])trait.datasetSymbols=trait.datasets.map(datasetSymbol);
          }
          if(item.facts.attributes)item.facts.attributeSymbols=Object.fromEntries(
            Object.entries(item.facts.attributes).map(([name,ids])=>[name,(ids as string[]).map(datasetSymbol)]));
        }
        if(item.kind==='UnionSet'||item.kind==='UnionSetRelation'){
          for(const relation of item.facts.relations??[]){
            relation.peerSymbol=datasetSymbol(relation.peer);
            for(const coverage of relation.coverage)coverage.symbol=datasetSymbol(coverage.dataset);
          }
        }
        if(item.facts.virtualSubDataset){
          const parent=item.facts.virtualSubDataset.parent;
          item.facts.virtualSubDataset.parentSymbol=datasetSymbol(parent);
          const rowType=(contracts[parent] as {rowType?:string}|undefined)?.rowType;
          if(rowType!==undefined)item.facts.virtualSubDataset.rowType=rowType;
        }
        for(const child of item.facts.virtualSubDatasets??[])child.datasetSymbol=datasetSymbol(child.dataset);

        item.origin = (item.facts.origin ?? []).flatMap((id:string) => {
          const source = contracts[id] as {dataset?:string;rowType?:string;symbol?:string;kind?:string}|undefined;
          return source?.dataset && source.symbol ? [{symbol:(source.rowType??source.dataset)+'::'+source.symbol,...(source.kind?{kind:source.kind}:{})}] : [];
        });
        const field=item.facts.predicate?.field;
        if(item.kind!=='Measure'||typeof field!=='string')continue;
        const dataset=index.knowledge.datasets[item.dataset];
        if(!dataset)continue;
        const anchor='datasets/'+encodePart(item.dataset)+'/fields/'+encodePart(field);
        const dimensions=Object.entries((dataset.dimensions??{}) as Record<string,{field?:string}>)
          .filter(([,dimension])=>dimension.field&&semanticId(dimension.field)===anchor);
        if(dimensions.length===1)item.predicateMember=dimensions[0][0];
      }
    }
    const items=new Map(data.items.map(item=>[item.id,item]));
    const errors=new Map((data.errors??[]).map(error=>[error.id,error]));
    const returned=new Set<string>();
    data.items=ids.flatMap(id=>{
      const item=items.get(requests.get(id)??id);
      if(item){
        if(returned.has(item.id))return [];
        returned.add(item.id);
        return [{...item,...(requests.has(id)?{requestedSymbol:id}:{})}];
      }
      const contract=publishedTypes.get(id);
      return contract?[{id,kind:contract.kind??'Type',requestedSymbol:id,facts:{},...(contract.label?{doc:contract.label}:{}),dari:contract}]:[];
    });
    data.errors=ids.flatMap(id=>{
      const error=errors.get(requests.get(id)??id);
      if(!error||publishedTypes.has(id))return [];
      const short=id.split('::').at(-1)?.split('.').at(-1)??id;
      const query=lexicalQuery(short.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' '));
      const pool=[
        ...Object.keys(index.knowledge.datasets).map(k=>({name:k,label:'Dataset '+k})),
        ...Object.keys(index.knowledge.types).map(k=>({name:k,label:k})),
        ...Object.keys(index.knowledge.relations).map(k=>({name:k,label:k})),
        ...[...index.knowledge.abstractDatasetUnions?.keys()??[]].map(k=>({name:k,label:k})),
      ];
      const candidates=pool.map(item=>({item,score:matchLexical(query,[{field:'name',text:item.name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' '),weight:2}]).score}))
        .filter(h=>h.score>0).sort((a,b)=>b.score-a.score).slice(0,3).map(h=>h.item.label);
      const hint=candidates.length?' 相近候选：'+candidates.join('、')+'。':'';
      return (id.includes('::')||/^[A-Za-z_][A-Z][A-Za-z0-9_]*$/.test(id))
        ?[{id,error:'未找到公开符号 '+id+'，请从 discover 或 info 复制完整符号。'+hint+`可用 help::${entry.settings.domain}::DATASETS / help::${entry.settings.domain}::TYPES / help::UNITS 查看目录，关系路径请用 dari_kg_routes 发现。`}]
        :[{...error,id}];
    });
    if(!data.errors.length)delete data.errors;
    return {model:entry.modelHash,data};
  };
  const method = async (name:string,args:Record<string,unknown>,exec:ToolExec) => {
    exec.signal?.throwIfAborted();
    const infoContracts = contractsFor('dari_kg_'+name,args,exec);
    if(name==='info'){
      if(!Array.isArray(args.ids)||args.ids.length<1||args.ids.length>64||args.ids.some(id=>typeof id!=='string'))
        throw new Error('info accepts ids: 1..64 exact knowledge or manual IDs');
      if(args.detail!==undefined&&args.detail!=='brief'&&args.detail!=='full')
        throw new Error('info detail must be "brief" or "full"');
      const detail=args.detail==='brief'||args.detail==='full'?args.detail:undefined;
      const ids=[...new Set<string>(args.ids)];
      const modelIds=ids.filter(id=>!isManualId(id));
      const manualIds=ids.filter(isManualId);
      const help=manualIds.flatMap(id=>{
        const manual=manuals.get(canonicalManualId(id));
        return manual?[{...manual,id}]:[];
      });
      if(manualIds.some(id=>id.endsWith('::DOMAIN_DEFAULTS'))){
        const entry=knowledge.ensureWorkspace(exec);
        const id=`help::${entry.settings.domain}::DOMAIN_DEFAULTS`;
        const body=entry.domainDefaults;
        if(body && manualIds.includes(id)) help.push({id,title:'默认业务口径',body});
      }
      const catalogs=manualIds.filter(id=>/^help::[a-zA-Z_]\w*::DATASETS$/.test(id));
      const typeCatalogs=manualIds.filter(id=>/^help::[a-zA-Z_]\w*::TYPES$/.test(id));
      const relationCatalogs=manualIds.filter(id=>/^help::[a-zA-Z_]\w*::RELATIONS$/.test(id));
      const unitCatalogs=manualIds.filter(id=>id==='help::UNITS'||/^help::[a-zA-Z_]\w*::UNITS$/.test(id));
      for(const id of unitCatalogs){
        const parts=id.split('::');
        const namespace=parts.length===3?parts[1]:undefined;
        help.push({id,title:(namespace?namespace+' ':'内置')+'量纲与单位目录',body:unitCatalog(namespace)});
      }
      if((catalogs.length||typeCatalogs.length||relationCatalogs.length)){
        const entry=knowledge.ensureWorkspace(exec);
        const index=await knowledge.ensureIndex(entry);
        const catalogContracts=contractsForIndex(index,'dari_kg_'+name,args,exec);
        if(catalogContracts){
          const {knowledge:graph,canonicalTypeIds}=index;
          const relationIds=[...new Set<string>([
            ...((relationCatalogs.length||catalogs.length)?Object.keys(graph.relations):[]),
            ...(catalogs.length?Object.values(index.contractModel?.relations??{}).map(r=>r.id):[]),
          ])];
          const points:any[]=[
            ...Object.keys(graph.datasets).map(dataset=>({id:semanticId('datasets/'+encodePart(dataset)),kind:'Dataset',dataset})),
            ...(catalogs.length?Object.keys(graph.datasets).map(dataset=>({id:dataset,kind:'Dataset',dataset})):[]),
            ...(typeCatalogs.length?Object.keys(graph.types).map(t=>{
              const key=semanticId('types/'+encodePart(t));
              const canonical=canonicalTypeIds?.get(key);
              return {id:key,kind:'Type',type:canonical?'types/'+encodePart(canonical):key};
            }):[]),
            ...relationIds.map(relation=>({id:semanticId('relations/'+encodePart(relation)),kind:'Relation',relation})),
          ];
          const contracts=await catalogContracts(points);
          for(const id of catalogs){
            const namespace=id.split('::')[1];
            const catalog=datasetCatalog(graph,namespace,contracts);
            if(!catalog)continue;
            const guide=manuals.get('faq::WORK_WITH_DATASET');
            const body=guide?`${guide.title} 参见 \`${guide.id}\`。\n\n${catalog}`:catalog;
            const defaults=entry.domainDefaults && namespace===entry.settings.domain
              ? `默认业务口径见 \`help::${namespace}::DOMAIN_DEFAULTS\`。\n\n` : '';
            help.push({id,title:namespace+' 数据集目录',body:defaults+body});
          }
          for(const id of typeCatalogs){
            const namespace=id.split('::')[1];
            const catalog=typeCatalog(graph,namespace,contracts);
            if(catalog)help.push({id,title:namespace+' 业务类型目录',body:catalog});
          }
          for(const id of relationCatalogs){
            const namespace=id.split('::')[1];
            const catalog=relationCatalog(graph,namespace,contracts);
            if(catalog)help.push({id,title:namespace+' 关系目录',body:catalog});
          }
        }
      }
      const helpById=new Map(help.map(item=>[item.id,item]));
      const orderedHelp=manualIds.flatMap(id=>{const item=helpById.get(id);return item?[item]:[];});
      const helpErrors=manualIds.filter(id=>!helpById.has(id)).map(id=>{
        if(id.startsWith('ops::')&&/^[A-Z0-9_]+$/.test(id.slice(5))){
          const target=id.slice(5);
          return {id,error:'`'+id+'` 不是内置算子 ID（ops:: 为小写算子名，如 ops::connect）；模型关系路径请用 dari_kg_routes 发现（优先用 ->role 导航），枚举请查当前领域的类型目录。'};
        }
        if(/^help::[a-zA-Z_]\w*::/.test(id)){
          const entry=knowledge.ensureWorkspace(exec);
          const prefix='help::'+entry.settings.domain+'::';
          const ids=['DATASETS','TYPES','RELATIONS','UNITS',...(entry.domainDefaults?['DOMAIN_DEFAULTS']:[])];
          return {id,error:'未找到 '+id+'。当前领域目录 '+ids.map(key=>'`'+prefix+key+'`').join('、')+'。业务术语用 dari_vocab，指标用 dari_kg_discover，常见问题见 dari-work 中的 faq:: 条目。'};
        }
        return {id,error:'请按 dari-work 目录选择完整的参考或 FAQ 条目 ID（领域目录须带命名空间，如 `help::<domain>::DATASETS`）。'};
      });
      if(!modelIds.length)return {ok:true,...(detail?{detail}:{}),data:{items:[],manuals:orderedHelp,errors:helpErrors}};
      const {model,data}=await modelInfo(modelIds,exec,'dari_kg_'+name,args);
      return {ok:true,model,...(detail?{detail}:{}),data:{...data,manuals:orderedHelp,errors:[...(data.errors??[]),...helpErrors]}};
    }
    const entry=knowledge.ensureWorkspace(exec);
    const index=await knowledge.ensureIndex(entry);
    const indexContracts=contractsForIndex(index,'dari_kg_'+name,args,exec);
    exec.signal?.throwIfAborted();
    if(name==='discover'){
      const data=discoverConcepts(index.knowledge,args);
      const manualHints = new Set<string>();
      for (const query of data.queries) {
        const [term] = query.unmatched.entity;
        if (!term || query.unmatched.member.length || query.unmatched.value.length) continue;
        const key = term.toLowerCase().replace(/!$/, '');
        const matches = [...manuals.keys()].filter(id => /^(ops|syntax|figures|faq)::/.test(id) &&
          (id.toLowerCase() === term.toLowerCase() || id.split('::')[1]?.toLowerCase().replace(/!$/, '') === key));
        if (!matches.length && /\b(arithmetic|addition|subtraction)\b|算术|加法|减法/.test(key) && manuals.has('ops::project')) {
          matches.push('ops::project');
        }
        // Route documented child nodes to the same syntax as their parent.
        if (!matches.length && /^[a-z][a-z0-9]*$/.test(key)) {
          const tree = manuals.get('syntax::tree!');
          if (tree && new RegExp('\\b' + key + '\\s*\\[', 'i').test(tree.body)) matches.push('syntax::tree!');
        }
        // A component option may be documented only inside a manual.
        if (!matches.length && /^[a-z][a-z0-9]*_[a-z0-9_]+$/.test(key)) {
          const word = new RegExp('\\b' + key + '\\b');
          for (const [id,manual] of manuals) {
            if (/^(ops|figures|faq)::/.test(id) && word.test(manual.body)) matches.push(id);
          }
        }
        if (matches.length) {
          for (const id of matches.slice(0, 4)) manualHints.add(id);
          query.nearCandidates = [];
        }
      }
      const points=new Map<string,{id:string;kind:string;dataset?:string;dimension?:string;measure?:string;type?:string;variant?:string}>();
      for(const query of data.queries)for(const result of query.results){
        const dataset=decodeURIComponent(result.dataset.slice('datasets/'.length));
        for(const entry of result.entries){
          const [, ,section,id]=entry.id.split('/').map(decodeURIComponent);
          points.set(entry.id,{id:entry.id,kind:section==='dimensions'?'Dimension':'Measure',dataset,
            ...(section==='dimensions'?{dimension:id}:{measure:id})});
        }
      }
      for(const query of data.queries){
        for(const id of query.datasets){
          points.set(id,{id,kind:'Dataset',dataset:decodeURIComponent(id.slice('datasets/'.length))});
        }
        for(const cand of query.nearCandidates??[]){
          if(points.has(cand.id))continue;
          if(cand.kind==='dataset')points.set(cand.id,{id:cand.id,kind:'Dataset',dataset:decodeURIComponent(cand.id.slice('datasets/'.length))});
          else if(cand.kind==='type'){
            const canonical=index.canonicalTypeIds?.get(cand.id);
            points.set(cand.id,{id:cand.id,kind:'Type',type:canonical?'types/'+encodePart(canonical):cand.id});
          }else if(cand.kind==='value'){
            const parts=cand.id.split('/');
            const baseType=parts.slice(0,2).join('/');
            const canonical=index.canonicalTypeIds?.get(baseType);
            points.set(cand.id,{id:cand.id,kind:'Value',type:canonical?'types/'+encodePart(canonical):baseType,variant:decodeURIComponent(parts[3])});
          }
        }
      }
      const contracts=indexContracts&&points.size?await indexContracts([...points.values()]):{};
      return {ok:true,model:entry.modelHash,domain:entry.settings?.domain,data,contracts,...(manualHints.size?{manualHints:[...manualHints]}:{})};
    }
    return {ok:true,model:entry.modelHash,data:searchPoints(index.knowledge,args)};
  };
  const fixed: ToolDefinition[] = [
    {
      name: 'dari_kg_discover',
      description: 'Find Dataset, Subset, Extension, UnionSet, Trait, Dimension, Measure and Value Type using fuzzy entity, member and named value terms. Use published symbols or verbatim ASCII English vocabulary returned by dari_vocab. An entity term alone returns a summary. Add member or value terms to find members (dimensions/measures). Query keys are strictly entity, member, and value. Read UnionSet members and coverage with info. Dataset results can show row types and virtual subsets. Copy IDs from the results verbatim into dari_kg_info. Unmatched technical names may link to manuals. Searches model schema metadata and declared enum variants; never use it to look up concrete database row values (such as specific site or device names).',
      parameters:{type:'object',properties:{queries:{type:'array',minItems:1,maxItems:12,items:{type:'object',properties:{entity:{type:'string',minLength:1,maxLength:200},member:{type:'array',maxItems:12,items:{type:'string',minLength:1,maxLength:200}},value:{type:'array',maxItems:12,items:{type:'string',minLength:1,maxLength:200}}},required:['entity'],additionalProperties:false}}},required:['queries'],additionalProperties:false},
      output:{schema:OBJECT_OUTPUT,render:renderConcepts},
      async execute(raw,exec){return method('discover',check(raw,['queries']),exec);},
    },
    {
      name:'dari_kg_search',
      description:'Lexical knowledge search: {q:[...],scope:[...]}. Prerequisite: call dari_vocab. Every q item must be a verbatim ASCII English vocabulary entry returned by dari_vocab, preserving spelling and case; never use Chinese, raw user wording, translations, rewrites, abbreviations or concatenated terms. Ask dari_vocab again if needed. scope uses actual knowledge IDs or declared categories, not vocabulary terms. Both arrays are required and nonempty; all q terms share the same scope. Category scopes datasets/entities/types find roots; exact root IDs search their members. Content directories restrict search to a section; types/ID/references searches enabled direct reference sites. Multiple scopes form a union. Valid empty scopes return no matches; unknown scopes are errors. Partial words and small English typos are supported. Returns at most 10 matches per term, grouped by parent ID; append the displayed relative name to that exact parent to obtain an dari_kg_info ID. Use dari_vocab for unfamiliar vocabulary, then search its terms to discover actual IDs. Use dari_kg_routes for relationships. No business data reads.',
      parameters:{type:'object',properties:{q:{type:'array',minItems:1,maxItems:12,items:{type:'string',minLength:1,maxLength:200}},scope:{type:'array',minItems:1,maxItems:12,items:{type:'string'}}},required:['q','scope'],additionalProperties:false},
      output:{schema:OBJECT_OUTPUT,render:renderSearch},
      async execute(raw,exec){return method('search',check(raw,['q','scope']),exec);},
    },
    {
      name:'dari_kg_routes',
      description:'Find shortest relationship paths between Datasets or published abstract unions. Equal endpoints request a nonempty path back to the same type. Copy the exact public Dataset symbols shown by dari_kg_discover or dari_kg_info, for example {from:"demo::EVENT",to:"demo::ASSET"}. Optional via is an ordered array of public Dataset symbols. Optional intent ("filter_source", "read_target", or "count_target") and preserve_source (boolean, preserving 0-match sources; conflicts with "filter_source") rank navigable/covered paths and explain population risks. Results show relation symbols, declared direction, cardinality, guards, and coverage. Read relevant measure constraints with dari_kg_info and validate the query with dari_check.',
      parameters:{type:'object',properties:{from:{type:'string',description:'Public source Dataset or union symbol, e.g. demo::EVENT'},to:{type:'string',description:'Public target Dataset or union symbol, e.g. demo::ASSET'},via:{type:'array',items:{type:'string',description:'Public Dataset symbol'}},intent:{type:'string',enum:['filter_source','read_target','count_target'],description:'Optional query intent: filter_source (exists/!exists), read_target (target detail rows), or count_target (count targets per source).'},preserve_source:{type:'boolean',description:'Preserve unmatched source rows (0 matches); conflicts with intent "filter_source".'}},required:['from','to'],additionalProperties:false},
      output:{schema:OBJECT_OUTPUT,render:renderRoutes},
      async execute(raw,exec){
        exec.signal?.throwIfAborted();
        const entry = knowledge.ensureWorkspace(exec);
        const index = await knowledge.ensureIndex(entry);
        exec.signal?.throwIfAborted();
        try {
          const result = await routesByDatasetSymbol(index.knowledge, raw,
            contractsForIndex(index,'dari_kg_routes',raw,exec), index.contractModel);
          return {ok:true, model:entry.modelHash, ...result};
        } catch (error) {
          if (!isRouteInputError(error)) throw error;
          const {code, parameter, message} = error;
          return {ok:false, error:{code, parameter, message}};
        }
      },
    },
    {
      name: 'dari_kg_info', description: 'Read 1..64 exact model IDs from knowledge tools and help::, syntax::, ops::, figures:: or faq:: IDs listed in the dari-work skill. Both kinds can be read in one call. Optional detail ("brief" or "full") controls Dataset member directory verbosity.',
      parameters:{type:'object',properties:{ids:{type:'array',minItems:1,maxItems:64,items:{type:'string'}},detail:{type:'string',enum:['brief','full'],description:'Optional verbosity: brief shows summary and drill-down hints; full (default) shows full member directories.'}},required:['ids'],additionalProperties:false},
      output: {schema:OBJECT_OUTPUT,render:renderInfo},
      async execute(raw,exec){return method('info',check(raw,['ids','detail']),exec);},
    },

  ];
  return [...definitions, ...fixed.filter(tool=>ENABLE_KNOWLEDGE_SEARCH||tool.name!=='dari_kg_search')];
}
