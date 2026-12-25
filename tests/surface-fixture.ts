import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {ModelCheckFailure,type ModelCheckPort,type SurfaceCheck,type CheckedIntent,type ModelDiagnostic} from '../packages/dari-core/src/model.ts';

export type Ast=Parameters<SurfaceCheck>[0];
export type Origins=Parameters<SurfaceCheck>[2];
export function reply(contractId:string,ast:Ast,shape:Omit<CheckedIntent,'receipt'>):ReturnType<SurfaceCheck>{
 const checked={...shape,receipt:{contractId,inputDigest:createHash('sha256').update(JSON.stringify(ast)).digest('hex'),
  consumedStepIds:ast.steps.map((step:Ast,i:number)=>`${i}:${step.name}`)}};
 return {shape:checked,validateDisplay:()=>checked,dependencies:[],parameters:[],references:[]};
}
// Use the transport's byte ranges, including when non-ASCII source precedes the query.
export function located(ast:Ast,origins:Origins,node:Ast,message:string,code?:string):ModelDiagnostic{
 const origin=origins.find(o=>!o.key&&o.path.slice(2).reduce<any>((value,key)=>value?.[key],ast)===node);
 if(!origin)throw Error('Missing model origin for '+JSON.stringify(node));
 return {message,code,locs:[{source:'<input>',start:{offset:origin.span.start},end:{offset:origin.span.end}}]};
}

export function compoundFixture(model:ModelCheckPort){
 const dataset=model.datasets['demo::DeviceKpi'];
 // IC publishes single-column identities. Exercise the compound model boundary
 // separately, keeping the row alias intact until the model selects its keys.
 const compound={...dataset,identityKeys:['tenant_id','device_id']};
 const groupedRows:string[][]=[];
 const compoundCheck:SurfaceCheck=(ast,_environment,origins)=>{
  const [binding]=ast.start.args;
  assert.deepEqual(binding.value.path,[compound.symbol]);
  const [group,project]=ast.steps;
  assert.equal(group.name,'group_by');
  assert.deepEqual(group.args[0].path,[binding.name]);
  const keys=compound.identityKeys.map(key=>compound.members[key].symbol);
  groupedRows.push(keys);
  const fields:Record<string,typeof dataset.members[string]['type']>={};
  for(const {name,value} of project.args[0].fields){
   if(value.k==='ref'&&value.path.length===1&&value.path[0]===binding.name&&keys.length>1)
    throw new ModelCheckFailure([located(ast,origins,value,'Select individual identity keys','identity-projection')]);
   if(value.name==='max')assert.deepEqual(value.args[0].path,[binding.name,'device_id']);
   fields[name]=value.name==='max'?compound.members.device_id.type:{kind:'scalar',name:'Int'};
  }
  return reply(model.contractId,ast,{container:'table',element:{kind:'schema',fields},plan:{},maxRows:ast.steps.at(-1).args[0].value});
 };
 const compoundModel={...model,datasets:{[compound.symbol]:compound},compileSurface:compoundCheck};
 return {compoundModel,groupedRows};
}
