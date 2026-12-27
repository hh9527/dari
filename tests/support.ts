import {resolve as execute} from '../packages/dari-core/src/runtime.ts';
import type {ActiveProgram} from '../packages/dari-model/src/program.ts';
import {createIntegration} from '../packages/dari-model/src/dari-integration.ts';

export const testModel=process.argv[2]??new URL('../../../dist/dari_ic.wasm',import.meta.url).pathname;
const integration=await createIntegration({model:testModel,checkOnly:true,dialect:'Sqlite'});
export const closeTestModel=integration.close;
export const compile=integration.checkProgram;
export const checkSummary=integration.checkSummary;
export const resolve=(p:ActiveProgram,inputs={},execution={})=>execute(p,inputs,{
 model:integration.executor,contextContractId:integration.options.contextContractId,...execution
});
export const testExecutor=integration.executor;
export const contextContractId=integration.options.contextContractId;
