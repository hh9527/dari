import type {AnswerWidgetMeta} from './runtime.ts';

export type TablePayload={
 columns:{label:string;align?:'right'}[];
 rows:string[][];
};

type Props={
 id?:string;class?:string;lang?:string;title?:string;'data-oks-shrink'?:string;
 cols?:number;label?:string;note?:string;href?:string;text?:string;ref?:string;src?:string;
};
export type PresentationNode=string|{kind:string;props?:Props;children?:PresentationNode[];widgetId?:string};

// Never copy the component's data, unformatted values or compiler evidence.
export function presentationNode(kind:string,attrs:Record<string,unknown>,props:Props={},children?:PresentationNode[],widgetId?:string):PresentationNode {
 for(const key of ['id','class','lang','title','data-oks-shrink'] as const){
  const value=attrs[key];
  if(typeof value==='string'&&props[key]===undefined)props[key]=value;
 }
 return {kind,...(Object.keys(props).length?{props}:{}),...(children?{children}:{}),...(widgetId?{widgetId}:{})};
}

// Static-only layout details. The browser needs neither the pivot flag nor
// the SVG's verbose caption (the widget caption already has a separate summary).
export type StaticWidget={widget:AnswerWidgetMeta;pivot?:boolean;alt?:string};
const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
function tableHtml(table:TablePayload,pivot:boolean){
 const align=table.columns.map(c=>c.align==='right'?' data-align="right"':'');
 const head=table.columns.map(({label},i)=>{
  const text=escape(label);
  return '<th'+align[i]+(pivot?' title="'+text+'"':'')+'>'+text+'</th>';
 }).join('');
 const body=table.rows.map(row=>'<tr>'+row.map((cell,i)=>{
  const text=escape(cell);
  return '<td'+align[i]+' title="'+text+'">'+text+'</td>';
 }).join('')+'</tr>').join('');
 return '<table><thead><tr>'+head+'</tr></thead><tbody>'+body+'</tbody></table>'+(table.rows.length?'':'<p class="dari-empty">无数据</p>');
}
function widgetHtml({widget:w,pivot=false,alt}:StaticWidget,src?:string){
 const kind=w.component;
 const badge=w.tieNote?'<span class="dari-tie-badge">'+escape(w.tieNote)+'</span>':'';
 const heading='<span class="dari-table-caption">'+escape(w.caption)+'</span><span class="dari-table-summary" data-dari-role="summary">'+escape(w.summary)+'</span>'+badge;
 const header=pivot||kind==='chart'?'<div class="dari-table-header-left">'+heading+'</div>':heading;
 const body=kind==='table'?tableHtml(w.tablePayload!,pivot):'<img src="'+escape(src!)+'" alt="'+escape(alt??w.caption)+'" />';
 return `<section class="dari-${kind}-widget" data-dari-widget="${kind}" data-widget-id="${escape(w.widgetId)}" data-binding="${escape(w.binding)}" data-interactive="${w.interactive}"${w.hasOverview?' data-has-overview="true"':''} data-offset="${w.offset}" data-window-size="${w.windowSize}" data-max-window-size="${w.maxWindowSize}" data-total="${w.total}" data-fetched="${w.fetched}">`+
  '<div class="dari-table-header">'+header+'</div>'+`<div class="dari-${kind}-body" data-dari-role="body">${body}</div></section>`;
}

export function presentationHtml(tree:PresentationNode[],widgets:ReadonlyMap<string,StaticWidget>):string {
 function render(node:PresentationNode):string {
  if(typeof node==='string')return escape(node);
  const {kind,props:p={},children=[]}=node;
  const body=children.map(render).join('');
  switch(kind){
   case 'Widget':return widgetHtml(widgets.get(node.widgetId!)!,p.src);
   case 'Image':return '<figure class="dari-figure"><img src="'+escape(p.src!)+'" alt="'+escape(p.title!)+'" /><figcaption>'+escape(p.title!)+'</figcaption></figure>';
   case 'br':case 'hr':return '<'+kind+' />';
   case 'UseValue':return '<span class="dari-value" data-dari-ref="'+escape(p.ref!)+'">'+escape(p.text!)+'</span>';
   case 'UseReport':return '<a class="dari-report-link" href="'+escape(p.href!)+'" target="_blank" rel="noopener noreferrer">'+escape(p.text!)+'</a>';
   case 'a':return '<a href="'+escape(p.href!)+'" target="_blank" rel="noopener noreferrer">'+body+'</a>';
   case 'Grid':return '<div class="dari-grid dari-grid-'+p.cols+'">'+body+'</div>';
   case 'Kpi':return '<div class="dari-kpi"><span class="dari-kpi-label">'+escape(p.label!)+'</span><span class="dari-kpi-value">'+body+'</span>'+(p.note?'<span class="dari-kpi-note">'+escape(p.note)+'</span>':'')+'</div>';
   case 'Note':return '<aside class="dari-note">'+(p.title?'<div class="dari-note-title">'+escape(p.title)+'</div>':'')+body+'</aside>';
   default:return /^(h[123]|p|ul|ol|li|blockquote|pre|code|strong|em|span)$/.test(kind)?'<'+kind+'>'+body+'</'+kind+'>':body;
  }
 }
 return tree.map(render).join('');
}
