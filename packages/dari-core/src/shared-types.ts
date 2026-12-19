import type {Type} from './compiler.ts';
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
 Bytes:quant('Bytes','Float',linearOps,'byte','data_size_dec',1),
 KB:quant('KB','Float',linearOps,'KB','data_size_dec',1e3),
 MB:quant('MB','Float',linearOps,'MB','data_size_dec',1e6),
 GB:quant('GB','Float',linearOps,'GB','data_size_dec',1e9),
 TB:quant('TB','Float',linearOps,'TB','data_size_dec',1e12),
 KiB:quant('KiB','Float',linearOps,'KiB','data_size_bin',1024),
 MiB:quant('MiB','Float',linearOps,'MiB','data_size_bin',1048576),
 GiB:quant('GiB','Float',linearOps,'GiB','data_size_bin',1073741824),
 TiB:quant('TiB','Float',linearOps,'TiB','data_size_bin',1099511627776),
 BitsPerSecond:quant('BitsPerSecond','Float',linearOps,'bit/s','bit_rate',1),
 KilobitsPerSecond:quant('KilobitsPerSecond','Float',linearOps,'kbit/s','bit_rate',1e3),
 MegabitsPerSecond:quant('MegabitsPerSecond','Float',linearOps,'Mbit/s','bit_rate',1e6),
 GigabitsPerSecond:quant('GigabitsPerSecond','Float',linearOps,'Gbit/s','bit_rate',1e9),
 BytesPerSecond:quant('BytesPerSecond','Float',linearOps,'byte/s','byte_rate',1),
 PacketsPerSecond:quant('PacketsPerSecond','Float',ratioLikeOps,'packets/s','packet_rate',1),
 Milliseconds:quant('Milliseconds','Float',linearOps,'ms','time_duration',0.001),
 Seconds:quant('Seconds','Float',linearOps,'s','time_duration',1),
 Days:quant('Days','Float',linearOps,'day','time_duration',86400),
 Dbm:quant('Dbm','Float',levelOps,'dBm','power_level',1),
 DegreesCelsius:quant('DegreesCelsius','Float',levelOps,'°C','temperature',1),
 Watts:quant('Watts','Float',linearOps,'W','power',1),
 LocalDate:scalar('LocalDate'),TimeZone:scalar('TimeZone'),EpochMillis:scalar('EpochMillis'),DateTimeUtc:scalar('DateTimeUtc'),DateTimeTz:scalar('DateTimeTz')
});
export const semantic=(type:Type):string|undefined=>type.semantic??(type.kind==='option'||type.kind==='nominal'?semantic(type.inner!):type.name==='Rfc3339'?'DateTimeUtc':sharedTypes[type.name??'']?.semantic);
export const timeType=(type:Type)=>['EpochMillis','DateTimeUtc','DateTimeTz'].includes(semantic(type)??'');
