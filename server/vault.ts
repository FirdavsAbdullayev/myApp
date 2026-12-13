import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const VAULT_FILE = path.join(DATA_DIR, 'vault.json');
const MASTER_KEY_FILE = path.join(DATA_DIR, '.vault-secret');

interface EncryptedEntry {
  iv: string;
  tag: string;
  cipher: string;
  hint: string;
  updatedAt: string;
}

type VaultShape = Record<string, Record<string, EncryptedEntry>>;

function ensureDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getMasterKey(): Buffer {
  ensureDataDir();
  const envSecret = process.env.KEY_VAULT_SECRET;
  if (envSecret && envSecret.length >= 16) {
    return crypto.scryptSync(envSecret, 'firdavs-ai-vault-salt', 32);
  }
  if (fs.existsSync(MASTER_KEY_FILE)) {
    const hex = fs.readFileSync(MASTER_KEY_FILE, 'utf8').trim();
    if (hex.length === 64) {
      return Buffer.from(hex, 'hex');
    }
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_FILE, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

function readVault(): VaultShape {
  ensureDataDir();
  if (!fs.existsSync(VAULT_FILE)) return {};
  try {
    const raw = fs.readFileSync(VAULT_FILE, 'utf8');
    return JSON.parse(raw) as VaultShape;
  } catch {
    return {};
  }
}

function writeVault(vault: VaultShape): void {
  ensureDataDir();
  fs.writeFileSync(VAULT_FILE, JSON.stringify(vault, null, 2), { mode: 0o600 });
}

export function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••' + clean.slice(-2);
  const prefix = clean.includes('-') ? clean.slice(0, Math.min(6, clean.indexOf('-') + 1)) : clean.slice(0, 3);
  return `${prefix}••••${clean.slice(-4)}`;
}

export function encryptSecret(plainText: string): {
  iv: string;
  tag: string;
  cipher: string;
  hint: string;
  updatedAt: string;
} {
  const clean = plainText.trim();
  if (!clean) {
    throw new Error('Secret value cannot be empty.');
  }
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    cipher: encrypted.toString('hex'),
    hint: maskSecret(clean),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptSecret(entry: { iv: string; tag: string; cipher: string } | undefined | null): string | null {
  if (!entry || !entry.iv || !entry.tag || !entry.cipher) return null;
  try {
    const key = getMasterKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(entry.tag, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(entry.cipher, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    return plain.trim() || null;
  } catch (err) {
    console.error('Failed to decrypt secret:', err);
    return null;
  }
}

export function setUserProviderKey(uid: string, envKeyName: string, apiKey: string): string {
  // Never store GEMINI_API_KEY in user vault; it is managed strictly via server env.
  if (envKeyName === 'GEMINI_API_KEY') {
    throw new Error('Google Gemini API key is managed automatically by the server environment.');
  }
  const clean = apiKey.trim();
  if (!clean) {
    throw new Error('API key cannot be empty.');
  }
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const hint = maskSecret(clean);

  const vault = readVault();
  if (!vault[uid]) vault[uid] = {};
  vault[uid][envKeyName] = {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    cipher: encrypted.toString('hex'),
    hint,
    updatedAt: new Date().toISOString(),
  };
  writeVault(vault);
  return hint;
}

export function removeUserProviderKey(uid: string, envKeyName: string): void {
  if (envKeyName === 'GEMINI_API_KEY') return;
  const vault = readVault();
  if (vault[uid] && vault[uid][envKeyName]) {
    delete vault[uid][envKeyName];
    writeVault(vault);
  }
}

export function getUserProviderKeyInfo(
  uid: string,
  envKeyName: string,
): { hasKey: boolean; keyHint: string; source: 'managed' | 'env' | 'vault' | 'none' } {
  if (envKeyName === 'GEMINI_API_KEY') {
    const val = process.env.GEMINI_API_KEY;
    return val && val.trim().length > 0
      ? { hasKey: true, keyHint: 'Server-managed secret', source: 'managed' }
      : { hasKey: false, keyHint: 'Not configured in Secrets', source: 'none' };
  }

  const vault = readVault();
  const entry = vault[uid]?.[envKeyName];
  if (entry) {
    return { hasKey: true, keyHint: entry.hint, source: 'vault' };
  }

  const envVal = process.env[envKeyName];
  if (envVal && envVal.trim().length > 0) {
    return { hasKey: true, keyHint: maskSecret(envVal), source: 'env' };
  }

  return { hasKey: false, keyHint: '', source: 'none' };
}

export function resolveProviderSecret(uid: string, envKeyName: string): string | null {
  if (envKeyName === 'GEMINI_API_KEY') {
    const val = process.env.GEMINI_API_KEY?.trim();
    return val || null;
  }

  const vault = readVault();
  const entry = vault[uid]?.[envKeyName];
  if (entry) {
    try {
      const key = getMasterKey();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'hex'));
      decipher.setAuthTag(Buffer.from(entry.tag, 'hex'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(entry.cipher, 'hex')),
        decipher.final(),
      ]).toString('utf8');
      if (plain.trim()) return plain.trim();
    } catch (err) {
      console.error('Failed to decrypt vault key:', err);
    }
  }

  const envVal = process.env[envKeyName]?.trim();
  return envVal || null;
}
