import {createIntegration} from '@local/dari-model';
import {generateSql,generateUsage} from './generate-sql.ts';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve as pathResolve,join} from 'node:path';
import {checkSource,compileSource,localSummary} from './integration.ts';
import {check,show,resolve,renderDiagnostics,validateClientTimeZone} from '@local/dari-core';
import {loadIntegration,argumentsOf} from './load-integration.ts';
import type {Integration} from './integration.ts';
import {runLsp} from './lsp/stdio.ts';
import {runService} from './service.ts';
async function cliIntegration(flags:Record<string,string>,checkOnly=false):Promise<Integration>{
 const options={...(flags.options?JSON.parse(flags.options):{}),...(flags.database?{database:flags.database}:{}),...(checkOnly?{checkOnly:true}:{})};
 if(!flags.integration&&options.model)return createIntegration(options);
 const host=await loadIntegration(flags.integration,options);
 if(!flags.integration)host.checkSummary=source=>localSummary(check(source,undefined,host.options));
 return host;
}
let integration:Integration={};
try{
 if(process.argv[2]==='generate-sql')await generateSql(process.argv.slice(3));
 else {
 const {positional:[command,file],flags}=argumentsOf(process.argv.slice(2));
 if(command==='lsp')await runLsp(process.argv.slice(2));
 else if(command==='serve')await runService(process.argv.slice(2),cliIntegration);
 else if(!['check','run'].includes(command)||!file)throw Error('Usage: dari check|run file.dari [--integration module.js] [--options json] [--database file.sqlite] [--inputs json] [--context json] [--context-contract id] [--output directory]\n       dari lsp [--workspace dir] [--options json] [--integration module.js]\n       '+generateUsage);
 else {
 for(const flag of Object.keys(flags))if(!['integration','options','database','inputs','context','context-contract','output'].includes(flag))throw Error('Unknown option --'+flag);
 integration=await cliIntegration(flags,command==='check');
 const source=readFileSync(file,'utf8');
 if(command==='check'){
  const summary=checkSource(integration,source);
  if(flags.context)validateClientTimeZone(summary,JSON.parse(flags.context),undefined,'check');
  const visible=[...summary.declarations].filter(([,d])=>!d.internal);
  console.log(visible.map(([name,d])=>name+': '+show(d.type)).join('\n'));
  if(summary.warnings.length)console.log(renderDiagnostics(source,summary.warnings,'Warnings'));
 }else{
  const program=compileSource(integration,source);
  const result=await resolve(program,flags.inputs?JSON.parse(flags.inputs):{},{
   model:integration.executor,context:flags.context?JSON.parse(flags.context):undefined,
   contextContractId:flags['context-contract']??integration.options?.contextContractId,
  });
   if(Object.keys(result.artifacts).length&&!flags.output)throw Error('Artifacts require --output directory');
   if(flags.output){const dir=pathResolve(flags.output);mkdirSync(dir,{recursive:true});for(const [name,content]of Object.entries(result.artifacts))writeFileSync(join(dir,name),content);writeFileSync(join(dir,'answer.md'),result.answer);writeFileSync(join(dir,'data.md'),result.dataDocument);}
   console.log(result.answer);
 }
 }
 }
}catch(error){console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}finally{await integration.close?.();}
