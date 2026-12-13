import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function renderIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const radius = maskable ? 0 : size * 0.24;
  const cx = size / 2;
  const cy = size / 2;
  const starScale = maskable ? 0.25 : 0.31;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Rounded rectangle signed distance
      let alpha = 1;
      if (!maskable) {
        const dx = Math.max(Math.abs(x + 0.5 - cx) - (size / 2 - radius), 0);
        const dy = Math.max(Math.abs(y + 0.5 - cy) - (size / 2 - radius), 0);
        const dist = Math.hypot(dx, dy) - radius;
        alpha = Math.max(0, Math.min(1, 0.5 - dist));
      }

      const t = Math.min(1, Math.max(0, (x + y) / (2 * size)));
      // Gradient #6867E8 -> #9951E8 -> #E847A7
      let r, g, b;
      if (t < 0.5) {
        const k = t * 2;
        r = lerp(0x68, 0x99, k);
        g = lerp(0x67, 0x51, k);
        b = lerp(0xe8, 0xe8, k);
      } else {
        const k = (t - 0.5) * 2;
        r = lerp(0x99, 0xe8, k);
        g = lerp(0x51, 0x47, k);
        b = lerp(0xe8, 0xa7, k);
      }

      // 4-point sparkle star shape centered at (cx, cy)
      const nx = Math.abs(x + 0.5 - cx) / (size * starScale);
      const ny = Math.abs(y + 0.5 - cy) / (size * starScale);
      // Astroid-like concave 4-point star: (nx^0.62 + ny^0.62) <= 1
      const starVal = Math.pow(nx, 0.62) + Math.pow(ny, 0.62);
      const starCov = Math.max(0, Math.min(1, (1 - starVal) * (size * 0.14) + 0.5));

      const fr = lerp(r, 255, starCov);
      const fg = lerp(g, 255, starCov);
      const fb = lerp(b, 255, starCov);

      buf[idx] = Math.round(fr);
      buf[idx + 1] = Math.round(fg);
      buf[idx + 2] = Math.round(fb);
      buf[idx + 3] = Math.round(alpha * 255);
    }
  }

  return encodePng(size, size, buf);
}

const outDir = path.resolve(process.cwd(), 'public');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'pwa-192x192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(outDir, 'pwa-512x512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(outDir, 'pwa-maskable-512x512.png'), renderIcon(512, true));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), renderIcon(180, true));
console.log('Generated PNG icons successfully.');
