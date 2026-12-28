import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = join(root, 'dist', 'telora');
const supplied = process.env.TELORA_HOST_WASM;
if (!supplied) {
  execFileSync('just', ['build-host-wasm', target], {
    cwd: resolve(root, '../telora'), stdio: 'inherit',
  });
}
const path = supplied ? resolve(supplied) : join(target, 'telora-host.wasm');
const bytes = readFileSync(path);
const host = new WebAssembly.Module(bytes);
// Keep the build contract aligned with the functions used by telora-wasm-gc.mjs.
const required = `
alloc blame_add_subject blame_from_last_json blame_message blame_new blame_raise blame_warn
blame_with_message blames_len data_parse_plan dealloc diag_captured_loc diag_captured_loc_count
diag_captured_msg diag_captured_severity diag_enter diag_leave_count fail fail_code float_to_str
fmt_concat_pack fmt_empty fmt_encode_json_str fmt_eq fmt_prepare fmt_render fmt_write_float
fmt_write_fmt fmt_write_int fmt_write_str get_diagnostics_json global_enter global_leave hash_eq
hash_finish hash_new hash_sha256 hash_update init_manifest int_to_str json_stringify_stream
out_len out_loc out_ptr pack_loc parse_float parse_int path_join_pack path_op publish_info
regex_check_fields_pack regex_compile regex_eq regex_group_span regex_is_match
register_input_source reset_request set_init_root source_coords source_name str_len_chars
str_replace str_split str_transform warn
`.trim().split(/\s+/);
const exportsByName = new Map(WebAssembly.Module.exports(host).map(e => [e.name, e.kind]));
const missing = required.filter(name => exportsByName.get(name) !== 'function');
if (exportsByName.get('memory') !== 'memory') missing.push('memory');
if (WebAssembly.Module.imports(host).length || missing.length) {
  throw Error(`Expected a standalone Telora runtime Host: ${path}; missing or invalid exports: ${missing.join(', ') || 'none'}; imports: ${WebAssembly.Module.imports(host).length}`);
}
const dist = join(root, 'packages/dari-model/dist');
mkdirSync(dist, {recursive: true});
writeFileSync(join(dist, 'telora-host.wasm'), bytes);
