// Pure-Node WasmGC service runtime bridging `ontology_ic.wasm` (`__telora_gc_*`) and `telora-host.wasm`.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function readSection(mod, name, required = false) {
 const sections = WebAssembly.Module.customSections(mod, name);
 if (sections.length > 1 || (required && sections.length !== 1)) {
  throw Error(`Invalid ${name} WasmGC custom section`);
 }
 return sections[0] ? new Uint8Array(sections[0]) : null;
}

function packStrings(items) {
 const parts = items.map(s => (typeof s === 'string' ? encoder.encode(s) : s));
 let total = 4;
 for (const p of parts) total += 4 + p.length;
 const buf = new Uint8Array(total);
 const view = new DataView(buf.buffer);
 view.setUint32(0, parts.length, true);
 let off = 4;
 for (const p of parts) {
  view.setUint32(off, p.length, true);
  off += 4;
  buf.set(p, off);
  off += p.length;
 }
 return buf;
}

function unpackStrings(buf) {
 const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
 const count = view.getUint32(0, true);
 const out = new Array(count);
 let off = 4;
 for (let i = 0; i < count; i++) {
  const len = view.getUint32(off, true);
  off += 4;
  out[i] = buf.slice(off, off + len);
  off += len;
 }
 return out;
}

function originPathKey(key, segments) {
 return (key ? '1:' : '0:') + segments.map(s => (typeof s === 'string' ? 'K:' + s : 'I:' + s)).join('\x00');
}

export class TeloraWasmGc {
 constructor(modelBytes, hostBytes) {
  this.hostModule = new WebAssembly.Module(hostBytes);
  if (WebAssembly.Module.imports(this.hostModule).length !== 0) {
   throw Error('telora-host.wasm must have zero imports');
  }
  this.modelModule = new WebAssembly.Module(modelBytes);

  const manifestRaw = readSection(this.modelModule, 'telora.gc.manifest', true);
  this.manifest = JSON.parse(decoder.decode(manifestRaw));

  const buildRaw = readSection(this.modelModule, 'telora.gc.build', false);
  this.publication = buildRaw ? JSON.parse(decoder.decode(buildRaw)) : null;
  if (this.publication && ![5, 6].includes(this.publication.version)) {
   throw Error(`Unsupported WasmGC publication version ${this.publication.version}`);
  }

  const dataRaw = readSection(this.modelModule, 'telora.gc.data', false);
  this.bundledData = dataRaw ? JSON.parse(decoder.decode(dataRaw)) : [];

  const maxSrcId = this.manifest.sources.reduce((m, s) => Math.max(m, s.id), 0);
  this.baseNextSrcId = maxSrcId + 1;
  this.inputSrcId = maxSrcId + 1;
  this.bootAndInit();
 }

 bootAndInit() {
  const host = new WebAssembly.Instance(this.hostModule, {}).exports;
  this.host = host;

  const hostOut = () => {
   const ptr = host.out_ptr() >>> 0;
   const len = host.out_len() >>> 0;
   return new Uint8Array(host.memory.buffer, ptr, len).slice();
  };

  const withHostBytes = (u8, fn) => {
   if (!u8 || u8.length === 0) return fn(0, 0);
   const ptr = host.alloc(u8.length) >>> 0;
   new Uint8Array(host.memory.buffer, ptr, u8.length).set(u8);
   try {
    return fn(ptr, u8.length);
   } finally {
    host.dealloc(ptr, u8.length);
   }
  };

  const withHostTwo = (u1, u2, fn) => withHostBytes(u1, (p1, l1) => withHostBytes(u2, (p2, l2) => fn(p1, l1, p2, l2)));
  const withHostThree = (u1, u2, u3, fn) => withHostTwo(u1, u2, (p1, l1, p2, l2) => withHostBytes(u3, (p3, l3) => fn(p1, l1, p2, l2, p3, l3)));

  const metaBytes = encoder.encode(JSON.stringify({
   sources: this.manifest.sources,
   globals: this.manifest.globals,
  }));
  const initMetaOk = withHostBytes(metaBytes, (p, l) => host.init_manifest(p, l));
  if (initMetaOk !== 1) {
   throw Error('Failed to load manifest into telora-host.wasm: ' + decoder.decode(hostOut()));
  }

  let model = null;

  const ensureGcMem = needed => {
   if (needed > 0 && model.__telora_gc_mem_ensure(needed) !== 1) {
    throw Error('Out of WasmGC scratch memory');
   }
  };

  const readGcBytes = (arr, s, e) => {
   const len = e - s;
   if (len <= 0) return new Uint8Array(0);
   ensureGcMem(len);
   const n = model.__telora_gc_bytes_to_mem(arr, s, e, 0);
   return new Uint8Array(model.__telora_gc_mem.buffer, 0, n).slice();
  };

  const readGcStr = sref => {
   const len = model.__telora_gc_str_len(sref);
   if (len <= 0) return new Uint8Array(0);
   ensureGcMem(len);
   const n = model.__telora_gc_str_to_mem(sref, 0);
   return new Uint8Array(model.__telora_gc_mem.buffer, 0, n).slice();
  };

  const allocGcBytes = u8 => {
   if (!u8 || u8.length === 0) return model.__telora_gc_bytes_from_mem(0, 0);
   ensureGcMem(u8.length);
   new Uint8Array(model.__telora_gc_mem.buffer, 0, u8.length).set(u8);
   return model.__telora_gc_bytes_from_mem(0, u8.length);
  };

  const allocGcStr = (loc, u8) => {
   if (!u8 || u8.length === 0) return model.__telora_gc_str_new(loc, 0, 0);
   ensureGcMem(u8.length);
   new Uint8Array(model.__telora_gc_mem.buffer, 0, u8.length).set(u8);
   return model.__telora_gc_str_new(loc, 0, u8.length);
  };

  const allocGcBytesVal = (loc, u8) => {
   if (!u8 || u8.length === 0) return model.__telora_gc_bytes_val_new(loc, 0, 0);
   ensureGcMem(u8.length);
   new Uint8Array(model.__telora_gc_mem.buffer, 0, u8.length).set(u8);
   return model.__telora_gc_bytes_val_new(loc, 0, u8.length);
  };

  const buildValueFromPlan = planBytes => {
   const view = new DataView(planBytes.buffer, planBytes.byteOffset, planBytes.byteLength);
   const nodeCount = view.getUint32(0, true);
   const rootIdx = view.getUint32(4, true);
   let off = 8;
   const built = new Array(nodeCount);
   for (let idx = 0; idx < nodeCount; idx++) {
    const loc = view.getBigInt64(off, true);
    off += 8;
    const tag = planBytes[off++];
    if (tag === 0) {
     built[idx] = model.__telora_gc_val_none(loc);
    } else if (tag === 1) {
     built[idx] = model.__telora_gc_val_bool(loc, 1);
    } else if (tag === 2) {
     built[idx] = model.__telora_gc_val_bool(loc, 0);
    } else if (tag === 3) {
     const n = view.getBigInt64(off, true);
     off += 8;
     built[idx] = model.__telora_gc_val_int(loc, n);
    } else if (tag === 4) {
     const f = view.getFloat64(off, true);
     off += 8;
     built[idx] = model.__telora_gc_val_float(loc, f);
    } else if (tag === 5) {
     const slen = view.getUint32(off, true);
     off += 4;
     const sb = planBytes.subarray(off, off + slen);
     off += slen;
     built[idx] = model.__telora_gc_val_str(loc, allocGcStr(loc, sb));
    } else if (tag === 6) {
     const alen = view.getUint32(off, true);
     off += 4;
     const backing = model.__telora_gc_val_arr_backing_new(alen);
     for (let i = 0; i < alen; i++) {
      const childIdx = view.getUint32(off, true);
      off += 4;
      model.__telora_gc_val_arr_backing_set(backing, i, built[childIdx]);
     }
     built[idx] = model.__telora_gc_val_arr_new(loc, backing, alen);
    } else if (tag === 7) {
     const olen = view.getUint32(off, true);
     off += 4;
     const kArr = model.__telora_gc_val_dict_keys_new(olen);
     const vArr = model.__telora_gc_val_dict_vals_new(olen);
     for (let i = 0; i < olen; i++) {
      const kloc = view.getBigInt64(off, true);
      off += 8;
      const klen = view.getUint32(off, true);
      off += 4;
      const kb = planBytes.subarray(off, off + klen);
      off += klen;
      const childIdx = view.getUint32(off, true);
      off += 4;
      model.__telora_gc_val_dict_keys_set(kArr, i, allocGcStr(kloc, kb));
      model.__telora_gc_val_dict_vals_set(vArr, i, built[childIdx]);
     }
     const dict = model.__telora_gc_val_dict_new(loc, kArr, vArr, olen);
     built[idx] = model.__telora_gc_val_object_new(loc, dict);
    } else {
     throw Error(`Invalid JSON plan tag ${tag}`);
    }
   }
   return built[rootIdx];
  };

  const writeValueStream = val => {
   const chunks = [];
   let total = 0;
   const pushBytes = b => { chunks.push(b); total += b.length; };
   const pushU8 = v => pushBytes(new Uint8Array([v]));
   const pushU32 = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); pushBytes(b); };
   const pushI64 = v => { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, v, true); pushBytes(b); };
   const pushF64 = v => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, true); pushBytes(b); };
   const pushStr = sref => { const b = readGcStr(sref); pushU32(b.length); pushBytes(b); };

   const visit = v => {
    const tag = model.__telora_gc_val_tag(v);
    pushU8(tag);
    if (tag <= 2) return;
    if (tag === 3) { pushI64(model.__telora_gc_val_as_int(v)); return; }
    if (tag === 4) { pushF64(model.__telora_gc_val_as_float(v)); return; }
    if (tag === 5) { pushStr(model.__telora_gc_val_as_str(v)); return; }
    if (tag === 6) {
     const len = model.__telora_gc_val_arr_len(v);
     pushU32(len);
     for (let i = 0; i < len; i++) visit(model.__telora_gc_val_arr_get(v, i));
     return;
    }
    if (tag === 7) {
     const len = model.__telora_gc_val_obj_len(v);
     pushU32(len);
     for (let i = 0; i < len; i++) {
      pushStr(model.__telora_gc_val_obj_key(v, i));
      visit(model.__telora_gc_val_obj_val(v, i));
     }
     return;
    }
    throw Error(`Invalid Value variant tag ${tag}`);
   };

   visit(val);
   const out = new Uint8Array(total);
   let off = 0;
   for (const c of chunks) {
    out.set(c, off);
    off += c.length;
   }
   return out;
  };

  const dataFormats = new Map([['json', 1], ['yaml', 2], ['toml', 3]]);
  const parseData = (format, arr, start, end, callLoc, subjLoc) => {
   const bytes = readGcBytes(arr, start, end);
   const fallback = subjLoc !== 0n ? subjLoc : callLoc;
   const ok = withHostBytes(bytes, (p, l) => host.data_parse_plan(format, p, l, 0, 0, fallback, callLoc, 1));
   return ok === 1 ? buildValueFromPlan(hostOut()) : null;
  };

  const telora_host = {
   fail(loc, arr, s, e) {
    const b = readGcBytes(arr, s, e);
    withHostBytes(b, (p, l) => host.fail(loc, p, l));
   },
   fail_code(loc, code) { host.fail_code(loc, code); },
   warn(loc, arr, s, e) {
    const b = readGcBytes(arr, s, e);
    withHostBytes(b, (p, l) => host.warn(loc, p, l));
   },
   blame_new(loc, arr, s, e) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.blame_new(loc, p, l));
   },
   blame_add_subject(id, subjLoc) { host.blame_add_subject(id, subjLoc); },
   blame_raise(callLoc, id) { host.blame_raise(callLoc, id); },
   blame_message(id, loc) {
    host.blame_message(id);
    return allocGcStr(loc, hostOut());
   },
   blame_with_message(id, arr, s, e, _loc) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.blame_with_message(id, p, l));
   },
   diag_enter() { host.diag_enter(); },
   diag_leave_count() { return host.diag_leave_count(); },
   diag_captured_severity(idx) { return host.diag_captured_severity(idx); },
   diag_captured_msg(idx) {
    host.diag_captured_msg(idx);
    const loc = host.out_loc();
    return allocGcStr(loc, hostOut());
   },
   diag_captured_loc_count(idx) { return host.diag_captured_loc_count(idx); },
   diag_captured_loc(idx, k) { return host.diag_captured_loc(idx, k); },
   debug_emit() {},
   bytes_eq(a, as_, ae, b, bs, be) {
    const la = ae - as_, lb = be - bs;
    if (la !== lb) return 0;
    const va = readGcBytes(a, as_, ae);
    const vb = readGcBytes(b, bs, be);
    return Buffer.compare(va, vb) === 0 ? 1 : 0;
   },
   bytes_cmp(a, as_, ae, b, bs, be) {
    const va = readGcBytes(a, as_, ae);
    const vb = readGcBytes(b, bs, be);
    return Math.sign(Buffer.compare(va, vb));
   },
   bytes_concat(a, as_, ae, b, bs, be) {
    const va = readGcBytes(a, as_, ae);
    const vb = readGcBytes(b, bs, be);
    const joined = new Uint8Array(va.length + vb.length);
    joined.set(va, 0);
    joined.set(vb, va.length);
    return allocGcBytes(joined);
   },
   str_len_chars(arr, s, e) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.str_len_chars(p, l));
   },
   str_starts_with(a, as_, ae, b, bs, be) {
    const la = ae - as_, lb = be - bs;
    if (lb > la) return 0;
    const va = readGcBytes(a, as_, ae);
    const vb = readGcBytes(b, bs, be);
    return Buffer.compare(va.subarray(0, lb), vb) === 0 ? 1 : 0;
   },
   str_ends_with(a, as_, ae, b, bs, be) {
    const la = ae - as_, lb = be - bs;
    if (lb > la) return 0;
    const va = readGcBytes(a, as_, ae);
    const vb = readGcBytes(b, bs, be);
    return Buffer.compare(va.subarray(la - lb), vb) === 0 ? 1 : 0;
   },
   str_contains(a, as_, ae, b, bs, be) {
    const va = readGcBytes(a, as_, ae);
    const vb = readGcBytes(b, bs, be);
    return Buffer.from(va).includes(Buffer.from(vb)) ? 1 : 0;
   },
   str_replace(a, as_, ae, pat, ps, pe, to, ts, te, loc) {
    const ba = readGcBytes(a, as_, ae);
    const bp = readGcBytes(pat, ps, pe);
    const bt = readGcBytes(to, ts, te);
    withHostThree(ba, bp, bt, (pa, la, pp, lp, pt, lt) => host.str_replace(pa, la, pp, lp, pt, lt));
    return allocGcStr(loc, hostOut());
   },
   str_split(a, as_, ae, sep, ss, se, mode, loc) {
    const ba = readGcBytes(a, as_, ae);
    const bs = readGcBytes(sep, ss, se);
    withHostTwo(ba, bs, (pa, la, ps, ls) => host.str_split(pa, la, ps, ls, mode));
    const parts = unpackStrings(hostOut());
    const outArr = model.__telora_gc_any_arr_new(parts.length);
    for (let i = 0; i < parts.length; i++) {
     model.__telora_gc_any_arr_set(outArr, i, allocGcStr(loc, parts[i]));
    }
    return outArr;
   },
   str_join(strs, count, sep, ss, se, loc) {
    const n = Math.max(0, count);
    const sepB = readGcBytes(sep, ss, se);
    const pieces = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
     if (i !== 0 && sepB.length > 0) {
      pieces.push(sepB);
      total += sepB.length;
     }
     const b = readGcStr(model.__telora_gc_any_arr_get(strs, i));
     pieces.push(b);
     total += b.length;
    }
    const joined = new Uint8Array(total);
    let off = 0;
    for (const p of pieces) {
     joined.set(p, off);
     off += p.length;
    }
    return allocGcStr(loc, joined);
   },
   str_transform(a, as_, ae, op, n, p, ps, pe, loc) {
    const ba = readGcBytes(a, as_, ae);
    const bp = readGcBytes(p, ps, pe);
    withHostTwo(ba, bp, (pa, la, pp, lp) => host.str_transform(pa, la, op, n, pp, lp));
    return allocGcStr(loc, hostOut());
   },
   int_to_str(val, loc) {
    host.int_to_str(val);
    return allocGcStr(loc, hostOut());
   },
   float_to_str(val, loc) {
    host.float_to_str(val);
    return allocGcStr(loc, hostOut());
   },
   parse_int(arr, s, e, loc) {
    const b = readGcBytes(arr, s, e);
    const ok = withHostBytes(b, (p, l) => host.parse_int(p, l));
    return ok === 1 ? model.__telora_gc_int_new(loc, host.out_loc()) : null;
   },
   parse_float(arr, s, e, loc) {
    const b = readGcBytes(arr, s, e);
    const ok = withHostBytes(b, (p, l) => host.parse_float(p, l));
    if (ok !== 1) return null;
    const tmp = new DataView(new ArrayBuffer(8));
    tmp.setBigInt64(0, host.out_loc(), true);
    return model.__telora_gc_float_new(loc, tmp.getFloat64(0, true));
   },
   float_rem(a, b) { return a % b; },
   fmt_empty() { return host.fmt_empty(); },
   fmt_write_str(f, arr, s, e) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.fmt_write_str(f, p, l));
   },
   fmt_write_int(f, v) { return host.fmt_write_int(f, v); },
   fmt_write_float(f, v, jsonMode) { return host.fmt_write_float(f, v, jsonMode); },
   fmt_encode_json_str(f, arr, s, e) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.fmt_encode_json_str(f, p, l));
   },
   fmt_write_fmt(f, other) { return host.fmt_write_fmt(f, other); },
   fmt_render(f, loc) {
    host.fmt_render(f);
    return allocGcStr(loc, hostOut());
   },
   fmt_eq(a, b) { return host.fmt_eq(a, b); },
   fmt_prepare(arr, s, e, loc) {
    const b = readGcBytes(arr, s, e);
    const len = withHostBytes(b, (p, l) => host.fmt_prepare(p, l, loc));
    if (len < 0) return null;
    const parts = unpackStrings(hostOut());
    const outArr = model.__telora_gc_any_arr_new(parts.length);
    for (let i = 0; i < parts.length; i++) {
     model.__telora_gc_any_arr_set(outArr, i, allocGcStr(loc, parts[i]));
    }
    return outArr;
   },
   data_parse: parseData,
   // WasmGC v5 imports json_parse without the v6 format argument.
   json_parse: parseData.bind(null, dataFormats.get('json')),
   json_stringify(val, indent, callLoc) {
    let stream;
    try {
     stream = writeValueStream(val);
    } catch (error) {
     const msg = encoder.encode(error instanceof Error ? error.message : String(error));
     const vloc = model.__telora_gc_val_loc(val);
     withHostBytes(msg, (p, l) => host.fail(vloc, p, l));
     return null;
    }
    const ok = withHostBytes(stream, (p, l) => host.json_stringify_stream(p, l, indent));
    if (ok !== 1) {
     const errBytes = hostOut();
     const vloc = model.__telora_gc_val_loc(val);
     withHostBytes(errBytes, (p, l) => host.fail(vloc, p, l));
     return null;
    }
    return allocGcStr(callLoc, hostOut());
   },
   regex_compile(arr, s, e, loc) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.regex_compile(p, l, loc));
   },
   regex_is_match(id, arr, s, e) {
    const b = readGcBytes(arr, s, e);
    return withHostBytes(b, (p, l) => host.regex_is_match(id, p, l));
   },
   regex_group_span(id, arr, s, e, nameArr, ns, ne) {
    const b = readGcBytes(arr, s, e);
    const nb = readGcBytes(nameArr, ns, ne);
    return withHostTwo(b, nb, (p, l, np, nl) => host.regex_group_span(id, p, l, s, np, nl));
   },
   regex_eq(a, b) { return host.regex_eq(a, b); },
   hash_sha256(arr, s, e, loc) {
    const b = readGcBytes(arr, s, e);
    withHostBytes(b, (p, l) => host.hash_sha256(p, l));
    return allocGcStr(loc, hostOut());
   },
   hash_new() { return host.hash_new(); },
   hash_update(id, kind, arr, s, e, intVal) {
    const b = (kind === 0 || kind === 1) ? readGcBytes(arr, s, e) : null;
    return b ? withHostBytes(b, (p, l) => host.hash_update(id, kind, p, l, intVal))
             : host.hash_update(id, kind, 0, 0, intVal);
   },
   hash_finish(id, loc) {
    host.hash_finish(id);
    return allocGcBytesVal(loc, hostOut());
   },
   hash_eq(a, b) { return host.hash_eq(a, b); },
   sort_string_pairs(keys, vals, len) {
    const n = Math.max(0, len);
    const entries = new Array(n);
    for (let i = 0; i < n; i++) {
     const kRef = model.__telora_gc_any_arr_get(keys, i);
     const vRef = model.__telora_gc_any_arr_get(vals, i);
     entries[i] = { kb: Buffer.from(readGcStr(kRef)), kRef, vRef };
    }
    entries.sort((a, b) => Buffer.compare(a.kb, b.kb));
    for (let i = 1; i < entries.length; i++) {
     if (Buffer.compare(entries[i - 1].kb, entries[i].kb) === 0) return i;
    }
    for (let i = 0; i < entries.length; i++) {
     model.__telora_gc_any_arr_set(keys, i, entries[i].kRef);
     model.__telora_gc_any_arr_set(vals, i, entries[i].vRef);
    }
    return -1;
   },
   path_op(op, arr, s, e, loc) {
    const b = readGcBytes(arr, s, e);
    const len = withHostBytes(b, (p, l) => host.path_op(op, p, l));
    return len < 0 ? null : allocGcStr(loc, hostOut());
   },
   path_join(strs, count, loc) {
    const n = Math.max(0, count);
    const items = new Array(n);
    for (let i = 0; i < n; i++) items[i] = readGcStr(model.__telora_gc_any_arr_get(strs, i));
    const packed = packStrings(items);
    withHostBytes(packed, (p, l) => host.path_join_pack(p, l));
    return allocGcStr(loc, hostOut());
   },
   source_name(packedLoc) {
    host.source_name(packedLoc);
    return allocGcStr(packedLoc, hostOut());
   },
   source_coords(packedLoc, kind) { return host.source_coords(packedLoc, kind); },
   blame_from_last_json() { return host.blame_from_last_json(); },
   service_reply(payload, isErr, diags, _diagsTy, callLoc) {
    const payloadStr = decoder.decode(readGcStr(payload));
    const count = model.__telora_gc_diag_arr_len(diags);
    const diagList = new Array(count);
    for (let i = 0; i < count; i++) {
     const d = model.__telora_gc_diag_arr_get(diags, i);
     const sevCode = model.__telora_gc_diag_severity(d);
     const severity = sevCode === 0 ? 'Error' : sevCode === 1 ? 'Warning' : 'Info';
     const message = decoder.decode(readGcStr(model.__telora_gc_diag_message(d)));
     const lcount = model.__telora_gc_diag_locs_len(d);
     const locs = new Array(lcount);
     for (let j = 0; j < lcount; j++) {
      locs[j] = {
       source: decoder.decode(readGcStr(model.__telora_gc_diag_loc_source(d, j))),
       start: {
        line: Number(model.__telora_gc_diag_loc_point(d, j, 0)),
        offset: Number(model.__telora_gc_diag_loc_point(d, j, 1)),
       },
       end: {
        line: Number(model.__telora_gc_diag_loc_point(d, j, 2)),
        offset: Number(model.__telora_gc_diag_loc_point(d, j, 3)),
       },
      };
     }
     diagList[i] = { severity, message, locs };
    }
    const reply = `{"schema":"telora.service/v1","ok":${payloadStr},"error":${isErr !== 0},"diagnostics":${JSON.stringify(diagList)}}`;
    return allocGcStr(callLoc, encoder.encode(reply));
   },
   publish_info(kind, name, value) {
    const nb = readGcStr(name);
    const vb = readGcStr(value);
    return withHostTwo(nb, vb, (pn, ln, pv, lv) => host.publish_info(kind, pn, ln, pv, lv));
   },
   blame_warn(callLoc, id) { host.blame_warn(callLoc, id); },
   set_init_root(idx) { host.set_init_root(idx); },
   global_enter(idx) { host.global_enter(idx); },
   global_leave() { host.global_leave(); },
   regex_check_fields(loc, id, arr) {
    const n = model.__telora_gc_any_arr_len(arr);
    const items = new Array(n);
    for (let i = 0; i < n; i++) items[i] = readGcStr(model.__telora_gc_any_arr_get(arr, i));
    const packed = packStrings(items);
    return withHostBytes(packed, (p, l) => host.regex_check_fields_pack(loc, id, p, l));
   },
   fmt_concat(sArr, sStart, sLen, fArr, fStart, fLen) {
    const sn = Math.max(0, sLen);
    const fn = Math.max(0, fLen);
    const sItems = new Array(sn);
    for (let i = 0; i < sn; i++) sItems[i] = readGcStr(model.__telora_gc_any_arr_get(sArr, sStart + i));
    const sPacked = packStrings(sItems);
    const fIds = new Uint8Array(fn * 4);
    const fView = new DataView(fIds.buffer);
    for (let i = 0; i < fn; i++) {
     fView.setUint32(i * 4, model.__telora_gc_handle_val(model.__telora_gc_any_arr_get(fArr, fStart + i)), true);
    }
    return withHostTwo(sPacked, fIds, (ps, ls, pf) => host.fmt_concat_pack(ps, ls, pf, fn));
   },
   sdk_staged_call() { return null; },
  };

  model = new WebAssembly.Instance(this.modelModule, { telora_host }).exports;
  this.model = model;
  this.allocGcStr = allocGcStr;
  this.readGcStr = readGcStr;
  this.withHostBytes = withHostBytes;
  this.hostOut = hostOut;
  this.buildValueFromPlan = buildValueFromPlan;

  for (const name of ['__telora_gc_mem', '__telora_root', '__telora_service_init', '__telora_service_transform']) {
   if (!model[name]) throw Error(`WasmGC model missing export ${name}`);
  }

  for (const data of this.bundledData) {
   const format = dataFormats.get(data.format ?? 'json');
   if (!format) throw Error(`Unsupported WasmGC data format ${data.format} for ${data.name}`);
   const bytes = Uint8Array.from(data.bytes ?? data.json_bytes);
   const ok = withHostBytes(bytes, (p, l) => host.data_parse_plan(format, p, l, 0, 0, 0n, 0n, 0));
   if (ok !== 1) {
    throw Error(`WasmGC bundled data ${JSON.stringify(data.name)} parse failed: ${decoder.decode(hostOut())}`);
   }
   const valRef = buildValueFromPlan(hostOut());
   const rc = model.__telora_inject_data(data.symbol, valRef);
   if (rc !== 1) {
    throw Error(`WasmGC data module ${JSON.stringify(data.name)} rejected by __telora_inject_data`);
   }
  }

  const plan = model.__telora_root();
  if (!plan) throw Error('WasmGC service plan evaluated to null');
  const k0 = model.__telora_gc_val_dict_keys_new(0);
  const v0 = model.__telora_gc_val_dict_vals_new(0);
  const emptyDict = model.__telora_gc_val_dict_new(0n, k0, v0, 0);
  const initOk = model.__telora_service_init(plan, emptyDict);
  host.get_diagnostics_json();
  const diags = JSON.parse(decoder.decode(hostOut()));
  if (initOk !== 1 || diags.some(d => d.severity === 'Error')) {
   const msg = diags.map(d => d.message).filter(Boolean).join('; ');
   throw Error(msg ? `service initialization failed: ${msg}` : 'service initialization failed');
  }
  this.initBlamesLen = host.blames_len() >>> 0;
  this.poisoned = false;
 }

 buildLocatedValue(envelope, origins) {
  const model = this.model;
  const host = this.host;
  const spanMap = new Map();
  for (const o of origins) {
   const start = o.span.start >>> 0;
   const end = o.span.end >>> 0;
   if (start > end || end >= 33554432) {
    throw Error(`Invalid located input span ${start}..${end}`);
   }
   const packed = host.pack_loc(this.inputSrcId, start, end);
   if (packed < 0n) throw Error(`Invalid located input span ${start}..${end}`);
   spanMap.set(originPathKey(Boolean(o.key), ['input', ...o.path]), packed);
  }

  const allocGcStr = this.allocGcStr;
  const buildRec = (path, value) => {
   const nodeLoc = spanMap.get(originPathKey(false, path)) ?? 0n;
   if (value === null || value === undefined) return model.__telora_gc_val_none(nodeLoc);
   if (typeof value === 'boolean') return model.__telora_gc_val_bool(nodeLoc, value ? 1 : 0);
   if (typeof value === 'bigint') return model.__telora_gc_val_int(nodeLoc, value);
   if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw Error('Located input Float must be finite');
    if (Number.isInteger(value) && !Object.is(value, -0) && Number.isSafeInteger(value)) {
     return model.__telora_gc_val_int(nodeLoc, BigInt(value));
    }
    return model.__telora_gc_val_float(nodeLoc, value);
   }
   if (typeof value === 'string') {
    return model.__telora_gc_val_str(nodeLoc, allocGcStr(nodeLoc, encoder.encode(value)));
   }
   if (Array.isArray(value)) {
    const backing = model.__telora_gc_val_arr_backing_new(value.length);
    for (let i = 0; i < value.length; i++) {
     path.push(i);
     model.__telora_gc_val_arr_backing_set(backing, i, buildRec(path, value[i]));
     path.pop();
    }
    return model.__telora_gc_val_arr_new(nodeLoc, backing, value.length);
   }
   if (typeof value === 'object') {
    const entries = Object.entries(value)
     .filter(([, v]) => v !== undefined)
     .map(([k, v]) => ({ k, kb: Buffer.from(k, 'utf8'), v }))
     .sort((a, b) => Buffer.compare(a.kb, b.kb));
    const kArr = model.__telora_gc_val_dict_keys_new(entries.length);
    const vArr = model.__telora_gc_val_dict_vals_new(entries.length);
    for (let i = 0; i < entries.length; i++) {
     const { k, kb, v } = entries[i];
     path.push(k);
     const keyLoc = spanMap.get(originPathKey(true, path)) ?? nodeLoc;
     const valRef = buildRec(path, v);
     path.pop();
     model.__telora_gc_val_dict_keys_set(kArr, i, allocGcStr(keyLoc, kb));
     model.__telora_gc_val_dict_vals_set(vArr, i, valRef);
    }
    const dict = model.__telora_gc_val_dict_new(nodeLoc, kArr, vArr, entries.length);
    return model.__telora_gc_val_object_new(nodeLoc, dict);
   }
   throw Error(`Unsupported located value type ${typeof value}`);
  };

  return buildRec([], envelope);
 }

 request(method, input, origins = []) {
  if (this.poisoned) {
   this.bootAndInit();
  } else {
   try {
    this.model.__telora_service_reset?.();
    this.host.reset_request(this.initBlamesLen);
   } catch {
    this.bootAndInit();
   }
  }
  this.poisoned = true;
  this.host.register_input_source(this.inputSrcId);
  const inputRef = this.buildLocatedValue({ method, input }, origins);
  const outRef = this.model.__telora_service_transform(inputRef);
  this.host.get_diagnostics_json();
  const extraDiags = JSON.parse(decoder.decode(this.hostOut()));
  if (outRef) {
   const reply = JSON.parse(decoder.decode(this.readGcStr(outRef)));
   if (extraDiags.length > 0) {
    reply.diagnostics = [...(reply.diagnostics ?? []), ...extraDiags];
   }
   this.poisoned = false;
   return reply;
  }
  this.poisoned = false;
  return {
   schema: 'telora.service/v1',
   ok: null,
   error: true,
   diagnostics: extraDiags,
  };
 }
}
