import {CHART_ROW_ID,toLabel} from './chart/shared.ts';
import {createTimeRange,sharedTypes,type ComponentContract,type ChartClientPayload,type ChartNumericFormat,type ChartTimeFormat,type FigureRenderOptions} from '@local/dari-core';
import {temporal,timeSemantic,formatTime,formatAxisTime,timeParts,embeddedTimeZone,validateTimeFormat,type TimeFormat} from './time-display.ts';
import {formatValue,precision,type Type} from './display-values.ts';
import {COMPONENT_KINDS,componentSpec} from './chart/components.ts';
import {parseChartSpec,parseTableSpec,missingColumns,shapeProblem} from './chart/spec.ts';
import {buildOption,CHART_WIDTH} from './chart/option.ts';
import {buildOverviewChartOption,appendBarOverviewStrip} from './chart/overview.ts';
import {renderEchartsSvg} from './chart/echarts.ts';
import {embedFigureCsv,csv} from './chart/svg-data.ts';
import {tableMarkdown,tableWidthError} from './view/table.ts';
import {renderMarkdown} from './chart/markdown.ts';
import {cleanChartSvg,REPORT_STYLE} from './chart/report.ts';
import {TIME_WINDOW_UNITS,timeWindows,timeWindowOptions} from './time-windows.ts';
// Structural ABI: the language package owns its types; the presentation host only reads them.
const scalar=(name:string):Type=>({kind:'scalar',name});
const schema=(fields:Record<string,Type>):Type=>({kind:'schema',fields});
const storage=(type:Type):string=>type.kind==='option'||type.kind==='nominal'?storage(type.inner!):type.name!;
const presentation=(type:Type):{multiplier:number;suffix:string;precision?:number}|undefined=>type.presentation??(type.inner?presentation(type.inner):undefined);
function closedEnum(name:string,variants:string[]){const parse=(value:unknown)=>{if(typeof value!=='string'||!variants.includes(value))throw Error('Invalid '+name+' variant');return value;};return {kind:'nominal',name,inner:scalar('String'),codec:{variants,parse,encode:parse,decode:parse}};}
const stackVariants=['None','Total','Percent'];
const stackType=closedEnum('Stack',stackVariants);
const barNames=new Set(['BarChart','GroupedBarChart','MultiBarChart','StackedBarChart']);
const orientations=['Horizontal','Vertical'];
const stackModes=['Absolute','Percent'];
const timeUnits=[...TIME_WINDOW_UNITS];
const windowModes=['Complete','Current','Rolling'];
function enumOption(value:any,name:string,variants:string[],checking:boolean):string{
 const member=checking?value?.variant:value;
 if(checking&&(value?.[Symbol.for('dari.enum')]!==true||value.enum!==name)||!variants.includes(member))throw Error('Use '+name+'::'+variants.join(' / '+name+'::'));
 return member.toLowerCase();
}
function windowOptions(value:any,checking:boolean){
 if(!value||typeof value!=='object')throw Error('time_windows requires {unit,count,mode}');
 return timeWindowOptions({...value,unit:enumOption(value.unit,'TimeUnit',timeUnits,checking),mode:enumOption(value.mode,'WindowMode',windowModes,checking)});
}

// Public DARI names are independent of the chart renderer's JS vocabulary.
const chartNames:Record<string,string>={value_min:'valueMin',connect_nulls:'connectNulls',entity_color:'entityColor',x_label:'xLabel',value_label:'valueLabel'};
const layoutNames:Record<string,string>={label_font:'labelFont',title_font:'titleFont',slant_ticks:'slantTicks',tick_count:'tickCount'};
function chartInput(raw:Record<string,unknown>,names=chartNames):Record<string,unknown>{
 const result:Record<string,unknown>={};
 for(const [key,value]of Object.entries(raw)){
  if(Object.values(names).includes(key))throw Error('Use '+Object.keys(names).find(k=>names[k]===key)+' instead of '+key);
  result[names[key]??key]=key==='layout'&&value&&typeof value==='object'?chartInput(value as Record<string,unknown>,layoutNames):value;
 }
 return result;
}
function presentationSpec(raw:Record<string,unknown>,name:string,fields:Record<string,Type>):Record<string,unknown>{
 raw={...raw};
 const formats=(raw.formats??{}) as Record<string,TimeFormat>;
 if(!formats||typeof formats!=='object'||Array.isArray(formats))throw Error('formats requires field names mapped to time formats');
 for(const [key,format]of Object.entries(formats)){if(!fields[key])throw Error('Unknown format field '+key);validateTimeFormat(fields[key],format);}
 delete raw.formats;
 delete raw.value_labels;
 let axisType:unknown;
 if(name==='LineChart'||name==='AreaChart'){
  const type=fields[String(raw.x)],role=timeSemantic(type),numeric=['Int','Float'].includes(storage(type??scalar('String')));
  const mode=raw.x_axis===undefined?(role==='Instant'?'time':numeric?'value':'category'):enumOption(raw.x_axis,'Axis',['Time','Category','Value'],true);
  if(mode==='time'&&role!=='Instant')throw Error('Axis::Time requires Instant; a LocalDate or String encoding is not a time axis');
  if(mode==='value'&&!numeric)throw Error('Axis::Value requires a numeric x field');
  axisType=mode==='time'?'EpochMillis':mode==='value'?storage(type!):'String';
  delete raw.x_axis;
 }else if(raw.x_axis!==undefined)throw Error('x_axis belongs to LineChart or AreaChart');
 if(!barNames.has(name)&&(raw.orientation!==undefined||raw.category!==undefined||raw.mode!==undefined||raw.metrics!==undefined))throw Error('orientation/category/mode/metrics belong to bar chart contracts; use the component mappings in dari_kg_info syntax::spec');
 if(barNames.has(name)){
  if(raw.x!==undefined)throw Error(name+' uses category: $.field');
  if(raw.stack!==undefined)throw Error('StackedBarChart uses mode: StackMode::Absolute or StackMode::Percent; other bar charts are parallel');
  if(raw.category===undefined)throw Error(name+' requires category: $.field');
  raw.x=raw.category;delete raw.category;
  raw.orientation=raw.orientation===undefined?'vertical':enumOption(raw.orientation,'Orientation',orientations,true);
  if(name==='MultiBarChart'){
   if(!Array.isArray(raw.metrics)||raw.series!==undefined||raw.value!==undefined)throw Error('MultiBarChart requires metrics: [{value: $.field, label: "...", unit: "..."}]; each column keeps its business type');
   raw.series=raw.metrics;delete raw.metrics;
  }else if(Array.isArray(raw.series)||raw.metrics!==undefined)throw Error(name+' requires long-table series: $.group and value: $.metric; independent columns use MultiBarChart');
  if(name==='StackedBarChart'){
   const mode=raw.mode===undefined?'absolute':enumOption(raw.mode,'StackMode',stackModes,true);
   raw.stack=mode==='absolute'?'total':'percent';delete raw.mode;
  }else if(raw.mode!==undefined)throw Error('Only StackedBarChart accepts mode');
 }
 const axis=axisType;precision(raw.precision);const spec=chartInput(raw);if(axis!==undefined)spec.x_type=axis;delete spec.precision;
 if(raw.stack!==undefined&&!barNames.has(name)){const value=raw.stack as any;if(!value||value[Symbol.for('dari.enum')]!==true||value.enum!=='Stack'||!stackVariants.includes(value.variant))throw Error('stack requires Stack::None, Stack::Total or Stack::Percent');if(value.variant==='None')delete spec.stack;else spec.stack=value.variant==='Total'?'total':'percent';}
 return spec;
}
function stacking(raw:Record<string,unknown>,fields:Record<string,Type>){
 if(raw.stack&&fields[String(raw.value)]){
  let t=fields[String(raw.value)];while(t.kind==='option')t=t.inner!;
  const operations=(t as any).codec?.operations as string[]|undefined;
  if(operations&&!operations.includes('Sum'))throw Error('Stacking requires an additive metric; this business type does not allow Sum');
 }
}
function formatChart(option:any,fields:Record<string,Type>,spec:any,digits?:number){
 const base=fields[spec.value],policy=presentation(base??scalar('Float'));
 const count=spec.kind==='histogram';
 const fmt=(v:unknown,type:Type|undefined=base,suffix=policy?.suffix??spec.unit??'')=>typeof v==='number'?String(formatValue({...type,kind:type?.kind??'scalar',presentation:{multiplier:1,suffix,precision:presentation(type??scalar('Float'))?.precision}},v,digits)):String(v??'');
 const axes=(a:any)=>Array.isArray(a)?a:a?[a]:[];
 for(const axis of [...axes(option.xAxis),...axes(option.yAxis)])if(axis.type==='value'){
  const isValue=spec.kind==='bar'||spec.kind==='grouped_bar'?axes(option.xAxis).includes(axis):axes(option.yAxis).includes(axis);
  const secondary=axes(option.yAxis).indexOf(axis)===1;const type=secondary?fields[spec.second?.value]:isValue?base:fields[spec.x],suffix=count?'':secondary?(presentation(type??scalar('Float'))?.suffix??spec.second?.unit??''):spec.stack==='percent'&&isValue?'%':isValue?(policy?.suffix??spec.unit??''):(presentation(type??scalar('Float'))?.suffix??'');
  const tickSuffix=suffix&&suffix!=='%'&&typeof axis.name==='string'&&axis.name.includes(suffix)?'':suffix;
  axis.axisLabel={...axis.axisLabel,formatter:(v:number)=>fmt(v,count?scalar('Int'):type,tickSuffix)};
 }
 option.tooltip={...option.tooltip,valueFormatter:(v:unknown)=>Array.isArray(v)?v.map(x=>fmt(x)).join(', '):fmt(v)};
 for(const series of axes(option.series)){
  const type=series.yAxisIndex===1?fields[spec.second?.value]:count?scalar('Int'):base;
  const suffix=spec.stack==='percent'?'%':series.yAxisIndex===1?(presentation(type??scalar('Float'))?.suffix??spec.second?.unit??''):(policy?.suffix??spec.unit??'');
  const display=(v:any)=>Array.isArray(v)?(spec.kind==='line'||spec.kind==='area')&&spec.x_type!=='String'?fmt(v[1],type,suffix):spec.kind==='heatmap'?fmt(v[2],type,suffix):v.map((x:unknown,i:number)=>fmt(x,spec.kind==='scatter'&&i===0?fields[spec.x]:type,spec.kind==='scatter'&&i===0?presentation(fields[spec.x])?.suffix??'':suffix)).join(', '):fmt(v,type,suffix);
  if(!series.label?.formatter)series.label={...series.label,formatter:(p:any)=>(series.type==='pie'?p.name+': ':'')+display(p.value)};
  if(series.type==='gauge')series.detail={...series.detail,formatter:(v:number)=>fmt(v,type,suffix)};
  series.tooltip={...series.tooltip,valueFormatter:display};
 }
}
function stripJsonFunctions(value:unknown):unknown{
 if(typeof value==='function'||typeof value==='symbol'||value===undefined)return undefined;
 if(value===null||typeof value!=='object')return value;
 if(Array.isArray(value))return value.map(item=>{const cleaned=stripJsonFunctions(item);return cleaned===undefined?null:cleaned;});
 const out:Record<string,unknown>={};
 for(const [k,v] of Object.entries(value as Record<string,unknown>)){
  const cleaned=stripJsonFunctions(v);
  if(cleaned!==undefined)out[k]=cleaned;
 }
 return out;
}
function numericFormatMeta(type:Type|undefined,suffixOverride:string|undefined,digits:number|undefined):ChartNumericFormat{
 const policy=type?presentation(type):undefined;
 let base=type;
 while(base?.kind==='option'||base?.kind==='nominal')base=base.inner;
 const isInt=!policy&&base?.name==='Int';
 const isDuration=timeSemantic(type)==='Duration';
 const suffix=suffixOverride??policy?.suffix??'';
 const prec=digits??policy?.precision;
 return {
  ...(suffix?{suffix}:{}),
  ...(prec!==undefined?{precision:prec}:{}),
  ...(isInt?{isInt:true}:{}),
  ...(isDuration?{isDuration:true}:{}),
 };
}
function resolveChartTimeFormat(fields:Record<string,Type>,spec:any,rows:Record<string,unknown>[],formats:Record<string,TimeFormat>):ChartTimeFormat|undefined{
 const type=fields[spec.x];if(!temporal(type))return undefined;
 const continuous=(spec.kind==='line'||spec.kind==='area')&&['Rfc3339','DateTimeTz','EpochMillis'].includes(spec.x_type);
 if(!continuous)return undefined;
 const supplied=formats[spec.x]??{},zones=new Set(rows.map(row=>embeddedTimeZone(row[spec.x])).filter(Boolean));
 if(!supplied.time_zone&&zones.size>1)throw Error('Mixed DateTimeTz axis zones require an explicit formats.'+spec.x+'.time_zone');
 return {timeZone:supplied.time_zone??[...zones][0]??'UTC',dateStyle:supplied.date_style??'DateTime'};
}
// Keep continuous coordinates as instants; only labels and tooltips use local time.
export function formatTimeChart(option:any,fields:Record<string,Type>,spec:any,rows:Record<string,unknown>[],formats:Record<string,TimeFormat>,seriesLabels?:Map<string,string>){
 const resolved=resolveChartTimeFormat(fields,spec,rows,formats);
 if(!resolved)return;
 const format:TimeFormat={time_zone:resolved.timeZone,date_style:resolved.dateStyle};
 const show=(v:unknown)=>String(formatTime(scalar('Instant'),v,format)??'');
 let minMs=Infinity,maxMs=-Infinity;
 for(const row of rows){
  const raw=row[spec.x];
  const ms=typeof raw==='number'?raw:typeof raw==='string'?Date.parse(raw.replace(/\[[^\]]+\]$/,'')):NaN;
  if(Number.isFinite(ms)){if(ms<minMs)minMs=ms;if(ms>maxMs)maxMs=ms;}
 }
 const spanMs=Number.isFinite(minMs)&&Number.isFinite(maxMs)?Math.max(0,maxMs-minMs):0;
 const startYear=Number.isFinite(minMs)?timeParts(minMs,resolved.timeZone)?.year:undefined;
 const endYear=Number.isFinite(maxMs)?timeParts(maxMs,resolved.timeZone)?.year:undefined;
 const spansYear=Boolean(startYear&&endYear&&startYear!==endYear);
 const axisShow=(v:unknown,idx?:number)=>formatAxisTime(v,idx??0,format,spanMs,spansYear);
 option.useUTC=true;
 const axes=Array.isArray(option.xAxis)?option.xAxis:[option.xAxis];
 for(const axis of axes)if(axis?.type==='time'){
  const label={...axis.axisLabel,rotate:0,hideOverlap:true,lineHeight:16,margin:8,formatter:axisShow};
  delete label.interval;
  axis.axisLabel=label;
  const currentName=typeof axis.name==='string'?axis.name.trim():'';
  axis.name=!currentName?`时间（${resolved.timeZone}）`:currentName.includes(resolved.timeZone)?currentName:`${currentName}（${resolved.timeZone}）`;
  axis.nameGap=44;
  axis.axisPointer={...axis.axisPointer,label:{...axis.axisPointer?.label,formatter:(p:any)=>show(p.value)}};
 }
 const escape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
 const series=Array.isArray(option.series)?option.series:[option.series];
 option.tooltip={...option.tooltip,trigger:'axis',formatter:(input:any)=>{
  const points=Array.isArray(input)?input:[input];if(!points.length)return '';
  const header=show(points[0].axisValue??points[0].value?.[0]);
  return [escape(header),...points.map((point:any)=>{
   const item=series[point.seriesIndex],value=Array.isArray(point.value)?point.value[1]:point.value;
   const shown=item?.tooltip?.valueFormatter?.(value)??value;
   const name=String(point.seriesName??'');
   const displayName=seriesLabels?.get(name)??name;
   return escape(displayName)+': '+escape(shown);
  })].join('<br/>');
 }};
}

// Wide series are a presentation projection: source columns keep their nominal types.
function wideSeries(name:string,raw:Record<string,unknown>,fields:Record<string,Type>,rows:Record<string,unknown>[]=[]):{spec:Record<string,unknown>;fields:Record<string,Type>;rows:Record<string,unknown>[]}{
 if(!Array.isArray(raw.series))return {spec:raw,fields,rows};
 if(!['MultiBarChart','LineChart'].includes(name))throw Error('Wide series require MultiBarChart or LineChart');
 if(raw.second!==undefined)throw Error('Wide series use a shared value axis; omit second');
 if(!raw.series.length)throw Error('Wide series must contain at least one column');
 if(raw.value!==undefined)throw Error('Wide series specify value per series; remove spec.value');
 if(raw.stack || (raw.style as any)?.sort && (raw.style as any).sort!=='none')throw Error('宽表独立指标只并列展示，并在输入计划中排序；同一指标按类别堆叠使用 StackedBarChart 的 category/series/value 长表契约');
 if(typeof raw.x!=='string'||!fields[raw.x])throw Error('Wide series require an existing x column');
 const labels=new Set<string>(),columns=new Set<string>(),units=new Set<string>();
 const series=raw.series.map((entry:any)=>{
  if(!entry||typeof entry.value!=='string'||!fields[entry.value])throw Error('Wide series value must reference an existing column');
  if(!['Int','Float'].includes(storage(fields[entry.value])))throw Error('Wide series numeric mapping '+entry.value+' must have Int/Float representation');
  if(typeof entry.label!=='string'||!entry.label.trim())throw Error('Wide series require a nonempty label');
  if(typeof entry.unit!=='string')throw Error('Wide series require an explicit unit');
  const policy=presentation(fields[entry.value]);if(policy&&entry.unit!==policy.suffix)throw Error('Wide series unit conflicts with the value type presentation');
  if(labels.has(entry.label)||columns.has(entry.value))throw Error('Wide series labels and columns must be unique');
  labels.add(entry.label);columns.add(entry.value);units.add(entry.unit);return entry;
 });
 if(units.size!==1||raw.unit!==undefined&&raw.unit!==series[0].unit)throw Error('Wide series units must agree with the shared value axis');
 const x=raw.x;
 return {spec:{...raw,x:'__x',series:'__series',value:'__value',unit:series[0].unit},fields:{__x:fields[x],__series:scalar('String'),__value:scalar('Float')},rows:rows.flatMap((row,index)=>series.map(entry=>({[CHART_ROW_ID]:index,__x:row[x],__series:entry.label,__value:typeof row[entry.value]==='number'?Number((Number(row[entry.value])*(presentation(fields[entry.value])?.multiplier??1)).toPrecision(12)):row[entry.value]})))};
}
function validate(name:string,raw:Record<string,unknown>,fields:Record<string,Type>){
 let kind=COMPONENT_KINDS[name as keyof typeof COMPONENT_KINDS];if(barNames.has(name)){kind=(name==='BarChart'?(raw.orientation==='horizontal'?'bar':'column'):(raw.orientation==='horizontal'?'grouped_bar':'grouped_column')) as typeof kind;}if(!kind)throw Error('Unknown figure component '+name);
 const {orientation,...settings}=raw;
 if(barNames.has(name)){
  if(name==='BarChart'&&raw.series!==undefined)throw Error('BarChart accepts category/value; grouped data uses GroupedBarChart or StackedBarChart, independent columns use MultiBarChart');
  if(name!=='BarChart'&&(typeof raw.series!=='string'||typeof raw.value!=='string'))throw Error(name+' requires category/series/value field projections');
 }
 const spec=componentSpec(settings,kind) as Record<string,unknown>,columns=Object.keys(fields);
 if(kind==='table'){
  const table=parseTableSpec(spec),displayed=table.columns??columns;
  const missing=[...displayed,...Object.keys(table.labels)].filter(key=>!columns.includes(key));
  if(missing.length)throw Error('Unknown table columns: '+missing.join(', '));
  const widthError=tableWidthError(displayed.length);
  if(widthError)throw Error(widthError);
  return spec;
 }
 const p=parseChartSpec(spec);if('error'in p)throw Error(p.error);
 const policy=fields[p.spec.value]?presentation(fields[p.spec.value]):undefined;if(policy&&p.spec.unit&&p.spec.unit!==policy.suffix)throw Error(`Figure unit conflicts with the value type presentation (type unit is "${policy.suffix}"; omit spec.unit to use it automatically)`);
 if(p.spec.second){const secondary=fields[p.spec.second.value]?presentation(fields[p.spec.second.value]):undefined;if(secondary&&p.spec.second.unit&&p.spec.second.unit!==secondary.suffix)throw Error(`Figure second unit conflicts with the value type presentation (type unit is "${secondary.suffix}"; omit spec.second.unit to use it automatically)`);}
 const missing=missingColumns(p.spec,columns,1);if(missing.length)throw Error('Unknown figure columns: '+missing.join(', '));
 for(const key of [p.spec.value,p.spec.size,p.spec.second?.value,...(p.spec.kind==='scatter'?[p.spec.x]:[])])if(key&&fields[key]&&!['Int','Float'].includes(storage(fields[key])))throw Error('Figure numeric mapping '+key+' must have Int/Float representation');

 return spec;
}
const componentContracts:Record<string,ComponentContract>=Object.fromEntries(Object.keys(COMPONENT_KINDS).map(name=>[name,{
 description:name==='Histogram'?'直方图：对 value 原始观测值分箱，bins 可选（1..200）':name==='Table'?'展示有界表格':name+' 图表组件，配置由宿主校验',
 children:false,attributes:{
  data:{type:'Table(Schema) | Viewport(Schema)',required:true,description:'输入数据表引用；支持 fit_to_view() 视口滑窗，或处于表达范围内的有限视界表（至多 100 行）'},
  ...(name==='NetworkGraph'?{nodes:{type:'Table(Schema)',required:true,description:'节点数据表引用，需要 id 与 depth 或 x/y'}}:{}),
  spec:{type:'Schema',description:name==='Histogram'?'直方图配置：value 为观测值字段，bins 为分箱数；支持公共展示配置':'组件配置；用 $.field 选择输入表字段'}
 }
}]));
const host={
 contractId:'dari-host/v8',types:{Orientation:closedEnum('Orientation',orientations),StackMode:closedEnum('StackMode',stackModes),Stack:stackType,Axis:closedEnum('Axis',['Time','Category','Value']),TimeUnit:closedEnum('TimeUnit',timeUnits),WindowMode:closedEnum('WindowMode',windowModes)},formatValue,componentContracts,components:Object.keys(COMPONENT_KINDS),reportStyle:REPORT_STYLE,cleanChartSvg,
 reportHtml(text:string,artifacts:Record<string,string>){return renderMarkdown(text,()=>{throw Error('Unexpected report fence');},(alt,href)=>{const svg=artifacts[href];if(!svg)throw Error('Missing report figure '+href);return '<figure>'+cleanChartSvg(svg)+'</figure>';});},
 checkFigure(name:string,spec:Record<string,unknown>,fields:Record<string,Type>,nodes?:Record<string,Type>){const normalized=presentationSpec(spec,name,fields);stacking(normalized,fields);const wide=wideSeries(name,normalized,fields);const checked=validate(name,wide.spec,wide.fields);
  if(spec.value_labels&&checked.kind!=='table'){
   const parsed=parseChartSpec(checked);if('error'in parsed)throw Error(parsed.error);
   const chart=parsed.spec;
   const supported=['bar','column','grouped_bar','grouped_column','line','area','pie','heatmap'];
   const categorical=chart.x_type===null||chart.x_type==='String';
   for(const key of Object.keys(spec.value_labels)){
    if(!supported.includes(chart.kind)||!(key===chart.series||key===chart.x&&categorical))
     throw Error('value_labels requires a supported category or series field: '+key);
   }
  }if(name==='NetworkGraph'&&(!nodes?.id||!nodes.depth&&!(nodes.x&&nodes.y)))throw Error('NetworkGraph requires a nodes table with id and depth or x/y');if(name!=='NetworkGraph'&&nodes)throw Error('Only NetworkGraph accepts nodes');},
 renderFigure(name:string,raw:Record<string,unknown>,rows:Record<string,unknown>[],fields:Record<string,Type>,nodes?:Record<string,unknown>[],options?:FigureRenderOptions){
  const normalized=presentationSpec(raw,name,fields);stacking(normalized,fields);const wide=wideSeries(name,normalized,fields,rows);
  const spec=validate(name,wide.spec,wide.fields);
  const labels=Object.fromEntries(Object.entries((raw.value_labels??{}) as Record<string,{entries:[unknown,string][];fallback?:string}>).map(([key,mapping])=>[key,{...mapping,entries:new Map(mapping.entries)}]));
  const label=(key:string,value:unknown)=>Object.hasOwn(labels,key)?labels[key].entries.get(value)??labels[key].fallback:undefined;
  if(spec.kind==='table'){
   const shown=rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,label(key,value)??(fields[key]?formatValue(fields[key],value,precision(raw.precision),(raw.formats as any)?.[key]):value)])));
   const t=parseTableSpec(spec),content=tableMarkdown(shown,{columns:t.columns??Object.keys(fields),labels:t.labels,...(t.title?{title:t.title}:{})});
   if('error'in content)throw Error(content.error);
   return {kind:'table' as const,content:content.embedded,html:renderMarkdown(content.embedded,()=>{throw Error('Unexpected table fence');}),title:t.title??'Table'};
  }
  const parsed=parseChartSpec(spec);if('error'in parsed)throw Error(parsed.error);
  const uiFont='-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  const digits=precision(raw.precision);
  if(options?.overview){
   const ovPolicy=wide.fields[options.overview.valueField]?presentation(wide.fields[options.overview.valueField]):undefined;
   const unitSuffix=ovPolicy?.suffix??parsed.spec.unit??'';
   const seriesLabels=parsed.spec.series&&Object.hasOwn(labels,parsed.spec.series)
    ?new Map([...labels[parsed.spec.series].entries].map(([k,v])=>[String(k),v]))
    :undefined;
   const built=buildOverviewChartOption(options.overview,parsed.spec,wide.fields,{
    suppressTitle:options.suppressTitle,
    seriesLabels,
    valueMultiplier:ovPolicy?.multiplier??1,
    unitSuffix,
   });
   (built.option as any).textStyle={fontFamily:uiFont,...(built.option as any).textStyle};
   const timeFormatMeta=resolveChartTimeFormat(wide.fields,parsed.spec,[],(raw.formats??{}) as Record<string,TimeFormat>);
   const valueMeta=numericFormatMeta(wide.fields[options.overview.valueField],unitSuffix,digits);
   const chartPayload:ChartClientPayload={
    kind:parsed.spec.kind,
    ...(parsed.spec.title?{title:parsed.spec.title}:{}),
    width:CHART_WIDTH,
    height:built.height,
    option:stripJsonFunctions(built.option) as Record<string,unknown>,
    format:{
     value:valueMeta,
     ...(timeFormatMeta?{time:timeFormatMeta}:{}),
     ...(seriesLabels&&seriesLabels.size?{seriesLabels:Object.fromEntries(seriesLabels)}:{}),
     horizontal:false,
     xType:parsed.spec.x_type??null,
     seriesValueAxes:(Array.isArray((built.option as any).series)?(built.option as any).series:[]).map(()=>0),
    },
    dataColumns:built.dataColumns,
    dataRows:built.dataRows,
    viewGranularity:'overview',
   };
   const fence='\x60'.repeat(3);
   const csvObjs=built.dataRows.map(r=>Object.fromEntries(built.dataColumns.map((c,i)=>[c,r[i]])));
   const dataText=fence+'csv\n'+csv(csvObjs,built.dataColumns)+'\n'+fence;
   return {kind:'chart' as const,dataText,chartPayload,content:embedFigureCsv(renderEchartsSvg(built.option,CHART_WIDTH,built.height),{rows:csvObjs,spec:{component:name,...raw,precision:digits,default_precision:2}}),title:parsed.spec.title??name};
  }
  const renderRows=wide.rows.map(row=>{const copy:Record<string,unknown>={...row};if(temporal(wide.fields[parsed.spec.x])&&!['Rfc3339','DateTimeTz','EpochMillis'].includes(parsed.spec.x_type??''))copy[parsed.spec.x]=formatValue(wide.fields[parsed.spec.x],copy[parsed.spec.x],undefined,(raw.formats as any)?.[parsed.spec.x]);if(parsed.spec.x_type==='String'&&copy[parsed.spec.x]!=null)copy[parsed.spec.x]=String(copy[parsed.spec.x]);for(const key of new Set([parsed.spec.value,parsed.spec.second?.value,...(parsed.spec.kind==='scatter'?[parsed.spec.x]:[])])){if(!key||!wide.fields[key])continue;const policy=presentation(wide.fields[key]);if(policy&&typeof copy[key]==='number')copy[key]=Number((Number(copy[key])*policy.multiplier).toPrecision(12));}return copy;});
  const policy=wide.fields[parsed.spec.value]?presentation(wide.fields[parsed.spec.value]):undefined;
  if(policy){if(parsed.spec.unit&&parsed.spec.unit!==policy.suffix)throw Error(`Figure unit conflicts with the value type presentation (type unit is "${policy.suffix}"; omit spec.unit to use it automatically)`);parsed.spec.unit=policy.suffix;}
  if(parsed.spec.second){const secondary=wide.fields[parsed.spec.second.value]?presentation(wide.fields[parsed.spec.second.value]):undefined;if(secondary)parsed.spec.second.unit=secondary.suffix;}
  if(parsed.spec.series!==null&&!renderRows.every(row=>(row as Record<symbol,unknown>)[CHART_ROW_ID]!==undefined)&&temporal(wide.fields[parsed.spec.x])&&!['Rfc3339','DateTimeTz','EpochMillis'].includes(parsed.spec.x_type??'')){
   const labels=new Map<unknown,unknown>();
   renderRows.forEach((row,i)=>{const label=row[parsed.spec.x],raw=wide.rows[i][parsed.spec.x],instant=timeSemantic(wide.fields[parsed.spec.x])==='LocalDate'?raw:typeof raw==='number'?raw:raw==null?raw:Date.parse(String(raw).replace(/\[[^\]]+\]$/,''));
    if(labels.has(label)&&labels.get(label)!==instant)throw Error('Time category labels collapse distinct instants; use Axis::Time or a more precise date_style');labels.set(label,instant);
   });
  }
  const problem=shapeProblem(renderRows,parsed.spec);if(problem)throw Error(problem);
  const chartLabels=(key:string|null)=>{
   if(key===null||!Object.hasOwn(labels,key))return undefined;
   return new Map(wide.rows.flatMap((row,i)=>{
    const text=label(key,row[key]);
    return text===undefined?[]:[[toLabel(renderRows[i][key]),text] as const];
   }));
  };
  const categoryLabelMap=chartLabels(parsed.spec.x);
  const seriesLabelMap=chartLabels(parsed.spec.series);
  const optionSpec=options?.suppressTitle?{...parsed.spec,title:null}:parsed.spec;
  const built=buildOption(renderRows,optionSpec,nodes,{
   category:categoryLabelMap, series:seriesLabelMap
  });
  const option=built.option;
  let height=built.height;
  (option as any).textStyle={fontFamily:uiFont,...(option as any).textStyle};
  formatChart(option,wide.fields,parsed.spec,digits);
  const timeFormatMeta=resolveChartTimeFormat(wide.fields,parsed.spec,wide.rows,(raw.formats??{}) as Record<string,TimeFormat>);
  formatTimeChart(option,wide.fields,parsed.spec,wide.rows,(raw.formats??{}) as Record<string,TimeFormat>,seriesLabelMap);
  if(options?.barOverviewStrip){
   height=appendBarOverviewStrip(option as Record<string,unknown>,height,options.barOverviewStrip,policy?.multiplier??1);
  }
  if((option as any).visualMap){const values=renderRows.map(row=>row[parsed.spec.value]).filter((v):v is number=>typeof v==='number');if(values.length)(option as any).visualMap.text=[Math.max(...values),Math.min(...values)].map(v=>String(formatValue({kind:'scalar',name:'Float',presentation:{multiplier:1,suffix:policy?.suffix??parsed.spec.unit??'',precision:policy?.precision}},v,digits)));}
  const used=new Set<string>();
  const collect=(v:unknown):void=>{if(typeof v==='string'&&Object.hasOwn(fields,v))used.add(v);else if(Array.isArray(v))v.forEach(collect);else if(v&&typeof v==='object')Object.values(v).forEach(collect);};
  for(const key of ['x','y','category','series','value','size','source','target','metrics','second','open','close','low','high'])collect(raw[key]);
  const usedKeys=[...used];
  const shown=rows.map(row=>Object.fromEntries(usedKeys.map(key=>{const p=presentation(fields[key]);const v=row[key];return [key+(p?.suffix?' ('+p.suffix+')':''),label(key,v)??(temporal(fields[key])?formatValue(fields[key],v,undefined,(raw.formats as any)?.[key]):p&&typeof v==='number'?Number((v*p.multiplier).toPrecision(12)):v)];})));
  const fence='\x60'.repeat(3);
  const csvCols=usedKeys.map(key=>key+(presentation(fields[key])?.suffix?' ('+presentation(fields[key])!.suffix+')':''));
  const dataText=fence+'csv\n'+csv(shown,csvCols)+'\n'+fence+(nodes?'\n\n### nodes\n\n'+fence+'csv\n'+csv(nodes)+'\n'+fence:'');
  const rawLabels=(raw.labels&&typeof raw.labels==='object'?raw.labels:{}) as Record<string,unknown>;
  const dataColumns=usedKeys.map(key=>{
   const custom=rawLabels[key];
   const baseName=typeof custom==='string'&&custom.trim()?custom.trim():key;
   const suffix=presentation(fields[key])?.suffix;
   return suffix&&!baseName.includes(suffix)?`${baseName} (${suffix})`:baseName;
  });
  const dataRows=shown.map((row,i)=>csvCols.map(colKey=>{
   const v=row[colKey];
   if(v===null||v===undefined)return null;
   if(typeof v==='string'||typeof v==='number'||typeof v==='boolean')return v;
   return String(rows[i]?.[colKey]??v);
  }));
  const countKind=parsed.spec.kind==='histogram';
  const valueMeta=countKind?numericFormatMeta(scalar('Int'),'',digits):numericFormatMeta(wide.fields[parsed.spec.value],parsed.spec.stack==='percent'?'%':(policy?.suffix??parsed.spec.unit??''),digits);
  const secondMeta=parsed.spec.second?numericFormatMeta(wide.fields[parsed.spec.second.value],presentation(wide.fields[parsed.spec.second.value]??scalar('Float'))?.suffix??parsed.spec.second.unit??'',digits):undefined;
  const xMeta=parsed.spec.kind==='scatter'?numericFormatMeta(wide.fields[parsed.spec.x],presentation(wide.fields[parsed.spec.x]??scalar('Float'))?.suffix??'',digits):undefined;
  const seriesList=Array.isArray((option as any).series)?(option as any).series:(option as any).series?[(option as any).series]:[];
  const chartPayload:ChartClientPayload={
   kind:parsed.spec.kind,
   ...(parsed.spec.title?{title:parsed.spec.title}:{}),
   width:CHART_WIDTH,
   height,
   option:stripJsonFunctions(option) as Record<string,unknown>,
   format:{
    value:valueMeta,
    ...(secondMeta?{second:secondMeta}:{}),
    ...(xMeta?{x:xMeta}:{}),
    ...(parsed.spec.stack==='percent'?{stackPercent:true}:{}),
    ...(timeFormatMeta?{time:timeFormatMeta}:{}),
    ...(categoryLabelMap&&categoryLabelMap.size?{categoryLabels:Object.fromEntries(categoryLabelMap)}:{}),
    ...(seriesLabelMap&&seriesLabelMap.size?{seriesLabels:Object.fromEntries(seriesLabelMap)}:{}),
    horizontal:parsed.spec.kind==='bar'||parsed.spec.kind==='grouped_bar',
    xType:parsed.spec.x_type??null,
    seriesValueAxes:seriesList.map((s:any)=>Number(s?.yAxisIndex??0)),
   },
   dataColumns,
   dataRows,
  };
  return {kind:'chart' as const,dataText,chartPayload,content:embedFigureCsv(renderEchartsSvg(option,CHART_WIDTH,height),{rows,spec:{component:name,...raw,precision:digits,default_precision:2,presentation:Object.fromEntries(Object.entries(fields).flatMap(([key,type])=>{const p=presentation(type);return p?[[key,p]]:[];}))},...(nodes?{nodeRows:nodes}:{})}),title:parsed.spec.title??name};
 },
 functions:{
  time_windows:{
   check(args:Type[],constants:unknown[]):Type{
    const timeRange:Type={kind:'range',name:'TimeRange',fields:{start:sharedTypes.Instant,end:sharedTypes.Instant}};
    if(args.length!==3||args[0].kind==='option'||timeSemantic(args[0])!=='Instant'||args[1].kind==='option'||args[1].name!=='TimeZone')throw Error('time_windows requires (Instant, TimeZone, {unit, count, mode})');
    windowOptions(constants[2],true);
    return {kind:'array',inner:schema({label:scalar('String'),zone:scalar('String'),start:sharedTypes.Instant,end:sharedTypes.Instant,range:timeRange})};
   },
   run(args:unknown[]){const ms=args[0] as number,zone=args[1] as string|null;if(!zone)throw Error('time_windows requires a nonnullable TimeZone');return timeWindows({utc:{epochMillis:ms},tz:{client:{id:zone}}},windowOptions(args[2],false)).map(w=>({label:w.label,zone:w.zone,start:w.start.epochMillis,end:w.end.epochMillis,range:createTimeRange(w.start.epochMillis,w.end.epochMillis)}));}
  },
  time_window:{
   check(args:Type[],constants:unknown[]):Type{
    if(args.length!==3||args[0].kind==='option'||timeSemantic(args[0])!=='Instant'||args[1].kind==='option'||args[1].name!=='TimeZone')throw Error('time_window requires (Instant, TimeZone, {unit, count, mode})');
    windowOptions(constants[2],true);
    return {kind:'range',name:'TimeRange',fields:{start:sharedTypes.Instant,end:sharedTypes.Instant}};
   },
   run(args:unknown[]){const ms=args[0] as number,zone=args[1] as string|null;if(!zone)throw Error('time_window requires a nonnullable TimeZone');const windows=timeWindows({utc:{epochMillis:ms},tz:{client:{id:zone}}},windowOptions(args[2],false));return createTimeRange(windows[0].start.epochMillis,windows[windows.length-1].end.epochMillis);}
  }
 }
};

function publicFigureCall<T>(call:()=>T):T{try{return call();}catch(error){if(!(error instanceof Error)||error.message.startsWith("Use "))throw error;let message=error.message;for(const [publicName,internalName]of Object.entries({...chartNames,...layoutNames}))message=message.replaceAll(internalName,publicName);throw new Error(message,{cause:error});}}
export const dariHost={...host,checkFigure(...args:Parameters<typeof host.checkFigure>){return publicFigureCall(()=>host.checkFigure(...args));},renderFigure(...args:Parameters<typeof host.renderFigure>){return publicFigureCall(()=>host.renderFigure(...args));}};
