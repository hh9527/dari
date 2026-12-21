import type {ComponentContract} from './components.ts';
import type {Type} from './compiler.ts';
export type ChartNumericFormat={suffix?:string;precision?:number;isInt?:boolean;isDuration?:boolean};
export type ChartTimeFormat={timeZone:string;dateStyle:'Date'|'DateTime'|'Time'};
export type ChartFormatMeta={
 value?:ChartNumericFormat;
 second?:ChartNumericFormat;
 x?:ChartNumericFormat;
 stackPercent?:boolean;
 time?:ChartTimeFormat;
 categoryLabels?:Record<string,string>;
 seriesLabels?:Record<string,string>;
 horizontal?:boolean;
 xType?:string|null;
 seriesValueAxes?:number[];
};
export type ChartClientPayload={
 kind:string;
 title?:string;
 width:number;
 height:number;
 option:Record<string,unknown>;
 format:ChartFormatMeta;
 dataColumns:string[];
 dataRows:(string|number|boolean|null)[][];
};
export type FigureOutput={kind:'chart'|'table';content:string;html?:string;title?:string;dataText?:string;chartPayload?:ChartClientPayload};
export type HostPort={
 contractId:string;
 types?:Record<string,Type>;
 formatValue?(type:Type|undefined,value:unknown,precision?:number,format?:import('./time-display.ts').TimeFormat):unknown;
 components:readonly string[];
 componentContracts?:Record<string,ComponentContract>;
 checkFigure(name:string,spec:Record<string,unknown>,fields:Record<string,Type>,nodes?:Record<string,Type>):void;
 renderFigure(name:string,spec:Record<string,unknown>,rows:Record<string,unknown>[],fields:Record<string,Type>,nodes?:Record<string,unknown>[]):FigureOutput;
 functions:Record<string,{check(args:Type[],constants:unknown[]):Type;run(args:unknown[]):unknown}>;
 reportStyle:string;
 reportHtml?(text:string,artifacts:Record<string,string>):string;
};
