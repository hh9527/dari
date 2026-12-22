import type {Type} from './compiler.ts';
export const MAX_TOP_ROWS=100;
export const MAX_RESULT_ROWS=400;
export const MAX_PRESENTATION_ROWS=110;
export const MAX_PIVOT_COLUMNS=10;
export const presentationLimit=(component:string,pivot=false)=>
 component==='LineChart'||(component==='Table'&&!pivot)?MAX_RESULT_ROWS:MAX_PRESENTATION_ROWS;
export const MAX_PIVOT_TABLE_COLUMNS=MAX_PIVOT_COLUMNS;
export type Ordering={key:string;direction:'asc'|'desc'};
export type ResultContract={element:Type;container:'table'|'option'|'grouped'|'viewport';minRows?:number;maxRows?:number;keyColumns?:readonly string[];ordering:Ordering[]};
