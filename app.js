/**
 * app.js
 * 階段装飾 UI制御・比率18:7イラスト読込・自動色分け・1マス単位ペン手直し編集・
 * ライブPDFプレビュー・v31互換PDF/CSV/ZIP＆PNG書き出し。
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'mosaic-web:settings:v1';
  const THEME_STORAGE_KEY = 'mosaic-web:theme:v1';
  const HEIC_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/heic-to@1/dist/iife/heic-to.js';
  const MAX_HISTORY = 60;

  let heicLoaderPromise = null;

  const DEFAULT_SETTINGS = {
    colorCount: '10',
    gridVis: 'auto',     // 'auto' | 'on' | 'off'
    showBandGuides: false,
    ghostOpacity: 0,     // 0..70 (%)
    singleBand: '1',
  };

  const state = {
    // 元画像
    origSource: null,
    origWidth: 0,
    origHeight: 0,
    fileName: '',
    fileFormat: '',

    // モザイクデータ（450×175）
    cells: null,          // Uint8Array(78750)
    palette: [],          // [{hex, r, g, b, name}]
    rawCanvas: document.createElement('canvas'), // 450×175 生モザイク
    activeColorIdx: 0,
    hasManualEdits: false,

    // 編集ツール＆履歴
    viewMode: 'edit',     // 'edit' | 'pdf'
    tool: 'pan',          // 'pan' | 'pen'
    undoStack: [],        // Array<Array<[idx, prev, next]>>
    redoStack: [],
    isComparing: false,
    spaceHeld: false,

    // PDFプレビュー状態
    pdfBand: 1,           // 1..25
    pdfPageIdx: 0,        // 0..11

    // ズーム・パン
    zoomMode: 'fit',
    zoomScale: 1,
    needsRecenter: true,
    isPanning: false,
    panStartX: 0,
    panStartY: 0,
    panStartScrollLeft: 0,
    panStartScrollTop: 0,

    // 描画ストローク
    isPainting: false,
    paintLastX: -1,
    paintLastY: -1,
    paintDiff: null,
    paintRaf: 0,

    // 隠れ白鷺ランダム位置
    egretRandX: 0.5,
    egretRandY: 0.5,

    isBusy: false,
  };

  const el = {
    topbar: document.getElementById('topbar'),
    btnTopbarSample: document.getElementById('btn-topbar-sample'),
    topbarViewTabs: document.getElementById('topbar-view-tabs'),
    viewModeBtns: Array.from(document.querySelectorAll('[data-view-mode]')),
    btnTheme: document.getElementById('btn-theme'),

    fileInput: document.getElementById('file-input'),
    jsonInput: document.getElementById('json-input'),
    inspectorScroll: document.querySelector('.inspector-scroll'),

    inputColorCount: document.getElementById('input-color-count'),
    btnReconvert: document.getElementById('btn-reconvert'),

    paletteCount: document.getElementById('palette-count'),
    paletteList: document.getElementById('palette-list'),

    btnDetailToggle: document.getElementById('btn-detail-toggle'),
    detailBody: document.getElementById('detail-body'),
    gridVisBtns: Array.from(document.querySelectorAll('[data-grid-vis]')),
    btnToggleBands: document.getElementById('btn-toggle-bands'),
    bandsStateLabel: document.getElementById('bands-state-label'),
    inputGhostOpacity: document.getElementById('input-ghost-opacity'),
    ghostOpacityVal: document.getElementById('ghost-opacity-val'),
    inputSingleBand: document.getElementById('input-single-band'),
    btnExportSingleBand: document.getElementById('btn-export-single-band'),
    btnSavePng: document.getElementById('btn-save-png'),
    btnLoadJson: document.getElementById('btn-load-json'),

    errorNotice: document.getElementById('error-notice'),
    btnDownload: document.getElementById('btn-download'),
    btnDownloadLabel: document.getElementById('btn-download-label'),

    stageViewport: document.getElementById('stage-viewport'),
    stageFileGroup: document.getElementById('stage-file-group'),
    fileName: document.getElementById('file-name'),
    fileMeta: document.getElementById('file-meta'),
    btnFileChange: document.getElementById('btn-file-change'),
    btnFileClear: document.getElementById('btn-file-clear'),
    btnGhostQuick: document.getElementById('btn-ghost-quick'),
    btnCompare: document.getElementById('btn-compare'),
    btnPdfDownloadBand: document.getElementById('btn-pdf-download-band'),

    emptyState: document.getElementById('empty-state'),
    emptyDropzone: document.getElementById('empty-dropzone'),
    loadingOverlay: document.getElementById('loading-overlay'),
    loadingLabel: document.getElementById('loading-label'),
    stageEgretHidden: document.getElementById('stage-egret-hidden'),
    canvasStage: document.getElementById('canvas-stage'),
    canvasScrollInner: document.getElementById('canvas-scroll-inner'),
    previewCanvas: document.getElementById('preview-canvas'),

    cursorHud: document.getElementById('cursor-hud'),
    editorDock: document.getElementById('editor-dock'),
    dockActiveSwatch: document.getElementById('dock-active-swatch'),
    toolBtns: Array.from(document.querySelectorAll('[data-tool]')),
    btnUndo: document.getElementById('btn-undo'),
    btnRedo: document.getElementById('btn-redo'),

    pdfPreviewDock: document.getElementById('pdf-preview-dock'),
    pdfBandPrev: document.getElementById('pdf-band-prev'),
    pdfBandLabel: document.getElementById('pdf-band-label'),
    pdfBandNext: document.getElementById('pdf-band-next'),
    pdfPagePrev: document.getElementById('pdf-page-prev'),
    pdfPageLabel: document.getElementById('pdf-page-label'),
    pdfPageNext: document.getElementById('pdf-page-next'),

    zoomToolbar: document.getElementById('zoom-toolbar'),
    zoomFit: document.getElementById('zoom-fit'),
    toast: document.getElementById('toast'),
  };

  let settings = loadSettings();

  const stageCache = {
    fitScale: 1,
    restLeft: 0,
    restTop: 0,
    padX: 0,
    padY: 0,
    dispW: 0,
    dispH: 0,
    cellPx: 4,
    lastShowFit: null,
    scrollRafId: 0,
  };

  /* ========================================================================
     設定・テーマ永続化
     ======================================================================== */

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  let saveTimer = null;
  function saveSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (_) {}
    }, 200);
  }

  function getCurrentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  let themeAnimTimer = null;
  function applyTheme(theme, animate) {
    const next = theme === 'dark' ? 'dark' : 'light';
    const prev = getCurrentTheme();
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch (_) {}

    if (el.btnTheme) {
      el.btnTheme.setAttribute('aria-label', next === 'dark' ? 'ライトモードへ切替' : 'ダークモードへ切替');
      clearTimeout(themeAnimTimer);
      el.btnTheme.classList.remove('is-orbit-to-light', 'is-orbit-to-dark');
      if (animate && prev !== next) {
        void el.btnTheme.offsetWidth;
        el.btnTheme.classList.add(next === 'light' ? 'is-orbit-to-light' : 'is-orbit-to-dark');
        themeAnimTimer = setTimeout(() => {
          el.btnTheme.classList.remove('is-orbit-to-light', 'is-orbit-to-dark');
        }, 560);
      }
    }
  }

  /* ========================================================================
     UI ヘルパー
     ======================================================================== */

  let toastTimer = null;
  function showToast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), 2400);
  }

  function setError(msg, isWarn) {
    if (!el.errorNotice) return;
    el.errorNotice.textContent = msg || '';
    el.errorNotice.classList.toggle('is-hidden', !msg);
    el.errorNotice.classList.toggle('alert-warn', Boolean(msg && isWarn));
    el.errorNotice.classList.toggle('alert-error', Boolean(msg && !isWarn));
  }

  function setLoading(active, label) {
    if (!el.loadingOverlay) return;
    if (active) {
      el.loadingLabel.textContent = label || '処理中...';
      el.loadingOverlay.classList.remove('is-hidden');
    } else {
      el.loadingOverlay.classList.add('is-hidden');
    }
  }

  function isMobileLayout() {
    return window.innerWidth <= 860;
  }

  function isEditableInput(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function hasMosaic() {
    return Boolean(state.cells && state.palette.length > 0);
  }

  /* ========================================================================
     画像デコード＆モザイク変換
     ======================================================================== */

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

  function loadHeicConverter() {
    if (window.HeicTo) return Promise.resolve(window.HeicTo);
    if (!heicLoaderPromise) {
      heicLoaderPromise = loadScriptOnce(HEIC_SCRIPT_URL).then(() => window.HeicTo);
    }
    return heicLoaderPromise;
  }

  function decodeWithImageElement(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('画像を読み込めませんでした。'));
      };
      img.src = url;
    });
  }

  function detectFormatLabel(file) {
    const n = String(file.name || '').toLowerCase();
    const t = String(file.type || '').toLowerCase();
    if (t === 'image/png' || n.endsWith('.png')) return 'PNG';
    if (t === 'image/jpeg' || n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'JPG';
    if (t === 'image/svg+xml' || n.endsWith('.svg')) return 'SVG';
    if (t === 'image/webp' || n.endsWith('.webp')) return 'WebP';
    if (/\.heic$|\.heif$/i.test(n) || /image\/hei[cf]/i.test(t)) return 'HEIC';
    return 'IMG';
  }

  function releaseOrigSource() {
    if (state.origSource && typeof state.origSource.close === 'function') {
      try { state.origSource.close(); } catch (_) {}
    }
    if (state.origSource instanceof HTMLCanvasElement) {
      state.origSource.width = 0;
      state.origSource.height = 0;
    }
    state.origSource = null;
  }

  async function handleIncomingFile(file) {
    if (!file) return;
    const isImg =
      (file.type && file.type.startsWith('image/')) ||
      /\.(png|jpe?g|webp|gif|bmp|avif|svg|heic|heif)$/i.test(file.name || '');
    if (!isImg) {
      setError('PNG / JPG / SVG などの画像ファイルを選択してください。');
      return;
    }

    setError(null);
    setLoading(true, '画像を読み込み・色分け中...');
    await new Promise((r) => setTimeout(r, 16));

    try {
      const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '');
      const isHeic = /\.heic$|\.heif$/i.test(file.name || '') || /image\/hei[cf]/i.test(file.type || '');
      let src = null;
      let w = 0;
      let h = 0;

      try {
        if (!isSvg && typeof createImageBitmap === 'function') {
          try {
            const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
            src = bmp;
            w = bmp.width;
            h = bmp.height;
          } catch (_) {
            const img = await decodeWithImageElement(file);
            src = img;
            w = img.naturalWidth || img.width;
            h = img.naturalHeight || img.height;
          }
        } else {
          const img = await decodeWithImageElement(file);
          src = img;
          w = img.naturalWidth || img.width;
          h = img.naturalHeight || img.height;
        }
      } catch (err) {
        if (!isHeic) throw err;
        const HeicTo = await loadHeicConverter();
        const pngBlob = await HeicTo({ blob: file, type: 'image/png', quality: 0.96 });
        const img = await decodeWithImageElement(pngBlob);
        src = img;
        w = img.naturalWidth || img.width;
        h = img.naturalHeight || img.height;
      }

      if (!w || !h) throw new Error('画像のサイズを取得できませんでした。');

      releaseOrigSource();
      state.origSource = src;
      state.origWidth = w;
      state.origHeight = h;
      state.fileName = file.name || 'image.png';
      state.fileFormat = detectFormatLabel(file);
      state.viewMode = 'edit';
      state.pdfBand = 1;
      state.pdfPageIdx = 0;

      runMosaicConversion(false);

      const expectedRatio = MosaicEngine.GRID_W / MosaicEngine.GRID_H; // 18 / 7
      const actualRatio = w / h;
      if (Math.abs(actualRatio - expectedRatio) / expectedRatio > 0.02) {
        setError(
          `比率 18:7 の画像にのみ対応しています（読み込み画像: ${w} × ${h} px）。比率が異なるため中央を 18:7 で切り抜いて表示しています。`,
          true
        );
      }
    } catch (err) {
      setError(err.message || '画像の読み込みに失敗しました。');
    } finally {
      setLoading(false);
    }
  }

  async function loadSampleIllustration() {
    setError(null);
    setLoading(true, 'サンプル画像を変換中...');
    await new Promise((r) => setTimeout(r, 16));
    try {
      const sample = MosaicEngine.createSampleIllustrationCanvas();
      releaseOrigSource();
      state.origSource = sample.canvas;
      state.origWidth = sample.width;
      state.origHeight = sample.height;
      state.fileName = 'sample.png';
      state.fileFormat = 'PNG';
      state.viewMode = 'edit';
      state.pdfBand = 1;
      state.pdfPageIdx = 0;

      runMosaicConversion(true);
      showToast('サンプル画像を450×175モザイクへ変換しました');
    } finally {
      setLoading(false);
    }
  }

  function runMosaicConversion(forceRequantize) {
    if (!state.origSource) return;
    const res = MosaicEngine.convertImageToMosaic(state.origSource, state.origWidth, state.origHeight, {
      colorCount: Number(settings.colorCount) || 10,
      fitMode: 'crop',
      forceRequantize: Boolean(forceRequantize),
    });

    state.cells = res.cells;
    state.palette = res.palette;
    state.activeColorIdx = 0;
    state.undoStack = [];
    state.redoStack = [];
    state.hasManualEdits = false;
    rollHiddenEgretPosition();
    resetViewToFit();

    MosaicEngine.renderMosaicRawCanvas(state.cells, state.palette, state.rawCanvas);
    rebuildPaletteUi();
    updateAllUi();
    renderStageCanvas();

    if (res.isExactInput) {
      showToast('450×175 モザイクPNGをそのまま読み込みました');
    }
  }

  function clearWorkspace() {
    releaseOrigSource();
    state.origWidth = 0;
    state.origHeight = 0;
    state.fileName = '';
    state.fileFormat = '';
    state.cells = null;
    state.palette = [];
    state.undoStack = [];
    state.redoStack = [];
    state.hasManualEdits = false;
    state.isComparing = false;
    state.viewMode = 'edit';
    resetViewToFit();

    el.canvasStage.classList.add('is-hidden');
    el.emptyState.classList.remove('is-hidden');
    el.previewCanvas.width = 0;
    el.previewCanvas.height = 0;
    el.previewCanvas.style.width = '';
    el.previewCanvas.style.height = '';
    el.cursorHud.classList.add('is-hidden');
    el.zoomToolbar.classList.remove('is-visible');
    el.zoomToolbar.setAttribute('aria-hidden', 'true');
    el.zoomFit.tabIndex = -1;
    stageCache.dispW = 0;
    stageCache.dispH = 0;
    stageCache.lastShowFit = null;

    setError(null);
    rebuildPaletteUi();
    updateAllUi();
    syncStageEgrets();
  }

  /* ========================================================================
     履歴（Undo / Redo）＆ 手直し編集
     ======================================================================== */

  function pushDiffHistory(diffMap) {
    if (!diffMap || diffMap.size === 0) return;
    const entries = [];
    diffMap.forEach((prevVal, idx) => {
      const nextVal = state.cells[idx];
      if (prevVal !== nextVal) entries.push([idx, prevVal, nextVal]);
    });
    if (!entries.length) return;

    state.undoStack.push(entries);
    if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
    state.redoStack = [];
    state.hasManualEdits = true;
    updateHistoryButtons();
    updatePaletteStatsInPlace();
  }

  function applyHistoryEntries(entries, useNext) {
    if (!state.cells || !entries || !entries.length) return;
    for (let i = 0; i < entries.length; i++) {
      const [idx, prevVal, nextVal] = entries[i];
      state.cells[idx] = useNext ? nextVal : prevVal;
    }
    MosaicEngine.renderMosaicRawCanvas(state.cells, state.palette, state.rawCanvas);
    renderStageCanvas();
    updatePaletteStatsInPlace();
    updateHistoryButtons();
  }

  function performUndo() {
    if (!state.undoStack.length) return;
    const entries = state.undoStack.pop();
    state.redoStack.push(entries);
    applyHistoryEntries(entries, false);
  }

  function performRedo() {
    if (!state.redoStack.length) return;
    const entries = state.redoStack.pop();
    state.undoStack.push(entries);
    applyHistoryEntries(entries, true);
  }

  function updateRawCanvasPixelsFromDiff(diffMap) {
    const ctx = state.rawCanvas.getContext('2d', { alpha: false });
    const col = state.palette[state.activeColorIdx];
    if (!col) return;
    ctx.fillStyle = col.hex;
    diffMap.forEach((_, idx) => {
      const x = idx % MosaicEngine.GRID_W;
      const y = (idx - x) / MosaicEngine.GRID_W;
      ctx.fillRect(x, y, 1, 1);
    });
  }

  /* ========================================================================
     パレットUI（構築・インプレース統計更新）
     ======================================================================== */

  function rebuildPaletteUi() {
    el.paletteList.innerHTML = '';
    if (!hasMosaic()) {
      el.paletteCount.textContent = '0';
      const empty = document.createElement('div');
      empty.className = 'palette-empty';
      empty.textContent = '画像を読み込むと抽出された色が表示されます';
      el.paletteList.appendChild(empty);
      updateActiveColorHighlight();
      return;
    }

    const pal = state.palette;
    el.paletteCount.textContent = String(pal.length);
    const stats = MosaicEngine.computePaletteStats(state.cells, state.palette);

    pal.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = 'pal-row' + (idx === state.activeColorIdx ? ' is-active' : '');
      row.dataset.colorIdx = String(idx);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(idx === state.activeColorIdx));

      const swatchWrap = document.createElement('label');
      swatchWrap.className = 'pal-swatch-wrap';
      swatchWrap.style.backgroundColor = p.hex;
      swatchWrap.title = `${p.hex}（クリックで色を変更）`;

      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.className = 'pal-color-input';
      colorInput.value = p.hex.toLowerCase();
      colorInput.dataset.colorEditIdx = String(idx);
      swatchWrap.appendChild(colorInput);

      const nameCell = document.createElement('div');
      nameCell.className = 'pal-name-cell';
      const nameText = document.createElement('span');
      nameText.className = 'pal-name-text';
      nameText.textContent = p.name;
      nameCell.appendChild(nameText);

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'pal-rename-btn';
      renameBtn.dataset.renameIdx = String(idx);
      renameBtn.title = '色名を変更';
      renameBtn.setAttribute('aria-label', `${p.name} の色名を変更`);
      renameBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M12 20h9"/>' +
        '<path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>' +
        '</svg>';

      const statWrap = document.createElement('div');
      statWrap.className = 'pal-stat';
      const cellsSpan = document.createElement('span');
      cellsSpan.className = 'pal-stat-cells';

      const st = stats[idx];
      cellsSpan.textContent = `${st.count.toLocaleString()}マス`;

      statWrap.appendChild(cellsSpan);

      row.appendChild(renameBtn);
      row.appendChild(swatchWrap);
      row.appendChild(nameCell);
      row.appendChild(statWrap);
      el.paletteList.appendChild(row);
    });

    updateActiveColorHighlight();
  }

  function startInlineColorRename(idx, row) {
    const p = state.palette[idx];
    if (!p || !row) return;
    const nameCell = row.querySelector('.pal-name-cell');
    if (!nameCell || nameCell.querySelector('.pal-name-input')) return;

    const origName = p.name;
    nameCell.innerHTML = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pal-name-input';
    input.value = origName;
    input.setAttribute('aria-label', `色${idx + 1}の名前を編集`);
    input.setAttribute('enterkeyhint', 'done');
    nameCell.appendChild(input);

    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;
      const trimmed = input.value.trim();
      if (commit && trimmed) {
        p.name = trimmed;
      } else {
        p.name = origName;
      }
      nameCell.innerHTML = '';
      const span = document.createElement('span');
      span.className = 'pal-name-text';
      span.textContent = p.name;
      nameCell.appendChild(span);
      const rBtn = row.querySelector('.pal-rename-btn');
      if (rBtn) rBtn.setAttribute('aria-label', `${p.name} の色名を変更`);
      updateActiveColorHighlight();
      if (state.viewMode === 'pdf') renderStageCanvas();
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));

    input.focus();
    input.select();
  }

  function updatePaletteStatsInPlace() {
    if (!hasMosaic()) return;
    const stats = MosaicEngine.computePaletteStats(state.cells, state.palette);
    const rows = el.paletteList.querySelectorAll('.pal-row');
    rows.forEach((row, idx) => {
      const st = stats[idx];
      if (!st) return;
      const cEl = row.querySelector('.pal-stat-cells');
      if (cEl) cEl.textContent = `${st.count.toLocaleString()}マス`;
    });
  }

  function updateActiveColorHighlight() {
    const active = state.palette[state.activeColorIdx];
    if (el.dockActiveSwatch) {
      el.dockActiveSwatch.style.backgroundColor = active ? active.hex : '#ffffff';
      el.dockActiveSwatch.title = active ? `選択中：${active.name} (${active.hex})` : '';
    }
    el.paletteList.querySelectorAll('.pal-row').forEach((row) => {
      const idx = Number(row.dataset.colorIdx);
      const isAct = hasMosaic() && idx === state.activeColorIdx;
      row.classList.toggle('is-active', isAct);
      row.setAttribute('aria-selected', String(isAct));
    });
  }

  /* ========================================================================
     ステージ描画・ズーム・パン
     ======================================================================== */

  function shouldShowCellGrid() {
    if (settings.gridVis === 'on') return true;
    if (settings.gridVis === 'off') return false;
    // 自動：1マスが画面上で約8px以上になったらマス目を表示
    const curDisplayCellPx = stageCache.dispW > 0 ? stageCache.dispW / MosaicEngine.GRID_W : 0;
    return curDisplayCellPx >= 8;
  }

  function renderStageCanvas() {
    if (!hasMosaic()) return;
    el.emptyState.classList.add('is-hidden');
    el.canvasStage.classList.remove('is-hidden');

    if (state.viewMode === 'pdf') {
      el.previewCanvas.classList.add('is-pdf-view');
      const info = MosaicPdf.renderV31PageToCanvas(
        state.cells,
        state.palette,
        state.pdfBand,
        state.pdfPageIdx,
        el.previewCanvas,
        isMobileLayout() ? 1.5 : 2
      );
      el.pdfBandLabel.textContent = `${info.band} / 25`;
      el.pdfPageLabel.textContent = `${info.pageIndex + 1} / ${info.totalPages} (${info.side})`;
      el.pdfBandPrev.disabled = info.band <= 1;
      el.pdfBandNext.disabled = info.band >= 25;
      el.pdfPagePrev.disabled = info.pageIndex <= 0;
      el.pdfPageNext.disabled = info.pageIndex >= info.totalPages - 1;
      applyCanvasTransform();
      syncStageEgrets();
      return;
    }

    el.previewCanvas.classList.remove('is-pdf-view');
    const showGrid = shouldShowCellGrid();
    const cellPx = showGrid ? 6 : 4;
    const prevW = el.previewCanvas.width;
    const meta = MosaicEngine.renderMosaicPreview(
      state.rawCanvas,
      state.origSource,
      state.origWidth,
      state.origHeight,
      {
        cellPx,
        showOriginalOnly: state.isComparing,
        ghostOpacity: (Number(settings.ghostOpacity) || 0) / 100,
        fitMode: 'crop',
        showCellGrid: showGrid,
        showBandGuides: Boolean(settings.showBandGuides),
      },
      el.previewCanvas
    );

    // 解像度倍率が変わったときも表示サイズを維持する
    if (prevW > 0 && prevW !== meta.width && state.zoomMode === 'manual') {
      state.zoomScale = (state.zoomScale * prevW) / meta.width;
    }
    stageCache.cellPx = meta.cellPx;
    applyCanvasTransform();
    syncStageEgrets();
  }

  function resetViewToFit() {
    state.zoomMode = 'fit';
    state.zoomScale = 1;
    state.needsRecenter = true;
  }

  function computeFitScale(sw, sh) {
    const cw = el.previewCanvas.width;
    const ch = el.previewCanvas.height;
    if (!cw || !ch) return 1;
    const stageW = sw || el.canvasStage.clientWidth || 640;
    const stageH = sh || el.canvasStage.clientHeight || 480;
    const padX = isMobileLayout() ? 16 : 36;
    const padTop = isMobileLayout() ? 46 : 54;
    const padBottom = isMobileLayout() ? 52 : 66;
    const availW = Math.max(80, stageW - padX * 2);
    const availH = Math.max(80, stageH - padTop - padBottom);
    return Math.min(availW / cw, availH / ch);
  }

  function applyCanvasTransform(anchorClientX, anchorClientY) {
    const cw = el.previewCanvas.width;
    const ch = el.previewCanvas.height;
    if (!cw || !ch) return;

    const initialW = el.canvasStage.clientWidth;
    const initialH = el.canvasStage.clientHeight;
    if (!initialW || !initialH) return;

    const fitScale = computeFitScale(initialW, initialH);
    if (state.zoomMode === 'fit') state.zoomScale = fitScale;

    const prevDispW = stageCache.dispW;
    const prevDispH = stageCache.dispH;
    const hasAnchor =
      typeof anchorClientX === 'number' &&
      typeof anchorClientY === 'number' &&
      !state.needsRecenter &&
      prevDispW > 0 &&
      prevDispH > 0;

    let ratioX = 0.5;
    let ratioY = 0.5;
    let anchorInStageX = initialW / 2;
    let anchorInStageY = initialH / 2;

    if (hasAnchor) {
      const stageRect = el.canvasStage.getBoundingClientRect();
      anchorInStageX = anchorClientX - stageRect.left;
      anchorInStageY = anchorClientY - stageRect.top;
      ratioX = (el.canvasStage.scrollLeft + anchorInStageX - stageCache.padX) / prevDispW;
      ratioY = (el.canvasStage.scrollTop + anchorInStageY - stageCache.padY) / prevDispH;
    }

    const displayW = Math.max(1, Math.round(cw * state.zoomScale));
    const displayH = Math.max(1, Math.round(ch * state.zoomScale));

    const padX = Math.max(isMobileLayout() ? 16 : 28, Math.round(initialW * 0.45));
    const padTopBase = Math.max(isMobileLayout() ? 46 : 56, Math.round(initialH * 0.45));
    const padBottomBase = Math.max(isMobileLayout() ? 52 : 68, Math.round(initialH * 0.45) + (isMobileLayout() ? 6 : 12));

    el.canvasScrollInner.style.padding = `${padTopBase}px ${padX}px ${padBottomBase}px ${padX}px`;
    el.previewCanvas.style.width = `${displayW}px`;
    el.previewCanvas.style.height = `${displayH}px`;

    // スクロールバー反映後の実寸法から正確な中央スクロール位置を算出
    const curW = el.canvasStage.clientWidth || initialW;
    const curH = el.canvasStage.clientHeight || initialH;
    const maxScrollX = Math.max(0, el.canvasStage.scrollWidth - curW);
    const maxScrollY = Math.max(0, el.canvasStage.scrollHeight - curH);
    const restLeft = Math.round(maxScrollX / 2);
    const restTop = Math.round(maxScrollY / 2);

    stageCache.fitScale = fitScale;
    stageCache.restLeft = restLeft;
    stageCache.restTop = restTop;
    stageCache.padX = padX;
    stageCache.padY = padTopBase;
    stageCache.dispW = displayW;
    stageCache.dispH = displayH;

    if (state.needsRecenter) {
      el.canvasStage.scrollLeft = restLeft;
      el.canvasStage.scrollTop = restTop;
      state.needsRecenter = false;
    } else if (hasAnchor) {
      el.canvasStage.scrollLeft = Math.max(0, Math.min(maxScrollX, padX + ratioX * displayW - anchorInStageX));
      el.canvasStage.scrollTop = Math.max(0, Math.min(maxScrollY, padTopBase + ratioY * displayH - anchorInStageY));
    }

    positionHiddenEgret(curW, curH, fitScale);
    updateFitButtonVisibility();
  }

  function setManualZoom(nextScale, anchorX, anchorY) {
    const fitScale = stageCache.dispW > 0 ? stageCache.fitScale : computeFitScale();
    const maxScale = state.viewMode === 'edit' ? (24 * MosaicEngine.GRID_W) / Math.max(1, el.previewCanvas.width) : 5;
    const clamped = Math.max(fitScale * 0.5, Math.min(maxScale, nextScale));

    if (Math.abs(clamped - fitScale) <= fitScale * 0.015) {
      resetViewToFit();
      applyCanvasTransform();
      if (state.viewMode === 'edit' && settings.gridVis === 'auto') renderStageCanvas();
      return;
    }

    const prevGrid = shouldShowCellGrid();
    state.zoomMode = 'manual';
    state.zoomScale = clamped;
    applyCanvasTransform(anchorX, anchorY);
    const nextGrid = shouldShowCellGrid();
    if (state.viewMode === 'edit' && settings.gridVis === 'auto' && prevGrid !== nextGrid) {
      renderStageCanvas();
    }
  }

  function updateFitButtonVisibility() {
    if (!hasMosaic()) return;
    const isFitScale = state.zoomMode === 'fit' || Math.abs(state.zoomScale - stageCache.fitScale) <= stageCache.fitScale * 0.02;
    const nearCenter =
      Math.abs(el.canvasStage.scrollLeft - stageCache.restLeft) <= 10 &&
      Math.abs(el.canvasStage.scrollTop - stageCache.restTop) <= 10;
    const show = !(isFitScale && nearCenter);
    if (stageCache.lastShowFit !== show) {
      stageCache.lastShowFit = show;
      el.zoomToolbar.classList.toggle('is-visible', show);
      el.zoomToolbar.setAttribute('aria-hidden', String(!show));
      el.zoomFit.tabIndex = show ? 0 : -1;
    }
  }

  function clientPointToGridCell(clientX, clientY) {
    if (!hasMosaic() || state.viewMode !== 'edit') return null;
    const rect = el.previewCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) {
      return null;
    }
    const gx = Math.floor(((clientX - rect.left) / rect.width) * MosaicEngine.GRID_W);
    const gy = Math.floor(((clientY - rect.top) / rect.height) * MosaicEngine.GRID_H);
    if (gx < 0 || gx >= MosaicEngine.GRID_W || gy < 0 || gy >= MosaicEngine.GRID_H) return null;
    return { x: gx, y: gy };
  }

  /* ========================================================================
     UI 同期
     ======================================================================== */

  function syncUiFromSettings() {
    el.inputColorCount.value = settings.colorCount;

    el.gridVisBtns.forEach((b) => {
      const act = b.dataset.gridVis === settings.gridVis;
      b.classList.toggle('is-active', act);
      b.setAttribute('aria-selected', String(act));
    });

    const bandsOn = Boolean(settings.showBandGuides);
    el.btnToggleBands.setAttribute('aria-checked', String(bandsOn));
    el.bandsStateLabel.textContent = bandsOn ? 'オン' : 'オフ';
    el.bandsStateLabel.classList.toggle('is-on', bandsOn);

    const ghost = Number(settings.ghostOpacity) || 0;
    el.inputGhostOpacity.value = String(ghost);
    el.ghostOpacityVal.textContent = `${ghost}%`;
    el.btnGhostQuick.setAttribute('aria-pressed', String(ghost > 0));

    el.inputSingleBand.value = settings.singleBand;
  }

  function updateHistoryButtons() {
    el.btnUndo.disabled = !hasMosaic() || state.undoStack.length === 0;
    el.btnRedo.disabled = !hasMosaic() || state.redoStack.length === 0;
  }

  function updateToolUi() {
    const effTool = state.spaceHeld ? 'pan' : state.tool;
    el.toolBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.tool === state.tool));

    el.canvasStage.classList.remove('tool-pan', 'tool-pen');
    if (state.viewMode === 'pdf') {
      el.canvasStage.classList.add('tool-pan');
    } else {
      el.canvasStage.classList.add(`tool-${effTool}`);
    }
  }

  function updateAllUi() {
    syncUiFromSettings();
    const loaded = hasMosaic();
    const isEdit = loaded && state.viewMode === 'edit';
    const isPdf = loaded && state.viewMode === 'pdf';

    el.topbar.classList.toggle('has-file', loaded);
    el.btnTopbarSample.classList.toggle('is-hidden', loaded);
    el.topbarViewTabs.classList.toggle('is-hidden', !loaded);
    el.viewModeBtns.forEach((b) => {
      const act = b.dataset.viewMode === state.viewMode;
      b.classList.toggle('is-active', act);
      b.setAttribute('aria-selected', String(act));
    });

    el.stageFileGroup.classList.toggle('is-hidden', !loaded);
    if (loaded) {
      el.fileName.textContent = state.fileName;
      el.fileMeta.textContent = `${state.fileFormat}  ${state.origWidth} × ${state.origHeight} px`;
    }

    el.btnGhostQuick.classList.toggle('is-hidden', !isEdit);
    el.btnCompare.classList.toggle('is-hidden', !isEdit);
    el.btnPdfDownloadBand.classList.toggle('is-hidden', !isPdf);
    el.editorDock.classList.toggle('is-hidden', !isEdit);
    el.pdfPreviewDock.classList.toggle('is-hidden', !isPdf);
    if (!isEdit) el.cursorHud.classList.add('is-hidden');

    el.btnReconvert.disabled = !loaded;
    el.btnExportSingleBand.disabled = !loaded || state.isBusy;
    el.btnSavePng.disabled = !loaded || state.isBusy;
    el.btnLoadJson.disabled = !loaded;
    el.btnDownload.disabled = !loaded || state.isBusy;

    updateHistoryButtons();
    updateToolUi();
    updateActiveColorHighlight();
  }

  /* ========================================================================
     隠れ白鷺（画像裏にランダム配置＋波紋）
     ======================================================================== */

  const egretTimers = new WeakMap();

  function rollHiddenEgretPosition() {
    state.egretRandX = Math.random();
    state.egretRandY = Math.random();
  }

  function positionHiddenEgret(stageW, stageH, fitScale) {
    if (!el.stageEgretHidden || !hasMosaic()) return;
    const cw = el.previewCanvas.width;
    const ch = el.previewCanvas.height;
    if (!cw || !ch) return;
    const sw = stageW || el.canvasStage.clientWidth;
    const sh = stageH || el.canvasStage.clientHeight;
    if (!sw || !sh) return;

    const fs = fitScale || computeFitScale(sw, sh);
    const fitW = cw * fs;
    const fitH = ch * fs;
    const half = 22;
    const centerY = sh / 2 - (isMobileLayout() ? 3 : 6);
    const minX = Math.max(half + 12, sw / 2 - fitW / 2 + half + 4);
    const maxX = Math.min(sw - half - 12, sw / 2 + fitW / 2 - half - 4);
    const minY = Math.max(54 + half, centerY - fitH / 2 + half + 4);
    const maxY = Math.min(sh - 66 - half, centerY + fitH / 2 - half - 4);

    const x = minX <= maxX ? minX + state.egretRandX * (maxX - minX) : sw / 2;
    const y = minY <= maxY ? minY + state.egretRandY * (maxY - minY) : centerY;
    el.stageEgretHidden.style.left = `${Math.round(x)}px`;
    el.stageEgretHidden.style.top = `${Math.round(y)}px`;
  }

  function syncStageEgrets() {
    if (!el.stageEgretHidden) return;
    el.stageEgretHidden.classList.toggle('is-hidden', !hasMosaic());
    if (hasMosaic()) positionHiddenEgret();
  }

  function isPointOverVisibleHiddenEgret(cx, cy) {
    if (!hasMosaic() || el.stageEgretHidden.classList.contains('is-hidden')) return false;
    const er = el.stageEgretHidden.getBoundingClientRect();
    if (cx < er.left - 10 || cx > er.right + 10 || cy < er.top - 10 || cy > er.bottom + 10) return false;
    const ir = el.previewCanvas.getBoundingClientRect();
    if (cx >= ir.left && cx <= ir.right && cy >= ir.top && cy <= ir.bottom) return false;
    return true;
  }

  function triggerEgretRipple() {
    const egretEl = el.stageEgretHidden;
    if (!egretEl) return;
    const prev = egretTimers.get(egretEl);
    if (prev) clearTimeout(prev);
    egretEl.classList.add('is-rippling');
    egretTimers.set(egretEl, setTimeout(() => egretEl.classList.remove('is-rippling'), 1500));

    const host = egretEl.querySelector('.egret-ripples');
    if (!host) return;
    const ns = 'http://www.w3.org/2000/svg';
    [false, true].forEach((sec) => {
      while (host.childElementCount >= 6) host.firstElementChild.remove();
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 120 42');
      svg.setAttribute('class', sec ? 'egret-ripple-svg is-secondary' : 'egret-ripple-svg');
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('transform', 'translate(60 21)');
      const ell = document.createElementNS(ns, 'ellipse');
      ell.setAttribute('class', 'egret-ripple-ring');
      ell.setAttribute('cx', '0');
      ell.setAttribute('cy', '0');
      ell.setAttribute('rx', '16');
      ell.setAttribute('ry', '4.4');
      ell.setAttribute('vector-effect', 'non-scaling-stroke');
      g.appendChild(ell);
      svg.appendChild(g);
      host.appendChild(svg);
      setTimeout(() => svg.remove(), sec ? 1750 : 1400);
    });
  }

  /* ========================================================================
     書き出し（ZIP一式・1帯PDF・450×175 PNG・色設定JSON読込）
     ======================================================================== */

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function exportAllZip() {
    if (!hasMosaic() || state.isBusy) return;
    state.isBusy = true;
    updateAllUi();
    setError(null);
    setLoading(true, 'モザイクPDF一式を準備中...');
    try {
      const res = await MosaicPdf.exportAllBandsZip(state.cells, state.palette, (msg) => {
        setLoading(true, msg);
      });
      triggerBlobDownload(res.blob, res.filename);
      showToast(`「${res.filename}」（全25帯PDF＋CSV＋PNG）を保存しました`);
    } catch (err) {
      setError(err.message || 'PDF一式の出力に失敗しました。');
    } finally {
      state.isBusy = false;
      setLoading(false);
      updateAllUi();
    }
  }

  async function exportOneBand(bandNum) {
    if (!hasMosaic() || state.isBusy) return;
    const band = MosaicEngine.clamp(Math.round(Number(bandNum) || 1), 1, 25);
    state.isBusy = true;
    updateAllUi();
    setError(null);
    setLoading(true, `モザイクセルデータ ${band}.pdf を作成中...`);
    try {
      const res = await MosaicPdf.exportSingleBandPdf(state.cells, state.palette, band, (msg) => {
        setLoading(true, msg);
      });
      triggerBlobDownload(res.blob, res.filename);
      showToast(`「${res.filename}」（12ページ）を保存しました`);
    } catch (err) {
      setError(err.message || '帯PDFの出力に失敗しました。');
    } finally {
      state.isBusy = false;
      setLoading(false);
      updateAllUi();
    }
  }

  async function exportRawMosaicPng() {
    if (!hasMosaic()) return;
    try {
      const bytes = await MosaicPdf.buildMosaicPngBytes(state.cells, state.palette);
      triggerBlobDownload(new Blob([bytes], { type: 'image/png' }), 'mosaic_450x175.png');
      showToast('450×175 モザイクPNGを保存しました');
    } catch (err) {
      setError(err.message || 'PNG保存に失敗しました。');
    }
  }

  async function importColorsJson(file) {
    if (!file || !hasMosaic()) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON形式が正しくありません（{"#HEX": "色名"} 形式が必要です）。');
      }
      const map = new Map();
      for (const [k, v] of Object.entries(parsed)) {
        const rgb = MosaicEngine.hexToRgb(k);
        const hex = MosaicEngine.rgbToHex(rgb[0], rgb[1], rgb[2]);
        const name = typeof v === 'object' && v && v.name ? String(v.name) : String(v);
        map.set(hex, name);
      }
      let matched = 0;
      state.palette.forEach((p) => {
        const found = map.get(p.hex.toUpperCase());
        if (found) {
          p.name = found;
          matched += 1;
        }
      });
      if (matched === 0) {
        // 一致HEXがなければ、JSONのパレットへ再量子化
        const customPal = [];
        map.forEach((name, hex) => {
          const rgb = MosaicEngine.hexToRgb(hex);
          customPal.push({ hex, r: rgb[0], g: rgb[1], b: rgb[2], name });
        });
        if (!customPal.length) throw new Error('有効な色設定が含まれていません。');
        const res = MosaicEngine.convertImageToMosaic(state.origSource, state.origWidth, state.origHeight, {
          customPalette: customPal,
          fitMode: 'crop',
          forceRequantize: true,
        });
        state.cells = res.cells;
        state.palette = res.palette;
        state.undoStack = [];
        state.redoStack = [];
        MosaicEngine.renderMosaicRawCanvas(state.cells, state.palette, state.rawCanvas);
        rebuildPaletteUi();
        renderStageCanvas();
        showToast(`色設定JSON（${customPal.length}色）で再変換しました`);
      } else {
        rebuildPaletteUi();
        if (state.viewMode === 'pdf') renderStageCanvas();
        showToast(`${matched}色の色名をJSONから反映しました`);
      }
    } catch (err) {
      setError(err.message || '色設定JSONの読み込みに失敗しました。');
    }
  }

  /* ========================================================================
     イベントバインド
     ======================================================================== */

  function bindEvents() {
    const openFilePicker = () => el.fileInput.click();
    el.emptyDropzone.addEventListener('click', openFilePicker);
    el.emptyDropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openFilePicker();
      }
    });
    el.btnTopbarSample.addEventListener('click', loadSampleIllustration);
    el.btnFileChange.addEventListener('click', openFilePicker);
    el.btnFileClear.addEventListener('click', clearWorkspace);

    el.fileInput.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleIncomingFile(f);
      e.target.value = '';
    });

    el.jsonInput.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importColorsJson(f);
      e.target.value = '';
    });

    // D&D
    let dragDepth = 0;
    el.stageViewport.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth += 1;
      el.stageViewport.classList.add('is-dragover');
    });
    el.stageViewport.addEventListener('dragover', (e) => e.preventDefault());
    el.stageViewport.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) el.stageViewport.classList.remove('is-dragover');
    });
    el.stageViewport.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      el.stageViewport.classList.remove('is-dragover');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      if (/\.json$/i.test(f.name || '')) importColorsJson(f);
      else handleIncomingFile(f);
    });

    // Paste
    window.addEventListener('paste', (e) => {
      if (isEditableInput(document.activeElement)) return;
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const f = items[i].getAsFile();
          if (f) {
            e.preventDefault();
            handleIncomingFile(f);
            return;
          }
        }
      }
    });

    // テーマ切替
    el.btnTheme.addEventListener('click', () => {
      applyTheme(getCurrentTheme() === 'dark' ? 'light' : 'dark', true);
    });

    // 表示モード切替（モザイク編集 / PDFプレビュー）
    el.viewModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.viewMode;
        if (!hasMosaic() || next === state.viewMode) return;
        state.viewMode = next;
        resetViewToFit();
        updateAllUi();
        renderStageCanvas();
      });
    });

    // 色数
    el.inputColorCount.addEventListener('change', () => {
      settings.colorCount = String(MosaicEngine.clamp(Math.round(Number(el.inputColorCount.value) || 10), 2, 16));
      el.inputColorCount.value = settings.colorCount;
      saveSettings();
      if (hasMosaic()) runMosaicConversion(true);
    });

    // 左右 ‹ › ステッパー
    document.querySelectorAll('.grid-stepper-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.stepTarget;
        const delta = Number(btn.dataset.stepDelta) || 0;
        const inputEl = targetId ? document.getElementById(targetId) : null;
        if (!inputEl || !delta) return;
        const min = inputEl.min !== '' ? Number(inputEl.min) : 0;
        const max = inputEl.max !== '' ? Number(inputEl.max) : Infinity;
        const cur = Number(inputEl.value);
        const next = MosaicEngine.clamp((Number.isFinite(cur) ? Math.round(cur) : min) + delta, min, max);
        if (String(next) === inputEl.value) return;
        inputEl.value = String(next);
        inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });

    el.btnReconvert.addEventListener('click', () => {
      if (!hasMosaic()) return;
      runMosaicConversion(true);
      showToast('元画像からモザイクを再変換しました');
    });

    // パレット操作（行クリック＝塗り色選択、色見本＝RGB変更、✎ボタンのみ色名編集）
    el.paletteList.addEventListener('click', (e) => {
      if (!hasMosaic()) return;
      const renameBtn = e.target.closest('.pal-rename-btn');
      if (renameBtn) {
        e.stopPropagation();
        const rIdx = Number(renameBtn.dataset.renameIdx);
        const rRow = renameBtn.closest('.pal-row');
        if (Number.isFinite(rIdx)) startInlineColorRename(rIdx, rRow);
        return;
      }
      const row = e.target.closest('.pal-row');
      if (!row) return;
      const idx = Number(row.dataset.colorIdx);
      if (Number.isFinite(idx) && idx >= 0 && idx < state.palette.length) {
        state.activeColorIdx = idx;
        updateActiveColorHighlight();
        // パレットから色を選んだとき移動モード中ならそのままペンへ切り替えるとすぐ塗れる
        if (e.target.tagName !== 'INPUT' && state.tool === 'pan') {
          state.tool = 'pen';
          updateToolUi();
        }
      }
    });

    el.paletteList.addEventListener('input', (e) => {
      if (!hasMosaic()) return;
      if (e.target.dataset.colorEditIdx != null) {
        const idx = Number(e.target.dataset.colorEditIdx);
        const p = state.palette[idx];
        if (!p) return;
        const rgb = MosaicEngine.hexToRgb(e.target.value);
        p.r = rgb[0];
        p.g = rgb[1];
        p.b = rgb[2];
        p.hex = MosaicEngine.rgbToHex(rgb[0], rgb[1], rgb[2]);
        const wrap = e.target.closest('.pal-swatch-wrap');
        if (wrap) {
          wrap.style.backgroundColor = p.hex;
          wrap.title = `${p.hex}（クリックで色を変更）`;
        }
        MosaicEngine.renderMosaicRawCanvas(state.cells, state.palette, state.rawCanvas);
        renderStageCanvas();
        updateActiveColorHighlight();
      }
    });

    // 詳細設定アコーディオン＆各種オプション
    el.btnDetailToggle.addEventListener('click', () => {
      const open = el.detailBody.classList.contains('is-hidden');
      el.detailBody.classList.toggle('is-hidden', !open);
      el.btnDetailToggle.setAttribute('aria-expanded', String(open));
      if (open && el.inspectorScroll) {
        requestAnimationFrame(() => {
          el.inspectorScroll.scrollTop = el.inspectorScroll.scrollHeight;
        });
      }
    });

    el.gridVisBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.gridVis = btn.dataset.gridVis;
        saveSettings();
        syncUiFromSettings();
        if (hasMosaic() && state.viewMode === 'edit') renderStageCanvas();
      });
    });

    el.btnToggleBands.addEventListener('click', () => {
      settings.showBandGuides = !settings.showBandGuides;
      saveSettings();
      syncUiFromSettings();
      if (hasMosaic() && state.viewMode === 'edit') renderStageCanvas();
    });

    el.inputGhostOpacity.addEventListener('input', () => {
      settings.ghostOpacity = Number(el.inputGhostOpacity.value) || 0;
      saveSettings();
      syncUiFromSettings();
      if (hasMosaic() && state.viewMode === 'edit') renderStageCanvas();
    });

    el.btnGhostQuick.addEventListener('click', () => {
      settings.ghostOpacity = (Number(settings.ghostOpacity) || 0) > 0 ? 0 : 35;
      saveSettings();
      syncUiFromSettings();
      if (hasMosaic() && state.viewMode === 'edit') renderStageCanvas();
    });

    el.inputSingleBand.addEventListener('change', () => {
      settings.singleBand = String(MosaicEngine.clamp(Math.round(Number(el.inputSingleBand.value) || 1), 1, 25));
      el.inputSingleBand.value = settings.singleBand;
      saveSettings();
    });

    el.btnExportSingleBand.addEventListener('click', () => exportOneBand(settings.singleBand));
    el.btnPdfDownloadBand.addEventListener('click', () => exportOneBand(state.pdfBand));
    el.btnSavePng.addEventListener('click', exportRawMosaicPng);
    el.btnLoadJson.addEventListener('click', () => el.jsonInput.click());
    el.btnDownload.addEventListener('click', exportAllZip);

    // 編集ツールバー（移動・1マスペン・履歴）
    el.toolBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tool = btn.dataset.tool;
        updateToolUi();
      });
    });
    el.btnUndo.addEventListener('click', performUndo);
    el.btnRedo.addEventListener('click', performRedo);

    // PDFプレビューナビ
    el.pdfBandPrev.addEventListener('click', () => {
      if (state.pdfBand > 1) { state.pdfBand -= 1; renderStageCanvas(); }
    });
    el.pdfBandNext.addEventListener('click', () => {
      if (state.pdfBand < 25) { state.pdfBand += 1; renderStageCanvas(); }
    });
    el.pdfPagePrev.addEventListener('click', () => {
      if (state.pdfPageIdx > 0) { state.pdfPageIdx -= 1; renderStageCanvas(); }
    });
    el.pdfPageNext.addEventListener('click', () => {
      if (state.pdfPageIdx < 11) { state.pdfPageIdx += 1; renderStageCanvas(); }
    });

    // 元画像ホールド比較
    let comparePtr = null;
    const setCompare = (on) => {
      if (state.isComparing === on) return;
      state.isComparing = on;
      el.btnCompare.classList.toggle('is-active', on);
      renderStageCanvas();
    };
    el.btnCompare.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      comparePtr = e.pointerId;
      setCompare(true);
    });
    const endCompare = () => {
      if (comparePtr === null) return;
      comparePtr = null;
      setCompare(false);
    };
    window.addEventListener('pointerup', endCompare);
    window.addEventListener('pointercancel', endCompare);
    window.addEventListener('blur', endCompare);

    // 画面に合わせる（慣性スクロールも即停止してピッタリ中央へ）
    el.zoomFit.addEventListener('click', () => {
      el.canvasStage.style.overflow = 'hidden';
      void el.canvasStage.offsetWidth;
      el.canvasStage.style.overflow = '';
      resetViewToFit();
      applyCanvasTransform();
      if (state.viewMode === 'edit' && settings.gridVis === 'auto') renderStageCanvas();
    });

    // スクロール検知
    el.canvasStage.addEventListener(
      'scroll',
      () => {
        if (stageCache.scrollRafId) return;
        stageCache.scrollRafId = requestAnimationFrame(() => {
          stageCache.scrollRafId = 0;
          updateFitButtonVisibility();
        });
      },
      { passive: true }
    );

    // ズーム（Ctrl/Cmd + ホイール）
    let wheelRaf = 0;
    let wheelFactor = 1;
    let wheelX = 0;
    let wheelY = 0;
    el.canvasStage.addEventListener(
      'wheel',
      (e) => {
        if (!hasMosaic() || (!e.ctrlKey && !e.metaKey)) return;
        e.preventDefault();
        const rawDy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
        if (!rawDy) return;
        const delta = Math.sign(rawDy) * (0.016 * Math.pow(Math.min(150, Math.abs(rawDy)), 0.56));
        wheelFactor *= Math.exp(-delta);
        wheelX = e.clientX;
        wheelY = e.clientY;
        if (wheelRaf) return;
        wheelRaf = requestAnimationFrame(() => {
          wheelRaf = 0;
          const f = wheelFactor;
          wheelFactor = 1;
          if (hasMosaic() && f !== 1) setManualZoom(state.zoomScale * f, wheelX, wheelY);
        });
      },
      { passive: false }
    );

    // ステージポインター操作（移動 / 1マスペン / 隠れ白鷺）
    let panMoved = false;

    const schedulePaintFlush = () => {
      if (state.paintRaf) return;
      state.paintRaf = requestAnimationFrame(() => {
        state.paintRaf = 0;
        renderStageCanvas();
      });
    };

    el.canvasStage.addEventListener('pointerdown', (e) => {
      if (!hasMosaic()) return;
      if (e.pointerType === 'touch') return; // タッチは専用ハンドラに任せる

      const rect = el.canvasStage.getBoundingClientRect();
      if (e.clientX >= rect.left + el.canvasStage.clientWidth || e.clientY >= rect.top + el.canvasStage.clientHeight) {
        return; // スクロールバー上
      }

      const middleOrRight = e.button === 1 || e.button === 2;
      const effTool = state.viewMode === 'pdf' || state.spaceHeld || middleOrRight ? 'pan' : state.tool;

      if (effTool === 'pan') {
        if (e.button === 2) e.preventDefault();
        panMoved = false;
        state.isPanning = true;
        state.panStartX = e.clientX;
        state.panStartY = e.clientY;
        state.panStartScrollLeft = el.canvasStage.scrollLeft;
        state.panStartScrollTop = el.canvasStage.scrollTop;
        el.canvasStage.classList.add('is-panning');
        try { el.canvasStage.setPointerCapture(e.pointerId); } catch (_) {}
        return;
      }

      if (e.button !== 0) return;
      const cell = clientPointToGridCell(e.clientX, e.clientY);
      if (!cell) {
        if (isPointOverVisibleHiddenEgret(e.clientX, e.clientY)) triggerEgretRipple();
        return;
      }

      if (effTool === 'pen') {
        state.isPainting = true;
        state.paintLastX = cell.x;
        state.paintLastY = cell.y;
        state.paintDiff = new Map();
        const changed = MosaicEngine.paintCellAt(state.cells, cell.x, cell.y, state.activeColorIdx, state.paintDiff);
        if (changed > 0) {
          updateRawCanvasPixelsFromDiff(state.paintDiff);
          schedulePaintFlush();
        }
        try { el.canvasStage.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });

    el.canvasStage.addEventListener('pointermove', (e) => {
      if (!hasMosaic() || e.pointerType === 'touch') return;

      if (state.isPanning) {
        const dx = e.clientX - state.panStartX;
        const dy = e.clientY - state.panStartY;
        if (Math.hypot(dx, dy) >= 4) panMoved = true;
        el.canvasStage.scrollLeft = state.panStartScrollLeft - dx;
        el.canvasStage.scrollTop = state.panStartScrollTop - dy;
        return;
      }

      if (state.isPainting) {
        const cell = clientPointToGridCell(e.clientX, e.clientY);
        if (cell) {
          const stepDiff = new Map();
          const changed = MosaicEngine.paintLine(
            state.cells,
            state.paintLastX,
            state.paintLastY,
            cell.x,
            cell.y,
            state.activeColorIdx,
            stepDiff
          );
          state.paintLastX = cell.x;
          state.paintLastY = cell.y;
          if (changed > 0) {
            stepDiff.forEach((prev, idx) => {
              if (!state.paintDiff.has(idx)) state.paintDiff.set(idx, prev);
            });
            updateRawCanvasPixelsFromDiff(stepDiff);
            schedulePaintFlush();
          }
          updateCursorHud(cell);
        }
        return;
      }

      // ホバー時の座標HUD・隠れ白鷺ホバー
      const onEgret = isPointOverVisibleHiddenEgret(e.clientX, e.clientY);
      el.stageEgretHidden.classList.toggle('is-hovered', onEgret);
      el.canvasStage.classList.toggle('is-egret-hover', onEgret);

      if (state.viewMode === 'edit') {
        const cell = clientPointToGridCell(e.clientX, e.clientY);
        updateCursorHud(cell);
      }
    });

    const endPointer = (e) => {
      if (state.isPanning) {
        const wasClick = e && e.type === 'pointerup' && !panMoved && e.button === 0;
        state.isPanning = false;
        panMoved = false;
        el.canvasStage.classList.remove('is-panning');
        if (wasClick && isPointOverVisibleHiddenEgret(e.clientX, e.clientY)) {
          triggerEgretRipple();
        }
      }
      if (state.isPainting) {
        state.isPainting = false;
        state.paintLastX = -1;
        state.paintLastY = -1;
        if (state.paintDiff && state.paintDiff.size > 0) {
          pushDiffHistory(state.paintDiff);
        }
        state.paintDiff = null;
      }
    };
    el.canvasStage.addEventListener('pointerup', endPointer);
    el.canvasStage.addEventListener('pointercancel', endPointer);
    el.canvasStage.addEventListener('pointerleave', () => {
      el.cursorHud.classList.add('is-hidden');
      el.stageEgretHidden.classList.remove('is-hovered');
      el.canvasStage.classList.remove('is-egret-hover');
    });
    el.canvasStage.addEventListener('contextmenu', (e) => {
      if (hasMosaic()) e.preventDefault();
    });

    // スマホ タッチ（2本指ピンチズーム＋1マスペン）
    let pinchActive = false;
    let pinchDist0 = 0;
    let pinchScale0 = 1;
    let touchPainting = false;

    el.canvasStage.addEventListener(
      'touchstart',
      (e) => {
        if (!hasMosaic()) return;
        if (e.touches.length === 2) {
          if (touchPainting) {
            touchPainting = false;
            if (state.paintDiff && state.paintDiff.size > 0) pushDiffHistory(state.paintDiff);
            state.paintDiff = null;
          }
          pinchActive = true;
          pinchDist0 = Math.hypot(
            e.touches[1].clientX - e.touches[0].clientX,
            e.touches[1].clientY - e.touches[0].clientY
          );
          pinchScale0 = state.zoomScale || computeFitScale();
          e.preventDefault();
          return;
        }
        if (e.touches.length === 1 && state.viewMode === 'edit' && state.tool === 'pen') {
          const t = e.touches[0];
          const cell = clientPointToGridCell(t.clientX, t.clientY);
          if (!cell) return;
          e.preventDefault();
          touchPainting = true;
          state.paintLastX = cell.x;
          state.paintLastY = cell.y;
          state.paintDiff = new Map();
          const changed = MosaicEngine.paintCellAt(state.cells, cell.x, cell.y, state.activeColorIdx, state.paintDiff);
          if (changed > 0) {
            updateRawCanvasPixelsFromDiff(state.paintDiff);
            schedulePaintFlush();
          }
        }
      },
      { passive: false }
    );

    el.canvasStage.addEventListener(
      'touchmove',
      (e) => {
        if (pinchActive && e.touches.length === 2) {
          e.preventDefault();
          const dist = Math.hypot(
            e.touches[1].clientX - e.touches[0].clientX,
            e.touches[1].clientY - e.touches[0].clientY
          );
          if (pinchDist0 > 0) {
            const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            const my = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            setManualZoom(pinchScale0 * (dist / pinchDist0), mx, my);
          }
          return;
        }
        if (touchPainting && e.touches.length === 1) {
          e.preventDefault();
          const t = e.touches[0];
          const cell = clientPointToGridCell(t.clientX, t.clientY);
          if (cell) {
            const stepDiff = new Map();
            const changed = MosaicEngine.paintLine(
              state.cells,
              state.paintLastX,
              state.paintLastY,
              cell.x,
              cell.y,
              state.activeColorIdx,
              stepDiff
            );
            state.paintLastX = cell.x;
            state.paintLastY = cell.y;
            if (changed > 0) {
              stepDiff.forEach((prev, idx) => {
                if (!state.paintDiff.has(idx)) state.paintDiff.set(idx, prev);
              });
              updateRawCanvasPixelsFromDiff(stepDiff);
              schedulePaintFlush();
            }
          }
        }
      },
      { passive: false }
    );

    const endTouch = (e) => {
      if (pinchActive && (!e.touches || e.touches.length < 2)) pinchActive = false;
      if (touchPainting && (!e.touches || e.touches.length === 0)) {
        touchPainting = false;
        if (state.paintDiff && state.paintDiff.size > 0) pushDiffHistory(state.paintDiff);
        state.paintDiff = null;
      }
    };
    el.canvasStage.addEventListener('touchend', endTouch);
    el.canvasStage.addEventListener('touchcancel', endTouch);

    // キーボードショートカット（H/B、Spaceパン、Ctrl+Z/Y）
    window.addEventListener('keydown', (e) => {
      if (!hasMosaic() || isEditableInput(document.activeElement)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) performRedo();
        else performUndo();
        return;
      }
      if (mod && k === 'y') {
        e.preventDefault();
        performRedo();
        return;
      }
      if (e.code === 'Space' && !state.spaceHeld) {
        e.preventDefault();
        state.spaceHeld = true;
        updateToolUi();
        return;
      }
      if (!mod && !e.altKey) {
        if (k === 'h') { state.tool = 'pan'; updateToolUi(); }
        else if (k === 'b') { state.tool = 'pen'; updateToolUi(); }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space' && state.spaceHeld) {
        state.spaceHeld = false;
        updateToolUi();
      }
    });

    const handleStageResize = () => {
      if (!hasMosaic()) return;
      if (state.zoomMode === 'fit' && !stageCache.lastShowFit) {
        state.needsRecenter = true;
      }
      applyCanvasTransform();
    };
    window.addEventListener('resize', handleStageResize);
    if (typeof ResizeObserver === 'function') {
      const stageRo = new ResizeObserver(handleStageResize);
      stageRo.observe(el.canvasStage);
    }
  }

  function updateCursorHud(cell) {
    if (!cell || !hasMosaic() || state.viewMode !== 'edit') {
      el.cursorHud.classList.add('is-hidden');
      return;
    }
    const info = MosaicEngine.getCellBandInfo(cell.x, cell.y);
    const p = state.palette[state.cells[cell.y * MosaicEngine.GRID_W + cell.x]];
    el.cursorHud.textContent = `横 ${info.col}・縦 ${info.row} ｜ 帯${info.band}(${info.side}) ｜ ${p ? p.name : ''}`;
    el.cursorHud.classList.remove('is-hidden');
  }

  /* ========================================================================
     初期化
     ======================================================================== */

  function init() {
    applyTheme(getCurrentTheme(), false);
    rebuildPaletteUi();
    updateAllUi();
    bindEvents();
  }

  init();
})();
