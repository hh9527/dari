import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {resolve,resolveWidgetViewport} from '@local/dari-core';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';
import {openUqlReferenceExecutor} from './uql-reference-executor.ts';

const model=process.argv[2]??fileURLToPath(new URL('../../lab-ontology/dist/ontology_ic.wasm',import.meta.url));
const dir=mkdtempSync(join(tmpdir(),'pivot-series-'));
const database=join(dir,'sample.sqlite');
const source=(viewport:boolean)=>`data grid=query! {from(ic::PHYSICAL_LINK as l)
  |> filter(is_some(l.created_from)) |> project({stamp:l.name,origin:l.created_from})
  |> group_by({stamp:$.stamp,origin:$.origin}) |> project({stamp:$.stamp,origin:$.origin,n:count()})
  ${viewport?'':'|> order_by(asc($.stamp),asc($.origin)) |> top(6)'}
  |> pivot({index:$.stamp,columns:$.origin,values:$.n,max_columns:3,rank_columns:[desc(sum($.n)),asc($.origin)]})
  ${viewport?'|> fit_to_view()':''}
}; answer tree! {Answer [LineChart(data=grid)${viewport?'':',Table(data=grid)'}]};`;
const expected=['Lldp','Sbs','Cdp'];
const numeric=(viewport:boolean)=>`data grid=query! {from(ic::PHYSICAL_LINK as l)
  |> group_by({stamp:l.name}) |> project({stamp:$.stamp,amount:count()})
  |> group_by({stamp:$.stamp,amount:$.amount}) |> project({stamp:$.stamp,amount:$.amount,n:count()})
  ${viewport?'':'|> order_by(asc($.stamp),asc($.amount)) |> top(2)'}
  |> pivot({index:$.stamp,columns:$.amount,values:$.n,max_columns:2,rank_columns:[desc(sum($.n)),asc($.amount)]})
  ${viewport?'|> fit_to_view()':''}
}; answer tree! {Answer [LineChart(data=grid)${viewport?'':',Table(data=grid)'}]};`;
try{
 const db=new DatabaseSync(database);
 try{
  db.exec('CREATE TABLE EnterprisePhysicalLink(linkType INTEGER,name TEXT)');
  const insert=db.prepare('INSERT INTO EnterprisePhysicalLink VALUES (?,?)');
  // No detailed row contains two series. Appearance order and lexical order
  // both differ from the checked business order.
  for(let i=0;i<150;i++)insert.run([4,2,1][i%3],String(i).padStart(3,'0'));
  // Extra rows only affect numeric counts. The first key is 10, then 2.
  for(let i=0;i<150;i++)for(let j=1;j<(i%6===1?2:10);j++)insert.run(null,String(i).padStart(3,'0'));
 }finally{db.close();}
 for(const dialect of ['Sqlite','Uql'] as const){
  const host=await createIntegration({model,database,dialect,uql:dialect==='Uql'?openUqlReferenceExecutor(database):undefined});
  try{
   const options={model:host.executor,contextContractId:host.options.contextContractId};
   const names=(payload:any)=>payload.option.series.map((s:any)=>s.name);
   const detail=await resolve(host.checkProgram(source(false)),{},{...options,interactiveAnswer:true});
   assert.deepEqual(names(detail.answerWidgets![0].chartPayload),expected);
   assert.match(detail.dataDocument,/stamp,LLDP发现,SBS发现,CDP发现\n000,,,1\n001,,1,\n002,1,,/);
   const program=host.checkProgram(source(true));
   const initial=await resolve(program,{},{...options,interactiveAnswer:true});
   assert.deepEqual(names(initial.answerWidgets![0].chartPayload),expected);
   const full=await resolveWidgetViewport(program,{},{...options,widgetId:'chart-1',offset:0,windowSize:150});
   assert.equal(full.chartPayload?.viewGranularity,'overview');
   const localized=['LLDP发现','SBS发现','CDP发现'];
   assert.deepEqual(names(full.chartPayload),localized);
   assert.deepEqual(full.chartPayload!.dataColumns.slice(2),localized.map(key=>key+' 均值'));
   assert.deepEqual(full.chartPayload!.dataRows[0].slice(2),[null,1,1]);
   const numbers=await resolve(host.checkProgram(numeric(false)),{},{...options,interactiveAnswer:true});
   assert.deepEqual(names(numbers.answerWidgets![0].chartPayload),['2','10']);
   assert.match(numbers.dataDocument,/stamp,2,10\n000,,1\n001,1,/);
   const overview=await resolveWidgetViewport(host.checkProgram(numeric(true)),{},{...options,widgetId:'chart-1',offset:0,windowSize:150});
   assert.equal(overview.chartPayload?.viewGranularity,'overview');
   assert.deepEqual(overview.chartPayload!.dataRows[1].slice(2),[null,1]);
   assert.deepEqual(names(overview.chartPayload),['2','10']);
   assert.deepEqual(overview.chartPayload!.dataColumns.slice(2),['2 均值','10 均值']);
  }finally{await host.close();}
  console.log(dialect,'sparse pivot table, detail, viewport and overview order passed');
 }
}finally{rmSync(dir,{recursive:true,force:true});}
