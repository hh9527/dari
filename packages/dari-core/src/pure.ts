/** RFC 0006 value ABI. Arguments are already evaluated, including local slots.
 * The generated code selects branches and projects map_opt fields lazily. */
import type {Type} from './compiler.ts';
import type {HostPort} from './host.ts';
import {calendarBucket,calendarFunctions,isCalendarPart,utcBucket} from './calendar.ts';
import {epochMillis,instantFromEpochMillis,instantFromIso,scaleDuration} from './time-values.ts';
import {primaryCodecs} from './primary-codecs.ts';
import {inSubnet} from './ipv4.ts';

export const TABLE_COUNTS = Symbol('tableCounts');
export const TABLE_BOUNDARY_TIE = Symbol('tableBoundaryTie');
const ENUM_OWNER = Symbol('enumOwner');
type Action = null | 'Calendar' | {Convert:number} | {ScaleRight:number} |
  {Bucket:string} | {ZonedBucket:string} | {Lookup:string};

// Only into_opt creates a row wrapper. Its public tag may also be a domain
// enum or a record field. The loader preserves private data symbols in VM copies.
const OPTION_ROW = Symbol('optionRow');
function optionRow(value:any):boolean {
  return value != null && Object.hasOwn(value,OPTION_ROW);
}
export function optionPresent(value:any):boolean {
  return value != null && (!optionRow(value) || value[OPTION_ROW] === true);
}
export function unwrapOption(value:any) {
  if (!optionRow(value)) return value;
  return value[OPTION_ROW] ? value.value : null;
}
function field(value:any,key:string) {
  if (value == null || typeof key !== 'string') throw Error('Expected a record and field name');
  if ((key === 'fetched_count' || key === 'total_count') && (Array.isArray(value) || Object.hasOwn(value,TABLE_COUNTS))) {
    return (value as any)[TABLE_COUNTS]?.[key] ?? value.length;
  }
  if (key === 'has_boundary_tie' && (Array.isArray(value) || Object.hasOwn(value,TABLE_BOUNDARY_TIE) ||
      optionRow(value))) {
    return Boolean(value[TABLE_BOUNDARY_TIE]?.tied);
  }
  const data = Object.getOwnPropertyDescriptor(value,key);
  if (!data || !('value' in data)) throw Error(`Missing value field ${key}`);
  return data.value;
}
function unary(op:string,value:any) {
  switch (op) {
    case '!': return value === null ? null : !value;
    case '-': return value === null ? null : -value;
    default: throw Error(`Unsupported unary operator ${op}`);
  }
}
function factor(scale:number) {
  if (!Number.isFinite(scale) || scale <= 0) throw Error('Invalid compiled conversion factor');
  return scale;
}
function scaled(value:any,action:Action) {
  if (action === null) return value;
  if (typeof action !== 'object' || !Object.hasOwn(action,'ScaleRight')) throw Error('Expected ScaleRight');
  return value * factor((action as {ScaleRight:number}).ScaleRight);
}
function primitiveBinary(op:string,left:any,right:any,action:Action=null) {
  if (op === '&&' || op === '||') {
    const decisive = op === '||';
    if (left === decisive || right === decisive) return decisive;
    return left === null || right === null ? null : !decisive;
  }
  const missing = left === null || right === null;
  const b = missing ? null : scaled(right,action);
  switch (op) {
    case '+': return missing ? null : left+b;
    case '-': return missing ? null : left-b;
    case '*': return missing ? null : left*b;
    case '/': return missing || b === 0 ? null : left/b;
    case '%': return missing || b === 0 ? null : left%b;
    case '==': return missing ? null : left === b;
    case '!=': return missing ? null : left !== b;
    case '<': return missing ? null : left < b;
    case '<=': return missing ? null : left <= b;
    case '>': return missing ? null : left > b;
    case '>=': return missing ? null : left >= b;
    default: throw Error(`Unsupported binary operator ${op}`);
  }
}

const durationFactors = new Map(Object.entries({milliseconds:1,seconds:1000,minutes:60000,hours:3600000,days:86400000}));
function withBoundaryTie(rows:readonly unknown[],value:object) {
  const tie = Object.getOwnPropertyDescriptor(rows,TABLE_BOUNDARY_TIE);
  if (!tie) return value;
  return Object.defineProperty({...value},TABLE_BOUNDARY_TIE,{value:tie.value});
}
const asciiLower = (s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
const calendar = new Map(Object.entries(calendarFunctions).map(([name,fn])=>[name,fn.run]));
function synchronous(value:any) {
  if (typeof value?.then === 'function') throw Error('Pure expressions require synchronous values');
  return value;
}

/** Capture only the two time window implementations and published scalar parsers.
 * No Host object or general function registry is exposed to generated code. */
export function createPure(types:ReadonlyMap<string,Type>=new Map(),functions?:HostPort['functions']) {
  const windows = {time_window:functions?.time_window?.run,time_windows:functions?.time_windows?.run};
  // Model enum values are tagged records. A literal retains its codec identity
  // across the artifact data boundary, without adding a public record field.
  function variant(owner:string,name:string) {
    const codec = types.get(owner)?.codec;
    if (!codec?.variants) return name;
    const value = synchronous(codec.parse(name));
    if (typeof value === 'string') return value;
    return Object.freeze(Object.defineProperty({tag:value.tag},ENUM_OWNER,{value:owner}));
  }
  function binary(op:string,left:any,right:any,action:Action=null) {
    if (left !== null && right !== null && (left?.tag !== undefined || right?.tag !== undefined)) {
      const owner = left?.[ENUM_OWNER] ?? right?.[ENUM_OWNER];
      const codec = types.get(owner)?.codec;
      if (codec?.variants) return primitiveBinary(op,codec.encode(left),codec.encode(right),action);
      if (op !== '==' && op !== '!=') throw Error('Missing enum comparison contract');
      return primitiveBinary(op,left?.tag ?? left,right?.tag ?? right,action);
    }
    return primitiveBinary(op,left,right,action);
  }
  function call(name:string,args:readonly any[],action:Action=null):any {
    const [a,b,c] = args;
    if (action === 'Calendar') {
      const run = calendar.get(name);
      if (!run) throw Error(`Unsupported calendar function ${name}`);
      return run([...args]);
    }
    const durationFactor = durationFactors.get(name);
    if (durationFactor !== undefined) return scaleDuration(a,durationFactor,name);
    switch (name) {
      case 'table':
        if (!Array.isArray(a)) throw Error('Expected literal table rows');
        return a;
      case 'into_opt': {
        if (!Array.isArray(a) || a.length>1) throw Error('into_opt requires at most one row');
        const option = a.length ? {tag:'Some',value:a[0]} : {tag:'None'};
        return Object.defineProperty(withBoundaryTie(a,option),OPTION_ROW,{value:a.length===1});
      }
      case 'into_one':
        if (!Array.isArray(a) || a.length!==1) throw Error('into_one requires exact single-row result');
        return withBoundaryTie(a,a[0]);
      case 'is_empty': return a.length===0;
      case 'is_some': return optionPresent(a);
      case 'is_none': return !optionPresent(a);
      case 'Instant': return instantFromIso(a);
      case 'instant_from_epoch_millis': return instantFromEpochMillis(a);
      case 'TimeZone': case 'LocalDate': return primaryCodecs[name].parse(a);
      case 'time_window': case 'time_windows': {
        const run = windows[name];
        if (!run) throw Error(`Missing calendar function ${name}`);
        return synchronous(run([...args]));
      }
      case 'time_bucket': {
        if (!action || typeof action !== 'object' || !('ZonedBucket' in action || 'Bucket' in action)) throw Error('Missing compiled bucket unit');
        const unit = 'ZonedBucket' in action ? action.ZonedBucket : action.Bucket;
        const value = 'ZonedBucket' in action ? calendarBucket(a,unit,c) : utcBucket(a,unit);
        return value === null || isCalendarPart(unit) ? value : epochMillis(value);
      }
      case 'convert': case 'convert!': {
        if (!action || typeof action !== 'object' || !('Convert' in action)) throw Error('Missing compiled conversion');
        if (a === null) return null;
        const result = a * factor(action.Convert);
        if (!Number.isFinite(result)) throw Error('convert! result exceeds the floating-point range');
        return result;
      }
      case 'difference': case 'ratio': case 'growth_rate': {
        if (a === null || b === null) return null;
        const right = scaled(b,action);
        if (name === 'difference') return a-right;
        if (name === 'ratio') return right === 0 ? null : a/right;
        return right > 0 ? (a-right)/right : null;
      }
      case 'round':
        if (b !== undefined && (!Number.isInteger(b) || b<0 || b>15)) throw Error('round precision must be 0..15');
        return a === null ? null : Number(a.toFixed(b??0));
      case 'concat': return args.includes(null) ? null : args.join('');
      case 'least': case 'greatest': {
        if (a === null || b === null) return null;
        return binary(name === 'least' ? '<=' : '>=', a, b, action) ? a : b;
      }
      case 'lookup': case 'lookup!':
        if (a === null) return null;
        for (const entry of b) if (binary('==',field(entry,'value'),a)) return field(entry,'label');
        return null;
      case 'in_subnet': case 'not_in_subnet': {
        if (a === null || b === null) return null;
        const result = inSubnet(a,b);
        return result === null ? null : name === 'in_subnet' ? !!result : !result;
      }
      case 'contains': case 'not_contains': case 'starts_with': case 'ends_with':
      case 'contains_exact': case 'starts_with_exact': case 'ends_with_exact': {
        if (a === null || b === null) return null;
        const exact = name.endsWith('_exact');
        const x = exact ? a : asciiLower(a), y = exact ? b : asciiLower(b);
        if (name.startsWith('starts_with')) return x.startsWith(y);
        if (name.startsWith('ends_with')) return x.endsWith(y);
        return name === 'not_contains' ? !x.includes(y) : x.includes(y);
      }
      default: {
        let base = types.get(name);
        if (base?.kind !== 'nominal' || args.length !== 1) throw Error(`Unsupported pure function ${name}`);
        while (!base.codec && base.kind === 'nominal' && base.inner) base = base.inner;
        const codec = base.codec ?? (base.name && Object.hasOwn(primaryCodecs,base.name) ? primaryCodecs[base.name] : undefined);
        if (!codec || codec.variants) throw Error(`Invalid nominal constructor ${name}`);
        return synchronous(codec.parse(a));
      }
    }
  }
  return Object.freeze({call,binary,unary,field,present:optionPresent,unwrap:unwrapOption,variant});
}
export const pure = createPure();
export type Pure = typeof pure;
