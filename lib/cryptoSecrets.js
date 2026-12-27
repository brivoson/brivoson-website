const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./db');

let cachedKey = null;

function getMasterKey() {
  if (cachedKey) return cachedKey;
  const envKey = (process.env.BRIVOSON_MASTER_KEY || '').trim();
  if (envKey) {
    cachedKey = crypto.createHash('sha256').update(envKey).digest();
    return cachedKey;
  }
  // Fallback: auto-generate a persistent 32-byte key in data/master.key (0600) so encryption
  // works out of the box even before BRIVOSON_MASTER_KEY is explicitly configured in .env.
  const keyFile = path.join(DATA_DIR, 'master.key');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (hex.length >= 32) {
      cachedKey = crypto.createHash('sha256').update(hex).digest();
      return cachedKey;
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFile, generated + '\n', { mode: 0o600 });
  cachedKey = crypto.createHash('sha256').update(generated).digest();
  return cachedKey;
}

function encryptSecret(plaintext) {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`;
}

function decryptSecret(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('invalid encrypted secret format');
  }
  const key = getMasterKey();
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const enc = Buffer.from(parts[3], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function maskKeyHint(raw) {
  const s = String(raw || '').trim();
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

module.exports = {
  encryptSecret,
  decryptSecret,
  maskKeyHint,
};
