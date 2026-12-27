const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const toolsDir = path.join(root, 'tools');
const activationDir = path.join(root, 'tools', 'activation');
const testsDir = path.join(root, 'tests');
const timeoutMs = Number(process.env.TEST_SUITE_TIMEOUT_MS) || 120000;

const activationTests = fs.readdirSync(activationDir)
  .filter(name => name.endsWith('.test.js'))
  .sort()
  .map(name => ({ file: path.join('tools', 'activation', name), args: ['--test'] }));

const rootToolTests = fs.readdirSync(toolsDir)
  .filter(name => name.endsWith('.test.js') || name.endsWith('.test.mjs'))
  .sort()
  .map(name => {
    const file = path.join(toolsDir, name);
    const source = fs.readFileSync(file, 'utf8');
    const usesNodeTest = /(?:require\(['"]node:test['"]\)|from\s+['"]node:test['"])/.test(source);
    return {
      file: path.join('tools', name),
      args: usesNodeTest ? ['--test'] : []
    };
  });

const otherTests = fs.readdirSync(testsDir)
  .filter(name => name.endsWith('.test.js') || name.endsWith('.mjs'))
  .sort()
  .map(name => ({ file: path.join('tests', name), args: [] }));

const suites = [...activationTests, ...rootToolTests, ...otherTests];
const failed = [];

for (const suite of suites) {
  console.log(`\n=== ${suite.file} ===`);
  const result = spawnSync(process.execPath, [...suite.args, suite.file], {
    cwd: root,
    stdio: 'inherit',
    timeout: timeoutMs,
    killSignal: 'SIGTERM'
  });
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      console.error(`TIMEOUT after ${timeoutMs}ms: ${suite.file}`);
    } else {
      console.error(result.error);
    }
  }
  if (result.status === 0 && !result.error) {
    console.log(`PASS ${suite.file}`);
  } else {
    failed.push(suite.file);
    const reason = result.error && result.error.code === 'ETIMEDOUT' ? `timeout ${timeoutMs}ms` : `exit ${result.status == null ? 'unknown' : result.status}`;
    console.log(`FAIL ${suite.file} (${reason})`);
  }
}

console.log(`\nTest files: ${suites.length - failed.length} passed, ${failed.length} failed.`);
if (failed.length) process.exitCode = 1;
