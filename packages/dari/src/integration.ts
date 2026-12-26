import type {ModelCheckPort,ModelExecutionPort} from '@local/dari-core';
import {check,type Diagnostic,type Type,type Program,type CheckOptions} from '@local/dari-core';
import type {Range} from './lsp/protocol.ts';
export type SymbolLocation={uri:string;range:Range};
/** A trusted host module supplies these capabilities; DARI documents cannot load modules. */
export type Integration={
 analyzeProgram?(source:string):{program?:Program;partialTypes?:Map<string,Type>;diagnostics:Diagnostic[]};
 checkProgram?(source:string):Program;
 checker?:ModelCheckPort;
 executor?:ModelExecutionPort;
 options?:CheckOptions;
 symbols?:Record<string,SymbolLocation>;
 inspect?(input:unknown):unknown|Promise<unknown>;
 modelAbiTimeout?():string|undefined;
 close?():void|Promise<void>;
};

export function checkSource(integration:Integration,source:string):Program {
 if(integration.checkProgram)return integration.checkProgram(source);
 if(integration.checker)throw Error('Model integration requires a Dari program compiler');
 return check(source,undefined,integration.options);
}
