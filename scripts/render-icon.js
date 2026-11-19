"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const size = 128;
const pixels = Buffer.alloc(size * size * 4);

function set(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const offset = (y * size + x) * 4;
  const srcA = a / 255;
  const dstA = pixels[offset + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA === 0) return;
  pixels[offset] = Math.round((r * srcA + pixels[offset] * dstA * (1 - srcA)) / outA);
  pixels[offset + 1] = Math.round((g * srcA + pixels[offset + 1] * dstA * (1 - srcA)) / outA);
  pixels[offset + 2] = Math.round((b * srcA + pixels[offset + 2] * dstA * (1 - srcA)) / outA);
  pixels[offset + 3] = Math.round(outA * 255);
}

function fill(r, g, b) {
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    pixels[i + 3] = 255;
  }
}

function roundRect(x0, y0, x1, y1, radius, color) {
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = x < x0 + radius ? x0 + radius - x : x > x1 - radius ? x - (x1 - radius) : 0;
      const dy = y < y0 + radius ? y0 + radius - y : y > y1 - radius ? y - (y1 - radius) : 0;
      if (dx * dx + dy * dy <= radius * radius) set(x, y, color[0], color[1], color[2], color[3] ?? 255);
    }
  }
}

function insideShield(x, y) {
  const nx = (x - 64) / 34;
  const ny = (y - 58) / 40;
  if (ny < -0.95 || ny > 1.15) return false;
  const half = ny < 0.15 ? 1 : 1 - ((ny - 0.15) / 1.0) ** 1.35;
  return Math.abs(nx) <= half;
}

function thickLine(x0, y0, x1, y1, radius, color) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
      for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) set(x, y, color[0], color[1], color[2], color[3] ?? 255);
      }
    }
  }
}

fill(15, 23, 42);
roundRect(8, 8, 119, 119, 28, [15, 23, 42]);

for (let y = 0; y < size; y += 1) {
  for (let x = 0; x < size; x += 1) {
    if (!insideShield(x, y)) continue;
    const shade = y < 52 ? [45, 212, 191] : [13, 148, 136];
    set(x, y, shade[0], shade[1], shade[2]);
  }
}

for (let y = 0; y < size; y += 1) {
  for (let x = 0; x < size; x += 1) {
    if (!insideShield(x, y)) continue;
    if (insideShield(x + 1.5, y) && insideShield(x - 1.5, y) && insideShield(x, y + 1.5) && insideShield(x, y - 1.5)) continue;
    set(x, y, 204, 251, 241);
  }
}

thickLine(48, 66, 60, 80, 5.2, [15, 23, 42]);
thickLine(60, 80, 86, 50, 5.2, [15, 23, 42]);

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const scanlines = Buffer.alloc(size * (size * 4 + 1));
for (let y = 0; y < size; y += 1) {
  const start = y * (size * 4 + 1);
  scanlines[start] = 0;
  pixels.copy(scanlines, start + 1, y * size * 4, (y + 1) * size * 4);
}

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(scanlines, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const output = path.join(__dirname, "..", "media", "icon.png");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, png);
console.log(`wrote ${output} (${png.length} bytes)`);
