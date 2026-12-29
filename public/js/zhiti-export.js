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

  /** 将擦除操作数组序列化为紧凑字符串（不含 | 与 )，安全存入 ![图示](bbox:...|erase=...)） */
  function serializeEraseOps(ops) {
    if (!Array.isArray(ops) || !ops.length) return '';
    const fmt = (n) => Number(n).toFixed(3).replace(/\.?0+$/, '') || '0';
    const parts = [];
    for (const op of ops) {
      if (!op) continue;
      if (op.type === 'rect') {
        const w = Math.max(0, Number(op.w) || 0);
        const h = Math.max(0, Number(op.h) || 0);
        if (w <= 0 || h <= 0) continue;
        parts.push(`r:${fmt(op.x)},${fmt(op.y)},${fmt(w)},${fmt(h)}`);
      } else if (op.type === 'brush' && Array.isArray(op.pts) && op.pts.length) {
        const r = Math.max(0.002, Number(op.r) || 0.02);
        const coords = [];
        for (const p of op.pts) {
          coords.push(fmt(p[0]), fmt(p[1]));
        }
        parts.push(`b:${fmt(r)}:${coords.join(',')}`);
      }
    }
    return parts.join(';');
  }

  /** 将 erase 字符串反序列化为擦除操作数组 */
  function parseEraseOps(eraseStr) {
    const raw = String(eraseStr || '').trim();
    if (!raw) return [];
    const ops = [];
    for (const item of raw.split(';')) {
      if (!item) continue;
      if (item.startsWith('r:')) {
        const nums = item.slice(2).split(',').map(Number);
        if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
          ops.push({ type: 'rect', x: nums[0], y: nums[1], w: nums[2], h: nums[3] });
        }
      } else if (item.startsWith('b:')) {
        const segs = item.slice(2).split(':');
        if (segs.length === 2) {
          const r = Number(segs[0]);
          const nums = segs[1].split(',').map(Number);
          if (Number.isFinite(r) && r > 0 && nums.length >= 2 && nums.every(Number.isFinite)) {
            const pts = [];
            for (let i = 0; i + 1 < nums.length; i += 2) {
              pts.push([nums[i], nums[i + 1]]);
            }
            if (pts.length) ops.push({ type: 'brush', r, pts });
          }
        }
      }
    }
    return ops;
  }

  /** 将擦除遮罩绘制到插图画布（纯白覆盖多余截取文字/噪点，始终在加深处理之后执行） */
  function applyFigureErase(ctx, w, h, eraseInput) {
    const ops = Array.isArray(eraseInput) ? eraseInput : parseEraseOps(eraseInput);
    if (!ops.length || w <= 0 || h <= 0) return;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const refDim = Math.max(w, h);
    for (const op of ops) {
      if (op.type === 'rect') {
        ctx.fillRect(op.x * w, op.y * h, op.w * w, op.h * h);
      } else if (op.type === 'brush' && op.pts && op.pts.length) {
        const radius = Math.max(1.5, op.r * refDim);
        if (op.pts.length === 1) {
          ctx.beginPath();
          ctx.arc(op.pts[0][0] * w, op.pts[0][1] * h, radius, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.lineWidth = radius * 2;
          ctx.beginPath();
          ctx.moveTo(op.pts[0][0] * w, op.pts[0][1] * h);
          for (let i = 1; i < op.pts.length; i++) {
            ctx.lineTo(op.pts[i][0] * w, op.pts[i][1] * h);
          }
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  /** 解析 ![图示](bbox:x,y,w,h|width=75|darken=1|erase=...) 的附加参数 */
  function parseFigureOpts(paramStr) {
    let widthPct = 100;
    let hasWidth = false;
    let darken = 0;
    let erase = '';
    const raw = String(paramStr || '');
    const wm = raw.match(/\|width=(\d+)/);
    if (wm) {
      widthPct = Math.max(25, Math.min(150, Number(wm[1])));
      hasWidth = true;
    }
    const dm = raw.match(/\|darken=(\d+)/);
    if (dm) {
      darken = Math.max(0, Math.min(2, Number(dm[1])));
    }
    const em = raw.match(/\|erase=([^|)]+)/);
    if (em) {
      erase = em[1].trim();
    }
    return { widthPct, hasWidth, darken, erase };
  }

  /** 按统一格式拼装内嵌图示标签（自动保留 width / darken / erase 参数） */
  function formatFigureTag(alt, coordsStr, opts = {}) {
    const parts = [`bbox:${String(coordsStr || '').trim()}`];
    if (opts.widthPct !== undefined && opts.widthPct !== null && (opts.hasWidth || Number(opts.widthPct) !== 100)) {
      const pct = Math.max(25, Math.min(150, Math.round(Number(opts.widthPct))));
      parts.push(`width=${pct}`);
    }
    const dk = Math.max(0, Math.min(2, Math.round(Number(opts.darken) || 0)));
    if (dk > 0) parts.push(`darken=${dk}`);
    const eraseStr = Array.isArray(opts.erase) ? serializeEraseOps(opts.erase) : String(opts.erase || '').trim();
    if (eraseStr) parts.push(`erase=${eraseStr}`);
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

  /**
   * 尝试将同一行内按顺序书写的多个选项（如 "A.3 B. 4 C. 5 D. 6" 或 "A.xxx  B.yyy"）拆分为独立项。
   * 自动跳过 HTML 标签与 KaTeX 公式内部，避免破坏标签或公式结构。
   */
  function splitInlineOptions(line, startLetterIdx) {
    const seq = ['A', 'B', 'C', 'D'];
    if (startLetterIdx >= seq.length || !matchOptionStart(line, seq[startLetterIdx])) return null;
    const str = String(line || '');
    const cutPoints = [{ letter: seq[startLetterIdx], start: 0 }];
    let nextIdx = startLetterIdx + 1;

    let i = 0;
    let katexDepth = 0;
    while (i < str.length && nextIdx < seq.length) {
      const ch = str[i];
      if (ch === '<') {
        const endTag = str.indexOf('>', i);
        if (endTag === -1) break;
        const tag = str.slice(i, endTag + 1);
        if (/^<span\b[^>]*class="[^"]*\bkatex\b/i.test(tag)) {
          katexDepth++;
        } else if (katexDepth > 0) {
          if (/^<span\b/i.test(tag) && !/\/>$/.test(tag)) katexDepth++;
          else if (/^<\/span\s*>/i.test(tag)) katexDepth--;
        }
        i = endTag + 1;
        continue;
      }
      if (katexDepth === 0 && /[ \t\u3000\u00A0]/.test(ch)) {
        let wsEnd = i;
        while (wsEnd < str.length && /[ \t\u3000\u00A0]/.test(str[wsEnd])) wsEnd++;
        const nextLetter = seq[nextIdx];
        const rest = str.slice(wsEnd);
        if (new RegExp(`^(?:[（(]${nextLetter}[)）]|${nextLetter}[.、．])`).test(rest)) {
          cutPoints.push({ letter: nextLetter, start: wsEnd, prevEnd: i });
          nextIdx++;
          i = wsEnd + 1;
          continue;
        }
        i = wsEnd;
        continue;
      }
      // 兼容 OCR 漏掉空格导致中文/标点/闭合标签直接粘连下一个选项（如 "A.春、夏、秋、冬B. 夏、秋、春、冬"）
      if (katexDepth === 0 && i > cutPoints[cutPoints.length - 1].start + 2) {
        const prevCh = str[i - 1];
        const nextLetter = seq[nextIdx];
        if (!/[A-Za-z0-9_.\u200B]/.test(prevCh) && new RegExp(`^(?:[（(]${nextLetter}[)）]|${nextLetter}[.、．])`).test(str.slice(i))) {
          cutPoints.push({ letter: nextLetter, start: i, prevEnd: i });
          nextIdx++;
          i++;
          continue;
        }
      }
      i++;
    }

    if (cutPoints.length <= 1) return null;
    const out = [];
    for (let k = 0; k < cutPoints.length; k++) {
      const segStart = cutPoints[k].start;
      const segEnd = k + 1 < cutPoints.length ? cutPoints[k + 1].prevEnd : str.length;
      out.push({ letter: cutPoints[k].letter, lines: [str.slice(segStart, segEnd).trim()] });
    }
    return out;
  }

  /** 识别连续的 A/B/C/D 选项块（支持同行连写及多行代码选项），用于两列排布 */
  function extractOptionBlock(lines, startIdx) {
    if (!matchOptionStart(lines[startIdx], 'A')) return null;
    const seq = ['A', 'B', 'C', 'D'];
    const firstSplit = splitInlineOptions(lines[startIdx], 0);
    const items = firstSplit ? firstSplit : [{ letter: 'A', lines: [lines[startIdx]] }];
    let expectedIdx = items.length;
    let lastWasInlineSplit = Boolean(firstSplit);
    let j = startIdx + 1;

    while (j < lines.length) {
      if (expectedIdx >= seq.length && lastWasInlineSplit) break;
      const ln = lines[j];
      if (isOptionBlockStopLine(ln)) break;

      if (expectedIdx < seq.length && matchOptionStart(ln, seq[expectedIdx])) {
        const rowSplit = splitInlineOptions(ln, expectedIdx);
        if (rowSplit) {
          items.push(...rowSplit);
          expectedIdx += rowSplit.length;
          lastWasInlineSplit = true;
        } else {
          items.push({ letter: seq[expectedIdx], lines: [ln] });
          expectedIdx++;
          lastWasInlineSplit = false;
        }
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

      if (lastWasInlineSplit) break;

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

    // 0.5 提取内嵌插图 ![alt](bbox:x,y,w,h) 或带参数 ![alt](bbox:x,y,w,h|width=65|darken=1|erase=...) 及旧版占位符
    src = src.replace(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)/g, (_, alt, x, y, w, h, paramStr) => {
      const idx = figureBlocks.length;
      const fopts = parseFigureOpts(paramStr);
      figureBlocks.push({ alt: alt || '图示', bbox: [Number(x), Number(y), Number(w), Number(h)], widthPct: fopts.widthPct, darken: fopts.darken, erase: fopts.erase });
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
      .replace(/^&gt; (.+)$/gm, '<div class="zt-md-quote">$1</div>')
      // 修正 Windows 微软雅黑中带圈数字（①-⑳）基线下沉问题，使其与英文字母及汉字垂直居中对齐
      .replace(/[\u2460-\u2473]/g, '<span class="zt-circled-num">$&</span>');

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
    const showFigureControls = opts.showFigureControls !== undefined
      ? Boolean(opts.showFigureControls)
      : Boolean(opts.questionId);
    html = html.replace(/\n?@@FIG_BLOCK_(\d+)@@\n?/g, (_, idxStr) => {
      const fig = figureBlocks[Number(idxStr)];
      if (!fig) return '';
      if (fig.bbox && fig.bbox.every(n => Number.isFinite(n)) && fig.bbox[2] > 0 && fig.bbox[3] > 0) {
        const bboxStr = fig.bbox.map(n => n.toFixed(4)).join(',');
        const pct = fig.widthPct || 100;
        const darken = fig.darken || 0;
        const eraseStr = fig.erase || '';
        const eraseCount = eraseStr ? parseEraseOps(eraseStr).length : 0;
        const actionsHtml = showFigureControls
          ? `<div class="zt-fig-actions"><span class="zt-fig-cap">${escapeHtml(fig.alt)}</span><div class="zt-fig-size-ctl">
              <span>显示大小</span>
              <input type="range" class="zt-fig-size-slider" min="25" max="150" step="5" value="${pct}" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" />
              <strong class="zt-fig-size-val">${pct}%</strong>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="50">50%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="75">75%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="100">100%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="125">125%</button>
              <button type="button" class="btn zt-fig-size-preset" data-size-qid="${opts.questionId}" data-size-idx="${idxStr}" data-size-val="150">150%</button>
            </div>
            <div class="zt-fig-darken-ctl" title="针对线条偏淡的电路图/扫描图加深增强，同步作用于预览与 Word/PDF/PPT 导出">
              <span>加深</span>
              <button type="button" class="btn zt-fig-darken-btn ${darken === 0 ? 'active' : ''}" data-darken-qid="${opts.questionId}" data-darken-idx="${idxStr}" data-darken-val="0">原图</button>
              <button type="button" class="btn zt-fig-darken-btn ${darken === 1 ? 'active' : ''}" data-darken-qid="${opts.questionId}" data-darken-idx="${idxStr}" data-darken-val="1">加深</button>
              <button type="button" class="btn zt-fig-darken-btn ${darken === 2 ? 'active' : ''}" data-darken-qid="${opts.questionId}" data-darken-idx="${idxStr}" data-darken-val="2">超深</button>
            </div>
            <button type="button" class="btn zt-fig-edit-btn ${eraseCount > 0 ? 'has-erase' : ''}" data-edit-fig-qid="${opts.questionId}" data-edit-fig-idx="${idxStr}" title="使用框选橡皮或画笔擦除图片中多余截取的文字、线条或边角">🧹 擦除编辑${eraseCount > 0 ? ` (${eraseCount})` : ''}</button>
            <button type="button" class="btn zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 调整裁剪框</button>
            <button type="button" class="btn btn-danger-soft zt-fig-del-btn" data-del-fig-qid="${opts.questionId}" data-del-fig-idx="${idxStr}">删除</button>
            <button type="button" class="btn zt-fig-from-paper-btn" data-paper-fig-qid="${opts.questionId}" data-paper-fig-idx="${idxStr}" title="从原试卷页面框选截取缺失的配图并插入本题">📄 从原卷补图</button></div>`
          : '';
        return `<div class="zt-fig-box"${qidAttr} data-fig-idx="${idxStr}" data-bbox="${bboxStr}" data-darken="${darken}" data-erase="${escapeHtml(eraseStr)}"><img class="zt-fig-img" style="width:${pct}%;" alt="${escapeHtml(fig.alt)}" />${actionsHtml}</div>`;
      }
      return `<div class="zt-fig-placeholder"${qidAttr} data-fig-idx="${idxStr}"><span>🖼 [${escapeHtml(fig.alt)}] 未指定裁剪区域${showFigureControls ? '' : '（请在详情页编辑）'}</span>${showFigureControls ? `<div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="btn btn-zt zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 从原图框选插图</button><button type="button" class="btn zt-fig-from-paper-btn" data-paper-fig-qid="${opts.questionId}" data-paper-fig-idx="${idxStr}">📄 从原卷补图</button><button type="button" class="btn btn-danger-soft zt-fig-del-btn" data-del-fig-qid="${opts.questionId}" data-del-fig-idx="${idxStr}">删除</button></div>` : ''}</div>`;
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
    if (opts && opts.erase) {
      applyFigureErase(cctx, sw, sh, opts.erase);
    }
    return c.toDataURL('image/png');
  }

  const inlineFigureCache = new Map();

  /** 批量将容器内带 data-bbox 的图示槽位并发裁剪并渲染为真实图片（带内存缓存） */
  async function hydrateInlineFigures(container, getImageByQid) {
    if (!container) return;
    const boxes = Array.from(container.querySelectorAll('.zt-fig-box[data-bbox]'));
    await Promise.all(boxes.map(async (box) => {
      const qid = Number(box.dataset.figQid);
      const src = typeof getImageByQid === 'function' ? getImageByQid(qid) : getImageByQid;
      const bboxRaw = box.dataset.bbox || '';
      const bbox = bboxRaw.split(',').map(Number);
      const darken = Number(box.dataset.darken) || 0;
      const erase = box.dataset.erase || '';
      const imgEl = box.querySelector('img.zt-fig-img');
      if (!src || !imgEl || bbox.length !== 4) return;
      const srcKey = src.length > 160 ? `d:${src.length}:${src.slice(-24)}` : src;
      const cacheKey = `${qid}|${srcKey}|${bboxRaw}|${darken}|${erase}`;
      const cached = inlineFigureCache.get(cacheKey);
      if (cached) {
        imgEl.src = cached;
        return;
      }
      try {
        const cropped = await cropFigureFromImage(src, bbox, { darken, erase });
        if (cropped) {
          if (inlineFigureCache.size >= 240) {
            const firstKey = inlineFigureCache.keys().next().value;
            inlineFigureCache.delete(firstKey);
          }
          inlineFigureCache.set(cacheKey, cropped);
          imgEl.src = cropped;
        }
      } catch (_) {}
    }));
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

  const LATEX_SYMBOLS = {
    varphi: 'φ', phi: 'φ', Phi: 'Φ', Omega: 'Ω', omega: 'ω',
    mu: 'μ', tau: 'τ', alpha: 'α', beta: 'β', gamma: 'γ', Gamma: 'Γ',
    delta: 'δ', Delta: 'Δ', theta: 'θ', Theta: 'Θ', lambda: 'λ',
    pi: 'π', eta: 'η', rho: 'ρ', sigma: 'σ', Sigma: 'Σ', epsilon: 'ε', varepsilon: 'ε',
    times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓',
    leq: '≤', le: '≤', leqslant: '≤', geq: '≥', ge: '≥', geqslant: '≥', neq: '≠', ne: '≠',
    gg: '≫', ll: '≪',
    approx: '≈', equiv: '≡', sim: '~', propto: '∝', infty: '∞',
    leftarrow: '←', gets: '←', rightarrow: '→', to: '→', leftrightarrow: '↔',
    Leftarrow: '⇐', Rightarrow: '⇒', Leftrightarrow: '⇔',
    uparrow: '↑', downarrow: '↓',
    cdots: '…', dots: '…', ldots: '…',
    lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
    in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩',
    oplus: '⊕', otimes: '⊗', odot: '⊙', land: '∧', lor: '∨', lnot: '¬', neg: '¬',
    blacktriangle: '▲', triangle: '△', bigtriangleup: '△', blacktriangledown: '▼', triangledown: '▽',
    blacksquare: '■', square: '□', bullet: '•', star: '★', bigstar: '★', diamond: '◇', blacklozenge: '◆',
    quad: '\u3000', qquad: '\u3000\u3000', enspace: '\u2002', thinspace: ' ', space: ' ',
    circ: '°', degree: '°', angle: '∠', perp: '⊥', parallel: '∥',
    bmod: ' mod ', mod: ' mod ',
    log: 'log', ln: 'ln', sin: 'sin', cos: 'cos', tan: 'tan', max: 'max', min: 'min',
    left: '', right: '', big: '', Big: '', bigg: '', Bigg: '',
    displaystyle: '', textstyle: '', limits: ''
  };

  const LATEX_UPRIGHT_WRAPPERS = new Set(['text', 'mathrm', 'textrm', 'operatorname', 'mathbf', 'textbf', 'mathsf']);
  const LATEX_ITALIC_WRAPPERS = new Set(['mathit', 'textit']);
  const LATEX_OVERLINE_WRAPPERS = new Set(['overline', 'bar']);
  const LATEX_UNDERLINE_WRAPPERS = new Set(['underline']);
  const LATEX_FRAC_CMDS = new Set(['frac', 'dfrac', 'tfrac']);

  function pushStyledSegment(out, text, style) {
    if (!text) return;
    const seg = {
      text,
      sub: Boolean(style.sub),
      sup: Boolean(style.sup),
      italic: Boolean(style.italic),
      underline: Boolean(style.underline),
      overline: Boolean(style.overline)
    };
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.sub === seg.sub &&
      prev.sup === seg.sup &&
      prev.italic === seg.italic &&
      prev.underline === seg.underline &&
      prev.overline === seg.overline
    ) {
      prev.text += seg.text;
    } else {
      out.push(seg);
    }
  }

  function readBracedGroup(str, startPos) {
    let i = startPos;
    while (i < str.length && str[i] === ' ') i++;
    if (i >= str.length || str[i] !== '{') return null;
    let depth = 1;
    let j = i + 1;
    while (j < str.length && depth > 0) {
      if (str[j] === '\\' && j + 1 < str.length) {
        j += 2;
        continue;
      }
      if (str[j] === '{') depth++;
      else if (str[j] === '}') depth--;
      j++;
    }
    if (depth === 0) {
      return { content: str.slice(i + 1, j - 1), nextPos: j };
    }
    return { content: str.slice(i + 1), nextPos: str.length };
  }

  function readLatexAtom(str, startPos) {
    let i = startPos;
    while (i < str.length && str[i] === ' ') i++;
    if (i >= str.length) return { content: '', nextPos: i };
    if (str[i] === '{') return readBracedGroup(str, i);
    if (str[i] === '\\') {
      const m = str.slice(i + 1).match(/^([a-zA-Z]+)/);
      if (m) {
        const cmd = m[1];
        let next = i + 1 + cmd.length;
        if (
          LATEX_UPRIGHT_WRAPPERS.has(cmd) ||
          LATEX_ITALIC_WRAPPERS.has(cmd) ||
          LATEX_OVERLINE_WRAPPERS.has(cmd) ||
          LATEX_UNDERLINE_WRAPPERS.has(cmd)
        ) {
          const grp = readBracedGroup(str, next);
          if (grp) return { content: str.slice(i, grp.nextPos), nextPos: grp.nextPos };
        }
        return { content: '\\' + cmd, nextPos: next };
      }
      if (i + 1 < str.length) return { content: str.slice(i, i + 2), nextPos: i + 2 };
    }
    return { content: str[i], nextPos: i + 1 };
  }

  function parseLatexToSegments(expr, style = {}, out = []) {
    const s = String(expr || '').trim();
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\') {
        if (i + 1 >= s.length) break;
        const nxt = s[i + 1];
        if (nxt === ',' || nxt === ';' || nxt === ':' || nxt === ' ') {
          pushStyledSegment(out, ' ', { ...style, italic: false });
          i += 2;
          continue;
        }
        if (nxt === '!') {
          i += 2;
          continue;
        }
        if (nxt === '{' || nxt === '}' || nxt === '%' || nxt === '_' || nxt === '&' || nxt === '#' || nxt === '$') {
          pushStyledSegment(out, nxt, { ...style, italic: false });
          i += 2;
          continue;
        }
        const m = s.slice(i + 1).match(/^([a-zA-Z]+)/);
        if (m) {
          const cmd = m[1];
          i += 1 + cmd.length;
          if (cmd === 'quad') {
            pushStyledSegment(out, '  ', { ...style, italic: false });
            continue;
          }
          if (cmd === 'qquad') {
            pushStyledSegment(out, '    ', { ...style, italic: false });
            continue;
          }
          if (LATEX_UPRIGHT_WRAPPERS.has(cmd)) {
            const grp = readLatexAtom(s, i);
            i = grp.nextPos;
            parseLatexToSegments(grp.content, { ...style, upright: true, italic: false }, out);
            continue;
          }
          if (LATEX_ITALIC_WRAPPERS.has(cmd)) {
            const grp = readLatexAtom(s, i);
            i = grp.nextPos;
            parseLatexToSegments(grp.content, { ...style, upright: false, forceItalic: true }, out);
            continue;
          }
          if (LATEX_OVERLINE_WRAPPERS.has(cmd)) {
            const grp = readLatexAtom(s, i);
            i = grp.nextPos;
            parseLatexToSegments(grp.content, { ...style, overline: true }, out);
            continue;
          }
          if (LATEX_UNDERLINE_WRAPPERS.has(cmd)) {
            const grp = readLatexAtom(s, i);
            i = grp.nextPos;
            parseLatexToSegments(grp.content, { ...style, underline: true }, out);
            continue;
          }
          if (LATEX_FRAC_CMDS.has(cmd)) {
            const num = readLatexAtom(s, i);
            const den = readLatexAtom(s, num.nextPos);
            i = den.nextPos;
            const numSegs = parseLatexToSegments(num.content, style, []);
            const denSegs = parseLatexToSegments(den.content, style, []);
            const numPlain = numSegs.map(x => x.text).join('');
            const denPlain = denSegs.map(x => x.text).join('');
            const wrapNum = /[+\-\s]/.test(numPlain);
            const wrapDen = /[+\-\s*/·×]/.test(denPlain);
            if (wrapNum) pushStyledSegment(out, '(', { ...style, italic: false });
            numSegs.forEach(sg => pushStyledSegment(out, sg.text, sg));
            if (wrapNum) pushStyledSegment(out, ')', { ...style, italic: false });
            pushStyledSegment(out, '/', { ...style, italic: false });
            if (wrapDen) pushStyledSegment(out, '(', { ...style, italic: false });
            denSegs.forEach(sg => pushStyledSegment(out, sg.text, sg));
            if (wrapDen) pushStyledSegment(out, ')', { ...style, italic: false });
            continue;
          }
          if (cmd === 'binom' || cmd === 'dbinom' || cmd === 'tbinom') {
            const top = readLatexAtom(s, i);
            const bot = readLatexAtom(s, top.nextPos);
            i = bot.nextPos;
            pushStyledSegment(out, 'C', { ...style, italic: false });
            parseLatexToSegments(top.content, { ...style, sub: true, sup: false }, out);
            parseLatexToSegments(bot.content, { ...style, sup: true, sub: false }, out);
            continue;
          }
          if (cmd === 'sqrt') {
            const grp = readLatexAtom(s, i);
            i = grp.nextPos;
            pushStyledSegment(out, '√', { ...style, italic: false });
            const inner = parseLatexToSegments(grp.content, style, []);
            const plain = inner.map(x => x.text).join('');
            const needParen = plain.length > 1;
            if (needParen) pushStyledSegment(out, '(', { ...style, italic: false });
            inner.forEach(sg => pushStyledSegment(out, sg.text, sg));
            if (needParen) pushStyledSegment(out, ')', { ...style, italic: false });
            continue;
          }
          if (Object.prototype.hasOwnProperty.call(LATEX_SYMBOLS, cmd)) {
            const sym = LATEX_SYMBOLS[cmd];
            if (sym) pushStyledSegment(out, sym, { ...style, italic: false });
            // LaTeX 符号命令后的单个分隔空格不输出为多余空白（如 \cdot B -> ·B），但保留单词函数名（\log n）与多箭头间隔
            if ((!sym || !/[a-zA-Z]$/.test(sym)) && s[i] === ' ' && s[i + 1] !== '\\') {
              i++;
            }
            continue;
          }
          pushStyledSegment(out, cmd, { ...style, italic: false });
          continue;
        }
        i += 1;
        continue;
      }

      if (ch === '_') {
        const grp = readLatexAtom(s, i + 1);
        i = grp.nextPos;
        parseLatexToSegments(grp.content, { ...style, sub: true, sup: false }, out);
        continue;
      }

      if (ch === '^') {
        const grp = readLatexAtom(s, i + 1);
        i = grp.nextPos;
        parseLatexToSegments(grp.content, { ...style, sup: true, sub: false }, out);
        continue;
      }

      if (ch === '{') {
        const grp = readBracedGroup(s, i);
        if (grp) {
          i = grp.nextPos;
          parseLatexToSegments(grp.content, style, out);
          continue;
        }
      }

      if (/[A-Za-z]/.test(ch)) {
        let j = i + 1;
        while (j < s.length && /[A-Za-z]/.test(s[j])) j++;
        const word = s.slice(i, j);
        // 数学公式中单字母变量（如 u_i、u_o、R_1、U_B、2^n）按真题惯例斜体，多字母缩写（VD、CC、CES、ref、pre）保持正体
        const useItalic = Boolean(!style.upright && (style.forceItalic || word.length === 1));
        pushStyledSegment(out, word, { ...style, italic: useItalic });
        i = j;
        continue;
      }

      pushStyledSegment(out, ch, { ...style, italic: false });
      i++;
    }
    return out;
  }

  /** 将普通文本中的裸电控下标（如未包 $ 的 u_i / u_o / u_0 / R_1 / V_{CC}）转为上下标段，且绝不误伤 lower_bound 等代码标识符 */
  const BARE_CIRCUIT_SUB_RE = /(?<![A-Za-z0-9_])([uUIRVCL])_(?:\{([^}]+)\}|([io0-9]|p[1-9]|P[1-9]|t[1-9]?|T[1-9]?|B|C|E|BE|CE|CES|CC|ref|REF|OM|VD|max|min))(?![A-Za-z0-9_])/g;

  function parsePlainChunkToSegments(chunk, style, out) {
    if (!chunk) return;
    BARE_CIRCUIT_SUB_RE.lastIndex = 0;
    let last = 0;
    let m;
    while ((m = BARE_CIRCUIT_SUB_RE.exec(chunk)) !== null) {
      if (m.index > last) {
        pushStyledSegment(out, chunk.slice(last, m.index), style);
      }
      pushStyledSegment(out, m[1], { ...style, italic: true });
      const subTxt = m[2] !== undefined ? m[2] : m[3];
      const subItalic = /^[a-zA-Z]$/.test(subTxt);
      pushStyledSegment(out, subTxt, { ...style, sub: true, sup: false, italic: subItalic });
      last = m.index + m[0].length;
    }
    if (last < chunk.length) {
      pushStyledSegment(out, chunk.slice(last), style);
    }
  }

  /** 将包含 $...$ / $$...$$ / <sub> / <sup> / <u> / Markdown 强调的文本解析为富文本排版段列表 */
  function parseRichTextToSegments(str, baseStyle = {}) {
    const normalized = String(str || '')
      .replace(/&emsp;?(?![a-zA-Z])/gi, '\u3000')
      .replace(/&ensp;?(?![a-zA-Z])/gi, ' ')
      .replace(/&nbsp;?(?![a-zA-Z])/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(?:div|p|center|b|i|strong|em)(?:\s+[^>]*)?>/gi, '')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/^###\s+/gm, '')
      .replace(/^>\s+/gm, '');

    const out = [];
    const tokenRe = /`([^`\n]+)`|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|<u>([\s\S]*?)<\/u>|<sub>([\s\S]*?)<\/sub>|<sup>([\s\S]*?)<\/sup>/gi;
    let last = 0;
    let m;
    while ((m = tokenRe.exec(normalized)) !== null) {
      if (m.index > last) {
        parsePlainChunkToSegments(normalized.slice(last, m.index), baseStyle, out);
      }
      if (m[1] !== undefined) {
        pushStyledSegment(out, m[1], { ...baseStyle, italic: false });
      } else if (m[2] !== undefined) {
        parseLatexToSegments(m[2], baseStyle, out);
      } else if (m[3] !== undefined) {
        parseLatexToSegments(m[3], baseStyle, out);
      } else if (m[4] !== undefined) {
        const inner = parseRichTextToSegments(m[4], { ...baseStyle, underline: true });
        inner.forEach(sg => pushStyledSegment(out, sg.text, sg));
      } else if (m[5] !== undefined) {
        const inner = parseRichTextToSegments(m[5], { ...baseStyle, sub: true, sup: false });
        inner.forEach(sg => pushStyledSegment(out, sg.text, sg));
      } else if (m[6] !== undefined) {
        const inner = parseRichTextToSegments(m[6], { ...baseStyle, sup: true, sub: false });
        inner.forEach(sg => pushStyledSegment(out, sg.text, sg));
      }
      last = m.index + m[0].length;
    }
    if (last < normalized.length) {
      parsePlainChunkToSegments(normalized.slice(last), baseStyle, out);
    }
    return out;
  }

  const UNICODE_SUB_MAP = {
    '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
    '+': '₊', '-': '₋', '=': '₌', '(': '₍', ')': '₎',
    a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ'
  };
  const UNICODE_SUP_MAP = {
    '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
    '+': '⁺', '-': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ'
  };

  /** 将导出文本中的 LaTeX 公式、Markdown 强调与 HTML 实体/标签转为纯文本易读字符（用于 PPT 等纯文本场景） */
  function prettifyLatexForExport(str) {
    const segs = parseRichTextToSegments(str);
    return segs.map(seg => {
      if (seg.sub) {
        const mapped = [...seg.text].map(c => UNICODE_SUB_MAP[c] || c).join('');
        return mapped;
      }
      if (seg.sup) {
        const allMapped = [...seg.text].every(c => Boolean(UNICODE_SUP_MAP[c]));
        return allMapped ? [...seg.text].map(c => UNICODE_SUP_MAP[c]).join('') : `^${seg.text}`;
      }
      return seg.text;
    }).join('');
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

  function getRichSegFont(seg, spec) {
    const size = (seg.sub || seg.sup) ? spec.subPx : spec.px;
    const italic = seg.italic ? 'italic ' : '';
    return `${italic}700 ${size}px ${spec.family}`;
  }

  function measureRichSegmentsWidth(ctx, segments, spec) {
    let w = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg || !seg.text) continue;
      ctx.font = getRichSegFont(seg, spec);
      w += ctx.measureText(seg.text).width;
      const next = segments[i + 1];
      if (seg.italic && !seg.sub && !seg.sup && next && !next.sub && !next.sup) {
        w += Math.round(spec.px * 0.05);
      }
    }
    return w;
  }

  function drawRichSegments(ctx, segments, x, y, spec, color) {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    let curX = x;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (!seg || !seg.text) continue;
      const isScript = Boolean(seg.sub || seg.sup);
      ctx.font = getRichSegFont(seg, spec);
      const drawY = seg.sub
        ? y + Math.round(spec.px * 0.40)
        : (seg.sup ? y - Math.round(spec.px * 0.10) : y);
      const sw = isScript ? spec.subStrokeWidth : spec.strokeWidth;
      if (sw > 0) {
        ctx.lineWidth = sw;
        ctx.strokeText(seg.text, curX, drawY);
      }
      ctx.fillText(seg.text, curX, drawY);
      const segW = ctx.measureText(seg.text).width;
      if (seg.underline) {
        const ulY = y + Math.round(spec.px * 1.08);
        ctx.lineWidth = Math.max(2, Math.round(spec.px * 0.055));
        ctx.beginPath();
        ctx.moveTo(curX, ulY);
        ctx.lineTo(curX + segW, ulY);
        ctx.stroke();
      }
      if (seg.overline) {
        const olY = y + Math.round(spec.px * 0.02);
        ctx.lineWidth = Math.max(2, Math.round(spec.px * 0.055));
        ctx.beginPath();
        ctx.moveTo(curX, olY);
        ctx.lineTo(curX + segW, olY);
        ctx.stroke();
      }
      curX += segW;
      const next = segments[i + 1];
      if (seg.italic && !isScript && next && !next.sub && !next.sup) {
        curX += Math.round(spec.px * 0.05);
      }
    }
  }

  function trimRichLineEnd(segs) {
    const out = segs.map(s => ({ ...s }));
    while (out.length) {
      const last = out[out.length - 1];
      if (last.sub || last.sup) break;
      last.text = last.text.replace(/[ \t]+$/, '');
      if (!last.text) out.pop();
      else break;
    }
    return out;
  }

  function trimRichLineStart(segs) {
    const out = segs.map(s => ({ ...s }));
    while (out.length) {
      const first = out[0];
      if (first.sub || first.sup) break;
      first.text = first.text.replace(/^[ \t]+/, '');
      if (!first.text) out.shift();
      else break;
    }
    return out;
  }

  /** 支持上下标、斜体、下划线、上划线的智能分词换行：基字符与上下标作为不可拆原子整体换行 */
  function wrapRichLines(ctx, segments, maxW, spec) {
    // 1. 按换行符拆分为段落
    const paras = [[]];
    for (const seg of segments) {
      if (!seg || !seg.text) continue;
      const parts = seg.text.split(/\r?\n/);
      parts.forEach((p, idx) => {
        if (idx > 0) paras.push([]);
        if (p) paras[paras.length - 1].push({ ...seg, text: p });
      });
    }

    const lines = [];
    for (const para of paras) {
      if (!para.length) {
        lines.push([]);
        continue;
      }
      // 2. 拆分为原子块（上下标自动粘附到前一个非空白原子上，避免 u 与下标 i 在行末被拆开）
      const atoms = [];
      for (const seg of para) {
        if (seg.sub || seg.sup) {
          const prevAtom = atoms[atoms.length - 1];
          if (prevAtom && !prevAtom.isSpace) {
            prevAtom.segs.push(seg);
          } else {
            atoms.push({ segs: [seg], isSpace: false });
          }
          continue;
        }
        const toks = seg.text.match(/[A-Za-z0-9_.\-+]+(?:℃|°C|Ω|kΩ|mA|V|Hz|mm)?|[\s]+|./g) || [seg.text];
        for (const tok of toks) {
          const isSpace = /^\s+$/.test(tok);
          atoms.push({ segs: [{ ...seg, text: tok }], isSpace });
        }
      }

      let curLine = [];
      for (const atom of atoms) {
        const testLine = curLine.concat(atom.segs);
        if (curLine.length > 0 && measureRichSegmentsWidth(ctx, testLine, spec) > maxW) {
          lines.push(trimRichLineEnd(curLine));
          curLine = atom.isSpace ? [] : trimRichLineStart(atom.segs);
        } else {
          curLine = testLine;
        }
      }
      if (curLine.length) lines.push(curLine);
    }
    return lines.length ? lines : [[]];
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
          const cropped = await cropFigureFromImage(q.image, [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])], { darken: fopts.darken, erase: fopts.erase });
          if (cropped) inlineFigures[q.id].push({ dataUrl: cropped, widthPct: fopts.widthPct });
        } catch (_) {}
      }
    }

    const datedOpts = {
      ...options,
      title: options.title && options.title.trim() ? withDateSuffix(options.title, ' ') : '',
      fileName: withDateSuffix((options.title && options.title.trim()) || (options.fileName && options.fileName.trim()) || '试卷', '_')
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
      pg.ctx.font = `700 ${Math.round(ptToPx(17))}px ${headingFont}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.textBaseline = 'top';
      pg.ctx.fillText(displayTitle, pageW / 2, pg.y);
      pg.y += Math.round(ptToPx(21));
    }
    if (options.subtitle && options.subtitle.trim()) {
      pg.ctx.fillStyle = '#0f172a';
      pg.ctx.font = `700 ${Math.round(ptToPx(11))}px ${headingFont}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.fillText(options.subtitle.trim(), pageW / 2, pg.y);
      pg.y += Math.round(ptToPx(15));
    }
    pg.ctx.strokeStyle = '#64748b';
    pg.ctx.lineWidth = 3;
    pg.ctx.beginPath();
    pg.ctx.moveTo(margin, pg.y);
    pg.ctx.lineTo(pageW - margin, pg.y);
    pg.ctx.stroke();
    pg.y += Math.round(ptToPx(10));
    pg.ctx.textAlign = 'left';

    const bodyPx = Math.round(ptToPx(10.5));   // 标准五号试卷正文 (~44px @ 300DPI)
    const bodyLineH = Math.round(ptToPx(14.5));
    const codePx = Math.round(ptToPx(9.8));
    const codeLineH = Math.round(ptToPx(13.8));
    const ansPx = Math.round(ptToPx(9.8));
    const ansLineH = Math.round(ptToPx(13.8));
    const tblPx = Math.round(ptToPx(9.8));
    const usablePageH = pageH - margin * 2;
    const makeFontSpec = (px, family, strokeWidth) => ({
      px,
      subPx: Math.round(px * 0.68),
      family,
      strokeWidth,
      subStrokeWidth: strokeWidth ? Math.round(strokeWidth * 0.65 * 10) / 10 : 0
    });
    const bodyFontSpec = makeFontSpec(bodyPx, paperFont, Math.round(bodyPx * 0.025 * 10) / 10);
    const ansFontSpec = makeFontSpec(ansPx, paperFont, Math.round(ansPx * 0.022 * 10) / 10);
    const tblFontSpec = makeFontSpec(tblPx, paperFont, Math.round(tblPx * 0.024 * 10) / 10);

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
      const topPad = Math.round(ptToPx(5));
      let curY = topPad;

      // 用临时测量上下文计算文本换行
      const measureCtx = document.createElement('canvas').getContext('2d');

      // 1. 题头编号与标签（附题库编号 #id，便于印刷后溯源校对）
      const numPrefix = options.showNumber ? `${idx + 1}. ` : '';
      ops.push({ type: 'text', x: 0, y: curY, text: `${numPrefix}[${q.subject} · ${q.question_type}]  #${q.id}`, font: `700 ${Math.round(ptToPx(10.5))}px ${headingFont}`, color: '#0f172a' });
      curY += Math.round(ptToPx(15.5));

      const pushImageOp = async (dataUrl, maxWidthRatio, maxHeightCap, maxScale = 0.95) => {
        try {
          const img = await loadImg(dataUrl);
          const targetW = contentW * Math.min(1.0, maxWidthRatio);
          const scale = Math.min(maxScale, targetW / img.naturalWidth, maxHeightCap / img.naturalHeight);
          const fw = Math.round(img.naturalWidth * scale);
          const fh = Math.round(img.naturalHeight * scale);
          const xPos = Math.round((contentW - fw) / 2);
          markBreak(curY - 4);
          ops.push({ type: 'img', img, x: xPos, y: curY, w: fw, h: fh });
          curY += fh + 16;
          markBreak(curY - 4);
          return true;
        } catch (_) {
          return false;
        }
      };

      let embeddedInlineFig = false;

      // 去除原试卷自带的题首编号（如 "7. "、"14."、"25．"），避免与组卷自动编号重复；成对并列小题（如 1. 与 2.）保留
      const stripLeadingQuestionNumber = (src) => {
        const s = String(src || '').replace(/\r\n/g, '\n').trim();
        if (!s) return s;
        const leadNumMatch = s.match(/^(\d{1,2})\s*[.．、]\s*/);
        if (leadNumMatch) {
          const firstNum = Number(leadNumMatch[1]);
          const nextNumRe = new RegExp(`(?:^|\\n)[ \\t]*${firstNum + 1}\\s*[.．、]\\s*\\S`);
          if (nextNumRe.test(s.slice(leadNumMatch[0].length))) return s;
          return s.slice(leadNumMatch[0].length);
        }
        return s.replace(/^第\s*\d{1,2}\s*题[：:.．、\s]*/, '');
      };

      // 2. 题干文字 + 代码块 + 内嵌配图
      if (q.text && q.text.trim()) {
        const compactText = stripLeadingQuestionNumber(q.text)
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
            const cropped = await cropFigureFromImage(q.image, [Number(figMatch[2]), Number(figMatch[3]), Number(figMatch[4]), Number(figMatch[5])], { darken: fopts.darken, erase: fopts.erase });
            const widthPct = fopts.widthPct;
            const userScale = Math.max(0.5, Math.min(1.0, Number(options.scale) || 0.92));
            const ratio = Math.min(1.0, 0.78 * userScale * (widthPct / 100));
            const hCap = Math.round(780 * userScale * (widthPct / 100));
            const maxImgScale = Math.max(0.95, 0.95 * (widthPct / 100));
            if (cropped && await pushImageOp(cropped, ratio, Math.max(240, hCap), maxImgScale)) {
              embeddedInlineFig = true;
            }
            continue;
          }
          if (!inCode) {
            const mdTbl = extractMarkdownTable(rawLines, lineIdx);
            if (mdTbl) {
              const minColW = Math.round(ptToPx(24));
              const rawWidths = new Array(mdTbl.colCount).fill(minColW);
              const cleanedRows = mdTbl.rows.map(r => r.map(c => parseRichTextToSegments(c)));
              cleanedRows.forEach(r => {
                r.forEach((cellSegs, ci) => {
                  const w = Math.ceil(measureRichSegmentsWidth(measureCtx, cellSegs, tblFontSpec)) + Math.round(ptToPx(12));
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
                fontSpec: tblFontSpec
              });
              curY += tblH + Math.round(ptToPx(10));
              markBreak(curY - 4);
              lineIdx = mdTbl.endIdx - 1;
              continue;
            }
            const optBlock = extractOptionBlock(rawLines, lineIdx);
            if (optBlock) {
              const fnt = `700 ${bodyPx}px ${paperFont}`;
              const colW = Math.round(contentW * 0.48);
              const col2X = Math.round(contentW * 0.51);
              measureCtx.font = fnt;
              const wrapOpt = (item) => {
                const res = [];
                for (const sub of item.lines) {
                  const leadMatch = sub.match(/^([ \t]+)/);
                  const lead = leadMatch ? leadMatch[1].replace(/\t/g, '    ') : '';
                  const segs = parseRichTextToSegments(sub.trimStart());
                  measureCtx.font = fnt;
                  const leadW = lead ? measureCtx.measureText(lead).width : 0;
                  const wrapped = wrapRichLines(measureCtx, segs, Math.max(120, colW - leadW), bodyFontSpec);
                  wrapped.forEach((wSegs) => res.push({ segments: wSegs, indentX: leadW }));
                }
                return res.length ? res : [{ segments: [], indentX: 0 }];
              };
              for (let p = 0; p < optBlock.items.length; p += 2) {
                markBreak(curY - 4);
                const leftLines = wrapOpt(optBlock.items[p]);
                const rightLines = optBlock.items[p + 1] ? wrapOpt(optBlock.items[p + 1]) : [];
                leftLines.forEach((ln, li) => {
                  ops.push({ type: 'richText', x: Math.round(ln.indentX), y: curY + li * bodyLineH, segments: ln.segments, fontSpec: bodyFontSpec, color: '#000000' });
                });
                rightLines.forEach((ln, li) => {
                  ops.push({ type: 'richText', x: col2X + Math.round(ln.indentX), y: curY + li * bodyLineH, segments: ln.segments, fontSpec: bodyFontSpec, color: '#000000' });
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
                font: `700 ${Math.round(bodyPx * 1.05)}px ${paperFont}`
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
                  const blankLabelFont = `700 ${Math.round(bodyPx * 1.08)}px ${paperFont}`;
                  measureCtx.font = blankLabelFont;
                  const lblW = measureCtx.measureText(lbl).width;
                  measureCtx.font = codeFnt;
                  const blankW = Math.round(Math.max(ptToPx(64), lblW + ptToPx(34)));
                  ops.push({ type: 'underlineBlank', x: curX, y: curY, w: blankW, h: codePx, label: lbl, font: blankLabelFont, strokeWidth: 0.9 });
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
          } else if (!rawLn.trim()) {
            // 空行仅保留轻量段间距，避免空行占满整行造成大片留白
            curY += Math.round(bodyLineH * 0.28);
            markBreak(curY - 4);
          } else {
            const isCentered = /^\s*(?:<div\s+style="\s*text-align\s*:\s*center\s*;?\s*"\s*>|<p\s+(?:align="center"|style="\s*text-align\s*:\s*center\s*;?\s*")\s*>|<center>)/i.test(rawLn);
            const segs = parseRichTextToSegments(rawLn);
            const wrapped = wrapRichLines(measureCtx, segs, contentW - 4, bodyFontSpec);
            for (const lnSegs of wrapped) {
              markBreak(curY - 4);
              const lx = isCentered ? Math.max(0, Math.round((contentW - measureRichSegmentsWidth(measureCtx, lnSegs, bodyFontSpec)) / 2)) : 0;
              ops.push({ type: 'richText', x: lx, y: curY, segments: lnSegs, fontSpec: bodyFontSpec, color: '#000000' });
              curY += bodyLineH;
            }
          }
        }
        curY += Math.round(ptToPx(4));
      }

      // 3. 仅在尚未识别为文字题时绘制原始整图（已识字纯代码/文字题不再重复附上原图）
      if (q.image && !embeddedInlineFig && !(q.text && q.text.trim())) {
        await pushImageOp(q.image, Number(options.scale) || 0.92, 1280);
      }

      // 记录题目主体（题干 + 配图 + 选项）结束位置，便于附带答案时避免因解析过长把整道题推至下一页
      const questionBodyEndY = curY;
      markBreak(questionBodyEndY);

      // 4. 参考答案与解析
      if (options.showAnswer) {
        if (q.answer && q.answer.trim()) {
          const ansSegs = [{ text: '【参考答案】', sub: false, sup: false, italic: false, underline: false, overline: false }]
            .concat(parseRichTextToSegments(q.answer.trim()));
          const ansLines = wrapRichLines(measureCtx, ansSegs, contentW - 4, ansFontSpec);
          for (const lnSegs of ansLines) {
            markBreak(curY - 4);
            ops.push({ type: 'richText', x: 0, y: curY, segments: lnSegs, fontSpec: ansFontSpec, color: '#065f46' });
            curY += ansLineH;
          }
        }
        if (q.answer_image) {
          await pushImageOp(q.answer_image, 0.85, 1100);
        }
        if (q.analysis && q.analysis.trim()) {
          const anaSegs = [{ text: '【题目理解】', sub: false, sup: false, italic: false, underline: false, overline: false }]
            .concat(parseRichTextToSegments(q.analysis.trim().replace(/\n{3,}/g, '\n\n')));
          const anaLines = wrapRichLines(measureCtx, anaSegs, contentW - 4, ansFontSpec);
          for (const lnSegs of anaLines) {
            markBreak(curY - 4);
            ops.push({ type: 'richText', x: 0, y: curY, segments: lnSegs, fontSpec: ansFontSpec, color: '#1e40af' });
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
        } else if (op.type === 'richText') {
          drawRichSegments(qctx, op.segments, op.x, op.y, op.fontSpec, op.color);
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
          const lblY = op.y - Math.round(op.h * 0.08);
          if (op.strokeWidth > 0) {
            qctx.strokeStyle = '#000000';
            qctx.lineWidth = op.strokeWidth;
            qctx.lineJoin = 'round';
            qctx.strokeText(op.label, op.x + op.w / 2, lblY);
          }
          qctx.fillText(op.label, op.x + op.w / 2, lblY);
          qctx.textAlign = prevAlign;
          qctx.strokeStyle = '#000000';
          qctx.lineWidth = 3;
          const lineY = op.y + Math.round(op.h * 1.18);
          qctx.beginPath();
          qctx.moveTo(op.x + 2, lineY);
          qctx.lineTo(op.x + op.w - 2, lineY);
          qctx.stroke();
        } else if (op.type === 'table') {
          op.rows.forEach((row, ri) => {
            let cx = op.x;
            const cy = op.y + ri * op.rowH;
            row.forEach((cellSegs, ci) => {
              const cw = op.colWidths[ci];
              qctx.strokeStyle = '#000000';
              qctx.lineWidth = 2.5;
              qctx.strokeRect(cx, cy, cw, op.rowH);
              if (cellSegs && cellSegs.length) {
                const cellW = measureRichSegmentsWidth(qctx, cellSegs, op.fontSpec);
                const drawX = cx + Math.max(4, Math.round((cw - cellW) / 2));
                const drawY = cy + Math.round((op.rowH - op.fontSpec.px) / 2);
                drawRichSegments(qctx, cellSegs, drawX, drawY, op.fontSpec, '#000000');
              }
              cx += cw;
            });
          });
        } else if (op.type === 'img') {
          qctx.drawImage(op.img, op.x, op.y, op.w, op.h);
        }
      }
      return { canvas: qc, safeBreaks, questionBodyEndY };
    }

    const qGap = Math.round(ptToPx(5));

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const { canvas: qCanvas, safeBreaks, questionBodyEndY } = await renderQuestionToCanvas(q, i);
      const qH = qCanvas.height;

      // 强制一题一页 或 整题防跨页；但若当前页仍有大块余白（>=40%）且题目主体（不含答案解析）可完整放下，则先排题目、解析顺延下一页，避免底部出现大片空白
      const remainingH = (pageH - margin) - pg.y;
      const canFitBodyWithBigSpace = Boolean(options.showAnswer) && remainingH >= usablePageH * 0.40 && questionBodyEndY <= remainingH;
      if (pg.hasItem && (options.onePerPage || (qH > remainingH && qH <= usablePageH && !canFitBodyWithBigSpace))) {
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
    const exportFileBase = withDateSuffix((options.title && options.title.trim()) || (options.fileName && options.fileName.trim()) || '试卷', '_');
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
        ? `第 ${i + 1} 题  |  ${q.subject} · ${q.question_type}  #${q.id}`
        : `${q.subject} · ${q.question_type}  #${q.id}`;
      slide.addText(header, {
        x: 0.5, y: 0.3, w: 12.3, h: 0.45,
        fontSize: 16, bold: true, color: 'C0562E', fontFace: 'Microsoft YaHei'
      });

      const hasText = Boolean(q.text && q.text.trim());
      let figImg = hasText ? '' : (q.image || '');
      const figMatch = (q.text || '').match(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)/);
      if (figMatch && q.image) {
        const fopts = parseFigureOpts(figMatch[6]);
        const cropped = await cropFigureFromImage(q.image, [Number(figMatch[2]), Number(figMatch[3]), Number(figMatch[4]), Number(figMatch[5])], { darken: fopts.darken, erase: fopts.erase });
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
    const exportFileBase = withDateSuffix((options.title && options.title.trim()) || (options.fileName && options.fileName.trim()) || '试卷', '_');
    const lines = [`# ${displayTitle}`, options.subtitle || '', ''];

    questions.forEach((q, idx) => {
      const no = String(idx + 1).padStart(2, '0');
      lines.push(`=== 第 ${idx + 1} 题 [${q.subject} / ${q.question_type} / #${q.id}] ===`);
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
    parseEraseOps,
    serializeEraseOps,
    applyFigureErase,
    applyFigureDarken,
    cropFigureFromImage,
    hydrateInlineFigures,
    exportWordDocx,
    exportPdf,
    exportPptx,
    exportZip
  };
})(window);
