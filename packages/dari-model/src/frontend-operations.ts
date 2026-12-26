import {calendarFunctions,contextSelectors,SourceOffsets,type Type} from '@local/dari-core';

type Node = any;
type Attribute = {name:string,at:number,value:Node};
type TreeNode = {Text:string}
    | {Element:{name:string,at:number,attrs:Attribute[],children:TreeNode[]}}
    | {Branch:{at:number,pattern:string|null,test:Node,yes:TreeNode[],no:TreeNode[]}};
type Binding = {name:string,at:number,operation:{Query:string}|{ValueExpr:Node}|{Tree:TreeNode[]}};

export function decodeOperations(source:string,operations:unknown[],types:Map<string,Type>,offsets:SourceOffsets):Map<string,Node>{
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
        if(node.k==='call'&&Object.hasOwn(calendarFunctions,node.name)&&!['is_empty','contains'].includes(node.name)){
            node.calendarFunction=true;
        }
        if(node.k==='call'&&node.name==='time_bucket'){
            const unit=node.args[1].enumVariant.name;
            if(node.args.length===3)node.calendarBucketUnit=unit;
            else node.utcBucketUnit=unit;
        }
        if(node.k==='context'){
            for(const field of node.fields){
                const selector=contextSelectors[field.value.path[0]];
                field.contextKey=selector.key;
                field.resolvedType=selector.type;
            }
            node.resolvedType={kind:'schema',fields:Object.fromEntries(node.fields.map((f:Node)=>[f.name,f.resolvedType]))};
        }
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
    return result;
}
