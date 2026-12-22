import type {Type} from './compiler.ts';
import type {PublishedQuantityUnit} from './model.ts';
import {primaryCodecs} from './primary-codecs.ts';
const ratioLikeOps=Object.freeze(['Compare','Mean','Min','Max','Round','Difference','Ratio','GrowthRate']);
const linearOps=Object.freeze([...ratioLikeOps,'Sum','Add','Subtract']);
const levelOps=Object.freeze(['Compare','Mean','Min','Max','Round','Difference']);
const scalar=(name:string):Type=>({kind:'scalar',name,semantic:name,codec:primaryCodecs[name]});
const ratio=(name:string,multiplier:number,scale:number):Type=>({kind:'nominal',name,semantic:name,inner:scalar('Float'),codec:Object.freeze({...primaryCodecs.Float,operations:ratioLikeOps}),presentation:{multiplier,suffix:'%'},conversionUnit:{quantity:'ratio',scale}});
const quant=(name:string,base:'Int'|'Float',operations:readonly string[],suffix:string|undefined,quantity:string,scale:number):Type=>({
 kind:'nominal',name,semantic:name,inner:scalar(base),
 codec:Object.freeze({...primaryCodecs[base],operations}),
 ...(suffix===undefined?{}:{presentation:{multiplier:1,suffix}}),
 conversionUnit:{quantity,scale},
});
export const sharedTypes:Readonly<Record<string,Type>>=Object.freeze({
 Percent:ratio('Percent',1,0.01),Ratio:ratio('Ratio',100,1),
 Count:quant('Count','Int',linearOps,undefined,'count',1),
 Bytes:quant('Bytes','Float',linearOps,'byte','data_size',1),
 KB:quant('KB','Float',linearOps,'KB','data_size',1e3),
 MB:quant('MB','Float',linearOps,'MB','data_size',1e6),
 GB:quant('GB','Float',linearOps,'GB','data_size',1e9),
 TB:quant('TB','Float',linearOps,'TB','data_size',1e12),
 KiB:quant('KiB','Float',linearOps,'KiB','data_size',1024),
 MiB:quant('MiB','Float',linearOps,'MiB','data_size',1048576),
 GiB:quant('GiB','Float',linearOps,'GiB','data_size',1073741824),
 TiB:quant('TiB','Float',linearOps,'TiB','data_size',1099511627776),
 BitsPerSecond:quant('BitsPerSecond','Float',linearOps,'bit/s','data_rate',1),
 KilobitsPerSecond:quant('KilobitsPerSecond','Float',linearOps,'kbit/s','data_rate',1e3),
 MegabitsPerSecond:quant('MegabitsPerSecond','Float',linearOps,'Mbit/s','data_rate',1e6),
 GigabitsPerSecond:quant('GigabitsPerSecond','Float',linearOps,'Gbit/s','data_rate',1e9),
 BytesPerSecond:quant('BytesPerSecond','Float',linearOps,'byte/s','data_rate',8),
 KilobytesPerSecond:quant('KilobytesPerSecond','Float',linearOps,'KB/s','data_rate',8e3),
 MegabytesPerSecond:quant('MegabytesPerSecond','Float',linearOps,'MB/s','data_rate',8e6),
 GigabytesPerSecond:quant('GigabytesPerSecond','Float',linearOps,'GB/s','data_rate',8e9),
 PacketsPerSecond:quant('PacketsPerSecond','Float',ratioLikeOps,'packets/s','packet_rate',1),
 Milliseconds:quant('Milliseconds','Float',linearOps,'ms','time',0.001),
 Seconds:quant('Seconds','Float',linearOps,'s','time',1),
 Minutes:quant('Minutes','Float',linearOps,'min','time',60),
 Hours:quant('Hours','Float',linearOps,'h','time',3600),
 Days:quant('Days','Float',linearOps,'day','time',86400),
 Dbm:quant('Dbm','Float',levelOps,'dBm','power_level',1),
 DegreesCelsius:quant('DegreesCelsius','Float',levelOps,'°C','temperature',1),
 Watts:quant('Watts','Float',linearOps,'W','power',1),
 LocalDate:scalar('LocalDate'),TimeZone:scalar('TimeZone'),Instant:scalar('Instant'),Duration:scalar('Duration')
});
export function buildSharedQuantityTypes(units:readonly PublishedQuantityUnit[]):Readonly<Record<string,Type>>{
 const table:Record<string,Type>={
  LocalDate:sharedTypes.LocalDate,
  TimeZone:sharedTypes.TimeZone,
  Instant:sharedTypes.Instant,
  Duration:sharedTypes.Duration,
 };
 for(const u of units){
  const ops=Object.freeze([...u.operations]);
  const presentation=u.suffix!=null?{multiplier:u.multiplier??1,suffix:u.suffix}:undefined;
  table[u.name]={
   kind:'nominal',
   name:u.name,
   semantic:u.name,
   inner:scalar(u.base),
   codec:Object.freeze({...primaryCodecs[u.base],operations:ops}),
   ...(presentation?{presentation}:{}),
   conversionUnit:{quantity:u.quantity,scale:u.scale},
  };
 }
 return Object.freeze(table);
}
export const semantic=(type:Type):string|undefined=>type.semantic??(type.kind==='option'||type.kind==='nominal'?semantic(type.inner!):['Rfc3339','EpochMillis','DateTimeUtc','DateTimeTz'].includes(type.name??'')?'Instant':sharedTypes[type.name??'']?.semantic);
export const timeType=(type:Type)=>semantic(type)==='Instant';
