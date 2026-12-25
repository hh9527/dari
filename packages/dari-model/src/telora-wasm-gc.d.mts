import type {InputOrigin,ModelDiagnostic} from '@local/dari-core';
export class TeloraWasmGc {
 constructor(modelBytes:Uint8Array,hostBytes:Uint8Array);
 request(method:string,input:unknown,origins?:InputOrigin[]):{schema:string;error:boolean;ok:unknown;diagnostics:ModelDiagnostic[]};
}
