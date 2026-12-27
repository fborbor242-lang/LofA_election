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

  const invalidMessage = await fetch(`http://127.0.0.1:${port}/api/public/contact-messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Sender', email: 'not-an-email', subject: 'Help', message: 'Please help.' }),
  });
  assert.equal(invalidMessage.status, 400);

  const submitted = await fetch(`http://127.0.0.1:${port}/api/public/contact-messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test Sender', email: 'sender@example.com', subject: 'Election question', message: 'Please clarify the timetable.' }),
  });
  assert.equal(submitted.status, 201);

  const unauthorizedInbox = await fetch(`http://127.0.0.1:${port}/api/contact-messages`);
  assert.equal(unauthorizedInbox.status, 401);

  const inbox = await fetch(`http://127.0.0.1:${port}/api/contact-messages`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(inbox.status, 200);
  const messages = await inbox.json();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].subject, 'Election question');
  assert.equal(messages[0].readAt, null);

  const notifications = await fetch(`http://127.0.0.1:${port}/api/notifications`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  }).then(r => r.json());
  const contactNotification = notifications.find(item => item.type === 'contact');
  assert.ok(contactNotification);
  assert.equal(contactNotification.contactMessageId, messages[0].id);

  const markedRead = await fetch(`http://127.0.0.1:${port}/api/contact-messages/${messages[0].id}/read`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${loginBody.token}` },
  });
  assert.equal(markedRead.status, 200);
  const updatedMessages = await fetch(`http://127.0.0.1:${port}/api/contact-messages`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  }).then(r => r.json());
  assert.ok(updatedMessages[0].readAt);
});

