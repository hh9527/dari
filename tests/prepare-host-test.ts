import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const prepare = fileURLToPath(new URL('../scripts/prepare-host.mjs', import.meta.url));
const installed = new URL('../packages/dari-model/dist/telora-host.wasm', import.meta.url);
const original = readFileSync(installed);
const dir = mkdtempSync(join(tmpdir(), 'dari host '));
try {
  const path = join(dir, 'incomplete.wasm');
  for (const name of ['memory', 'out_ptr', 'data_parse_plan']) {
    // Preserve the binary layout and all three initialization functions.
    const bytes = Buffer.from(original);
    const offset = bytes.indexOf(Buffer.from(String.fromCharCode(name.length) + name));
    assert.ok(offset >= 0);
    bytes[offset + 1] = 95;
    const exports = WebAssembly.Module.exports(new WebAssembly.Module(bytes));
    assert.ok(!exports.some(e => e.name === name));
    writeFileSync(path, bytes);
    const result = spawnSync(process.execPath, [prepare], {
      env: {...process.env, TELORA_HOST_WASM: path}, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`missing or invalid exports: ${name}\\b`));
    assert.deepEqual(readFileSync(installed), original);
  }
} finally {
  rmSync(dir, {recursive:true, force:true});
}
