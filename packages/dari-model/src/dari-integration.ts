import {DiagnosticFailure} from '@local/dari-core';
import {frontendProgram,type AnalysisLayout} from './frontend.ts';
import {closeSync,fstatSync,openSync,readFileSync,type BigIntStats} from 'node:fs';
import {loadArtifact,validateArtifact} from './artifact-loader.ts';
import {activate,sealArtifact,openArtifact,type ActiveProgram,type Generated,type CompiledProgram} from './program.ts';
import type {Program,SourceHints,ModelCheckPort,ModelExecutionPort,Type,BoundaryTieResult,SqlRow,OverviewBucket,OverviewStat} from '@local/dari-core';
import {openPostgres,type PostgresExecutor} from './postgres-executor.ts';
import {openSqlite,type SqliteExecutor} from './sqlite-executor.ts';
import {openModel,createBinder,modelImplementationId} from './telora-model.ts';
import {resolveDialect,type ModelDialect} from './dialect.ts';
import type {UqlExecutor,UqlQuery,UqlResultColumn} from './uql-executor.ts';
import {dariHost} from './dari-host.ts';
import {infoContracts} from './dari-info-contract.ts';
/** Trusted integration loaded by the independent DARI service/LSP, never by draft source. */
export type ProgramSummary=Pick<Program,'source'|'types'|'references'|'treeNodes'|'warnings'>&{clientTimeZones:readonly {asset:string;at:number}[];declarations:Map<string,{type:Type;internal?:boolean;maxRows?:number;keyColumns?:readonly string[]}>};
type Options={model?:string;database?:string;postgres?:string;postgresEnv?:string;checkOnly?:boolean;dialect?:ModelDialect;uql?:UqlExecutor;sqlite?:SqliteExecutor;postgresExecutor?:PostgresExecutor};
export async function createIntegration(options:Options){
 if(!options.model)throw Error('DARI ontology integration requires model');
 const config=configuration(options);
 return integrateModel(options,config,await openModel(options.model,config.dialect));
}

export function integrateModel(options:Options,{dialect,connectionString}:ReturnType<typeof configuration>,bridge:Awaited<ReturnType<typeof openModel>>){
 const checker:ModelCheckPort=bridge.model;
 const execution=executionPorts(options,dialect,connectionString,checker);
 const scalar=(name:string):Type=>({kind:'scalar',name});
 const settings={host:dariHost,contextContractId:'dari-context/v2',contextType:{kind:'schema',fields:{now:scalar('Instant'),epochMillis:scalar('Instant'),timeZone:{kind:'option',inner:scalar('String')}}}};
 function summary({source,bindings,types,references,treeNodes,warnings}:AnalysisLayout,generated?:Generated):ProgramSummary{
  const declarations=new Map([...bindings].map(([name,{type,internal,result}])=>[name,{type,internal,maxRows:result?.maxRows,keyColumns:result?.keyColumns}]));
  const clientTimeZones=Object.entries(generated?.manifest.nodes??{}).flatMap(([asset,node])=>
   node.reads.includes('context.ClientTz')?[{asset,at:bindings.get(asset)?.at??0}]:[]);
  return {source,clientTimeZones,declarations,types,references,treeNodes,warnings};
 }
 function checked(source:string){
  if(typeof source!=='string'||Buffer.byteLength(source)>262144)throw Error('Expected source up to 256 KiB');
  const {program,generated}=frontendProgram(source,bridge,settings);
  if(!generated)throw Error('Missing generated program');
  return {program,generated};
 }
 function runtimeLayout({references,treeNodes,types,...layout}:AnalysisLayout,generated:Generated){
  const used=new Map<string,Type>();
  const names=generated.manifest.type_names;
  if(!Array.isArray(names)||names.some(name=>typeof name!=='string'))throw Error('Invalid runtime type names');
  for(const name of names){
   const type=types.get(name);
   if(type?.kind==='nominal')used.set(name,type);
  }
  const {nodes,plans}=generated.manifest;
  const bindings=new Map([...layout.bindings].filter(([id,b])=>b.kind==='model'?Object.hasOwn(plans,id):Object.hasOwn(nodes,id)));
  // A total-only demand still uses the source's viewport metadata and cache key.
  for(const id of Object.keys(plans)){
   const slot=bindings.get(id)!;
   if(!bindings.has(slot.owner))bindings.set(slot.owner,slot);
  }
  const presentation=new Map([...layout.presentation].filter(([,c])=>Object.hasOwn(nodes,c.owner)));
  return {...layout,bindings,presentation,types:used};
 }
 function checkProgram(source:string):ActiveProgram{
  const {program,generated}=checked(source);
  return activate(runtimeLayout(program,generated),loadArtifact(generated,{contract_id:checker.contractId,dialect}));
 }
 function compileWithSummary(source:string){
  const {program,generated}=checked(source);
  return {artifact:sealArtifact(runtimeLayout(program,generated),generated,dialect,bridge.contract.codec_descriptors,bridge.codecs),summary:summary(program,generated)};
 }
 return {...execution,checker,checkProgram,compileWithSummary,checkSummary(source:string){
  if(typeof source!=='string'||Buffer.byteLength(source)>262144)throw Error('Expected source up to 256 KiB');
  const {program,generated}=frontendProgram(source,bridge,settings,undefined,undefined,true);
  if(!generated)throw Error('Missing generated program');
  validateArtifact(generated,{contract_id:checker.contractId,dialect});
  return summary(program,generated);
 },previewProgram(source:string){
  const program=checkProgram(source);
  const queries=Object.keys(program.execution!.manifest.plans).map(id=>{
   const binding=program.bindings.get(id)!;
   return {id,at:binding.at,plan:program.statement(id),includeTotal:!!binding.includeTotal};
  });
  return {program,queries};
 },modelAbiTimeout:()=>bridge.stats.timeout?.modelAbiOperation,
  analyzeProgram(source:string){
   if(typeof source!=='string'||Buffer.byteLength(source)>262144)throw Error('Expected source up to 256 KiB');
   const partialTypes=new Map<string,Type>(),sourceHints:SourceHints=new Map();
   try{
    const {program,generated}=frontendProgram(source,bridge,settings,partialTypes,sourceHints);
    return {summary:summary(program,generated),sourceHints,diagnostics:[]};
   }catch(error){if(error instanceof DiagnosticFailure)return {diagnostics:error.diagnostics,partialTypes,sourceHints};throw error;}
  },
  compile(source:string){return compileWithSummary(source).artifact;},
  bridge:{stats:bridge.stats},options:settings,inspect:(points:unknown)=>{
  if(!Array.isArray(points))throw Error('inspect expects a list of knowledge points');return infoContracts(bridge.model,points);
 },close:async()=>{await Promise.all([execution.close(),bridge.close()]);}};
}

export function configuration(options:Options){
 const connectionString=options.postgres??(options.postgresEnv?process.env[options.postgresEnv]:undefined);
 if(options.postgresEnv&&!connectionString&&!options.postgresExecutor)throw Error('Missing PostgreSQL connection environment variable '+options.postgresEnv);
 if(options.database && connectionString)throw Error('Configure one remote database');
 const dialect=resolveDialect({dialect:options.dialect,postgres:!!connectionString || !!options.postgresExecutor || (!!options.checkOnly && options.dialect==='Postgres')});
 if(dialect==='Uql'&&!options.uql&&!options.checkOnly)throw Error('UQL dialect requires a UQL executor');
 return {dialect,connectionString};
}

// Per isolate, cache only digests. Reopen even on hits to check access and
// bind the version to the same descriptor used for reading on a miss.
const modelIds=new Map<string,string>();
const modelIdLimit=16;
function fileVersion(s:BigIntStats,dialect:ModelDialect){
 return [dialect,s.dev,s.ino,s.birthtimeNs,s.size,s.mtimeNs,s.ctimeNs].join(':');
}
function fileImplementationId(path:string,dialect:ModelDialect){
 const fd=openSync(path,'r');
 try{
  const stat=fstatSync(fd,{bigint:true});
  if(!stat.isFile())throw Error('Expected a regular model file');
  const key=fileVersion(stat,dialect);
  // Do not memoize within the current timestamp tick, even on filesystems
  // with one-second ctime granularity. mtime alone can be restored by a writer.
  const stable=stat.ino!==0n&&stat.ctimeNs>0n&&stat.ctimeNs/1000000n+1000n<BigInt(Date.now());
  if(stable){
   const hit=modelIds.get(key);
   if(hit!==undefined){
    modelIds.delete(key);
    modelIds.set(key,hit);
    return hit;
   }
  }
  const bytes=readFileSync(fd);
  if(BigInt(bytes.length)!==stat.size||fileVersion(fstatSync(fd,{bigint:true}),dialect)!==key)
   throw Error('Model file changed while reading');
  const id=modelImplementationId(bytes,dialect);
  if(stable){
   if(modelIds.size>=modelIdLimit)modelIds.delete(modelIds.keys().next().value!);
   modelIds.set(key,id);
  }
  return id;
 }finally{closeSync(fd);}
}

// Only internal worker messages supply compiled programs. Never interpret a
// client-provided service request as a plan or as a codec registration.
export function finalizeBoundaryTie(rawRows:SqlRow[],columns:{name:string}[],spec?:{limit:number;keys:string[];display_keys:string[]}):{rows:SqlRow[];boundaryTie?:BoundaryTieResult}{
  if(!spec)return {rows:rawRows,boundaryTie:undefined};
  const hasExtra=rawRows.length>spec.limit;
  const tied=hasExtra&&spec.keys.every(key=>{
   const rowA=rawRows[spec.limit-1];
   const rowB=rawRows[spec.limit];
   if(!Object.prototype.hasOwnProperty.call(rowA,key)||rowA[key]===undefined){
    throw Error(`Boundary tie probe missing column '${key}' at rank ${spec.limit}`);
   }
   if(!Object.prototype.hasOwnProperty.call(rowB,key)||rowB[key]===undefined){
    throw Error(`Boundary tie probe missing column '${key}' at rank ${spec.limit+1}`);
   }
   const a=rowA[key],b=rowB[key];
   return (a===null&&b===null)||a===b;
  });
  const allowed=new Set(columns.map(c=>c.name));
  const rows=rawRows.slice(0,spec.limit).map(row=>{
   const keys=Object.keys(row);
   if(keys.every(k=>allowed.has(k)))return row;
   const cleaned:SqlRow={};
   for(const k of keys)if(allowed.has(k))cleaned[k]=row[k];
   return cleaned;
  });
  return {rows,boundaryTie:{tied,rank:spec.limit,keys:spec.display_keys}};
}
export function createExecution(options:Options,artifact:CompiledProgram,source?:string,implementationId?:string){
 const {dialect,connectionString}=configuration(options);
 // A pathless caller must supply a trusted identity from its compiler.
 // Neither an explicit ID nor the artifact may override a configured file.
 if(options.model!==undefined){
  const actual=fileImplementationId(options.model,dialect);
  if(implementationId!==undefined&&implementationId!==actual)throw Error('Model implementation identity mismatch');
  implementationId=actual;
 }
 if(!implementationId)throw Error('Execution requires a model identity');
 const program=openArtifact(artifact,source,dialect,implementationId,dariHost,'dari-context/v2');
 const identity={contractId:program.modelContractId!,implementationId};
 return {...executionPorts(options,dialect,connectionString,identity),program};
}

function executionPorts(options:Options,dialect:ModelDialect,connectionString:string|undefined,checker:Pick<ModelCheckPort,'contractId'|'implementationId'>){
 const prepare=createBinder(dialect);
 const uql=dialect==='Uql'?options.uql:undefined;
 const ownedPostgres=!options.postgresExecutor&&connectionString&&!options.checkOnly?openPostgres(connectionString):undefined;
 const postgres=options.postgresExecutor??ownedPostgres;
 let ownedSqlite:SqliteExecutor|undefined;
 const getSqlite=()=>{
  if(options.sqlite)return options.sqlite;
  if(!options.database)throw Error('Remote IC execution requires a database path');
  return ownedSqlite??=openSqlite(options.database);
 };
 type PreparedQuery=ReturnType<typeof prepare>;
 function uqlColumn(query:PreparedQuery,name:string):UqlResultColumn {
  const result=query.columns.find(c=>c.name===name);
  if(!result)throw Error('UQL page references an unchecked column: '+name);
  return result;
 }
 const integer=(name:string,nullable=false):UqlResultColumn=>({name,type:'Int',nullable});
 function uqlPivotPage(query:PreparedQuery,pivot:NonNullable<PreparedQuery['pivot']>):UqlQuery {
  const axis=uqlColumn(query,pivot.index);
  const key=uqlColumn(query,pivot.columns);
  const value=uqlColumn(query,pivot.values);
  const columns:UqlResultColumn[]=[{...axis,name:'pivot_index',nullable:true}];
  for(let slot=0;slot<pivot.max_columns;slot++){
   columns.push({...key,name:'k'+slot,nullable:true},{...value,name:'v'+slot,nullable:true});
  }
  columns.push(...['row_count','column_count','null_axes','duplicate_coordinates'].map(name=>integer(name)));
  if(query.isViewportPivot&&pivot.rank_columns)columns.push(integer('candidate_count'));
  return {sql:query.sql,bindings:query.bindings,columns,max_rows:query.max_rows};
 }
 function uqlOverviewPage(query:PreparedQuery):UqlQuery{
  const column=(name:string)=>uqlColumn(query,name);
  const metrics=(value:UqlResultColumn,min:string,avg:string,max:string,count:string,nullableCount=false):UqlResultColumn[]=>[
   {...value,name:min,nullable:true}, {name:avg,type:'Float',nullable:true}, {...value,name:max,nullable:true}, {...integer(count),nullable:nullableCount},
  ];
  const packedNullable=Boolean(query.overviewPivotPacked);
  const columns=['bucket','bucket_count','first_pos','last_pos'].map(name=>integer(name,packedNullable));
  let maxRows=query.overviewBuckets;
  if(query.pivot){
   const {index,columns:series,values,max_columns}=query.pivot;
   const axis=column(index),key=column(series),value=column(values);
   columns.push({...axis,name:'first_index',nullable:packedNullable||axis.nullable},{...axis,name:'last_index',nullable:packedNullable||axis.nullable});
   if(query.overviewPivotPacked){
    columns.push(integer('series_count',true),integer('column_count'),integer('null_axes'),integer('duplicate_coordinates'));
    if(query.pivot.rank_columns)columns.push(integer('candidate_count'));
    for(let slot=0;slot<max_columns;slot++){
     columns.push({...key,name:'k'+slot,nullable:true},...metrics(value,'min'+slot,'avg'+slot,'max'+slot,'cnt'+slot,true));
    }
   }else{
    maxRows*=max_columns;
    columns.push({...key,name:'pivot_key'},...metrics(value,'min_v','avg_v','max_v','cnt_v'));
   }
  }else{
   for(const name of query.overviewAxisCols){
    const axis=column(name);
    columns.push({...axis,name:'first__'+name},{...axis,name:'last__'+name});
   }
   for(const name of query.overviewNumericCols){
    columns.push(...metrics(column(name),'min__'+name,'avg__'+name,'max__'+name,'cnt__'+name));
   }
  }
  return {sql:query.sql,bindings:query.bindings,columns,max_rows:maxRows};
 }
 function toNullableNum(v:unknown):number|null{
  if(v===null||v===undefined||v==='')return null;
  const n=Number(v);
  return Number.isFinite(n)?n:null;
 }
 function requireAxisCount(row:SqlRow,name:string):number{
  const raw=row[name];
  if(raw===undefined||raw===null||raw===''||typeof raw==='boolean')throw Error('Pivot overview is missing required axes validation metadata: '+name);
  const n=Number(raw);
  if(!Number.isSafeInteger(n)||n<0)throw Error('Pivot overview has invalid axes validation metadata: '+name);
  return n;
 }
 function decodeOverviewRows(rawRows:SqlRow[],query:PreparedQuery):OverviewBucket[]{
  if(query.isPivotOverview){
   const byBucket=new Map<number,OverviewBucket>();
   const maxColumns=query.pivot!.max_columns;
   if(query.overviewPivotPacked){
    if(rawRows.length===0)throw Error('Pivot overview is missing required axes validation metadata');
    const first=rawRows[0];
    const nullAxes=requireAxisCount(first,'null_axes');
    const dupCoords=requireAxisCount(first,'duplicate_coordinates');
    const colCount=requireAxisCount(first,'column_count');
    if(nullAxes>0)throw Error('Pivot overview contains null axis values');
    if(dupCoords>0)throw Error('Pivot overview contains duplicate coordinates');
    if(colCount>maxColumns)throw Error('Pivot overview columns exceed max_columns ('+maxColumns+')');
   }
   for(const row of rawRows){
    if(query.overviewPivotPacked&&(row.bucket===null||row.bucket===undefined))continue;
    const bucket=Number(row.bucket);
    let entry=byBucket.get(bucket);
    if(!entry){
     entry={
      bucket,
      count:Number(row.bucket_count??0),
      first_pos:Number(row.first_pos??0),
      last_pos:Number(row.last_pos??0),
      first_index:row.first_index,
      last_index:row.last_index,
      series:{},
     };
     byBucket.set(bucket,entry);
    }
    const addSeries=(key:unknown,min:unknown,avg:unknown,max:unknown,count:unknown)=>{
     if(key===null||key===undefined)return;
     const stat:OverviewStat={min:toNullableNum(min),avg:toNullableNum(avg),max:toNullableNum(max),count:Number(count??0)};
     Object.defineProperty(entry.series!,String(key),{value:stat,enumerable:true,configurable:true,writable:true});
    };
    if(query.overviewPivotPacked){
     const seriesCount=Number(row.series_count);
     if(!Number.isSafeInteger(seriesCount)||seriesCount<1||seriesCount>maxColumns)throw Error('Pivot overview columns exceed max_columns ('+maxColumns+')');
     for(let slot=0;slot<seriesCount;slot++){
      addSeries(row['k'+slot],row['min'+slot],row['avg'+slot],row['max'+slot],row['cnt'+slot]);
     }
    }else{
     addSeries(row.pivot_key,row.min_v,row.avg_v,row.max_v,row.cnt_v);
    }
   }
   return [...byBucket.values()].sort((a,b)=>a.bucket-b.bucket);
  }
  return rawRows.map(row=>{
   const axis:Record<string,{first:unknown;last:unknown}>={};
   for(const col of query.overviewAxisCols){
    axis[col]={first:row['first__'+col],last:row['last__'+col]};
   }
   const metrics:Record<string,OverviewStat>={};
   for(const col of query.overviewNumericCols){
    metrics[col]={
     min:toNullableNum(row['min__'+col]),
     avg:toNullableNum(row['avg__'+col]),
     max:toNullableNum(row['max__'+col]),
     count:Number(row['cnt__'+col]??0),
    };
   }
   return {
    bucket:Number(row.bucket),
    count:Number(row.bucket_count??0),
    first_pos:Number(row.first_pos??0),
    last_pos:Number(row.last_pos??0),
    axis,
    metrics,
   };
  });
 }
 function candidateCount(rows:SqlRow[]){
  const count=rows[0]?.candidate_count;
  if(count===undefined)return {};
  const candidateCount=Number(count);
  if(!Number.isSafeInteger(candidateCount)||candidateCount<0)throw Error('Invalid pivot candidate count');
  return {candidateCount};
 }
 const executor:ModelExecutionPort={contractId:checker.contractId,implementationId:checker.implementationId,async execute(plan,parameters,includeTotal,viewport){
  const query=prepare(plan,parameters,false,undefined,viewport);
  if(query.isOverview){
   if(uql){
    const page=await uql.read(uqlOverviewPage(query),includeTotal?prepare(plan,parameters,true):undefined);
    return {rows:[],columns:query.columns,max_rows:query.max_rows,...candidateCount(page.rows),overview:decodeOverviewRows(page.rows,query),total:page.total};
   }
   if(postgres){
    const result=await postgres.read(query,includeTotal?prepare(plan,parameters,true):undefined);
    return {rows:[],columns:query.columns,max_rows:query.max_rows,...candidateCount(result.rows),overview:decodeOverviewRows(result.rows,query),total:result.total};
   }
   const result=await getSqlite().read(query,includeTotal?prepare(plan,parameters,true):undefined);
   return {rows:[],columns:query.columns,max_rows:query.max_rows,...candidateCount(result.rows),overview:decodeOverviewRows(result.rows,query),...(includeTotal?{total:result.total}:{})};
  }
  if(uql&&!query.pivot){
   const page=await uql.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   const {rows,boundaryTie}=finalizeBoundaryTie(page.rows,query.columns,query.boundary_tie);
   return {rows,columns:query.columns,max_rows:query.max_rows,total:page.total,...(boundaryTie?{boundaryTie}:{})};
  }
  if(query.pivot){
   const {max_rows,max_columns}=query.pivot;
   const packed=uql?(await uql.read(uqlPivotPage(query,query.pivot))).rows:postgres?(await postgres.read(query)).rows:(await getSqlite().read(query)).rows;
   if(!packed.length)return {rows:[],columns:query.columns,max_rows:query.max_rows??max_rows,pivot:[],...(query.isViewportPivot?{total:0}:{})};
   const axes=packed[0];
   const rowCount=Number(axes.row_count);
   if(!query.isViewportPivot&&max_rows!==undefined&&rowCount>max_rows)throw Error('Pivot index exceeds max_rows ('+max_rows+')');
   if(Number(axes.column_count)>max_columns)throw Error('Pivot columns exceed max_columns ('+max_columns+')');
   if(Number(axes.null_axes)||Number(axes.duplicate_coordinates))throw Error('Pivot requires unique coordinates with nonnullable axes');
   const pivot=packed.filter(row=>row.pivot_index!=null).map(row=>{
    if(!uql)return {index:row.pivot_index,cells:JSON.parse(String(row.cells))};
    const cells=[];
    for(let i=0;i<Number(axes.column_count);i++){
     const key=row['k'+i];
     if(key!=null)cells.push([key,row['v'+i]]);
    }
    return {index:row.pivot_index,cells};
   });
   return {rows:[],columns:query.columns,max_rows:query.max_rows??max_rows,pivot,...candidateCount(packed),...(query.isViewportPivot?{total:rowCount}:{})};
  }
  if(postgres){
   const result=await postgres.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   const {rows,boundaryTie}=finalizeBoundaryTie(result.rows,query.columns,query.boundary_tie);
   return {...result,rows,columns:query.columns,max_rows:query.max_rows,...(boundaryTie?{boundaryTie}:{})};
  }
  const result=await getSqlite().read(query,includeTotal?prepare(plan,parameters,true):undefined);
  const {rows,boundaryTie}=finalizeBoundaryTie(result.rows,query.columns,query.boundary_tie);
  return {rows,columns:query.columns,max_rows:query.max_rows,...(includeTotal?{total:result.total}:{}),...(boundaryTie?{boundaryTie}:{})};
 }};
 return {executor,prepare(plan:unknown,parameters:unknown[],total=false):{sql:string;bindings:unknown[];bindingTypes:string[]}{
  const bindingTypes:string[]=[];
  const {sql,bindings}=prepare(plan,parameters,total,bindingTypes);
  return {sql,bindings,bindingTypes};
 },close:async()=>{await Promise.all([ownedSqlite?.close(),ownedPostgres?.close(),uql?.close()]);}};
}
