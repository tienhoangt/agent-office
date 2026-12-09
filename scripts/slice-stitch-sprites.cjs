#!/usr/bin/env node
'use strict';
// Slice 5x3 Stitch sprite sheets (PNG on white background) into AgentOffice character pose PNGs
// with flood-fill background removal, anti-aliased edge decontamination, 2D component extraction,
// bottom-aligned 3:4 framing, and optional per-character walk-frame remapping.
//
// Usage:
//   node scripts/slice-stitch-sprites.cjs <input-dir-or-file> <output-dir> [--size 192x256] [--contact <png>]

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Standard 5x3 Stitch sheet layout (15 poses including 'interact' at cell 4).
const DEFAULT_POSE_MAP = {
  idle: 0, back: 1, talk: 2, think: 3, interact: 4,
  cheer0: 5, cheer1: 6,
  walk0: 7, walk1: 8, walk2: 9, walk3: 10, walk4: 11, walk5: 12, walk6: 13, walk7: 14,
};

// Folder name -> AgentOffice character id for the 14 Wuxia sects.
const SECT_FOLDERS = {
  c_i_bang_h_a_sprite_sheet: 'caibang',
  c_m_ph_i_sprite_sheet: 'comophai',
  c_n_l_n_th_sprite_sheet: 'conlon',
  ng_m_n_m_c_sprite_sheet: 'duongmon',
  hoa_s_n_ph_i_sprite_sheet: 'hoason',
  minh_gi_o_sprite_sheet: 'minhgiao',
  nga_mi_th_y_sprite_sheet: 'ngami',
  ng_c_gi_o_m_c_sprite_sheet: 'ngudoc',
  thi_n_nh_n_gi_o_h_a_sprite_sheet: 'thiennhan',
  thi_n_v_ng_bang_kim_sprite_sheet: 'thienvuong',
  thi_u_l_m_kim_sprite_sheet: 'thieulam',
  th_y_y_n_m_n_th_y_sprite_sheet: 'thuyyen',
  ti_u_dao_ph_i_sprite_sheet: 'tieudao',
  v_ang_th_sprite_sheet: 'vodang',
};

// Per-character walk-cycle overrides to remove single-frame AI inconsistencies
// (e.g. flashing weapons, flipped back-walk frames, or mismatched tunic/headband).
const WALK_OVERRIDES = {
  caibang:    [7, 8, 9, 11, 12, 13, 14, 8],
  thiennhan:  [7, 8, 9, 10, 12, 13, 14, 8],
  thienvuong: [9, 10, 13, 10, 9, 13, 10, 13],
  thieulam:   [8, 9, 10, 11, 12, 13, 9, 11],
  ngami:      [7, 9, 10, 11, 12, 13, 14, 10],
  thuyyen:    [8, 9, 10, 11, 12, 13, 14, 10],
  ngudoc:     [7, 8, 9, 10, 11, 12, 13, 9],
  hoason:     [7, 8, 9, 12, 13, 14, 8, 12],
  minhgiao:   [7, 8, 10, 11, 14, 8, 10, 11],
  tieudao:    [7, 8, 9, 13, 14, 8, 9, 13],
};

// Characters with very light/white outfits need a tighter white-background threshold.
const LIGHT_OUTFIT = new Set(['comophai', 'ngami', 'tieudao']);

// ---------- Pure-Node PNG codec ----------
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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

function pngChunk(type, data = Buffer.alloc(0)) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Input file is not a valid PNG');
  }
  let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = w * bpp;
  const rgba = new Uint8Array(w * h * 4);
  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);

  for (let y = 0; y < h; y++) {
    const rowOff = y * (stride + 1);
    const filter = raw[rowOff];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowOff + 1 + i];
      const a = i >= bpp ? curr[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = x;
      if (filter === 1) v = (x + a) & 255;
      else if (filter === 2) v = (x + b) & 255;
      else if (filter === 3) v = (x + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        v = (x + pr) & 255;
      }
      curr[i] = v;
    }
    for (let x = 0; x < w; x++) {
      const si = x * bpp;
      const di = (y * w + x) * 4;
      rgba[di] = curr[si];
      rgba[di + 1] = curr[si + 1];
      rgba[di + 2] = curr[si + 2];
      rgba[di + 3] = bpp === 4 ? curr[si + 3] : 255;
    }
    prev.set(curr);
  }
  return { w, h, rgba };
}

function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8-bit
  ihdr[9] = 6; // RGBA
  const stride = w * 4;
  const raw = Buffer.alloc(h * (1 + stride));
  for (let y = 0; y < h; y++) {
    const ro = y * (1 + stride);
    raw[ro] = 1; // Sub filter compresses sprite RGBA very well
    const srcOff = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? rgba[srcOff + i - 4] : 0;
      raw[ro + 1 + i] = (rgba[srcOff + i] - a) & 255;
    }
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND')]);
}

// ---------- Background removal & 2D component extraction ----------
function removeWhiteBackground(w, h, rgba, { tight = false } = {}) {
  const out = new Uint8Array(rgba);
  const bg = new Uint8Array(w * h);
  const minWhite = tight ? 248 : 240;
  const maxSat = tight ? 10 : 18;

  const isBgColor = idx => {
    const i = idx * 4;
    const r = out[i], g = out[i + 1], b = out[i + 2];
    const mn = Math.min(r, g, b);
    const mx = Math.max(r, g, b);
    return mn >= minWhite && (mx - mn) <= maxSat;
  };

  // BFS flood-fill from all 4 borders of the sheet.
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  const push = idx => {
    if (!bg[idx] && isBgColor(idx)) {
      bg[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + (w - 1)); }

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % w;
    const y = (cur / w) | 0;
    if (x > 0) push(cur - 1);
    if (x + 1 < w) push(cur + 1);
    if (y > 0) push(cur - w);
    if (y + 1 < h) push(cur + w);
  }

  for (let idx = 0; idx < w * h; idx++) {
    if (bg[idx]) {
      const i = idx * 4;
      out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
    }
  }

  // Soft anti-aliased edge decontamination (2-pass fringe removal against white).
  // Any non-bg pixel directly touching bg that is a light blend with white gets partial alpha
  // and un-premultiplied RGB so no white halo remains on dark floors.
  const edgeThreshold = tight ? 236 : 212;
  const edgeSat = tight ? 14 : 26;
  const nextAlpha = new Uint8Array(w * h);
  for (let idx = 0; idx < w * h; idx++) nextAlpha[idx] = out[idx * 4 + 3];

  for (let pass = 0; pass < 2; pass++) {
    const updates = [];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (out[idx * 4 + 3] === 0) continue;
        // Touching transparent pixel?
        const touchesBg =
          out[(idx - 1) * 4 + 3] === 0 || out[(idx + 1) * 4 + 3] === 0 ||
          out[(idx - w) * 4 + 3] === 0 || out[(idx + w) * 4 + 3] === 0;
        if (!touchesBg) continue;
        const i = idx * 4;
        const r = out[i], g = out[i + 1], b = out[i + 2];
        const mn = Math.min(r, g, b);
        const mx = Math.max(r, g, b);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (mn >= edgeThreshold && (mx - mn) <= edgeSat) {
          // Estimate coverage from whiteness; pure white -> 0, edgeThreshold -> ~0.45
          const t = Math.max(0, Math.min(1, (255 - lum) / (255 - (edgeThreshold - 35))));
          const alpha = Math.round(t * 255);
          if (alpha < 20) {
            updates.push([idx, 0, 0, 0, 0]);
          } else {
            const a = alpha / 255;
            const nr = Math.max(0, Math.min(255, Math.round((r - (1 - a) * 255) / a)));
            const ng = Math.max(0, Math.min(255, Math.round((g - (1 - a) * 255) / a)));
            const nb = Math.max(0, Math.min(255, Math.round((b - (1 - a) * 255) / a)));
            updates.push([idx, nr, ng, nb, alpha]);
          }
        }
      }
    }
    for (const [idx, r, g, b, a] of updates) {
      const i = idx * 4;
      out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
    }
  }

  return out;
}

// Extract the 15 sprite cells via 2D connected components (assigning small detached parts
// like floating effects to their nearest major sprite center).
function extractCells(w, h, rgba, cols = 5, rows = 3) {
  const vis = new Uint8Array(w * h);
  const comps = [];
  const queue = new Int32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (vis[start] || rgba[start * 4 + 3] === 0) continue;
      let head = 0, tail = 0;
      vis[start] = 1;
      queue[tail++] = start;
      let x0 = x, x1 = x, y0 = y, y1 = y;
      let sumX = 0, sumY = 0;
      const pixels = [];
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur / w) | 0;
        pixels.push(cur);
        sumX += cx;
        sumY += cy;
        if (cx < x0) x0 = cx;
        if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy;
        if (cy > y1) y1 = cy;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const ni = ny * w + nx;
            if (!vis[ni] && rgba[ni * 4 + 3] > 0) {
              vis[ni] = 1;
              queue[tail++] = ni;
            }
          }
        }
      }
      comps.push({ pixels, x0, y0, x1, y1, cx: sumX / pixels.length, cy: sumY / pixels.length });
    }
  }

  // Major components are the 15 character bodies; sort into 3 rows of 5.
  const majors = comps.filter(c => c.pixels.length > 2000);
  if (majors.length !== cols * rows) {
    throw new Error(`Expected ${cols * rows} sprites, found ${majors.length} major components`);
  }
  majors.sort((a, b) => a.cy - b.cy);
  const ordered = [];
  for (let r = 0; r < rows; r++) {
    const row = majors.slice(r * cols, (r + 1) * cols).sort((a, b) => a.cx - b.cx);
    ordered.push(...row);
  }

  // Merge small detached parts (e.g. floating poison flame, motion lines) into the nearest major sprite.
  const minors = comps.filter(c => c.pixels.length <= 2000 && c.pixels.length >= 6);
  for (const m of minors) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < ordered.length; i++) {
      const o = ordered[i];
      const dx = m.cx - o.cx;
      const dy = m.cy - o.cy;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    const target = ordered[best];
    for (const p of m.pixels) target.pixels.push(p);
    if (m.x0 < target.x0) target.x0 = m.x0;
    if (m.x1 > target.x1) target.x1 = m.x1;
    if (m.y0 < target.y0) target.y0 = m.y0;
    if (m.y1 > target.y1) target.y1 = m.y1;
  }

  // Materialize each sprite into its own tight RGBA buffer + compute foot horizontal center.
  return ordered.map(c => {
    const cw = c.x1 - c.x0 + 1;
    const ch = c.y1 - c.y0 + 1;
    const buf = new Uint8Array(cw * ch * 4);
    let footSumX = 0, footWeight = 0;
    const footTop = c.y0 + Math.floor(ch * 0.65);
    for (const p of c.pixels) {
      const px = p % w;
      const py = (p / w) | 0;
      const si = p * 4;
      const di = ((py - c.y0) * cw + (px - c.x0)) * 4;
      buf[di] = rgba[si];
      buf[di + 1] = rgba[si + 1];
      buf[di + 2] = rgba[si + 2];
      buf[di + 3] = rgba[si + 3];
      if (py >= footTop) {
        const a = rgba[si + 3];
        footSumX += (px - c.x0) * a;
        footWeight += a;
      }
    }
    const footCx = footWeight > 0 ? footSumX / footWeight : cw / 2;
    return { w: cw, h: ch, rgba: buf, footCx };
  });
}

// Clear enclosed pure-white pockets (e.g. gap between arm and waist) below the head area.
function clearEnclosedArmpitHoles(cell) {
  const { w, h, rgba } = cell;
  const startY = Math.floor(h * 0.45);
  const vis = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const isPureWhite = idx => {
    const i = idx * 4;
    return rgba[i + 3] > 0 && rgba[i] >= 246 && rgba[i + 1] >= 246 && rgba[i + 2] >= 246;
  };
  for (let y = startY; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (vis[start] || !isPureWhite(start)) continue;
      let head = 0, tail = 0;
      vis[start] = 1;
      queue[tail++] = start;
      let minY = y;
      const pixels = [];
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w, cy = (cur / w) | 0;
        pixels.push(cur);
        if (cy < minY) minY = cy;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const ni = ny * w + nx;
          if (!vis[ni] && isPureWhite(ni)) { vis[ni] = 1; queue[tail++] = ni; }
        }
      }
      // Only clear if the pocket stays below the head (never touches eyes/teeth/collar).
      if (minY >= startY && pixels.length >= 12) {
        for (const p of pixels) {
          const i = p * 4;
          rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 0;
        }
      }
    }
  }
}

// High-quality premultiplied area-average / bilinear resampler into a fixed WxH canvas.
function renderCellToCanvas(cell, outW, outH, baseScale, padBottom = 4, padSide = 2) {
  const maxW = outW - padSide * 2;
  const maxH = outH - padBottom - 4;
  // Never exceed the canvas bounds, but keep consistent height across poses whenever possible.
  const scale = Math.min(baseScale, maxW / cell.w, maxH / cell.h);
  const dstW = Math.max(1, Math.round(cell.w * scale));
  const dstH = Math.max(1, Math.round(cell.h * scale));

  // Center the character's feet horizontally, clamped so the whole sprite (including weapons) stays in frame.
  const scaledFootCx = cell.footCx * scale;
  let offX = Math.round(outW / 2 - scaledFootCx);
  offX = Math.max(padSide, Math.min(outW - padSide - dstW, offX));
  const offY = outH - padBottom - dstH;

  const out = new Uint8Array(outW * outH * 4);
  const invScale = 1 / scale;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * invScale;
    const sy1 = Math.min(cell.h, (dy + 1) * invScale);
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(cell.h - 1, Math.floor(sy1 - 1e-6));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * invScale;
      const sx1 = Math.min(cell.w, (dx + 1) * invScale);
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(cell.w - 1, Math.floor(sx1 - 1e-6));

      let pr = 0, pg = 0, pb = 0, pa = 0, area = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const weight = wx * wy;
          const si = (sy * cell.w + sx) * 4;
          const a = cell.rgba[si + 3] / 255;
          pr += cell.rgba[si] * a * weight;
          pg += cell.rgba[si + 1] * a * weight;
          pb += cell.rgba[si + 2] * a * weight;
          pa += a * weight;
          area += weight;
        }
      }
      if (area > 0 && pa > 1e-4) {
        const aOut = pa / area;
        const di = ((offY + dy) * outW + (offX + dx)) * 4;
        out[di] = Math.max(0, Math.min(255, Math.round(pr / pa)));
        out[di + 1] = Math.max(0, Math.min(255, Math.round(pg / pa)));
        out[di + 2] = Math.max(0, Math.min(255, Math.round(pb / pa)));
        out[di + 3] = Math.max(0, Math.min(255, Math.round(aOut * 255)));
      }
    }
  }
  return out;
}

function processSheet(sheetFile, outDir, charId, { outW, outH, only = null }) {
  const { w, h, rgba } = decodePng(fs.readFileSync(sheetFile));
  const tight = LIGHT_OUTFIT.has(charId);
  const clean = removeWhiteBackground(w, h, rgba, { tight });
  const cells = extractCells(w, h, clean, 5, 3);
  if (!tight) for (const cell of cells) clearEnclosedArmpitHoles(cell);

  const poseMap = { ...DEFAULT_POSE_MAP };
  if (WALK_OVERRIDES[charId]) {
    WALK_OVERRIDES[charId].forEach((cellIdx, i) => { poseMap[`walk${i}`] = cellIdx; });
  }

  // Use median height of the core poses for uniform body scale, tempered by wide walk poses
  // (e.g. horizontal spear) so a character does not visibly shrink when starting to walk.
  const sampleHeights = [0, 1, 2, 3, poseMap.walk0, poseMap.walk2, poseMap.walk4].map(i => cells[i].h).sort((a, b) => a - b);
  const medianH = sampleHeights[Math.floor(sampleHeights.length / 2)];
  const walkWidths = [0, 1, 2, 3, 4, 5, 6, 7].map(i => cells[poseMap[`walk${i}`]].w).sort((a, b) => a - b);
  const medianWalkW = walkWidths[Math.floor(walkWidths.length / 2)];
  const targetH = Math.round(outH * 0.84);
  const baseScale = Math.min(targetH / medianH, ((outW - 4) / medianWalkW) * 1.12);

  fs.mkdirSync(outDir, { recursive: true });
  const rendered = {};
  for (const [pose, cellIdx] of Object.entries(poseMap)) {
    if (only && pose !== only) continue;
    const canvas = renderCellToCanvas(cells[cellIdx], outW, outH, baseScale);
    rendered[pose] = canvas;
    fs.writeFileSync(path.join(outDir, `${pose}.png`), encodePng(outW, outH, canvas));
  }
  return rendered;
}

// Render a dark-background contact sheet for quick visual QA (idle, back, talk, think, cheer0, cheer1, walk0, walk3, walk6).
function writeContactSheet(results, outW, outH, contactPath, poses = null) {
  const previewPoses = poses || ['idle', 'back', 'talk', 'think', 'interact', 'cheer0', 'cheer1', 'walk0', 'walk3', 'walk6'];
  const thumbW = Math.round(outW / 2);
  const thumbH = Math.round(outH / 2);
  const cols = previewPoses.length;
  const rows = results.length;
  const pad = 6;
  const W = cols * (thumbW + pad) + pad;
  const H = rows * (thumbH + pad) + pad;
  const img = new Uint8Array(W * H * 4);
  // Dark slate checkerboard so any white halo or transparency glitch jumps out immediately.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dark = (((x >> 4) + (y >> 4)) & 1) === 0;
      const i = (y * W + x) * 4;
      img[i] = dark ? 42 : 56;
      img[i + 1] = dark ? 38 : 50;
      img[i + 2] = dark ? 52 : 66;
      img[i + 3] = 255;
    }
  }
  results.forEach(({ rendered }, r) => {
    previewPoses.forEach((pose, c) => {
      const src = rendered[pose];
      const ox = pad + c * (thumbW + pad);
      const oy = pad + r * (thumbH + pad);
      for (let y = 0; y < thumbH; y++) {
        for (let x = 0; x < thumbW; x++) {
          // 2x2 box average downsample
          let pr = 0, pg = 0, pb = 0, pa = 0;
          for (let dy = 0; dy < 2; dy++) {
            for (let dx = 0; dx < 2; dx++) {
              const si = ((y * 2 + dy) * outW + (x * 2 + dx)) * 4;
              const a = src[si + 3] / 255;
              pr += src[si] * a; pg += src[si + 1] * a; pb += src[si + 2] * a; pa += a;
            }
          }
          const aOut = pa / 4;
          if (aOut > 0.001) {
            const sr = pr / pa, sg = pg / pa, sb = pb / pa;
            const di = ((oy + y) * W + (ox + x)) * 4;
            img[di] = Math.round(sr * aOut + img[di] * (1 - aOut));
            img[di + 1] = Math.round(sg * aOut + img[di + 1] * (1 - aOut));
            img[di + 2] = Math.round(sb * aOut + img[di + 2] * (1 - aOut));
          }
        }
      }
    });
  });
  fs.mkdirSync(path.dirname(contactPath), { recursive: true });
  fs.writeFileSync(contactPath, encodePng(W, H, img));
}

function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error('Usage: node scripts/slice-stitch-sprites.cjs <input-dir-or-file> <output-dir> [--size 192x256] [--char <id>] [--contact <png>]');
    process.exit(1);
  }
  const input = path.resolve(args[0]);
  const output = path.resolve(args[1]);
  let outW = 192, outH = 256, singleChar = null, contactPath = null, only = null;
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--size' && args[i + 1]) {
      const [w, h] = args[++i].split('x').map(Number);
      if (w >= 16 && h >= 16 && w <= 512 && h <= 512) { outW = w; outH = h; }
    } else if (args[i] === '--char' && args[i + 1]) {
      singleChar = args[++i];
    } else if (args[i] === '--only' && args[i + 1]) {
      only = args[++i];
    } else if (args[i] === '--contact' && args[i + 1]) {
      contactPath = path.resolve(args[++i]);
    }
  }

  const stat = fs.statSync(input);
  const jobs = [];
  if (stat.isFile()) {
    const id = singleChar || path.basename(path.dirname(input)).replace(/[^A-Za-z0-9-]/g, '-');
    jobs.push({ id, file: input, outDir: path.join(output, id) });
  } else {
    for (const entry of fs.readdirSync(input, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const file = path.join(input, entry.name, 'screen.jpeg');
      if (!fs.existsSync(file)) continue;
      const id = SECT_FOLDERS[entry.name] || entry.name.replace(/[^A-Za-z0-9-]/g, '-');
      jobs.push({ id, file, outDir: path.join(output, id) });
    }
  }

  if (!jobs.length) {
    console.error('No Stitch sprite sheets found under', input);
    process.exit(1);
  }

  const results = [];
  for (const job of jobs) {
    const rendered = processSheet(job.file, job.outDir, job.id, { outW, outH, only });
    results.push({ id: job.id, rendered });
    console.log(`sliced ${job.id.padEnd(12)} -> ${job.outDir} (${only || '15 poses'} @ ${outW}x${outH})`);
  }

  if (contactPath) {
    writeContactSheet(results, outW, outH, contactPath, only ? [only] : null);
    console.log(`contact sheet -> ${contactPath}`);
  }
}

if (require.main === module) main();
module.exports = { decodePng, encodePng, removeWhiteBackground, extractCells, processSheet };
