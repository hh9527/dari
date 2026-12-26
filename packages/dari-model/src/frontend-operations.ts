import type {Column} from './frontend.ts';
import {contextSelectors,SourceOffsets,type Type} from '@local/dari-core';

export type Step={at:number;end:number;action:'Calendar'|{Lookup:string}|{Projection:Column[] }|{Convert:number}|{ScaleRight:number}|{Bucket:string}|{ZonedBucket:string}};
export type Declaration={symbol:{at:number};references:{at:number;target:number|null}[]};
type Node = any;
type Attribute = {name:string,at:number,value:Node};
type TreeNode = {Text:string}
    | {Element:{name:string,at:number,attrs:Attribute[],children:TreeNode[]}}
    | {Branch:{at:number,pattern:string|null,test:Node,yes:TreeNode[],no:TreeNode[]}};
type Binding = {name:string,at:number,operation:{Query:string}|{ValueExpr:Node}|{Tree:TreeNode[]}};

export function decodeOperations(source:string,operations:unknown[],bindings:Declaration[],types:Map<string,Type>,offsets:SourceOffsets,steps:Step[],schema:(columns:Column[])=>Type):Map<string,Node>{
    // Preserve the compiler's lexical targets when a shared expression is
    // evaluated under a different branch (for instance a named time format).
    const roots=new Set(bindings.map(b=>b.symbol.at));
    const globals=new Set(bindings.flatMap(b=>b.references.filter(r=>r.target!=null&&roots.has(r.target)).map(r=>r.at)));
    const actions=new Map(steps.map(s=>[`${s.at}:${s.end}`,s.action]));
    const offset=(at:number)=>{
        if(at===0)return 0;
        const span=offsets.toChars({start:at,end:at});
        if(!span)throw Error(`Invalid UTF-8 source offset ${at}`);
        return span.start;
    };
    const positions=new Set(['at','end','sourceStart','keyEnd','roleAt','nameAt']);
    function expression(raw:Node):Node{
        if(raw===null||typeof raw!=='object')return raw;
        if(Array.isArray(raw))return raw.map(expression);
        const node:Node={};
        for(const [key,value] of Object.entries(raw)){
            node[key]=positions.has(key)?offset(value as number):expression(value);
        }
        if(node.k==='call'||node.k==='binary'){
            const key=`${raw.sourceStart??raw.at}:${raw.end}`;
            const action=actions.get(key);
            if(action){
                if(action==='Calendar')node.calendarFunction=true;
                else if('Lookup' in action){
                    let entries=result.get(action.Lookup);
                    while(entries?.k==='ref')entries=result.get(entries.path[0]);
                    if(entries?.k!=='array')throw Error('Missing compiled lookup entries');
                    node.args[1]=entries;
                }
                else if('Projection' in action){
                    const input=schema(action.Projection),projection=node.args[1];
                    const output=input.fields?.[projection.path[0]];
                    if(!output)throw Error('Missing compiled optional projection');
                    projection.checkedType={kind:'projection',input,output};
                }
                else if('Convert' in action)node.conversionFactor=action.Convert;
                else if('ScaleRight' in action)node.rightScale=action.ScaleRight;
                else if('Bucket' in action)node.utcBucketUnit=action.Bucket;
                else if('ZonedBucket' in action)node.calendarBucketUnit=action.ZonedBucket;
                else throw Error('Unknown compiled scalar operation');
                actions.delete(key);
            }
        }
        if(node.k==='context'){
            for(const field of node.fields){
                const selector=contextSelectors[field.value.path[0]];
                field.contextKey=selector.key;
                field.resolvedType=selector.type;
            }
            node.resolvedType={kind:'schema',fields:Object.fromEntries(node.fields.map((f:Node)=>[f.name,f.resolvedType]))};
        }
        if(node.k==='ref'&&globals.has(raw.at))node.globalBinding=true;
        if(node.k==='ref'&&node.path.length===1){
            const [path]=node.path;
            const split=path.lastIndexOf('::');
            if(split>0){
                const type=types.get(path.slice(0,split));
                if(type?.codec?.variants){
                    node.enumVariant={type,name:path.slice(split+2)};
                    node.resolvedType=type;
                }
            }
        }
        return node;
    }
    function attribute(attr:Attribute):Node{
        const value=expression(attr.value);
        const sourceText=source.slice(value.sourceStart??value.at,value.end);
        return {k:'field',name:attr.name,at:offset(attr.at),value,sourceText};
    }
    function treeNode(item:TreeNode):Node{
        if('Text' in item)return {k:'literal',literal:'String',value:item.Text};
        if('Element' in item){
            const {name,at,attrs,children}=item.Element;
            return {k:'element',name,at:offset(at),attrs:attrs.map(attribute),children:children.map(treeNode)};
        }
        const {at,pattern,test,yes,no}=item.Branch;
        return {...(pattern==null?{k:'if'}:{k:'iflet',name:pattern}),at:offset(at),
            test:expression(test),yes:yes.map(treeNode),no:no.map(treeNode)};
    }
    const result=new Map<string,Node>();
    for(const {name,at,operation} of operations as Binding[]){
        if('ValueExpr' in operation)result.set(name,expression(operation.ValueExpr));
        else if('Query' in operation)result.set(name,{k:'query',at:offset(at),owner:operation.Query});
        else if('Tree' in operation){
            const sequence=operation.Tree.map(treeNode);
            result.set(name,{k:'tree',at:offset(at),root:sequence.length===1?sequence[0]:{k:'sequence',children:sequence,at:offset(at)}});
        }else throw Error(`Invalid Telora operation for ${name}`);
    }
    if(actions.size)throw Error('Unmatched compiled scalar operation '+actions.keys().next().value);
    return result;
}
