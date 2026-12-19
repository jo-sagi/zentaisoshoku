/**
 * mosaic-engine.js
 * 階段装飾（450×175マス・比率18:7）の自動色分け（CIELAB K-means++）、
 * 1マス単位の手直し編集、集計・プレビュー描画エンジン。
 * 外部ライブラリ非依存。
 */
(function (global) {
  'use strict';

  const GRID_W = 450;
  const GRID_H = 175;
  const BAND_ROWS = 7;
  const BAND_COUNT = GRID_H / BAND_ROWS; // 25
  const STRIP_WIDTH = 225;
  const EDGE_POSITIONS = ['1', '2', '3', '4'];
  const CELLS_PER_ORIGAMI = 49; // 15cm折り紙から2cm×2cmが 7×7 = 49枚取れる
  const SHEETS_PER_PACK = 100;

  // 自動抽出された色に割り当てる分かりやすい仮色名候補（近似色から自動命名）
  const AUTO_NAME_REFS = [
    { hex: '#000000', name: 'くろ' },
    { hex: '#383838', name: 'こいはい' },
    { hex: '#888888', name: 'はい' },
    { hex: '#C7C7C7', name: 'ねずみ' },
    { hex: '#FFFFFF', name: 'しろ' },
    { hex: '#E60012', name: 'あか' },
    { hex: '#9E1B32', name: 'えんじ' },
    { hex: '#FF6B9D', name: 'ピンク' },
    { hex: '#FE94BA', name: 'もも' },
    { hex: '#FF7A00', name: 'オレンジ' },
    { hex: '#FFCC99', name: 'うすだいだい' },
    { hex: '#CB9B6A', name: 'おうど' },
    { hex: '#7A4924', name: 'ちゃ' },
    { hex: '#FFE600', name: 'きいろ' },
    { hex: '#FFFA7A', name: 'レモン' },
    { hex: '#99D644', name: 'きみどり' },
    { hex: '#2DAC37', name: 'みどり' },
    { hex: '#14632A', name: 'ふかみどり' },
    { hex: '#AEE1E5', name: 'うすみどり' },
    { hex: '#26B7BC', name: 'あおみどり' },
    { hex: '#7FC0F8', name: 'みずいろ' },
    { hex: '#0068B7', name: 'あお' },
    { hex: '#0003FE', name: 'あお' },
    { hex: '#2563EB', name: 'あお' },
    { hex: '#1B2D6B', name: 'こん' },
    { hex: '#8B2FC9', name: 'むらさき' },
    { hex: '#C49CDE', name: 'ふじ' },
  ];

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function hexToRgb(hex) {
    const s = String(hex || '#000000').trim().replace(/^#/, '');
    if (s.length === 3) {
      return [
        parseInt(s[0] + s[0], 16) || 0,
        parseInt(s[1] + s[1], 16) || 0,
        parseInt(s[2] + s[2], 16) || 0,
      ];
    }
    return [
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0,
    ];
  }

  function rgbToHex(r, g, b) {
    const hr = clamp(Math.round(r), 0, 255).toString(16).padStart(2, '0');
    const hg = clamp(Math.round(g), 0, 255).toString(16).padStart(2, '0');
    const hb = clamp(Math.round(b), 0, 255).toString(16).padStart(2, '0');
    return `#${hr}${hg}${hb}`.toUpperCase();
  }

  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // sRGB (0..255) -> CIELAB (D65)
  function rgbToLab(r, g, b) {
    let sr = r / 255;
    let sg = g / 255;
    let sb = b / 255;
    sr = sr > 0.04045 ? Math.pow((sr + 0.055) / 1.055, 2.4) : sr / 12.92;
    sg = sg > 0.04045 ? Math.pow((sg + 0.055) / 1.055, 2.4) : sg / 12.92;
    sb = sb > 0.04045 ? Math.pow((sb + 0.055) / 1.055, 2.4) : sb / 12.92;

    const x = (sr * 0.4124564 + sg * 0.3575761 + sb * 0.1804375) / 0.95047;
    const y = (sr * 0.2126729 + sg * 0.7151522 + sb * 0.0721750) / 1.0;
    const z = (sr * 0.0193339 + sg * 0.1191920 + sb * 0.9503041) / 1.08883;

    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(x);
    const fy = f(y);
    const fz = f(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  const AUTO_NAME_LAB = AUTO_NAME_REFS.map((item) => {
    const rgb = hexToRgb(item.hex);
    return { name: item.name, lab: rgbToLab(rgb[0], rgb[1], rgb[2]) };
  });

  function labDistSq(a, b) {
    const dL = a[0] - b[0];
    const da = a[1] - b[1];
    const db = a[2] - b[2];
    return dL * dL + da * da + db * db;
  }

  function guessAutoColorName(r, g, b, usedNames) {
    const lab = rgbToLab(r, g, b);
    let bestName = '色';
    let bestD = Infinity;
    for (let i = 0; i < AUTO_NAME_LAB.length; i++) {
      const d = labDistSq(lab, AUTO_NAME_LAB[i].lab);
      if (d < bestD) {
        bestD = d;
        bestName = AUTO_NAME_LAB[i].name;
      }
    }
    if (!usedNames.has(bestName)) {
      usedNames.add(bestName);
      return bestName;
    }
    let k = 2;
    while (usedNames.has(`${bestName}${k}`)) k += 1;
    const finalName = `${bestName}${k}`;
    usedNames.add(finalName);
    return finalName;
  }

  /**
   * 入力画像を 450×175 のキャンバスへフィット描画し、ImageData を返す。
   * fitMode: 'crop' (中央切り抜き・既定) | 'contain' (白余白) | 'stretch' (引き伸ばし)
   */
  function sampleSourceToGridImageData(source, srcW, srcH, fitMode) {
    const c = document.createElement('canvas');
    c.width = GRID_W;
    c.height = GRID_H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, GRID_W, GRID_H);

    // 450×175 そのまま（または完全整数倍）のモザイクPNGなら補間せず最近傍で読む
    const exactRatio = srcW * GRID_H === srcH * GRID_W;
    const exactSize = srcW === GRID_W && srcH === GRID_H;
    ctx.imageSmoothingEnabled = !exactSize;
    if (!exactSize) ctx.imageSmoothingQuality = 'high';

    const mode = fitMode || 'crop';
    if (exactRatio || mode === 'stretch') {
      ctx.drawImage(source, 0, 0, GRID_W, GRID_H);
    } else if (mode === 'contain') {
      const s = Math.min(GRID_W / srcW, GRID_H / srcH);
      const dw = srcW * s;
      const dh = srcH * s;
      ctx.drawImage(source, (GRID_W - dw) / 2, (GRID_H - dh) / 2, dw, dh);
    } else {
      // crop（中央切り抜き）
      const s = Math.max(GRID_W / srcW, GRID_H / srcH);
      const sw = GRID_W / s;
      const sh = GRID_H / s;
      const sx = (srcW - sw) / 2;
      const sy = (srcH - sh) / 2;
      ctx.drawImage(source, sx, sy, sw, sh, 0, 0, GRID_W, GRID_H);
    }

    const imgData = ctx.getImageData(0, 0, GRID_W, GRID_H);
    c.width = 0;
    c.height = 0;
    return imgData;
  }

  /**
   * 入力画像がすでに 450×175（色数 24 以下）のモザイク完成PNGかどうかを判定する。
   * 該当すれば劣化・再量子化せずにそのままパレットとセル配列を復元できる。
   */
  function tryExtractExactMosaic(source, srcW, srcH, existingColorMap) {
    if (srcW !== GRID_W || srcH !== GRID_H) return null;
    const imgData = sampleSourceToGridImageData(source, srcW, srcH, 'stretch');
    const data = imgData.data;
    const total = GRID_W * GRID_H;
    const colorToIdx = new Map();
    const counts = [];
    const rgbList = [];
    const cells = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const key = (r << 16) | (g << 8) | b;
      let idx = colorToIdx.get(key);
      if (idx === undefined) {
        if (rgbList.length >= 24) return null; // 通常イラストなので量子化へ
        idx = rgbList.length;
        colorToIdx.set(key, idx);
        rgbList.push([r, g, b]);
        counts.push(0);
      }
      cells[i] = idx;
      counts[idx] += 1;
    }

    // 既存色名マップがあれば引き継ぐ
    const refMap = new Map();
    if (existingColorMap) {
      for (const [hx, nm] of Object.entries(existingColorMap)) {
        refMap.set(hx.toUpperCase(), nm);
      }
    }

    const usedNames = new Set();
    const palette = rgbList.map(([r, g, b]) => {
      const hex = rgbToHex(r, g, b);
      let name = refMap.get(hex);
      if (!name) {
        name = guessAutoColorName(r, g, b, usedNames);
      } else {
        usedNames.add(name);
      }
      return { hex, r, g, b, name };
    });

    return { cells, palette, isExactInput: true };
  }

  /**
   * 指定パレットへ知覚的最近傍（CIELAB）で量子化する。
   */
  function quantizeToFixedPalette(imgData, paletteInput) {
    const palette = paletteInput.map((c) => {
      const rgb = c.r != null ? [c.r, c.g, c.b] : hexToRgb(c.hex);
      return {
        hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
        r: rgb[0],
        g: rgb[1],
        b: rgb[2],
        name: c.name || rgbToHex(rgb[0], rgb[1], rgb[2]),
      };
    });
    const palLabs = palette.map((c) => rgbToLab(c.r, c.g, c.b));
    const data = imgData.data;
    const total = GRID_W * GRID_H;
    const cells = new Uint8Array(total);
    // 同じRGBの重複計算を避ける高速キャッシュ
    const cache = new Map();

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      // 6bit量子化キーで高速キャッシュ（色差<1）
      const key = ((r >> 1) << 14) | ((g >> 1) << 7) | (b >> 1);
      let best = cache.get(key);
      if (best === undefined) {
        const lab = rgbToLab(r, g, b);
        best = 0;
        let bestD = Infinity;
        for (let p = 0; p < palLabs.length; p++) {
          const d = labDistSq(lab, palLabs[p]);
          if (d < bestD) {
            bestD = d;
            best = p;
          }
        }
        cache.set(key, best);
      }
      cells[i] = best;
    }

    return { cells, palette, isExactInput: false };
  }

  /**
   * 入力画像から CIELAB 空間での決定論的 K-means++ により指定色数（既定10色）へ自動分類する。
   * 同じ画像・同じ色数なら毎回再現性のある安定した結果になる。
   */
  function quantizeAutoKMeans(imgData, targetK) {
    const k = clamp(Math.round(Number(targetK) || 10), 2, 16);
    const data = imgData.data;
    const total = GRID_W * GRID_H;

    // 1. 色ヒストグラムを5bit（32×32×32）で集約して高速化しつつ代表RGBを保持
    const buckets = new Map();
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let bkt = buckets.get(key);
      if (!bkt) {
        bkt = { sumR: 0, sumG: 0, sumB: 0, count: 0 };
        buckets.set(key, bkt);
      }
      bkt.sumR += r;
      bkt.sumG += g;
      bkt.sumB += b;
      bkt.count += 1;
    }

    const samples = [];
    buckets.forEach((bkt) => {
      const r = bkt.sumR / bkt.count;
      const g = bkt.sumG / bkt.count;
      const b = bkt.sumB / bkt.count;
      const lab = rgbToLab(r, g, b);
      samples.push({ r, g, b, L: lab[0], a: lab[1], B: lab[2], w: bkt.count });
    });

    // 画像自体が指定色数以下ならそのまま返す
    const actualK = Math.min(k, samples.length);
    if (samples.length <= actualK) {
      samples.sort((x, y) => y.w - x.w);
      const used = new Set();
      const palette = samples.map((s) => {
        const r = Math.round(s.r);
        const g = Math.round(s.g);
        const b = Math.round(s.b);
        return { hex: rgbToHex(r, g, b), r, g, b, name: guessAutoColorName(r, g, b, used) };
      });
      return quantizeToFixedPalette(imgData, palette);
    }

    // 2. 決定論的 K-means++ 初期化（最も多い色から始め、重み付き最大距離の色を順に選ぶ）
    samples.sort((x, y) => y.w - x.w);
    const centroids = [];
    centroids.push([samples[0].L, samples[0].a, samples[0].B]);

    const minDistSq = new Float64Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const dL = s.L - centroids[0][0];
      const da = s.a - centroids[0][1];
      const db = s.B - centroids[0][2];
      minDistSq[i] = dL * dL + da * da + db * db;
    }

    for (let c = 1; c < actualK; c++) {
      // 重みの平方根 × 距離^2 が最大となる色を選ぶ（重要色かつ離れた色を拾いやすい）
      let bestIdx = 0;
      let bestScore = -1;
      for (let i = 0; i < samples.length; i++) {
        const score = minDistSq[i] * Math.pow(samples[i].w, 0.45);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      const chosen = samples[bestIdx];
      centroids.push([chosen.L, chosen.a, chosen.B]);
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const dL = s.L - chosen.L;
        const da = s.a - chosen.a;
        const db = s.B - chosen.B;
        const d = dL * dL + da * da + db * db;
        if (d < minDistSq[i]) minDistSq[i] = d;
      }
    }

    // 3. 重み付き K-means 反復（最大 18 回）
    const assign = new Int32Array(samples.length);
    const sumL = new Float64Array(actualK);
    const sumA = new Float64Array(actualK);
    const sumB = new Float64Array(actualK);
    const sumW = new Float64Array(actualK);

    for (let iter = 0; iter < 18; iter++) {
      let changed = false;
      sumL.fill(0);
      sumA.fill(0);
      sumB.fill(0);
      sumW.fill(0);

      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        let best = 0;
        let bestD = Infinity;
        for (let c = 0; c < actualK; c++) {
          const ct = centroids[c];
          const dL = s.L - ct[0];
          const da = s.a - ct[1];
          const db = s.B - ct[2];
          const d = dL * dL + da * da + db * db;
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        if (assign[i] !== best) {
          assign[i] = best;
          changed = true;
        }
        sumL[best] += s.L * s.w;
        sumA[best] += s.a * s.w;
        sumB[best] += s.B * s.w;
        sumW[best] += s.w;
      }

      for (let c = 0; c < actualK; c++) {
        if (sumW[c] > 0) {
          centroids[c][0] = sumL[c] / sumW[c];
          centroids[c][1] = sumA[c] / sumW[c];
          centroids[c][2] = sumB[c] / sumW[c];
        }
      }
      if (!changed && iter >= 2) break;
    }

    // 4. 各クラスタの重み付き平均 RGB を代表色として算出（面積降順）
    const cR = new Float64Array(actualK);
    const cG = new Float64Array(actualK);
    const cB = new Float64Array(actualK);
    const cW = new Float64Array(actualK);
    for (let i = 0; i < samples.length; i++) {
      const c = assign[i];
      const s = samples[i];
      cR[c] += s.r * s.w;
      cG[c] += s.g * s.w;
      cB[c] += s.b * s.w;
      cW[c] += s.w;
    }

    const rawPalette = [];
    for (let c = 0; c < actualK; c++) {
      if (cW[c] <= 0) continue;
      let r = Math.round(cR[c] / cW[c]);
      let g = Math.round(cG[c] / cW[c]);
      let b = Math.round(cB[c] / cW[c]);
      // 極端に近い黒・白はすっきりスナップ
      if (r < 18 && g < 18 && b < 18) { r = 0; g = 0; b = 0; }
      else if (r > 242 && g > 242 && b > 242) { r = 255; g = 255; b = 255; }
      rawPalette.push({ r, g, b, weight: cW[c] });
    }
    rawPalette.sort((a, b) => b.weight - a.weight);

    // 重複HEXを防止
    const usedHex = new Set();
    const usedNames = new Set();
    const palette = [];
    for (let i = 0; i < rawPalette.length; i++) {
      const p = rawPalette[i];
      const hex = rgbToHex(p.r, p.g, p.b);
      if (usedHex.has(hex)) continue;
      usedHex.add(hex);
      palette.push({
        hex,
        r: p.r,
        g: p.g,
        b: p.b,
        name: guessAutoColorName(p.r, p.g, p.b, usedNames),
      });
    }

    return quantizeToFixedPalette(imgData, palette);
  }

  /**
   * 入力画像からモザイクデータ（cells: Uint8Array(78750), palette: Array）を生成する。
   */
  function convertImageToMosaic(source, srcW, srcH, opts) {
    const o = opts || {};
    const colorCount = clamp(Math.round(Number(o.colorCount) || 10), 2, 16);
    const fitMode = o.fitMode || 'crop';

    // すでに 450×175 のモザイク完成PNGを読み込んだ場合はそのまま忠実に復元（強制再変換フラグがない限り）
    if (!o.forceRequantize) {
      const exact = tryExtractExactMosaic(source, srcW, srcH, o.existingColorMap);
      if (exact) return exact;
    }

    const imgData = sampleSourceToGridImageData(source, srcW, srcH, fitMode);
    if (Array.isArray(o.customPalette) && o.customPalette.length > 0) {
      return quantizeToFixedPalette(imgData, o.customPalette);
    }
    return quantizeAutoKMeans(imgData, colorCount);
  }

  /**
   * ペンで1マスだけ色を修正する（変更があった場合 1 を返し diffMap へ元色を記録）。
   */
  function paintCellAt(cells, x, y, colorIdx, diffMap) {
    if (x < 0 || x >= GRID_W || y < 0 || y >= GRID_H) return 0;
    const idx = y * GRID_W + x;
    const prev = cells[idx];
    if (prev === colorIdx) return 0;
    if (diffMap && !diffMap.has(idx)) diffMap.set(idx, prev);
    cells[idx] = colorIdx;
    return 1;
  }

  /**
   * ブレゼンハム線分でドラッグ中の飛びを防ぎつつ1マス幅で連続修正する。
   */
  function paintLine(cells, x0, y0, x1, y1, colorIdx, diffMap) {
    let x = x0;
    let y = y0;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    let totalChanged = 0;

    while (true) {
      totalChanged += paintCellAt(cells, x, y, colorIdx, diffMap);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }
    return totalChanged;
  }

  /**
   * 色別マス数・15cm折り紙枚数・100枚冊数を集計する（create_mosaic_cell_pdfs_v31.py 準拠）。
   */
  function computePaletteStats(cells, palette) {
    const counts = new Int32Array(palette.length);
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c < counts.length) counts[c] += 1;
    }
    return palette.map((p, idx) => {
      const count = counts[idx];
      const sheets = Math.ceil(count / CELLS_PER_ORIGAMI);
      const packs = Math.ceil(sheets / SHEETS_PER_PACK);
      return {
        index: idx,
        hex: p.hex,
        r: p.r,
        g: p.g,
        b: p.b,
        name: p.name,
        count,
        sheets,
        packs,
      };
    });
  }

  /**
   * 450×175 の生モザイクCanvas（ピクセル1:1）へ描画する。
   */
  function renderMosaicRawCanvas(cells, palette, targetCanvas) {
    const c = targetCanvas || document.createElement('canvas');
    if (c.width !== GRID_W || c.height !== GRID_H) {
      c.width = GRID_W;
      c.height = GRID_H;
    }
    const ctx = c.getContext('2d', { alpha: false });
    const imgData = ctx.createImageData(GRID_W, GRID_H);
    const out = imgData.data;
    const total = GRID_W * GRID_H;

    for (let i = 0; i < total; i++) {
      const col = palette[cells[i]] || palette[0];
      const o = i * 4;
      out[o] = col.r;
      out[o + 1] = col.g;
      out[o + 2] = col.b;
      out[o + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return c;
  }

  /**
   * 編集用プレビューキャンバスへ描画する（モザイク本体＋元画像下絵透過＋帯境界線＋マス目グリッド）。
   */
  function renderMosaicPreview(rawCanvas, origSource, origW, origH, opts, targetCanvas) {
    const o = opts || {};
    const scale = clamp(Math.round(o.cellPx || 4), 2, 16);
    const cw = GRID_W * scale;
    const ch = GRID_H * scale;
    const canvas = targetCanvas || document.createElement('canvas');
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingEnabled = false;

    // 1. 比較モード（元画像そのまま）
    if (o.showOriginalOnly && origSource) {
      drawFittedSource(ctx, origSource, origW, origH, cw, ch, o.fitMode || 'crop');
      return { width: cw, height: ch, cellPx: scale };
    }

    // 2. モザイク本体をクッキリ最近傍拡大
    ctx.drawImage(rawCanvas, 0, 0, cw, ch);

    // 3. 元画像の下絵透過オーバーレイ（境目の手直し用）
    if (o.ghostOpacity > 0.01 && origSource) {
      ctx.save();
      ctx.globalAlpha = clamp(o.ghostOpacity, 0, 0.85);
      drawFittedSource(ctx, origSource, origW, origH, cw, ch, o.fitMode || 'crop');
      ctx.restore();
    }

    // 4. 1マス単位の細かい格子（拡大時または明示表示時）
    if (o.showCellGrid && scale >= 4) {
      ctx.save();
      ctx.strokeStyle = 'rgba(128, 128, 136, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 1; x < GRID_W; x++) {
        const px = x * scale + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, ch);
      }
      for (let y = 1; y < GRID_H; y++) {
        const py = y * scale + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(cw, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 5. 25本の帯（7マスごと）と左右分割（225マス）のガイド線
    if (o.showBandGuides) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 160, 64, 0.65)';
      ctx.lineWidth = Math.max(1, Math.round(scale * 0.22));
      ctx.beginPath();
      for (let b = 1; b < BAND_COUNT; b++) {
        const py = b * BAND_ROWS * scale + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(cw, py);
      }
      ctx.stroke();

      // 左右分割線（225 | 226）
      const midX = STRIP_WIDTH * scale + 0.5;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
      ctx.lineWidth = Math.max(1.5, Math.round(scale * 0.35));
      ctx.beginPath();
      ctx.moveTo(midX, 0);
      ctx.lineTo(midX, ch);
      ctx.stroke();
      ctx.restore();
    }

    return { width: cw, height: ch, cellPx: scale };
  }

  function drawFittedSource(ctx, source, srcW, srcH, cw, ch, fitMode) {
    ctx.save();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const exactRatio = srcW * GRID_H === srcH * GRID_W;
    if (exactRatio || fitMode === 'stretch') {
      ctx.drawImage(source, 0, 0, cw, ch);
    } else if (fitMode === 'contain') {
      const s = Math.min(cw / srcW, ch / srcH);
      const dw = srcW * s;
      const dh = srcH * s;
      ctx.drawImage(source, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    } else {
      const s = Math.max(cw / srcW, ch / srcH);
      const sw = cw / s;
      const sh = ch / s;
      ctx.drawImage(source, (srcW - sw) / 2, (srcH - sh) / 2, sw, sh, 0, 0, cw, ch);
    }
    ctx.restore();
  }

  /**
   * セル座標 (x: 0..449, y: 0..174) から帯番号 (1..25) と左右 ('左'|'右') を返す。
   */
  function getCellBandInfo(x, y) {
    const cx = clamp(x, 0, GRID_W - 1);
    const cy = clamp(y, 0, GRID_H - 1);
    const band = Math.floor(cy / BAND_ROWS) + 1;
    const side = cx < STRIP_WIDTH ? '左' : '右';
    return { col: cx + 1, row: cy + 1, band, side };
  }

  /**
   * 450:175（横長）のモザイク用サンプルイラストを生成する（白鷺と星空・山並みのカラフルな装飾画）。
   */
  function createSampleIllustrationCanvas() {
    const w = 1800;
    const h = 700; // 正確に 450:175 (×4)
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { alpha: false });

    // 空の帯状グラデーション（モザイク映えする鮮やかな色面）
    ctx.fillStyle = '#0F2B6B';
    ctx.fillRect(0, 0, w, h * 0.36);
    ctx.fillStyle = '#3B82F6';
    ctx.fillRect(0, h * 0.22, w, h * 0.24);
    ctx.fillStyle = '#7FC0F8';
    ctx.fillRect(0, h * 0.42, w, h * 0.24);
    ctx.fillStyle = '#FE94BA';
    ctx.fillRect(0, h * 0.56, w, h * 0.14);

    // 大きな満月（レモン色）
    ctx.fillStyle = '#FFFA7A';
    ctx.beginPath();
    ctx.arc(w * 0.22, h * 0.30, 118, 0, Math.PI * 2);
    ctx.fill();

    // 遠くの山並み（みどり・うすみどり）
    ctx.fillStyle = '#2DAC37';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.72);
    ctx.quadraticCurveTo(w * 0.18, h * 0.44, w * 0.38, h * 0.68);
    ctx.quadraticCurveTo(w * 0.56, h * 0.48, w * 0.76, h * 0.66);
    ctx.quadraticCurveTo(w * 0.90, h * 0.50, w, h * 0.64);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    // 黄金色の丘（おうど）
    ctx.fillStyle = '#CB9B6A';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.76);
    ctx.quadraticCurveTo(w * 0.32, h * 0.63, w * 0.62, h * 0.76);
    ctx.quadraticCurveTo(w * 0.82, h * 0.68, w, h * 0.78);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    // 水辺（あお・うすみどり）
    ctx.fillStyle = '#0003FE';
    ctx.fillRect(0, h * 0.78, w, h * 0.22);
    ctx.fillStyle = '#AEE1E5';
    for (let i = 0; i < 6; i++) {
      const rw = 260 - i * 32;
      ctx.fillRect(w * 0.22 - rw / 2, h * 0.81 + i * 22, rw, 9);
    }

    // 中央の白鷺シルエット（白＋黒の縁取りでくっきり）
    ctx.save();
    ctx.translate(w * 0.52, h * 0.47);
    ctx.scale(15.5, 15.5);
    ctx.translate(-12, -12);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const drawEgret = (strokeStyle, lw) => {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lw;
      const paths = [
        'M12.3 2.1 C13.7 1.3 15.3 1.5 16.5 2.4',
        'M16.5 2.4 L21.2 4.1',
        'M16.1 2.8 C14.3 3.4 13.3 5.0 13.7 6.9 C14.1 8.1 15.3 8.9 14.4 10.6 C13.5 12.2 11.2 13.3 8.2 14.2 C6.6 14.7 5.1 15.1 3.8 15.7',
        'M3.8 15.7 C5.7 12.6 9.0 9.8 13.5 8.4',
        'M11.1 13.2 L11.1 21.1',
        'M9.3 13.9 L7.7 16.9 L10.1 18.6',
        'M5.7 21.1 L16.5 21.1',
      ];
      paths.forEach((d) => ctx.stroke(new Path2D(d)));
    };
    // 胴体塗りつぶし
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.ellipse(9.5, 11.8, 5.2, 2.7, -0.42, 0, Math.PI * 2);
    ctx.fill();
    drawEgret('#000000', 2.4);
    drawEgret('#FFFFFF', 1.25);
    ctx.restore();

    // 右側の花びら・星アクセント（もも・レモン・しろ・ねずみ）
    const stars = [
      [0.08, 0.14, 14, '#FFFFFF'],
      [0.36, 0.12, 16, '#FFFA7A'],
      [0.64, 0.16, 14, '#FFFFFF'],
      [0.78, 0.24, 24, '#FE94BA'],
      [0.86, 0.18, 18, '#FFFA7A'],
      [0.91, 0.34, 22, '#FE94BA'],
      [0.72, 0.42, 16, '#FFFFFF'],
      [0.12, 0.48, 14, '#C7C7C7'],
    ];
    stars.forEach(([rx, ry, rad, col]) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(w * rx, h * ry, rad, 0, Math.PI * 2);
      ctx.fill();
    });

    // 右下に太字ロゴ装飾（境界手直しを試しやすいクッキリ文字）
    ctx.fillStyle = '#000000';
    ctx.font = '700 84px "Noto Sans JP", "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('白鷺祭', w * 0.78 + 5, h * 0.56 + 5);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText('白鷺祭', w * 0.78, h * 0.56);

    return { canvas: c, width: w, height: h };
  }

  global.MosaicEngine = {
    GRID_W,
    GRID_H,
    BAND_ROWS,
    BAND_COUNT,
    STRIP_WIDTH,
    EDGE_POSITIONS,
    CELLS_PER_ORIGAMI,
    SHEETS_PER_PACK,
    clamp,
    hexToRgb,
    rgbToHex,
    luminance,
    convertImageToMosaic,
    paintCellAt,
    paintLine,
    computePaletteStats,
    renderMosaicRawCanvas,
    renderMosaicPreview,
    getCellBandInfo,
    createSampleIllustrationCanvas,
  };
})(window);
