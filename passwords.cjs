const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

function validPassword(password) {
  return typeof password === 'string' && password.length >= 12 && Buffer.byteLength(password, 'utf8') <= 256;
}

function hashPassword(password) {
  if (!validPassword(password)) {
    throw new Error('Password must contain at least 12 characters and at most 256 UTF-8 bytes.');
  }
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, hash) {
  if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 256 || typeof hash !== 'string') {
    return false;
  }
  const [salt, key] = hash.split(':');
  if (!/^[0-9a-f]{32}$/.test(salt || '') || !/^[0-9a-f]{128}$/.test(key || '')) {
    return false;
  }
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(key, 'hex'));
}

module.exports = { hashPassword, validPassword, verifyPassword };
