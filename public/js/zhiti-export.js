/**
 * 知题（ZhiTi）公式渲染（KaTeX）与四格式导出引擎（PDF / Word / PPT / ZIP）
 */
(function (global) {
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 将包含 Markdown 代码块（```python）、内嵌图示（![图示](bbox:x,y,w,h)）、粗体/引用与 $...$ / $$...$$ 公式的文本安全渲染为 HTML */
  function renderMathHtml(text, opts = {}) {
    if (!text) return '';
    const codeBlocks = [];
    const figureBlocks = [];
    const tokens = [];
    let src = String(text).replace(/\r\n/g, '\n');

    // 0. 优先提取 Markdown 围栏代码块（严格保留原始缩进）
    src = src.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push({
        lang: (lang || 'code').trim(),
        code: code.replace(/\n$/, '')
      });
      return `\n@@CODE_BLOCK_${idx}@@\n`;
    });

    // 紧缩选项之间（B/C/D 前）的空行，同时在题干与选项 A 之间保留一个空行
    src = src.replace(/\n[ \t]*\n+(?=[ \t]*(?:[（(]?[B-D][)）]|[B-D][.、．]))/g, '\n');
    src = src.replace(/([^\n])\n(?=[ \t]*(?:[（(]?A[)）]|A[.、．]))/g, '$1\n\n');

    // 0.5 提取内嵌插图 ![alt](bbox:x,y,w,h) 或带宽度 ![alt](bbox:x,y,w,h|width=65) 及旧版占位符
    src = src.replace(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\|width=(\d+))?\)/g, (_, alt, x, y, w, h, widthPct) => {
      const idx = figureBlocks.length;
      const pct = widthPct ? Math.max(25, Math.min(100, Number(widthPct))) : 100;
      figureBlocks.push({ alt: alt || '图示', bbox: [Number(x), Number(y), Number(w), Number(h)], widthPct: pct });
      return `\n@@FIG_BLOCK_${idx}@@\n`;
    });
    src = src.replace(/^(?:>\s*)?\[图示\]\s*$/gm, () => {
      const idx = figureBlocks.length;
      figureBlocks.push({ alt: '图示', bbox: null });
      return `\n@@FIG_BLOCK_${idx}@@\n`;
    });

    // 1. 提取独立公式 $$...$$
    src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => {
      const idx = tokens.length;
      tokens.push({ display: true, expr: expr.trim() });
      return `@@MATH_TOKEN_${idx}@@`;
    });

    // 2. 提取行内公式 $...$
    src = src.replace(/\$([^$\n]+?)\$/g, (_, expr) => {
      const idx = tokens.length;
      tokens.push({ display: false, expr: expr.trim() });
      return `@@MATH_TOKEN_${idx}@@`;
    });

    // 3. 转义普通文本并渲染常用 Markdown 语法
    let html = escapeHtml(src)
      .replace(/`([^`]+)`/g, '<code class="zt-inline-code">$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/^### (.+)$/gm, '<div class="zt-md-h3">$1</div>')
      .replace(/^&gt; (.+)$/gm, '<div class="zt-md-quote">$1</div>');

    // 4. 还原 KaTeX 渲染结果
    html = html.replace(/@@MATH_TOKEN_(\d+)@@/g, (_, idxStr) => {
      const tok = tokens[Number(idxStr)];
      if (!tok) return '';
      if (global.katex) {
        try {
          return global.katex.renderToString(tok.expr, {
            displayMode: tok.display,
            throwOnError: false,
            strict: false
          });
        } catch (_) {}
      }
      return tok.display ? `$$${escapeHtml(tok.expr)}$$` : `$${escapeHtml(tok.expr)}$`;
    });

    // 5. 还原 Markdown 围栏代码块
    html = html.replace(/\n?@@CODE_BLOCK_(\d+)@@\n?/g, (_, idxStr) => {
      const blk = codeBlocks[Number(idxStr)];
      if (!blk) return '';
      return `<div class="zt-md-code-wrap"><div class="zt-md-code-header">${escapeHtml(blk.lang.toUpperCase())}</div><pre class="zt-md-code"><code>${escapeHtml(blk.code)}</code></pre></div>`;
    });

    // 6. 还原内嵌图示插槽（由 hydrateInlineFigures 从原图实时裁剪填充，支持自由调节显示宽度百分比）
    const qidAttr = opts.questionId ? ` data-fig-qid="${opts.questionId}"` : '';
    html = html.replace(/\n?@@FIG_BLOCK_(\d+)@@\n?/g, (_, idxStr) => {
      const fig = figureBlocks[Number(idxStr)];
      if (!fig) return '';
      if (fig.bbox && fig.bbox.every(n => Number.isFinite(n)) && fig.bbox[2] > 0 && fig.bbox[3] > 0) {
        const bboxStr = fig.bbox.map(n => n.toFixed(4)).join(',');
        const pct = fig.widthPct || 100;
        const sizeControls = opts.questionId
          ? `<div class="zt-fig-size-ctl">
              <span>显示大小</span>
              <input type="range" class="zt-fig-size-slider" min="25" max="100" step="5" value="${pct}" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" />
              <strong class="zt-fig-size-val">${pct}%</strong>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="50">50%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="75">75%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="100">100%</button>
            </div>
            <button type="button" class="btn zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 调整裁剪框</button>
            <button type="button" class="btn btn-danger-soft zt-fig-del-btn" data-del-fig-qid="${opts.questionId}" data-del-fig-idx="${idxStr}">删除</button>`
          : '';
        return `<div class="zt-fig-box"${qidAttr} data-fig-idx="${idxStr}" data-bbox="${bboxStr}"><img class="zt-fig-img" style="width:${pct}%;" alt="${escapeHtml(fig.alt)}" /><div class="zt-fig-actions"><span class="zt-fig-cap">${escapeHtml(fig.alt)}</span>${sizeControls}</div></div>`;
      }
      return `<div class="zt-fig-placeholder"${qidAttr} data-fig-idx="${idxStr}"><span>🖼 [${escapeHtml(fig.alt)}] 未指定裁剪区域</span>${opts.questionId ? `<div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="btn btn-zt zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 从原图框选插图</button><button type="button" class="btn btn-danger-soft zt-fig-del-btn" data-del-fig-qid="${opts.questionId}" data-del-fig-idx="${idxStr}">删除</button></div>` : ''}</div>`;
    });

    return html;
  }

  /** 根据归一化 bbox [x,y,w,h] 从原图 dataURL 裁剪出高清插图 dataURL */
  async function cropFigureFromImage(srcDataUrl, bbox) {
    const img = await loadImg(srcDataUrl);
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return '';
    // 兼容部分模型输出 0~1000 归一化坐标
    let [x, y, w, h] = bbox.map(Number);
    if (x > 1.5 || y > 1.5 || w > 1.5 || h > 1.5) {
      x /= 1000; y /= 1000; w /= 1000; h /= 1000;
    }
    const pad = 0.012;
    const sx = Math.max(0, Math.floor((x - pad) * iw));
    const sy = Math.max(0, Math.floor((y - pad) * ih));
    const sw = Math.min(iw - sx, Math.max(16, Math.ceil((w + pad * 2) * iw)));
    const sh = Math.min(ih - sy, Math.max(16, Math.ceil((h + pad * 2) * ih)));
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return c.toDataURL('image/png');
  }

  /** 批量将容器内带 data-bbox 的图示槽位裁剪并渲染为真实图片 */
  async function hydrateInlineFigures(container, getImageByQid) {
    if (!container) return;
    const boxes = container.querySelectorAll('.zt-fig-box[data-bbox]');
    for (const box of boxes) {
      const qid = Number(box.dataset.figQid);
      const src = typeof getImageByQid === 'function' ? getImageByQid(qid) : getImageByQid;
      const bbox = (box.dataset.bbox || '').split(',').map(Number);
      const imgEl = box.querySelector('img.zt-fig-img');
      if (!src || !imgEl || bbox.length !== 4) continue;
      try {
        const cropped = await cropFigureFromImage(src, bbox);
        if (cropped) imgEl.src = cropped;
      } catch (_) {}
    }
  }

  function sanitizeName(name) {
    return String(name || '试卷').replace(/[\\/:*?"<>|]/g, '_').trim() || '试卷';
  }

  /** 生成 6 位短日期后缀，例如 2026-12-05 -> 261205 */
  function getDateStamp6() {
    const d = new Date();
    const yy = String(d.getFullYear()).slice(-2);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yy}${mm}${dd}`;
  }

  /** 为卷名/文件名追加 6 位导出日期（若末尾已有相同日期则不重复追加） */
  function withDateSuffix(text, sep = ' ') {
    const stamp = getDateStamp6();
    const base = String(text || '').trim();
    if (!base) return stamp;
    if (new RegExp(`(?:^|[\\s_-])${stamp}$`).test(base) || base.endsWith(stamp)) return base;
    return `${base}${sep}${stamp}`;
  }

  /** 将导出文本中的轻量 LaTeX 符号转为易读排版字符（用于 PDF Canvas / Word / PPT） */
  function prettifyLatexForExport(str) {
    return String(str || '')
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, e) => cleanLatexExpr(e))
      .replace(/\$([^$\n]+?)\$/g, (_, e) => cleanLatexExpr(e));
  }

  function cleanLatexExpr(expr) {
    return String(expr || '')
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\mathrm\{([^}]*)\}/g, '$1')
      .replace(/\\varphi/g, 'φ')
      .replace(/\\Omega/g, 'Ω')
      .replace(/\\mu/g, 'μ')
      .replace(/\\times/g, '×')
      .replace(/\\cdot/g, '·')
      .replace(/\\le/g, '≤')
      .replace(/\\ge/g, '≥')
      .replace(/\\neq/g, '≠')
      .replace(/\\approx/g, '≈')
      .replace(/\\pm/g, '±')
      .replace(/\\lfloor/g, '⌊')
      .replace(/\\rfloor/g, '⌋')
      .replace(/\\log_2/g, 'log₂')
      .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)')
      .replace(/_\{([^}]*)\}/g, '$1')
      .replace(/\^\{([^}]*)\}/g, '^$1')
      .replace(/\\([a-zA-Z]+)/g, '$1')
      .trim();
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 500);
  }

  function loadImg(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function dataUrlToBytes(dataUrl) {
    const base64 = dataUrl.split(',')[1] || '';
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /** 智能分词换行：避免把数字、温度(40℃)、英文标识符(Rt1/VD2)在行末拆断 */
  function wrapLines(ctx, text, maxW) {
    const out = [];
    const paras = String(text || '').split(/\r?\n/);
    for (const para of paras) {
      if (!para) { out.push(''); continue; }
      const tokens = para.match(/[A-Za-z0-9_.\-+]+(?:℃|°C|Ω|kΩ|mA|V|Hz|mm)?|[\s]+|./g) || [para];
      let line = '';
      for (const tok of tokens) {
        const test = line + tok;
        if (ctx.measureText(test).width > maxW && line) {
          out.push(line.trimEnd());
          line = tok.trimStart();
        } else {
          line = test;
        }
      }
      if (line) out.push(line);
    }
    return out;
  }

  // ==================== 1. 导出原生 Word (.docx) ====================
  async function exportWordDocx(questions, options) {
    // 预先裁剪题干中带 ![图示](bbox:...|width=XX) 的配图，传给后端按设定宽度直接嵌入 Word
    const inlineFigures = {};
    for (const q of questions) {
      if (!q.image || !q.text) continue;
      const matches = [...q.text.matchAll(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\|width=(\d+))?\)/g)];
      if (!matches.length) continue;
      inlineFigures[q.id] = [];
      for (const m of matches) {
        try {
          const cropped = await cropFigureFromImage(q.image, [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]);
          const widthPct = m[6] ? Math.max(25, Math.min(100, Number(m[6]))) : 100;
          if (cropped) inlineFigures[q.id].push({ dataUrl: cropped, widthPct });
        } catch (_) {}
      }
    }

    const datedOpts = {
      ...options,
      title: options.title && options.title.trim() ? withDateSuffix(options.title, ' ') : '',
      fileName: withDateSuffix(options.fileName || options.title || '试卷', '_')
    };

    const resp = await fetch('/api/zhiti/export/docx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionIds: questions.map(q => q.id),
        options: datedOpts,
        inlineFigures
      })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: '导出 Word 失败' }));
      throw new Error(err.error || '导出 Word 失败');
    }
    const blob = await resp.blob();
    triggerDownload(blob, `${sanitizeName(datedOpts.fileName)}.docx`);
  }

  // ==================== 2. 导出 300 DPI 原卷级高清无损 PDF (.pdf) ====================
  async function exportPdf(questions, options) {
    if (!global.PDFLib) throw new Error('pdf-lib 未加载');
    const { PDFDocument } = global.PDFLib;
    const isLetter = options.pageSize === 'letter';
    const pageMm = isLetter ? { w: 215.9, h: 279.4 } : { w: 210, h: 297 };
    const dpi = 300; // 300 DPI 印刷级分辨率（A4 = 2480 × 3508 px），与原版 PDF 清晰度一致
    const pxPerMm = dpi / 25.4;
    const ptToPx = (pt) => (pt * dpi) / 72;
    const pageW = Math.round(pageMm.w * pxPerMm);
    const pageH = Math.round(pageMm.h * pxPerMm);
    const ptW = (pageMm.w * 72) / 25.4;
    const ptH = (pageMm.h * 72) / 25.4;
    const margin = Math.round((Number(options.margin) || 18) * pxPerMm);
    const contentW = pageW - margin * 2;
    // 浙江高中真题原卷字体：英文/数字 Times New Roman + 中文宋体
    const paperFont = '"Times New Roman", "SimSun", "NSimSun", "Songti SC", "STSong", serif';
    const headingFont = '"Microsoft YaHei", "SimHei", "PingFang SC", sans-serif';
    const codeFont = 'Consolas, "Courier New", monospace';
    const displayTitle = options.title && options.title.trim() ? withDateSuffix(options.title, ' ') : '';
    const exportFileBase = withDateSuffix(options.fileName || options.title || '试卷', '_');

    const pdf = await PDFDocument.create();

    function newPageCanvas() {
      const c = document.createElement('canvas');
      c.width = pageW;
      c.height = pageH;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pageW, pageH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      return { c, ctx, y: margin, hasItem: false };
    }

    let pg = newPageCanvas();

    async function flush() {
      // 使用无损 PNG 嵌入 PDF，彻底消除 JPEG 对细黑字与 1px 电路线的压缩模糊毛刺
      const pngUrl = pg.c.toDataURL('image/png');
      const emb = await pdf.embedPng(dataUrlToBytes(pngUrl));
      const p = pdf.addPage([ptW, ptH]);
      p.drawImage(emb, { x: 0, y: 0, width: ptW, height: ptH });
      pg.c.width = 0; pg.c.height = 0;
    }

    // 试卷标题页眉（带导出日期如 261205）
    if (displayTitle) {
      pg.ctx.fillStyle = '#000000';
      pg.ctx.font = `700 ${Math.round(ptToPx(18))}px ${headingFont}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.textBaseline = 'top';
      pg.ctx.fillText(displayTitle, pageW / 2, pg.y);
      pg.y += Math.round(ptToPx(24));
    }
    if (options.subtitle && options.subtitle.trim()) {
      pg.ctx.fillStyle = '#475569';
      pg.ctx.font = `400 ${Math.round(ptToPx(10.5))}px ${paperFont}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.fillText(options.subtitle.trim(), pageW / 2, pg.y);
      pg.y += Math.round(ptToPx(16));
    }
    pg.ctx.strokeStyle = '#94a3b8';
    pg.ctx.lineWidth = 3;
    pg.ctx.beginPath();
    pg.ctx.moveTo(margin, pg.y);
    pg.ctx.lineTo(pageW - margin, pg.y);
    pg.ctx.stroke();
    pg.y += Math.round(ptToPx(14));
    pg.ctx.textAlign = 'left';

    const bodyPx = Math.round(ptToPx(11));     // 标准五号~小四正文 (~46px @ 300DPI)
    const bodyLineH = Math.round(ptToPx(16.5));
    const codePx = Math.round(ptToPx(10));
    const codeLineH = Math.round(ptToPx(14.5));
    const ansPx = Math.round(ptToPx(10.2));
    const ansLineH = Math.round(ptToPx(15));
    const usablePageH = pageH - margin * 2;

    /** 将单道题完整渲染到独立离屏画布，便于先测算整题精确高度实现「整题不跨页」 */
    async function renderQuestionToCanvas(q, idx) {
      const ops = [];
      let curY = 0;

      // 用临时测量上下文计算文本换行
      const measureCtx = document.createElement('canvas').getContext('2d');

      // 1. 题头编号与标签
      const numPrefix = options.showNumber ? `${idx + 1}. ` : '';
      ops.push({ type: 'text', x: 0, y: curY, text: `${numPrefix}[${q.subject} · ${q.question_type}]`, font: `700 ${Math.round(ptToPx(11))}px ${headingFont}`, color: '#0f172a' });
      curY += Math.round(ptToPx(17));

      const pushImageOp = async (dataUrl, maxWidthRatio, maxHeightCap) => {
        try {
          const img = await loadImg(dataUrl);
          const targetW = contentW * maxWidthRatio;
          const scale = Math.min(1.15, targetW / img.naturalWidth, maxHeightCap / img.naturalHeight);
          const fw = Math.round(img.naturalWidth * scale);
          const fh = Math.round(img.naturalHeight * scale);
          const xPos = Math.round((contentW - fw) / 2);
          ops.push({ type: 'img', img, x: xPos, y: curY, w: fw, h: fh });
          curY += fh + 24;
          return true;
        } catch (_) {
          return false;
        }
      };

      let embeddedInlineFig = false;

      // 2. 题干文字 + 代码块 + 内嵌配图
      if (q.text && q.text.trim()) {
        const compactText = q.text.trim()
          .replace(/\r\n/g, '\n')
          .replace(/\n[ \t]*\n+(?=[ \t]*(?:[（(]?[B-D][)）]|[B-D][.、．]))/g, '\n')
          .replace(/([^\n])\n(?=[ \t]*(?:[（(]?A[)）]|A[.、．]))/g, '$1\n\n');
        const rawLines = compactText.split('\n');
        let inCode = false;
        for (const rawLn of rawLines) {
          if (/^```/.test(rawLn.trim())) {
            inCode = !inCode;
            continue;
          }
          const figMatch = rawLn.trim().match(/^!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\|width=(\d+))?\)$/);
          if (!inCode && figMatch && q.image) {
            const cropped = await cropFigureFromImage(q.image, [Number(figMatch[2]), Number(figMatch[3]), Number(figMatch[4]), Number(figMatch[5])]);
            const widthPct = figMatch[6] ? Math.max(25, Math.min(100, Number(figMatch[6]))) : 100;
            const ratio = 0.88 * (widthPct / 100);
            const hCap = Math.round(1060 * (widthPct / 100));
            if (cropped && await pushImageOp(cropped, ratio, Math.max(280, hCap))) {
              embeddedInlineFig = true;
            }
            continue;
          }
          if (inCode) {
            ops.push({ type: 'text', x: Math.round(ptToPx(14)), y: curY, text: rawLn, font: `400 ${codePx}px ${codeFont}`, color: '#000000' });
            curY += codeLineH;
          } else {
            const cleanLine = prettifyLatexForExport(rawLn);
            const fnt = `400 ${bodyPx}px ${paperFont}`;
            measureCtx.font = fnt;
            const wrapped = wrapLines(measureCtx, cleanLine, contentW);
            for (const ln of wrapped) {
              ops.push({ type: 'text', x: 0, y: curY, text: ln, font: fnt, color: '#000000' });
              curY += bodyLineH;
            }
          }
        }
        curY += Math.round(ptToPx(6));
      }

      // 3. 若未内嵌配图，绘制原始整图
      if (q.image && !embeddedInlineFig) {
        await pushImageOp(q.image, Number(options.scale) || 0.94, 1500);
      }

      // 4. 参考答案与解析
      if (options.showAnswer) {
        if (q.answer && q.answer.trim()) {
          const fnt = `400 ${ansPx}px ${paperFont}`;
          measureCtx.font = fnt;
          const ansLines = wrapLines(measureCtx, `【参考答案】${prettifyLatexForExport(q.answer.trim())}`, contentW);
          for (const ln of ansLines) {
            ops.push({ type: 'text', x: 0, y: curY, text: ln, font: fnt, color: '#065f46' });
            curY += ansLineH;
          }
        }
        if (q.analysis && q.analysis.trim()) {
          const fnt = `400 ${ansPx}px ${paperFont}`;
          measureCtx.font = fnt;
          const anaLines = wrapLines(measureCtx, `【题目理解】${prettifyLatexForExport(q.analysis.trim())}`, contentW);
          for (const ln of anaLines) {
            ops.push({ type: 'text', x: 0, y: curY, text: ln, font: fnt, color: '#1e40af' });
            curY += ansLineH;
          }
        }
      }

      const totalH = Math.max(1, curY + 8);
      const qc = document.createElement('canvas');
      qc.width = contentW;
      qc.height = totalH;
      const qctx = qc.getContext('2d');
      qctx.fillStyle = '#ffffff';
      qctx.fillRect(0, 0, contentW, totalH);
      qctx.imageSmoothingEnabled = true;
      qctx.imageSmoothingQuality = 'high';
      qctx.textAlign = 'left';
      qctx.textBaseline = 'top';

      for (const op of ops) {
        if (op.type === 'text') {
          qctx.fillStyle = op.color;
          qctx.font = op.font;
          qctx.fillText(op.text, op.x, op.y);
        } else if (op.type === 'img') {
          qctx.drawImage(op.img, op.x, op.y, op.w, op.h);
        }
      }
      return qc;
    }

    const qGap = Math.round(ptToPx(16));

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const qCanvas = await renderQuestionToCanvas(q, i);
      const qH = qCanvas.height;

      // 强制一题一页 或 整题防跨页（当前页剩余放不下整题，且整题不超过单页高度 -> 整题移至下一页页首）
      const remainingH = (pageH - margin) - pg.y;
      if (pg.hasItem && (options.onePerPage || (qH > remainingH && qH <= usablePageH))) {
        await flush();
        pg = newPageCanvas();
      }

      // 将整题（或超长单题按页切片）绘制到 PDF 页面
      let offsetY = 0;
      while (offsetY < qH) {
        let avail = (pageH - margin) - pg.y;
        if (avail < 40 && pg.hasItem) {
          await flush();
          pg = newPageCanvas();
          avail = usablePageH;
        }
        const sliceH = Math.min(qH - offsetY, avail);
        pg.ctx.drawImage(qCanvas, 0, offsetY, contentW, sliceH, margin, pg.y, contentW, sliceH);
        pg.y += sliceH;
        pg.hasItem = true;
        offsetY += sliceH;
        if (offsetY < qH) {
          await flush();
          pg = newPageCanvas();
        }
      }

      qCanvas.width = 0;
      qCanvas.height = 0;
      pg.y += qGap;
    }

    await flush();
    const bytes = await pdf.save();
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), `${sanitizeName(exportFileBase)}.pdf`);
  }

  // ==================== 3. 导出一题一页 PPT (.pptx) ====================
  async function exportPptx(questions, options) {
    if (!global.PptxGenJS) throw new Error('PptxGenJS 未加载');
    const pptx = new global.PptxGenJS();
    pptx.layout = 'LAYOUT_16x9';
    const displayTitle = options.title && options.title.trim() ? withDateSuffix(options.title, ' ') : '浙江高中技术试卷 ' + getDateStamp6();
    const exportFileBase = withDateSuffix(options.fileName || options.title || '试卷', '_');
    pptx.title = displayTitle;

    // 封面页
    if (displayTitle) {
      const cover = pptx.addSlide();
      cover.background = { color: 'F8FAFC' };
      cover.addText(displayTitle, {
        x: 0.8, y: 2.2, w: 11.7, h: 1.2,
        fontSize: 34, bold: true, color: '0F172A', align: 'center', fontFace: 'Microsoft YaHei'
      });
      if (options.subtitle && options.subtitle.trim()) {
        cover.addText(options.subtitle.trim(), {
          x: 0.8, y: 3.5, w: 11.7, h: 0.6,
          fontSize: 16, color: '64748B', align: 'center', fontFace: 'Microsoft YaHei'
        });
      }
    }

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const slide = pptx.addSlide();
      slide.background = { color: 'FFFFFF' };

      const header = options.showNumber
        ? `第 ${i + 1} 题  |  ${q.subject} · ${q.question_type}`
        : `${q.subject} · ${q.question_type}`;
      slide.addText(header, {
        x: 0.5, y: 0.3, w: 12.3, h: 0.45,
        fontSize: 16, bold: true, color: 'C0562E', fontFace: 'Microsoft YaHei'
      });

      let figImg = q.image || '';
      const figMatch = (q.text || '').match(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\)/);
      if (figMatch && q.image) {
        const cropped = await cropFigureFromImage(q.image, [Number(figMatch[2]), Number(figMatch[3]), Number(figMatch[4]), Number(figMatch[5])]);
        if (cropped) figImg = cropped;
      }

      let curY = 0.9;
      if (q.text && q.text.trim()) {
        const cleanBody = prettifyLatexForExport(q.text.replace(/!\[[^\]]*\]\(bbox:[^)]+\)/g, '').replace(/```[a-zA-Z0-9_-]*\n?/g, '')).trim();
        slide.addText(cleanBody, {
          x: 0.5, y: curY, w: 12.3, h: figImg ? 2.8 : 5.6,
          fontSize: 16, color: '0F172A', valign: 'top', fontFace: 'Microsoft YaHei'
        });
        curY += figImg ? 2.9 : 5.7;
      }

      if (figImg) {
        slide.addImage({
          data: figImg,
          x: 0.7, y: curY, w: 7.8, h: 3.1,
          sizing: { type: 'contain', w: 7.8, h: 3.1 }
        });
      }

      if (options.showAnswer && (q.answer || q.analysis)) {
        const ansSlide = pptx.addSlide();
        ansSlide.background = { color: 'F8FAFC' };
        ansSlide.addText(`第 ${i + 1} 题 · 参考答案与解析`, {
          x: 0.5, y: 0.35, w: 12.3, h: 0.5,
          fontSize: 18, bold: true, color: '059669', fontFace: 'Microsoft YaHei'
        });
        const bodyTxt = [
          q.answer ? `【参考答案】\n${prettifyLatexForExport(q.answer)}` : '',
          q.analysis ? `\n【题目理解】\n${prettifyLatexForExport(q.analysis)}` : ''
        ].filter(Boolean).join('\n');
        ansSlide.addText(bodyTxt, {
          x: 0.5, y: 1.0, w: 12.3, h: 5.8,
          fontSize: 16, color: '1E293B', valign: 'top', fontFace: 'Microsoft YaHei'
        });
      }
    }

    await pptx.writeFile({ fileName: `${sanitizeName(exportFileBase)}.pptx` });
  }

  // ==================== 4. 导出题目原图与文本素材包 (.zip) ====================
  async function exportZip(questions, options) {
    if (!global.JSZip) throw new Error('JSZip 未加载');
    const zip = new global.JSZip();
    const displayTitle = withDateSuffix(options.title || '智能题库导出素材包', ' ');
    const exportFileBase = withDateSuffix(options.fileName || options.title || '试卷', '_');
    const lines = [`# ${displayTitle}`, options.subtitle || '', ''];

    questions.forEach((q, idx) => {
      const no = String(idx + 1).padStart(2, '0');
      lines.push(`=== 第 ${idx + 1} 题 [${q.subject} / ${q.question_type} / 难度 ${q.difficulty}] ===`);
      if (q.text) lines.push(q.text);
      if (options.showAnswer && q.answer) lines.push(`【参考答案】${q.answer}`);
      if (options.showAnswer && q.analysis) lines.push(`【题目理解】${q.analysis}`);
      lines.push('');

      if (q.image && q.image.startsWith('data:image/')) {
        const ext = q.image.startsWith('data:image/jpeg') ? 'jpg' : 'png';
        zip.file(`images/Q${no}.${ext}`, dataUrlToBytes(q.image));
      }
      if (options.showAnswer && q.answer_image && q.answer_image.startsWith('data:image/')) {
        const ext = q.answer_image.startsWith('data:image/jpeg') ? 'jpg' : 'png';
        zip.file(`images/Q${no}_answer.${ext}`, dataUrlToBytes(q.answer_image));
      }
    });

    zip.file('questions.txt', lines.join('\n'));
    zip.file('questions.json', JSON.stringify(questions.map(({ image, answer_image, ...rest }) => rest), null, 2));

    const blob = await zip.generateAsync({ type: 'blob' });
    triggerDownload(blob, `${sanitizeName(exportFileBase)}_素材包.zip`);
  }

  global.ZhiTiExport = {
    renderMathHtml,
    cropFigureFromImage,
    hydrateInlineFigures,
    exportWordDocx,
    exportPdf,
    exportPptx,
    exportZip
  };
})(window);
