import {formatDuration,formatTime,temporal,timeSemantic,type TimeFormat} from './time-display.ts';
export type Type={kind:string;name?:string;semantic?:string;inner?:Type;fields?:Record<string,Type>;presentation?:{multiplier:number;suffix:string;precision?:number}};
export function precision(value:unknown):number|undefined {
 if(value===undefined)return;
 if(!Number.isInteger(value)||Number(value)<0||Number(value)>12)throw Error('precision requires an integer 0..12');
 return Number(value);
}
function autoFractionDigits(scaled:number):number {
 const abs=Math.abs(scaled);
 if(!Number.isFinite(abs)||abs===0||abs>=0.01||abs<1e-12)return 2;
 return Math.min(12,-Math.floor(Math.log10(abs))+1);
}
export function formatValue(type:Type|undefined,value:unknown,override?:number,timeFormat?:TimeFormat):unknown {
 if(value===null||value===undefined)return value;
 if(type?.kind==='option')return formatValue(type.inner,value,override,timeFormat);
 if(timeSemantic(type)==='Duration'&&typeof value==='number')return formatDuration(value);
 if(temporal(type))return formatTime(type,value,timeFormat);
 if(typeof value!=='number')return value;
 let base=type,policy=type?.presentation;
 while(base?.inner){base=base.inner;policy??=base.presentation;}
 if(!policy&&base?.name==='Int')return String(value);
 const scaled=value*(policy?.multiplier??1);
 const digits=precision(override??policy?.precision)??autoFractionDigits(scaled);
 const text=new Intl.NumberFormat('en-US',{useGrouping:false,maximumFractionDigits:digits}).format(scaled);
 return (text==='-0'?'0':text)+(policy?.suffix??'');
}
