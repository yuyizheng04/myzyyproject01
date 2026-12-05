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

    // 0.5 提取内嵌插图 ![alt](bbox:x,y,w,h) 或旧版占位符 > [图示] / [图示]
    src = src.replace(/!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\)/g, (_, alt, x, y, w, h) => {
      const idx = figureBlocks.length;
      figureBlocks.push({ alt: alt || '图示', bbox: [Number(x), Number(y), Number(w), Number(h)] });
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

    // 6. 还原内嵌图示插槽（由 hydrateInlineFigures 从原图实时裁剪填充）
    const qidAttr = opts.questionId ? ` data-fig-qid="${opts.questionId}"` : '';
    html = html.replace(/\n?@@FIG_BLOCK_(\d+)@@\n?/g, (_, idxStr) => {
      const fig = figureBlocks[Number(idxStr)];
      if (!fig) return '';
      if (fig.bbox && fig.bbox.every(n => Number.isFinite(n)) && fig.bbox[2] > 0 && fig.bbox[3] > 0) {
        const bboxStr = fig.bbox.map(n => n.toFixed(4)).join(',');
        return `<div class="zt-fig-box"${qidAttr} data-fig-idx="${idxStr}" data-bbox="${bboxStr}"><img class="zt-fig-img" alt="${escapeHtml(fig.alt)}" /><div class="zt-fig-actions"><span class="zt-fig-cap">${escapeHtml(fig.alt)}</span>${opts.questionId ? `<button type="button" class="btn zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 调整裁剪框</button>` : ''}</div></div>`;
      }
      return `<div class="zt-fig-placeholder"${qidAttr} data-fig-idx="${idxStr}"><span>🖼 [${escapeHtml(fig.alt)}] 未指定裁剪区域</span>${opts.questionId ? `<button type="button" class="btn btn-zt zt-fig-pick-btn" data-pick-fig-qid="${opts.questionId}" data-pick-fig-idx="${idxStr}">✂ 从原图框选插图</button>` : ''}</div>`;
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

  /** 将多行文本自动换行绘制到高分 Canvas */
  function wrapLines(ctx, text, maxW) {
    const out = [];
    const paras = String(text || '').split(/\r?\n/);
    for (const para of paras) {
      if (!para) { out.push(''); continue; }
      let line = '';
      for (const ch of para) {
        const test = line + ch;
        if (ctx.measureText(test).width > maxW && line) {
          out.push(line);
          line = ch;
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
    const resp = await fetch('/api/zhiti/export/docx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionIds: questions.map(q => q.id),
        options
      })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: '导出 Word 失败' }));
      throw new Error(err.error || '导出 Word 失败');
    }
    const blob = await resp.blob();
    triggerDownload(blob, `${sanitizeName(options.fileName || options.title)}.docx`);
  }

  // ==================== 2. 导出高清排版 PDF (.pdf) ====================
  async function exportPdf(questions, options) {
    if (!global.PDFLib) throw new Error('pdf-lib 未加载');
    const { PDFDocument } = global.PDFLib;
    const isLetter = options.pageSize === 'letter';
    const pageMm = isLetter ? { w: 215.9, h: 279.4 } : { w: 210, h: 297 };
    const dpi = 150;
    const pxPerMm = dpi / 25.4;
    const pageW = Math.round(pageMm.w * pxPerMm);
    const pageH = Math.round(pageMm.h * pxPerMm);
    const ptW = (pageMm.w * 72) / 25.4;
    const ptH = (pageMm.h * 72) / 25.4;
    const margin = Math.round((Number(options.margin) || 18) * pxPerMm);
    const contentW = pageW - margin * 2;
    const fontFamily = '"Microsoft YaHei", "PingFang SC", sans-serif';

    const pdf = await PDFDocument.create();

    function newPageCanvas() {
      const c = document.createElement('canvas');
      c.width = pageW;
      c.height = pageH;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pageW, pageH);
      return { c, ctx, y: margin, hasItem: false };
    }

    let pg = newPageCanvas();

    async function flush() {
      const jpgUrl = pg.c.toDataURL('image/jpeg', 0.92);
      const emb = await pdf.embedJpg(dataUrlToBytes(jpgUrl));
      const p = pdf.addPage([ptW, ptH]);
      p.drawImage(emb, { x: 0, y: 0, width: ptW, height: ptH });
      pg.c.width = 0; pg.c.height = 0;
    }

    // 试卷标题页眉
    if (options.title && options.title.trim()) {
      pg.ctx.fillStyle = '#0f172a';
      pg.ctx.font = `700 34px ${fontFamily}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.textBaseline = 'top';
      pg.ctx.fillText(options.title.trim(), pageW / 2, pg.y);
      pg.y += 46;
    }
    if (options.subtitle && options.subtitle.trim()) {
      pg.ctx.fillStyle = '#64748b';
      pg.ctx.font = `400 20px ${fontFamily}`;
      pg.ctx.textAlign = 'center';
      pg.ctx.fillText(options.subtitle.trim(), pageW / 2, pg.y);
      pg.y += 32;
    }
    pg.ctx.strokeStyle = '#cbd5e1';
    pg.ctx.lineWidth = 2;
    pg.ctx.beginPath();
    pg.ctx.moveTo(margin, pg.y);
    pg.ctx.lineTo(pageW - margin, pg.y);
    pg.ctx.stroke();
    pg.y += 28;
    pg.ctx.textAlign = 'left';

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (options.onePerPage && pg.hasItem) {
        await flush();
        pg = newPageCanvas();
      }

      const ensureSpace = async (needH) => {
        if (pg.y + needH > pageH - margin && pg.hasItem) {
          await flush();
          pg = newPageCanvas();
        }
      };

      // 题头编号与标签
      await ensureSpace(60);
      pg.ctx.fillStyle = '#0f172a';
      pg.ctx.font = `700 22px ${fontFamily}`;
      pg.ctx.textAlign = 'left';
      const numPrefix = options.showNumber ? `${i + 1}. ` : '';
      pg.ctx.fillText(`${numPrefix}[${q.subject} · ${q.question_type}]`, margin, pg.y);
      pg.y += 32;
      pg.hasItem = true;

      // 题干文字（支持 Markdown 代码块等宽缩进渲染）
      if (q.text && q.text.trim()) {
        const rawLines = q.text.trim().split(/\r?\n/);
        let inCode = false;
        for (const rawLn of rawLines) {
          if (/^```/.test(rawLn.trim())) {
            inCode = !inCode;
            continue;
          }
          if (inCode) {
            await ensureSpace(30);
            pg.ctx.fillStyle = '#0f172a';
            pg.ctx.font = `400 19px Consolas, "Courier New", monospace`;
            pg.ctx.fillText(rawLn, margin + 24, pg.y);
            pg.y += 27;
          } else {
            pg.ctx.font = `400 21px ${fontFamily}`;
            const wrapped = wrapLines(pg.ctx, rawLn, contentW);
            for (const ln of wrapped) {
              await ensureSpace(32);
              pg.ctx.fillStyle = '#1e293b';
              pg.ctx.font = `400 21px ${fontFamily}`;
              pg.ctx.fillText(ln, margin, pg.y);
              pg.y += 30;
            }
          }
        }
        pg.y += 8;
      }

      // 题目原图
      if (q.image) {
        try {
          const img = await loadImg(q.image);
          const scale = Math.min(1, (contentW * (Number(options.scale) || 0.92)) / img.naturalWidth);
          const drawW = Math.round(img.naturalWidth * scale);
          const drawH = Math.round(img.naturalHeight * scale);
          await ensureSpace(Math.min(drawH, pageH - margin * 2));
          const maxH = pageH - margin - pg.y;
          const fitScale = drawH > maxH ? maxH / drawH : 1;
          pg.ctx.drawImage(img, margin, pg.y, drawW * fitScale, drawH * fitScale);
          pg.y += Math.round(drawH * fitScale) + 16;
        } catch (_) {}
      }

      // 参考答案与解析
      if (options.showAnswer) {
        if (q.answer && q.answer.trim()) {
          pg.ctx.font = `400 20px ${fontFamily}`;
          const ansLines = wrapLines(pg.ctx, `【参考答案】${q.answer.trim()}`, contentW);
          for (const ln of ansLines) {
            await ensureSpace(30);
            pg.ctx.fillStyle = '#065f46';
            pg.ctx.font = `400 20px ${fontFamily}`;
            pg.ctx.fillText(ln, margin, pg.y);
            pg.y += 28;
          }
        }
        if (q.analysis && q.analysis.trim()) {
          pg.ctx.font = `400 19px ${fontFamily}`;
          const anaLines = wrapLines(pg.ctx, `【题目理解】${q.analysis.trim()}`, contentW);
          for (const ln of anaLines) {
            await ensureSpace(28);
            pg.ctx.fillStyle = '#1e40af';
            pg.ctx.font = `400 19px ${fontFamily}`;
            pg.ctx.fillText(ln, margin, pg.y);
            pg.y += 27;
          }
        }
      }

      pg.y += 26;
    }

    await flush();
    const bytes = await pdf.save();
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), `${sanitizeName(options.fileName || options.title)}.pdf`);
  }

  // ==================== 3. 导出一题一页 PPT (.pptx) ====================
  async function exportPptx(questions, options) {
    if (!global.PptxGenJS) throw new Error('PptxGenJS 未加载');
    const pptx = new global.PptxGenJS();
    pptx.layout = 'LAYOUT_16x9';
    pptx.title = options.title || '浙江高中技术试卷';

    // 封面页
    if (options.title && options.title.trim()) {
      const cover = pptx.addSlide();
      cover.background = { color: 'F8FAFC' };
      cover.addText(options.title.trim(), {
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

      let curY = 0.9;
      if (q.text && q.text.trim()) {
        slide.addText(q.text.trim(), {
          x: 0.5, y: curY, w: 12.3, h: q.image ? 2.4 : 4.2,
          fontSize: 16, color: '0F172A', valign: 'top', fontFace: 'Microsoft YaHei'
        });
        curY += q.image ? 2.5 : 4.3;
      }

      if (q.image) {
        slide.addImage({
          data: q.image,
          x: 0.7, y: curY, w: 7.5, h: 2.8,
          sizing: { type: 'contain', w: 7.5, h: 2.8 }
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
          q.answer ? `【参考答案】\n${q.answer}` : '',
          q.analysis ? `\n【题目理解】\n${q.analysis}` : ''
        ].filter(Boolean).join('\n');
        ansSlide.addText(bodyTxt, {
          x: 0.5, y: 1.0, w: 12.3, h: 5.8,
          fontSize: 16, color: '1E293B', valign: 'top', fontFace: 'Microsoft YaHei'
        });
      }
    }

    await pptx.writeFile({ fileName: `${sanitizeName(options.fileName || options.title)}.pptx` });
  }

  // ==================== 4. 导出题目原图与文本素材包 (.zip) ====================
  async function exportZip(questions, options) {
    if (!global.JSZip) throw new Error('JSZip 未加载');
    const zip = new global.JSZip();
    const lines = [`# ${options.title || '知题导出素材包'}`, options.subtitle || '', ''];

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
    triggerDownload(blob, `${sanitizeName(options.fileName || options.title)}_素材包.zip`);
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
