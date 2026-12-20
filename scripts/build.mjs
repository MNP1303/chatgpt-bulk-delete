// Builds the unpacked extension into dist/extension and the mock test bench
// into dist/mock. Usage: node scripts/build.mjs
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const extDir = path.join(dist, 'extension');
const mockDir = path.join(dist, 'mock');

const common = { bundle: true, format: 'iife', target: 'chrome120', legalComments: 'none', logLevel: 'warning' };

await rm(extDir, { recursive: true, force: true });
await rm(mockDir, { recursive: true, force: true });
await mkdir(path.join(extDir, 'icons'), { recursive: true });
await mkdir(mockDir, { recursive: true });

const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

// Extension
await build({ ...common, define: { __CGBD_VERSION__: JSON.stringify(pkg.version) }, entryPoints: [path.join(root, 'src/content/index.ts')], outfile: path.join(extDir, 'content.js') });
await copyFile(path.join(root, 'src/content/styles.css'), path.join(extDir, 'content.css'));

const manifest = JSON.parse(await readFile(path.join(root, 'src/manifest.json'), 'utf8'));
manifest.version = pkg.version;
await writeFile(path.join(extDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

for (const size of [16, 32, 48, 128]) {
  await writeFile(path.join(extDir, 'icons', `icon${size}.png`), drawIcon(size));
}

// Mock test bench (uses the exact same content.js / content.css)
await build({ ...common, entryPoints: [path.join(root, 'mock/mock.ts')], outfile: path.join(mockDir, 'mock.js') });
for (const file of ['index.html', 'mock.css']) await copyFile(path.join(root, 'mock', file), path.join(mockDir, file));
await copyFile(path.join(extDir, 'content.js'), path.join(mockDir, 'content.js'));
await copyFile(path.join(extDir, 'content.css'), path.join(mockDir, 'content.css'));

console.log(`Built v${pkg.version}: ${path.relative(root, extDir)} (load this folder in Chrome) and ${path.relative(root, mockDir)}`);

// ---------------------------------------------------------------------------
// Icon: dark rounded square with a white check mark, drawn with 4x4 supersampling.

function drawIcon(size) {
  const samples = 4;
  const rgba = Buffer.alloc(size * size * 4);
  const radius = 0.22;
  const check = [
    [0.27, 0.53],
    [0.43, 0.69],
    [0.74, 0.35],
  ];
  const stroke = 0.075;
  const distToSegment = (px, py, [ax, ay], [bx, by]) => {
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  };
  const inRoundedSquare = (x, y) => {
    const cx = Math.min(Math.max(x, radius), 1 - radius);
    const cy = Math.min(Math.max(y, radius), 1 - radius);
    return Math.hypot(x - cx, y - cy) <= radius;
  };
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let cover = 0;
      let white = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          if (!inRoundedSquare(x, y)) continue;
          cover++;
          const d = Math.min(distToSegment(x, y, check[0], check[1]), distToSegment(x, y, check[1], check[2]));
          if (d <= stroke) white++;
        }
      }
      const n = samples * samples;
      const w = cover ? white / cover : 0;
      const i = (py * size + px) * 4;
      rgba[i] = Math.round(0x2b + (0xff - 0x2b) * w);
      rgba[i + 1] = Math.round(0x2f + (0xff - 0x2f) * w);
      rgba[i + 2] = Math.round(0x36 + (0xff - 0x36) * w);
      rgba[i + 3] = Math.round((cover / n) * 255);
    }
  }
  return encodePng(size, size, rgba);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
