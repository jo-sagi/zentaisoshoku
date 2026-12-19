/**
 * mosaic-pdf.js
 * create_mosaic_cell_pdfs_v31.py 完全互換の作業用PDF（25帯×12ページ）・色別集計CSV・
 * 450×175 PNG・色設定JSON・ZIP出力およびライブPDFプレビュー描画エンジン。
 */
(function (global) {
  'use strict';

  const PDFLIB_URL = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';
  const FONTKIT_URL = 'https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js';
  const JSZIP_URL = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';

  // 静的TTF（pdf-lib + fontkit で日本語サブセットが安定動作する静的TrueType）
  const FONT_CANDIDATES = [
    {
      name: 'Noto Sans JP',
      regular: 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/notosansjp/static/NotoSansJP-Regular.ttf',
      bold: 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/notosansjp/static/NotoSansJP-Bold.ttf',
    },
    {
      name: 'BIZ UDPGothic',
      regular: 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/bizudpgothic/BIZUDPGothic-Regular.ttf',
      bold: 'https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/bizudpgothic/BIZUDPGothic-Bold.ttf',
    },
  ];

  // create_mosaic_cell_pdfs_v31.py の完全同一レイアウト定数 (pt)
  const V31 = {
    W: 450,
    H: 175,
    PAGE_W: 595.28,
    PAGE_H: 841.89,
    LEFT: 22,
    ROW_NO_W: 40,
    CELL_W: 67,
    ROW_H: 18,
    HDR1_H: 14,
    HDR2_H: 18,
    TABLE_W: 40 + 67 * 7, // 509
    COORD_X: 22 + (40 + 67 * 7) + 8, // 539
    TITLE_Y: 22,
    SUMMARY_Y: 43,
    HDR1_TOP: 68,
    HDR2_TOP: 82,
    TABLE_TOP: 100,
    STRIP_WIDTH: 225,
    EDGE_POSITIONS: ['1', '2', '3', '4'],
    ROWS_PER_PAGE: 39,
    REVERSE_SEVEN: true,
    GRAY: [245, 245, 245],
    LEFT_BADGE_FILL: [255, 192, 128],  // 左の帯：オレンジ
    RIGHT_BADGE_FILL: [173, 216, 230], // 右の帯：水色
  };

  let pdfLibPromise = null;
  let fontkitPromise = null;
  let jsZipPromise = null;
  let cachedFontsPromise = null;

  function loadScriptOnce(url) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`ライブラリの読み込みに失敗しました: ${url}`));
      document.head.appendChild(s);
    });
  }

  function loadPdfLib() {
    if (global.PDFLib) return Promise.resolve(global.PDFLib);
    if (!pdfLibPromise) {
      pdfLibPromise = loadScriptOnce(PDFLIB_URL)
        .then(() => {
          if (!global.PDFLib) throw new Error('pdf-lib の初期化に失敗しました。');
          return global.PDFLib;
        })
        .catch((err) => {
          pdfLibPromise = null;
          throw err;
        });
    }
    return pdfLibPromise;
  }

  function loadFontkit() {
    if (global.fontkit) return Promise.resolve(global.fontkit);
    if (!fontkitPromise) {
      fontkitPromise = loadScriptOnce(FONTKIT_URL)
        .then(() => {
          if (!global.fontkit) throw new Error('fontkit の初期化に失敗しました。');
          return global.fontkit;
        })
        .catch((err) => {
          fontkitPromise = null;
          throw err;
        });
    }
    return fontkitPromise;
  }

  function loadJSZip() {
    if (global.JSZip) return Promise.resolve(global.JSZip);
    if (!jsZipPromise) {
      jsZipPromise = loadScriptOnce(JSZIP_URL)
        .then(() => {
          if (!global.JSZip) throw new Error('JSZip の初期化に失敗しました。');
          return global.JSZip;
        })
        .catch((err) => {
          jsZipPromise = null;
          throw err;
        });
    }
    return jsZipPromise;
  }

  async function fetchBinaryWithTimeout(url, timeoutMs) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 18000) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength < 10000) throw new Error('Invalid font payload');
      return new Uint8Array(buf);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 日本語静的TTF（Regular / Bold）をキャッシュ取得する。
   * 取得できない環境（オフライン等）では null を返し、Canvasフォールバックへ切り替える。
   */
  async function loadJapaneseFontBytes(onProgress) {
    if (cachedFontsPromise) return cachedFontsPromise;
    cachedFontsPromise = (async () => {
      for (let i = 0; i < FONT_CANDIDATES.length; i++) {
        const cand = FONT_CANDIDATES[i];
        try {
          if (onProgress) onProgress(`日本語フォント (${cand.name}) を準備中...`);
          const [regular, bold] = await Promise.all([
            fetchBinaryWithTimeout(cand.regular, 20000),
            fetchBinaryWithTimeout(cand.bold, 20000),
          ]);
          return { name: cand.name, regular, bold };
        } catch (_) {
          // 次の候補へ
        }
      }
      return null;
    })();
    const result = await cachedFontsPromise;
    if (!result) cachedFontsPromise = null;
    return result;
  }

  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function buildStripEdges() {
    const edges = [];
    const stripCount = V31.W / V31.STRIP_WIDTH; // 2
    for (let i = 0; i < stripCount; i++) {
      const start = i * V31.STRIP_WIDTH + 1;
      const end = (i + 1) * V31.STRIP_WIDTH;
      edges.push({
        start,
        end,
        leftPos: V31.EDGE_POSITIONS[i * 2],
        rightPos: V31.EDGE_POSITIONS[i * 2 + 1],
        side: i === 0 ? '左' : '右',
      });
    }
    return edges;
  }

  function buildPageRanges() {
    const edges = buildStripEdges();
    const pages = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      let cur = e.start;
      while (cur <= e.end) {
        const r1 = Math.min(e.end, cur + V31.ROWS_PER_PAGE - 1);
        pages.push({ r0: cur, r1, side: e.side });
        cur = r1 + 1;
      }
    }
    return pages; // 12ページ（左6 + 右6）
  }

  function coordLabelForX(x, edges, band) {
    const labels = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (x === e.start) labels.push(`(${band},${e.leftPos})`);
      if (x === e.end) labels.push(`(${band},${e.rightPos})`);
    }
    return labels.join(' / ');
  }

  function makeCoordSummary(band, edges) {
    return edges
      .map((e) => `帯${band}(${e.side}): 横${e.start}-${e.end} 左端(${band},${e.leftPos}) 右端(${band},${e.rightPos})`)
      .join(' / ');
  }

  function getImageRowLabels(band) {
    const y0 = (band - 1) * 7;
    const labels = [];
    for (let i = 1; i <= 7; i++) labels.push(String(y0 + i));
    return V31.REVERSE_SEVEN ? labels.reverse() : labels;
  }

  /* ==========================================================================
     1. ライブプレビュー＆オフラインフォールバック用：Canvas 版 v31 ページ描画
     ========================================================================== */

  function renderV31PageToCanvas(cells, palette, band, pageIndex, targetCanvas, scaleFactor) {
    const scale = scaleFactor || 2;
    const pageRanges = buildPageRanges();
    const safePageIdx = Math.max(0, Math.min(pageRanges.length - 1, pageIndex || 0));
    const { r0, r1, side } = pageRanges[safePageIdx];
    const edges = buildStripEdges();
    const rowLabels = getImageRowLabels(band);
    const y0 = (band - 1) * 7;

    const cw = Math.round(V31.PAGE_W * scale);
    const ch = Math.round(V31.PAGE_H * scale);
    const canvas = targetCanvas || document.createElement('canvas');
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.save();
    ctx.scale(scale, scale);

    // 白紙背景
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, V31.PAGE_W, V31.PAGE_H);

    const fontFamily = '"Noto Sans JP", "Hiragino Kaku Gothic ProN", "Meiryo", sans-serif';
    const setFont = (size, bold) => {
      ctx.font = `${bold ? 700 : 400} ${size}px ${fontFamily}`;
    };
    const rgbCss = (rgb) => `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;

    const drawCenterText = (x, y, w, h, text, size, bold, color) => {
      setFont(size, bold);
      ctx.fillStyle = rgbCss(color);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(text), x + w / 2, y + h / 2 + 0.5);
    };

    const drawCell = (x, y, w, h, text, fill, size, bold, color) => {
      const border = luminance(fill[0], fill[1], fill[2]) < 40 ? [255, 255, 255] : [0, 0, 0];
      ctx.fillStyle = rgbCss(fill);
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = rgbCss(border);
      ctx.lineWidth = 0.25;
      ctx.strokeRect(x, y, w, h);
      drawCenterText(x, y, w, h, text, size, bold, color);
    };

    // タイトル
    setFont(14, false);
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`全体装飾モザイクセルデータ ${band}`, V31.LEFT, V31.TITLE_Y + 10);

    // 右上の帯ラベル（オレンジ／水色）
    const rightLabel = `帯${band}(${side})`;
    const labelFill = side === '左' ? V31.LEFT_BADGE_FILL : V31.RIGHT_BADGE_FILL;
    setFont(12, true);
    const sw = ctx.measureText(rightLabel).width;
    const labelW = sw + 20;
    const labelH = 20;
    const labelX = 575 - labelW;
    const labelY = V31.TITLE_Y - 1;
    ctx.fillStyle = rgbCss(labelFill);
    ctx.fillRect(labelX, labelY, labelW, labelH);
    ctx.strokeStyle = 'rgb(80,80,80)';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(labelX, labelY, labelW, labelH);
    drawCenterText(labelX, labelY, labelW, labelH, rightLabel, 12, true, [0, 0, 0]);

    // サマリー行
    setFont(8.5, false);
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(makeCoordSummary(band, edges), V31.LEFT, V31.SUMMARY_Y + 7);

    // ヘッダー2行
    drawCell(V31.LEFT, V31.HDR1_TOP, V31.ROW_NO_W, V31.HDR1_H, '横', V31.GRAY, 8.5, false, [0, 0, 0]);
    drawCell(V31.LEFT + V31.ROW_NO_W, V31.HDR1_TOP, V31.CELL_W * 7, V31.HDR1_H, '縦', V31.GRAY, 8.5, false, [0, 0, 0]);
    drawCell(V31.LEFT, V31.HDR2_TOP, V31.ROW_NO_W, V31.HDR2_H, '番号', V31.GRAY, 9, false, [0, 0, 0]);
    for (let j = 0; j < 7; j++) {
      drawCell(
        V31.LEFT + V31.ROW_NO_W + V31.CELL_W * j,
        V31.HDR2_TOP,
        V31.CELL_W,
        V31.HDR2_H,
        rowLabels[j],
        V31.GRAY,
        9,
        false,
        [0, 0, 0]
      );
    }

    // データ行
    let curTop = V31.TABLE_TOP;
    for (let x = r0; x <= r1; x++) {
      const coord = coordLabelForX(x, edges, band);
      if (coord) {
        setFont(13, true);
        ctx.fillStyle = '#000000';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(coord, V31.COORD_X, curTop + 13.5);
      }
      drawCell(V31.LEFT, curTop, V31.ROW_NO_W, V31.ROW_H, String(x), V31.GRAY, 9, false, [0, 0, 0]);

      const col = x - 1;
      for (let j = 0; j < 7; j++) {
        const row = y0 + (V31.REVERSE_SEVEN ? 6 - j : j);
        const p = palette[cells[row * V31.W + col]] || palette[0];
        const fill = [p.r, p.g, p.b];
        const tc = luminance(p.r, p.g, p.b) < 110 ? [255, 255, 255] : [0, 0, 0];
        drawCell(
          V31.LEFT + V31.ROW_NO_W + V31.CELL_W * j,
          curTop,
          V31.CELL_W,
          V31.ROW_H,
          p.name || p.hex,
          fill,
          9,
          false,
          tc
        );
      }
      curTop += V31.ROW_H;
    }

    // v31 統一黒外枠（ヘッダー＋データ）
    const dataH = (r1 - r0 + 1) * V31.ROW_H;
    const headerH = V31.HDR1_H + V31.HDR2_H;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 0.6;
    ctx.strokeRect(V31.LEFT, V31.HDR1_TOP, V31.TABLE_W, headerH + dataH);
    ctx.strokeRect(V31.LEFT, V31.HDR1_TOP, V31.ROW_NO_W, headerH + dataH);
    ctx.strokeRect(V31.LEFT + V31.ROW_NO_W, V31.HDR1_TOP, V31.CELL_W * 7, headerH + dataH);
    ctx.strokeRect(V31.LEFT, V31.HDR1_TOP, V31.TABLE_W, headerH);
    ctx.beginPath();
    ctx.moveTo(V31.LEFT, V31.HDR2_TOP);
    ctx.lineTo(V31.LEFT + V31.TABLE_W, V31.HDR2_TOP);
    ctx.moveTo(V31.LEFT + V31.ROW_NO_W, V31.HDR1_TOP);
    ctx.lineTo(V31.LEFT + V31.ROW_NO_W, V31.TABLE_TOP + dataH);
    ctx.stroke();

    ctx.restore();
    return { width: cw, height: ch, band, pageIndex: safePageIdx, totalPages: pageRanges.length, side, r0, r1 };
  }

  /* ==========================================================================
     2. ベクター PDF 生成（Form XObject セルスタンプ高速化＋完全v31準拠）
     ========================================================================== */

  function toPdfRgb(PDFLib, rgbArr) {
    return PDFLib.rgb(rgbArr[0] / 255, rgbArr[1] / 255, rgbArr[2] / 255);
  }

  /**
   * パレット色ごとの [67 × 18 pt] ベクターセルテンプレートPDFを1回だけ生成する。
   * 各帯PDFではこれを Form XObject として高速スタンプすることで、
   * 78,750セルすべてがベクター・文字選択可能なまま超高速＆軽量に生成できる。
   */
  async function buildColorCellTemplateBytes(palette, fontBytes, PDFLib, fontkit) {
    const tplDoc = await PDFLib.PDFDocument.create();
    tplDoc.registerFontkit(fontkit);
    const regFont = await tplDoc.embedFont(fontBytes.regular, { subset: true });

    const white = PDFLib.rgb(1, 1, 1);
    const black = PDFLib.rgb(0, 0, 0);

    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const page = tplDoc.addPage([V31.CELL_W, V31.ROW_H]);
      const lum = luminance(p.r, p.g, p.b);
      const fill = PDFLib.rgb(p.r / 255, p.g / 255, p.b / 255);
      const border = lum < 40 ? white : black;
      const textCol = lum < 110 ? white : black;

      page.drawRectangle({
        x: 0,
        y: 0,
        width: V31.CELL_W,
        height: V31.ROW_H,
        color: fill,
        borderColor: border,
        borderWidth: 0.2,
      });

      const label = String(p.name || p.hex);
      let fontSize = 9;
      let tw = regFont.widthOfTextAtSize(label, fontSize);
      if (tw > V31.CELL_W - 6) {
        fontSize = Math.max(6.2, fontSize * ((V31.CELL_W - 6) / tw));
        tw = regFont.widthOfTextAtSize(label, fontSize);
      }
      const tx = (V31.CELL_W - tw) / 2;
      // FPDF の ty = y + h/2 + size*0.34 に合わせた PDF 下原点ベースライン
      const ty = V31.ROW_H / 2 - fontSize * 0.34;
      page.drawText(label, {
        x: tx,
        y: ty,
        size: fontSize,
        font: regFont,
        color: textCol,
      });
    }

    return tplDoc.save({ useObjectStreams: true });
  }

  /**
   * 1帯分（12ページ）のベクターPDF (Uint8Array) を構築する。
   */
  async function buildBandVectorPdf(cells, palette, band, fontBytes, templateBytes, PDFLib, fontkit) {
    const pdfDoc = await PDFLib.PDFDocument.create();
    pdfDoc.setProducer('階段装飾 (v31互換)');
    pdfDoc.registerFontkit(fontkit);

    const regFont = await pdfDoc.embedFont(fontBytes.regular, { subset: true });
    const boldFont = await pdfDoc.embedFont(fontBytes.bold, { subset: true });
    const indices = palette.map((_, idx) => idx);
    const cellStamps = await pdfDoc.embedPdf(templateBytes, indices);

    const black = PDFLib.rgb(0, 0, 0);
    const grayFill = toPdfRgb(PDFLib, V31.GRAY);
    const badgeStroke = PDFLib.rgb(80 / 255, 80 / 255, 80 / 255);
    const leftBadgeFill = toPdfRgb(PDFLib, V31.LEFT_BADGE_FILL);
    const rightBadgeFill = toPdfRgb(PDFLib, V31.RIGHT_BADGE_FILL);

    const edges = buildStripEdges();
    const pageRanges = buildPageRanges();
    const rowLabels = getImageRowLabels(band);
    const summaryText = makeCoordSummary(band, edges);
    const titleText = `全体装飾モザイクセルデータ ${band}`;
    const y0 = (band - 1) * 7;

    // テキスト幅キャッシュ
    const widthCache = new Map();
    const getTextW = (text, size, bold) => {
      const key = `${bold ? 'B' : 'R'}:${size}:${text}`;
      let w = widthCache.get(key);
      if (w === undefined) {
        w = (bold ? boldFont : regFont).widthOfTextAtSize(String(text), size);
        widthCache.set(key, w);
      }
      return w;
    };

    const drawCenterText = (page, x, fpdfY, w, h, text, size, bold, color) => {
      const tw = getTextW(text, size, bold);
      const tx = x + (w - tw) / 2;
      const baseTop = fpdfY + h / 2 + size * 0.34;
      page.drawText(String(text), {
        x: tx,
        y: V31.PAGE_H - baseTop,
        size,
        font: bold ? boldFont : regFont,
        color: color || black,
      });
    };

    const drawGrayCell = (page, x, fpdfY, w, h, text, size) => {
      page.drawRectangle({
        x,
        y: V31.PAGE_H - fpdfY - h,
        width: w,
        height: h,
        color: grayFill,
        borderColor: black,
        borderWidth: 0.2,
      });
      drawCenterText(page, x, fpdfY, w, h, text, size, false, black);
    };

    for (let pi = 0; pi < pageRanges.length; pi++) {
      const { r0, r1, side } = pageRanges[pi];
      const page = pdfDoc.addPage([V31.PAGE_W, V31.PAGE_H]);

      // タイトル
      page.drawText(titleText, {
        x: V31.LEFT,
        y: V31.PAGE_H - (V31.TITLE_Y + 10),
        size: 14,
        font: regFont,
        color: black,
      });

      // 右上 帯ラベル（オレンジ／水色）
      const rightLabel = `帯${band}(${side})`;
      const labelW = getTextW(rightLabel, 12, true) + 20;
      const labelH = 20;
      const labelX = 575 - labelW;
      const labelY = V31.TITLE_Y - 1;
      page.drawRectangle({
        x: labelX,
        y: V31.PAGE_H - labelY - labelH,
        width: labelW,
        height: labelH,
        color: side === '左' ? leftBadgeFill : rightBadgeFill,
        borderColor: badgeStroke,
        borderWidth: 0.9,
      });
      drawCenterText(page, labelX, labelY, labelW, labelH, rightLabel, 12, true, black);

      // サマリー行
      page.drawText(summaryText, {
        x: V31.LEFT,
        y: V31.PAGE_H - (V31.SUMMARY_Y + 7),
        size: 8.5,
        font: regFont,
        color: black,
      });

      // ヘッダー2行
      drawGrayCell(page, V31.LEFT, V31.HDR1_TOP, V31.ROW_NO_W, V31.HDR1_H, '横', 8.5);
      drawGrayCell(page, V31.LEFT + V31.ROW_NO_W, V31.HDR1_TOP, V31.CELL_W * 7, V31.HDR1_H, '縦', 8.5);
      drawGrayCell(page, V31.LEFT, V31.HDR2_TOP, V31.ROW_NO_W, V31.HDR2_H, '番号', 9);
      for (let j = 0; j < 7; j++) {
        drawGrayCell(page, V31.LEFT + V31.ROW_NO_W + V31.CELL_W * j, V31.HDR2_TOP, V31.CELL_W, V31.HDR2_H, rowLabels[j], 9);
      }

      // データ行
      let curTop = V31.TABLE_TOP;
      for (let x = r0; x <= r1; x++) {
        const coord = coordLabelForX(x, edges, band);
        if (coord) {
          page.drawText(coord, {
            x: V31.COORD_X,
            y: V31.PAGE_H - (curTop + 13.5),
            size: 13,
            font: boldFont,
            color: black,
          });
        }

        drawGrayCell(page, V31.LEFT, curTop, V31.ROW_NO_W, V31.ROW_H, String(x), 9);

        const col = x - 1;
        const cellPdfY = V31.PAGE_H - curTop - V31.ROW_H;
        for (let j = 0; j < 7; j++) {
          const row = y0 + (V31.REVERSE_SEVEN ? 6 - j : j);
          const colorIdx = cells[row * V31.W + col];
          const stamp = cellStamps[colorIdx] || cellStamps[0];
          page.drawPage(stamp, {
            x: V31.LEFT + V31.ROW_NO_W + V31.CELL_W * j,
            y: cellPdfY,
          });
        }
        curTop += V31.ROW_H;
      }

      // v31 統一黒外枠（ヘッダー＋データ）
      const dataH = (r1 - r0 + 1) * V31.ROW_H;
      const headerH = V31.HDR1_H + V31.HDR2_H;
      const drawBlackRect = (rx, fpdfTop, rw, rh) => {
        page.drawRectangle({
          x: rx,
          y: V31.PAGE_H - fpdfTop - rh,
          width: rw,
          height: rh,
          borderColor: black,
          borderWidth: 0.55,
        });
      };
      drawBlackRect(V31.LEFT, V31.HDR1_TOP, V31.TABLE_W, headerH + dataH);
      drawBlackRect(V31.LEFT, V31.HDR1_TOP, V31.ROW_NO_W, headerH + dataH);
      drawBlackRect(V31.LEFT + V31.ROW_NO_W, V31.HDR1_TOP, V31.CELL_W * 7, headerH + dataH);
      drawBlackRect(V31.LEFT, V31.HDR1_TOP, V31.TABLE_W, headerH);
      page.drawLine({
        start: { x: V31.LEFT, y: V31.PAGE_H - V31.HDR2_TOP },
        end: { x: V31.LEFT + V31.TABLE_W, y: V31.PAGE_H - V31.HDR2_TOP },
        thickness: 0.55,
        color: black,
      });
      page.drawLine({
        start: { x: V31.LEFT + V31.ROW_NO_W, y: V31.PAGE_H - V31.HDR1_TOP },
        end: { x: V31.LEFT + V31.ROW_NO_W, y: V31.PAGE_H - (V31.TABLE_TOP + dataH) },
        thickness: 0.55,
        color: black,
      });
    }

    return pdfDoc.save({ useObjectStreams: true });
  }

  /**
   * オフライン等のフォールバック用：Canvas 高解像度レンダリングによる 1帯PDF生成。
   */
  async function buildBandRasterFallbackPdf(cells, palette, band, PDFLib) {
    const pdfDoc = await PDFLib.PDFDocument.create();
    pdfDoc.setProducer('階段装飾 (v31互換)');
    const pageRanges = buildPageRanges();
    const tempCanvas = document.createElement('canvas');

    try {
      for (let pi = 0; pi < pageRanges.length; pi++) {
        renderV31PageToCanvas(cells, palette, band, pi, tempCanvas, 2);
        const pngBlob = await new Promise((resolve, reject) => {
          tempCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG変換失敗'))), 'image/png');
        });
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        const embedded = await pdfDoc.embedPng(pngBytes);
        const page = pdfDoc.addPage([V31.PAGE_W, V31.PAGE_H]);
        page.drawImage(embedded, { x: 0, y: 0, width: V31.PAGE_W, height: V31.PAGE_H });
      }
      return pdfDoc.save({ useObjectStreams: true });
    } finally {
      tempCanvas.width = 0;
      tempCanvas.height = 0;
    }
  }

  /**
   * 色別集計CSV文字列（UTF-8 BOM付、create_mosaic_cell_pdfs_v31.py 完全互換）を生成する。
   */
  function buildSummaryCsvBytes(cells, palette) {
    const stats = global.MosaicEngine.computePaletteStats(cells, palette)
      .filter((s) => s.count > 0)
      .sort((a, b) => b.count - a.count);

    const escapeCsv = (val) => {
      const s = String(val);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = ['色名,HEX,R,G,B,マス数,15cm折り紙枚数,15cm100枚冊数'];
    for (let i = 0; i < stats.length; i++) {
      const s = stats[i];
      lines.push(
        [escapeCsv(s.name), s.hex, s.r, s.g, s.b, s.count, s.sheets, s.packs].join(',')
      );
    }
    const text = '\uFEFF' + lines.join('\r\n') + '\r\n';
    return new TextEncoder().encode(text);
  }

  /**
   * colors_template_v31.json 互換の色設定JSONバイト列を生成する。
   */
  function buildColorsJsonBytes(palette) {
    const obj = {};
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      obj[p.hex] = p.name || p.hex;
    }
    return new TextEncoder().encode(JSON.stringify(obj, null, 2) + '\n');
  }

  /**
   * 450×175 ロスレスPNGバイト列を生成する。
   */
  async function buildMosaicPngBytes(cells, palette) {
    const c = global.MosaicEngine.renderMosaicRawCanvas(cells, palette);
    try {
      const blob = await new Promise((resolve, reject) => {
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG生成に失敗しました。'))), 'image/png');
      });
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      c.width = 0;
      c.height = 0;
    }
  }

  /**
   * 指定した 1 帯だけ（12ページ）の PDF を出力する。
   */
  async function exportSingleBandPdf(cells, palette, band, onProgress) {
    const report = typeof onProgress === 'function' ? onProgress : () => {};
    report('PDFライブラリを準備中...');
    const PDFLib = await loadPdfLib();

    let fontBytes = null;
    let fontkit = null;
    try {
      fontkit = await loadFontkit();
      fontBytes = await loadJapaneseFontBytes(report);
    } catch (_) {
      fontBytes = null;
    }

    report(`モザイクセルデータ ${band}.pdf を作成中...`);
    let bytes;
    if (fontBytes && fontkit) {
      const tplBytes = await buildColorCellTemplateBytes(palette, fontBytes, PDFLib, fontkit);
      bytes = await buildBandVectorPdf(cells, palette, band, fontBytes, tplBytes, PDFLib, fontkit);
    } else {
      bytes = await buildBandRasterFallbackPdf(cells, palette, band, PDFLib);
    }

    return {
      blob: new Blob([bytes], { type: 'application/pdf' }),
      filename: `モザイクセルデータ ${band}.pdf`,
      mime: 'application/pdf',
      isVector: Boolean(fontBytes && fontkit),
    };
  }

  /**
   * 全25帯PDF（モザイクセルデータ 1.pdf〜25.pdf）＋色別集計.csv＋450×175 PNG＋色設定JSONを
   * 1つのZIPファイルへまとめて出力する。
   */
  async function exportAllBandsZip(cells, palette, onProgress) {
    const report = typeof onProgress === 'function' ? onProgress : () => {};
    report('PDF・ZIPライブラリを準備中...');
    const [PDFLib, JSZip] = await Promise.all([loadPdfLib(), loadJSZip()]);

    let fontBytes = null;
    let fontkit = null;
    try {
      fontkit = await loadFontkit();
      fontBytes = await loadJapaneseFontBytes(report);
    } catch (_) {
      fontBytes = null;
    }

    let templateBytes = null;
    if (fontBytes && fontkit) {
      report('色セルのベクターテンプレートを作成中...');
      templateBytes = await buildColorCellTemplateBytes(palette, fontBytes, PDFLib, fontkit);
    }

    const zip = new JSZip();
    for (let band = 1; band <= 25; band++) {
      report(`PDFを作成中 (${band} / 25): モザイクセルデータ ${band}.pdf`);
      // UIの進捗描画を更新させるため1フレーム譲る
      await new Promise((r) => setTimeout(r, 0));
      const pdfBytes =
        fontBytes && fontkit && templateBytes
          ? await buildBandVectorPdf(cells, palette, band, fontBytes, templateBytes, PDFLib, fontkit)
          : await buildBandRasterFallbackPdf(cells, palette, band, PDFLib);
      zip.file(`モザイクセルデータ ${band}.pdf`, pdfBytes);
    }

    report('色別集計CSV・モザイクPNGを作成中...');
    zip.file('色別集計.csv', buildSummaryCsvBytes(cells, palette));
    zip.file('mosaic_450x175.png', await buildMosaicPngBytes(cells, palette));
    zip.file('colors_v31.json', buildColorsJsonBytes(palette));

    report('ZIPファイルをまとめています...');
    const zipBlob = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 5 },
    });

    return {
      blob: zipBlob,
      filename: 'モザイクセルデータ.zip',
      mime: 'application/zip',
      isVector: Boolean(fontBytes && fontkit),
    };
  }

  global.MosaicPdf = {
    V31,
    buildStripEdges,
    buildPageRanges,
    coordLabelForX,
    makeCoordSummary,
    getImageRowLabels,
    renderV31PageToCanvas,
    buildSummaryCsvBytes,
    buildColorsJsonBytes,
    buildMosaicPngBytes,
    exportSingleBandPdf,
    exportAllBandsZip,
  };
})(window);
