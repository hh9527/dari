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
const functions = new Set(WebAssembly.Module.exports(host).filter(e => e.kind === 'function').map(e => e.name));
if (WebAssembly.Module.imports(host).length || !['alloc', 'dealloc', 'init_manifest'].every(name => functions.has(name))) {
  throw Error('Expected a standalone Telora runtime Host: ' + path);
}
const dist = join(root, 'packages/dari-model/dist');
mkdirSync(dist, {recursive: true});
writeFileSync(join(dist, 'telora-host.wasm'), bytes);
