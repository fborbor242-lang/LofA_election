const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function createRelay({ secret = 'a'.repeat(40), email = 'admin@gmail.com', failSend = false } = {}) {
  const sentMessages = [];
  const properties = {
    GMAIL_RELAY_SECRET: secret,
    GMAIL_SENDER_EMAIL: email,
  };
  const context = {
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: key => properties[key] || '' }),
    },
    Session: {
      getEffectiveUser: () => ({ getEmail: () => email }),
    },
    GmailApp: {
      sendEmail: (...message) => {
        if (failSend) throw new Error('Gmail send failed');
        sentMessages.push(message);
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: text => ({
        text,
        setMimeType() { return this; },
      }),
    },
  };
  const source = fs.readFileSync(path.join(__dirname, 'google-apps-script.js'), 'utf8');
  vm.runInNewContext(source, context);
  return {
    sentMessages,
    request: payload => JSON.parse(context.doPost({ postData: { contents: JSON.stringify(payload) } }).text),
    secret,
  };
}

test('Gmail relay verifies its sender and only accepts a valid secret', () => {
  const relay = createRelay();

  assert.deepEqual(relay.request({ action: 'verify', secret: relay.secret }), {
    ok: true,
    email: 'admin@gmail.com',
    supportsOtp: true,
  });
  assert.deepEqual(relay.request({ action: 'verify', secret: 'wrong-secret' }), {
    ok: false,
    error: 'unauthorized',
  });
  assert.equal(relay.sentMessages.length, 0);
});

test('Gmail relay sends only reset links for the production application', () => {
  const relay = createRelay();
  const resetUrl = `https://lof-a-election.vercel.app/reset-password?token=${'a'.repeat(64)}`;

  assert.deepEqual(relay.request({
    action: 'send',
    secret: relay.secret,
    to: 'admin@example.com',
    resetUrl,
  }), { ok: true });
  assert.equal(relay.sentMessages.length, 1);
  assert.equal(relay.sentMessages[0][0], 'admin@example.com');
  assert.match(relay.sentMessages[0][2], new RegExp(resetUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  assert.deepEqual(relay.request({
    action: 'send',
    secret: relay.secret,
    to: 'admin@example.com',
    resetUrl: 'https://attacker.example/reset',
  }), { ok: false, error: 'invalid_reset_link' });
  assert.equal(relay.sentMessages.length, 1);
});

test('Gmail relay sends exactly eight-digit login codes', () => {
  const relay = createRelay();

  assert.deepEqual(relay.request({
    action: 'send_otp',
    secret: relay.secret,
    to: 'admin@example.com',
    code: '00123456',
  }), { ok: true });
  assert.equal(relay.sentMessages.length, 1);
  assert.equal(relay.sentMessages[0][0], 'admin@example.com');
  assert.match(relay.sentMessages[0][2], /00123456/);

  for (const code of ['1234567', '123456789', '1234abcd']) {
    assert.deepEqual(relay.request({
      action: 'send_otp',
      secret: relay.secret,
      to: 'admin@example.com',
      code,
    }), { ok: false, error: 'invalid_otp' });
  }
  assert.equal(relay.sentMessages.length, 1);
});

test('Gmail relay reports delivery failures without claiming success', () => {
  const relay = createRelay({ failSend: true });

  assert.deepEqual(relay.request({
    action: 'send',
    secret: relay.secret,
    to: 'admin@example.com',
    resetUrl: `https://lof-a-election.vercel.app/reset-password?token=${'b'.repeat(64)}`,
  }), { ok: false, error: 'send_failed' });
  assert.deepEqual(relay.request({
    action: 'send_otp',
    secret: relay.secret,
    to: 'admin@example.com',
    code: '00123456',
  }), { ok: false, error: 'send_failed' });
  assert.equal(relay.sentMessages.length, 0);
});
