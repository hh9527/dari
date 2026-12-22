import {pivotSql} from './sqlite-pivot.ts';
import {DatabaseSync} from 'node:sqlite';
import {registerCalendarFunctions,registerSqliteRegexp} from '@local/dari-core';
import type {ModelCheckPort,ModelExecutionPort,Type,BoundaryTieResult,SqlRow,OverviewBucket,OverviewStat} from '@local/dari-core';
import {openPostgres} from './postgres-executor.ts';
import {openModel,replayModel,type ModelProofs} from './telora-model.ts';
import {resolveDialect,type ModelDialect} from './dialect.ts';
import type {UqlExecutor} from './uql-executor.ts';
import {dariHost} from './dari-host.ts';
import {infoContracts} from './dari-info-contract.ts';
/** Trusted integration loaded by the independent DARI service/LSP, never by draft source. */
export async function createIntegration(options:{model?:string;database?:string;postgres?:string;postgresEnv?:string;checkOnly?:boolean;proofs?:ModelProofs;dialect?:ModelDialect;uql?:UqlExecutor}){
 if(!options.model&&!options.proofs)throw Error('DARI ontology integration requires model');
 const connectionString=options.postgres??(options.postgresEnv?process.env[options.postgresEnv]:undefined);
 if(options.postgresEnv&&!connectionString)throw Error('Missing PostgreSQL connection environment variable '+options.postgresEnv);
 if(options.database && connectionString)throw Error('Configure one remote database');
 const dialect=resolveDialect({dialect:options.dialect,postgres:!!connectionString || (!!options.checkOnly && options.dialect==='Postgres')});
 if(dialect==='Uql'&&!options.uql&&!options.checkOnly)throw Error('UQL dialect requires a UQL executor');
 if(options.proofs&&options.proofs.dialect!==dialect)throw Error('Execution dialect differs from checked model');
 const uql=dialect==='Uql'?options.uql:undefined;
 const bridge=await (options.proofs?replayModel(options.proofs):openModel(options.model!,dialect));
 const postgres=connectionString&&!options.checkOnly?openPostgres(connectionString):undefined;
 const checker:ModelCheckPort=bridge.model;
 let db:DatabaseSync|undefined;
 function prepare(plan:unknown,parameters:unknown[],total=false,bindingTypes?:string[],viewport?:import('@local/dari-core').ViewportSlice){
  const query=bridge.bind(plan,parameters,total,bindingTypes,viewport);
  if(total||query.isOverview||!query.pivot||query.pivotPacked)return query;
  const {index,columns,values,max_rows,max_columns}=query.pivot;
  const sql=pivotSql(query.sql,{index,columns,values,maxRows:max_rows!,maxColumns:max_columns,rankColumns:query.pivot.rank_columns,rankSql:query.rankSql},
    dialect==='Postgres'?'postgres':dialect==='Uql'?'uql':'sqlite',query.columns.find(column=>column.name===columns)?.type==='String');
  return {...query,sql};
 }
 function toNullableNum(v:unknown):number|null{
  if(v===null||v===undefined||v==='')return null;
  const n=Number(v);
  return Number.isFinite(n)?n:null;
 }
 function decodeOverviewRows(rawRows:SqlRow[],query:{isPivotOverview:boolean;overviewNumericCols:string[];overviewAxisCols:string[]}):OverviewBucket[]{
  if(query.isPivotOverview){
   const byBucket=new Map<number,OverviewBucket>();
   for(const row of rawRows){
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
    if(row.pivot_key!==null&&row.pivot_key!==undefined){
     const stat:OverviewStat={
      min:toNullableNum(row.min_v),
      avg:toNullableNum(row.avg_v),
      max:toNullableNum(row.max_v),
      count:Number(row.cnt_v??0),
     };
     entry.series![String(row.pivot_key)]=stat;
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
 function finalizeBoundaryTie(rawRows:SqlRow[],columns:{name:string}[],spec?:{limit:number;keys:string[];display_keys:string[]}):{rows:SqlRow[];boundaryTie?:BoundaryTieResult}{
  if(!spec)return {rows:rawRows,boundaryTie:undefined};
  const hasExtra=rawRows.length>spec.limit;
  const tied=hasExtra&&spec.keys.every(key=>{
   const a=rawRows[spec.limit-1][key],b=rawRows[spec.limit][key];
   return (a==null&&b==null)||a===b;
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
 const executor:ModelExecutionPort={contractId:checker.contractId,implementationId:checker.implementationId,execute(plan,parameters,includeTotal,viewport){
  const query=prepare(plan,parameters,false,undefined,viewport);
  if(query.isOverview){
   if(uql){
    const page=uql.read(query,includeTotal?prepare(plan,parameters,true):undefined);
    return {rows:[],columns:query.columns,max_rows:query.max_rows,overview:decodeOverviewRows(page.rows,query),total:page.total};
   }
   if(!postgres&&!options.database)throw Error('Remote IC execution requires a database path');
   if(!postgres&&!db){
    const connection=new DatabaseSync(options.database!,{readOnly:true});
    const functions={registerFunction:connection.function.bind(connection)};
    registerCalendarFunctions(functions);
    registerSqliteRegexp(functions);
    db=connection;
   }
   if(postgres){
    const result=postgres.read(query,includeTotal?prepare(plan,parameters,true):undefined);
    return {rows:[],columns:query.columns,max_rows:query.max_rows,overview:decodeOverviewRows(result.rows,query),total:result.total};
   }
   if(!includeTotal){
    const raw=db!.prepare(query.sql).all(...query.bindings);
    return {rows:[],columns:query.columns,max_rows:query.max_rows,overview:decodeOverviewRows(raw,query)};
   }
   const count=prepare(plan,parameters,true);
   db!.exec('SAVEPOINT dari_total_rows');
   try{
    const raw=db!.prepare(query.sql).all(...query.bindings);
    const total=db!.prepare(count.sql).get(...count.bindings)?.total;
    return {rows:[],columns:query.columns,max_rows:query.max_rows,overview:decodeOverviewRows(raw,query),total:typeof total==='number'?total:Number(total??0)};
   }finally{
    db!.exec('RELEASE dari_total_rows');
   }
  }
  if(uql&&!query.pivot){
   const page=uql.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   const {rows,boundaryTie}=finalizeBoundaryTie(page.rows,query.columns,query.boundary_tie);
   return {rows,columns:query.columns,max_rows:query.max_rows,total:page.total,...(boundaryTie?{boundaryTie}:{})};
  }
  if(!uql&&!postgres&&!options.database)throw Error('Remote IC execution requires a database path');
  if(!uql&&!postgres&&!db){
   const connection=new DatabaseSync(options.database!,{readOnly:true});
   const functions={registerFunction:connection.function.bind(connection)};
   registerCalendarFunctions(functions);
   registerSqliteRegexp(functions);
   db=connection;
  }
  if(query.pivot){
   const {max_rows,max_columns}=query.pivot;
   const packed=uql?uql.read(query).rows:postgres?postgres.read(query).rows:db!.prepare(query.sql).all(...query.bindings);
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
   return {rows:[],columns:query.columns,max_rows:query.max_rows??max_rows,pivot,...(query.isViewportPivot?{total:rowCount}:{})};
  }
  if(postgres){
   const result=postgres.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   const {rows,boundaryTie}=finalizeBoundaryTie(result.rows,query.columns,query.boundary_tie);
   return {...result,rows,columns:query.columns,max_rows:query.max_rows,...(boundaryTie?{boundaryTie}:{})};
  }
  const readPage=()=>{
   const raw=db!.prepare(query.sql).all(...query.bindings);
   const {rows,boundaryTie}=finalizeBoundaryTie(raw,query.columns,query.boundary_tie);
   return {rows,columns:query.columns,max_rows:query.max_rows,...(boundaryTie?{boundaryTie}:{})};
  };
  if(!includeTotal)return readPage();
  const count=prepare(plan,parameters,true);
  db!.exec('SAVEPOINT dari_total_rows');
  try{
   const page=readPage();
   const total=db!.prepare(count.sql).get(...count.bindings)?.total;
   return {...page,total:typeof total==='number'?total:undefined};
  }finally{
   db!.exec('RELEASE dari_total_rows');
  }
 }};
 const scalar=(name:string):Type=>({kind:'scalar',name});
 const proofCapture: {startProofs():void; resetProofs():void; proofs():ModelProofs}=bridge;
 return {checker,executor,modelAbiTimeout:()=>bridge.stats.timeout?.modelAbiOperation,prepare(plan:unknown,parameters:unknown[],total=false):{sql:string;bindings:unknown[];bindingTypes:string[]}{
  const bindingTypes:string[]=[];
  const {sql,bindings}=prepare(plan,parameters,total,bindingTypes);
  return {sql,bindings,bindingTypes};
 },bridge:proofCapture,options:{host:dariHost,contextContractId:'dari-context/v2',contextType:{kind:'schema',fields:{now:scalar('Instant'),epochMillis:scalar('Instant'),timeZone:{kind:'option',inner:scalar('String')}}}},inspect:(points:unknown)=>{
  if(!Array.isArray(points))throw Error('inspect expects a list of knowledge points');return infoContracts(bridge.model,points);
 },close:async()=>{db?.close();await Promise.all([postgres?.close(),uql?.close(),bridge.close()]);}};
}
