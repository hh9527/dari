import {buildCodecArtifacts,type CodecDescriptors} from './codec-descriptors.ts';
import {readRelationPaths} from './relation-paths.ts';
import type {GroupingDimension,IdentityTarget,IdentityLift} from "../../dari-core/src/model.ts";
import {readUnionSets} from './abstract-dataset-unions.ts';
import {isWasmGcArtifact} from './service-metadata.ts';
import {readSubsets} from './virtual-subdatasets.ts';
import {modelErrorText,ModelCheckFailure,type InputOrigin} from '@local/dari-core';
import {DeferredParameter,instantWireCodec,buildSharedQuantityTypes,sharedTypes,show,storage,type PublishedQuantityUnit} from '@local/dari-core';
import {Worker} from 'node:worker_threads';
import {accessSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve as pathResolve} from 'node:path';
import type {ModelCheckPort,MemberSymbol,DatasetSymbol,RelationSymbol,ValueCodec} from '@local/dari-core';
import {canonicalIntent,MODEL_ABI_VERSION,type ProofReceipt} from '@local/dari-core';
import type {Node,Type} from '@local/dari-core';
import {primaryCodecs} from '@local/dari-core/codecs';
import type {ModelDialect} from './dialect.ts';
import type {UqlResultColumn} from './uql-executor.ts';

type WireMeasure={metric:string;quant:string|Record<string,unknown>;calculations?:string[]|null};
type WireMember={id:string;symbol:string;kind:'dimension'|'measure';logical:string;storage:string;nullable:boolean;observation?:boolean;latest?:boolean;sum_source?:string|null;measure?:WireMeasure|null}&Partial<import("../../dari-core/src/model.ts").MemberCapabilities>;
type WireDataset={id:string;symbol:string;row_type?:string|null;identity_keys?:string[]|null;grain_keys?:string[]|null;identity_attributes?:string[]|null;identity_targets?:IdentityTarget[];identity_lifts?:IdentityLift[];dimensions?:GroupingDimension[];members:WireMember[]};
type Fragment={sql:string;bindings?:any[]|null};
type Statement=Fragment&{prefix?:Fragment[]|null};
type WireTemplate=Statement&{ordering?:{key:string;direction:'asc'|'desc'}[];result_evidence?:import('../../dari-core/src/model.ts').ColumnEvidence[];result_kind?:import('../../dari-core/src/model.ts').ResultKind;pivot_column_bound?:number|null;pivot_index_bound?:number|null;pivot_rank?:Statement|null;pivot_packed?:boolean|null;pivot?:import('../../dari-core/src/model.ts').PivotOptions|null;viewport?:import('../../dari-core/src/model.ts').ViewportContract|null;overview_prefix?:Fragment[]|null;overview_sql?:string|null;overview_pivot_packed?:boolean|null;overview_numeric_cols?:string[]|null;overview_axis_cols?:string[]|null;boundary_tie?:{limit:number;keys:string[];display_keys:string[]}|null;container:'table'|'option'|'viewport';receipt:ProofReceipt;sql:string;total_sql?:string|null;total_bindings?:any[]|null;bindings?:any[]|null;columns:(UqlResultColumn&{logical:string;measure?:WireMeasure|null})[];min_rows?:number|null;max_rows:number|null;key_columns?:string[]|null};
type QueryExternal={name:string;logical:string;nullable:boolean;value?:unknown};
type QueryProgram={
    queries:{name:string;ast:Node}[];
    environment:QueryExternal[];
    outputs:string[];
    conversions:{name:string;kind:string}[];
    projections?:{name:string;source:string;member:string;optional:boolean}[];
};
export type Outcome<T>={exports:{name:string;column:number;lift:boolean}[];name:string;diagnostics:import('@local/dari-core').ModelDiagnostic[];blocked:string[];result:T|null};
export type CompiledQuery={
    type:Pick<WireTemplate,'ordering'|'boundary_tie'|'columns'|'min_rows'|'max_rows'|'key_columns'|'result_evidence'|'container'|'receipt'|'result_kind'|'viewport'|'pivot'|'pivot_index_bound'|'pivot_column_bound'>;
    plan:WireTemplate;
    intent:{steps:{id:string}[]};
    dependencies:string[];
    parameters:{name:string;field?:'start'|'end'|null;logical:string}[];
    constants:{index:number;logical:string;value:unknown;factor?:number|null}[];
    warnings?:{at:number;end:number;code:string;message:string;suggestion:string}[];
    references:{at:number;alias:string;dataset:string;member?:string|null}[];
};
export class ModelAbiTimeout extends Error {
    readonly modelAbiOperation: string;
    constructor(operation: string) {
        super('Model ABI request timed out');
        this.modelAbiOperation=operation;
    }
}

type ModelStats = {requests:number;checkMs:number[];contractMs:number;timeout?:ModelAbiTimeout};

export async function openModel(artifact:string,dialect:ModelDialect='Sqlite'){
    accessSync(artifact);
    const artifactBytes=readFileSync(artifact);
    const wasmGc=isWasmGcArtifact(artifactBytes);
    const buffer=new SharedArrayBuffer(8+8*1024*1024),state=new Int32Array(buffer,0,2),bytes=new Uint8Array(buffer,8);
    const worker=new Worker(new URL('./model-worker.mjs',import.meta.url),{execArgv:[],workerData:{buffer,artifact:pathResolve(artifact),wasmGc}});
    const stats:ModelStats={requests:0,checkMs:[],contractMs:0};
    let closed=false;const exited=new Promise<void>(resolve=>worker.once('exit',()=>resolve()));
    try{
        await new Promise<void>((resolve,reject)=>{
            const cleanup=()=>{
                worker.off('message',onMessage);
                worker.off('error',onError);
                worker.off('exit',onExit);
            };
            const onMessage=(message:{ready?:boolean;error?:string})=>{
                cleanup();
                if(message?.ready)resolve();
                else reject(Error(message?.error??'Model worker failed to initialize'));
            };
            const onError=(error:Error)=>{cleanup();reject(error);};
            const onExit=(code:number)=>{cleanup();reject(Error('Model worker exited during initialization with code '+code));};
            worker.on('message',onMessage);
            worker.once('error',onError);
            worker.once('exit',onExit);
        });
    }catch(error){
        closed=true;
        await worker.terminate();
        await exited;
        throw error;
    }
    function request(method:string,input:unknown,origins:InputOrigin[]=[]):any{
        if(closed)throw Error('Model bridge is closed');
        Atomics.store(state,0,0);worker.postMessage({method,input,origins});
        if(Atomics.wait(state,0,0,60000)==='timed-out'){
            const timeout=new ModelAbiTimeout((input as {method?:string}).method??method);
            stats.timeout=timeout;
            closed=true;
            void worker.terminate();
            throw timeout;
        }
        const response=JSON.parse(new TextDecoder().decode(bytes.subarray(0,Atomics.load(state,1))));
        stats.requests++;
        if(response.error){if(Array.isArray(response.error))throw new ModelCheckFailure(response.error);throw Error(modelErrorText(response.error));}return response.value;
    }
    return buildModelBridge(request, modelImplementationId(artifactBytes,dialect), dialect, stats, async ()=>{
        if(!closed){closed=true;worker.postMessage({close:true});}
        await exited;
    });
}

export interface WasmGcKnowledgePayload {
    knowledge: unknown;
    polymorphic_references?: unknown;
    abstract_dataset_unions?: unknown;
    virtual_subdatasets?: unknown;
    relation_paths?: unknown;
    contractModel: ModelCheckPort;
}

type ModelContractPayload = {
    query_program_version?:number;
    resolves_navigation?:boolean;
    supports_literal_false?:boolean;
    default_max_rows?:number;
    quantity_units?:PublishedQuantityUnit[];
    cast_targets?:{target:string;source:string;dimensions:{name:string;type_name:string}[];measures:{name:string;type_name:string}[]}[];
    contract_id:string;
    abi_version:string;
    datasets:WireDataset[];
    relations:(Omit<RelationSymbol,'kind'>&{from_role?:string|null;to_role?:string|null})[];
    types:{name:string;logical:string;storage:string;preferred?:boolean}[];
    codec_descriptors:CodecDescriptors;
    virtual_subdatasets?:unknown;
    abstract_dataset_unions?:unknown;
    relation_paths?:unknown;
};

async function parseContractModel(
    contract:ModelContractPayload,
    implementationId:string,
    overrides?:{virtualSubDatasets?:unknown;abstractDatasetUnions?:unknown;relationPaths?:unknown},
){
    if(contract.abi_version!==MODEL_ABI_VERSION)throw Error('Unsupported model proof ABI '+contract.abi_version);
    const resolvedVirtualSubDatasets=overrides?.virtualSubDatasets??contract.virtual_subdatasets;
    const resolvedAbstractDatasetUnions=overrides?.abstractDatasetUnions??contract.abstract_dataset_unions;
    const resolvedRelationPaths=overrides?.relationPaths??contract.relation_paths;
    const activeSharedTypes=contract.quantity_units?.length?buildSharedQuantityTypes(contract.quantity_units):sharedTypes;
    function scalar(name:string):Type{return activeSharedTypes[name]??{kind:'scalar',name};}
    const types:Record<string,Type>=Object.create(null),businessTypes=new Map<string,Type>(),resolvingMeans=new Set<string>();
    let meanResults:Record<string,{logical:string;storage:string}>;
    let codecs:Record<string,ValueCodec>,presentations:Record<string,Type["presentation"]>,semantics:Record<string,{identity?:string;semantic?:string;conversion_unit?:Type["conversionUnit"]}>;
    function business(logical:string,physical:string):Type{
        const key=logical+'@'+physical;
        if(resolvingMeans.has(key))throw Error('Cyclic model mean result type '+key);
        const previous=businessTypes.get(key);
        if(previous)return previous;
        const primary=Object.hasOwn(primaryCodecs,logical);
        if(['EpochMillis','DateTimeUtc','DateTimeTz'].includes(logical)||(primary&&['EpochMillis','DateTimeUtc'].includes(physical))){
            const wire=physical==='EpochMillis'?'EpochMillis':physical==='DateTimeUtc'?'DateTimeUtc':logical==='DateTimeTz'?'String':'DateTimeUtc';
            const published:Type={...sharedTypes.Instant,wireStorage:wire,codec:instantWireCodec(physical==='EpochMillis'?'EpochMillis':'DateTimeUtc'),modelLogical:logical};
            businessTypes.set(key,published);
            return published;
        }
        const base=scalar(physical);
        const sharedQuant=Object.hasOwn(activeSharedTypes,logical)&&activeSharedTypes[logical].kind==='nominal'?activeSharedTypes[logical]:undefined;
        const codec=primary?primaryCodecs[physical]:codecs[key]??sharedQuant?.codec;
        if(!codec)throw Error('Missing model type codec '+key);
        const metadata=semantics?.[key],shared=metadata?.identity?activeSharedTypes[metadata.identity]:sharedQuant;
        if(metadata?.identity&&!shared)throw Error('Unknown shared ontology type '+metadata.identity);
        if(shared&&JSON.stringify(shared.codec?.operations)!==JSON.stringify(codec.operations))throw Error('Shared type calculation contract mismatch '+metadata!.identity);
        const semantic=metadata?.semantic,presentation=presentations?.[key];
        const type:Type=shared??(primary?{...base,codec}:{kind:'nominal',name:logical,inner:base,codec,...(semantic!=null?{semantic}:{}),...(presentation!=null?{presentation}:{})});
        const conversionUnit=metadata?.conversion_unit??type.conversionUnit;
        const published={...type,modelLogical:logical,...(conversionUnit!=null?{conversionUnit}:{})};
        businessTypes.set(key,published);
        const mean=meanResults?.[key];
        if(mean){resolvingMeans.add(key);try{published.meanResult=business(mean.logical,mean.storage);}finally{resolvingMeans.delete(key);}}
        return published;
    }
    const generated=buildCodecArtifacts(contract.codec_descriptors,primaryCodecs);
    const mappings=generated.mappings;
    codecs=generated.codecs;presentations=generated.presentations;semantics=generated.semantics;meanResults=generated.meanResults;
    if(!presentations||!semantics)throw Error('Model must publish independent semantic and presentation contracts');
    for(const t of contract.types){
        types[t.name]=business(t.logical,t.storage);
        if(t.preferred!==false&&types[t.name].kind==='nominal'&&!Object.hasOwn(activeSharedTypes,types[t.name].name??''))types[t.name].displayName=t.name;
    }
    const typesByLogical=new Map(Object.values(types).map(type=>[type.modelLogical,type]));
    for(const type of typesByLogical.values()){
        const reference=/^Reference\(([^()]+)\)$/.exec(type.modelLogical??'');
        if(!reference)continue;
        const target=typesByLogical.get(reference[1]);
        type.displayName='Reference('+(target?show(target):reference[1])+')';
    }
    function withMeasure(type:Type,measure?:WireMeasure|null):Type{
        if(!measure||typeof measure.quant!=='string'||measure.quant==='Scalar')return type;
        const shared=Object.hasOwn(activeSharedTypes,measure.quant)?activeSharedTypes[measure.quant]:undefined;
        if(!shared||shared.kind!=='nominal')return type;
        const inner=type.kind==='scalar'?type:shared.inner!;
        const operations=Array.isArray(measure.calculations)?measure.calculations:shared.codec?.operations;
        return {
            ...shared,
            inner,
            codec:operations?Object.freeze({...(inner.codec??shared.codec!),operations}):(inner.codec??shared.codec!),
            modelLogical:measure.quant,
            measure:{metric:measure.metric,quant:measure.quant},
        };
    }
    const datasets:Record<string,DatasetSymbol>=Object.create(null);
    const datasetIds=new Set(contract.datasets.map(dataset=>dataset.id));
    const subsets=resolvedVirtualSubDatasets===undefined?undefined:readSubsets(resolvedVirtualSubDatasets,id=>datasetIds.has(id));
    for(const item of contract.datasets){
        const parent=subsets?.get(item.id)?.parent;
        const members:Record<string,MemberSymbol>=Object.create(null);
        for(const m of item.members){
            if(Object.hasOwn(members,m.symbol))throw Error('Ambiguous published model member '+item.symbol+'.'+m.symbol);
            const type=withMeasure(business(m.logical,m.storage),m.measure);
            const capabilities=m.filters===undefined?undefined:{projectable:m.projectable!,groupable:m.groupable!,filters:m.filters,orderable:m.orderable!};
            const mapping=mappings[item.id+'/'+m.id]??(parent?mappings[parent+'/'+m.id]:undefined);
            const counts=mapping?.cases.map(entry=>[entry.name,entry.wires.length]);
            members[m.symbol]={...(counts?{variantSourceCounts:Object.fromEntries(counts)}:{}),capabilities,...(m.observation?{observation:true}:{}),...(m.latest?{latest:true}:{}),sumSource:m.sum_source??undefined,kind:m.kind,id:m.id,symbol:m.symbol,owner:item.id,type:m.nullable?{kind:'option',inner:type}:type};
        }
        if(Object.hasOwn(datasets,item.symbol))throw Error('Ambiguous published Dataset '+item.symbol);
        datasets[item.symbol]={kind:'dataset',id:item.id,symbol:item.symbol,rowType:item.row_type??undefined,grainKeys:item.grain_keys??undefined,identityKeys:item.identity_keys??undefined,identityAttributes:item.identity_attributes??undefined,identityTargets:item.identity_targets,dimensions:item.dimensions,members};
    }
    const castTargets = new Map<string, NonNullable<ModelCheckPort['castTargets']> extends ReadonlyMap<string,infer Target> ? Target : never>();
    for(const {target,source,dimensions,measures} of contract.cast_targets??[]){
        const existing=castTargets.get(target);
        if(existing)existing.sources.push(source);
        else castTargets.set(target,{
            sources:[source],
            dimensions:dimensions.map(dimension=>{
                const storageFor=(name:string)=>name==='EpochMillis'?'EpochMillis':name==='DateTimeUtc'?'DateTimeUtc':name==='DateTimeTz'?'String':undefined;
                if(['EpochMillis','DateTimeUtc','DateTimeTz'].includes(dimension.type_name))return {...dimension,type_name:'Instant',wire_storage:storageFor(dimension.type_name)};
                const opt=/^Option\((EpochMillis|DateTimeUtc|DateTimeTz)\)$/.exec(dimension.type_name);
                if(opt)return {...dimension,type_name:'Option(Instant)',wire_storage:storageFor(opt[1])};
                const logical='types/'+encodeURIComponent(dimension.type_name);
                const symbol=target.slice(0,target.lastIndexOf('::')+2)+dimension.type_name.split('::').at(-1);
                const type=types[symbol];
                return {...dimension,type_name:type?.modelLogical===logical?symbol:dimension.type_name};
            }),
            measures
        });
    }
    const relations=contract.relations.map(r=>({...r,...(r.from_role?{fromRole:r.from_role}:{}),...(r.to_role?{toRole:r.to_role}:{}),kind:'relation' as const}));
    const model:ModelCheckPort={
        ...(resolvedAbstractDatasetUnions===undefined?{}:{abstractDatasetUnions:readUnionSets(resolvedAbstractDatasetUnions,id=>datasetIds.has(id))}),
        ...(subsets?{virtualSubDatasets:subsets}:{}),
        contractId:contract.contract_id,
        supportsLiteralFalse:contract.supports_literal_false===true,
        identityLifts:contract.datasets.flatMap(dataset=>dataset.identity_lifts??[]),
        implementationId,
        datasets,types,quantityTypes:activeSharedTypes,defaultMaxRows:contract.default_max_rows,castTargets,
        relations:Object.fromEntries(relations.filter(r=>!r.inherited_from||r.symbol.includes('::')).map(r=>[r.symbol,r])),
        inheritedRelations:relations.filter(r=>r.inherited_from),
    };
    // Casts describe storage. Publish a unit only when every implementation
    // maps the field directly to the same measured business quantity.
    const byId=new Map(Object.values(datasets).map(d=>[d.id,d]));
    for(const [target,cast] of castTargets){
        const branches=[...model.abstractDatasetUnions?.values()??[]]
            .filter(u=>u.rowType===target&&u.all).flatMap(u=>u.members??[]);
        if(!branches.length||!cast.sources.every(source=>branches.some(b=>byId.get(b.dataset)?.symbol===source)))continue;
        for(const dim of cast.dimensions){
            if(!/^(Float|Int|Option\((Float|Int)\))$/.test(dim.type_name))continue;
            const measures=branches.map(branch=>{
                if(branch.variants?.some(([key])=>key===dim.name)||branch.constants?.some(([key])=>key===dim.name))return;
                const key=branch.fields.find(([name])=>name===dim.name)?.[1];
                const type=key?byId.get(branch.dataset)?.members[key]?.type:undefined;
                return (type?.kind==='option'?type.inner:type)?.measure;
            });
            const unit=measures[0];
            if(unit&&measures.every(m=>m?.metric===unit.metric&&m.quant===unit.quant)){
                dim.type_name=dim.type_name.startsWith('Option(')?`Option(${unit.quant})`:unit.quant;
            }
        }
    }
    if(resolvedRelationPaths!==undefined){
        for(const path of readRelationPaths(resolvedRelationPaths)){
            const {from,to,symbol,paths}=path;
            if(model.relations![symbol])throw Error('Duplicate relation '+symbol);
            for(const [left,right] of paths){
                const first=model.relations![left],second=model.relations![right];
                if(!first||!second||first.paths||second.paths||first.from!==from||second.to!==to||first.to!==second.from)
                    throw Error('Invalid path endpoints for '+symbol);
            }
            model.relations![symbol]={id:symbol,symbol,kind:'relation',from,to,...(path.fromRole?{fromRole:path.fromRole}:{}),...(path.toRole?{toRole:path.toRole}:{}),fromCardinality:'Many0',toCardinality:'Many0',paths};
        }
    }
    return {model,codecs,business,typesByLogical,withMeasure,resolvedVirtualSubDatasets,resolvedAbstractDatasetUnions,resolvedRelationPaths};
}

export async function fetchWasmGcKnowledge(artifact:string):Promise<WasmGcKnowledgePayload>{
    accessSync(artifact);
    const artifactBytes=readFileSync(artifact);
    const implementationId=createHash('sha256').update(artifactBytes).digest('hex');
    const worker=new Worker(new URL('./model-worker.mjs',import.meta.url),{execArgv:[],workerData:{artifact:pathResolve(artifact),wasmGc:true}});
    const exited=new Promise<void>(resolve=>worker.once('exit',()=>resolve()));
    try{
        await new Promise<void>((resolve,reject)=>{
            const cleanup=()=>{
                worker.off('message',onMessage);
                worker.off('error',onError);
                worker.off('exit',onExit);
            };
            const onMessage=(message:{ready?:boolean;error?:string})=>{
                cleanup();
                if(message?.ready)resolve();
                else reject(Error(message?.error??'Model worker failed to initialize'));
            };
            const onError=(error:Error)=>{cleanup();reject(error);};
            const onExit=(code:number)=>{cleanup();reject(Error('Model worker exited during initialization with code '+code));};
            worker.on('message',onMessage);
            worker.once('error',onError);
            worker.once('exit',onExit);
        });
        const send=<T>(id:number,method:string):Promise<T>=>new Promise<T>((resolve,reject)=>{
            const timer=setTimeout(()=>{reject(new ModelAbiTimeout(method));},60000);
            const cleanup=()=>{
                clearTimeout(timer);
                worker.off('message',onMessage);
                worker.off('error',onError);
                worker.off('exit',onExit);
            };
            const onMessage=(message:{id?:number;response?:{value?:T;error?:unknown}})=>{
                if(message?.id!==id||!message.response)return;
                cleanup();
                if(message.response.error)reject(Error(modelErrorText(message.response.error)));
                else if(!message.response.value)reject(Error(`Model ${method} response was empty`));
                else resolve(message.response.value);
            };
            const onError=(error:Error)=>{cleanup();reject(error);};
            const onExit=(code:number)=>{cleanup();reject(Error('Model worker exited with code '+code));};
            worker.on('message',onMessage);
            worker.once('error',onError);
            worker.once('exit',onExit);
            worker.postMessage({id,method:'ontology/model',input:{method,input:{}}});
        });
        const payload=await send<Omit<WasmGcKnowledgePayload,'contractModel'>>(1,'knowledge');
        const contract=await send<ModelContractPayload>(2,'contract');
        const parsed=await parseContractModel(
            contract,
            implementationId,
            {
                virtualSubDatasets:payload.virtual_subdatasets,
                abstractDatasetUnions:payload.abstract_dataset_unions,
                relationPaths:payload.relation_paths,
            },
        );
        return {...payload,contractModel:parsed.model};
    }finally{
        worker.postMessage({close:true});
        await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,1000))]);
        await worker.terminate();
    }
}

type RequestModel = (method:string,input:unknown,origins?:InputOrigin[])=>any;
export type ModelProofs = ReturnType<Awaited<ReturnType<typeof buildModelBridge>>['proofs']>;

async function buildModelBridge(request:RequestModel,implementationId:string,dialect:ModelDialect,
    stats:ModelStats={requests:0,checkMs:[],contractMs:0},close=async()=>{},virtualSubDatasets?:unknown,abstractDatasetUnions?:unknown,relationPaths?:unknown){
    let recording=false;
    const resolutions=new Map<string,unknown>();
    const started=performance.now();
    let contract:ModelContractPayload;
    let parsed:Awaited<ReturnType<typeof parseContractModel>>;
    try{
        contract=request('ontology/model',{method:'contract',input:{}});
        parsed=await parseContractModel(
            contract,
            implementationId,
            {virtualSubDatasets,abstractDatasetUnions,relationPaths},
        );
    }catch(e){await close();throw e;}
    stats.contractMs=performance.now()-started;
    const {model,codecs,resolvedVirtualSubDatasets,resolvedAbstractDatasetUnions,resolvedRelationPaths}=parsed;
    function checkedShape(checked:WireTemplate,encoded:{constants:Map<number,unknown>;parameterTypes:Map<number,Type>}):import('../../dari-core/src/model.ts').CheckedIntent {
        const fields:Record<string,Type>=Object.create(null);
        for(const c of checked.columns){const t=parsed.withMeasure(parsed.business(c.logical,c.type),c.measure);fields[c.name]=c.nullable?{kind:'option',inner:t}:t;}
        const keyColumns=checked.key_columns??undefined;
        if(keyColumns&&(new Set(keyColumns).size!==keyColumns.length||keyColumns.some(name=>!Object.hasOwn(fields,name))))throw Error('Invalid model result key');
        const columns=checked.result_evidence;
        if(columns&&(columns.length!==checked.columns.length||columns.some((c,i)=>{
            const field=checked.columns[i];
            return c.name!==field.name||c.nullable!==field.nullable||
                c.cardinality!=null&&(!Number.isSafeInteger(c.cardinality)||c.cardinality<0);
        })))throw Error('Invalid model column evidence');
        return {ordering:checked.ordering,columns,sqlTemplate:{sql:checked.sql,bindings:checked.bindings??[]},element:{kind:'schema',fields},container:checked.container,resultKind:checked.result_kind,receipt:checked.receipt,hasTotal:typeof checked.total_sql==='string'&&(checked.container==='table'||checked.container==='viewport'),minRows:typeof checked.min_rows==='number'?checked.min_rows:0,maxRows:checked.pivot?.max_rows??checked.max_rows??undefined,keyColumns,pivot:checked.pivot??undefined,viewport:checked.viewport??undefined,boundaryTie:checked.boundary_tie?{limit:checked.boundary_tie.limit,keys:checked.boundary_tie.keys,displayKeys:checked.boundary_tie.display_keys}:undefined,pivotIndexBound:checked.pivot_index_bound??undefined,pivotColumnBound:checked.pivot_column_bound??undefined,plan:{checked,constants:encoded.constants,parameterTypes:encoded.parameterTypes}};
    }
    function resolve(method:string,input:unknown,origins:InputOrigin[]=[]){
        const result=request('ontology/model',{method,input},origins);
        if(recording)resolutions.set(JSON.stringify([method,input]),result);
        return result;
    }
    if(contract.resolves_navigation)model.resolveNavigation=(anchors,role)=>{
        const hits=resolve('resolve_navigation',{anchors,role});
        if(!Array.isArray(hits)||hits.some(hit=>!hit||!anchors.includes(hit.anchor)||hit.role!==role||
            typeof hit.symbol!=='string'||typeof hit.peer!=='string'||typeof hit.forward!=='boolean'))
            throw Error('Invalid navigation binding for ->'+role);
        return hits;
    };
    model.unionFields=spec=>{
        const [columns,groupKeys,attributes]=resolve('union_fields',{
            id:spec.id,require_all:spec.requireAll,datasets:spec.datasets,traits:spec.traits,optional_traits:spec.optionalTraits
        });
        return {fields:new Map<string,boolean|null>(columns),groupKeys,attributes};
    };
    function compileQueryAst(ast:Node,environment:readonly QueryExternal[]=[],version=1,origins:InputOrigin[]=[]){
        if(version!==1)throw Error('unsupported query AST version');
        const program={queries:[{name:'@query',ast}],outputs:['@query'],environment:[...environment],conversions:[]};
        const [item]=compileProgram(program,origins.map(o=>({...o,path:['input','queries',0,...o.path.slice(1)]}))).queries;
        if(!item.result)throw new ModelCheckFailure(item.diagnostics);
        return item.result;
    }
    function verifyQuery(result:CompiledQuery,environment:readonly QueryExternal[]){
        const {type,plan,intent,dependencies,parameters,constants:literals,references,warnings=[]}=result;
        for(const key of ['ordering','boundary_tie','columns','container','receipt','result_kind','min_rows','max_rows','result_evidence','key_columns','viewport','pivot','pivot_index_bound','pivot_column_bound'] as const){
            if(JSON.stringify(type[key])!==JSON.stringify(plan[key]))throw Error('Inconsistent query result type for '+key);
        }
        if(plan.receipt?.contractId!==model.contractId||!plan.receipt.inputDigest||!Array.isArray(plan.receipt.consumedStepIds))throw Error('Missing query proof receipt');
        if(createHash('sha256').update(canonicalIntent(intent)).digest('hex')!==plan.receipt.inputDigest)throw Error('Inconsistent query proof digest');
        const consumed=plan.receipt.consumedStepIds;
        if(!Array.isArray(intent.steps)||consumed.length!==intent.steps.length||new Set(consumed).size!==consumed.length||
           intent.steps.some((step,index)=>typeof step.id!=='string'||step.id!==consumed[index]))
            throw Error('Model proof receipt does not cover the complete intent');
        if(new Set(dependencies).size!==dependencies.length)throw Error('Duplicate query dependency');
        const externals=new Map(environment.map(entry=>[entry.name,entry]));
        const constants=new Map<number,unknown>(),parameterTypes=new Map<number,Type>();
        // The compiler assigns slots in dependency order, independent of host declaration order.
        if(JSON.stringify([...new Set(parameters.map(p=>p.name))])!==JSON.stringify(dependencies))throw Error('Inconsistent query dependencies');
        for(const [index,{name,field,logical}] of parameters.entries()){
            const entry=externals.get(name);
            if(!entry)throw Error('Unknown compile_program dependency '+name);
            const {nullable,value}=entry;
            if(field!=null){
                if(entry.logical!=='TimeRange'||!['start','end'].includes(field)||!['EpochMillis','DateTimeUtc'].includes(logical))throw Error('Invalid query endpoint');
                parameterTypes.set(index,parsed.business(logical,logical));
                if(value!==undefined)constants.set(index,(value as Record<string,unknown>)[field]);
                continue;
            }
            if(entry.logical==='Instant'&&['DateTimeUtc','EpochMillis'].includes(logical)){
                const type=parsed.business(logical,logical);
                parameterTypes.set(index,nullable?{kind:'option',inner:type}:type);
                if(value!==undefined)constants.set(index,value);
                continue;
            }
            if(logical!==entry.logical)throw Error('Inconsistent query parameter type');
            const scalar=parsed.typesByLogical.get(logical)??(Object.hasOwn(primaryCodecs,logical)
                ?parsed.business(logical,logical):model.quantityTypes?.[logical]);
            if(!scalar)throw Error('Unknown compile_program parameter type '+logical);
            parameterTypes.set(index,nullable?{kind:'option',inner:scalar}:scalar);
            if(value!==undefined)constants.set(index,value);
        }
        for(const {index,logical,value,factor} of literals){
            if(!Number.isSafeInteger(index)||index<parameters.length||constants.has(index))throw Error('Invalid literal binding');
            if(factor!=null&&(typeof value!=='number'||!Number.isFinite(value*factor)))throw Error('Invalid quantity conversion');
            constants.set(index,factor==null?value:Number(value)*factor);
            parameterTypes.set(index,model.quantityTypes?.[logical]??parsed.business(logical,logical));
        }
        return {type,intent,plan:{...plan,constants,parameterTypes},dependencies,parameters,references,warnings};
    }
    function compileProgram(program:QueryProgram,origins:InputOrigin[]=[]){
        const input={...program,version:1,dialect,max_rows:contract.default_max_rows??null};
        const response:{accepted:boolean;queries:Outcome<CompiledQuery>[];variants:Outcome<CompiledQuery>[]}=resolve('compile_program',input,origins);
        if(response.queries.length!==program.queries.length)
            throw Error('Incomplete program proof');
        const environment=[...program.environment];
        const queries=response.queries.map((item,index)=>{
            if(item.name!==program.queries[index].name)throw Error('Unexpected program declaration');
            const result=item.result?verifyQuery(item.result,environment):undefined;
            // Validate the model's column references against the declared paths.
            // SQL codecs come from the referenced columns, never their labels.
            for(const {name,column,lift} of item.exports){
                const col=result?.type.columns[column],kind=result?.type.result_kind;
                if(!Number.isSafeInteger(column)||!col||!kind||lift!==(kind==='into_opt')||
                    !['into_scalar','into_one','into_opt'].includes(kind)||
                    (kind==='into_scalar'&&result!.type.columns.length!==1)||environment.some(e=>e.name===name))
                    throw Error('Invalid query export');
                const member=kind==='into_scalar'?'':col.name;
                const path=(base:string)=>member?`${base}.${member}`:base;
                const direct=!lift&&path(item.name)===name;
                const alias=program.projections?.some(p=>p.source===item.name&&p.optional===lift&&
                    (p.member===member&&p.name===name||!lift&&!p.member&&path(p.name)===name));
                if(!direct&&!alias)throw Error('Invalid query export path');
                environment.push({name,logical:col.logical,nullable:lift||col.nullable});
            }
            return {...item,result};
        });
        const roots=new Map(queries.map(item=>[item.name,item.result]));
        const variants=new Map<string,typeof queries[number]>();
        for(const item of response.variants){
            const [name,kind]=item.name.split('#');
            const root=roots.get(name);
            if(!root||variants.has(item.name)||!(kind==='complete'?root.type.pivot&&root.type.viewport:
                program.conversions.some(c=>c.name===name&&c.kind===kind)))throw Error('Unexpected query variant');
            const result=item.result?verifyQuery(item.result,environment):undefined;
            if(result&&(JSON.stringify(root.parameters)!==JSON.stringify(result.parameters)||
                JSON.stringify(root.type.columns)!==JSON.stringify(result.type.columns)||
                (kind==='complete'?result.type.container!=='table':result.type.result_kind!==kind)))throw Error('Inconsistent query variant');
            if(result){
                const [long,short]=kind==='complete'?[root,result]:[result,root];
                const steps=long.intent.steps;
                if((steps.at(-1) as {kind?:string})?.kind!==(kind==='complete'?'viewport':kind)||
                    canonicalIntent({...long.intent,steps:steps.slice(0,-1)})!==canonicalIntent(short.intent))
                    throw Error('Inconsistent query variant intent');
            }
            variants.set(item.name,{...item,result});
        }
        const failed=queries.some(q=>q.diagnostics.length);
        if(response.accepted===failed||response.accepted&&(program.outputs.some(name=>!roots.get(name))||queries.some(q=>q.blocked.length)))
            throw Error('Incomplete program proof');
        return {accepted:response.accepted,queries,variants};
    }
    const bind=createBinder(dialect);
    function decode(result:ReturnType<typeof verifyQuery>,source:QueryProgram,origins:InputOrigin[]){
        const {type,plan,dependencies,parameters,references,warnings}=result;
        const {constants,parameterTypes,...checked}=plan;
        const notices=warnings.map(({at,end,...diagnostic})=>{
            // AST offsets are UTF-16. Use the original transport span for byte locations.
            let startByte:number|undefined,endByte:number|undefined;
            for(const origin of origins){
                if(origin.key)continue;
                const node=origin.path.slice(1).reduce<any>((v,key)=>v?.[key],source);
                if(node?.at===at)startByte=origin.span.start;
                if(node?.end===end)endByte=origin.span.end;
                if(startByte!==undefined&&endByte!==undefined)break;
            }
            if(startByte===undefined||endByte===undefined||endByte<=startByte)throw Error('Missing source span for model warning');
            return {...diagnostic,locs:[{source:'<input>',start:{offset:startByte},end:{offset:endByte}}]};
        });
        const shape=checkedShape({...checked,...type},{constants,parameterTypes});
        return {shape,dependencies,parameters,references,warnings:notices};
    }
    if(contract.query_program_version===1){
        model.compileProgram=(program,origins)=>{
            const start=performance.now();
            const {queries,variants}=compileProgram(program,origins);
            stats.checkMs.push(performance.now()-start);
            const results:ReturnType<NonNullable<ModelCheckPort['compileProgram']>>=new Map();
            for(const item of queries){
                if(item.blocked.length)results.set(item.name,'blocked');
                else if(!item.result&&!item.diagnostics.length)results.set(item.name,'intermediate');
                else results.set(item.name,()=>{
                    if(!item.result)throw new ModelCheckFailure(item.diagnostics);
                    return {...decode(item.result,program,origins),variant(kind:string){
                        const choice=variants.get(`${item.name}#${kind}`);
                        if(!choice)throw Error('Missing query variant '+kind);
                        if(!choice.result)throw new ModelCheckFailure(choice.diagnostics);
                        return decode(choice.result,program,origins);
                    }};
                });
            }
            return results;
        };
    }
    function frontend(source:string,fragment=false){
        const start=performance.now();
        try{return resolve(fragment?'dari.queries':'dari.compile',{source,dialect});}
        finally{stats.checkMs.push(performance.now()-start);}
    }
    function loadQuery(result:Omit<CompiledQuery,'type'>&{evidence:CompiledQuery['type']},environment:QueryExternal[]){
        const verified=verifyQuery({...result,type:result.evidence},environment);
        const {constants,parameterTypes,...checked}=verified.plan;
        return checkedShape({...checked,...verified.type},{constants,parameterTypes});
    }
    return {model,bind,compileProgram,compileQueryAst,stats,contract,codecs,frontend,loadQuery,
        typesByLogical:parsed.typesByLogical,withMeasure:parsed.withMeasure,
        proofs(){return {contract,implementationId,dialect,virtualSubDatasets:resolvedVirtualSubDatasets,abstractDatasetUnions:resolvedAbstractDatasetUnions,relationPaths:resolvedRelationPaths,resolutions:[...resolutions]};},
        startProofs(){resolutions.clear();recording=true;},
        resetProofs(){resolutions.clear();recording=false;},
        checkWire(intentJson:string):WireTemplate{return request('ontology/model',{method:'transform',input:{intent:JSON.parse(intentJson),dialect,...(contract.default_max_rows!==undefined?{max_rows:contract.default_max_rows}:{})}});},
        close};
}


export function replayModel(proofs:ModelProofs){
    const resolutions=new Map(proofs.resolutions);
    return buildModelBridge((_method,input:any)=>{
        if(input.method==='contract')return proofs.contract;
        const key=JSON.stringify([input.method,input.input]);
        if(!resolutions.has(key))throw Error('Missing model resolution for '+input.method);
        return resolutions.get(key);
    },proofs.implementationId,proofs.dialect,undefined,undefined,proofs.virtualSubDatasets,proofs.abstractDatasetUnions,proofs.relationPaths);
}

// Binding needs only the target dialect and the checked statement. Execution
// workers do not instantiate a model compiler or replay proof requests.
export function createBinder(dialect:ModelDialect){
    return function bind(plan:unknown,parameters:unknown[],total=false,bindingTypes?:string[],viewport?:import('../../dari-core/src/model.ts').ViewportSlice){
            const {checked=plan as WireTemplate,constants,parameterTypes}=plan as {checked?:WireTemplate;constants:Map<number,unknown>;parameterTypes:Map<number,Type>};
            const bindings:any[]=[];
            const isOverview=!total&&viewport?.mode==='overview';
            const ovBuckets=isOverview?Math.max(1,Math.min(100,viewport!.buckets??80)):0;
            const ovWindow=isOverview?(viewport!.windowSize??0):0;
            const ovOffset=isOverview?viewport!.offset:0;
            if(isOverview){
                if(!checked.overview_sql)throw Error('Model transform does not provide overview SQL for this viewport');
                if(!Number.isSafeInteger(ovOffset)||ovOffset<0)throw Error('Overview offset must be a non-negative integer: '+ovOffset);
                if(!Number.isSafeInteger(ovWindow)||ovWindow<0)throw Error('Overview windowSize must be a non-negative integer: '+ovWindow);
            }
            const vpSlice=!total&&!isOverview&&checked.viewport?(viewport??{limit:checked.viewport.default_limit,offset:0}):undefined;
            if(vpSlice&&checked.viewport){
                if(!Number.isSafeInteger(vpSlice.limit)||vpSlice.limit<1||vpSlice.limit>checked.viewport.max_limit)throw Error('Viewport limit out of bounds: '+vpSlice.limit);
                if(!Number.isSafeInteger(vpSlice.offset)||vpSlice.offset<0)throw Error('Viewport offset must be a non-negative integer: '+vpSlice.offset);
            }
            function append(value:unknown,type?:Type){
                bindings.push(value);
                if(!bindingTypes)return;
                if(type)bindingTypes.push(storage(type).type);
                else if(typeof value==='string')bindingTypes.push('String');
                else if(typeof value==='boolean')bindingTypes.push('Bool');
                else if(typeof value==='number')bindingTypes.push(Number.isInteger(value)?'Int':'Float');
                else bindingTypes.push('Unknown');
            }
            // Scan SQL tokens: placeholders in quoted text/comments are not bindings.
            // PostgreSQL reuses `$n` handles, SQLite renders `?n` handles, and the protocol
            // adds `:__dari_n` parameters; UQL additionally renders bare positional `?` whose
            // values come from the occurrence-ordered `allocated` array in text order.
            const template=total?checked.total_sql:isOverview?checked.overview_sql:checked.sql;
            if(!template)throw Error(total?'Model transform contradicts published total row count capability':'Model transform missing SQL template');
            const positional=dialect==='Uql';
            const pattern=positional
                ?/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|--[^\n]*|\/\*[\s\S]*?\*\/|[?$](\d+)|:__dari_(?:epoch_)?(\d+)|:__dari_viewport_(limit|offset)|:__dari_overview_(offset|window|buckets)|\?/g
                :/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|[?$](\d+)|:__dari_(\d+)|:__dari_viewport_(limit|offset)|:__dari_overview_(offset|window|buckets)/g;
            const bindSql=(template:string, allocated:NonNullable<WireTemplate["bindings"]>):string=>{
                const positions=new Map<string,number>();
                let occurrences=0;
                const sql=template.replace(pattern,(token,constant,parameter,viewportParam,overviewParam)=>{
                if(overviewParam!==undefined){
                    if(!isOverview)throw Error('Unexpected overview parameter in non-overview query');
                    const value=overviewParam==='offset'?ovOffset:overviewParam==='window'?ovWindow:ovBuckets;
                    append(value,sharedTypes.Int);
                    positions.set(token,bindings.length);
                    return dialect==='Postgres'?'$'+bindings.length:'?';
                }
                if(viewportParam!==undefined){
                    if(!vpSlice)throw Error('Unexpected viewport parameter in non-viewport query');
                    const value=viewportParam==='limit'?vpSlice.limit:vpSlice.offset;
                    append(value,sharedTypes.Int);
                    positions.set(token,bindings.length);
                    return dialect==='Postgres'?'$'+bindings.length:'?';
                }
                if(constant===undefined&&parameter===undefined){
                    if(!positional||token!=='?')return token;
                    if(occurrences>=allocated.length)throw Error('Model transform contradicts published UQL bindings');
                    append(allocated[occurrences++]);
                    return '?';
                }
                const position=positions.get(token);
                if(dialect==='Postgres'&&position!==undefined)return '$'+position;
                const index=Number(parameter);
                const value=constant!==undefined?allocated[Number(constant)-1]:constants.has(index)?constants.get(index):parameters[index];
                if(value===undefined)throw Error('Missing model binding');
                let type=parameterTypes.get(index);
                const epoch=token.startsWith(':__dari_epoch_');
                if(epoch && (!type || (storage(type).type!=='DateTimeUtc' && type.name!=='Instant')))throw Error('Expected an Instant binding');
                const epochType:Type={...sharedTypes.Instant,wireStorage:'EpochMillis',codec:instantWireCodec('EpochMillis')};
                if(value instanceof DeferredParameter){
                    append(value,epoch?epochType:type);
                    positions.set(token,bindings.length);
                    return dialect==='Postgres'?'$'+bindings.length:'?';
                }
                if(type?.kind==='option')type=type.inner;
                const unwrapped=value?.tag==='None'?null:value?.tag==='Some'?value.value:value;
                let encoded=unwrapped;
                if(parameter!==undefined&&unwrapped!==null&&type?.codec){
                    try{
                        encoded=type.codec.encode(unwrapped);
                    }catch(error){
                        const actual=typeof unwrapped==='number'
                            ? Number.isSafeInteger(unwrapped)?'Int':'Float'
                            : typeof unwrapped==='string'?'String'
                            : typeof unwrapped==='boolean'?'Bool'
                            : Array.isArray(unwrapped)?'Array':'Object';
                        const expected=show(type);
                        const detail=error instanceof Error&&error.message!=='invalid model scalar'
                            ? ' ('+error.message+')' : '';
                        throw new TypeError('远端查询参数 '+(index+1)+' 无法编码为 '+expected+'，实际值类型为 '+actual+detail,{cause:error});
                    }
                }
                const nativeBoolean = (dialect === 'Postgres' || positional) &&
                    typeof unwrapped === 'boolean' && type?.name === 'Bool';
                if(epoch){
                    const millis=encoded===null?null:typeof encoded==='number'?encoded:Date.parse(String(encoded));
                    if(millis!==null&&!Number.isSafeInteger(millis))throw Error('Invalid Instant binding');
                    append(millis,epochType);
                }else append(nativeBoolean ? unwrapped : encoded,type);
                positions.set(token,bindings.length);
                return dialect==='Postgres'?'$'+bindings.length:'?';
                });
                if(positional&&occurrences!==allocated.length)throw Error('Model transform contradicts published UQL bindings');
                return sql;
            };
            const statement=(source:Statement)=>[...(source.prefix??[]),source]
                .map(part=>bindSql(part.sql,part.bindings??[])).join('');
            const effectivePrefix=isOverview?(checked.overview_prefix??checked.prefix):checked.prefix;
            const sql=statement({...checked,prefix:effectivePrefix,sql:template,bindings:total?checked.total_bindings??checked.bindings:checked.bindings});
            const rankSql=checked.pivot_rank?statement(checked.pivot_rank):undefined;
            return {sql,rankSql,bindings,columns:checked.columns.map(({logical,...column})=>column),max_rows:checked.pivot?.max_rows??checked.max_rows??undefined,pivot:checked.pivot??undefined,pivotPacked:checked.pivot_packed===true,isViewportPivot:Boolean(checked.viewport&&checked.pivot),isOverview,isPivotOverview:Boolean(isOverview&&checked.pivot),overviewPivotPacked:isOverview&&checked.overview_pivot_packed===true,overviewBuckets:ovBuckets,overviewNumericCols:checked.overview_numeric_cols??[],overviewAxisCols:checked.overview_axis_cols??[],boundary_tie:total?undefined:(checked.boundary_tie??undefined)};
    }
}

export function modelImplementationId(bytes:Uint8Array,dialect:ModelDialect){
    return createHash('sha256').update(bytes).update(dialect).digest('hex');
}
