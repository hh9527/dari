import {pivotSql} from './sqlite-pivot.ts';
import {DatabaseSync} from 'node:sqlite';
import {registerCalendarFunctions,registerSqliteRegexp} from '@local/dari-core';
import type {ModelCheckPort,ModelExecutionPort,Type} from '@local/dari-core';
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
  if(total||!query.pivot)return query;
  const {index,columns,values,max_rows,max_columns}=query.pivot;
  const sql=pivotSql(query.sql,{index,columns,values,maxRows:max_rows,maxColumns:max_columns,rankColumns:query.pivot.rank_columns,rankSql:query.rankSql},
    dialect==='Postgres'?'postgres':dialect==='Uql'?'uql':'sqlite',query.columns.find(column=>column.name===columns)?.type==='String');
  return {...query,sql};
 }
 const executor:ModelExecutionPort={contractId:checker.contractId,implementationId:checker.implementationId,execute(plan,parameters,includeTotal,viewport){
  const query=prepare(plan,parameters,false,undefined,viewport);
  if(uql&&!query.pivot){
   const page=uql.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   return {rows:page.rows,columns:query.columns,max_rows:query.max_rows,total:page.total};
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
   const axes=packed[0];
   if(Number(axes.row_count)>max_rows)throw Error('Pivot index exceeds max_rows ('+max_rows+')');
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
   return {rows:[],columns:query.columns,max_rows,pivot};
  }
  if(postgres){
   const result=postgres.read(query,includeTotal?prepare(plan,parameters,true):undefined);
   return {...result,columns:query.columns,max_rows:query.max_rows};
  }
  const readPage=()=>({rows:db!.prepare(query.sql).all(...query.bindings),columns:query.columns,max_rows:query.max_rows});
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
