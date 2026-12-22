// 生成夸克网盘 Lite（Quark Cloud Drive Lite）应用图标（纯 Node，无第三方依赖）：深蓝渐变底 + 白环金尾的 Q 字徽标。
// 用法：node scripts/gen-icons.mjs
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(__dirname, "../src-tauri/icons");
mkdirSync(outDir, { recursive: true });

// ---------- PNG 编码 ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size, pixels) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const o = rowStart + 1 + x * 4;
      raw[o] = pixels[i];
      raw[o + 1] = pixels[i + 1];
      raw[o + 2] = pixels[i + 2];
      raw[o + 3] = pixels[i + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- 像素绘制 ----------

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * clamp(t, 0, 1);
const smooth = (edge0, edge1, x) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

function sdRoundedRect(x, y, hw, hh, r) {
  const qx = Math.abs(x) - hw + r;
  const qy = Math.abs(y) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function drawIcon(size) {
  const pixels = new Uint8Array(size * size * 4);
  const aa = 0.03; // 抗锯齿软边宽度（归一化坐标）
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = ((y + 0.5) / size) * 2 - 1;
      const idx = (y * size + x) * 4;

      // 圆角方形底：范围 ±0.94，圆角 0.28
      const sdBase = sdRoundedRect(nx, ny, 0.94, 0.94, 0.28);
      const baseAlpha = 1 - smooth(-aa, aa, sdBase);
      if (baseAlpha <= 0) {
        pixels[idx + 3] = 0;
        continue;
      }

      // 背景：左上 #1d4ed8 → 右下 #070d19，加一点左上高光
      const g = clamp((nx + ny + 2) / 4, 0, 1);
      let r = mix(29, 7, g);
      let gr = mix(78, 13, g);
      let b = mix(216, 25, g);
      const glow = Math.exp(-((nx + 0.45) ** 2 + (ny + 0.55) ** 2) * 2.2);
      r += glow * 22;
      gr += glow * 48;
      b += glow * 70;

      // Q 字环：白色圆环
      const cx = -0.02;
      const cy = 0.02;
      const ring = Math.abs(Math.hypot(nx - cx, ny - cy) - 0.4) - 0.075;
      const ringAlpha = 1 - smooth(-aa, aa, ring);
      if (ringAlpha > 0) {
        const t = clamp((ny + 0.42) / 0.84, 0, 1);
        const rr = mix(255, 219, t);
        const rg = mix(255, 234, t);
        const rb = mix(255, 254, t);
        r = mix(r, rr, ringAlpha);
        gr = mix(gr, rg, ringAlpha);
        b = mix(b, rb, ringAlpha);
      }

      // Q 字尾：金色斜线（从环内到右下）
      const tail = sdSegment(nx, ny, 0.13, 0.17, 0.4, 0.46) - 0.07;
      const tailAlpha = 1 - smooth(-aa, aa, tail);
      if (tailAlpha > 0) {
        r = mix(r, 217, tailAlpha);
        gr = mix(gr, 178, tailAlpha);
        b = mix(b, 106, tailAlpha);
      }

      pixels[idx] = Math.round(clamp(r, 0, 255));
      pixels[idx + 1] = Math.round(clamp(gr, 0, 255));
      pixels[idx + 2] = Math.round(clamp(b, 0, 255));
      pixels[idx + 3] = Math.round(baseAlpha * 255);
    }
  }
  return pixels;
}

const pngCache = new Map();
function pngAt(size) {
  if (!pngCache.has(size)) pngCache.set(size, encodePng(size, drawIcon(size)));
  return pngCache.get(size);
}

// ---------- 写出各格式 ----------

const png32 = pngAt(32);
const png128 = pngAt(128);
const png256 = pngAt(256);
const png512 = pngAt(512);

writeFileSync(resolve(outDir, "32x32.png"), png32);
writeFileSync(resolve(outDir, "128x128.png"), png128);
writeFileSync(resolve(outDir, "128x128@2x.png"), png256);
writeFileSync(resolve(outDir, "icon.png"), png512);

// ICO：PNG 压缩条目（256x256，Vista+ 支持）
function buildIco(png) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(1, 4); // count
  const entry = Buffer.alloc(16);
  entry[0] = 0; // width 256
  entry[1] = 0; // height 256
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12); // offset
  return Buffer.concat([header, entry, png]);
}
writeFileSync(resolve(outDir, "icon.ico"), buildIco(png256));

// ICNS：包含 ic07(128) / ic08(256) / ic09(512)
function buildIcns(entries) {
  const parts = entries.map(([type, png]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, "ascii");
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.write("icns", 0, 4, "ascii");
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}
writeFileSync(
  resolve(outDir, "icon.icns"),
  buildIcns([
    ["ic07", png128],
    ["ic08", png256],
    ["ic09", png512],
  ]),
);

console.log("icons written to", outDir);
