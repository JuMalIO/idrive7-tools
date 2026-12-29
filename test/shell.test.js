const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const scripts = [
  'tools/mgu-inputgate/files/inputgate-guard.sh',
  'tools/mgu-hmi-templates/files/mount.sh',
  'scripts/build-mgu-render.sh',
  'tools/mgu-hmi-home-button/native/build.sh',
  'tools/mgu-net-capture/native/build.sh',
];

for (const script of scripts) {
  test('shell syntax: ' + script, () => {
    const file = path.resolve(__dirname, '..', script);
    const firstLine = fs.readFileSync(file, 'utf8').split('\n')[0];
    const interpreter = firstLine.includes('bash') ? 'bash' : 'sh';
    const result = spawnSync(interpreter, ['-n', file], {
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, result.stderr);
  });
}
