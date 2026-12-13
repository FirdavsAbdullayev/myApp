import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const MEDIA_DIR = path.resolve(process.cwd(), '.data', 'media');
const SECRET_FILE = path.resolve(process.cwd(), '.data', '.media-hmac');

function ensureMediaDir(): void {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

function getHmacSecret(): string {
  ensureMediaDir();
  if (process.env.MEDIA_HMAC_SECRET) return process.env.MEDIA_HMAC_SECRET;
  if (fs.existsSync(SECRET_FILE)) {
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  }
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
  return secret;
}

function sanitizeSegment(seg: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(seg)) {
    throw new Error('Invalid media identifier');
  }
  return seg;
}

function extFromMime(mimeType: string): string {
  if (mimeType.includes('png')) return 'png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('mp4')) return 'mp4';
  if (mimeType.includes('webm')) return 'webm';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  return 'bin';
}

export function saveMediaAsset(
  ownerId: string,
  buffer: Buffer,
  mimeType: string,
): { mediaId: string; ext: string; url: string } {
  ensureMediaDir();
  const safeOwner = sanitizeSegment(ownerId);
  const mediaId = crypto.randomUUID().replace(/-/g, '');
  const ext = extFromMime(mimeType);
  const ownerDir = path.resolve(MEDIA_DIR, safeOwner);
  if (!ownerDir.startsWith(MEDIA_DIR + path.sep)) {
    throw new Error('Invalid owner media directory');
  }
  fs.mkdirSync(ownerDir, { recursive: true });
  const filename = `${mediaId}.${ext}`;
  const targetPath = path.resolve(ownerDir, filename);
  if (!targetPath.startsWith(ownerDir + path.sep)) {
    throw new Error('Invalid target media path');
  }
  fs.writeFileSync(targetPath, buffer);
  fs.writeFileSync(
    path.resolve(ownerDir, `${mediaId}.meta.json`),
    JSON.stringify({ mimeType, ext, createdAt: Date.now() }),
  );
  const url = createSignedMediaUrl(safeOwner, mediaId);
  return { mediaId, ext, url };
}

export function createSignedMediaUrl(ownerId: string, mediaId: string): string {
  const safeOwner = sanitizeSegment(ownerId);
  const safeId = sanitizeSegment(mediaId);
  // Valid for 30 days so saved gallery items keep rendering seamlessly
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const payload = `${safeOwner}:${safeId}:${exp}`;
  const sig = crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('hex');
  return `/api/media/${safeOwner}/${safeId}?exp=${exp}&sig=${sig}`;
}

export function readSignedMediaAsset(
  ownerId: string,
  mediaId: string,
  expStr: string,
  sig: string,
): { buffer: Buffer; mimeType: string; filename: string } | null {
  try {
    const safeOwner = sanitizeSegment(ownerId);
    const safeId = sanitizeSegment(mediaId);
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || Date.now() > exp) return null;

    const payload = `${safeOwner}:${safeId}:${exp}`;
    const expectedSig = crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('hex');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const ownerDir = path.resolve(MEDIA_DIR, safeOwner);
    if (!ownerDir.startsWith(MEDIA_DIR + path.sep)) return null;
    const metaPath = path.resolve(ownerDir, `${safeId}.meta.json`);
    if (!metaPath.startsWith(ownerDir + path.sep) || !fs.existsSync(metaPath)) return null;

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { mimeType: string; ext: string };
    const filePath = path.resolve(ownerDir, `${safeId}.${meta.ext}`);
    if (!filePath.startsWith(ownerDir + path.sep) || !fs.existsSync(filePath)) return null;

    return {
      buffer: fs.readFileSync(filePath),
      mimeType: meta.mimeType,
      filename: `firdavs-ai-${safeId.slice(0, 8)}.${meta.ext}`,
    };
  } catch {
    return null;
  }
}
