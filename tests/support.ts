import {resolve as execute} from '../packages/dari-core/src/runtime.ts';
import type {Program} from '../packages/dari-core/src/compiler.ts';
import type {ModelExecutionPort} from '../packages/dari-core/src/model.ts';
/** Extracted regression fixtures supply the execution port explicitly through this test-only helper. */
export const resolve=(p:Program,inputs={},execution={})=>execute(p,inputs,{model:p.model as ModelExecutionPort,...execution});
