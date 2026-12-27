const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const activationDir = path.join(root, 'tools', 'activation');
const testsDir = path.join(root, 'tests');
const activationTests = fs.readdirSync(activationDir)
  .filter(name => name.endsWith('.test.js'))
  .sort()
  .map(name => ({ file: path.join('tools', 'activation', name), args: ['--test'] }));
const otherTests = fs.readdirSync(testsDir)
  .filter(name => name.endsWith('.test.js') || name.endsWith('.mjs'))
  .sort()
  .map(name => ({ file: path.join('tests', name), args: [] }));
const suites = [...activationTests, ...otherTests];
const failed = [];

for (const suite of suites) {
  console.log(`\n=== ${suite.file} ===`);
  const result = spawnSync(process.execPath, [...suite.args, suite.file], {
    cwd: root,
    stdio: 'inherit'
  });
  if (result.error) console.error(result.error);
  if (result.status === 0) {
    console.log(`PASS ${suite.file}`);
  } else {
    failed.push(suite.file);
    console.log(`FAIL ${suite.file} (exit ${result.status == null ? 'unknown' : result.status})`);
  }
}

console.log(`\nTest files: ${suites.length - failed.length} passed, ${failed.length} failed.`);
if (failed.length) process.exitCode = 1;
