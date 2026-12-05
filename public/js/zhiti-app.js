/**
 * 知题（ZhiTi）AI 智能题库前端主模块
 * 包含：试卷导入（PDF/Word/图片）、交互式 SVG 框选切题（跨页多区域合并 + 答案框选）、
 * 智能题库（多维筛选 + KaTeX 公式 + AI 识题/批处理/推荐知识点/题目理解）、组卷导出（Word/PDF/PPT/ZIP）与 AI 设置。
 */
(function (global) {
  const { el, txt, iconMarkup } = global.SVGKit;
  const { renderMathHtml, hydrateInlineFigures, exportWordDocx, exportPdf, exportPptx, exportZip } = global.ZhiTiExport;

  const GRADES = ['高一', '高二', '高三', '七年级', '八年级', '九年级'];
  const SUBJECTS = ['技术', '信息技术', '通用技术', '其他'];
  const QUESTION_TYPES = ['单选题', '多选题', '填空题', '判断题', '解答题', '计算题', '实验题', '其他'];
  const DIFF_LABELS = { 1: '1★ 很容易', 2: '2★ 较容易', 3: '3★ 中等', 4: '4★ 较难', 5: '5★ 很难' };
  const PROVIDER_PRESETS = {
    deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', visionModel: '' },
    qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', visionModel: 'qwen-vl-max' },
    custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', visionModel: '' }
  };

  let pdfjsLibCache = null;
  async function getPdfJs() {
    if (pdfjsLibCache) return pdfjsLibCache;
    const mod = await import('/vendor/pdfjs/pdf.min.mjs');
    mod.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    pdfjsLibCache = mod;
    return mod;
  }

  function pdfDocParams(src) {
    const base = typeof src === 'string' ? { url: src } : { data: src };
    return {
      ...base,
      wasmUrl: '/vendor/pdfjs-wasm/',
      cMapUrl: '/vendor/pdfjs-cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs-fonts/',
      iccUrl: '/vendor/pdfjs-iccs/'
    };
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const zt = {
    tab: 'bank', // 'import' | 'cut' | 'bank' | 'export' | 'settings'
    papers: [],
    questions: [],
    knowledge: [],
    settings: null,
    stats: null,
    selectedIds: [], // 组卷导出篮题目 ID 列表（保序）
    exportCheckedIds: [], // 组卷篮内勾选用于批量移出的题目 ID
    filters: {
      q: '',
      subject: '全部',
      question_type: '全部',
      difficulty: '全部',
      knowledge: '全部',
      paper_id: '全部',
      unrecognized: false
    },
    // 切题状态
    cutPaperId: null,
    cutPage: 1,
    cutTotalPages: 1,
    cutZoom: 1.25,
    cutMode: 'question', // 'question' | 'answer'
    cutTargetQuestionId: null,
    cutPendingRegions: [], // [{ page, x, y, w, h, dataUrl, width, height }]
    cutPdfDoc: null,
    cutImgObj: null,
    cutCanvasW: 0,
    cutCanvasH: 0,
    // 导出选项
    exportOpts: {
      title: '浙江省高中技术选考专题训练卷',
      subtitle: '郑老师的技术课 × 知题 AI 智能题库',
      fileName: '浙江高中技术专题卷',
      pageSize: 'a4',
      margin: 18,
      scale: 0.92,
      showNumber: true,
      onePerPage: false,
      showAnswer: true
    },
    busy: false
  };

  let hostContainer = null;
  let toastFn = (m) => console.log(m);

  async function api(url, opts = {}) {
    const isForm = opts.body instanceof FormData;
    const headers = isForm ? {} : { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  async function refreshCoreData() {
    const [pRes, kRes, sRes] = await Promise.all([
      api('/api/zhiti/papers'),
      api('/api/zhiti/knowledge'),
      api('/api/zhiti/settings')
    ]);
    zt.papers = pRes.papers || [];
    zt.knowledge = kRes.knowledge || [];
    zt.settings = sRes.ai;
    zt.stats = sRes.stats;
    await refreshQuestions();
  }

  async function refreshQuestions() {
    const qs = new URLSearchParams();
    if (zt.filters.q) qs.set('q', zt.filters.q);
    if (zt.filters.subject !== '全部') qs.set('subject', zt.filters.subject);
    if (zt.filters.question_type !== '全部') qs.set('question_type', zt.filters.question_type);
    if (zt.filters.difficulty !== '全部') qs.set('difficulty', zt.filters.difficulty);
    if (zt.filters.knowledge !== '全部') qs.set('knowledge', zt.filters.knowledge);
    if (zt.filters.paper_id !== '全部') qs.set('paper_id', zt.filters.paper_id);
    if (zt.filters.unrecognized) qs.set('unrecognized', '1');
    const res = await api(`/api/zhiti/questions?${qs.toString()}`);
    zt.questions = res.questions || [];
  }

  function renderShell() {
    if (!hostContainer) return;
    const tabs = [
      { id: 'import', label: '试卷导入', icon: 'upload', badge: zt.papers.length },
      { id: 'cut', label: '框选切题', icon: 'scissors', badge: zt.cutPendingRegions.length || '' },
      { id: 'bank', label: '智能题库', icon: 'bank', badge: zt.questions.length },
      { id: 'export', label: '组卷导出', icon: 'export', badge: zt.selectedIds.length },
      { id: 'settings', label: 'AI 与设置', icon: 'settings', badge: '' }
    ];

    hostContainer.innerHTML = `
      <div class="zt-shell">
        <div class="zt-header-bar">
          <div>
            <div style="font-size:20px;font-weight:900;color:var(--text-primary);display:flex;align-items:center;gap:10px;">
              <span style="color:var(--zt-primary);">知题 · AI 智能题库</span>
              <span class="badge badge-neutral" style="font-weight:700;">本地 SQLite 持久化 · 服务端免跨域 AI 代理</span>
            </div>
            <div style="font-size:12.5px;color:var(--text-muted);margin-top:2px;">
              支持 PDF / Word / 图片导入、SVG 跨页框选切题、视觉大模型转文字+LaTeX 公式、多维检索与 Word / PDF / PPT / ZIP 导出
            </div>
          </div>

          <div class="zt-subtabs">
            ${tabs.map(t => `
              <button class="zt-subtab ${zt.tab === t.id ? 'active' : ''}" data-zt-tab="${t.id}">
                ${iconMarkup(t.icon)}
                <span>${t.label}</span>
                ${t.badge !== '' ? `<span class="zt-badge-count">${t.badge}</span>` : ''}
              </button>
            `).join('')}
          </div>
        </div>

        <div id="zt-tab-content"></div>
      </div>
    `;

    hostContainer.querySelectorAll('[data-zt-tab]').forEach(btn => {
      btn.addEventListener('click', async () => {
        zt.tab = btn.dataset.ztTab;
        window.history.replaceState({}, '', `/bank/${zt.tab}`);
        if (zt.tab === 'bank') await refreshQuestions();
        renderShell();
      });
    });

    const content = document.getElementById('zt-tab-content');
    if (zt.tab === 'import') renderImportView(content);
    else if (zt.tab === 'cut') renderCutView(content);
    else if (zt.tab === 'bank') renderBankView(content);
    else if (zt.tab === 'export') renderExportView(content);
    else if (zt.tab === 'settings') renderSettingsView(content);
  }

  // ==================== 1. 试卷导入视图 ====================
  function renderImportView(elRoot) {
    let pendingFile = null;
    let detectedPages = 1;
    let detectedType = 'pdf';

    elRoot.innerHTML = `
      <div class="zt-import-grid">
        <div class="zt-card">
          <h3 style="font-size:16px;font-weight:800;margin-bottom:12px;">导入新试卷（PDF / Word / 图片）</h3>
          <div class="zt-dropzone" id="zt-dropzone">
            <input type="file" id="zt-file-input" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" style="display:none;" />
            <div style="font-size:15px;font-weight:800;color:var(--zt-primary);margin-bottom:6px;">
              点击选择或拖拽试卷文件至此
            </div>
            <div id="zt-file-hint" style="font-size:12.5px;color:var(--text-muted);">
              支持 .pdf（自动解析页数）、.docx（Word 文档）、.png/.jpg 试卷照片，本地存储于 data/papers/
            </div>
          </div>

          <div class="zt-form-grid">
            <div class="zt-field full">
              <label>试卷名称 *</label>
              <input id="zt-p-title" type="text" placeholder="例如：2026年1月浙江省技术选考真题卷" />
            </div>
            <div class="zt-field">
              <label>学科 *</label>
              <select id="zt-p-subject">
                ${SUBJECTS.map(s => `<option value="${s}">${s}</option>`).join('')}
              </select>
            </div>
            <div class="zt-field">
              <label>年级</label>
              <select id="zt-p-grade">
                ${GRADES.map(g => `<option value="${g}" ${g === '高三' ? 'selected' : ''}>${g}</option>`).join('')}
              </select>
            </div>
            <div class="zt-field">
              <label>年份</label>
              <input id="zt-p-year" type="number" value="${new Date().getFullYear()}" />
            </div>
            <div class="zt-field">
              <label>总页数</label>
              <input id="zt-p-pages" type="number" value="1" min="1" />
            </div>
          </div>

          <button class="btn btn-zt" id="zt-btn-import" style="width:100%;justify-content:center;padding:11px;">
            ${iconMarkup('upload', '#fff')} 确认导入并开始切题
          </button>
        </div>

        <div class="zt-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
            <h3 style="font-size:16px;font-weight:800;">已导入试卷列表（${zt.papers.length} 份）</h3>
            <span style="font-size:12px;color:var(--text-muted);">随时回到任意试卷继续框选切题</span>
          </div>
          ${zt.papers.length === 0 ? `<div style="padding:36px;text-align:center;color:#94a3b8;">暂未导入试卷，请在左侧上传 PDF / Word / 图片试卷。</div>` : zt.papers.map(p => `
            <div class="zt-paper-item">
              <div>
                <div style="font-size:14.5px;font-weight:800;color:var(--text-primary);">${esc(p.title)}</div>
                <div class="zt-paper-meta">
                  <span class="badge ${p.subject === '通用技术' ? 'badge-gt' : 'badge-it'}">${esc(p.subject)}</span>
                  <span>${p.year} 年</span>
                  <span>${esc(p.grade)}</span>
                  <span>${String(p.source_type || 'pdf').toUpperCase()} · ${p.page_count} 页</span>
                  <span>已切出 <strong>${p.question_count || 0}</strong> 题</span>
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-shrink:0;">
                ${p.file_path ? `<button class="btn btn-zt" data-go-cut="${p.id}" style="padding:6px 12px;font-size:12.5px;">框选切题</button>` : `<span class="badge badge-neutral">示例集</span>`}
                <button class="btn btn-danger-soft" data-del-paper="${p.id}" style="padding:6px 10px;font-size:12.5px;">删除</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    const dz = document.getElementById('zt-dropzone');
    const fi = document.getElementById('zt-file-input');
    const hint = document.getElementById('zt-file-hint');
    const titleIn = document.getElementById('zt-p-title');
    const pagesIn = document.getElementById('zt-p-pages');

    async function handleFile(file) {
      if (!file) return;
      pendingFile = file;
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.docx')) detectedType = 'docx';
      else if (/\.(png|jpe?g|webp|bmp)$/.test(lower)) detectedType = 'image';
      else detectedType = 'pdf';

      titleIn.value = file.name.replace(/\.(pdf|docx|png|jpe?g|webp|bmp)$/i, '').replace(/[_-]+/g, ' ').trim();
      hint.innerHTML = `<strong style="color:var(--zt-primary);">已选择：${esc(file.name)}</strong>（${(file.size / 1024).toFixed(0)} KB）`;

      if (detectedType === 'pdf') {
        try {
          hint.innerHTML += ' · 正在解析 PDF 页数...';
          const pdfjs = await getPdfJs();
          const buf = await file.arrayBuffer();
          const doc = await pdfjs.getDocument(pdfDocParams(buf)).promise;
          detectedPages = doc.numPages;
          pagesIn.value = String(detectedPages);
          hint.innerHTML = `<strong style="color:#059669;">✓ 已解析 PDF：${esc(file.name)}（共 ${detectedPages} 页）</strong>`;
        } catch (err) {
          toastFn('PDF 页数解析提示：' + err.message);
        }
      } else {
        detectedPages = 1;
        pagesIn.value = '1';
      }
    }

    dz.addEventListener('click', () => fi.click());
    fi.addEventListener('change', () => handleFile(fi.files[0]));
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragging'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragging'));
    dz.addEventListener('drop', e => {
      e.preventDefault(); dz.classList.remove('dragging');
      handleFile(e.dataTransfer.files[0]);
    });

    document.getElementById('zt-btn-import').addEventListener('click', async () => {
      if (!pendingFile) { toastFn('请先选择一份 PDF / Word / 图片试卷文件'); return; }
      const title = titleIn.value.trim();
      if (!title) { toastFn('请填写试卷名称'); return; }
      const fd = new FormData();
      fd.append('file', pendingFile);
      fd.append('title', title);
      fd.append('subject', document.getElementById('zt-p-subject').value);
      fd.append('grade', document.getElementById('zt-p-grade').value);
      fd.append('year', document.getElementById('zt-p-year').value);
      fd.append('page_count', pagesIn.value);
      fd.append('source_type', detectedType);

      try {
        const { paper } = await api('/api/zhiti/papers', { method: 'POST', body: fd });
        toastFn(`「${paper.title}」导入成功！正在进入 SVG 框选切题...`);
        await refreshCoreData();
        zt.cutPaperId = paper.id;
        zt.cutPage = 1;
        zt.cutPendingRegions = [];
        zt.cutPdfDoc = null;
        zt.tab = 'cut';
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });

    elRoot.querySelectorAll('[data-go-cut]').forEach(btn => {
      btn.addEventListener('click', () => {
        zt.cutPaperId = Number(btn.dataset.goCut);
        zt.cutPage = 1;
        zt.cutPendingRegions = [];
        zt.cutPdfDoc = null;
        zt.tab = 'cut';
        renderShell();
      });
    });

    elRoot.querySelectorAll('[data-del-paper]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('确认删除该试卷记录及其本地原始文件？（已切出的题目会保留在题库中）')) return;
        await api(`/api/zhiti/papers/${btn.dataset.delPaper}`, { method: 'DELETE' });
        await refreshCoreData();
        toastFn('试卷已删除');
        renderShell();
      });
    });
  }

  // ==================== 2. 交互式 SVG 框选切题视图 ====================
  async function renderCutView(elRoot) {
    const cuttablePapers = zt.papers.filter(p => p.file_path);
    if (!zt.cutPaperId && cuttablePapers.length) {
      zt.cutPaperId = cuttablePapers[0].id;
    }
    const activePaper = cuttablePapers.find(p => p.id === zt.cutPaperId) || null;

    if (!activePaper) {
      elRoot.innerHTML = `
        <div class="zt-card" style="text-align:center;padding:56px 20px;">
          <h3 style="font-size:18px;font-weight:800;margin-bottom:8px;">请先导入一份 PDF / Word / 图片试卷</h3>
          <p style="font-size:13.5px;color:var(--text-muted);margin-bottom:18px;">导入后即可在此使用代码绘制的 SVG 框选层精准圈题、跨页拼接并自动入库。</p>
          <button class="btn btn-zt" id="zt-jump-import">前往导入试卷 →</button>
        </div>
      `;
      document.getElementById('zt-jump-import').addEventListener('click', () => { zt.tab = 'import'; renderShell(); });
      return;
    }

    elRoot.innerHTML = `
      <div class="zt-cut-layout">
        <div>
          <div class="zt-cut-toolbar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <select id="zt-cut-paper-sel" style="background:#1e293b;color:#fff;border:1px solid #475569;border-radius:8px;padding:6px 10px;font-size:12.5px;max-width:260px;">
                ${cuttablePapers.map(p => `<option value="${p.id}" ${p.id === activePaper.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}
              </select>
              <button class="btn btn-ghost-dark" id="zt-prev-pg">◀ 上一页</button>
              <span id="zt-pg-ind" style="font-family:var(--font-mono);font-size:12.5px;">第 ${zt.cutPage} / ${activePaper.page_count} 页</span>
              <button class="btn btn-ghost-dark" id="zt-next-pg">下一页 ▶</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <button class="btn btn-ghost-dark ${zt.cutMode === 'question' ? 'active' : ''}" id="zt-mode-q">框选题干</button>
              <button class="btn btn-ghost-dark ${zt.cutMode === 'answer' ? 'active' : ''}" id="zt-mode-a">框选答案</button>
              <button class="btn btn-ghost-dark" id="zt-zoom-out">－</button>
              <span style="font-family:var(--font-mono);font-size:12px;">${Math.round(zt.cutZoom * 100)}%</span>
              <button class="btn btn-ghost-dark" id="zt-zoom-in">＋</button>
            </div>
          </div>

          <div class="zt-cut-viewport" id="zt-cut-viewport">
            <div class="zt-canvas-stage" id="zt-canvas-stage">
              <canvas id="zt-page-canvas"></canvas>
              <div id="zt-docx-host" style="display:none;padding:24px;max-width:840px;color:#0f172a;"></div>
              <svg id="zt-crop-svg" class="zt-crop-svg"></svg>
            </div>
          </div>

          <div class="zt-cut-bottombar">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-ghost-dark" id="zt-first-pg-b" ${zt.cutPage <= 1 ? 'disabled' : ''}>⏮ 首页</button>
              <button class="btn btn-ghost-dark" id="zt-prev-pg-b" ${zt.cutPage <= 1 ? 'disabled' : ''}>◀ 上一页</button>
              <span style="display:inline-flex;align-items:center;gap:6px;font-family:var(--font-mono);font-size:12.5px;">
                第 <input type="number" id="zt-pg-jump" class="zt-page-jump-input" min="1" max="${activePaper.page_count}" value="${zt.cutPage}" /> / <span id="zt-pg-total-b">${activePaper.page_count}</span> 页
              </span>
              <button class="btn btn-ghost-dark" id="zt-jump-btn">跳转</button>
              <button class="btn btn-ghost-dark" id="zt-next-pg-b" ${zt.cutPage >= activePaper.page_count ? 'disabled' : ''}>下一页 ▶</button>
              <button class="btn btn-ghost-dark" id="zt-last-pg-b" ${zt.cutPage >= activePaper.page_count ? 'disabled' : ''}>末页 ⏭</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <button class="btn btn-ghost-dark" id="zt-scroll-top-b">↑ 回到页首</button>
            </div>
          </div>
        </div>

        <aside class="zt-card">
          <h3 style="font-size:15.5px;font-weight:800;margin-bottom:8px;">
            ${zt.cutMode === 'question' ? '待合并题干选区（支持跨页多选）' : '框选参考答案区域'}
          </h3>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:14px;">
            在左侧试卷页面按住鼠标左键拖动即可绘制 SVG 选区框。可翻页继续框选多个区域，保存时自动纵向拼接为一张高清题图。
          </p>

          ${zt.cutMode === 'question' ? `
            <div class="zt-form-grid" style="margin-bottom:12px;">
              <div class="zt-field">
                <label>题型</label>
                <select id="zt-cut-qtype">${QUESTION_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}</select>
              </div>
              <div class="zt-field">
                <label>难度</label>
                <select id="zt-cut-diff">${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${d === 3 ? 'selected' : ''}>${DIFF_LABELS[d]}</option>`).join('')}</select>
              </div>
            </div>
          ` : `
            <div class="zt-field" style="margin-bottom:12px;">
              <label>将答案图绑定到题目</label>
              <select id="zt-cut-ans-target">
                ${zt.questions.slice(0, 30).map(q => `<option value="${q.id}" ${q.id === zt.cutTargetQuestionId ? 'selected' : ''}>#${q.id} [${esc(q.question_type)}] ${esc((q.text || '图片题').slice(0, 18))}</option>`).join('')}
              </select>
            </div>
          `}

          <div id="zt-region-list" style="max-height:240px;overflow-y:auto;margin-bottom:14px;">
            ${zt.cutPendingRegions.length === 0
              ? `<div style="padding:18px;text-align:center;color:#94a3b8;font-size:12.5px;border:1px dashed #cbd5e1;border-radius:10px;">尚未框选区域，请在左侧试卷上拖拽画框</div>`
              : zt.cutPendingRegions.map((r, i) => `
                <div class="zt-region-chip">
                  <span>选区 #${i + 1}（第 ${r.page} 页 · ${r.width}×${r.height}px）</span>
                  <button class="btn btn-danger-soft" data-rm-reg="${i}" style="padding:2px 8px;font-size:11.5px;">移除</button>
                </div>
              `).join('')}
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <button class="btn btn-zt" id="zt-save-cut" style="justify-content:center;">
              ${zt.cutMode === 'question' ? '✓ 合并保存为一道新题' : '✓ 绑定为该题参考答案图'}
            </button>
            <button class="btn" id="zt-clear-cut" style="justify-content:center;">清空待选区域</button>
          </div>
        </aside>
      </div>
    `;

    // 绑定控制栏事件
    document.getElementById('zt-cut-paper-sel').addEventListener('change', (e) => {
      zt.cutPaperId = Number(e.target.value);
      zt.cutPage = 1;
      zt.cutPendingRegions = [];
      zt.cutPdfDoc = null;
      renderShell();
    });
    document.getElementById('zt-mode-q').addEventListener('click', () => { zt.cutMode = 'question'; zt.cutPendingRegions = []; renderShell(); });
    document.getElementById('zt-mode-a').addEventListener('click', () => { zt.cutMode = 'answer'; zt.cutPendingRegions = []; renderShell(); });
    document.getElementById('zt-zoom-in').addEventListener('click', () => { zt.cutZoom = Math.min(2.2, +(zt.cutZoom + 0.2).toFixed(2)); renderShell(); });
    document.getElementById('zt-zoom-out').addEventListener('click', () => { zt.cutZoom = Math.max(0.7, +(zt.cutZoom - 0.2).toFixed(2)); renderShell(); });
    const goToPage = (target) => {
      const maxP = Math.max(1, zt.cutTotalPages || activePaper.page_count || 1);
      const next = Math.max(1, Math.min(maxP, Math.floor(Number(target) || 1)));
      if (next !== zt.cutPage) {
        zt.cutPage = next;
        renderShell();
      }
    };
    document.getElementById('zt-prev-pg').addEventListener('click', () => goToPage(zt.cutPage - 1));
    document.getElementById('zt-next-pg').addEventListener('click', () => goToPage(zt.cutPage + 1));
    document.getElementById('zt-first-pg-b').addEventListener('click', () => goToPage(1));
    document.getElementById('zt-prev-pg-b').addEventListener('click', () => goToPage(zt.cutPage - 1));
    document.getElementById('zt-next-pg-b').addEventListener('click', () => goToPage(zt.cutPage + 1));
    document.getElementById('zt-last-pg-b').addEventListener('click', () => goToPage(zt.cutTotalPages || activePaper.page_count));
    const jumpIn = document.getElementById('zt-pg-jump');
    document.getElementById('zt-jump-btn').addEventListener('click', () => goToPage(jumpIn.value));
    jumpIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') goToPage(jumpIn.value); });
    document.getElementById('zt-scroll-top-b').addEventListener('click', () => {
      const vp = document.getElementById('zt-cut-viewport');
      if (vp) vp.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('zt-clear-cut').addEventListener('click', () => { zt.cutPendingRegions = []; renderShell(); });
    elRoot.querySelectorAll('[data-rm-reg]').forEach(btn => {
      btn.addEventListener('click', () => {
        zt.cutPendingRegions.splice(Number(btn.dataset.rmReg), 1);
        renderShell();
      });
    });

    // 保存切题（纵向拼接多区域）
    document.getElementById('zt-save-cut').addEventListener('click', async () => {
      if (!zt.cutPendingRegions.length) { toastFn('请先在试卷页面拖拽框选至少一个区域'); return; }
      const stitched = await stitchRegions(zt.cutPendingRegions);

      try {
        if (zt.cutMode === 'question') {
          const qtype = document.getElementById('zt-cut-qtype').value;
          const diff = Number(document.getElementById('zt-cut-diff').value);
          const { question } = await api('/api/zhiti/questions', {
            method: 'POST',
            body: JSON.stringify({
              paper_id: activePaper.id,
              subject: activePaper.subject,
              image: stitched,
              regions: zt.cutPendingRegions.map(({ page, x, y, w, h }) => ({ page, x, y, w, h })),
              question_type: qtype,
              difficulty: diff
            })
          });
          zt.cutTargetQuestionId = question.id;
          zt.cutPendingRegions = [];
          await refreshCoreData();
          toastFn(`✓ 已切出第 #${question.id} 题并存入 SQLite！可在「智能题库」中使用 AI 一键转文字公式`);
          renderShell();
        } else {
          const targetSel = document.getElementById('zt-cut-ans-target');
          const targetId = targetSel ? Number(targetSel.value) : null;
          if (!targetId) { toastFn('请先切出一道题目再绑定答案图'); return; }
          await api(`/api/zhiti/questions/${targetId}`, {
            method: 'PATCH',
            body: JSON.stringify({ answer_image: stitched })
          });
          zt.cutPendingRegions = [];
          await refreshCoreData();
          toastFn(`✓ 参考答案图已绑定到题目 #${targetId}`);
          renderShell();
        }
      } catch (err) {
        toastFn(err.message);
      }
    });

    // 渲染试卷当前页并挂载 SVG 框选层
    await mountPaperPageCanvas(activePaper);
  }

  async function stitchRegions(regions) {
    const imgs = await Promise.all(regions.map(r => new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = r.dataUrl;
    })));
    const maxW = Math.max(...imgs.map(im => im.naturalWidth), 1);
    const gap = 10;
    const totalH = imgs.reduce((s, im) => s + im.naturalHeight, 0) + gap * Math.max(0, imgs.length - 1);
    const c = document.createElement('canvas');
    c.width = maxW;
    c.height = totalH;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, maxW, totalH);
    let y = 0;
    for (const im of imgs) {
      ctx.drawImage(im, 0, y);
      y += im.naturalHeight + gap;
    }
    return c.toDataURL('image/png');
  }

  async function mountPaperPageCanvas(paper) {
    const canvas = document.getElementById('zt-page-canvas');
    const docxHost = document.getElementById('zt-docx-host');
    const cropSvg = document.getElementById('zt-crop-svg');
    const pgInd = document.getElementById('zt-pg-ind');
    if (!canvas || !cropSvg) return;

    const fileUrl = `/api/zhiti/papers/${paper.id}/file`;

    try {
      if (paper.source_type === 'pdf') {
        const pdfjs = await getPdfJs();
        if (!zt.cutPdfDoc || zt.cutPdfDoc._paperId !== paper.id) {
          const doc = await pdfjs.getDocument(pdfDocParams(fileUrl)).promise;
          doc._paperId = paper.id;
          zt.cutPdfDoc = doc;
        }
        zt.cutTotalPages = zt.cutPdfDoc.numPages;
        zt.cutPage = Math.min(zt.cutPage, zt.cutTotalPages);
        if (pgInd) pgInd.textContent = `第 ${zt.cutPage} / ${zt.cutTotalPages} 页`;
        const pgJump = document.getElementById('zt-pg-jump');
        const pgTotalB = document.getElementById('zt-pg-total-b');
        if (pgJump) { pgJump.max = String(zt.cutTotalPages); pgJump.value = String(zt.cutPage); }
        if (pgTotalB) pgTotalB.textContent = String(zt.cutTotalPages);

        const page = await zt.cutPdfDoc.getPage(zt.cutPage);
        const viewport = page.getViewport({ scale: zt.cutZoom });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        setupSvgCropLayer(cropSvg, canvas);
      } else if (paper.source_type === 'image') {
        zt.cutTotalPages = 1;
        if (pgInd) pgInd.textContent = `第 1 / 1 页`;
        const img = await new Promise((res, rej) => {
          const im = new Image();
          im.onload = () => res(im);
          im.onerror = rej;
          im.src = fileUrl;
        });
        canvas.width = Math.round(img.naturalWidth * zt.cutZoom * 0.75);
        canvas.height = Math.round(img.naturalHeight * zt.cutZoom * 0.75);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setupSvgCropLayer(cropSvg, canvas);
      } else if (paper.source_type === 'docx') {
        canvas.style.display = 'none';
        cropSvg.style.display = 'none';
        docxHost.style.display = 'block';
        const resp = await fetch(fileUrl);
        const buf = await resp.arrayBuffer();
        docxHost.innerHTML = '<div style="padding:10px;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;margin-bottom:12px;font-size:12.5px;color:#9a3412;">已使用 docx-preview 渲染 Word 试卷。建议直接复制文本到「智能题库 → 手动建题」或导出 PDF 后进行高精度框选切图。</div><div id="zt-docx-body"></div>';
        if (global.docx && global.docx.renderAsync) {
          await global.docx.renderAsync(buf, document.getElementById('zt-docx-body'));
        }
      }
    } catch (err) {
      toastFn('加载试卷页面失败：' + err.message);
    }
  }

  /** 代码绘制交互式 SVG 框选层（高对比彩色十字准星引导线 + 实时选区虚线 + 尺寸标注 + 已有选区编号） */
  function setupSvgCropLayer(svgEl, sourceCanvas) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svgEl.style.width = `${w}px`;
    svgEl.style.height = `${h}px`;
    svgEl.classList.toggle('mode-answer', zt.cutMode === 'answer');

    const guideColor = zt.cutMode === 'answer' ? '#10b981' : '#ef4444';
    const guideAccent = zt.cutMode === 'answer' ? '#059669' : '#2563eb';

    function redrawOverlay(draftRect = null, hoverPt = null) {
      svgEl.innerHTML = '';

      // 实时彩色十字引导线（彻底避免与白纸黑字混淆）
      if (hoverPt) {
        el('line', { x1: 0, y1: hoverPt.y, x2: w, y2: hoverPt.y, stroke: guideColor, 'stroke-width': 1.2, 'stroke-dasharray': '6 5', opacity: 0.72, 'pointer-events': 'none' }, svgEl);
        el('line', { x1: hoverPt.x, y1: 0, x2: hoverPt.x, y2: h, stroke: guideColor, 'stroke-width': 1.2, 'stroke-dasharray': '6 5', opacity: 0.72, 'pointer-events': 'none' }, svgEl);
        el('circle', { cx: hoverPt.x, cy: hoverPt.y, r: 5, fill: 'none', stroke: guideAccent, 'stroke-width': 1.8, opacity: 0.9, 'pointer-events': 'none' }, svgEl);
      }

      // 绘制当前页已加入待合并列表的选区
      zt.cutPendingRegions.forEach((r, idx) => {
        if (r.page !== zt.cutPage) return;
        const rx = r.x * w, ry = r.y * h, rw = r.w * w, rh = r.h * h;
        el('rect', {
          x: rx, y: ry, width: rw, height: rh,
          fill: zt.cutMode === 'answer' ? 'rgba(16,185,129,0.16)' : 'rgba(192,86,46,0.16)',
          stroke: zt.cutMode === 'answer' ? '#10b981' : '#ea580c',
          'stroke-width': 2.4
        }, svgEl);
        el('rect', { x: rx, y: Math.max(0, ry - 22), width: 46, height: 22, rx: 4, fill: zt.cutMode === 'answer' ? '#059669' : '#c0562e' }, svgEl);
        txt(`#${idx + 1}`, { x: rx + 23, y: Math.max(15, ry - 6), 'text-anchor': 'middle', fill: '#fff', 'font-size': 12, 'font-weight': 800, 'font-family': 'monospace' }, svgEl);
      });

      // 绘制当前鼠标拖拽中的动态选区
      if (draftRect && draftRect.w > 4 && draftRect.h > 4) {
        el('rect', {
          x: draftRect.x, y: draftRect.y, width: draftRect.w, height: draftRect.h,
          fill: 'rgba(37,99,235,0.16)', stroke: '#2563eb', 'stroke-width': 2.2, 'stroke-dasharray': '6 4'
        }, svgEl);
        txt(`${Math.round(draftRect.w)} × ${Math.round(draftRect.h)} px`, {
          x: draftRect.x + 6, y: Math.max(16, draftRect.y - 6),
          fill: '#2563eb', 'font-size': 12, 'font-weight': 800, 'font-family': 'monospace'
        }, svgEl);
      }
    }

    redrawOverlay();

    let dragging = false;
    let startPt = null;
    let curRect = null;

    function getSvgPoint(e) {
      const rect = svgEl.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(w, ((e.clientX - rect.left) / rect.width) * w)),
        y: Math.max(0, Math.min(h, ((e.clientY - rect.top) / rect.height) * h))
      };
    }

    svgEl.onpointerdown = (e) => {
      dragging = true;
      svgEl.setPointerCapture(e.pointerId);
      startPt = getSvgPoint(e);
      curRect = { x: startPt.x, y: startPt.y, w: 0, h: 0 };
      redrawOverlay(curRect, startPt);
    };

    svgEl.onpointermove = (e) => {
      const pt = getSvgPoint(e);
      if (dragging && startPt) {
        curRect = {
          x: Math.min(startPt.x, pt.x),
          y: Math.min(startPt.y, pt.y),
          w: Math.abs(pt.x - startPt.x),
          h: Math.abs(pt.y - startPt.y)
        };
        redrawOverlay(curRect, pt);
      } else {
        redrawOverlay(null, pt);
      }
    };

    svgEl.onpointerleave = () => {
      if (!dragging) redrawOverlay(null, null);
    };

    svgEl.onpointerup = () => {
      if (!dragging) return;
      dragging = false;
      if (curRect && curRect.w >= 16 && curRect.h >= 16) {
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = Math.round(curRect.w);
        cropCanvas.height = Math.round(curRect.h);
        cropCanvas.getContext('2d').drawImage(
          sourceCanvas,
          Math.round(curRect.x), Math.round(curRect.y), Math.round(curRect.w), Math.round(curRect.h),
          0, 0, cropCanvas.width, cropCanvas.height
        );
        zt.cutPendingRegions.push({
          page: zt.cutPage,
          x: +(curRect.x / w).toFixed(4),
          y: +(curRect.y / h).toFixed(4),
          w: +(curRect.w / w).toFixed(4),
          h: +(curRect.h / h).toFixed(4),
          width: cropCanvas.width,
          height: cropCanvas.height,
          dataUrl: cropCanvas.toDataURL('image/png')
        });
        renderShell();
      } else {
        redrawOverlay();
      }
      curRect = null;
    };
  }

  // ==================== 3. 智能题库视图 ====================
  function renderBankView(elRoot) {
    const unrecognizedCount = zt.questions.filter(q => !q.text.trim() && q.image).length;

    elRoot.innerHTML = `
      <div class="zt-card">
        <div class="zt-filter-bar">
          <input id="zt-f-q" type="text" placeholder="检索题干 / 答案 / 知识点 / 试卷出处..." value="${esc(zt.filters.q)}" style="flex:1;min-width:210px;" />
          <select id="zt-f-subj">
            <option value="全部">全部学科</option>
            ${SUBJECTS.map(s => `<option value="${s}" ${zt.filters.subject === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
          <select id="zt-f-type">
            <option value="全部">全部题型</option>
            ${QUESTION_TYPES.map(t => `<option value="${t}" ${zt.filters.question_type === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
          <select id="zt-f-diff">
            <option value="全部">全部难度</option>
            ${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${String(zt.filters.difficulty) === String(d) ? 'selected' : ''}>${DIFF_LABELS[d]}</option>`).join('')}
          </select>
          <select id="zt-f-kp">
            <option value="全部">全部知识点</option>
            ${zt.knowledge.map(k => `<option value="${esc(k.name)}" ${zt.filters.knowledge === k.name ? 'selected' : ''}>[${esc(k.subject)}] ${esc(k.name)}</option>`).join('')}
          </select>
          <button class="btn btn-zt" id="zt-btn-search">筛选</button>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:16px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span style="font-size:13.5px;font-weight:700;">共匹配 <strong>${zt.questions.length}</strong> 道题</span>
            <button class="btn" id="zt-select-all-export" style="padding:6px 12px;font-size:12.5px;">全选加入组卷篮 (${zt.selectedIds.length})</button>
            <button class="btn" id="zt-new-manual-q" style="padding:6px 12px;font-size:12.5px;">＋ 手动录入新题</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            ${unrecognizedCount > 0 ? `<button class="btn btn-zt" id="zt-batch-rec" style="padding:7px 14px;font-size:12.5px;">${iconMarkup('sparkles', '#fff')} 一键批量 AI 识题 (${unrecognizedCount})</button>` : ''}
            ${zt.selectedIds.length > 0 ? `<button class="btn btn-primary-it" id="zt-go-export-now" style="padding:7px 14px;font-size:12.5px;">去组卷导出 (${zt.selectedIds.length}) →</button>` : ''}
          </div>
        </div>

        <div id="zt-q-list">
          ${zt.questions.length === 0 ? `<div style="padding:48px;text-align:center;color:#94a3b8;">没有符合条件的题目，可清空筛选条件、导入试卷切题或点击“手动录入新题”。</div>` : zt.questions.map(q => {
            const isSel = zt.selectedIds.includes(q.id);
            return `
              <article class="zt-question-card ${isSel ? 'selected' : ''}">
                <div class="zt-q-top">
                  <div class="zt-q-badges">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:800;font-size:13.5px;">
                      <input type="checkbox" class="zt-q-chk" data-qid="${q.id}" ${isSel ? 'checked' : ''} />
                      #${q.id}
                    </label>
                    <span class="badge ${q.subject === '通用技术' ? 'badge-gt' : 'badge-it'}">${esc(q.subject)}</span>
                    <span class="badge badge-neutral">${esc(q.question_type)}</span>
                    <span class="badge badge-neutral">${'★'.repeat(q.difficulty || 3)}${'☆'.repeat(5 - (q.difficulty || 3))}</span>
                    ${q.paper_title ? `<span style="font-size:12px;color:var(--text-muted);">出处：${esc(q.paper_title)}</span>` : ''}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    ${(q.knowledge || []).map(k => `<span class="zt-kp-tag">${esc(k)}</span>`).join('')}
                  </div>
                </div>

                <div class="zt-q-body">
                  ${q.text ? `<div class="zt-q-text">${renderMathHtml(q.text, { questionId: q.id })}</div>` : `<div style="font-size:12.5px;color:#d97706;">（尚未识别文字，可点击下方「AI 识题」转为可编辑文字与 LaTeX 公式）</div>`}
                  ${q.image ? (/!\[[^\]]*\]\(bbox:/.test(q.text || '')
                    ? `<details class="zt-orig-details"><summary>查看题目原始整图（备查）</summary><div class="zt-q-img-wrap" style="margin-top:6px;"><img src="${q.image}" alt="题目原图" /></div></details>`
                    : `<div class="zt-q-img-wrap"><img src="${q.image}" alt="题目原图" /></div>`) : ''}
                  ${q.answer ? `<div class="zt-q-answer-box"><strong>参考答案：</strong>${renderMathHtml(q.answer)}</div>` : ''}
                  ${q.answer_image ? (q.answer
                    ? `<details class="zt-orig-details"><summary>查看参考答案截图（备查）</summary><div class="zt-q-img-wrap" style="margin-top:6px;"><img src="${q.answer_image}" alt="答案原图" /></div></details>`
                    : `<div class="zt-q-img-wrap"><div style="font-size:11.5px;color:#059669;margin-bottom:4px;">参考答案截图：</div><img src="${q.answer_image}" alt="答案原图" /></div>`) : ''}
                  ${q.analysis ? `<div class="zt-q-analysis-box"><strong>解析 / 题目理解：</strong>\n${renderMathHtml(q.analysis)}</div>` : ''}
                </div>

                <div class="zt-q-actions">
                  ${q.image ? `<button class="btn" data-ai-rec="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 识题</button>` : ''}
                  <button class="btn btn-zt" data-import-ans="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('upload', '#fff')} 导入答案截图</button>
                  ${q.answer_image ? `<button class="btn" data-ai-rec-ans="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} 重新提取答案解析</button>` : ''}
                  <button class="btn" data-ai-gen-ans="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 生成答案</button>
                  <button class="btn" data-ai-kp="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 推荐知识点</button>
                  <button class="btn" data-ai-ana="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 题目理解</button>
                  <button class="btn" data-edit-q="${q.id}" style="padding:5px 11px;font-size:12px;">编辑 / 校对</button>
                  <button class="btn btn-danger-soft" data-del-q="${q.id}" style="padding:5px 11px;font-size:12px;">删除</button>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;

    // 筛选事件
    const applyFilter = async () => {
      zt.filters.q = document.getElementById('zt-f-q').value.trim();
      zt.filters.subject = document.getElementById('zt-f-subj').value;
      zt.filters.question_type = document.getElementById('zt-f-type').value;
      zt.filters.difficulty = document.getElementById('zt-f-diff').value;
      zt.filters.knowledge = document.getElementById('zt-f-kp').value;
      await refreshQuestions();
      renderShell();
    };
    document.getElementById('zt-btn-search').addEventListener('click', applyFilter);
    document.getElementById('zt-f-q').addEventListener('keydown', e => { if (e.key === 'Enter') applyFilter(); });
    ['zt-f-subj', 'zt-f-type', 'zt-f-diff', 'zt-f-kp'].forEach(id => {
      document.getElementById(id).addEventListener('change', applyFilter);
    });

    // 勾选加入组卷篮
    elRoot.querySelectorAll('.zt-q-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const id = Number(chk.dataset.qid);
        if (chk.checked) {
          if (!zt.selectedIds.includes(id)) zt.selectedIds.push(id);
        } else {
          zt.selectedIds = zt.selectedIds.filter(x => x !== id);
        }
        renderShell();
      });
    });

    document.getElementById('zt-select-all-export').addEventListener('click', () => {
      const visibleIds = zt.questions.map(q => q.id);
      const allIn = visibleIds.length > 0 && visibleIds.every(id => zt.selectedIds.includes(id));
      if (allIn) {
        zt.selectedIds = zt.selectedIds.filter(id => !visibleIds.includes(id));
      } else {
        visibleIds.forEach(id => { if (!zt.selectedIds.includes(id)) zt.selectedIds.push(id); });
      }
      renderShell();
    });

    const goExp = document.getElementById('zt-go-export-now');
    if (goExp) goExp.addEventListener('click', () => { zt.tab = 'export'; renderShell(); });

    document.getElementById('zt-new-manual-q').addEventListener('click', () => openQuestionModal(null));

    // 一键批量 AI 识题
    const batchBtn = document.getElementById('zt-batch-rec');
    if (batchBtn) {
      batchBtn.addEventListener('click', async () => {
        const targets = zt.questions.filter(q => !q.text.trim() && q.image);
        batchBtn.disabled = true;
        let ok = 0;
        for (let i = 0; i < targets.length; i++) {
          batchBtn.textContent = `正在识别 ${i + 1}/${targets.length}...`;
          try {
            await api('/api/zhiti/ai/recognize-question', {
              method: 'POST',
              body: JSON.stringify({ questionId: targets[i].id })
            });
            ok++;
          } catch (err) {
            toastFn(`第 #${targets[i].id} 题识别中止：${err.message}`);
            break;
          }
        }
        await refreshQuestions();
        toastFn(`批量识别完成，成功 ${ok} / ${targets.length} 题`);
        renderShell();
      });
    }

    // 单题 AI 辅助按钮
    async function runAiAction(btn, endpoint, payload, okMsg) {
      const oldText = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'AI 处理中...';
      try {
        await api(endpoint, { method: 'POST', body: JSON.stringify(payload) });
        await refreshCoreData();
        toastFn(okMsg);
        renderShell();
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = oldText;
        toastFn(err.message);
      }
    }

    elRoot.querySelectorAll('[data-ai-rec]').forEach(btn => {
      btn.addEventListener('click', () => runAiAction(btn, '/api/zhiti/ai/recognize-question', { questionId: Number(btn.dataset.aiRec) }, '✓ AI 识题完成（已转为可编辑文字+LaTeX）'));
    });
    elRoot.querySelectorAll('[data-import-ans]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = zt.questions.find(x => x.id === Number(btn.dataset.importAns));
        if (q) openImportAnswerModal(q);
      });
    });
    elRoot.querySelectorAll('[data-ai-rec-ans]').forEach(btn => {
      btn.addEventListener('click', () => runAiAction(btn, '/api/zhiti/ai/recognize-answer', { questionId: Number(btn.dataset.aiRecAns) }, '✓ 已从答案截图提取参考答案与解析'));
    });
    elRoot.querySelectorAll('[data-ai-gen-ans]').forEach(btn => {
      btn.addEventListener('click', () => runAiAction(btn, '/api/zhiti/ai/generate-answer', { questionId: Number(btn.dataset.aiGenAns) }, '✓ AI 参考答案已生成'));
    });
    elRoot.querySelectorAll('[data-ai-kp]').forEach(btn => {
      btn.addEventListener('click', () => runAiAction(btn, '/api/zhiti/ai/recommend-knowledge', { questionId: Number(btn.dataset.aiKp) }, '✓ AI 知识点标签已更新'));
    });
    elRoot.querySelectorAll('[data-ai-ana]').forEach(btn => {
      btn.addEventListener('click', () => runAiAction(btn, '/api/zhiti/ai/analyze-question', { questionId: Number(btn.dataset.aiAna) }, '✓ AI 题目理解已生成'));
    });

    elRoot.querySelectorAll('[data-edit-q]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = zt.questions.find(x => x.id === Number(btn.dataset.editQ));
        if (q) openQuestionModal(q);
      });
    });

    elRoot.querySelectorAll('[data-del-q]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('确认删除该题目？')) return;
        const id = Number(btn.dataset.delQ);
        await api(`/api/zhiti/questions/${id}`, { method: 'DELETE' });
        zt.selectedIds = zt.selectedIds.filter(x => x !== id);
        await refreshCoreData();
        toastFn('题目已删除');
        renderShell();
      });
    });

    // 异步裁剪并渲染所有内嵌图示 ![图示](bbox:x,y,w,h)
    const qImgMap = new Map(zt.questions.map(q => [q.id, q.image]));
    hydrateInlineFigures(elRoot, qid => qImgMap.get(qid) || '');

    // 绑定「从原图框选插图 / 调整裁剪框」按钮
    elRoot.querySelectorAll('.zt-fig-pick-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const qid = Number(btn.dataset.pickFigQid);
        const figIdx = Number(btn.dataset.pickFigIdx);
        const q = zt.questions.find(x => x.id === qid);
        if (q) openFigureCropModal(q, figIdx);
      });
    });
  }

  /** 导入参考答案截图弹窗：支持 Ctrl+V 粘贴截图 / 拖拽 / 选择文件，并一键 AI 提取答案与解析 */
  function openImportAnswerModal(question) {
    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    let imgDataUrl = question.answer_image || '';

    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:740px;">
        <div class="modal-header">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">导入参考答案截图（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">支持直接按 <strong>Ctrl + V 粘贴剪贴板截图</strong>、拖拽或点击上传图片，AI 自动拆分提取「参考答案」与「解析」</div>
          </div>
          <button class="btn" id="ans-modal-close" style="padding:5px 12px;">关闭</button>
        </div>

        <div class="zt-dropzone" id="ans-dropzone" style="padding:24px 18px;margin-bottom:14px;">
          <input type="file" id="ans-file-input" accept="image/*" style="display:none;" />
          <div style="font-size:14.5px;font-weight:800;color:var(--zt-primary);margin-bottom:4px;">
            按 Ctrl + V 粘贴答案截图 / 拖拽图片至此 / 点击选择图片
          </div>
          <div style="font-size:12px;color:var(--text-muted);">
            支持微信截图、QQ 截图、Win+Shift+S 截图以及 PNG / JPG / WebP 格式
          </div>
        </div>

        <div id="ans-preview-wrap" style="${imgDataUrl ? '' : 'display:none;'}background:#f8fafc;border:1px solid var(--border-subtle);border-radius:12px;padding:12px;text-align:center;margin-bottom:16px;max-height:320px;overflow:auto;">
          <img id="ans-preview-img" src="${imgDataUrl}" alt="答案截图预览" style="max-width:100%;max-height:280px;border-radius:6px;" />
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
          <button class="btn" id="ans-modal-cancel">取消</button>
          <button class="btn" id="ans-save-only" ${imgDataUrl ? '' : 'disabled'}>仅保存答案截图</button>
          <button class="btn btn-zt" id="ans-extract-btn" ${imgDataUrl ? '' : 'disabled'}>${iconMarkup('sparkles', '#fff')} 上传并 AI 提取答案与解析</button>
        </div>
      </div>
    `;

    const dropzone = document.getElementById('ans-dropzone');
    const fileInput = document.getElementById('ans-file-input');
    const previewWrap = document.getElementById('ans-preview-wrap');
    const previewImg = document.getElementById('ans-preview-img');
    const saveOnlyBtn = document.getElementById('ans-save-only');
    const extractBtn = document.getElementById('ans-extract-btn');

    function setImageData(dataUrl) {
      imgDataUrl = dataUrl;
      previewImg.src = dataUrl;
      previewWrap.style.display = 'block';
      saveOnlyBtn.disabled = false;
      extractBtn.disabled = false;
    }

    function readImageFile(file) {
      if (!file || !file.type.startsWith('image/')) {
        toastFn('请上传或粘贴图片格式的文件');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => setImageData(String(reader.result || ''));
      reader.readAsDataURL(file);
    }

    const onPaste = (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          e.preventDefault();
          readImageFile(item.getAsFile());
          toastFn('✓ 已粘贴剪贴板截图');
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);

    const close = () => {
      window.removeEventListener('paste', onPaste);
      modalRoot.classList.add('hidden');
    };

    document.getElementById('ans-modal-close').addEventListener('click', close);
    document.getElementById('ans-modal-cancel').addEventListener('click', close);
    dropzone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => { if (fileInput.files[0]) readImageFile(fileInput.files[0]); });
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragging'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragging');
      if (e.dataTransfer.files[0]) readImageFile(e.dataTransfer.files[0]);
    });

    saveOnlyBtn.addEventListener('click', async () => {
      if (!imgDataUrl) return;
      saveOnlyBtn.disabled = true;
      try {
        await api(`/api/zhiti/questions/${question.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ answer_image: imgDataUrl })
        });
        close();
        await refreshCoreData();
        toastFn(`✓ 已保存题目 #${question.id} 的参考答案截图`);
        renderShell();
      } catch (err) {
        saveOnlyBtn.disabled = false;
        toastFn(err.message);
      }
    });

    extractBtn.addEventListener('click', async () => {
      if (!imgDataUrl) return;
      extractBtn.disabled = true;
      saveOnlyBtn.disabled = true;
      extractBtn.textContent = 'AI 正在识别提取答案与解析...';
      try {
        const res = await api('/api/zhiti/ai/recognize-answer', {
          method: 'POST',
          body: JSON.stringify({ questionId: question.id, answerImage: imgDataUrl })
        });
        close();
        await refreshCoreData();
        toastFn(res.analysis ? '✓ 已成功提取「参考答案」与「解析」并保存！' : '✓ 已成功提取「参考答案」并保存！');
        renderShell();
      } catch (err) {
        extractBtn.disabled = false;
        saveOnlyBtn.disabled = false;
        extractBtn.innerHTML = `${iconMarkup('sparkles', '#fff')} 上传并 AI 提取答案与解析`;
        toastFn(err.message);
      }
    });
  }

  /** 交互式 SVG 插图框选弹窗：从原图框选电路图/结构图并写回 ![图示](bbox:x,y,w,h) */
  function openFigureCropModal(question, figIndex) {
    if (!question.image) {
      toastFn('该题目没有原始切图，无法裁剪插图');
      return;
    }
    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:860px;">
        <div class="modal-header">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">从原图框选内嵌图示（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">在下方题目原图上按住左键拖拽框选电路图/三视图/结构图，松开鼠标点击确认即可嵌入题干！</div>
          </div>
          <button class="btn" id="fig-modal-close" style="padding:5px 12px;">取消</button>
        </div>

        <div style="background:#1e293b;border-radius:12px;padding:16px;text-align:center;max-height:62vh;overflow:auto;">
          <div style="position:relative;display:inline-block;background:#fff;">
            <img id="fig-src-img" src="${question.image}" style="display:block;max-width:740px;height:auto;user-select:none;" draggable="false" />
            <svg id="fig-crop-svg" class="zt-crop-svg"></svg>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:14px;">
          <span id="fig-bbox-info" style="font-size:12.5px;font-family:var(--font-mono);color:var(--text-secondary);">尚未框选插图区域</span>
          <div style="display:flex;gap:10px;">
            <button class="btn" id="fig-modal-cancel">取消</button>
            <button class="btn btn-zt" id="fig-modal-save" disabled>✓ 确认嵌入该图示</button>
          </div>
        </div>
      </div>
    `;

    const close = () => modalRoot.classList.add('hidden');
    document.getElementById('fig-modal-close').addEventListener('click', close);
    document.getElementById('fig-modal-cancel').addEventListener('click', close);

    const imgEl = document.getElementById('fig-src-img');
    const svgEl = document.getElementById('fig-crop-svg');
    const infoEl = document.getElementById('fig-bbox-info');
    const saveBtn = document.getElementById('fig-modal-save');
    let chosenBbox = null;

    function initSvg() {
      const w = imgEl.clientWidth || imgEl.naturalWidth;
      const h = imgEl.clientHeight || imgEl.naturalHeight;
      svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svgEl.style.width = `${w}px`;
      svgEl.style.height = `${h}px`;

      let dragging = false, startPt = null, curRect = null;

      function draw(rect, pt) {
        svgEl.innerHTML = '';
        if (pt) {
          el('line', { x1: 0, y1: pt.y, x2: w, y2: pt.y, stroke: '#ef4444', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none' }, svgEl);
          el('line', { x1: pt.x, y1: 0, x2: pt.x, y2: h, stroke: '#ef4444', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none' }, svgEl);
        }
        if (rect && rect.w > 4 && rect.h > 4) {
          el('rect', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, fill: 'rgba(192,86,46,0.18)', stroke: '#ea580c', 'stroke-width': 2.5 }, svgEl);
        }
      }

      function getPt(e) {
        const r = svgEl.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(w, ((e.clientX - r.left) / r.width) * w)),
          y: Math.max(0, Math.min(h, ((e.clientY - r.top) / r.height) * h))
        };
      }

      svgEl.onpointerdown = (e) => {
        dragging = true;
        svgEl.setPointerCapture(e.pointerId);
        startPt = getPt(e);
        curRect = { x: startPt.x, y: startPt.y, w: 0, h: 0 };
        draw(curRect, startPt);
      };
      svgEl.onpointermove = (e) => {
        const pt = getPt(e);
        if (dragging && startPt) {
          curRect = { x: Math.min(startPt.x, pt.x), y: Math.min(startPt.y, pt.y), w: Math.abs(pt.x - startPt.x), h: Math.abs(pt.y - startPt.y) };
          draw(curRect, pt);
        } else {
          draw(curRect, pt);
        }
      };
      svgEl.onpointerup = () => {
        if (!dragging) return;
        dragging = false;
        if (curRect && curRect.w >= 14 && curRect.h >= 14) {
          chosenBbox = [
            +(curRect.x / w).toFixed(4),
            +(curRect.y / h).toFixed(4),
            +(curRect.w / w).toFixed(4),
            +(curRect.h / h).toFixed(4)
          ];
          infoEl.textContent = `已选区域 bbox: [${chosenBbox.join(', ')}]`;
          saveBtn.disabled = false;
        }
      };
    }

    if (imgEl.complete) initSvg();
    else imgEl.onload = initSvg;

    saveBtn.addEventListener('click', async () => {
      if (!chosenBbox) return;
      const newTag = `![图示](bbox:${chosenBbox.join(',')})`;
      // 替换文本中第 figIndex 个图示标签（支持 ![...](bbox:...) 和旧版 > [图示]）
      let count = 0;
      const pattern = /!\[[^\]]*\]\(bbox:[^)]+\)|^(?:>\s*)?\[图示\]\s*$/gm;
      let replaced = false;
      const nextText = (question.text || '').replace(pattern, (match) => {
        if (count++ === figIndex) {
          replaced = true;
          return newTag;
        }
        return match;
      });
      const finalText = replaced ? nextText : `${question.text || ''}\n${newTag}`;
      try {
        await api(`/api/zhiti/questions/${question.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ text: finalText })
        });
        close();
        await refreshCoreData();
        toastFn('✓ 图示已裁剪并嵌入题干！');
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });
  }

  /** 在线编辑 / 新建题目弹窗（带实时 KaTeX 公式预览） */
  function openQuestionModal(question) {
    const modalRoot = document.getElementById('modal-root');
    const isNew = !question;
    const q = question || {
      subject: '信息技术', question_type: '单选题', difficulty: 3,
      text: '', answer: '', analysis: '', knowledge: []
    };

    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <h3 style="font-size:17px;font-weight:900;">${isNew ? '手动录入新题' : `编辑校对题目 #${q.id}`}</h3>
          <button class="btn" id="zt-modal-close" style="padding:5px 12px;">关闭</button>
        </div>

        <div class="zt-form-grid">
          <div class="zt-field">
            <label>学科</label>
            <select id="m-subj">${SUBJECTS.map(s => `<option value="${s}" ${q.subject === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
          </div>
          <div class="zt-field">
            <label>题型</label>
            <select id="m-type">${QUESTION_TYPES.map(t => `<option value="${t}" ${q.question_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
          </div>
          <div class="zt-field">
            <label>难度（1-5）</label>
            <select id="m-diff">${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${q.difficulty === d ? 'selected' : ''}>${DIFF_LABELS[d]}</option>`).join('')}</select>
          </div>
          <div class="zt-field">
            <label>知识点标签（逗号分隔）</label>
            <input id="m-kp" type="text" value="${esc((q.knowledge || []).join('，'))}" placeholder="例如：对分查找，三极管开关电路" />
          </div>
          <div class="zt-field full">
            <label>题干正文（支持 LaTeX：行内 $x^2$，独立 $$\\sum_{i=1}^n i$$）</label>
            <textarea id="m-text" rows="5">${esc(q.text)}</textarea>
          </div>
          <div class="zt-field full">
            <label>KaTeX 公式实时渲染预览</label>
            <div id="m-preview" style="padding:12px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;min-height:46px;font-size:14px;white-space:pre-wrap;">${renderMathHtml(q.text)}</div>
          </div>
          <div class="zt-field full">
            <label>参考答案</label>
            <textarea id="m-ans" rows="3">${esc(q.answer)}</textarea>
          </div>
          <div class="zt-field full">
            <label>题目理解与解析</label>
            <textarea id="m-ana" rows="3">${esc(q.analysis)}</textarea>
          </div>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:10px;">
          <button class="btn" id="zt-modal-cancel">取消</button>
          <button class="btn btn-zt" id="zt-modal-save">保存到本地 SQLite 题库</button>
        </div>
      </div>
    `;

    const close = () => modalRoot.classList.add('hidden');
    document.getElementById('zt-modal-close').addEventListener('click', close);
    document.getElementById('zt-modal-cancel').addEventListener('click', close);
    const previewEl = document.getElementById('m-preview');
    const refreshPreview = (val) => {
      previewEl.innerHTML = renderMathHtml(val, { questionId: q.id || 0 });
      if (q.image) hydrateInlineFigures(previewEl, () => q.image);
    };
    refreshPreview(q.text || '');
    document.getElementById('m-text').addEventListener('input', (e) => refreshPreview(e.target.value));

    document.getElementById('zt-modal-save').addEventListener('click', async () => {
      const payload = {
        subject: document.getElementById('m-subj').value,
        question_type: document.getElementById('m-type').value,
        difficulty: Number(document.getElementById('m-diff').value),
        knowledge: document.getElementById('m-kp').value.split(/[,，、;；]/).map(s => s.trim()).filter(Boolean),
        text: document.getElementById('m-text').value,
        answer: document.getElementById('m-ans').value,
        analysis: document.getElementById('m-ana').value
      };
      try {
        if (isNew) {
          await api('/api/zhiti/questions', { method: 'POST', body: JSON.stringify(payload) });
          toastFn('✓ 新题已存入题库');
        } else {
          await api(`/api/zhiti/questions/${q.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
          toastFn(`✓ 题目 #${q.id} 已保存更新`);
        }
        close();
        await refreshCoreData();
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });
  }

  // ==================== 4. 组卷导出视图 ====================
  function renderExportView(elRoot) {
    const qMap = new Map(zt.questions.map(q => [q.id, q]));
    const selectedQuestions = zt.selectedIds.map(id => qMap.get(id)).filter(Boolean);
    const validSelectedSet = new Set(selectedQuestions.map(q => q.id));
    zt.exportCheckedIds = zt.exportCheckedIds.filter(id => validSelectedSet.has(id));
    const allChecked = selectedQuestions.length > 0 && zt.exportCheckedIds.length === selectedQuestions.length;
    const o = zt.exportOpts;

    elRoot.innerHTML = `
      <div class="zt-export-grid">
        <div class="zt-card">
          <h3 style="font-size:16px;font-weight:800;margin-bottom:14px;">试卷版式与导出参数</h3>
          <div class="zt-form-grid">
            <div class="zt-field full">
              <label>试卷主标题</label>
              <input id="ex-title" type="text" value="${esc(o.title)}" />
            </div>
            <div class="zt-field full">
              <label>副标题</label>
              <input id="ex-sub" type="text" value="${esc(o.subtitle)}" />
            </div>
            <div class="zt-field full">
              <label>导出文件名</label>
              <input id="ex-file" type="text" value="${esc(o.fileName)}" />
            </div>
            <div class="zt-field">
              <label>纸张尺寸</label>
              <select id="ex-size">
                <option value="a4" ${o.pageSize === 'a4' ? 'selected' : ''}>A4 (210×297mm)</option>
                <option value="letter" ${o.pageSize === 'letter' ? 'selected' : ''}>Letter</option>
              </select>
            </div>
            <div class="zt-field">
              <label>页边距 (mm)</label>
              <input id="ex-margin" type="number" value="${o.margin}" min="8" max="35" />
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;font-size:13.5px;margin-bottom:14px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="ex-num" ${o.showNumber ? 'checked' : ''} /> 自动添加题号（1. 2. 3. ...）
            </label>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="ex-ans" ${o.showAnswer ? 'checked' : ''} /> 附带参考答案与 AI 题目理解
            </label>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="ex-one" ${o.onePerPage ? 'checked' : ''} /> 一题一页（适合课堂投屏讲解）
            </label>
          </div>

          <div class="zt-export-btns">
            <button class="btn btn-primary-it" id="btn-exp-docx" style="justify-content:center;">导出 Word (.docx)</button>
            <button class="btn btn-zt" id="btn-exp-pdf" style="justify-content:center;">导出 PDF (.pdf)</button>
            <button class="btn btn-primary-gt" id="btn-exp-ppt" style="justify-content:center;">导出 PPT (.pptx)</button>
            <button class="btn" id="btn-exp-zip" style="justify-content:center;">导出素材包 (.zip)</button>
          </div>
        </div>

        <div class="zt-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
            <div style="display:flex;align-items:center;gap:10px;">
              ${selectedQuestions.length > 0 ? `
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;font-weight:700;color:var(--text-secondary);">
                  <input type="checkbox" id="ex-chk-all" ${allChecked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--zt-primary);cursor:pointer;" />
                  全选
                </label>
              ` : ''}
              <h3 style="font-size:16px;font-weight:800;">已选组卷题目（${selectedQuestions.length} 题，支持调整顺序）</h3>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-zt" id="ex-pick-modal" style="padding:5px 12px;font-size:12px;">＋ 批量勾选导入题目</button>
              <button class="btn" id="ex-add-all" style="padding:5px 12px;font-size:12px;">导入全部题库</button>
              ${zt.exportCheckedIds.length > 0 ? `<button class="btn btn-danger-soft" id="ex-batch-remove" style="padding:5px 12px;font-size:12px;">批量移出选中 (${zt.exportCheckedIds.length})</button>` : ''}
              ${selectedQuestions.length > 0 ? `<button class="btn btn-danger-soft" id="ex-clear" style="padding:5px 12px;font-size:12px;">清空组卷篮</button>` : ''}
            </div>
          </div>

          ${selectedQuestions.length === 0 ? `
            <div style="padding:48px;text-align:center;color:#94a3b8;">
              组卷篮为空！请点击上方「＋ 批量勾选导入题目」或「导入全部题库」快速加入题目。
            </div>
          ` : selectedQuestions.map((q, idx) => {
            const isChecked = zt.exportCheckedIds.includes(q.id);
            return `
              <div class="zt-paper-item" style="${isChecked ? 'border-color:var(--zt-primary);background:var(--zt-soft);' : ''}">
                <label style="display:flex;align-items:center;cursor:pointer;padding-right:4px;flex-shrink:0;">
                  <input type="checkbox" class="ex-item-chk" data-ex-id="${q.id}" ${isChecked ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--zt-primary);cursor:pointer;" />
                </label>
                <div style="min-width:0;flex:1;">
                  <div style="font-weight:800;font-size:13.5px;margin-bottom:4px;">
                    第 ${idx + 1} 题 · <span class="badge ${q.subject === '通用技术' ? 'badge-gt' : 'badge-it'}">${esc(q.subject)}</span> <span class="badge badge-neutral">${esc(q.question_type)}</span>
                  </div>
                  <div style="font-size:13px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    ${esc((q.text || '[切图题目 #' + q.id + ']').replace(/\n/g, ' '))}
                  </div>
                </div>
                <div style="display:flex;gap:5px;flex-shrink:0;">
                  <button class="btn" data-mv-up="${idx}" ${idx === 0 ? 'disabled' : ''} style="padding:4px 8px;font-size:12px;">↑</button>
                  <button class="btn" data-mv-dn="${idx}" ${idx === selectedQuestions.length - 1 ? 'disabled' : ''} style="padding:4px 8px;font-size:12px;">↓</button>
                  <button class="btn btn-danger-soft" data-rm-sel="${q.id}" style="padding:4px 8px;font-size:12px;">移出</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

    function syncOpts() {
      zt.exportOpts.title = document.getElementById('ex-title').value;
      zt.exportOpts.subtitle = document.getElementById('ex-sub').value;
      zt.exportOpts.fileName = document.getElementById('ex-file').value;
      zt.exportOpts.pageSize = document.getElementById('ex-size').value;
      zt.exportOpts.margin = Number(document.getElementById('ex-margin').value) || 18;
      zt.exportOpts.showNumber = document.getElementById('ex-num').checked;
      zt.exportOpts.showAnswer = document.getElementById('ex-ans').checked;
      zt.exportOpts.onePerPage = document.getElementById('ex-one').checked;
    }

    document.getElementById('ex-pick-modal').addEventListener('click', () => {
      syncOpts();
      openBatchPickQuestionsModal();
    });

    const chkAllEl = document.getElementById('ex-chk-all');
    if (chkAllEl) {
      chkAllEl.addEventListener('change', () => {
        zt.exportCheckedIds = chkAllEl.checked ? selectedQuestions.map(q => q.id) : [];
        renderShell();
      });
    }

    elRoot.querySelectorAll('.ex-item-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const id = Number(chk.dataset.exId);
        if (chk.checked) {
          if (!zt.exportCheckedIds.includes(id)) zt.exportCheckedIds.push(id);
        } else {
          zt.exportCheckedIds = zt.exportCheckedIds.filter(x => x !== id);
        }
        renderShell();
      });
    });

    const batchRmBtn = document.getElementById('ex-batch-remove');
    if (batchRmBtn) {
      batchRmBtn.addEventListener('click', () => {
        const rmSet = new Set(zt.exportCheckedIds);
        const cnt = rmSet.size;
        zt.selectedIds = zt.selectedIds.filter(id => !rmSet.has(id));
        zt.exportCheckedIds = [];
        toastFn(`已批量移出 ${cnt} 道题目`);
        renderShell();
      });
    }

    document.getElementById('ex-add-all').addEventListener('click', () => {
      zt.selectedIds = zt.questions.map(q => q.id);
      zt.exportCheckedIds = [];
      toastFn(`已将当前题库全部 ${zt.selectedIds.length} 道题加入组卷篮`);
      renderShell();
    });

    const clearBtn = document.getElementById('ex-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        zt.selectedIds = [];
        zt.exportCheckedIds = [];
        renderShell();
      });
    }

    elRoot.querySelectorAll('[data-mv-up]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.mvUp);
        if (i > 0) {
          [zt.selectedIds[i - 1], zt.selectedIds[i]] = [zt.selectedIds[i], zt.selectedIds[i - 1]];
          renderShell();
        }
      });
    });
    elRoot.querySelectorAll('[data-mv-dn]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.mvDn);
        if (i < zt.selectedIds.length - 1) {
          [zt.selectedIds[i + 1], zt.selectedIds[i]] = [zt.selectedIds[i], zt.selectedIds[i + 1]];
          renderShell();
        }
      });
    });
    elRoot.querySelectorAll('[data-rm-sel]').forEach(b => {
      b.addEventListener('click', () => {
        const id = Number(b.dataset.rmSel);
        zt.selectedIds = zt.selectedIds.filter(x => x !== id);
        zt.exportCheckedIds = zt.exportCheckedIds.filter(x => x !== id);
        renderShell();
      });
    });

    async function runExport(fn, label) {
      syncOpts();
      if (!selectedQuestions.length) { toastFn('请先选择至少一道题目再导出'); return; }
      try {
        toastFn(`正在生成 ${label}...`);
        await fn(selectedQuestions, zt.exportOpts);
        toastFn(`✓ ${label} 导出成功！`);
      } catch (err) {
        toastFn(`导出失败：${err.message}`);
      }
    }

    document.getElementById('btn-exp-docx').addEventListener('click', () => runExport(exportWordDocx, 'Word (.docx)'));
    document.getElementById('btn-exp-pdf').addEventListener('click', () => runExport(exportPdf, 'PDF (.pdf)'));
    document.getElementById('btn-exp-ppt').addEventListener('click', () => runExport(exportPptx, 'PPT (.pptx)'));
    document.getElementById('btn-exp-zip').addEventListener('click', () => runExport(exportZip, '原图素材包 (.zip)'));
  }

  /** 组卷导出页：批量勾选导入 / 移出 / 删除题目弹窗 */
  async function openBatchPickQuestionsModal() {
    const modalRoot = document.getElementById('modal-root');
    const res = await api('/api/zhiti/questions');
    const allQuestions = res.questions || [];
    let filterSubj = '全部';
    let filterKeyword = '';
    const checked = new Set();

    modalRoot.classList.remove('hidden');

    function getFiltered() {
      return allQuestions.filter(q => {
        if (filterSubj !== '全部' && q.subject !== filterSubj) return false;
        if (filterKeyword) {
          const hay = `${q.text || ''} ${q.answer || ''} ${(q.knowledge || []).join(' ')} ${q.paper_title || ''}`.toLowerCase();
          if (!hay.includes(filterKeyword.toLowerCase())) return false;
        }
        return true;
      });
    }

    function renderModal() {
      const list = getFiltered();
      const inBasket = new Set(zt.selectedIds);
      const allVisibleChecked = list.length > 0 && list.every(q => checked.has(q.id));

      modalRoot.innerHTML = `
        <div class="modal-card" style="max-width:860px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:17px;font-weight:900;">批量勾选题目（加入组卷篮 / 移出 / 删除）</h3>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">勾选下方题库题目，可一键批量加入组卷篮、批量移出组卷篮或批量删除</div>
            </div>
            <button class="btn" id="bp-close" style="padding:5px 12px;">关闭</button>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center;">
            <input id="bp-kw" type="text" value="${esc(filterKeyword)}" placeholder="关键词筛选题干/出处..." style="flex:1;min-width:180px;padding:7px 11px;border-radius:9px;border:1px solid var(--border-strong);font-size:13px;" />
            <select id="bp-subj" style="padding:7px 10px;border-radius:9px;border:1px solid var(--border-strong);font-size:13px;">
              <option value="全部">全部学科</option>
              ${SUBJECTS.map(s => `<option value="${s}" ${filterSubj === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:700;cursor:pointer;padding:0 6px;">
              <input type="checkbox" id="bp-all" ${allVisibleChecked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--zt-primary);" />
              全选当前 (${list.length})
            </label>
            <button class="btn" id="bp-pick-unadded" style="padding:5px 10px;font-size:12px;">仅勾未加入</button>
          </div>

          <div style="max-height:46vh;overflow-y:auto;padding-right:4px;margin-bottom:14px;">
            ${list.length === 0 ? `<div style="padding:32px;text-align:center;color:#94a3b8;">没有匹配的题目</div>` : list.map(q => {
              const isChk = checked.has(q.id);
              const isIn = inBasket.has(q.id);
              return `
                <label class="zt-paper-item" style="cursor:pointer;${isChk ? 'border-color:var(--zt-primary);background:var(--zt-soft);' : ''}">
                  <input type="checkbox" class="bp-chk" data-bp-id="${q.id}" ${isChk ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--zt-primary);flex-shrink:0;" />
                  <div style="min-width:0;flex:1;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;font-size:12.5px;">
                      <strong>#${q.id}</strong>
                      <span class="badge ${q.subject === '通用技术' ? 'badge-gt' : 'badge-it'}">${esc(q.subject)}</span>
                      <span class="badge badge-neutral">${esc(q.question_type)}</span>
                      ${isIn ? `<span class="badge" style="background:#ecfdf5;color:#059669;">已在组卷篮</span>` : `<span class="badge badge-neutral">未加入</span>`}
                      ${q.paper_title ? `<span style="font-size:11.5px;color:var(--text-muted);">${esc(q.paper_title)}</span>` : ''}
                    </div>
                    <div style="font-size:13px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      ${esc((q.text || '[未识字图片题 #' + q.id + ']').replace(/\n/g, ' '))}
                    </div>
                  </div>
                </label>
              `;
            }).join('')}
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding-top:10px;border-top:1px solid var(--border-subtle);">
            <span style="font-size:13px;color:var(--text-secondary);">已勾选 <strong>${checked.size}</strong> 道题</span>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-danger-soft" id="bp-del-db" ${checked.size === 0 ? 'disabled' : ''}>永久删除选中 (${checked.size})</button>
              <button class="btn" id="bp-rm-basket" ${checked.size === 0 ? 'disabled' : ''}>批量移出组卷篮</button>
              <button class="btn btn-zt" id="bp-add-basket" ${checked.size === 0 ? 'disabled' : ''}>＋ 批量加入组卷篮 (${checked.size})</button>
            </div>
          </div>
        </div>
      `;

      const close = () => modalRoot.classList.add('hidden');
      document.getElementById('bp-close').addEventListener('click', close);
      document.getElementById('bp-kw').addEventListener('input', (e) => { filterKeyword = e.target.value; renderModal(); });
      document.getElementById('bp-subj').addEventListener('change', (e) => { filterSubj = e.target.value; renderModal(); });

      document.getElementById('bp-all').addEventListener('change', (e) => {
        if (e.target.checked) list.forEach(q => checked.add(q.id));
        else list.forEach(q => checked.delete(q.id));
        renderModal();
      });

      document.getElementById('bp-pick-unadded').addEventListener('click', () => {
        checked.clear();
        list.forEach(q => { if (!inBasket.has(q.id)) checked.add(q.id); });
        renderModal();
      });

      modalRoot.querySelectorAll('.bp-chk').forEach(chk => {
        chk.addEventListener('change', () => {
          const id = Number(chk.dataset.bpId);
          if (chk.checked) checked.add(id);
          else checked.delete(id);
          renderModal();
        });
      });

      document.getElementById('bp-add-basket').addEventListener('click', async () => {
        let added = 0;
        checked.forEach(id => {
          if (!zt.selectedIds.includes(id)) { zt.selectedIds.push(id); added++; }
        });
        await refreshCoreData();
        close();
        toastFn(`✓ 已批量加入 ${added} 道新题到组卷篮（当前共 ${zt.selectedIds.length} 题）`);
        renderShell();
      });

      document.getElementById('bp-rm-basket').addEventListener('click', () => {
        const before = zt.selectedIds.length;
        zt.selectedIds = zt.selectedIds.filter(id => !checked.has(id));
        zt.exportCheckedIds = zt.exportCheckedIds.filter(id => !checked.has(id));
        close();
        toastFn(`✓ 已从组卷篮批量移出 ${before - zt.selectedIds.length} 道题`);
        renderShell();
      });

      document.getElementById('bp-del-db').addEventListener('click', async () => {
        if (!confirm(`确认从 SQLite 题库中永久删除选中的 ${checked.size} 道题目吗？此操作不可恢复。`)) return;
        const ids = Array.from(checked);
        for (const id of ids) {
          await api(`/api/zhiti/questions/${id}`, { method: 'DELETE' });
          zt.selectedIds = zt.selectedIds.filter(x => x !== id);
          zt.exportCheckedIds = zt.exportCheckedIds.filter(x => x !== id);
        }
        await refreshCoreData();
        close();
        toastFn(`✓ 已永久删除 ${ids.length} 道题目`);
        renderShell();
      });
    }

    renderModal();
  }

  // ==================== 5. AI 模型与本地 SQLite 设置视图 ====================
  function renderSettingsView(elRoot) {
    const ai = zt.settings || PROVIDER_PRESETS.qwen;
    const st = zt.stats || {};

    elRoot.innerHTML = `
      <div class="zt-import-grid">
        <div class="zt-card">
          <h3 style="font-size:16px;font-weight:800;margin-bottom:6px;">AI 接口配置（DeepSeek / 通义千问 / OpenAI 兼容）</h3>
          <p style="font-size:12.5px;color:var(--text-muted);margin-bottom:16px;">
            密钥仅保存在本地 SQLite 数据库中，所有请求由本机 Node.js 服务端代理发出，彻底规避浏览器跨域限制。
          </p>

          <div class="zt-form-grid">
            <div class="zt-field full">
              <label>服务商预设</label>
              <select id="s-provider">
                <option value="qwen" ${ai.provider === 'qwen' ? 'selected' : ''}>通义千问（推荐：支持文本 + 视觉识图）</option>
                <option value="deepseek" ${ai.provider === 'deepseek' ? 'selected' : ''}>DeepSeek</option>
                <option value="custom" ${ai.provider === 'custom' ? 'selected' : ''}>自定义 OpenAI 兼容接口</option>
              </select>
            </div>
            <div class="zt-field full">
              <label>Base URL</label>
              <input id="s-url" type="text" value="${esc(ai.baseUrl)}" placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" />
            </div>
            <div class="zt-field">
              <label>文本模型（推荐知识点 / 题目理解）</label>
              <input id="s-model" type="text" list="zt-model-list" value="${esc(ai.model)}" placeholder="qwen-plus / deepseek-chat" />
            </div>
            <div class="zt-field">
              <label>视觉识图模型（图片转文字+LaTeX）</label>
              <input id="s-vmodel" type="text" list="zt-vmodel-list" value="${esc(ai.visionModel || '')}" placeholder="qwen-vl-plus / qwen-vl-max" />
            </div>
            <datalist id="zt-model-list">
              <option value="qwen-plus"></option>
              <option value="qwen-max"></option>
              <option value="qwen-turbo"></option>
              <option value="deepseek-chat"></option>
            </datalist>
            <datalist id="zt-vmodel-list">
              <option value="qwen-vl-plus"></option>
              <option value="qwen-vl-max"></option>
              <option value="qwen2.5-vl-72b-instruct"></option>
              <option value="qwen2.5-vl-7b-instruct"></option>
              <option value="qwen3-vl-plus"></option>
            </datalist>
            <div class="zt-field full">
              <label>API Key</label>
              <input id="s-key" type="password" value="${esc(ai.apiKey || '')}" placeholder="sk-..." />
            </div>
            <div class="zt-field">
              <label>温度参数 Temperature (${ai.temperature ?? 0.3})</label>
              <input id="s-temp" type="number" step="0.1" min="0" max="1" value="${ai.temperature ?? 0.3}" />
            </div>
          </div>

          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;">
            <button class="btn btn-zt" id="s-save">保存 AI 设置</button>
            <button class="btn" id="s-test">测试文本模型连通性</button>
            <button class="btn" id="s-fetch-models">拉取当前 Key 可用模型</button>
          </div>
          <div id="s-models-box" style="margin-top:12px;display:none;padding:12px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;"></div>
        </div>

        <div class="zt-card">
          <h3 style="font-size:16px;font-weight:800;margin-bottom:14px;">本地 SQLite 数据与存储概况</h3>
          <div style="display:flex;flex-direction:column;gap:10px;font-size:13.5px;margin-bottom:20px;">
            <div class="zt-region-chip"><span>已导入试卷数</span><strong>${st.papersCount ?? 0} 份</strong></div>
            <div class="zt-region-chip"><span>题库总题数</span><strong>${st.questionsCount ?? 0} 题</strong></div>
            <div class="zt-region-chip"><span>已结构化文本题数</span><strong>${st.recognizedCount ?? 0} 题</strong></div>
            <div class="zt-region-chip"><span>知识点标签库</span><strong>${st.knowledgeCount ?? 0} 个</strong></div>
            <div style="font-size:12px;color:var(--text-muted);padding:10px;background:#f8fafc;border-radius:10px;word-break:break-all;">
              <div><strong>SQLite 路径：</strong>${esc(st.dbPath || '')}</div>
              <div style="margin-top:4px;"><strong>试卷目录：</strong>${esc(st.papersDir || '')}</div>
            </div>
          </div>

          <button class="btn btn-danger-soft" id="s-reset-samples">清空题库并恢复浙江技术内置样题</button>
        </div>
      </div>
    `;

    document.getElementById('s-provider').addEventListener('change', (e) => {
      const p = PROVIDER_PRESETS[e.target.value];
      if (p && e.target.value !== 'custom') {
        document.getElementById('s-url').value = p.baseUrl;
        document.getElementById('s-model').value = p.model;
        document.getElementById('s-vmodel').value = p.visionModel;
      }
    });

    function readAiForm() {
      return {
        provider: document.getElementById('s-provider').value,
        baseUrl: document.getElementById('s-url').value.trim(),
        model: document.getElementById('s-model').value.trim(),
        visionModel: document.getElementById('s-vmodel').value.trim(),
        apiKey: document.getElementById('s-key').value.trim(),
        temperature: Number(document.getElementById('s-temp').value) || 0.3
      };
    }

    document.getElementById('s-save').addEventListener('click', async () => {
      const { ai: saved } = await api('/api/zhiti/settings', { method: 'PUT', body: JSON.stringify({ ai: readAiForm() }) });
      zt.settings = saved;
      toastFn('✓ AI 配置已保存至本地 SQLite');
    });

    document.getElementById('s-test').addEventListener('click', async () => {
      const btn = document.getElementById('s-test');
      btn.disabled = true; btn.textContent = '正在测试连接...';
      try {
        const res = await api('/api/zhiti/ai/test', { method: 'POST', body: JSON.stringify({ ai: readAiForm() }) });
        toastFn(`✓ 连接成功：${res.reply.slice(0, 40)}`);
      } catch (err) {
        toastFn(err.message);
      } finally {
        btn.disabled = false; btn.textContent = '测试文本模型连通性';
      }
    });

    document.getElementById('s-fetch-models').addEventListener('click', async () => {
      const btn = document.getElementById('s-fetch-models');
      const box = document.getElementById('s-models-box');
      btn.disabled = true; btn.textContent = '正在拉取...';
      try {
        const { models } = await api('/api/zhiti/ai/models', { method: 'POST', body: JSON.stringify({ ai: readAiForm() }) });
        if (!models.length) {
          toastFn('接口未返回模型列表，请手动填写常用模型名如 qwen-vl-plus');
          return;
        }
        const vlModels = models.filter(m => /vl|vision|omni|4o|gemini/i.test(m));
        const txtModels = models.filter(m => !/vl|embedding|tts|asr|wanx|cosyvoice/i.test(m)).slice(0, 20);
        box.style.display = 'block';
        box.innerHTML = `
          <div style="font-weight:800;margin-bottom:6px;color:#0f172a;">当前 Key 可用模型（点击即可一键填入）：</div>
          ${vlModels.length ? `<div style="margin-bottom:8px;"><span style="color:#c0562e;font-weight:700;">视觉识图模型：</span>${vlModels.slice(0, 18).map(m => `<button type="button" class="btn" data-pick-vl="${esc(m)}" style="padding:2px 8px;font-size:11px;margin:2px;">${esc(m)}</button>`).join('')}</div>` : ''}
          <div><span style="color:#2563eb;font-weight:700;">文本模型：</span>${txtModels.map(m => `<button type="button" class="btn" data-pick-txt="${esc(m)}" style="padding:2px 8px;font-size:11px;margin:2px;">${esc(m)}</button>`).join('')}</div>
        `;
        box.querySelectorAll('[data-pick-vl]').forEach(b => {
          b.addEventListener('click', () => {
            document.getElementById('s-vmodel').value = b.dataset.pickVl;
            toastFn(`已填入视觉模型：${b.dataset.pickVl}（请点击“保存 AI 设置”）`);
          });
        });
        box.querySelectorAll('[data-pick-txt]').forEach(b => {
          b.addEventListener('click', () => {
            document.getElementById('s-model').value = b.dataset.pickTxt;
            toastFn(`已填入文本模型：${b.dataset.pickTxt}（请点击“保存 AI 设置”）`);
          });
        });
        toastFn(`✓ 拉取成功，共 ${models.length} 个模型`);
      } catch (err) {
        toastFn(err.message);
      } finally {
        btn.disabled = false; btn.textContent = '拉取当前 Key 可用模型';
      }
    });

    document.getElementById('s-reset-samples').addEventListener('click', async () => {
      if (!confirm('确认清空当前所有导入试卷与题目，并恢复 4 道浙江技术内置样题？')) return;
      await api('/api/zhiti/clear', { method: 'POST', body: JSON.stringify({ restoreSamples: true }) });
      zt.selectedIds = [];
      zt.cutPaperId = null;
      await refreshCoreData();
      toastFn('✓ 题库已重置并恢复内置样题');
      renderShell();
    });
  }

  async function mount(container, subtab, showToast) {
    hostContainer = container;
    if (showToast) toastFn = showToast;
    const valid = ['import', 'cut', 'bank', 'export', 'settings'];
    if (subtab && valid.includes(subtab)) zt.tab = subtab;
    container.innerHTML = `<div style="text-align:center;padding:60px;color:#64748b;">正在加载知题 AI 智能题库...</div>`;
    await refreshCoreData();
    renderShell();
  }

  global.ZhiTiApp = { mount };
})(window);
