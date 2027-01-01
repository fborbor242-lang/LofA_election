const crypto = require('crypto');

function generateLoginOtp() {
  return String(crypto.randomInt(0, 100000000)).padStart(8, '0');
}

function hashLoginOtp(challengeId, code, secret) {
  return crypto.createHmac('sha256', secret).update(`${challengeId}:${code}`).digest('hex');
}

function verifyLoginOtp(challengeId, code, expectedHash, secret) {
  if (!/^\d{8}$/.test(code) || !/^[a-f0-9]{64}$/.test(expectedHash)) return false;
  const expected = Buffer.from(expectedHash, 'hex');
  const provided = Buffer.from(hashLoginOtp(challengeId, code, secret), 'hex');
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

module.exports = { generateLoginOtp, hashLoginOtp, verifyLoginOtp };
