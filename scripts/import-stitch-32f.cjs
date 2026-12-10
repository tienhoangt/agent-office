#!/usr/bin/env node
'use strict';
// Importer for 32-frame (8x4) Stitch RGBA VFX and character sprite sheets into AgentOffice:
//   - 84 VFX sheets (8x4 = 32 frames @ 128x96 -> 1024x384 RGBA PNG) from the Stitch export
//   - 2 multi-row beam VFX (dragonball/goku, dragonball/piccolo) cleanly interpolated to 8x4 (32 frames)
//     from the verified 8-frame 1024x96 strips in git HEAD (avoiding row-slicing artifacts)
//   - 71 character 32-frame sprite sheets (sheet.png @ 768x512, 8x4 cells of 96x128) for
//     tienhiep, dragonball, lf2, and remix (excluding dr-mundo which keeps its curated 15 poses)
//   - kiemhiep keeps its verified 15 crisp individual pose PNGs while upgrading all 14 VFX to 32 frames
//   - Writes set-level manifest.json "anim" metadata (24 fps VFX, 20 fps character sheets).
//
// Usage:
//   node scripts/import-stitch-32f.cjs <stitch-source-dir> [--qa-dir <dir>]

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { validatePng, ATLAS_MAX_SIDE, ATLAS_MAX_BYTES } = require('../lib/appearance');
const { CHARACTER_PACKS, SET_MANIFESTS, decodePng, encodePng } = require('./import-stitch-packs.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const CHAR_SETS_DIR = path.join(REPO_ROOT, 'public', 'assets', 'character-sets');

const VFX_COLS = 8;
const VFX_ROWS = 4;
const VFX_FRAMES = 32;
const VFX_CELL_W = 128;
const VFX_CELL_H = 96;
const VFX_FPS = 24;
const VFX_IMPACT_FRAME = 12;

// Clean clips for the 8x4 (32-frame) Stitch character sheet layout (skips ghosted cross-fade frames
// at indices 23, 26, 29, 31 while keeping the full 16-frame walk cycle 6..21 at 20 fps = 0.8s/cycle).
const SHEET_ANIM = {
  cols: 8,
  rows: 4,
  frames: 32,
  fps: 20,
  clips: {
    idle: [0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 1, 1],
    back: [4, 4, 5, 5],
    walk: [6, 21],
    talk: [22],
    think: [24, 24, 25, 25],
    interact: [27],
    attack: [27],
    hit: [22],
    cheer: [28, 28, 28, 28, 30, 30, 30, 30],
    ko: [22],
  },
};

const VFX_ANIM = {
  cols: VFX_COLS,
  rows: VFX_ROWS,
  frames: VFX_FRAMES,
  fps: VFX_FPS,
  impactFrame: VFX_IMPACT_FRAME,
};

// Canonical skill callout names shown in the speech bubble in Perform / Sparring / Arena modes.
const SKILL_NAMES = {
  kiemhiep: {
    caibang: 'Hàng Long Thập Bát Chưởng',
    comophai: 'Ngọc Nữ Kiếm Pháp',
    conlon: 'Ngạo Tuyết Tiêu Phong',
    duongmon: 'Bạo Vũ Lê Hoa',
    hoason: 'Độc Cô Cửu Kiếm',
    minhgiao: 'Thánh Hỏa Lệnh',
    ngami: 'Phật Quang Phổ Chiếu',
    ngudoc: 'Vạn Cổ Thực Tâm',
    thiennhan: 'Vân Long Kích',
    thienvuong: 'Truy Tinh Trục Nguyệt',
    thieulam: 'Đạt Ma Độ Giang',
    thuyyen: 'Băng Tâm Tiên Tử',
    tieudao: 'Lăng Ba Vi Bộ',
    vodang: 'Vạn Kiếm Quy Tông',
  },
  tienhiep: {
    daisuhuynh: 'Thanh Vân Kiếm Khí',
    tieusumuoi: 'Đào Hoa Trận',
    laoto: 'Huyền Thiên Chấn Động',
    kiemtien: 'Tiên Kiếm Quy Tông',
    tinhquan: 'Tinh Hà Bộc Phát',
    mocvu: 'Mặc Vũ Thủy Mặc',
    mongan: 'Mộng Yểm Huyễn Cảnh',
    holy: 'Cửu Vĩ Hồ Hỏa',
    davuong: 'Hắc Ám Dạ Vương',
    hanhan: 'Gấu Trúc Thần Chưởng',
  },
  dragonball: {
    goku: 'Kamehameha',
    vegeta: 'Final Flash',
    gohan: 'Masenko',
    trunks: 'Burning Attack',
    piccolo: 'Makankosappo',
    krillin: 'Kienzan',
    bulma: 'Genki Dama',
    android18: 'Energy Blitz',
    frieza: 'Death Beam',
    beerus: 'Hakai',
  },
  lf2: {
    bandit: 'Dash Tackle',
    bat: 'Bat Swarm',
    davis: 'Dragon Palm',
    deep: 'Dashing Strafe',
    dennis: 'Energy Chase',
    firen: 'Inferno Blaze',
    firzen: 'Arctic Volcano',
    freeze: 'Ice Blast',
    henry: 'Sonata of Death',
    hunter: 'Rapid Arrow Volley',
    jack: 'Energy Slash',
    john: 'Energy Shield Disk',
    julian: 'Soul Bomb',
    justin: 'Wolf Blast',
    knight: 'Holy Slash',
    louis: 'Thunder Punch',
    louisex: 'Phoenix Palm',
    mark: 'Crash Punch',
    monk: 'Shaolin Palm',
    rudolf: 'Shuriken Smoke',
    sorcerer: 'Arcane Bolt',
    woody: 'Tiger Dash',
  },
  remix: {
    'akali-kda': 'Đao Ảnh Pha Lê',
    'akali-td': 'Nhịp Điệu Graffiti',
    alistar: 'Chuông Bò Đồng Quê',
    amumu: 'Nước Mắt Emo',
    aphelios: 'Nguyệt Luân Sân Khấu',
    bard: 'Kèn Saxophone Jazz',
    'baron-nashor': 'Sóng Bass Hư Không',
    'dr-mundo': 'Đĩa Than Bạch Kim',
    garen: 'Kiếm Laser 80s',
    gwen: 'Kéo Cắt Giai Điệu',
    illaoi: 'Xúc Tu Bass',
    jhin: 'Giao Hưởng Cổ Điển',
    jinx: 'Tên Lửa Tia Sét',
    malzahar: 'Nhạc Trưởng Hư Không',
    mel: 'Vòng Hào Quang R&B',
    'miss-fortune': 'Mưa Đạn 8-Bit',
    mordekaiser: 'Trống Cháy Heavy Metal',
    nidalee: 'Đàn Guitar Mariachi',
    'nunu-willump': 'Cầu Gương Disco',
    pyke: 'X-Slash Heavy Rock',
    rakan: 'Vũ Điệu Lông Vũ',
    seraphine: 'Sân Khấu Siêu Sao',
    smeech: 'Vuốt Hỏa Ký Neon',
    sona: 'Crescendo Nhạc Hội',
    taliyah: 'Lướt Sóng Mùa Hè',
    teemo: 'Loa Phóng Thanh Hyperpop',
    'twisted-fate': 'Bài Tango',
    vi: 'Cú Đấm Bass Drop',
    xayah: 'Vũ Điệu Lông Ngọc',
    zeri: 'Sét Gothic Neon',
  },
};

// Beam VFX sheets whose original Stitch layout was 3-4 rows (not 4x2), so the zip's 8x4 version has
// sliced beam artifacts. We synthesize clean 32-frame 8x4 atlases from the verified 8-frame strips.
const SYNTH_BEAM_VFX = new Set(['dragonball/goku', 'dragonball/piccolo']);

// Character sheets to keep on their verified 15 individual poses (no sheet.png).
const SKIP_CHAR_SETS = new Set(['kiemhiep']);
const SKIP_CHAR_KEYS = new Set(['remix/dr-mundo']);
// Packs whose Stitch 8x4 character sheets squeezed 1:1 cells into 3:4 (0.75x horizontal width).
const UNSQUISH_X_FACTOR = { remix: 4 / 3 };

function blitResampled(src, dst, dstW, offX, offY, targetW, targetH) {
  const scaleX = targetW / src.w;
  const scaleY = targetH / src.h;
  const invX = 1 / scaleX;
  const invY = 1 / scaleY;
  for (let dy = 0; dy < targetH; dy++) {
    const sy0 = dy * invY;
    const sy1 = Math.min(src.h, (dy + 1) * invY);
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(src.h - 1, Math.floor(sy1 - 1e-6));
    for (let dx = 0; dx < targetW; dx++) {
      const sx0 = dx * invX;
      const sx1 = Math.min(src.w, (dx + 1) * invX);
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(src.w - 1, Math.floor(sx1 - 1e-6));
      let pr = 0, pg = 0, pb = 0, pa = 0, area = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const weight = wx * wy;
          const si = (sy * src.w + sx) * 4;
          const a = src.rgba[si + 3] / 255;
          pr += src.rgba[si] * a * weight;
          pg += src.rgba[si + 1] * a * weight;
          pb += src.rgba[si + 2] * a * weight;
          pa += a * weight;
          area += weight;
        }
      }
      if (area > 0 && pa > 1e-4) {
        const aOut = pa / area;
        const di = ((offY + dy) * dstW + (offX + dx)) * 4;
        dst[di]     = Math.max(0, Math.min(255, Math.round(pr / pa)));
        dst[di + 1] = Math.max(0, Math.min(255, Math.round(pg / pa)));
        dst[di + 2] = Math.max(0, Math.min(255, Math.round(pb / pa)));
        dst[di + 3] = Math.max(0, Math.min(255, Math.round(aOut * 255)));
      }
    }
  }
}

function cropRegionTight(w, h, rgba, x0, y0, x1, y1) {
  let minX = x1, minY = y1, maxX = x0 - 1, maxY = y0 - 1;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (rgba[(y * w + x) * 4 + 3] > 6) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { w: 1, h: 1, rgba: new Uint8Array(4), empty: true };
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const buf = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const srcStart = ((minY + y) * w + minX) * 4;
    buf.set(rgba.subarray(srcStart, srcStart + cw * 4), y * cw * 4);
  }
  return { w: cw, h: ch, rgba: buf, empty: false };
}

function writeFileRetry(filePath, data) {
  for (let i = 0; ; i++) {
    try {
      fs.writeFileSync(filePath, data);
      return;
    } catch (e) {
      if (i >= 8) throw e;
      const until = Date.now() + 50 * (i + 1);
      while (Date.now() < until) { /* brief backoff for Windows AV scan lock */ }
    }
  }
}

// Resample an 8x4 VFX sheet from the Stitch zip into a tight, padded 1024x384 (8x4 @ 128x96) atlas.
function processVfx32(srcRoot, setId, charDef) {
  const vfxFile = path.join(srcRoot, charDef.vfx, 'screen.png');
  const { w, h, rgba } = decodePng(fs.readFileSync(vfxFile));
  const boxes = [];
  for (let r = 0; r < VFX_ROWS; r++) {
    const y0 = Math.round((r * h) / VFX_ROWS);
    const y1 = Math.round(((r + 1) * h) / VFX_ROWS);
    for (let c = 0; c < VFX_COLS; c++) {
      const x0 = Math.round((c * w) / VFX_COLS);
      const x1 = Math.round(((c + 1) * w) / VFX_COLS);
      boxes.push([x0, y0, x1, y1]);
    }
  }

  const frames = boxes.map(([x0, y0, x1, y1]) => cropRegionTight(w, h, rgba, x0, y0, x1, y1));
  const pad = 2;
  const maxFitW = VFX_CELL_W - pad * 2;
  const maxFitH = VFX_CELL_H - pad * 2;
  let maxW = 1, maxH = 1;
  for (const f of frames) {
    if (!f.empty) {
      if (f.w > maxW) maxW = f.w;
      if (f.h > maxH) maxH = f.h;
    }
  }
  const sharedScale = Math.min(maxFitW / maxW, maxFitH / maxH);
  const outW = VFX_CELL_W * VFX_COLS; // 1024
  const outH = VFX_CELL_H * VFX_ROWS; // 384
  const atlas = new Uint8Array(outW * outH * 4);

  for (let i = 0; i < VFX_FRAMES; i++) {
    const f = frames[i];
    if (f.empty) continue;
    const scale = Math.min(sharedScale, maxFitW / f.w, maxFitH / f.h);
    const dstW = Math.max(1, Math.round(f.w * scale));
    const dstH = Math.max(1, Math.round(f.h * scale));
    const col = i % VFX_COLS;
    const row = Math.floor(i / VFX_COLS);
    const offX = col * VFX_CELL_W + Math.round((VFX_CELL_W - dstW) / 2);
    const offY = row * VFX_CELL_H + Math.round((VFX_CELL_H - dstH) / 2);
    blitResampled(f, atlas, outW, offX, offY, dstW, dstH);
  }

  const pngBuf = encodePng(outW, outH, atlas);
  const check = validatePng(pngBuf, { maxSide: ATLAS_MAX_SIDE, maxBytes: ATLAS_MAX_BYTES });
  if (!check.ok) throw new Error(`validatePng failed for ${setId}/${charDef.id}/vfx.png: ${check.reason}`);
  const outPath = path.join(CHAR_SETS_DIR, setId, charDef.id, 'vfx.png');
  writeFileRetry(outPath, pngBuf);
  return { atlas, outW, outH, bytes: pngBuf.length };
}

// Synthesize a clean 32-frame 8x4 (1024x384) VFX atlas by premultiplied-alpha cross-fading the
// verified 8-frame 1024x96 strip from git HEAD (idempotent even across repeated runs).
function synthesizeBeamVfx32(setId, charDef) {
  const relGitPath = `public/assets/character-sets/${setId}/${charDef.id}/vfx.png`;
  const curPath = path.join(REPO_ROOT, relGitPath);
  let srcBuf = fs.readFileSync(curPath);
  let decoded = decodePng(srcBuf);
  if (decoded.w !== 1024 || decoded.h !== 96) {
    srcBuf = execFileSync('git', ['show', `HEAD:${relGitPath}`], { cwd: REPO_ROOT, maxBuffer: 4 * 1024 * 1024 });
    decoded = decodePng(srcBuf);
  }
  if (decoded.w !== 1024 || decoded.h !== 96) {
    throw new Error(`Expected 1024x96 8-frame source for ${relGitPath}, got ${decoded.w}x${decoded.h}`);
  }

  // Extract 8 keyframes (128x96 each).
  const keys = [];
  for (let k = 0; k < 8; k++) {
    const buf = new Uint8Array(VFX_CELL_W * VFX_CELL_H * 4);
    for (let y = 0; y < VFX_CELL_H; y++) {
      const sOff = (y * decoded.w + k * VFX_CELL_W) * 4;
      buf.set(decoded.rgba.subarray(sOff, sOff + VFX_CELL_W * 4), y * VFX_CELL_W * 4);
    }
    keys.push(buf);
  }

  const outW = VFX_CELL_W * VFX_COLS; // 1024
  const outH = VFX_CELL_H * VFX_ROWS; // 384
  const atlas = new Uint8Array(outW * outH * 4);

  for (let i = 0; i < VFX_FRAMES; i++) {
    const pos = (i * 7) / (VFX_FRAMES - 1);
    const k0 = Math.floor(pos);
    const k1 = Math.min(7, k0 + 1);
    const t = pos - k0;
    const f0 = keys[k0];
    const f1 = keys[k1];
    // Smooth fade-in on frame 0 and gentle dissipation fade on the last 2 frames.
    const gain = i === 0 ? 0.65 : i === VFX_FRAMES - 1 ? 0.35 : i === VFX_FRAMES - 2 ? 0.65 : 1;
    const col = i % VFX_COLS;
    const row = Math.floor(i / VFX_COLS);
    const ox = col * VFX_CELL_W;
    const oy = row * VFX_CELL_H;

    for (let y = 0; y < VFX_CELL_H; y++) {
      for (let x = 0; x < VFX_CELL_W; x++) {
        const si = (y * VFX_CELL_W + x) * 4;
        const a0 = (f0[si + 3] / 255) * (1 - t);
        const a1 = (f1[si + 3] / 255) * t;
        const pa = a0 + a1;
        if (pa <= 1e-4) continue;
        const r = (f0[si] * a0 + f1[si] * a1) / pa;
        const g = (f0[si + 1] * a0 + f1[si + 1] * a1) / pa;
        const b = (f0[si + 2] * a0 + f1[si + 2] * a1) / pa;
        const di = ((oy + y) * outW + (ox + x)) * 4;
        atlas[di]     = Math.max(0, Math.min(255, Math.round(r)));
        atlas[di + 1] = Math.max(0, Math.min(255, Math.round(g)));
        atlas[di + 2] = Math.max(0, Math.min(255, Math.round(b)));
        atlas[di + 3] = Math.max(0, Math.min(255, Math.round(Math.min(1, pa * gain) * 255)));
      }
    }
  }

  const pngBuf = encodePng(outW, outH, atlas);
  const check = validatePng(pngBuf, { maxSide: ATLAS_MAX_SIDE, maxBytes: ATLAS_MAX_BYTES });
  if (!check.ok) throw new Error(`validatePng failed for ${setId}/${charDef.id}/vfx.png: ${check.reason}`);
  writeFileRetry(curPath, pngBuf);
  return { atlas, outW, outH, bytes: pngBuf.length };
}

function unsquishSheet32(w, h, rgba, xFactor) {
  const cols = 8, rows = 4;
  const cellW = w / cols, cellH = h / rows; // 96 x 128
  const padBottom = 3, padSide = 2;
  const maxW = cellW - padSide * 2;
  const maxH = cellH - padBottom - 4;

  const cells = [];
  for (let i = 0; i < 32; i++) {
    const cx0 = (i % cols) * cellW;
    const cy0 = Math.floor(i / cols) * cellH;
    const crop = cropRegionTight(w, h, rgba, cx0, cy0, cx0 + cellW, cy0 + cellH);
    let footSumX = 0, footWeight = 0;
    const footTop = Math.floor(crop.h * 0.65);
    for (let y = footTop; y < crop.h; y++) {
      for (let x = 0; x < crop.w; x++) {
        const a = crop.rgba[(y * crop.w + x) * 4 + 3];
        if (a > 0) { footSumX += x * a; footWeight += a; }
      }
    }
    const footCx = footWeight > 0 ? footSumX / footWeight : crop.w / 2;
    cells.push({ ...crop, natW: crop.w * xFactor, footNatX: footCx * xFactor });
  }

  const core = [0, 4, 6, 10, 14, 22, 24].map(i => cells[i]);
  const heights = core.map(c => c.h).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)];
  const walkWidths = [6, 8, 10, 12, 14, 16, 18, 20].map(i => cells[i].natW).sort((a, b) => a - b);
  const medianWalkW = walkWidths[Math.floor(walkWidths.length / 2)];
  const targetH = Math.round(cellH * 0.85);
  const baseScale = Math.min(targetH / medianH, (maxW / medianWalkW) * 1.08);

  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < 32; i++) {
    const c = cells[i];
    if (c.empty) continue;
    const scale = Math.min(baseScale, maxW / c.natW, maxH / c.h);
    const dstW = Math.max(1, Math.round(c.natW * scale));
    const dstH = Math.max(1, Math.round(c.h * scale));
    let offX = Math.round(cellW / 2 - c.footNatX * scale);
    offX = Math.max(padSide, Math.min(cellW - padSide - dstW, offX));
    const offY = cellH - padBottom - dstH;
    const col = i % cols, row = Math.floor(i / cols);
    blitResampled(c, out, w, col * cellW + offX, row * cellH + offY, dstW, dstH);
  }
  return out;
}

function importCharacterSheet32(srcRoot, setId, charDef) {
  const srcFile = path.join(srcRoot, charDef.sheet, 'screen.png');
  const { w, h, rgba } = decodePng(fs.readFileSync(srcFile));
  if (w !== 768 || h !== 512) {
    throw new Error(`Unexpected sheet dimensions for ${setId}/${charDef.id}: ${w}x${h}`);
  }
  const xFactor = UNSQUISH_X_FACTOR[setId] || 1;
  const finalRgba = xFactor !== 1 ? unsquishSheet32(w, h, rgba, xFactor) : rgba;
  const pngBuf = encodePng(w, h, finalRgba);
  const check = validatePng(pngBuf, { maxSide: ATLAS_MAX_SIDE, maxBytes: ATLAS_MAX_BYTES });
  if (!check.ok || check.width !== 768 || check.height !== 512) {
    throw new Error(`validatePng failed for ${setId}/${charDef.id}/sheet.png: ${JSON.stringify(check)}`);
  }
  const outPath = path.join(CHAR_SETS_DIR, setId, charDef.id, 'sheet.png');
  writeFileRetry(outPath, pngBuf);
  return { bytes: pngBuf.length };
}

function makeCheckerboard(w, h) {
  const img = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dark = (((x >> 4) + (y >> 4)) & 1) === 0;
      const i = (y * w + x) * 4;
      img[i] = dark ? 30 : 44;
      img[i + 1] = dark ? 28 : 40;
      img[i + 2] = dark ? 40 : 54;
      img[i + 3] = 255;
    }
  }
  return img;
}

function compositeOver(dst, dstW, src, srcW, srcH, ox, oy) {
  for (let y = 0; y < srcH; y++) {
    for (let x = 0; x < srcW; x++) {
      const si = (y * srcW + x) * 4;
      const a = src[si + 3] / 255;
      if (a <= 0.001) continue;
      const di = ((oy + y) * dstW + (ox + x)) * 4;
      dst[di]     = Math.round(src[si] * a + dst[di] * (1 - a));
      dst[di + 1] = Math.round(src[si + 1] * a + dst[di + 1] * (1 - a));
      dst[di + 2] = Math.round(src[si + 2] * a + dst[di + 2] * (1 - a));
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.error('Usage: node scripts/import-stitch-32f.cjs <stitch-source-dir> [--qa-dir <dir>]');
    process.exit(1);
  }
  const srcRoot = path.resolve(args[0]);
  let qaDir = null;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--qa-dir' && args[i + 1]) qaDir = path.resolve(args[++i]);
  }

  const t0 = Date.now();
  let vfxFromZip = 0, vfxSynth = 0, sheetsCopied = 0;
  const qaVfx = [];

  for (const [setId, packCfg] of Object.entries(CHARACTER_PACKS)) {
    const setDir = path.join(CHAR_SETS_DIR, setId);
    const hasSheets = !SKIP_CHAR_SETS.has(setId);
    const manifest = {
      ...SET_MANIFESTS[setId],
      anim: {
        vfx: VFX_ANIM,
        ...(hasSheets ? { sprite: SHEET_ANIM } : {}),
      },
      ...(SKILL_NAMES[setId] ? { skills: SKILL_NAMES[setId] } : {}),
    };
    fs.writeFileSync(path.join(setDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    for (const charDef of packCfg.chars) {
      const key = `${setId}/${charDef.id}`;
      let vres;
      if (SYNTH_BEAM_VFX.has(key)) {
        vres = synthesizeBeamVfx32(setId, charDef);
        vfxSynth++;
      } else {
        vres = processVfx32(srcRoot, setId, charDef);
        vfxFromZip++;
      }
      if (['dragonball/goku', 'dragonball/piccolo', 'kiemhiep/caibang', 'remix/akali-kda'].includes(key)) {
        qaVfx.push({ key, ...vres });
      }
      if (hasSheets && !SKIP_CHAR_KEYS.has(key)) {
        importCharacterSheet32(srcRoot, setId, charDef);
        sheetsCopied++;
      } else {
        // Ensure stale sheet.png is removed if skipped.
        const stale = path.join(setDir, charDef.id, 'sheet.png');
        if (fs.existsSync(stale)) fs.unlinkSync(stale);
      }
    }
    console.log(`OK ${setId.padEnd(11)} -> ${packCfg.chars.length} VFX (8x4 @ ${VFX_FPS}fps)` +
      (hasSheets ? ` + 32f character sheets (@ ${SHEET_ANIM.fps}fps)` : ' (kept crisp 15 poses)'));
  }

  if (qaDir) {
    fs.mkdirSync(qaDir, { recursive: true });
    for (const item of qaVfx) {
      const bg = makeCheckerboard(item.outW, item.outH);
      compositeOver(bg, item.outW, item.atlas, item.outW, item.outH, 0, 0);
      const fname = `qa-vfx-${item.key.replace('/', '-')}.png`;
      fs.writeFileSync(path.join(qaDir, fname), encodePng(item.outW, item.outH, bg));
    }
    console.log(`QA sheets written to ${qaDir}`);
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`Done in ${sec}s: ${vfxFromZip} zip VFX + ${vfxSynth} synthesized beam VFX = ${vfxFromZip + vfxSynth} total; ${sheetsCopied} character sheets.`);
}

if (require.main === module) main();
module.exports = { SKILL_NAMES, VFX_ANIM, SHEET_ANIM, importCharacterSheet32 };
