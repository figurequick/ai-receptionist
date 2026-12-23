import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const legacyDir = path.resolve('netlify/functions');
const modernDir = path.resolve('netlify/functions-modern');
const legacyNames = fs.readdirSync(legacyDir)
  .filter(name => name.endsWith('.js'))
  .map(name => name.replace(/\.js$/, ''))
  .sort();
const modernNames = fs.readdirSync(modernDir)
  .filter(name => name.endsWith('.mjs'))
  .map(name => name.replace(/\.mjs$/, ''))
  .sort();

assert.deepEqual(modernNames, legacyNames, 'modern runtime must expose every legacy function');
for (const name of modernNames) {
  const module = await import(pathToFileURL(path.join(modernDir, `${name}.mjs`)));
  assert.equal(typeof module.default, 'function', `${name} must export a modern default function`);
}

const inventory = JSON.parse(fs.readFileSync('docs/platform-migration/FUNCTION_INVENTORY.json', 'utf8'));
assert.equal(inventory.functionCount, legacyNames.length);
assert.deepEqual(inventory.functions.map(item => item.name).sort(), legacyNames);

const health = await import(pathToFileURL(path.join(modernDir, 'health.mjs')));
const response = await health.default(
  new Request('http://localhost/.netlify/functions/health'),
  {}
);
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { ok: true });

console.log(`Modern function compatibility: ${modernNames.length}/${legacyNames.length} wrappers, all imports valid, health response preserved.`);
