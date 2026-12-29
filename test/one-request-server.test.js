const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const MODULE = path.resolve(
  __dirname,
  '../dist/shared/js/one-request-server.js'
);

function waitFor(predicate, timeoutMs) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;

    const poll = () => {
      if (predicate()) {
        resolve();
      } else if (Date.now() > deadline) {
        reject(new Error('timed out'));
      } else {
        setTimeout(poll, 10);
      }
    };

    poll();
  });
}

async function startService(t, maxRequestBytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idrive7-server-test-'));
  const socketPath = path.join(dir, 'test.sock');
  const code = `
    const { runService, answerLine } = require(${JSON.stringify(MODULE)});
    runService('test', () => ({
      name: 'test',
      maxRequestBytes: ${String(maxRequestBytes)},
      answer(request) {
        if (request.fail) throw new Error('bad request');
        return [answerLine({ echo: request.say ?? null }), Buffer.from('BIN')];
      }
    }));
  `;
  const child = spawn(
    process.execPath,
    ['-e', code, '--', '--listen', socketPath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  t.after(() => {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await waitFor(() => {
    if (child.exitCode !== null) {
      throw new Error('service exited: ' + stderr);
    }
    return fs.existsSync(socketPath);
  }, 3000);
  return socketPath;
}

function request(socketPath, chunks) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const received = [];

    socket.on('connect', async () => {
      for (const chunk of chunks) {
        if (Array.isArray(chunk)) {
          socket.write(chunk[0]);
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
          socket.write(chunk[1]);
        } else {
          socket.write(chunk);
        }
      }
    });
    socket.on('data', (chunk) => received.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(received)));
    socket.on('error', reject);
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error('client timed out'));
    });
  });
}

test('one request answers JSON and trailing bytes', async (t) => {
  const socketPath = await startService(t, 100);
  const answer = await request(socketPath, ['{"say":"ok"}\n']).then((data) =>
    data.toString('utf8')
  );

  assert.equal(answer, '{"echo":"ok"}\nBIN');
});

test('a malformed request gets an error line', async (t) => {
  const socketPath = await startService(t, 100);
  const answer = await request(socketPath, ['{"fail":true}\n']).then((data) =>
    data.toString('utf8')
  );

  assert.equal(answer, '{"error":"bad request"}\n');
});

test('a UTF-8 character split across writes is kept intact', async (t) => {
  const socketPath = await startService(t, 100);
  const bytes = Buffer.from('{"say":"€"}\n', 'utf8');
  const split = bytes.indexOf(0xe2) + 1;
  const answer = await request(socketPath, [
    [bytes.subarray(0, split), bytes.subarray(split)],
  ]).then((data) => data.toString('utf8'));

  assert.equal(answer, '{"echo":"€"}\nBIN');
});

test('an oversized request is refused', async (t) => {
  const socketPath = await startService(t, 20);
  const answer = await request(socketPath, ['x'.repeat(30)]).then((data) =>
    data.toString('utf8')
  );

  assert.equal(answer, '{"error":"the request is longer than 20 bytes"}\n');
});
