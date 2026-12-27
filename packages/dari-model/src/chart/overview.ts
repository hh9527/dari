import type {FigureRenderOptions,Type} from '@local/dari-core';
import {PAGE_WIDTH,SERIES_COLORS,resolveLayout,valueAxisLabel} from './shared.ts';
import type {ChartSpec} from './spec.ts';
import type {EChartsCoreOption} from 'echarts/core';

const scaleVal=(v:number|null|undefined,multiplier:number):number|null=>{
 if(v===null||v===undefined||!Number.isFinite(v))return null;
 return Number((v*multiplier).toPrecision(12));
};

const isTemporalField=(field:Type|undefined):boolean=>{
 if(!field)return false;
 const t=field.kind==='option'?field.inner:field;
 return Boolean(t&&(t.name==='Instant'||t.name==='LocalDate'||['EpochMillis','DateTimeUtc','DateTimeTz'].includes(t.modelLogical??'')));
};

const toMillis=(v:unknown):number|null=>{
 if(typeof v==='number'&&Number.isFinite(v))return v;
 if(typeof v==='string'){
  const parsed=Date.parse(v.replace(/\[[^\]]+\]$/,''));
  if(Number.isFinite(parsed))return parsed;
 }
 return null;
};

const bucketXLabel=(first:unknown,last:unknown,temporal:boolean):string=>{
 if(temporal){
  const a=toMillis(first),b=toMillis(last);
  if(a!==null&&b!==null){
   return new Date(Math.round((a+b)/2)).toISOString().slice(5,16).replace('T',' ');
  }
 }
 if(first==null&&last==null)return '';
 if(first===last||last==null)return String(first);
 return `${first}–${last}`;
};

export function buildOverviewChartOption(
 overview:NonNullable<FigureRenderOptions['overview']>,
 spec:ChartSpec,
 fields:Record<string,Type>,
 opts:{seriesOrder?:readonly string[];suppressTitle?:boolean;seriesLabels?:ReadonlyMap<string,string>;valueMultiplier:number;unitSuffix:string},
):{option:EChartsCoreOption;height:number;dataColumns:string[];dataRows:(string|number|boolean|null)[][]}{
 const {mode,buckets,xField,valueField}=overview;
 const mult=opts.valueMultiplier??1;
 const temporal=isTemporalField(fields[xField]);
 const layout=resolveLayout({categories:buckets.map(b=>String(b.bucket)),overrides:spec.layout??{}});
 const labelFont=layout.labelFont;
 const titleText=opts.suppressTitle?null:(spec.title??null);
 const hasLegend=mode==='multi_mean'||mode==='envelope';
 const top=titleText?42+(hasLegend?26:0):hasLegend?34:24;
 const bottom=46;
 const height=Math.max(260,top+220+bottom);
 const yName=valueAxisLabel(spec.valueLabel,opts.unitSuffix||spec.unit)??undefined;
 const title=titleText?{text:titleText,top:10,left:'center' as const,textStyle:{fontSize:layout.titleFont,fontWeight:'bold' as const,color:'#1c2b3a'}}:undefined;

 const xValues=buckets.map(b=>{
  const isPivot=mode==='multi_mean';
  const rawFirst=isPivot?b.first_index:b.axis?.[xField]?.first;
  const rawLast=isPivot?b.last_index:b.axis?.[xField]?.last;
  if(temporal){
   const a=toMillis(rawFirst),c=toMillis(rawLast);
   if(a!==null&&c!==null)return Math.round((a+c)/2);
   if(a!==null)return a;
   if(c!==null)return c;
  }
  return bucketXLabel(rawFirst,rawLast,false)||`#${b.first_pos+1}–${b.last_pos+1}`;
 });
 const useTimeAxis=temporal&&xValues.every(v=>typeof v==='number');
 const xAxis={
  type:(useTimeAxis?'time':'category') as 'time'|'category',
  ...(useTimeAxis?{}:{data:xValues.map(String)}),
  boundaryGap:false,
  axisLine:{show:true,lineStyle:{color:'#d8e0ea'}},
  axisTick:{show:false},
  axisLabel:{fontSize:labelFont,color:'#475569'},
 };
 const yAxis={
  type:'value' as const,
  name:yName,
  nameLocation:'end' as const,
  nameTextStyle:{fontSize:labelFont,color:'#5b6b7c',align:'left' as const},
  axisLabel:{fontSize:labelFont,color:'#1c2b3a'},
  axisLine:{show:false},
  axisTick:{show:false},
  splitLine:{lineStyle:{color:'#eef2f7'}},
  scale:true,
 };
 const grid={left:60,right:28,top,bottom,containLabel:false};

 if(mode==='multi_mean'){
  const seriesKeys=opts.seriesOrder;
  if(!seriesKeys)throw Error('Pivot overview requires checked series order');
  const displayName=(key:string)=>opts.seriesLabels?.get(key)??key;
  const series=seriesKeys.map((key,idx)=>{
   const color=SERIES_COLORS[idx%SERIES_COLORS.length];
   const data=buckets.map((b,bi)=>{
    const stat=b.series?.[key];
    const avg=scaleVal(stat?.avg,mult);
    const min=scaleVal(stat?.min,mult);
    const max=scaleVal(stat?.max,mult);
    const count=stat?.count??0;
    return useTimeAxis?[xValues[bi],avg,min,max,count]:{value:avg,meta:[min,max,count]};
   });
   return {
    name:displayName(key),
    type:'line' as const,
    data,
    showSymbol:false,
    smooth:false,
    lineStyle:{width:1.8,color},
    itemStyle:{color},
   };
  });
  const dataColumns=['桶区间','样本数',...seriesKeys.map(k=>`${displayName(k)} 均值`)];
  const dataRows=buckets.map(b=>[
   bucketXLabel(b.first_index,b.last_index,temporal)||`#${b.first_pos+1}–${b.last_pos+1}`,
   b.count,
   ...seriesKeys.map(k=>scaleVal(b.series?.[k]?.avg,mult)),
  ]);
  return {
   height,
   option:{
    title,
    legend:{top:titleText?36:8,left:'center',itemWidth:12,itemHeight:8,textStyle:{fontSize:labelFont,color:'#334155'}},
    grid,
    xAxis,
    yAxis,
    series,
   },
   dataColumns,
   dataRows,
  };
 }

 // Single-series envelope mode (均值 + Min/Max 包络带)
 const stats=buckets.map(b=>b.metrics?.[valueField]??{min:null,avg:null,max:null,count:b.count});
 const mins=stats.map(s=>scaleVal(s.min,mult));
 const avgs=stats.map(s=>scaleVal(s.avg,mult));
 const maxs=stats.map(s=>scaleVal(s.max,mult));
 const counts=stats.map(s=>s.count);
 const hasNegative=mins.some(v=>v!==null&&v<0);
 const primary=SERIES_COLORS[0];

 const pointFor=(bi:number,val:number|null)=>useTimeAxis?[xValues[bi],val,mins[bi],maxs[bi],counts[bi]]:{value:val,meta:[mins[bi],maxs[bi],counts[bi]]};
 const meanSeries={
  name:'均值',
  type:'line' as const,
  data:buckets.map((_,bi)=>pointFor(bi,avgs[bi])),
  showSymbol:false,
  smooth:false,
  lineStyle:{width:2,color:primary},
  itemStyle:{color:primary},
  z:3,
 };
 const series=hasNegative
  ?[
   meanSeries,
   {name:'最大值',type:'line' as const,data:buckets.map((_,bi)=>useTimeAxis?[xValues[bi],maxs[bi]]:maxs[bi]),showSymbol:false,lineStyle:{width:1,type:'dashed' as const,color:'#94a3b8'},itemStyle:{color:'#94a3b8'},z:1},
   {name:'最小值',type:'line' as const,data:buckets.map((_,bi)=>useTimeAxis?[xValues[bi],mins[bi]]:mins[bi]),showSymbol:false,lineStyle:{width:1,type:'dashed' as const,color:'#94a3b8'},itemStyle:{color:'#94a3b8'},z:1},
  ]
  :[
   {name:'_ov_base',type:'line' as const,stack:'ov_band',data:buckets.map((_,bi)=>useTimeAxis?[xValues[bi],mins[bi]]:mins[bi]),showSymbol:false,silent:true,lineStyle:{opacity:0},itemStyle:{opacity:0},z:1},
   {name:'极值包络',type:'line' as const,stack:'ov_band',data:buckets.map((_,bi)=>{
    const lo=mins[bi],hi=maxs[bi];
    const span=lo!==null&&hi!==null?Number((hi-lo).toPrecision(12)):null;
    return useTimeAxis?[xValues[bi],span]:span;
   }),showSymbol:false,silent:true,lineStyle:{opacity:0},areaStyle:{color:'rgba(59, 130, 246, 0.16)'},itemStyle:{color:'rgba(59, 130, 246, 0.25)'},z:1},
   meanSeries,
  ];
 const dataColumns=['桶区间','样本数','最小值','均值','最大值'];
 const dataRows=buckets.map((b,bi)=>[
  bucketXLabel(b.axis?.[xField]?.first,b.axis?.[xField]?.last,temporal)||`#${b.first_pos+1}–${b.last_pos+1}`,
  counts[bi],
  mins[bi],
  avgs[bi],
  maxs[bi],
 ]);
 return {
  height,
  option:{
   title,
   legend:{top:titleText?36:8,left:'center',data:hasNegative?['均值','最大值','最小值']:['均值','极值包络'],itemWidth:12,itemHeight:8,textStyle:{fontSize:labelFont,color:'#334155'}},
   grid,
   xAxis,
   yAxis,
   series,
  },
  dataColumns,
  dataRows,
 };
}

export function appendBarOverviewStrip(
 option:Record<string,unknown>,
 height:number,
 strip:NonNullable<FigureRenderOptions['barOverviewStrip']>,
 valueMultiplier:number,
):number{
 const buckets=strip.buckets;
 if(!buckets.length||strip.total<=0)return height;
 const stripHeight=42;
 const gap=22;
 const grids=Array.isArray(option.grid)?option.grid:(option.grid?[option.grid]:[]);
 const xAxes=Array.isArray(option.xAxis)?option.xAxis:(option.xAxis?[option.xAxis]:[]);
 const yAxes=Array.isArray(option.yAxis)?option.yAxis:(option.yAxis?[option.yAxis]:[]);
 const series=Array.isArray(option.series)?option.series:(option.series?[option.series]:[]);
 const firstGrid=(grids[0]??{}) as Record<string,unknown>;
 const prevBottom=typeof firstGrid.bottom==='number'?firstGrid.bottom:42;
 const newBottom=prevBottom+stripHeight+gap;
 const updatedFirstGrid={...firstGrid,bottom:newBottom};
 const stripGrid={left:firstGrid.left??60,right:firstGrid.right??28,bottom:16,height:stripHeight,containLabel:false};
 const data=buckets.map(b=>{
  const stat=b.metrics?.[strip.valueField];
  const v=scaleVal(stat?.avg??stat?.max??0,valueMultiplier)??0;
  return v;
 });
 const startIdx=Math.max(0,Math.min(buckets.length-1,Math.floor((strip.windowOffset/strip.total)*buckets.length)));
 const endIdx=Math.max(startIdx,Math.min(buckets.length-1,Math.ceil(((strip.windowOffset+strip.windowSize)/strip.total)*buckets.length)-1));
 const stripXAxis={
  type:'category',
  gridIndex:grids.length,
  data:buckets.map(b=>`#${b.first_pos+1}`),
  axisLine:{show:true,lineStyle:{color:'#cbd5e1'}},
  axisTick:{show:false},
  axisLabel:{show:false},
  splitLine:{show:false},
 };
 const stripYAxis={
  type:'value',
  gridIndex:grids.length,
  axisLine:{show:false},
  axisTick:{show:false},
  axisLabel:{show:false},
  splitLine:{show:false},
 };
 const stripSeries={
  type:'bar',
  name:'_ov_strip',
  xAxisIndex:xAxes.length,
  yAxisIndex:yAxes.length,
  data,
  barWidth:'88%',
  itemStyle:{color:'#cbd5e1'},
  silent:true,
  markArea:{
   silent:true,
   itemStyle:{color:'rgba(59, 130, 246, 0.22)',borderColor:'rgba(59, 130, 246, 0.65)',borderWidth:1},
   data:[[{xAxis:startIdx},{xAxis:endIdx}]],
  },
 };
 option.grid=[updatedFirstGrid,...grids.slice(1),stripGrid];
 option.xAxis=[...xAxes,stripXAxis];
 option.yAxis=[...yAxes,stripYAxis];
 option.series=[...series,stripSeries];
 const graphics=Array.isArray(option.graphic)?option.graphic:(option.graphic?[option.graphic]:[]);
 graphics.push({
  type:'text',
  left:firstGrid.left??60,
  bottom:stripHeight+18,
  style:{
   text:`全量 ${strip.total} 条分布（高亮为当前展示第 ${strip.windowOffset+1}–${Math.min(strip.total,strip.windowOffset+strip.windowSize)} 条）`,
   fontSize:10,
   fill:'#64748b',
  },
 });
 option.graphic=graphics;
 return height+stripHeight+gap;
}

export function overviewWidth():number{
 return PAGE_WIDTH;
}
