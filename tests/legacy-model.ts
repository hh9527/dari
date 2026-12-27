// Migration oracle for the old TypeScript checker. Never imported by published packages.
import {builtinTypes,canonicalIntent,ModelCheckFailure,type ModelCheckPort,type InputOrigin,type Node} from '@local/dari-core';
import {buildModelSession,openModelSession,type WireTemplate,type QueryExternal,type Outcome,type CompiledQuery} from '../packages/dari-model/src/telora-model.ts';
import {integrateModel,configuration} from '../packages/dari-model/src/dari-integration.ts';
import type {ModelDialect} from '../packages/dari-model/src/dialect.ts';

type QueryProgram={
    queries:{name:string;ast:Node}[];
    environment:QueryExternal[];
    outputs:string[];
    conversions:{name:string;kind:string}[];
    projections?:{name:string;source:string;member:string;optional:boolean}[];
};
type ModelProofs = ReturnType<ReturnType<typeof attachLegacy>['proofs']>;
function attachLegacy(session:Awaited<ReturnType<typeof buildModelSession>>){
    const {bridge,request,implementationId,dialect,verifyQuery,checkedShape,
        resolvedVirtualSubDatasets,resolvedAbstractDatasetUnions,resolvedRelationPaths}=session;
    const {model,contract,stats}=bridge;
    let recording=false;
    const resolutions=new Map<string,unknown>();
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
    function compileProgram(program:QueryProgram,origins:InputOrigin[]=[]){
        const input={...program,version:1,dialect,max_rows:contract.default_max_rows??null};
        const response:{accepted:boolean;queries:Outcome<CompiledQuery>[];variants:Outcome<CompiledQuery>[]}=resolve('compile_program',input,origins);
        if(response.queries.length!==program.queries.length)
            throw Error('Incomplete program proof');
        // Legacy fixtures describe parameters by logical name only. Supply the
        // verified environment locally without changing the recorded request.
        const environment:QueryExternal[]=program.environment.map(entry=>{
            const {logical}=entry;
            const storage=contract.types.find(t=>t.logical===logical)?.storage??logical;
            const type=entry.type??builtinTypes[logical]??model.quantityTypes?.[logical]??
                bridge.decodeScalar({...entry,storage});
            return {...entry,type};
        });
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
                environment.push({name,logical:col.logical,nullable:lift||col.nullable,
                    type:bridge.decodeScalar({...col,storage:col.type,nullable:!!col.nullable})});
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
    return {...bridge,compileProgram,compileQueryAst,
        proofs(){return {contract,implementationId,dialect,virtualSubDatasets:resolvedVirtualSubDatasets,abstractDatasetUnions:resolvedAbstractDatasetUnions,relationPaths:resolvedRelationPaths,resolutions:[...resolutions]};},
        startProofs(){resolutions.clear();recording=true;},
        resetProofs(){resolutions.clear();recording=false;},
        checkWire(intentJson:string):WireTemplate{return request('ontology/model',{method:'transform',input:{intent:JSON.parse(intentJson),dialect,...(contract.default_max_rows!==undefined?{max_rows:contract.default_max_rows}:{})}});},
    };
}

export async function openModel(artifact:string,dialect:ModelDialect='Sqlite'){
    return attachLegacy(await openModelSession(artifact,dialect));
}

export function replayModel(proofs:ModelProofs){
    const resolutions=new Map(proofs.resolutions);
    return buildModelSession((_method,input:any)=>{
        if(input.method==='contract')return proofs.contract;
        const key=JSON.stringify([input.method,input.input]);
        if(!resolutions.has(key))throw Error('Missing model resolution for '+input.method);
        return resolutions.get(key);
    },proofs.implementationId,proofs.dialect,undefined,undefined,proofs.virtualSubDatasets,proofs.abstractDatasetUnions,proofs.relationPaths).then(attachLegacy);
}

export async function createIntegration(options:Parameters<typeof configuration>[0]&{proofs?:ModelProofs}){
    const config=configuration(options);
    if(options.proofs&&options.proofs.dialect!==config.dialect)throw Error('Execution dialect differs from checked model');
    const bridge=await (options.proofs?replayModel(options.proofs):openModel(options.model!,config.dialect));
    return {...integrateModel(options,config,bridge),bridge};
}
