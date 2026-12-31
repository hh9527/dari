import {cursor,decodeString,Fault,tokenize,type Cursor,type Node} from '../../../../lab-ontology/query/src/syntax.ts';
import {expressions,parseQuery} from '../../../../lab-ontology/query/src/parser.ts';
export {Fault,tokenize,type Node,type Token,type ModelLocation,type FaultDetails} from '../../../../lab-ontology/query/src/syntax.ts';

export function parse(source:string,findings?:Fault[]):Node[]{
 const ts=tokenize(source);
 const input=cursor(ts);
 const {state,take,is,eat,need,ident}=input;
 const {expr}=expressions(input,{tree:readTree,query(start){
  const {node,end}=parseQuery(source,start,{tokens:ts,index:state.pos,tree:readTree});
  while(ts[state.pos].at<end)state.pos++;
  return node;
 }});
 function type():Node{let t=typeAtom();while(eat('&'))t={k:'intersect',left:t,right:typeAtom(),at:t.at};return t;}
 function typeAtom():Node{const at=ts[state.pos].at;let name=ident();while(eat('::'))name+='::'+ident();if(!eat('('))return{k:'type',name,at};if(name==='Schema'){const fields:Node[]=[];need('{');while(!is('}')){const f=take();if(!['id','string'].includes(f.kind))throw new Fault('Expected schema field',f.at);need(':');fields.push({k:'field',name:f.kind==='string'?decodeString(f):f.text,value:type(),at:f.at});if(!eat(','))break;}need('}');need(')');return{k:'schema',fields,at};}const inner=type();need(')');return{k:'type',name,inner,at};}
 function report(error:unknown){if(!(error instanceof Fault)||!findings)throw error;findings.push(error);}
 function nextDeclaration(start:number){
  const stack:string[]=[];const closes:Record<string,string>={')':'(',']':'[','}':'{'};
  for(let i=start;i<ts.length-1;i++){
   const text=ts[i].text;
   if(i>start&&['data','report','answer','type'].includes(text)&&(ts[i-1].text===';'||source.slice(ts[i-1].at+ts[i-1].text.length,ts[i].at).includes('\n'))){state.pos=i;return;}
   if(['(','[','{'].includes(text))stack.push(text);else if(closes[text]===stack.at(-1))stack.pop();
   if(text===';'&&!stack.length){state.pos=i+1;return;}
  }
  state.pos=ts.length-1;
 }
 function readTree(input:Cursor,expr:()=>Node):Node{
  const {ts,state,take,is,eat,need,ident}=input;
  function children():Node[]{need('[');const result:Node[]=[];while(!is(']')){result.push(is('if')?condition():ts[state.pos].kind==='string'?expr():treeNode());if(!eat(','))break;}need(']');return result;}
  function condition():Node{const at=take().at;if(eat('let')){need('Some');need('(');const name=ident();need(')');need('=');const test=expr(),yes=children();need('else');const no=children();return{k:'iflet',name,test,yes,no,at};}const test=expr();const yes=children();need('else');const no=children();return{k:'if',test,yes,no,at};}
  function skipAttributes(open:number){let depth=0;for(let i=open;i<ts.length;i++){if(ts[i].text==='(')depth++;else if(ts[i].text===')'&&--depth===0){state.pos=i+1;return true;}}return false;}
  function treeNode():Node{
   const t=ts[state.pos],name=ident(),attrs:Node[]=[];let invalid=false;
   if(is('(')){
    const open=state.pos;
    try{take();while(!is(')')){const a=take();if(a.kind!=='id')throw new Fault('Expected attribute name',a.at);if(is(':'))throw new Fault('Node attributes use "=", not ":"; write '+name+'('+a.text+' = ...)',ts[state.pos].at,{suggestion:'tree! 节点属性使用 =，例如 UseValue(ref = prepared)，对象字段才使用冒号'});need('=');const start=ts[state.pos].at,value=expr(),end=ts[state.pos-1];attrs.push({k:'field',name:a.text,value,sourceText:source.slice(start,end.at+end.text.length),at:a.at});if(!eat(','))break;}need(')');}
    catch(error){if(!findings||!(error instanceof Fault)||!skipAttributes(open))throw error;report(error);attrs.length=0;invalid=true;}
   }
   const nodes=is('[')?children():[];return{k:'element',name,attrs,children:nodes,invalid,at:t.at};
  }
  return treeNode();
 }
 const declarations:Node[]=[];
 while(!is('<eof>')){
  const start=state.pos;let name:string|undefined;
  try{const t=take();if(!['type','data','report','answer'].includes(t.text))throw new Fault('Use type, data, report or answer declarations',t.at);name=t.text==='answer'?'answer':ident();const annotation=t.text==='data'&&eat(':')?type():undefined;if(t.text==='answer'&&is('='))throw new Fault('Use answer tree! { Answer [...] }; without =',ts[state.pos].at);if(t.text!=='answer')need('=');if(t.text==='type'&&is('enum')&&ts[state.pos+1]?.text==='{')throw new Fault('Enum declarations belong to the model. Use a published Type::Variant or a type alias.',ts[state.pos].at);let value=t.text==='type'?type():expr();
   if(t.text==='data'&&is('|>')&&['connect'].includes(ts[state.pos+1]?.text)){
    const op=ts[state.pos+1];
    throw new Fault(op.text+' requires two plans in the same query! block',op.at,{
     code:'remote-join-scope',end:op.at+op.text.length,suggestion:'在 query! 内用 connect(deny_none(left->role), right as r) 或 connect(allow_none(right) as r) 关联顶层 data。'
    });
   }
   need(';');declarations.push({k:t.text==='type'?'type':'declaration',declarationKind:t.text,name,value,annotation,at:t.at});}
  catch(error){report(error);if(name)declarations.push({k:'invalid',name,at:ts[start].at});nextDeclaration(start);}
 }
 return declarations;
}
