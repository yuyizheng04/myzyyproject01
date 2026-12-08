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

  /** 解析 ![图示](bbox:x,y,w,h|width=75|darken=1) 的附加参数 */
  function parseFigureOpts(paramStr) {
    let widthPct = 100;
    let hasWidth = false;
    let darken = 0;
    const raw = String(paramStr || '');
    const wm = raw.match(/\|width=(\d+)/);
    if (wm) {
      widthPct = Math.max(25, Math.min(100, Number(wm[1])));
      hasWidth = true;
    }
    const dm = raw.match(/\|darken=(\d+)/);
    if (dm) {
      darken = Math.max(0, Math.min(2, Number(dm[1])));
    }
    return { widthPct, hasWidth, darken };
  }

  /** 按统一格式拼装内嵌图示标签（自动保留 width 与 darken 参数） */
  function formatFigureTag(alt, coordsStr, opts = {}) {
    const parts = [`bbox:${String(coordsStr || '').trim()}`];
    if (opts.widthPct !== undefined && opts.widthPct !== null && (opts.hasWidth || Number(opts.widthPct) !== 100)) {
      const pct = Math.max(25, Math.min(100, Math.round(Number(opts.widthPct))));
      parts.push(`width=${pct}`);
    }
    const dk = Math.max(0, Math.min(2, Math.round(Number(opts.darken) || 0)));
    if (dk > 0) parts.push(`darken=${dk}`);
    return `![${alt || '图示'}](${parts.join('|')})`;
  }

  function matchOptionStart(line, letter) {
    return new RegExp(`^[ \\t]*(?:[（(]?${letter}[)）]|${letter}[.、．])`).test(line || '');
  }

  function isOptionBlockStopLine(line) {
    const t = String(line || '').trim();
    if (!t) return false;
    return (
      /^```/.test(t) ||
      /^@@(?:CODE|FIG)_BLOCK_\d+@@$/.test(t) ||
      /^!\[[^\]]*\]\(bbox:[^)]+\)$/.test(t) ||
      /^(?:>\s*)?\[图示\]$/.test(t) ||
      /^### /.test(t) ||
      /^<div class="zt-md-/.test(t)
    );
  }

  /** 识别连续的 A/B/C/D 选项块（支持多行代码选项），用于两列排布 */
  function extractOptionBlock(lines, startIdx) {
    if (!matchOptionStart(lines[startIdx], 'A')) return null;
    const seq = ['A', 'B', 'C', 'D'];
    const items = [{ letter: 'A', lines: [lines[startIdx]] }];
    let expectedIdx = 1;
    let j = startIdx + 1;

    while (j < lines.length) {
      const ln = lines[j];
      if (isOptionBlockStopLine(ln)) break;

      if (expectedIdx < seq.length && matchOptionStart(ln, seq[expectedIdx])) {
        items.push({ letter: seq[expectedIdx], lines: [ln] });
        expectedIdx++;
        j++;
        continue;
      }

      if (!ln.trim()) {
        let k = j + 1;
        while (k < lines.length && !lines[k].trim()) k++;
        if (k < lines.length && expectedIdx < seq.length && matchOptionStart(lines[k], seq[expectedIdx])) {
          j = k;
          continue;
        }
        break;
      }

      const curItem = items[items.length - 1];
      if (curItem.lines.length >= 10) break;
      const isLastOption = expectedIdx >= seq.length;
      if (isLastOption) {
        const prevMultiLine = items.length >= 2 && items.slice(0, -1).some(it => it.lines.length > 1);
        const isIndented = /^[ \t]{2,}/.test(ln);
        if (!prevMultiLine && !isIndented) break;
      }
      curItem.lines.push(ln);
      j++;
    }

    if (items.length < 2) return null;
    return { items, endIdx: j };
  }

  function isMdTableSepLine(line) {
    return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(String(line || ''));
  }

  function splitMdTableRow(line) {
    let s = String(line || '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map(c => c.trim());
  }

  /** 识别连续的 Markdown 表格块（表头 + 分隔行 + 数据行） */
  function extractMarkdownTable(lines, startIdx) {
    if (startIdx + 1 >= lines.length) return null;
    const headLn = String(lines[startIdx] || '');
    const sepLn = String(lines[startIdx + 1] || '');
    if (!headLn.includes('|') || !isMdTableSepLine(sepLn)) return null;
    const header = splitMdTableRow(headLn);
    if (header.length < 2) return null;
    const rows = [header];
    let j = startIdx + 2;
    while (j < lines.length) {
      const ln = String(lines[j] || '');
      if (!ln.trim() || !ln.includes('|') || isOptionBlockStopLine(ln)) break;
      const cells = splitMdTableRow(ln);
      if (cells.length < 2) break;
      rows.push(cells);
      j++;
    }
    const colCount = Math.max(...rows.map(r => r.length));
    const normRows = rows.map(r => {
      const out = r.slice(0, colCount);
      while (out.length < colCount) out.push('');
      return out;
    });
    return { rows: normRows, colCount, endIdx: j };
  }

  /** 将已转义并还原公式的 HTML 中的 Markdown 表格渲染为标准 HTML 表格 */
  function formatMarkdownTablesHtml(html) {
    const lines = String(html || '').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const tbl = extractMarkdownTable(lines, i);
      if (tbl) {
        const thead = `<thead><tr>${tbl.rows[0].map(c => `<th>${c || '&nbsp;'}</th>`).join('')}</tr></thead>`;
        const tbody = tbl.rows.length > 1
          ? `<tbody>${tbl.rows.slice(1).map(r => `<tr>${r.map(c => `<td>${c || '&nbsp;'}</td>`).join('')}</tr>`).join('')}</tbody>`
          : '';
        out.push(`<div class="zt-md-table-wrap"><table class="zt-md-table">${thead}${tbody}</table></div>`);
        i = tbl.endIdx;
      } else {
        out.push(lines[i]);
        i++;
      }
    }
    return out.join('\n')
      .replace(/\n(<div class="zt-md-table-wrap">)/g, '$1')
      .replace(/(<\/table><\/div>)\n/g, '$1');
  }

  /** 将已转义并还原公式的 HTML 文本中的 A/B/C/D 选项排成每行 2 个的网格 */
  function formatOptionsTwoColumnHtml(html) {
    const lines = String(html || '').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const block = extractOptionBlock(lines, i);
      if (block) {
        const cells = block.items
          .map(it => `<div class="zt-opt-item">${it.lines.join('\n')}</div>`)
          .join('');
        out.push(`<div class="zt-opt-grid">${cells}</div>`);
        i = block.endIdx;
      } else {
        out.push(lines[i]);
        i++;
      }
    }
    return out.join('\n').replace(/\n(<div class="zt-opt-grid">)/g, '$1').replace(/(<\/div>)\n/g, '$1');
  }

  const UNDERLINE_BLANK_RE = /(?:_{2,}[ \t]*([（(]?\d+[)）]|[①-⑩])[ \t]*_{2,})|(?:\[(?:下划线|填空)[：:]([^\]]+)\])/g;

  function renderUnderlineBlankHtml(str, clsName) {
    return String(str || '').replace(UNDERLINE_BLANK_RE, (_, g1, g2) => {
      const lbl = (g1 || g2 || '').trim();
      return `<span class="${clsName}">${lbl}</span>`;
    });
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

    // 0.5 提取内嵌插图 ![alt](bbox:x,y,w,h) 或带参数 ![alt](bbox:x,y,w,h|width=65|darken=1) 及旧版占位符
    src = src.replace(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)/g, (_, alt, x, y, w, h, paramStr) => {
      const idx = figureBlocks.length;
      const fopts = parseFigureOpts(paramStr);
      figureBlocks.push({ alt: alt || '图示', bbox: [Number(x), Number(y), Number(w), Number(h)], widthPct: fopts.widthPct, darken: fopts.darken });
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

    // 3. 转义普通文本并渲染常用 Markdown 语法（安全放行无属性 <u>/<sub>/<sup>/<br>、居中容器与空白实体 &emsp;/&ensp;/&nbsp;）
    let html = escapeHtml(src)
      .replace(/&amp;emsp;?(?![a-zA-Z])/gi, '\u3000')
      .replace(/&amp;ensp;?(?![a-zA-Z])/gi, '\u2002')
      .replace(/&amp;nbsp;?(?![a-zA-Z])/gi, '\u00A0')
      .replace(/&lt;div\s+style=&quot;\s*text-align\s*:\s*center\s*;?\s*&quot;\s*&gt;([\s\S]*?)&lt;\/div&gt;/gi, '<div class="zt-md-center">$1</div>')
      .replace(/&lt;p\s+(?:align=&quot;center&quot;|style=&quot;\s*text-align\s*:\s*center\s*;?\s*&quot;)\s*&gt;([\s\S]*?)&lt;\/p&gt;/gi, '<div class="zt-md-center">$1</div>')
      .replace(/&lt;center&gt;([\s\S]*?)&lt;\/center&gt;/gi, '<div class="zt-md-center">$1</div>')
      .replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/gi, '<u class="zt-u">$1</u>')
      .replace(/&lt;sub&gt;([\s\S]*?)&lt;\/sub&gt;/gi, '<sub>$1</sub>')
      .replace(/&lt;sup&gt;([\s\S]*?)&lt;\/sup&gt;/gi, '<sup>$1</sup>')
      .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
      .replace(/\[方框(?:[：:]([^\]]*))?\]/g, (_, lbl) => `<span class="zt-text-blank-box">${(lbl || '').trim()}</span>`);
    html = renderUnderlineBlankHtml(html, 'zt-text-underline-blank')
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

    // 4.4 将 Markdown 表格渲染为标准表格
    html = formatMarkdownTablesHtml(html);

    // 4.5 将连续的 A/B/C/D 选项自动排为每行 2 列（两两并排）
    html = formatOptionsTwoColumnHtml(html);

    // 5. 还原 Markdown 围栏代码块（将 [方框] 渲染为矩形填空框，___(1)___ 渲染为带下划线填空）
    html = html.replace(/\n?@@CODE_BLOCK_(\d+)@@\n?/g, (_, idxStr) => {
      const blk = codeBlocks[Number(idxStr)];
      if (!blk) return '';
      let escapedCode = escapeHtml(blk.code).replace(
        /\[方框(?:[：:]([^\]]*))?\]/g,
        (_, lbl) => `<span class="zt-code-blank-box">${(lbl || '').trim()}</span>`
      );
      escapedCode = renderUnderlineBlankHtml(escapedCode, 'zt-code-underline-blank');
      return `<div class="zt-md-code-wrap"><div class="zt-md-code-header">${escapeHtml(blk.lang.toUpperCase())}</div><pre class="zt-md-code"><code>${escapedCode}</code></pre></div>`;
    });

    // 6. 还原内嵌图示插槽（由 hydrateInlineFigures 从原图实时裁剪填充，支持自由调节显示宽度百分比）
    const qidAttr = opts.questionId ? ` data-fig-qid="${opts.questionId}"` : '';
    html = html.replace(/\n?@@FIG_BLOCK_(\d+)@@\n?/g, (_, idxStr) => {
      const fig = figureBlocks[Number(idxStr)];
      if (!fig) return '';
      if (fig.bbox && fig.bbox.every(n => Number.isFinite(n)) && fig.bbox[2] > 0 && fig.bbox[3] > 0) {
        const bboxStr = fig.bbox.map(n => n.toFixed(4)).join(',');
        const pct = fig.widthPct || 100;
        const darken = fig.darken || 0;
        const sizeControls = opts.questionId
          ? `<div class="zt-fig-size-ctl">
              <span>显示大小</span>
              <input type="range" class="zt-fig-size-slider" min="25" max="100" step="5" value="${pct}" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" />
              <strong class="zt-fig-size-val">${pct}%</strong>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="50">50%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="75">75%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="100">100%</button>
            </div>
            <div class="zt-fig-darken-ctl" title="针对线条偏淡的电路图/扫描图加深增强，同步作用于预览与 Word/PDF/PPT 导出">
              <span>加深</span>
              <button type="button" class="btn zt-fig-darken-btn ${darken === 0 ? 'active' : ''}" data-darken-qid="${opts.questionId}" data-darken-idx="${idxStr}" data-darken-val="0">原图</button>
              <button type="button" class="btn zt-fig-darken-btn ${darken === 1 ? 'active' : ''}" data-darken-qid="${opts.questionId}" data-darken-idx="${idxStr}" data-darken-val="1">加深</button>
              <button type="button" class="btn zt-fig-darken-btn ${darken === 2 ? 'active' : ''}" data-darken-qid="${opts.questionId}" data-darken-idx="${idxStr}" data-darken-val="2">超深</button>
            </div>
            <button type="button" class="btn zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 调整裁剪框</button>
            <button type="button" class="btn btn-danger-soft zt-fig-del-btn" data-del-fig-qid="${opts.questionId}" data-del-fig-idx="${idxStr}">删除</button>`
          : '';
        return `<div class="zt-fig-box"${qidAttr} data-fig-idx="${idxStr}" data-bbox="${bboxStr}" data-darken="${darken}"><img class="zt-fig-img" style="width:${pct}%;" alt="${escapeHtml(fig.alt)}" /><div class="zt-fig-actions"><span class="zt-fig-cap">${escapeHtml(fig.alt)}</span>${sizeControls}</div></div>`;
      }
      return `<div class="zt-fig-placeholder"${qidAttr} data-fig-idx="${idxStr}"><span>🖼 [${escapeHtml(fig.alt)}] 未指定裁剪区域</span>${opts.questionId ? `<div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="btn btn-zt zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 从原图框选插图</button><button type="button" class="btn btn-danger-soft zt-fig-del-btn" data-del-fig-qid="${opts.questionId}" data-del-fig-idx="${idxStr}">删除</button></div>` : ''}</div>`;
    });

    return html;
  }

  /**
   * 对偏淡的扫描图/电路图进行对比度加深与极细线条补强
   * level: 1 = 加深（提白去雾 + 对比度压黑 + 轻度 4 邻域细线补强），2 = 超深（强对比度 + 4 邻域线条加粗）
   */
  function applyFigureDarken(ctx, w, h, level) {
    const lv = Number(level) || 0;
    if (lv <= 0 || w <= 0 || h <= 0) return;
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const total = w * h;

    const whiteThresh = lv >= 2 ? 246 : 242;
    const gamma = lv >= 2 ? 4.4 : 2.8;
    const baseBuf = new Uint8ClampedArray(d.length);

    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a < 10) {
        baseBuf[i] = d[i]; baseBuf[i + 1] = d[i + 1]; baseBuf[i + 2] = d[i + 2]; baseBuf[i + 3] = a;
        continue;
      }
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum >= whiteThresh) {
        baseBuf[i] = 255; baseBuf[i + 1] = 255; baseBuf[i + 2] = 255; baseBuf[i + 3] = a;
      } else {
        const t = Math.max(0, Math.min(1, lum / whiteThresh));
        let newLum = 255 * Math.pow(t, gamma);
        if (lv >= 2 && newLum < 70) newLum *= 0.45;
        const scale = lum > 1 ? (newLum / lum) : 0;
        baseBuf[i] = Math.min(255, Math.round(r * scale));
        baseBuf[i + 1] = Math.min(255, Math.round(g * scale));
        baseBuf[i + 2] = Math.min(255, Math.round(b * scale));
        baseBuf[i + 3] = a;
      }
    }

    // 4 邻域暗部补强：温和加粗 1px 淡灰导线，同时避免 8 邻域把电路小字糊成黑块
    const mix = lv >= 2 ? 0.82 : 0.48;
    const lumBuf = new Uint8Array(total);
    for (let p = 0; p < total; p++) {
      const idx = p * 4;
      lumBuf[p] = Math.round(0.299 * baseBuf[idx] + 0.587 * baseBuf[idx + 1] + 0.114 * baseBuf[idx + 2]);
    }

    for (let y = 0; y < h; y++) {
      const yUp = y > 0 ? (y - 1) * w : y * w;
      const yCur = y * w;
      const yDn = y < h - 1 ? (y + 1) * w : y * w;
      for (let x = 0; x < w; x++) {
        const p = yCur + x;
        let minP = p;
        let minLum = lumBuf[p];
        const n1 = yUp + x;
        if (lumBuf[n1] < minLum) { minLum = lumBuf[n1]; minP = n1; }
        const n2 = yDn + x;
        if (lumBuf[n2] < minLum) { minLum = lumBuf[n2]; minP = n2; }
        if (x > 0) {
          const n3 = yCur + x - 1;
          if (lumBuf[n3] < minLum) { minLum = lumBuf[n3]; minP = n3; }
        }
        if (x < w - 1) {
          const n4 = yCur + x + 1;
          if (lumBuf[n4] < minLum) { minLum = lumBuf[n4]; minP = n4; }
        }
        const i = p * 4;
        if (minP !== p && minLum < 225) {
          const mi = minP * 4;
          d[i] = Math.round(baseBuf[i] * (1 - mix) + baseBuf[mi] * mix);
          d[i + 1] = Math.round(baseBuf[i + 1] * (1 - mix) + baseBuf[mi + 1] * mix);
          d[i + 2] = Math.round(baseBuf[i + 2] * (1 - mix) + baseBuf[mi + 2] * mix);
          d[i + 3] = baseBuf[i + 3];
        } else {
          d[i] = baseBuf[i];
          d[i + 1] = baseBuf[i + 1];
          d[i + 2] = baseBuf[i + 2];
          d[i + 3] = baseBuf[i + 3];
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  /** 根据归一化 bbox [x,y,w,h] 从原图 dataURL 裁剪出高清插图 dataURL（可选线条加深增强） */
  async function cropFigureFromImage(srcDataUrl, bbox, opts = {}) {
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
    const cctx = c.getContext('2d');
    cctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    if (opts && Number(opts.darken) > 0) {
      applyFigureDarken(cctx, sw, sh, Number(opts.darken));
    }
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
      const darken = Number(box.dataset.darken) || 0;
      const imgEl = box.querySelector('img.zt-fig-img');
      if (!src || !imgEl || bbox.length !== 4) continue;
      try {
        const cropped = await cropFigureFromImage(src, bbox, { darken });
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

  /** 将导出文本中的轻量 LaTeX 符号、Markdown 强调与 HTML 实体/标签转为易读排版字符（用于 PDF Canvas / Word / PPT） */
  function prettifyLatexForExport(str) {
    return String(str || '')
      .replace(/&emsp;?(?![a-zA-Z])/gi, '\u3000')
      .replace(/&ensp;?(?![a-zA-Z])/gi, ' ')
      .replace(/&nbsp;?(?![a-zA-Z])/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(?:div|p|center)(?:\s+[^>]*)?>/gi, '')
      .replace(/<\/?(?:u|sub|sup|b|i|strong|em)>/gi, '')
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, e) => cleanLatexExpr(e))
      .replace(/\$([^$\n]+?)\$/g, (_, e) => cleanLatexExpr(e))
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/^###\s+/gm, '')
      .replace(/^>\s+/gm, '');
  }

  function cleanLatexExpr(expr) {
    return String(expr || '')
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\mathrm\{([^}]*)\}/g, '$1')
      .replace(/\\varphi\b/g, 'φ')
      .replace(/\\Omega\b/g, 'Ω')
      .replace(/\\mu\b/g, 'μ')
      .replace(/\\times\b/g, '×')
      .replace(/\\cdot\b/g, '·')
      .replace(/\\leq\b|\\le\b/g, '≤')
      .replace(/\\geq\b|\\ge\b/g, '≥')
      .replace(/\\neq\b|\\ne\b/g, '≠')
      .replace(/\\approx\b/g, '≈')
      .replace(/\\pm\b/g, '±')
      .replace(/\\leftarrow\b|\\gets\b/g, '←')
      .replace(/\\rightarrow\b|\\to\b/g, '→')
      .replace(/\\cdots\b|\\dots\b/g, '…')
      .replace(/\\lfloor\b/g, '⌊')
      .replace(/\\rfloor\b/g, '⌋')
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
    // 预先裁剪题干中带 ![图示](bbox:...|width=XX|darken=N) 的配图，传给后端按设定宽度直接嵌入 Word
    const inlineFigures = {};
    for (const q of questions) {
      if (!q.image || !q.text) continue;
      const matches = [...q.text.matchAll(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)/g)];
      if (!matches.length) continue;
      inlineFigures[q.id] = [];
      for (const m of matches) {
        try {
          const fopts = parseFigureOpts(m[6]);
          const cropped = await cropFigureFromImage(q.image, [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])], { darken: fopts.darken });
          if (cropped) inlineFigures[q.id].push({ dataUrl: cropped, widthPct: fopts.widthPct });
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
    const pdfRawName = (options.title && options.title.trim()) || (options.fileName && options.fileName.trim()) || '试卷';
    const exportFileBase = options.showAnswer ? `${pdfRawName}-带答案` : pdfRawName;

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
      pg.ctx.fillStyle = '#0f172a';
      pg.ctx.font = `700 ${Math.round(ptToPx(11.5))}px ${headingFont}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.fillText(options.subtitle.trim(), pageW / 2, pg.y);
      pg.y += Math.round(ptToPx(17));
    }
    pg.ctx.strokeStyle = '#64748b';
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
      // 记录每个原子块/文字行之间的安全分页点（Y 坐标），确保超长题跨页时绝不拦腰切字
      const safeBreaks = [0];
      const markBreak = (y) => {
        const yy = Math.max(0, Math.round(y));
        if (yy > safeBreaks[safeBreaks.length - 1]) safeBreaks.push(yy);
      };
      // 预留顶部安全留白，防止 Microsoft YaHei 等中文字体在 textBaseline='top' 时上沿超出离屏画布 y=0 被裁切
      const topPad = Math.round(ptToPx(8));
      let curY = topPad;

      // 用临时测量上下文计算文本换行
      const measureCtx = document.createElement('canvas').getContext('2d');

      // 1. 题头编号与标签
      const numPrefix = options.showNumber ? `${idx + 1}. ` : '';
      ops.push({ type: 'text', x: 0, y: curY, text: `${numPrefix}[${q.subject} · ${q.question_type}]`, font: `700 ${Math.round(ptToPx(11))}px ${headingFont}`, color: '#0f172a' });
      curY += Math.round(ptToPx(18));

      const pushImageOp = async (dataUrl, maxWidthRatio, maxHeightCap) => {
        try {
          const img = await loadImg(dataUrl);
          const targetW = contentW * maxWidthRatio;
          const scale = Math.min(1.15, targetW / img.naturalWidth, maxHeightCap / img.naturalHeight);
          const fw = Math.round(img.naturalWidth * scale);
          const fh = Math.round(img.naturalHeight * scale);
          const xPos = Math.round((contentW - fw) / 2);
          markBreak(curY - 4);
          ops.push({ type: 'img', img, x: xPos, y: curY, w: fw, h: fh });
          curY += fh + 24;
          markBreak(curY - 4);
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
        for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
          const rawLn = rawLines[lineIdx];
          if (/^```/.test(rawLn.trim())) {
            inCode = !inCode;
            continue;
          }
          const figMatch = rawLn.trim().match(/^!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)$/);
          if (!inCode && figMatch && q.image) {
            const fopts = parseFigureOpts(figMatch[6]);
            const cropped = await cropFigureFromImage(q.image, [Number(figMatch[2]), Number(figMatch[3]), Number(figMatch[4]), Number(figMatch[5])], { darken: fopts.darken });
            const widthPct = fopts.widthPct;
            const ratio = 0.88 * (widthPct / 100);
            const hCap = Math.round(1060 * (widthPct / 100));
            if (cropped && await pushImageOp(cropped, ratio, Math.max(280, hCap))) {
              embeddedInlineFig = true;
            }
            continue;
          }
          if (!inCode) {
            const mdTbl = extractMarkdownTable(rawLines, lineIdx);
            if (mdTbl) {
              const tblFont = `700 ${Math.round(ptToPx(10))}px ${paperFont}`;
              const tblStroke = Math.round(ptToPx(10) * 0.024 * 10) / 10;
              measureCtx.font = tblFont;
              const minColW = Math.round(ptToPx(24));
              const rawWidths = new Array(mdTbl.colCount).fill(minColW);
              const cleanedRows = mdTbl.rows.map(r => r.map(c => prettifyLatexForExport(c)));
              cleanedRows.forEach(r => {
                r.forEach((cell, ci) => {
                  const w = Math.ceil(measureCtx.measureText(cell).width) + Math.round(ptToPx(12));
                  if (w > rawWidths[ci]) rawWidths[ci] = w;
                });
              });
              const totalRawW = rawWidths.reduce((s, w) => s + w, 0);
              const scaleW = totalRawW > contentW ? (contentW / totalRawW) : 1;
              const colWidths = rawWidths.map(w => Math.max(20, Math.floor(w * scaleW)));
              const tblW = colWidths.reduce((s, w) => s + w, 0);
              const rowH = Math.round(ptToPx(22));
              const tblH = rowH * cleanedRows.length;
              const startX = Math.max(0, Math.round((contentW - tblW) / 2));
              markBreak(curY - 4);
              ops.push({
                type: 'table',
                x: startX,
                y: curY + Math.round(ptToPx(4)),
                rows: cleanedRows,
                colWidths,
                rowH,
                font: tblFont,
                strokeWidth: tblStroke
              });
              curY += tblH + Math.round(ptToPx(10));
              markBreak(curY - 4);
              lineIdx = mdTbl.endIdx - 1;
              continue;
            }
            const optBlock = extractOptionBlock(rawLines, lineIdx);
            if (optBlock) {
              const fnt = `700 ${bodyPx}px ${paperFont}`;
              const bodyStroke = Math.round(bodyPx * 0.025 * 10) / 10;
              const colW = Math.round(contentW * 0.48);
              const col2X = Math.round(contentW * 0.51);
              measureCtx.font = fnt;
              const wrapOpt = (item) => {
                const res = [];
                for (const sub of item.lines) {
                  const leadMatch = sub.match(/^([ \t]+)/);
                  const lead = leadMatch ? leadMatch[1].replace(/\t/g, '    ') : '';
                  const cleaned = prettifyLatexForExport(sub.trimStart());
                  const leadW = lead ? measureCtx.measureText(lead).width : 0;
                  const wrapped = wrapLines(measureCtx, cleaned, Math.max(120, colW - leadW));
                  wrapped.forEach((wln, wi) => res.push({ text: wln, indentX: wi === 0 ? leadW : leadW }));
                }
                return res.length ? res : [{ text: '', indentX: 0 }];
              };
              for (let p = 0; p < optBlock.items.length; p += 2) {
                markBreak(curY - 4);
                const leftLines = wrapOpt(optBlock.items[p]);
                const rightLines = optBlock.items[p + 1] ? wrapOpt(optBlock.items[p + 1]) : [];
                leftLines.forEach((ln, li) => {
                  ops.push({ type: 'text', x: Math.round(ln.indentX), y: curY + li * bodyLineH, text: ln.text, font: fnt, color: '#000000', strokeWidth: bodyStroke });
                });
                rightLines.forEach((ln, li) => {
                  ops.push({ type: 'text', x: col2X + Math.round(ln.indentX), y: curY + li * bodyLineH, text: ln.text, font: fnt, color: '#000000', strokeWidth: bodyStroke });
                });
                curY += Math.max(leftLines.length, rightLines.length) * bodyLineH + Math.round(ptToPx(2));
              }
              markBreak(curY - 4);
              lineIdx = optBlock.endIdx - 1;
              continue;
            }
          }
          if (inCode) {
            markBreak(curY - 4);
            const boxMatch = rawLn.match(/^([ \t]*)\[方框(?:[：:]([^\]]*))?\][ \t]*$/);
            if (boxMatch) {
              const lead = boxMatch[1].replace(/\t/g, '    ');
              measureCtx.font = `700 ${codePx}px ${codeFont}`;
              const leadW = lead ? measureCtx.measureText(lead).width : 0;
              const boxW = Math.round(ptToPx(135));
              const boxH = Math.round(ptToPx(16));
              ops.push({
                type: 'box',
                x: Math.round(ptToPx(14) + leadW),
                y: curY + Math.round(ptToPx(2)),
                w: boxW,
                h: boxH,
                label: (boxMatch[2] || '').trim(),
                font: `700 ${codePx}px ${codeFont}`
              });
              curY += boxH + Math.round(ptToPx(6));
            } else {
              const codeFnt = `700 ${codePx}px ${codeFont}`;
              const baseX = Math.round(ptToPx(14));
              UNDERLINE_BLANK_RE.lastIndex = 0;
              if (UNDERLINE_BLANK_RE.test(rawLn)) {
                UNDERLINE_BLANK_RE.lastIndex = 0;
                measureCtx.font = codeFnt;
                let curX = baseX;
                let lastPos = 0;
                let m;
                while ((m = UNDERLINE_BLANK_RE.exec(rawLn)) !== null) {
                  const before = rawLn.slice(lastPos, m.index);
                  if (before) {
                    ops.push({ type: 'text', x: curX, y: curY, text: before, font: codeFnt, color: '#000000', strokeWidth: 0.6 });
                    curX += Math.round(measureCtx.measureText(before).width);
                  }
                  const lbl = (m[1] || m[2] || '').trim();
                  const lblW = measureCtx.measureText(lbl).width;
                  const blankW = Math.round(Math.max(ptToPx(64), lblW + ptToPx(34)));
                  ops.push({ type: 'underlineBlank', x: curX, y: curY, w: blankW, h: codePx, label: lbl, font: codeFnt, strokeWidth: 0.6 });
                  curX += blankW;
                  lastPos = m.index + m[0].length;
                }
                const tail = rawLn.slice(lastPos);
                if (tail) {
                  ops.push({ type: 'text', x: curX, y: curY, text: tail, font: codeFnt, color: '#000000', strokeWidth: 0.6 });
                }
              } else {
                ops.push({ type: 'text', x: baseX, y: curY, text: rawLn, font: codeFnt, color: '#000000', strokeWidth: 0.6 });
              }
              curY += codeLineH;
            }
          } else {
            const isCentered = /^\s*(?:<div\s+style="\s*text-align\s*:\s*center\s*;?\s*"\s*>|<p\s+(?:align="center"|style="\s*text-align\s*:\s*center\s*;?\s*")\s*>|<center>)/i.test(rawLn);
            const cleanLine = prettifyLatexForExport(rawLn);
            const fnt = `700 ${bodyPx}px ${paperFont}`;
            const bodyStroke = Math.round(bodyPx * 0.025 * 10) / 10;
            measureCtx.font = fnt;
            const wrapped = wrapLines(measureCtx, cleanLine, contentW - 4);
            for (const ln of wrapped) {
              markBreak(curY - 4);
              const lx = isCentered ? Math.max(0, Math.round((contentW - measureCtx.measureText(ln).width) / 2)) : 0;
              ops.push({ type: 'text', x: lx, y: curY, text: ln, font: fnt, color: '#000000', strokeWidth: bodyStroke });
              curY += bodyLineH;
            }
          }
        }
        curY += Math.round(ptToPx(6));
      }

      // 3. 仅在尚未识别为文字题时绘制原始整图（已识字纯代码/文字题不再重复附上原图）
      if (q.image && !embeddedInlineFig && !(q.text && q.text.trim())) {
        await pushImageOp(q.image, Number(options.scale) || 0.94, 1500);
      }

      // 4. 参考答案与解析
      if (options.showAnswer) {
        const ansStroke = Math.round(ansPx * 0.022 * 10) / 10;
        if (q.answer && q.answer.trim()) {
          const fnt = `700 ${ansPx}px ${paperFont}`;
          measureCtx.font = fnt;
          const ansLines = wrapLines(measureCtx, `【参考答案】${prettifyLatexForExport(q.answer.trim())}`, contentW - 4);
          for (const ln of ansLines) {
            markBreak(curY - 4);
            ops.push({ type: 'text', x: 0, y: curY, text: ln, font: fnt, color: '#065f46', strokeWidth: ansStroke });
            curY += ansLineH;
          }
        }
        if (q.answer_image) {
          await pushImageOp(q.answer_image, 0.85, 1100);
        }
        if (q.analysis && q.analysis.trim()) {
          const fnt = `700 ${ansPx}px ${paperFont}`;
          measureCtx.font = fnt;
          const cleanAna = prettifyLatexForExport(q.analysis.trim()).replace(/\n{3,}/g, '\n\n');
          const anaLines = wrapLines(measureCtx, `【题目理解】${cleanAna}`, contentW - 4);
          for (const ln of anaLines) {
            markBreak(curY - 4);
            ops.push({ type: 'text', x: 0, y: curY, text: ln, font: fnt, color: '#1e40af', strokeWidth: ansStroke });
            curY += ansLineH;
          }
        }
      }

      const totalH = Math.max(1, curY + Math.round(ptToPx(6)));
      markBreak(totalH);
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
          if (op.strokeWidth > 0) {
            // Windows 宋体本身无粗体字重，辅以轻量圆角描边消除细横线发淡的问题
            qctx.strokeStyle = op.color;
            qctx.lineWidth = op.strokeWidth;
            qctx.lineJoin = 'round';
            qctx.strokeText(op.text, op.x, op.y);
          }
          qctx.fillText(op.text, op.x, op.y);
        } else if (op.type === 'box') {
          qctx.strokeStyle = '#000000';
          qctx.lineWidth = 3;
          qctx.strokeRect(op.x, op.y, op.w, op.h);
          if (op.label) {
            qctx.fillStyle = '#000000';
            qctx.font = op.font;
            const prevAlign = qctx.textAlign;
            const prevBase = qctx.textBaseline;
            qctx.textAlign = 'center';
            qctx.textBaseline = 'middle';
            qctx.fillText(op.label, op.x + op.w / 2, op.y + op.h / 2);
            qctx.textAlign = prevAlign;
            qctx.textBaseline = prevBase;
          }
        } else if (op.type === 'underlineBlank') {
          qctx.fillStyle = '#000000';
          qctx.font = op.font;
          const prevAlign = qctx.textAlign;
          qctx.textAlign = 'center';
          if (op.strokeWidth > 0) {
            qctx.strokeStyle = '#000000';
            qctx.lineWidth = op.strokeWidth;
            qctx.lineJoin = 'round';
            qctx.strokeText(op.label, op.x + op.w / 2, op.y);
          }
          qctx.fillText(op.label, op.x + op.w / 2, op.y);
          qctx.textAlign = prevAlign;
          qctx.strokeStyle = '#000000';
          qctx.lineWidth = 3;
          const lineY = op.y + Math.round(op.h * 1.15);
          qctx.beginPath();
          qctx.moveTo(op.x + 2, lineY);
          qctx.lineTo(op.x + op.w - 2, lineY);
          qctx.stroke();
        } else if (op.type === 'table') {
          qctx.strokeStyle = '#000000';
          qctx.fillStyle = '#000000';
          qctx.lineWidth = 2.5;
          qctx.font = op.font;
          const prevAlign = qctx.textAlign;
          const prevBase = qctx.textBaseline;
          qctx.textAlign = 'center';
          qctx.textBaseline = 'middle';
          op.rows.forEach((row, ri) => {
            let cx = op.x;
            const cy = op.y + ri * op.rowH;
            row.forEach((cell, ci) => {
              const cw = op.colWidths[ci];
              qctx.strokeRect(cx, cy, cw, op.rowH);
              if (cell) {
                if (op.strokeWidth > 0) {
                  qctx.lineWidth = op.strokeWidth;
                  qctx.lineJoin = 'round';
                  qctx.strokeText(cell, cx + cw / 2, cy + op.rowH / 2);
                  qctx.lineWidth = 2.5;
                }
                qctx.fillText(cell, cx + cw / 2, cy + op.rowH / 2);
              }
              cx += cw;
            });
          });
          qctx.textAlign = prevAlign;
          qctx.textBaseline = prevBase;
        } else if (op.type === 'img') {
          qctx.drawImage(op.img, op.x, op.y, op.w, op.h);
        }
      }
      return { canvas: qc, safeBreaks };
    }

    const qGap = Math.round(ptToPx(6));

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const { canvas: qCanvas, safeBreaks } = await renderQuestionToCanvas(q, i);
      const qH = qCanvas.height;

      // 强制一题一页 或 整题防跨页（当前页剩余放不下整题，且整题不超过单页高度 -> 整题移至下一页页首）
      const remainingH = (pageH - margin) - pg.y;
      if (pg.hasItem && (options.onePerPage || (qH > remainingH && qH <= usablePageH))) {
        await flush();
        pg = newPageCanvas();
      }

      // 将整题（或超长单题按安全行间断点分页切片）绘制到 PDF 页面，杜绝把一行字或图片从中间切开
      let offsetY = 0;
      while (offsetY < qH) {
        let avail = (pageH - margin) - pg.y;
        if (avail < Math.round(ptToPx(24)) && pg.hasItem) {
          await flush();
          pg = newPageCanvas();
          avail = usablePageH;
        }
        let sliceH = qH - offsetY;
        if (sliceH > avail) {
          const maxEnd = offsetY + avail;
          let bestBreak = -1;
          for (let bi = safeBreaks.length - 1; bi >= 0; bi--) {
            if (safeBreaks[bi] > offsetY + 12 && safeBreaks[bi] <= maxEnd) {
              bestBreak = safeBreaks[bi];
              break;
            }
          }
          if (bestBreak > offsetY) {
            sliceH = bestBreak - offsetY;
          } else if (pg.hasItem) {
            // 当前页放不下这一个完整原子块（如大图/表格），整块移到下一页页首
            await flush();
            pg = newPageCanvas();
            continue;
          } else {
            sliceH = avail;
          }
        }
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

      const hasText = Boolean(q.text && q.text.trim());
      let figImg = hasText ? '' : (q.image || '');
      const figMatch = (q.text || '').match(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)/);
      if (figMatch && q.image) {
        const fopts = parseFigureOpts(figMatch[6]);
        const cropped = await cropFigureFromImage(q.image, [Number(figMatch[2]), Number(figMatch[3]), Number(figMatch[4]), Number(figMatch[5])], { darken: fopts.darken });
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
    parseFigureOpts,
    formatFigureTag,
    cropFigureFromImage,
    hydrateInlineFigures,
    exportWordDocx,
    exportPdf,
    exportPptx,
    exportZip
  };
})(window);
