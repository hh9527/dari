// Protocol-only cases. A ranked branch can contribute several slots for one device.
// Its bag semantics cannot be expressed by selecting members of a published set.
export function internalUnion(input:'device'|'slot'|'ranked-slot') {
 const slot=input!=='device', ranked=input!=='slot';
 const output=(name:string)=>({kind:'output',name});
 const projection=(...names:string[])=>({kind:'record',fields:names.map(name=>({name,value:output(name)}))});
 const columns=()=>projection('device_id','name');
 const step=(id:number,kind:string,body:unknown)=>({id:`step_${id}`,kind,body});
 function scan(datasets:string[],rank:boolean,connect:boolean){
  const steps=[];
  if(rank){
   steps.push(step(0,'rank_input',{node:connect?null:'node_0',projection:{kind:'record',fields:[
    {name:'rank_input_0',value:{kind:'member',member:'id',node:'node_0'}}]}}));
   steps.push(step(1,'top_per',{keys:connect?['rank_input_0']:[],count:1,count_rows:false,
    terms:[{column:'rank_input_0',direction:'Asc'}]}));
  }
  if(connect)steps.push(step(steps.length,'connect',{anchor:'node_0',role:'device',edge:{
   from:'node_1',to:'node_0',relation:'ic::relations::NETWORK_DEVICE_HAS_NETWORK_SLOT',required:true}}));
  steps.push(step(steps.length,'cast_as',{node:connect?'node_1':'node_0',target:'ic::AbstractDevice',traits:[],optional_traits:[]}));
  steps.push(step(steps.length,'project',columns()));
  const nodes=datasets.map((dataset,i)=>({dataset,id:`node_${i}`}));
  return {source:{kind:'scan',root:'node_0',nodes},steps};
 }
 const scanInput=scan(slot?['ic::NETWORK_SLOT','ic::NETWORK_DEVICE']:['ic::NETWORK_DEVICE'],ranked,slot);
 const first=ranked?{source:{kind:'regroup',inputs:[scanInput]},steps:[step(0,'project',columns())]}:scanInput;
 return {source:{kind:'union_all',inputs:[first,scan(['ic::SERVER_DEVICE'],false,false)]},steps:[
  step(0,'project',projection('name')),step(1,'order_by',{terms:[{direction:'Asc',value:output('name')}]}),
  step(2,'take',{check_tie:true,count:10})]};
}
