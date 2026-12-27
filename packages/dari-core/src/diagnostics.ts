export * from '../../../../lab-ontology/query/src/diagnostics.ts';

import type {Diagnostic as QueryDiagnostic} from '../../../../lab-ontology/query/src/diagnostics.ts';

type Position = {line:number;character:number};
/** Present on compiler findings. Host diagnostics may supply only absolute offsets. */
export type Diagnostic = QueryDiagnostic & {range?:{start:Position;end:Position}};
