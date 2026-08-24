/**
 * scripts/generate-icons.js
 * 图标生成脚本（纯 Node 实现，无第三方依赖）：
 * - build/icon.png（1024x1024 应用图标，蓝紫渐变 + 白色「H」标识）
 * - build/trayTemplate.png / trayTemplate@2x.png（macOS 托盘模板图标，黑色+透明）
 * - build/tray.ico（Windows 托盘图标）
 * - build/icon.ico（Windows 应用图标，内嵌 PNG 的 ICO 容器）
 *
 * macOS 的 .icns 由 iconutil 基于本脚本产出的 iconset 生成（见 package.json 说明）。
 * 第二阶段替换品牌图标时，仅需重新生成同名文件，代码无需改动。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BUILD_DIR = path.join(__dirname, '..', 'build');

/* ------------------------------------------------------------------ */
/* 最小 PNG 编码器                                                     */
/* ------------------------------------------------------------------ */

/** CRC32 查找表 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * 计算缓冲区 CRC32。
 * @param {Buffer} buf 数据
 * @returns {number} CRC32 值
 */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 构造 PNG 数据块。
 * @param {string} type 块类型（如 IHDR）
 * @param {Buffer} data 块数据
 * @returns {Buffer} 完整块（长度+类型+数据+CRC）
 */
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/**
 * 将 RGBA 像素数据编码为 PNG。
 * @param {number} width 宽
 * @param {number} height 高
 * @param {Buffer} rgba RGBA 像素数据
 * @returns {Buffer} PNG 文件内容
 */
function encodePNG(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 颜色类型：RGBA
  // 每行前置过滤字节 0（无过滤）
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/* ------------------------------------------------------------------ */
/* 简易画布（alpha 混合）                                               */
/* ------------------------------------------------------------------ */

/**
 * 创建 RGBA 画布。
 * @param {number} size 边长（正方形）
 * @returns {{size:number, data:Buffer, set:Function, blend:Function}} 画布对象
 */
function createCanvas(size) {
  const data = Buffer.alloc(size * size * 4);
  return {
    size,
    data,
    /**
     * 覆盖写入像素。
     */
    set(x, y, r, g, b, a) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      const i = (y * size + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    },
    /**
     * alpha 混合写入像素。
     */
    blend(x, y, r, g, b, a) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      const i = (y * size + x) * 4;
      const srcA = a / 255;
      const dstA = data[i + 3] / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA === 0) return;
      data[i] = Math.round((r * srcA + data[i] * dstA * (1 - srcA)) / outA);
      data[i + 1] = Math.round((g * srcA + data[i + 1] * dstA * (1 - srcA)) / outA);
      data[i + 2] = Math.round((b * srcA + data[i + 2] * dstA * (1 - srcA)) / outA);
      data[i + 3] = Math.round(outA * 255);
    }
  };
}

/**
 * 绘制实心圆角矩形（4x 超采样抗锯齿）。
 * @param {Object} ctx 画布
 * @param {number} x0 左上 x
 * @param {number} y0 左上 y
 * @param {number} x1 右下 x
 * @param {number} y1 右下 y
 * @param {number} radius 圆角半径
 * @param {Function} colorAt 颜色函数 (x, y) => [r, g, b, a]
 */
function fillRoundRect(ctx, x0, y0, x1, y1, radius, colorAt) {
  const ss = 4; // 超采样倍数
  const inside = (px, py) => {
    const cx = Math.max(x0 + radius, Math.min(px, x1 - radius));
    const cy = Math.max(y0 + radius, Math.min(py, y1 - radius));
    const dx = px - cx;
    const dy = py - cy;
    return px >= x0 && px <= x1 && py >= y0 && py <= y1 && dx * dx + dy * dy <= radius * radius;
  };
  const startX = Math.floor(x0);
  const startY = Math.floor(y0);
  const endX = Math.ceil(x1);
  const endY = Math.ceil(y1);
  for (let y = startY; y < endY; y++) {
    for (let x = startX; x < endX; x++) {
      let hit = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;
          if (inside(px, py)) hit++;
        }
      }
      if (hit > 0) {
        const [r, g, b, a] = colorAt(x, y);
        ctx.blend(x, y, r, g, b, Math.round((a * hit) / (ss * ss)));
      }
    }
  }
}

/**
 * 生成应用主图标像素（渐变圆角底 + 白色 H 标识）。
 * @param {number} size 边长
 * @param {boolean} mono 是否单色黑（托盘模板图标用）
 * @returns {Buffer} PNG 内容
 */
function renderAppIcon(size, mono) {
  const ctx = createCanvas(size);
  const s = size; // 简写
  const colorAt = (x, y) => {
    if (mono) return [0, 0, 0, 255];
    // 蓝→紫对角渐变
    const t = (x / s + y / s) / 2;
    const r = Math.round(47 + (106 - 47) * t);
    const g = Math.round(111 + (90 - 111) * t);
    const b = Math.round(237 + (205 - 237) * t);
    return [r, g, b, 255];
  };

  if (mono) {
    // 托盘模板图标：仅绘制 H 标识（黑色+透明）
    drawHMark(ctx, s, [0, 0, 0, 255]);
  } else {
    // 圆角矩形渐变底
    fillRoundRect(ctx, 0, 0, s, s, s * 0.22, colorAt);
    // 白色 H 标识
    drawHMark(ctx, s, [255, 255, 255, 255]);
  }
  return encodePNG(size, size, ctx.data);
}

/**
 * 绘制「H」标识（两竖 + 一横，圆角矩形组合）。
 * @param {Object} ctx 画布
 * @param {number} s 画布边长
 * @param {Array} color RGBA 颜色
 */
function drawHMark(ctx, s, color) {
  const [r, g, b, a] = color;
  const colorAt = () => [r, g, b, a];
  const left = s * 0.3;
  const right = s * 0.7;
  const top = s * 0.28;
  const bottom = s * 0.72;
  const barW = s * 0.085;
  const radius = barW * 0.5;
  // 左竖
  fillRoundRect(ctx, left - barW, top, left + barW, bottom, radius, colorAt);
  // 右竖
  fillRoundRect(ctx, right - barW, top, right + barW, bottom, radius, colorAt);
  // 中横
  fillRoundRect(ctx, left - barW, s * 0.5 - barW * 0.8, right + barW, s * 0.5 + barW * 0.8, radius, colorAt);
}

/* ------------------------------------------------------------------ */
/* ICO 容器（内嵌 PNG，Windows Vista+ 支持）                            */
/* ------------------------------------------------------------------ */

/**
 * 将多个尺寸的 PNG 打包为 ICO。
 * @param {Array<{size:number, png:Buffer}>} images PNG 列表（尺寸需 <= 256）
 * @returns {Buffer} ICO 文件内容
 */
function makeIco(images) {
  const count = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // 保留
  header.writeUInt16LE(1, 2); // 类型：图标
  header.writeUInt16LE(count, 4);

  const entries = [];
  let offset = 6 + count * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // 256 记为 0
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4); // 颜色平面
    entry.writeUInt16LE(32, 6); // 位深
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

/* ------------------------------------------------------------------ */
/* 生成全部图标文件                                                     */
/* ------------------------------------------------------------------ */

/**
 * 脚本入口：生成 build 目录下全部图标。
 */
function main() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  // 1. 应用主图标 1024px（electron-builder 可由此派生各平台格式）
  fs.writeFileSync(path.join(BUILD_DIR, 'icon.png'), renderAppIcon(1024, false));

  // 2. iconset（供 macOS iconutil 生成 icns）
  const iconsetDir = path.join(BUILD_DIR, 'icon.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });
  const iconSizes = [16, 32, 64, 128, 256, 512];
  for (const size of iconSizes) {
    fs.writeFileSync(path.join(iconsetDir, `icon_${size}x${size}.png`), renderAppIcon(size, false));
    fs.writeFileSync(
      path.join(iconsetDir, `icon_${size}x${size}@2x.png`),
      renderAppIcon(size * 2, false)
    );
  }

  // 3. Windows 应用图标（16/24/32/48/64/256）
  fs.writeFileSync(
    path.join(BUILD_DIR, 'icon.ico'),
    makeIco([16, 24, 32, 48, 64, 256].map((size) => ({ size, png: renderAppIcon(size, false) })))
  );

  // 4. macOS 托盘模板图标（黑色+透明，命名含 Template 自动适配深浅菜单栏）
  fs.writeFileSync(path.join(BUILD_DIR, 'trayTemplate.png'), renderAppIcon(22, true));
  fs.writeFileSync(path.join(BUILD_DIR, 'trayTemplate@2x.png'), renderAppIcon(44, true));

  // 5. Windows 托盘图标
  fs.writeFileSync(
    path.join(BUILD_DIR, 'tray.ico'),
    makeIco([16, 32].map((size) => ({ size, png: renderAppIcon(size, false) })))
  );

  console.log('图标生成完成:', fs.readdirSync(BUILD_DIR).join(', '));
}

main();
