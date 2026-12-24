const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

function waitForServer(port, process, timeout = 10000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (response.ok) return resolve();
      } catch {}
      if (Date.now() - started > timeout) {
        reject(new Error('Server did not start'));
        return;
      }
      setTimeout(check, 100);
    };
    process.once('exit', code => reject(new Error(`Server exited with code ${code}`)));
    check();
  });
}

test('health and public candidates endpoints work', async t => {
  const port = 5067;
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port), JWT_SECRET: 'test-secret' },
    stdio: 'inherit',
  });
  t.after(() => child.kill());

  await waitForServer(port, child);
  const health = await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.json());
  assert.equal(health.status, 'ok');

  const candidates = await fetch(`http://127.0.0.1:${port}/api/public/candidates`).then(r => r.json());
  assert.ok(Array.isArray(candidates));

  const login = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@lofa.org', password: 'Admin@123' }),
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.user.role, 'superadmin');
  assert.ok(loginBody.token);
});

