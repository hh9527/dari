import type {SourceHints,ModelCheckPort,ModelExecutionPort} from '@local/dari-core';
import type {Diagnostic,Type,CheckOptions} from '@local/dari-core';
import type {createIntegration} from '@local/dari-model';
import type {Range} from './lsp/protocol.ts';
export type SymbolLocation={uri:string;range:Range};
type Compiler=Awaited<ReturnType<typeof createIntegration>>;
export type ProgramSummary=ReturnType<Compiler['checkSummary']>;
export type EditorSummary=Pick<ProgramSummary,'declarations'|'types'|'references'|'treeNodes'|'warnings'>;
/** A trusted host module supplies these capabilities; DARI documents cannot load modules. */
export type Integration={
 analyzeProgram?(source:string):{summary?:EditorSummary;partialTypes?:Map<string,Type>;sourceHints?:SourceHints;diagnostics:Diagnostic[]};
 checkSummary?:Compiler['checkSummary'];
 checkProgram?:Compiler['checkProgram'];
 checker?:ModelCheckPort;
 executor?:ModelExecutionPort;
 options?:CheckOptions;
 symbols?:Record<string,SymbolLocation>;
 inspect?(input:unknown):unknown|Promise<unknown>;
 modelAbiTimeout?():string|undefined;
 close?():void|Promise<void>;
};

export function checkSource(integration:Integration,source:string):ProgramSummary {
 if(integration.checkSummary)return integration.checkSummary(source);
 throw Error('Integration requires a Dari program compiler with static analysis');
}

export function compileSource(integration:Integration,source:string) {
 if(integration.checkProgram)return integration.checkProgram(source);
 throw Error('Integration requires a Dari program compiler');
}

// Local drafts have no model compiler. Project the core analysis immediately,
// keeping expression nodes and execution capabilities out of editor documents.
export function localSummary({source,bindings,types,references,treeNodes,warnings}:ReturnType<typeof import('@local/dari-core').check>):ProgramSummary {
 const declarations=new Map([...bindings].map(([name,{type,internal}])=>[name,{type,internal}]));
 const clientTimeZones=[];
 for(const [asset,{ast}] of bindings)if(ast.k==='context'){
  for(const field of ast.fields)if(field.contextKey==='timeZone')clientTimeZones.push({asset,at:field.value.at});
 }
 return {source,declarations,types,references,treeNodes,warnings,clientTimeZones};
}
