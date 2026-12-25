/**
 * 知题（ZhiTi）AI 智能题库前端主模块
 * 包含：试卷导入（PDF/Word/图片）、交互式 SVG 框选切题（跨页多区域合并 + 答案框选）、
 * 智能题库（多维筛选 + KaTeX 公式 + AI 识题/批处理/推荐知识点/题目理解）、组卷导出（Word/PDF/PPT/ZIP）与 AI 设置。
 */
(function (global) {
  const { el, txt, iconMarkup } = global.SVGKit;
  const { renderMathHtml, cropFigureFromImage, hydrateInlineFigures, parseFigureOpts, formatFigureTag, parseEraseOps, serializeEraseOps, applyFigureErase, exportWordDocx, exportPdf, exportPptx, exportZip } = global.ZhiTiExport;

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
    allQuestions: [], // 全量题库缓存（供组卷篮不受题库筛选影响）
    knowledge: [],
    settings: null,
    stats: null,
    selectedIds: [], // 组卷导出篮题目 ID 列表（保序，持久化至 SQLite）
    exportCheckedIds: [], // 组卷篮内勾选用于批量移出的题目 ID
    questionSets: [], // 数据库中已保存的题单列表
    activeSetId: null, // 当前加载的题单 ID（null 表示新建/未存档状态）
    bankPage: 1,
    bankPageSize: 8,
    exportPage: 1,
    exportPageSize: 10,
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
    cutZoom: 1.0,
    cutMode: 'question', // 'question' | 'answer'
    cutSubject: '', // 切题时记住当前选择的学科分类（留空则跟随当前试卷）
    cutQuestionType: '单选题',
    cutDifficulty: 3,
    cutTargetQuestionId: null,
    cutPendingRegions: [], // [{ page, x, y, w, h, dataUrl, width, height }]
    cutPdfDoc: null,
    cutImgObj: null,
    cutCanvasW: 0,
    cutCanvasH: 0,
    // 导出选项
    exportOpts: {
      title: '浙江省高中技术选考专题训练卷',
      subtitle: '郑老师的技术课 × 智能题库',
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

  const DEFAULT_EXPORT_OPTS = {
    title: '浙江省高中技术选考专题训练卷',
    subtitle: '郑老师的技术课 × 智能题库',
    fileName: '浙江高中技术专题卷',
    pageSize: 'a4',
    margin: 18,
    scale: 0.92,
    showNumber: true,
    onePerPage: false,
    showAnswer: true
  };

  let basketSaveTimer = null;
  function saveBasketToDb(immediate = true) {
    const doSave = () => {
      api('/api/zhiti/basket', {
        method: 'PUT',
        body: JSON.stringify({
          selectedIds: zt.selectedIds,
          exportOpts: zt.exportOpts,
          activeSetId: zt.activeSetId
        })
      }).catch(() => {});
    };
    clearTimeout(basketSaveTimer);
    if (immediate) doSave();
    else basketSaveTimer = setTimeout(doSave, 350);
  }

  async function refreshQuestionSets() {
    const res = await api('/api/zhiti/sets');
    zt.questionSets = res.sets || [];
    if (zt.activeSetId && !zt.questionSets.some(s => s.id === zt.activeSetId)) {
      zt.activeSetId = null;
    }
  }

  async function refreshCoreData() {
    const [pRes, kRes, sRes, bRes, allQRes, setsRes] = await Promise.all([
      api('/api/zhiti/papers'),
      api('/api/zhiti/knowledge'),
      api('/api/zhiti/settings'),
      api('/api/zhiti/basket'),
      api('/api/zhiti/questions'),
      api('/api/zhiti/sets')
    ]);
    zt.papers = pRes.papers || [];
    zt.knowledge = kRes.knowledge || [];
    zt.settings = sRes.ai;
    zt.stats = sRes.stats;
    zt.allQuestions = allQRes.questions || [];
    zt.questionSets = setsRes.sets || [];
    if (Array.isArray(bRes.selectedIds)) {
      zt.selectedIds = bRes.selectedIds;
    }
    if (bRes.exportOpts && typeof bRes.exportOpts === 'object') {
      zt.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...zt.exportOpts, ...bRes.exportOpts };
    }
    zt.activeSetId = bRes.activeSetId && zt.questionSets.some(s => s.id === Number(bRes.activeSetId))
      ? Number(bRes.activeSetId)
      : null;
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

          ${zt.cutMode === 'question' ? (() => {
            const curSubj = zt.cutSubject || activePaper.subject || '信息技术';
            const subjList = SUBJECTS.includes(curSubj) ? SUBJECTS : [curSubj, ...SUBJECTS];
            return `
            <div class="zt-form-grid" style="margin-bottom:12px;">
              <div class="zt-field full">
                <label>学科分类</label>
                <select id="zt-cut-subj">${subjList.map(s => `<option value="${esc(s)}" ${s === curSubj ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
              </div>
              <div class="zt-field">
                <label>题型</label>
                <select id="zt-cut-qtype">${QUESTION_TYPES.map(t => `<option value="${t}" ${t === zt.cutQuestionType ? 'selected' : ''}>${t}</option>`).join('')}</select>
              </div>
              <div class="zt-field">
                <label>难度</label>
                <select id="zt-cut-diff">${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${d === zt.cutDifficulty ? 'selected' : ''}>${DIFF_LABELS[d]}</option>`).join('')}</select>
              </div>
            </div>
          `;
          })() : `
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
      zt.cutSubject = '';
      zt.cutPendingRegions = [];
      zt.cutPdfDoc = null;
      renderShell();
    });
    const cutSubjEl = document.getElementById('zt-cut-subj');
    if (cutSubjEl) cutSubjEl.addEventListener('change', (e) => { zt.cutSubject = e.target.value; });
    const cutQtypeEl = document.getElementById('zt-cut-qtype');
    if (cutQtypeEl) cutQtypeEl.addEventListener('change', (e) => { zt.cutQuestionType = e.target.value; });
    const cutDiffEl = document.getElementById('zt-cut-diff');
    if (cutDiffEl) cutDiffEl.addEventListener('change', (e) => { zt.cutDifficulty = Number(e.target.value) || 3; });
    document.getElementById('zt-mode-q').addEventListener('click', () => { zt.cutMode = 'question'; zt.cutPendingRegions = []; renderShell(); });
    document.getElementById('zt-mode-a').addEventListener('click', () => { zt.cutMode = 'answer'; zt.cutPendingRegions = []; renderShell(); });
    document.getElementById('zt-zoom-in').addEventListener('click', () => { zt.cutZoom = Math.min(2.2, +(zt.cutZoom + 0.1).toFixed(2)); renderShell(); });
    document.getElementById('zt-zoom-out').addEventListener('click', () => { zt.cutZoom = Math.max(0.6, +(zt.cutZoom - 0.1).toFixed(2)); renderShell(); });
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

    // 保存切题（纵向拼接多区域 + 等待动画 + 重复题提醒）
    const saveCutBtn = document.getElementById('zt-save-cut');
    const clearCutBtn = document.getElementById('zt-clear-cut');
    const defaultSaveHtml = saveCutBtn.innerHTML;

    const setCutSaving = (loading, text) => {
      saveCutBtn.disabled = loading;
      if (clearCutBtn) clearCutBtn.disabled = loading;
      saveCutBtn.innerHTML = loading
        ? `<span class="zt-spinner"></span><span>${esc(text || '正在保存...')}</span>`
        : defaultSaveHtml;
    };

    saveCutBtn.addEventListener('click', async () => {
      if (saveCutBtn.disabled) return;
      if (!zt.cutPendingRegions.length) { toastFn('请先在试卷页面拖拽框选至少一个区域'); return; }

      setCutSaving(true, zt.cutMode === 'question' ? '正在拼接并检测重复题...' : '正在拼接保存答案图...');
      try {
        const stitched = await stitchRegions(zt.cutPendingRegions);

        if (zt.cutMode === 'question') {
          const pendingNormRegions = zt.cutPendingRegions.map(({ page, x, y, w, h }) => ({ page, x, y, w, h }));
          const dupMatches = await findDuplicateCutQuestions(activePaper.id, pendingNormRegions, stitched);
          if (dupMatches.length > 0) {
            setCutSaving(false);
            const proceed = await confirmDuplicateCutModal(dupMatches, stitched);
            if (!proceed) {
              toastFn('已取消保存重复题目');
              return;
            }
            setCutSaving(true, '正在合并保存为新题...');
          } else {
            setCutSaving(true, '正在合并保存为新题...');
          }

          const cutSubj = (document.getElementById('zt-cut-subj')?.value || zt.cutSubject || activePaper.subject || '信息技术').trim();
          const qtype = document.getElementById('zt-cut-qtype').value;
          const diff = Number(document.getElementById('zt-cut-diff').value);
          zt.cutSubject = cutSubj;
          zt.cutQuestionType = qtype;
          zt.cutDifficulty = diff;
          const { question } = await api('/api/zhiti/questions', {
            method: 'POST',
            body: JSON.stringify({
              paper_id: activePaper.id,
              subject: cutSubj,
              image: stitched,
              regions: pendingNormRegions,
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
          if (!targetId) {
            setCutSaving(false);
            toastFn('请先切出一道题目再绑定答案图');
            return;
          }
          setCutSaving(true, '正在绑定参考答案图...');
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
        setCutSaving(false);
        toastFn(err.message || '保存失败，请重试');
      }
    });

    // 渲染试卷当前页并挂载 SVG 框选层
    await mountPaperPageCanvas(activePaper);
  }

  // 缓存题库已有图片的 24×24 灰度视觉指纹，加速重复题检测
  const imgFingerprintCache = new Map();
  async function getImageFingerprint(cacheKey, dataUrl) {
    if (!dataUrl) return null;
    if (cacheKey && imgFingerprintCache.has(cacheKey)) {
      return imgFingerprintCache.get(cacheKey);
    }
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = dataUrl;
      });
      const nw = img.naturalWidth || 1;
      const nh = img.naturalHeight || 1;
      const S = 24;
      const c = document.createElement('canvas');
      c.width = S;
      c.height = S;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, S, S);
      ctx.drawImage(img, 0, 0, S, S);
      const px = ctx.getImageData(0, 0, S, S).data;
      const gray = new Float32Array(S * S);
      let sum = 0;
      for (let i = 0; i < S * S; i++) {
        const v = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
        gray[i] = v;
        sum += v;
      }
      const mean = sum / gray.length;
      let normSq = 0;
      for (let i = 0; i < gray.length; i++) {
        const dv = gray[i] - mean;
        normSq += dv * dv;
      }
      const fp = { aspect: nw / nh, gray, mean, norm: Math.sqrt(normSq) };
      if (cacheKey) imgFingerprintCache.set(cacheKey, fp);
      return fp;
    } catch (_) {
      return null;
    }
  }

  function compareFingerprints(fpA, fpB) {
    if (!fpA || !fpB) return { mad: 255, ncc: 0, aspectDiff: 1 };
    const aspectDiff = Math.abs(fpA.aspect - fpB.aspect) / Math.max(fpA.aspect, fpB.aspect, 0.01);
    let absSum = 0;
    let dot = 0;
    for (let i = 0; i < fpA.gray.length; i++) {
      absSum += Math.abs(fpA.gray[i] - fpB.gray[i]);
      dot += (fpA.gray[i] - fpA.mean) * (fpB.gray[i] - fpB.mean);
    }
    const mad = absSum / fpA.gray.length;
    const denom = fpA.norm * fpB.norm;
    const ncc = denom > 1e-3 ? dot / denom : (mad < 2 ? 1 : 0);
    return { mad, ncc, aspectDiff };
  }

  /** 检测待保存的切题是否与题库已有题目重复（同卷选区重合 + 全库图片相似度） */
  async function findDuplicateCutQuestions(paperId, pendingRegions, stitchedDataUrl) {
    const pool = (zt.allQuestions && zt.allQuestions.length) ? zt.allQuestions : zt.questions;
    if (!pool || !pool.length) return [];

    const matches = [];
    const matchedIds = new Set();

    // 1. 同试卷同页选区空间重合度检测
    for (const q of pool) {
      if (Number(q.paper_id) !== Number(paperId)) continue;
      const regs = Array.isArray(q.regions) ? q.regions : [];
      if (!regs.length) continue;
      let bestScore = 0;
      let hitPage = null;
      for (const r1 of pendingRegions) {
        for (const r2 of regs) {
          if (Number(r1.page) !== Number(r2.page)) continue;
          const ix1 = Math.max(r1.x, r2.x);
          const iy1 = Math.max(r1.y, r2.y);
          const ix2 = Math.min(r1.x + r1.w, r2.x + r2.w);
          const iy2 = Math.min(r1.y + r1.h, r2.y + r2.h);
          const iw = Math.max(0, ix2 - ix1);
          const ih = Math.max(0, iy2 - iy1);
          const inter = iw * ih;
          if (inter <= 0) continue;
          const a1 = r1.w * r1.h;
          const a2 = r2.w * r2.h;
          const union = a1 + a2 - inter;
          const iou = union > 0 ? inter / union : 0;
          const contain = Math.min(a1, a2) > 0 ? inter / Math.min(a1, a2) : 0;
          if (iou >= 0.45 || contain >= 0.68) {
            const score = Math.max(iou, contain);
            if (score > bestScore) {
              bestScore = score;
              hitPage = r1.page;
            }
          }
        }
      }
      if (bestScore > 0) {
        matchedIds.add(q.id);
        matches.push({
          question: q,
          score: bestScore,
          reason: `同试卷第 ${hitPage} 页选区重合度 ${Math.round(bestScore * 100)}%`
        });
      }
    }

    // 2. 全库切图精确一致 / 视觉指纹相似度检测
    const newFp = await getImageFingerprint(null, stitchedDataUrl);
    for (const q of pool) {
      if (matchedIds.has(q.id) || !q.image) continue;
      if (q.image === stitchedDataUrl) {
        matchedIds.add(q.id);
        matches.push({
          question: q,
          score: 1,
          reason: '与题库中已有切图完全一致'
        });
        continue;
      }
      if (!newFp) continue;
      const fpKey = `${q.id}:${q.image.length}`;
      const oldFp = await getImageFingerprint(fpKey, q.image);
      const { mad, ncc, aspectDiff } = compareFingerprints(newFp, oldFp);
      if (aspectDiff <= 0.14 && mad <= 12 && ncc >= 0.90) {
        matchedIds.add(q.id);
        matches.push({
          question: q,
          score: ncc,
          reason: `切图视觉相似度高达 ${Math.round(ncc * 100)}%`
        });
      }
    }

    matches.sort((a, b) => b.score - a.score);
    return matches.slice(0, 3);
  }

  /** 弹出重复题目对比提醒弹窗，返回 Promise<boolean>（true=仍要保存，false=取消） */
  function confirmDuplicateCutModal(matches, newStitchedImg) {
    return new Promise((resolve) => {
      const top = matches[0];
      const q = top.question;
      const modalRoot = document.getElementById('modal-root');
      modalRoot.classList.remove('hidden');
      const extraHint = matches.length > 1
        ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">另检测到相似题：${matches.slice(1).map(m => `#${m.question.id}（${esc(m.reason)}）`).join('、')}</div>`
        : '';

      modalRoot.innerHTML = `
        <div class="modal-card" style="max-width:720px;">
          <div class="modal-header">
            <h3 style="font-size:17px;font-weight:900;color:#b45309;">⚠️ 检测到疑似重复题目</h3>
            <button class="btn" id="zt-dup-close" style="padding:5px 12px;">关闭</button>
          </div>

          <div style="padding:10px 14px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;font-size:13px;color:#92400e;">
            <div>当前框选内容与题库中 <strong>#${q.id}</strong> 高度相似：<strong>${esc(top.reason)}</strong></div>
            ${q.paper_title ? `<div style="font-size:12px;margin-top:3px;">已有题目出处：${esc(q.paper_title)}</div>` : ''}
            ${extraHint}
          </div>

          <div class="zt-dup-compare">
            <div class="zt-dup-box">
              <div style="font-size:12.5px;font-weight:800;color:var(--text-primary);">本次待保存切图</div>
              <img src="${newStitchedImg}" alt="本次切图" />
            </div>
            <div class="zt-dup-box">
              <div style="font-size:12.5px;font-weight:800;color:var(--zt-primary);">题库已有题目 #${q.id}</div>
              ${q.image ? `<img src="${q.image}" alt="已有题目切图" />` : `<div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px;">（纯文字题目）</div>`}
              ${q.text ? `<div style="font-size:12px;color:var(--text-secondary);max-height:60px;overflow:hidden;">${esc(q.text.slice(0, 90))}</div>` : ''}
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:12px;">
            <button class="btn btn-zt" id="zt-dup-cancel">取消保存（避免重复）</button>
            <button class="btn" id="zt-dup-force">仍要保存为新题</button>
          </div>
        </div>
      `;

      const done = (val) => {
        modalRoot.classList.add('hidden');
        resolve(val);
      };
      document.getElementById('zt-dup-close').addEventListener('click', () => done(false));
      document.getElementById('zt-dup-cancel').addEventListener('click', () => done(false));
      document.getElementById('zt-dup-force').addEventListener('click', () => done(true));
    });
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
        const displayVp = page.getViewport({ scale: zt.cutZoom });
        const hiScale = Math.max(3.2, zt.cutZoom * 2.4);
        const hiVp = page.getViewport({ scale: hiScale });
        const dispW = Math.floor(displayVp.width);
        const dispH = Math.floor(displayVp.height);
        canvas.width = Math.floor(hiVp.width);
        canvas.height = Math.floor(hiVp.height);
        canvas.style.width = `${dispW}px`;
        canvas.style.height = `${dispH}px`;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: hiVp }).promise;
        setupSvgCropLayer(cropSvg, canvas, dispW, dispH);
      } else if (paper.source_type === 'image') {
        zt.cutTotalPages = 1;
        if (pgInd) pgInd.textContent = `第 1 / 1 页`;
        const img = await new Promise((res, rej) => {
          const im = new Image();
          im.onload = () => res(im);
          im.onerror = rej;
          im.src = fileUrl;
        });
        const dispW = Math.round(img.naturalWidth * zt.cutZoom * 0.75);
        const dispH = Math.round(img.naturalHeight * zt.cutZoom * 0.75);
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.style.width = `${dispW}px`;
        canvas.style.height = `${dispH}px`;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setupSvgCropLayer(cropSvg, canvas, dispW, dispH);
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

  /** 代码绘制交互式 SVG 框选层（高对比彩色十字准星引导线 + 300 DPI 高分像素裁剪） */
  function setupSvgCropLayer(svgEl, sourceCanvas, displayW, displayH) {
    const w = displayW || sourceCanvas.width;
    const h = displayH || sourceCanvas.height;
    const scaleX = sourceCanvas.width / w;
    const scaleY = sourceCanvas.height / h;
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
        const sx = Math.round(curRect.x * scaleX);
        const sy = Math.round(curRect.y * scaleY);
        const sw = Math.max(16, Math.round(curRect.w * scaleX));
        const sh = Math.max(16, Math.round(curRect.h * scaleY));
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = sw;
        cropCanvas.height = sh;
        cropCanvas.getContext('2d').drawImage(
          sourceCanvas,
          sx, sy, sw, sh,
          0, 0, sw, sh
        );
        zt.cutPendingRegions.push({
          page: zt.cutPage,
          x: +(curRect.x / w).toFixed(4),
          y: +(curRect.y / h).toFixed(4),
          w: +(curRect.w / w).toFixed(4),
          h: +(curRect.h / h).toFixed(4),
          width: sw,
          height: sh,
          dataUrl: cropCanvas.toDataURL('image/png')
        });
        renderShell();
      } else {
        redrawOverlay();
      }
      curRect = null;
    };
  }

  // ==================== 3. 智能题库视图（每页 8 题，四列网格，上下分页） ====================
  function renderBankView(elRoot) {
    const unrecognizedCount = zt.questions.filter(q => !q.text.trim() && q.image).length;
    const unanalyzedCount = zt.questions.filter(q => (q.text || '').trim() && !(q.analysis_done && (q.analysis || '').trim())).length;
    const analyzableCount = zt.questions.filter(q => (q.text || '').trim()).length;
    const totalCount = zt.questions.length;
    const pageSize = zt.bankPageSize || 8;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    zt.bankPage = Math.max(1, Math.min(totalPages, zt.bankPage || 1));
    const startIdx = (zt.bankPage - 1) * pageSize;
    const pageQuestions = zt.questions.slice(startIdx, startIdx + pageSize);
    const rangeStart = totalCount ? startIdx + 1 : 0;
    const rangeEnd = startIdx + pageQuestions.length;

    const buildPagerHtml = (pos) => {
      if (totalCount === 0) return '';
      const pageNums = [];
      for (let p = 1; p <= totalPages; p++) {
        if (p === 1 || p === totalPages || Math.abs(p - zt.bankPage) <= 2) {
          pageNums.push(p);
        } else if (pageNums[pageNums.length - 1] !== '...') {
          pageNums.push('...');
        }
      }
      return `
        <div class="zt-bank-pager ${pos}">
          <span style="font-size:12.5px;color:var(--text-secondary);">
            第 <strong>${zt.bankPage}</strong> / <strong>${totalPages}</strong> 页（显示第 ${rangeStart}–${rangeEnd} 题，每页 ${pageSize} 题，共 ${totalCount} 题）
          </span>
          <div class="zt-pager-btns">
            <button type="button" class="btn zt-pager-btn" data-bank-pg="1" ${zt.bankPage <= 1 ? 'disabled' : ''}>⏮ 首页</button>
            <button type="button" class="btn zt-pager-btn" data-bank-pg="${zt.bankPage - 1}" ${zt.bankPage <= 1 ? 'disabled' : ''}>◀ 上一页</button>
            ${pageNums.map(p => p === '...'
              ? `<span style="padding:0 4px;color:var(--text-muted);">...</span>`
              : `<button type="button" class="btn zt-pager-btn ${p === zt.bankPage ? 'active' : ''}" data-bank-pg="${p}">${p}</button>`
            ).join('')}
            <button type="button" class="btn zt-pager-btn" data-bank-pg="${zt.bankPage + 1}" ${zt.bankPage >= totalPages ? 'disabled' : ''}>下一页 ▶</button>
            <button type="button" class="btn zt-pager-btn" data-bank-pg="${totalPages}" ${zt.bankPage >= totalPages ? 'disabled' : ''}>末页 ⏭</button>
          </div>
        </div>
      `;
    };

    elRoot.innerHTML = `
      <div class="zt-card" id="zt-bank-card">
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

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span style="font-size:13.5px;font-weight:700;">共匹配 <strong>${totalCount}</strong> 道题</span>
            <button class="btn" id="zt-select-all-export" style="padding:6px 12px;font-size:12.5px;">全选加入组卷篮 (${zt.selectedIds.length})</button>
            <button class="btn" id="zt-new-manual-q" style="padding:6px 12px;font-size:12.5px;">＋ 手动录入新题</button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${zt.questions.some(q => q.paper_id && Array.isArray(q.regions) && q.regions.length > 0) ? `<button class="btn" id="zt-hd-upgrade" style="padding:7px 14px;font-size:12.5px;">✨ 一键高清重绘题图 (300 DPI)</button>` : ''}
            ${analyzableCount > 0 ? `<button class="btn" id="zt-batch-ana" style="padding:7px 14px;font-size:12.5px;">${iconMarkup('sparkles')} 一键题目理解${unanalyzedCount > 0 ? ` (${unanalyzedCount})` : ''}</button>` : ''}
            ${unrecognizedCount > 0 ? `<button class="btn btn-zt" id="zt-batch-rec" style="padding:7px 14px;font-size:12.5px;">${iconMarkup('sparkles', '#fff')} 一键批量 AI 识题 (${unrecognizedCount})</button>` : ''}
            ${zt.selectedIds.length > 0 ? `<button class="btn btn-primary-it" id="zt-go-export-now" style="padding:7px 14px;font-size:12.5px;">去组卷导出 (${zt.selectedIds.length}) →</button>` : ''}
          </div>
        </div>

        ${buildPagerHtml('top')}

        <div id="zt-q-list" class="zt-q-grid">
          ${pageQuestions.length === 0 ? `<div style="grid-column:1 / -1;padding:48px;text-align:center;color:#94a3b8;">没有符合条件的题目，可清空筛选条件、导入试卷切题或点击“手动录入新题”。</div>` : pageQuestions.map(q => {
            const isSel = zt.selectedIds.includes(q.id);
            return `
              <article class="zt-question-card ${isSel ? 'selected' : ''}">
                <div class="zt-q-top">
                  <div class="zt-q-badges">
                    <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:800;font-size:13.5px;">
                      <input type="checkbox" class="zt-q-chk" data-qid="${q.id}" ${isSel ? 'checked' : ''} />
                      #${q.id}
                    </label>
                    <select class="badge zt-badge-select ${q.subject === '通用技术' ? 'badge-gt' : 'badge-it'}" data-quick-subj="${q.id}" title="点击直接修改分类">
                      ${(SUBJECTS.includes(q.subject) ? SUBJECTS : [q.subject, ...SUBJECTS]).map(s => `<option value="${esc(s)}" ${q.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                    </select>
                    <span class="badge badge-neutral">${esc(q.question_type)}</span>
                    <span class="badge badge-neutral">${'★'.repeat(q.difficulty || 3)}${'☆'.repeat(5 - (q.difficulty || 3))}</span>
                    ${q.analysis_done ? `<span class="badge zt-badge-analyzed" title="数据库已标记完成解析（批量解析将自动跳过）">✓ 已解析</span>` : ''}
                    ${q.paper_title ? `<span style="font-size:12px;color:var(--text-muted);">出处：${esc(q.paper_title)}</span>` : ''}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    ${(q.knowledge || []).map(k => `<span class="zt-kp-tag">${esc(k)}</span>`).join('')}
                  </div>
                </div>

                <div class="zt-q-body">
                  ${q.text ? `<div class="zt-q-text">${renderMathHtml(q.text, { questionId: q.id })}</div>` : `<div style="font-size:12.5px;color:#d97706;">（尚未识别文字，可点击下方「AI 识题」转为可编辑文字与 LaTeX 公式）</div>`}
                  ${q.image ? ((q.text || '').trim()
                    ? `<details class="zt-orig-details"><summary>查看题目原始整图（备查）</summary><div class="zt-q-img-wrap" style="margin-top:6px;"><img src="${q.image}" alt="题目原图" /></div></details>`
                    : `<div class="zt-q-img-wrap"><img src="${q.image}" alt="题目原图" /></div>`) : ''}
                  ${q.answer ? `
                    <details class="zt-fold-details zt-fold-answer">
                      <summary><span>参考答案</span><span class="zt-fold-hint">点击展开详情</span></summary>
                      <div class="zt-fold-body">${renderMathHtml(q.answer)}</div>
                    </details>
                  ` : ''}
                  ${q.answer_image ? `
                    <details class="zt-orig-details">
                      <summary>查看参考答案截图（点击展开）</summary>
                      <div class="zt-q-img-wrap" style="margin-top:6px;"><img src="${q.answer_image}" alt="答案原图" /></div>
                    </details>
                  ` : ''}
                  ${q.analysis ? `
                    <details class="zt-fold-details zt-fold-analysis">
                      <summary><span>解析 / AI 题目理解</span><span class="zt-fold-hint">点击展开详情</span></summary>
                      <div class="zt-fold-body">${renderMathHtml(q.analysis)}</div>
                    </details>
                  ` : ''}
                </div>

                <div class="zt-q-actions">
                  ${q.image ? `<button class="btn" data-ai-rec="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 识题</button>` : ''}
                  <button class="btn" data-paper-add-fig="${q.id}" style="padding:5px 11px;font-size:12px;" title="从原试卷页面框选截取配图插入本题">📄 从原卷补截配图</button>
                  <button class="btn btn-zt" data-import-ans="${q.id}" style="padding:5px 11px;font-size:12px;">${iconMarkup('upload', '#fff')} 录入 / 导入答案</button>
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

        ${buildPagerHtml('bottom')}
      </div>
    `;

    // 顶部与底部分页按钮事件
    elRoot.querySelectorAll('[data-bank-pg]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextPg = Number(btn.dataset.bankPg);
        if (nextPg >= 1 && nextPg <= totalPages && nextPg !== zt.bankPage) {
          zt.bankPage = nextPg;
          renderShell();
          const card = document.getElementById('zt-bank-card');
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    // 筛选事件
    const applyFilter = async () => {
      zt.filters.q = document.getElementById('zt-f-q').value.trim();
      zt.filters.subject = document.getElementById('zt-f-subj').value;
      zt.filters.question_type = document.getElementById('zt-f-type').value;
      zt.filters.difficulty = document.getElementById('zt-f-diff').value;
      zt.filters.knowledge = document.getElementById('zt-f-kp').value;
      zt.bankPage = 1;
      await refreshQuestions();
      renderShell();
    };
    document.getElementById('zt-btn-search').addEventListener('click', applyFilter);
    document.getElementById('zt-f-q').addEventListener('keydown', e => { if (e.key === 'Enter') applyFilter(); });
    ['zt-f-subj', 'zt-f-type', 'zt-f-diff', 'zt-f-kp'].forEach(id => {
      document.getElementById(id).addEventListener('change', applyFilter);
    });

    // 勾选加入组卷篮（原地更新，避免页面滚动跳转）
    const updateBankSelectionUi = () => {
      const selAllBtn = document.getElementById('zt-select-all-export');
      if (selAllBtn) selAllBtn.textContent = `全选加入组卷篮 (${zt.selectedIds.length})`;
      const tabBadge = document.querySelector('[data-zt-tab="export"] .zt-badge-count');
      if (tabBadge) tabBadge.textContent = String(zt.selectedIds.length);
      const goBtn = document.getElementById('zt-go-export-now');
      if (goBtn) {
        goBtn.textContent = `去组卷导出 (${zt.selectedIds.length}) →`;
        goBtn.style.display = zt.selectedIds.length > 0 ? '' : 'none';
      } else if (zt.selectedIds.length > 0) {
        const y = window.scrollY;
        renderShell();
        window.scrollTo(0, y);
      }
    };

    elRoot.querySelectorAll('.zt-q-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const id = Number(chk.dataset.qid);
        if (chk.checked) {
          if (!zt.selectedIds.includes(id)) zt.selectedIds.push(id);
        } else {
          zt.selectedIds = zt.selectedIds.filter(x => x !== id);
        }
        saveBasketToDb(true);
        const card = chk.closest('.zt-question-card');
        if (card) card.classList.toggle('selected', chk.checked);
        updateBankSelectionUi();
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
      saveBasketToDb(true);
      renderShell();
    });

    const goExp = document.getElementById('zt-go-export-now');
    if (goExp) goExp.addEventListener('click', () => { zt.tab = 'export'; renderShell(); });

    document.getElementById('zt-new-manual-q').addEventListener('click', () => openQuestionModal(null));

    // 一键高清重绘已有切图题目（按原试卷 3.5× 300 DPI 重裁并更新 SQLite）
    const hdBtn = document.getElementById('zt-hd-upgrade');
    if (hdBtn) {
      hdBtn.addEventListener('click', async () => {
        const paperMap = new Map(zt.papers.map(p => [p.id, p]));
        const targets = zt.questions.filter(q => q.paper_id && Array.isArray(q.regions) && q.regions.length > 0 && paperMap.get(q.paper_id)?.file_path);
        if (!targets.length) { toastFn('当前列表中没有可从原试卷高清重绘的切图题'); return; }
        hdBtn.disabled = true;
        const pdfCache = new Map();
        let done = 0;
        try {
          const pdfjs = await getPdfJs();
          for (let i = 0; i < targets.length; i++) {
            const q = targets[i];
            const paper = paperMap.get(q.paper_id);
            hdBtn.textContent = `高清重绘中 ${i + 1}/${targets.length}...`;
            const slices = [];
            if (paper.source_type === 'pdf') {
              let doc = pdfCache.get(paper.id);
              if (!doc) {
                doc = await pdfjs.getDocument(pdfDocParams(`/api/zhiti/papers/${paper.id}/file`)).promise;
                pdfCache.set(paper.id, doc);
              }
              for (const r of q.regions) {
                const pg = await doc.getPage(r.page);
                const vp = pg.getViewport({ scale: 3.5 });
                const fullC = document.createElement('canvas');
                fullC.width = Math.floor(vp.width);
                fullC.height = Math.floor(vp.height);
                const fctx = fullC.getContext('2d');
                fctx.fillStyle = '#ffffff';
                fctx.fillRect(0, 0, fullC.width, fullC.height);
                await pg.render({ canvasContext: fctx, viewport: vp }).promise;
                const sx = Math.max(0, Math.round(r.x * fullC.width));
                const sy = Math.max(0, Math.round(r.y * fullC.height));
                const sw = Math.min(fullC.width - sx, Math.max(16, Math.round(r.w * fullC.width)));
                const sh = Math.min(fullC.height - sy, Math.max(16, Math.round(r.h * fullC.height)));
                const cropC = document.createElement('canvas');
                cropC.width = sw;
                cropC.height = sh;
                cropC.getContext('2d').drawImage(fullC, sx, sy, sw, sh, 0, 0, sw, sh);
                slices.push({ dataUrl: cropC.toDataURL('image/png') });
                fullC.width = 0; fullC.height = 0;
              }
            }
            if (slices.length) {
              const stitched = await stitchRegions(slices);
              await api(`/api/zhiti/questions/${q.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ image: stitched })
              });
              done++;
            }
          }
          await refreshCoreData();
          toastFn(`✓ 已将 ${done} 道题目的原图与内嵌配图升级为 300 DPI 超清版本！`);
          renderShell();
        } catch (err) {
          hdBtn.disabled = false;
          hdBtn.textContent = '✨ 一键高清重绘题图 (300 DPI)';
          toastFn('高清重绘失败：' + err.message);
        }
      });
    }

    // 一键批量 AI 题目理解（自动跳过数据库已标记 analysis_done=1 的题目；若全部已解析则询问是否强制重跑）
    const batchAnaBtn = document.getElementById('zt-batch-ana');
    if (batchAnaBtn) {
      batchAnaBtn.addEventListener('click', async () => {
        let targets = zt.questions.filter(q => (q.text || '').trim() && !(q.analysis_done && (q.analysis || '').trim()));
        if (!targets.length) {
          const allWithText = zt.questions.filter(q => (q.text || '').trim());
          if (!allWithText.length) {
            toastFn('当前列表中暂无已识别题干文字的题目');
            return;
          }
          if (!confirm(`当前列表中的 ${allWithText.length} 道题均已标记「已解析」，是否全部重新调用 AI 覆盖解析？`)) return;
          targets = allWithText;
        }
        batchAnaBtn.disabled = true;
        let ok = 0;
        let lastErr = '';
        for (let i = 0; i < targets.length; i++) {
          batchAnaBtn.innerHTML = `<span class="zt-spinner"></span><span>题目理解中 ${i + 1}/${targets.length}...</span>`;
          try {
            await api('/api/zhiti/ai/analyze-question', {
              method: 'POST',
              body: JSON.stringify({ questionId: targets[i].id })
            });
            ok++;
          } catch (err) {
            lastErr = `第 #${targets[i].id} 题理解中止：${err.message}`;
            break;
          }
        }
        await refreshCoreData();
        toastFn(lastErr ? `${lastErr}（已完成 ${ok}/${targets.length}）` : `✓ 批量题目理解完成，成功 ${ok} / ${targets.length} 题`);
        renderShell();
      });
    }

    // 一键批量 AI 识题
    const batchBtn = document.getElementById('zt-batch-rec');
    if (batchBtn) {
      batchBtn.addEventListener('click', async () => {
        const targets = zt.questions.filter(q => !(q.text || '').trim() && q.image);
        if (!targets.length) {
          toastFn('当前列表中没有待识别的图片题目');
          return;
        }
        batchBtn.disabled = true;
        let ok = 0;
        let lastErr = '';
        for (let i = 0; i < targets.length; i++) {
          batchBtn.innerHTML = `<span class="zt-spinner"></span><span>正在识别 ${i + 1}/${targets.length} (#${targets[i].id})...</span>`;
          try {
            await api('/api/zhiti/ai/recognize-question', {
              method: 'POST',
              body: JSON.stringify({ questionId: targets[i].id })
            });
            ok++;
          } catch (err) {
            lastErr = `第 #${targets[i].id} 题识别失败：${err.message}`;
            break;
          }
        }
        await refreshCoreData();
        toastFn(lastErr ? `${lastErr}（已完成 ${ok}/${targets.length}）` : `✓ 批量识别完成，成功 ${ok} / ${targets.length} 题`);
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
      btn.addEventListener('click', () => {
        const qid = Number(btn.dataset.aiAna);
        const q = zt.questions.find(x => x.id === qid);
        if (q && q.analysis_done && (q.analysis || '').trim()) {
          if (!confirm(`题目 #${qid} 已在数据库中标记为「已解析」，确定要重新调用 AI 覆盖现有解析吗？`)) return;
        }
        runAiAction(btn, '/api/zhiti/ai/analyze-question', { questionId: qid }, '✓ AI 题目理解已生成');
      });
    });

    elRoot.querySelectorAll('[data-paper-add-fig]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = zt.questions.find(x => x.id === Number(btn.dataset.paperAddFig));
        if (q) openPaperFigureCropModal(q, { targetFigIdx: -1 });
      });
    });

    elRoot.querySelectorAll('[data-quick-subj]').forEach(sel => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.quickSubj);
        const nextSubj = sel.value;
        const q = zt.questions.find(x => x.id === id);
        if (!q || q.subject === nextSubj) return;
        const prevSubj = q.subject;
        sel.disabled = true;
        sel.classList.toggle('badge-gt', nextSubj === '通用技术');
        sel.classList.toggle('badge-it', nextSubj !== '通用技术');
        try {
          const data = await api(`/api/zhiti/questions/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ subject: nextSubj })
          });
          const updated = data.question || { ...q, subject: nextSubj };
          const idx = zt.questions.findIndex(x => x.id === id);
          if (idx >= 0) zt.questions[idx] = updated;
          const allIdx = zt.allQuestions.findIndex(x => x.id === id);
          if (allIdx >= 0) zt.allQuestions[allIdx] = updated;
          toastFn(`✓ #${id} 分类已修改为「${nextSubj}」`);
          if (zt.filters.subject !== '全部' && zt.filters.subject !== nextSubj) {
            const y = window.scrollY;
            await refreshQuestions();
            renderShell();
            window.scrollTo(0, y);
            return;
          }
        } catch (err) {
          sel.value = prevSubj;
          sel.classList.toggle('badge-gt', prevSubj === '通用技术');
          sel.classList.toggle('badge-it', prevSubj !== '通用技术');
          toastFn('修改分类失败：' + err.message);
        } finally {
          sel.disabled = false;
        }
      });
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

    // 绑定「从原图框选插图 / 调整裁剪框 / 删除图示」按钮 + 配图显示大小滑块/快捷比例 + 点击全屏放大
    elRoot.querySelectorAll('.zt-fig-pick-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const qid = Number(btn.dataset.pickFigQid);
        const figIdx = Number(btn.dataset.pickFigIdx);
        const q = zt.questions.find(x => x.id === qid);
        if (q) openFigureCropModal(q, figIdx);
      });
    });

    elRoot.querySelectorAll('.zt-fig-edit-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const qid = Number(btn.dataset.editFigQid);
        const figIdx = Number(btn.dataset.editFigIdx);
        const q = zt.questions.find(x => x.id === qid);
        if (q) openFigureEditModal(q, figIdx);
      });
    });

    elRoot.querySelectorAll('.zt-fig-from-paper-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const qid = Number(btn.dataset.paperFigQid);
        const figIdx = Number(btn.dataset.paperFigIdx);
        const q = zt.questions.find(x => x.id === qid);
        if (q) openPaperFigureCropModal(q, { targetFigIdx: figIdx });
      });
    });

    elRoot.querySelectorAll('.zt-fig-del-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('确认删除这张内嵌图示？（原始整图仍会保留）')) return;
        const qid = Number(btn.dataset.delFigQid);
        const figIdx = Number(btn.dataset.delFigIdx);
        const q = zt.questions.find(x => x.id === qid);
        if (!q || !q.text) return;

        let count = 0;
        let removed = false;
        let nextText = String(q.text).replace(/\r\n/g, '\n');
        nextText = nextText.replace(
          /[ \t]*!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)[ \t]*\n?/g,
          (match) => {
            if (count++ === figIdx) {
              removed = true;
              return '';
            }
            return match;
          }
        );
        if (!removed) {
          nextText = nextText.replace(/^(?:>\s*)?\[图示\][ \t]*\n?/gm, (match) => {
            if (count++ === figIdx) {
              removed = true;
              return '';
            }
            return match;
          });
        }
        nextText = nextText.replace(/\n{3,}/g, '\n\n').trim();
        if (!removed || nextText === q.text) return;

        const scrollY = window.scrollY;
        try {
          const data = await api(`/api/zhiti/questions/${qid}`, {
            method: 'PATCH',
            body: JSON.stringify({ text: nextText })
          });
          if (data.question) {
            const idx = zt.questions.findIndex(x => x.id === qid);
            if (idx >= 0) zt.questions[idx] = data.question;
            const allIdx = zt.allQuestions.findIndex(x => x.id === qid);
            if (allIdx >= 0) zt.allQuestions[allIdx] = data.question;
          } else {
            q.text = nextText;
          }
          toastFn('✓ 已删除该内嵌图示');
          renderShell();
          window.scrollTo(0, scrollY);
        } catch (err) {
          toastFn('删除图示失败：' + err.message);
        }
      });
    });

    async function persistFigureOpts(qid, figIdx, patch = {}) {
      const q = zt.questions.find(x => x.id === qid);
      if (!q || !q.text) return;
      let count = 0;
      const pattern = /!\[([^\]]*)\]\(bbox:([0-9.,\s]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)|^(?:>\s*)?\[图示\]\s*$/gm;
      const nextText = q.text.replace(pattern, (match, alt, coords, paramStr) => {
        if (count++ === figIdx && coords) {
          const cur = parseFigureOpts(paramStr);
          const merged = {
            widthPct: patch.widthPct !== undefined ? patch.widthPct : cur.widthPct,
            hasWidth: patch.hasWidth !== undefined ? patch.hasWidth : cur.hasWidth,
            darken: patch.darken !== undefined ? patch.darken : cur.darken,
            erase: patch.erase !== undefined ? patch.erase : cur.erase
          };
          return formatFigureTag(alt || '图示', coords, merged);
        }
        return match;
      });
      if (nextText === q.text) return;
      q.text = nextText;
      const inAll = zt.allQuestions.find(x => x.id === qid);
      if (inAll) inAll.text = nextText;
      try {
        await api(`/api/zhiti/questions/${qid}`, {
          method: 'PATCH',
          body: JSON.stringify({ text: nextText })
        });
      } catch (err) {
        toastFn('保存图片设置失败：' + err.message);
      }
    }

    function persistFigureWidth(qid, figIdx, pct) {
      return persistFigureOpts(qid, figIdx, { widthPct: pct, hasWidth: true });
    }

    elRoot.querySelectorAll('.zt-fig-darken-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const qid = Number(btn.dataset.darkenQid);
        const figIdx = Number(btn.dataset.darkenIdx);
        const lv = Number(btn.dataset.darkenVal) || 0;
        const box = btn.closest('.zt-fig-box');
        if (!box) return;
        const img = box.querySelector('.zt-fig-img');
        const bbox = (box.dataset.bbox || '').split(',').map(Number);
        const q = zt.questions.find(x => x.id === qid);
        if (!q || !q.image || bbox.length !== 4) return;

        box.dataset.darken = String(lv);
        box.querySelectorAll('.zt-fig-darken-btn').forEach(b => {
          b.classList.toggle('active', Number(b.dataset.darkenVal) === lv);
        });
        try {
          const cropped = await cropFigureFromImage(q.image, bbox, { darken: lv, erase: box.dataset.erase || '' });
          if (cropped && img) img.src = cropped;
        } catch (_) {}
        await persistFigureOpts(qid, figIdx, { darken: lv });
      });
    });

    elRoot.querySelectorAll('.zt-fig-size-slider').forEach(slider => {
      const box = slider.closest('.zt-fig-box');
      const img = box && box.querySelector('.zt-fig-img');
      const valLbl = box && box.querySelector('.zt-fig-size-val');
      slider.addEventListener('input', () => {
        const pct = Number(slider.value);
        if (img) img.style.width = `${pct}%`;
        if (valLbl) valLbl.textContent = `${pct}%`;
      });
      slider.addEventListener('change', () => {
        const pct = Number(slider.value);
        persistFigureWidth(Number(slider.dataset.sizeQid), Number(slider.dataset.sizeIdx), pct);
      });
    });

    elRoot.querySelectorAll('.zt-fig-size-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        const pct = Number(btn.dataset.sizeVal);
        const box = btn.closest('.zt-fig-box');
        const img = box && box.querySelector('.zt-fig-img');
        const slider = box && box.querySelector('.zt-fig-size-slider');
        const valLbl = box && box.querySelector('.zt-fig-size-val');
        if (img) img.style.width = `${pct}%`;
        if (slider) slider.value = String(pct);
        if (valLbl) valLbl.textContent = `${pct}%`;
        persistFigureWidth(Number(btn.dataset.sizeQid), Number(btn.dataset.sizeIdx), pct);
      });
    });

    elRoot.querySelectorAll('.zt-fig-img').forEach(img => {
      img.title = '点击全屏查看大图';
      img.addEventListener('click', () => {
        if (!img.src) return;
        const modalRoot = document.getElementById('modal-root');
        modalRoot.classList.remove('hidden');
        modalRoot.innerHTML = `
          <div class="zt-lightbox-card">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:14px;font-weight:800;color:var(--text-primary);">全屏高清看图（点击图片或按 ESC 退出）</span>
              <button class="btn" id="zt-lb-close" style="padding:5px 14px;">关闭</button>
            </div>
            <img src="${img.src}" class="zt-lightbox-img" id="zt-lb-img" alt="全屏配图" />
          </div>
        `;
        const closeLb = () => {
          window.removeEventListener('keydown', onEsc);
          modalRoot.classList.add('hidden');
        };
        const onEsc = (e) => { if (e.key === 'Escape') closeLb(); };
        window.addEventListener('keydown', onEsc);
        document.getElementById('zt-lb-close').addEventListener('click', closeLb);
        document.getElementById('zt-lb-img').addEventListener('click', closeLb);
      });
    });
  }

  /** 录入/导入参考答案弹窗：支持【截图粘贴/上传 + AI 提取】与【手动输入答案与解析】双模式 */
  function openImportAnswerModal(question) {
    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    let imgDataUrl = question.answer_image || '';
    let activeMode = 'manual'; // 默认打开手动输入或截图，均可一键切换
    let manualAns = question.answer || '';
    let manualAna = question.analysis || '';

    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:760px;">
        <div class="modal-header">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">录入 / 导入参考答案（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">支持手动直接输入答案与解析，或粘贴/上传参考答案截图由 AI 自动提取</div>
          </div>
          <button class="btn" id="ans-modal-close" style="padding:5px 12px;">关闭</button>
        </div>

        <div class="zt-subtabs" style="margin-bottom:16px;width:fit-content;">
          <button type="button" class="zt-subtab" id="ans-tab-img">📷 截图导入（AI 提取）</button>
          <button type="button" class="zt-subtab active" id="ans-tab-manual">✏️ 手动输入答案</button>
        </div>

        <!-- 模式一：截图上传 / 粘贴 -->
        <div id="ans-pane-img" style="display:none;">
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
            <button class="btn" id="ans-modal-cancel-img">取消</button>
            <button class="btn" id="ans-save-only" ${imgDataUrl ? '' : 'disabled'}>仅保存答案截图</button>
            <button class="btn btn-zt" id="ans-extract-btn" ${imgDataUrl ? '' : 'disabled'}>${iconMarkup('sparkles', '#fff')} 上传并 AI 提取答案与解析</button>
          </div>
        </div>

        <!-- 模式二：手动输入答案与解析 -->
        <div id="ans-pane-manual">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
            <span style="font-size:12.5px;font-weight:700;color:var(--text-secondary);">客观题快填：</span>
            ${['A', 'B', 'C', 'D', '正确', '错误'].map(opt => `<button type="button" class="btn ans-quick-opt" data-opt="${opt}" style="padding:4px 12px;font-size:12.5px;">${opt}</button>`).join('')}
          </div>

          <div class="zt-form-grid" style="margin-bottom:12px;">
            <div class="zt-field full">
              <label>参考答案 *（支持 Markdown 代码块与 LaTeX 公式 $...$）</label>
              <textarea id="ans-manual-input" rows="3" placeholder="例如：B  或输入填空/解答题完整参考答案...">${esc(manualAns)}</textarea>
            </div>
            <div class="zt-field full">
              <label>答案解析（选填，支持 Markdown 与 LaTeX）</label>
              <textarea id="ans-manual-ana" rows="4" placeholder="输入解题思路、考点说明或评分细则（可留空）...">${esc(manualAna)}</textarea>
            </div>
            <div class="zt-field full">
              <label>实时渲染预览</label>
              <div id="ans-manual-preview" style="padding:11px 14px;border-radius:10px;background:#ecfdf5;border-left:4px solid var(--success);min-height:42px;font-size:13.5px;color:#064e3b;white-space:pre-wrap;"></div>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
            <button class="btn" id="ans-modal-cancel-manual">取消</button>
            <button class="btn btn-zt" id="ans-manual-save">✓ 保存手动输入的答案与解析</button>
          </div>
        </div>
      </div>
    `;

    const tabImg = document.getElementById('ans-tab-img');
    const tabManual = document.getElementById('ans-tab-manual');
    const paneImg = document.getElementById('ans-pane-img');
    const paneManual = document.getElementById('ans-pane-manual');

    function switchMode(mode) {
      activeMode = mode;
      tabImg.classList.toggle('active', mode === 'img');
      tabManual.classList.toggle('active', mode === 'manual');
      paneImg.style.display = mode === 'img' ? 'block' : 'none';
      paneManual.style.display = mode === 'manual' ? 'block' : 'none';
    }
    tabImg.addEventListener('click', () => switchMode('img'));
    tabManual.addEventListener('click', () => switchMode('manual'));

    // 手动输入区逻辑
    const manualInput = document.getElementById('ans-manual-input');
    const manualAnaInput = document.getElementById('ans-manual-ana');
    const manualPreview = document.getElementById('ans-manual-preview');

    function updateManualPreview() {
      const a = manualInput.value.trim();
      const b = manualAnaInput.value.trim();
      if (!a && !b) {
        manualPreview.innerHTML = '<span style="color:#64748b;">输入答案后在此实时预览公式与排版效果...</span>';
        return;
      }
      manualPreview.innerHTML =
        (a ? `<strong>参考答案：</strong>${renderMathHtml(a)}` : '') +
        (a && b ? '<hr style="border:none;border-top:1px dashed #a7f3d0;margin:8px 0;"/>' : '') +
        (b ? `<strong>解析：</strong>\n${renderMathHtml(b)}` : '');
    }
    updateManualPreview();
    manualInput.addEventListener('input', updateManualPreview);
    manualAnaInput.addEventListener('input', updateManualPreview);

    modalRoot.querySelectorAll('.ans-quick-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        manualInput.value = btn.dataset.opt;
        updateManualPreview();
        manualInput.focus();
      });
    });

    // 截图区逻辑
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
      reader.onload = () => {
        setImageData(String(reader.result || ''));
        switchMode('img');
      };
      reader.readAsDataURL(file);
    }

    const onPaste = (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          e.preventDefault();
          readImageFile(item.getAsFile());
          toastFn('✓ 已粘贴剪贴板答案截图');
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
    document.getElementById('ans-modal-cancel-img').addEventListener('click', close);
    document.getElementById('ans-modal-cancel-manual').addEventListener('click', close);

    document.getElementById('ans-manual-save').addEventListener('click', async () => {
      const nextAns = manualInput.value.trim();
      const nextAna = manualAnaInput.value.trim();
      if (!nextAns && !nextAna) {
        toastFn('请先输入参考答案或解析内容');
        return;
      }
      const btn = document.getElementById('ans-manual-save');
      btn.disabled = true;
      try {
        await api(`/api/zhiti/questions/${question.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            answer: nextAns,
            analysis: nextAna
          })
        });
        close();
        await refreshCoreData();
        toastFn(`✓ 已保存题目 #${question.id} 的参考答案与解析`);
        renderShell();
      } catch (err) {
        btn.disabled = false;
        toastFn(err.message);
      }
    });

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

  /** 交互式 SVG 插图框选弹窗：从原图框选电路图/结构图并写回 ![图示](bbox:x,y,w,h)，支持自由缩放 */
  function openFigureCropModal(question, figIndex, opts = {}) {
    if (!question.image) {
      toastFn('该题目没有原始切图，无法裁剪插图');
      return;
    }
    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:920px;">
        <div class="modal-header" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">从原图框选内嵌图示（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">可先缩放至完整看到整张电路图/结构图，再按住左键拖拽框选并确认嵌入</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn" id="fig-zoom-out" style="padding:4px 10px;font-size:13px;">－</button>
            <span id="fig-zoom-lbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">100%</span>
            <button type="button" class="btn" id="fig-zoom-in" style="padding:4px 10px;font-size:13px;">＋</button>
            <button type="button" class="btn" id="fig-zoom-fit" style="padding:4px 10px;font-size:12px;">适应窗口</button>
            <button type="button" class="btn" id="fig-modal-close" style="padding:4px 12px;font-size:12.5px;">取消</button>
          </div>
        </div>

        <div id="fig-viewport" style="background:#1e293b;border-radius:12px;padding:14px;text-align:center;height:62vh;overflow:auto;">
          <div style="position:relative;display:inline-block;background:#fff;">
            <img id="fig-src-img" src="${question.image}" style="display:block;max-width:none;height:auto;user-select:none;" draggable="false" />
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

    const close = () => {
      if (typeof opts.onCancel === 'function') opts.onCancel();
      else modalRoot.classList.add('hidden');
    };
    document.getElementById('fig-modal-close').addEventListener('click', close);
    document.getElementById('fig-modal-cancel').addEventListener('click', close);

    const viewportEl = document.getElementById('fig-viewport');
    const imgEl = document.getElementById('fig-src-img');
    const svgEl = document.getElementById('fig-crop-svg');
    const infoEl = document.getElementById('fig-bbox-info');
    const saveBtn = document.getElementById('fig-modal-save');
    const zoomLbl = document.getElementById('fig-zoom-lbl');
    let chosenBbox = null;
    let baseW = 740;
    let baseH = 500;
    let zoom = 1.0;

    function getCurrentSize() {
      return {
        w: Math.max(80, Math.round(baseW * zoom)),
        h: Math.max(60, Math.round(baseH * zoom))
      };
    }

    function drawOverlay(rect, pt) {
      const { w, h } = getCurrentSize();
      svgEl.innerHTML = '';
      if (pt) {
        el('line', { x1: 0, y1: pt.y, x2: w, y2: pt.y, stroke: '#ef4444', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none' }, svgEl);
        el('line', { x1: pt.x, y1: 0, x2: pt.x, y2: h, stroke: '#ef4444', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none' }, svgEl);
      }
      const box = rect || (chosenBbox ? { x: chosenBbox[0] * w, y: chosenBbox[1] * h, w: chosenBbox[2] * w, h: chosenBbox[3] * h } : null);
      if (box && box.w > 4 && box.h > 4) {
        el('rect', { x: box.x, y: box.y, width: box.w, height: box.h, fill: 'rgba(192,86,46,0.18)', stroke: '#ea580c', 'stroke-width': 2.5 }, svgEl);
      }
    }

    function applyZoom(newZoom) {
      zoom = Math.max(0.25, Math.min(2.5, +Number(newZoom).toFixed(2)));
      const { w, h } = getCurrentSize();
      imgEl.style.width = `${w}px`;
      imgEl.style.height = `${h}px`;
      svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svgEl.style.width = `${w}px`;
      svgEl.style.height = `${h}px`;
      zoomLbl.textContent = `${Math.round(zoom * 100)}%`;
      drawOverlay(null, null);
    }

    function fitToViewport() {
      const availW = Math.max(200, (viewportEl.clientWidth || 780) - 36);
      const availH = Math.max(200, (viewportEl.clientHeight || 460) - 36);
      const fitScale = Math.min(availW / baseW, availH / baseH, 1.2);
      applyZoom(fitScale);
    }

    function initSvg() {
      const natW = imgEl.naturalWidth || 740;
      const natH = imgEl.naturalHeight || 500;
      const initScale = Math.min(1, 780 / natW);
      baseW = Math.round(natW * initScale);
      baseH = Math.round(natH * initScale);
      fitToViewport();

      let dragging = false, startPt = null, curRect = null;

      function getPt(e) {
        const { w, h } = getCurrentSize();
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
        drawOverlay(curRect, startPt);
      };
      svgEl.onpointermove = (e) => {
        const pt = getPt(e);
        if (dragging && startPt) {
          curRect = { x: Math.min(startPt.x, pt.x), y: Math.min(startPt.y, pt.y), w: Math.abs(pt.x - startPt.x), h: Math.abs(pt.y - startPt.y) };
          drawOverlay(curRect, pt);
        } else {
          drawOverlay(null, pt);
        }
      };
      svgEl.onpointerleave = () => {
        if (!dragging) drawOverlay(null, null);
      };
      svgEl.onpointerup = () => {
        if (!dragging) return;
        dragging = false;
        const { w, h } = getCurrentSize();
        if (curRect && curRect.w >= 14 && curRect.h >= 14) {
          chosenBbox = [
            +(curRect.x / w).toFixed(4),
            +(curRect.y / h).toFixed(4),
            +(curRect.w / w).toFixed(4),
            +(curRect.h / h).toFixed(4)
          ];
          infoEl.textContent = `已选区域 bbox: [${chosenBbox.join(', ')}]`;
          saveBtn.disabled = false;
          drawOverlay(null, null);
        }
      };
    }

    document.getElementById('fig-zoom-out').addEventListener('click', () => applyZoom(zoom - 0.15));
    document.getElementById('fig-zoom-in').addEventListener('click', () => applyZoom(zoom + 0.15));
    document.getElementById('fig-zoom-fit').addEventListener('click', fitToViewport);

    if (imgEl.complete && imgEl.naturalWidth) initSvg();
    else imgEl.onload = initSvg;

    saveBtn.addEventListener('click', async () => {
      if (!chosenBbox) return;
      const coordsStr = chosenBbox.join(',');
      // 替换文本中第 figIndex 个图示标签（支持 ![...](bbox:...) 和旧版 > [图示]，保留原有 width/darken 参数）
      let count = 0;
      const pattern = /!\[([^\]]*)\]\(bbox:[0-9.,\s]+((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)|^(?:>\s*)?\[图示\]\s*$/gm;
      let replaced = false;
      const nextText = (question.text || '').replace(pattern, (match, alt, paramStr) => {
        if (count++ === figIndex) {
          replaced = true;
          const prevOpts = parseFigureOpts(paramStr);
          // 重新框选裁剪框后坐标已变，保留宽度与加深，清空旧擦除坐标
          return formatFigureTag(alt || '图示', coordsStr, { ...prevOpts, erase: '' });
        }
        return match;
      });
      const finalText = replaced ? nextText : `${question.text || ''}\n${formatFigureTag('图示', coordsStr, {})}`;
      if (typeof opts.onSave === 'function') {
        opts.onSave(finalText);
        return;
      }
      try {
        await api(`/api/zhiti/questions/${question.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ text: finalText })
        });
        modalRoot.classList.add('hidden');
        await refreshCoreData();
        toastFn('✓ 图示已裁剪并嵌入题干！');
        renderShell();
      } catch (err) {
        toastFn(err.message);
      }
    });
  }

  /** 交互式图片擦除编辑弹窗：支持「框选擦除」与「画笔涂擦」，无损清除图片中多余截取的文字/噪点 */
  async function openFigureEditModal(question, figIndex, opts = {}) {
    if (!question.image) {
      toastFn('该题目没有原始切图，无法编辑图片');
      return;
    }
    const pattern = /!\[([^\]]*)\]\(bbox:([0-9.,\s]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)|^(?:>\s*)?\[图示\]\s*$/gm;
    let found = null;
    let idx = 0;
    String(question.text || '').replace(pattern, (match, alt, coords, paramStr) => {
      if (idx++ === figIndex && coords) {
        found = {
          alt: alt || '图示',
          coords: coords.trim(),
          bbox: coords.split(',').map(Number),
          fopts: parseFigureOpts(paramStr)
        };
      }
      return match;
    });
    if (!found || found.bbox.length !== 4 || !found.bbox.every(Number.isFinite)) {
      toastFn('未找到该图示的裁剪区域，请先使用「调整裁剪框」框选');
      return;
    }

    // 先生成未擦除的底图（含当前加深等级），使预览与导出完全所见即所得
    let baseDataUrl = '';
    try {
      baseDataUrl = await cropFigureFromImage(question.image, found.bbox, { darken: found.fopts.darken, erase: '' });
    } catch (_) {}
    if (!baseDataUrl) {
      toastFn('加载插图失败，请重试');
      return;
    }

    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    const opsStack = parseEraseOps(found.fopts.erase);
    let mode = 'rect'; // 'rect' | 'brush'
    let brushPx = 22;
    let zoom = 1.0;

    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:940px;">
        <div class="modal-header" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">🧹 图片擦除编辑（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">拖动框选或涂抹即可用纯白擦除多余截取的文字、边角或杂线；无损原图，支持撤销与一键恢复</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn" id="fe-zoom-out" style="padding:4px 10px;font-size:13px;">－</button>
            <span id="fe-zoom-lbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">100%</span>
            <button type="button" class="btn" id="fe-zoom-in" style="padding:4px 10px;font-size:13px;">＋</button>
            <button type="button" class="btn" id="fe-zoom-fit" style="padding:4px 10px;font-size:12px;">适应窗口</button>
            <button type="button" class="btn" id="fe-close" style="padding:4px 12px;font-size:12.5px;">取消</button>
          </div>
        </div>

        <div class="zt-fe-toolbar">
          <div class="zt-fe-group">
            <button type="button" class="btn zt-fe-tool active" id="fe-mode-rect" title="按住左键拉出矩形区域一键擦白（最适合清除多余题图号/文字）">⬜ 框选擦除</button>
            <button type="button" class="btn zt-fe-tool" id="fe-mode-brush" title="按住左键自由涂抹擦白（适合清理紧挨电路导线的边角）">🖌 画笔涂擦</button>
          </div>
          <div class="zt-fe-group" id="fe-brush-ctl" style="display:none;">
            <span style="font-size:12px;color:var(--text-secondary);">笔刷大小</span>
            <input type="range" id="fe-brush-size" min="6" max="56" step="2" value="${brushPx}" style="width:96px;accent-color:var(--zt-primary);cursor:pointer;" />
            <strong id="fe-brush-val" style="font-size:12px;font-family:var(--font-mono);min-width:34px;">${brushPx}px</strong>
            <button type="button" class="btn zt-fe-size-preset" data-bsize="10">小</button>
            <button type="button" class="btn zt-fe-size-preset" data-bsize="22">中</button>
            <button type="button" class="btn zt-fe-size-preset" data-bsize="38">大</button>
          </div>
          <div class="zt-fe-group" style="margin-left:auto;">
            <span id="fe-count-lbl" style="font-size:12px;color:var(--text-secondary);font-weight:700;">已擦除 ${opsStack.length} 处</span>
            <button type="button" class="btn" id="fe-undo" style="padding:4px 10px;font-size:12px;" ${opsStack.length ? '' : 'disabled'}>↩ 撤销</button>
            <button type="button" class="btn btn-danger-soft" id="fe-clear" style="padding:4px 10px;font-size:12px;" ${opsStack.length ? '' : 'disabled'}>恢复原图</button>
          </div>
        </div>

        <div id="fe-viewport" style="background:#1e293b;border-radius:12px;padding:16px;text-align:center;height:58vh;overflow:auto;">
          <div style="position:relative;display:inline-block;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,0.35);line-height:0;">
            <canvas id="fe-canvas" style="display:block;cursor:crosshair;touch-action:none;"></canvas>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:14px;flex-wrap:wrap;gap:10px;">
          <span style="font-size:12px;color:var(--text-muted);">提示：快捷键 Ctrl+Z 可撤销上一步；保存后将同步作用于预览与 Word / PDF / PPT 导出</span>
          <div style="display:flex;gap:10px;">
            <button type="button" class="btn" id="fe-cancel">取消</button>
            <button type="button" class="btn btn-zt" id="fe-save">✓ 保存擦除效果</button>
          </div>
        </div>
      </div>
    `;

    const canvas = document.getElementById('fe-canvas');
    const ctx = canvas.getContext('2d');
    const viewportEl = document.getElementById('fe-viewport');
    const zoomLbl = document.getElementById('fe-zoom-lbl');
    const countLbl = document.getElementById('fe-count-lbl');
    const undoBtn = document.getElementById('fe-undo');
    const clearBtn = document.getElementById('fe-clear');
    const brushCtl = document.getElementById('fe-brush-ctl');
    const brushSlider = document.getElementById('fe-brush-size');
    const brushVal = document.getElementById('fe-brush-val');
    const btnRect = document.getElementById('fe-mode-rect');
    const btnBrush = document.getElementById('fe-mode-brush');

    const baseImg = new Image();
    let imgW = 600, imgH = 400;
    let dragging = false;
    let startPt = null;
    let curRect = null;
    let curBrush = null;
    let hoverPt = null;

    function updateHistoryUi() {
      countLbl.textContent = `已擦除 ${opsStack.length} 处`;
      undoBtn.disabled = opsStack.length === 0;
      clearBtn.disabled = opsStack.length === 0;
    }

    function redraw() {
      if (!imgW || !imgH) return;
      ctx.clearRect(0, 0, imgW, imgH);
      ctx.drawImage(baseImg, 0, 0, imgW, imgH);
      applyFigureErase(ctx, imgW, imgH, opsStack);
      if (curBrush) {
        applyFigureErase(ctx, imgW, imgH, [curBrush]);
      }
      // 框选擦除实时虚线预览框
      if (mode === 'rect' && curRect && curRect.w > 0 && curRect.h > 0) {
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fillRect(curRect.x * imgW, curRect.y * imgH, curRect.w * imgW, curRect.h * imgH);
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.max(1.5, 2 / zoom);
        ctx.setLineDash([Math.max(4, 6 / zoom), Math.max(3, 4 / zoom)]);
        ctx.strokeRect(curRect.x * imgW, curRect.y * imgH, curRect.w * imgW, curRect.h * imgH);
        ctx.restore();
      }
      // 画笔模式悬浮圆圈提示
      if (mode === 'brush' && hoverPt) {
        const radius = Math.max(2, (brushPx / 2) / zoom);
        ctx.save();
        ctx.beginPath();
        ctx.arc(hoverPt.x * imgW, hoverPt.y * imgH, radius, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.fill();
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.max(1.2, 1.8 / zoom);
        ctx.stroke();
        ctx.restore();
      }
    }

    function applyZoom(newZoom) {
      zoom = Math.max(0.25, Math.min(4.0, +Number(newZoom).toFixed(2)));
      canvas.style.width = `${Math.max(60, Math.round(imgW * zoom))}px`;
      canvas.style.height = `${Math.max(40, Math.round(imgH * zoom))}px`;
      zoomLbl.textContent = `${Math.round(zoom * 100)}%`;
      redraw();
    }

    function fitToViewport() {
      const availW = Math.max(220, (viewportEl.clientWidth || 780) - 40);
      const availH = Math.max(200, (viewportEl.clientHeight || 420) - 40);
      const fitScale = Math.min(availW / imgW, availH / imgH, 2.2);
      applyZoom(fitScale);
    }

    function getNormPt(e) {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
        y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
      };
    }

    canvas.onpointerdown = (e) => {
      if (e.button !== 0) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      const pt = getNormPt(e);
      hoverPt = pt;
      if (mode === 'rect') {
        startPt = pt;
        curRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
      } else {
        const radiusPx = Math.max(2, (brushPx / 2) / zoom);
        const rNorm = radiusPx / Math.max(imgW, imgH);
        curBrush = { type: 'brush', r: rNorm, pts: [[pt.x, pt.y]] };
      }
      redraw();
    };

    canvas.onpointermove = (e) => {
      const pt = getNormPt(e);
      hoverPt = pt;
      if (!dragging) {
        if (mode === 'brush') redraw();
        return;
      }
      if (mode === 'rect' && startPt) {
        curRect = {
          x: Math.min(startPt.x, pt.x),
          y: Math.min(startPt.y, pt.y),
          w: Math.abs(pt.x - startPt.x),
          h: Math.abs(pt.y - startPt.y)
        };
      } else if (mode === 'brush' && curBrush) {
        const last = curBrush.pts[curBrush.pts.length - 1];
        const dx = (pt.x - last[0]) * imgW;
        const dy = (pt.y - last[1]) * imgH;
        // 控制点密度（约 3px 采一个点），保持路径顺滑且标签体积小巧
        if (dx * dx + dy * dy >= 9) {
          curBrush.pts.push([pt.x, pt.y]);
        }
      }
      redraw();
    };

    canvas.onpointerleave = () => {
      if (!dragging) {
        hoverPt = null;
        if (mode === 'brush') redraw();
      }
    };

    canvas.onpointerup = () => {
      if (!dragging) return;
      dragging = false;
      if (mode === 'rect' && curRect) {
        if (curRect.w * imgW >= 3 && curRect.h * imgH >= 3) {
          opsStack.push({ type: 'rect', x: curRect.x, y: curRect.y, w: curRect.w, h: curRect.h });
          updateHistoryUi();
        }
        curRect = null;
        startPt = null;
      } else if (mode === 'brush' && curBrush) {
        opsStack.push(curBrush);
        curBrush = null;
        updateHistoryUi();
      }
      redraw();
    };

    function setMode(nextMode) {
      mode = nextMode;
      btnRect.classList.toggle('active', mode === 'rect');
      btnBrush.classList.toggle('active', mode === 'brush');
      brushCtl.style.display = mode === 'brush' ? 'inline-flex' : 'none';
      canvas.style.cursor = mode === 'brush' ? 'none' : 'crosshair';
      redraw();
    }

    btnRect.addEventListener('click', () => setMode('rect'));
    btnBrush.addEventListener('click', () => setMode('brush'));
    brushSlider.addEventListener('input', () => {
      brushPx = Number(brushSlider.value);
      brushVal.textContent = `${brushPx}px`;
      redraw();
    });
    modalRoot.querySelectorAll('.zt-fe-size-preset').forEach(b => {
      b.addEventListener('click', () => {
        brushPx = Number(b.dataset.bsize);
        brushSlider.value = String(brushPx);
        brushVal.textContent = `${brushPx}px`;
        redraw();
      });
    });

    const doUndo = () => {
      if (!opsStack.length) return;
      opsStack.pop();
      updateHistoryUi();
      redraw();
    };
    undoBtn.addEventListener('click', doUndo);
    clearBtn.addEventListener('click', () => {
      if (!opsStack.length) return;
      opsStack.length = 0;
      updateHistoryUi();
      redraw();
    });

    document.getElementById('fe-zoom-out').addEventListener('click', () => applyZoom(zoom - 0.2));
    document.getElementById('fe-zoom-in').addEventListener('click', () => applyZoom(zoom + 0.2));
    document.getElementById('fe-zoom-fit').addEventListener('click', fitToViewport);

    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        doUndo();
      } else if (e.key === 'Escape') {
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const close = () => {
      window.removeEventListener('keydown', onKeyDown);
      if (typeof opts.onCancel === 'function') opts.onCancel();
      else modalRoot.classList.add('hidden');
    };
    document.getElementById('fe-close').addEventListener('click', close);
    document.getElementById('fe-cancel').addEventListener('click', close);

    document.getElementById('fe-save').addEventListener('click', async () => {
      const eraseStr = serializeEraseOps(opsStack);
      let count = 0;
      const nextText = String(question.text || '').replace(pattern, (match, alt, coords, paramStr) => {
        if (count++ === figIndex && coords) {
          const cur = parseFigureOpts(paramStr);
          return formatFigureTag(alt || '图示', coords, { ...cur, erase: eraseStr });
        }
        return match;
      });
      window.removeEventListener('keydown', onKeyDown);
      if (typeof opts.onSave === 'function') {
        opts.onSave(nextText, eraseStr);
        return;
      }
      try {
        await api(`/api/zhiti/questions/${question.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ text: nextText })
        });
        modalRoot.classList.add('hidden');
        await refreshCoreData();
        toastFn(opsStack.length ? `✓ 已保存擦除效果（共 ${opsStack.length} 处）` : '✓ 已恢复原图');
        renderShell();
      } catch (err) {
        toastFn('保存擦除效果失败：' + err.message);
      }
    });

    baseImg.onload = () => {
      imgW = baseImg.naturalWidth || 600;
      imgH = baseImg.naturalHeight || 400;
      canvas.width = imgW;
      canvas.height = imgH;
      fitToViewport();
    };
    baseImg.src = baseDataUrl;
  }

  /** 将从原试卷新截取的高清配图无缝拼接到题目原图下方，等比例重算旧图示 bbox 坐标并返回新 { image, text } */
  async function appendFigureToQuestionImage(existingImageUrl, existingText, newCropDataUrl, insertMode = 'before', targetFigIdx = -1) {
    const loadImageObj = (src) => new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = src;
    });

    const newImg = await loadImageObj(newCropDataUrl);
    const cropW = newImg.naturalWidth || 1;
    const cropH = newImg.naturalHeight || 1;

    let finalImageUrl = newCropDataUrl;
    let rescaledText = String(existingText || '');
    let newBboxStr = '0.0000,0.0000,1.0000,1.0000';

    if (existingImageUrl && existingImageUrl.startsWith('data:image/')) {
      const oldImg = await loadImageObj(existingImageUrl);
      const oldW = oldImg.naturalWidth || 1;
      const oldH = oldImg.naturalHeight || 1;
      // 留足纯白安全间距，确保 cropFigureFromImage 的 0.012 边距绝不串入相邻图片
      const gap = Math.max(40, Math.ceil((oldH + cropH) * 0.04));
      const newW = Math.max(oldW, cropW);
      const newH = oldH + gap + cropH;

      const c = document.createElement('canvas');
      c.width = newW;
      c.height = newH;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, newW, newH);
      ctx.drawImage(oldImg, 0, 0, oldW, oldH);
      ctx.drawImage(newImg, 0, oldH + gap, cropW, cropH);
      finalImageUrl = c.toDataURL('image/png');

      // 等比例重算所有旧内嵌图示的归一化 bbox（保留原有 width / darken / erase 参数）
      rescaledText = rescaledText.replace(
        /!\[([^\]]*)\]\(bbox:([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)/g,
        (_, alt, x, y, w, h, paramStr) => {
          let bx = Number(x), by = Number(y), bw = Number(w), bh = Number(h);
          if (bx > 1.5 || by > 1.5 || bw > 1.5 || bh > 1.5) {
            bx /= 1000; by /= 1000; bw /= 1000; bh /= 1000;
          }
          const nx = (bx * oldW) / newW;
          const ny = (by * oldH) / newH;
          const nw = (bw * oldW) / newW;
          const nh = (bh * oldH) / newH;
          const curOpts = parseFigureOpts(paramStr);
          const coords = [nx, ny, nw, nh].map(n => Math.max(0, Math.min(1, n)).toFixed(4)).join(',');
          return formatFigureTag(alt || '图示', coords, curOpts);
        }
      );

      const newCoords = [0, (oldH + gap) / newH, cropW / newW, cropH / newH]
        .map(n => Math.max(0, Math.min(1, n)).toFixed(4))
        .join(',');
      newBboxStr = newCoords;
    }

    const newTag = formatFigureTag('图示', newBboxStr, {});
    const figPattern = /!\[([^\]]*)\]\(bbox:[0-9.,\s]+(?:\|[a-zA-Z0-9_]+=[^|)]+)*\)|^(?:>\s*)?\[图示\]\s*$/gm;
    let finalText = rescaledText;

    if (targetFigIdx >= 0 && (insertMode === 'before' || insertMode === 'after' || insertMode === 'replace')) {
      let count = 0;
      let done = false;
      finalText = rescaledText.replace(figPattern, (match) => {
        if (count++ === targetFigIdx) {
          done = true;
          if (insertMode === 'replace') return newTag;
          if (insertMode === 'before') return `${newTag}\n${match}`;
          return `${match}\n${newTag}`;
        }
        return match;
      });
      if (!done) {
        finalText = finalText.trim() ? `${finalText.trim()}\n\n${newTag}` : newTag;
      }
    } else if (insertMode === 'before_opts') {
      const optMatch = finalText.match(/\n(?=[ \t]*(?:[（(]?A[)）]|A[.、．]))/);
      if (optMatch) {
        const pos = optMatch.index;
        finalText = `${finalText.slice(0, pos)}\n\n${newTag}\n${finalText.slice(pos)}`;
      } else {
        finalText = finalText.trim() ? `${finalText.trim()}\n\n${newTag}` : newTag;
      }
    } else {
      finalText = finalText.trim() ? `${finalText.trim()}\n\n${newTag}` : newTag;
    }

    return {
      image: finalImageUrl,
      text: finalText.replace(/\n{3,}/g, '\n\n').trim()
    };
  }

  /** 从原试卷 PDF/图片页面直接框选补截配图弹窗 */
  async function openPaperFigureCropModal(question, opts = {}) {
    const availablePapers = (zt.papers || []).filter(p => p.file_path && (p.source_type === 'pdf' || p.source_type === 'image'));
    if (!availablePapers.length) {
      toastFn('本地暂无可用的原试卷 PDF/图片文件，请先在「试卷导入」中导入原卷');
      return;
    }

    let activePaper = availablePapers.find(p => Number(p.id) === Number(question.paper_id)) || availablePapers[0];
    const savedPage = (Array.isArray(question.regions) && question.regions[0] && Number(question.regions[0].page)) || 1;
    let curPage = Number(activePaper.id) === Number(question.paper_id) ? savedPage : 1;
    let totalPages = activePaper.page_count || 1;
    let zoom = 1.05;
    let pdfDoc = null;
    let selectedRect = null; // 归一化 [x, y, w, h]
    let renderBusy = false;
    const hasTargetFig = Number.isInteger(opts.targetFigIdx) && opts.targetFigIdx >= 0;

    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:1020px;">
        <div class="modal-header" style="flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">📄 从原试卷补截配图（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">翻到配图所在页，按住左键拖拽框选缺失的电路图/波形图，确认后自动高清嵌入本题</div>
          </div>
          <button type="button" class="btn" id="pf-close" style="padding:4px 12px;font-size:12.5px;">关闭</button>
        </div>

        <div class="zt-fe-toolbar">
          <select id="pf-paper-sel" style="max-width:290px;padding:5px 8px;border-radius:8px;border:1px solid var(--border);font-size:12.5px;font-weight:600;">
            ${availablePapers.map(p => `<option value="${p.id}" ${p.id === activePaper.id ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}
          </select>
          <div class="zt-fe-group">
            <button type="button" class="btn" id="pf-prev" style="padding:4px 10px;font-size:12px;">◀ 上一页</button>
            <span style="font-size:12.5px;display:inline-flex;align-items:center;gap:4px;">
              第 <input type="number" id="pf-page-in" min="1" max="${totalPages}" value="${curPage}" style="width:52px;padding:3px 6px;border-radius:6px;border:1px solid var(--border);text-align:center;font-weight:700;" /> / <strong id="pf-page-total">${totalPages}</strong> 页
            </span>
            <button type="button" class="btn" id="pf-next" style="padding:4px 10px;font-size:12px;">下一页 ▶</button>
          </div>
          <div class="zt-fe-group" style="margin-left:auto;">
            <button type="button" class="btn" id="pf-zoom-out" style="padding:4px 10px;font-size:13px;">－</button>
            <span id="pf-zoom-lbl" style="font-family:var(--font-mono);font-size:12.5px;min-width:44px;text-align:center;font-weight:700;">${Math.round(zoom * 100)}%</span>
            <button type="button" class="btn" id="pf-zoom-in" style="padding:4px 10px;font-size:13px;">＋</button>
          </div>
        </div>

        <div id="pf-viewport" style="background:#1e293b;border-radius:12px;padding:14px;text-align:center;height:58vh;overflow:auto;">
          <div id="pf-stage" style="position:relative;display:inline-block;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,0.35);line-height:0;">
            <canvas id="pf-canvas" style="display:block;"></canvas>
            <svg id="pf-svg" class="zt-crop-svg"></svg>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <label style="font-size:12.5px;font-weight:700;color:var(--text-secondary);">插入位置：</label>
            <select id="pf-insert-pos" style="padding:5px 10px;border-radius:8px;border:1px solid var(--border);font-size:12.5px;">
              ${hasTargetFig ? `
                <option value="before" selected>插在当前图示上方</option>
                <option value="after">插在当前图示下方</option>
                <option value="replace">替换当前图示</option>
                <option value="end">插在题干末尾</option>
              ` : `
                <option value="before_opts" selected>插在题干与选项 A 之间</option>
                <option value="end">插在题干末尾</option>
              `}
            </select>
            <span id="pf-sel-info" style="font-size:12px;color:var(--text-muted);font-family:var(--font-mono);">请在上方试卷中按住左键拖拽框选配图</span>
          </div>
          <div style="display:flex;gap:10px;">
            <button type="button" class="btn" id="pf-cancel">取消</button>
            <button type="button" class="btn btn-zt" id="pf-save" disabled>✓ 截取并插入本题</button>
          </div>
        </div>
      </div>
    `;

    const paperSel = document.getElementById('pf-paper-sel');
    const pageIn = document.getElementById('pf-page-in');
    const pageTotalEl = document.getElementById('pf-page-total');
    const zoomLbl = document.getElementById('pf-zoom-lbl');
    const canvas = document.getElementById('pf-canvas');
    const svgEl = document.getElementById('pf-svg');
    const selInfo = document.getElementById('pf-sel-info');
    const saveBtn = document.getElementById('pf-save');
    const posSel = document.getElementById('pf-insert-pos');

    let dispW = 600, dispH = 800;

    function drawSvg(draftRect, hoverPt) {
      svgEl.innerHTML = '';
      if (hoverPt) {
        el('line', { x1: 0, y1: hoverPt.y, x2: dispW, y2: hoverPt.y, stroke: '#ef4444', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none' }, svgEl);
        el('line', { x1: hoverPt.x, y1: 0, x2: hoverPt.x, y2: dispH, stroke: '#ef4444', 'stroke-width': 1.2, 'stroke-dasharray': '5 4', opacity: 0.75, 'pointer-events': 'none' }, svgEl);
      }
      const box = draftRect || (selectedRect ? {
        x: selectedRect[0] * dispW,
        y: selectedRect[1] * dispH,
        w: selectedRect[2] * dispW,
        h: selectedRect[3] * dispH
      } : null);
      if (box && box.w > 4 && box.h > 4) {
        el('rect', { x: box.x, y: box.y, width: box.w, height: box.h, fill: 'rgba(192,86,46,0.18)', stroke: '#ea580c', 'stroke-width': 2.5 }, svgEl);
      }
    }

    function bindSvgDrag() {
      let dragging = false, startPt = null, curRect = null;
      const getPt = (e) => {
        const r = svgEl.getBoundingClientRect();
        return {
          x: Math.max(0, Math.min(dispW, ((e.clientX - r.left) / r.width) * dispW)),
          y: Math.max(0, Math.min(dispH, ((e.clientY - r.top) / r.height) * dispH))
        };
      };
      svgEl.onpointerdown = (e) => {
        if (e.button !== 0) return;
        dragging = true;
        svgEl.setPointerCapture(e.pointerId);
        startPt = getPt(e);
        curRect = { x: startPt.x, y: startPt.y, w: 0, h: 0 };
        drawSvg(curRect, startPt);
      };
      svgEl.onpointermove = (e) => {
        const pt = getPt(e);
        if (dragging && startPt) {
          curRect = {
            x: Math.min(startPt.x, pt.x),
            y: Math.min(startPt.y, pt.y),
            w: Math.abs(pt.x - startPt.x),
            h: Math.abs(pt.y - startPt.y)
          };
          drawSvg(curRect, pt);
        } else {
          drawSvg(null, pt);
        }
      };
      svgEl.onpointerleave = () => { if (!dragging) drawSvg(null, null); };
      svgEl.onpointerup = () => {
        if (!dragging) return;
        dragging = false;
        if (curRect && curRect.w >= 14 && curRect.h >= 14) {
          selectedRect = [curRect.x / dispW, curRect.y / dispH, curRect.w / dispW, curRect.h / dispH];
          const pxW = Math.round(selectedRect[2] * canvas.width);
          const pxH = Math.round(selectedRect[3] * canvas.height);
          selInfo.textContent = `已框选区域：${pxW} × ${pxH} px（高清无损）`;
          saveBtn.disabled = false;
          drawSvg(null, null);
        }
      };
    }

    async function renderPage() {
      if (renderBusy) return;
      renderBusy = true;
      selectedRect = null;
      saveBtn.disabled = true;
      selInfo.textContent = '正在渲染试卷页面...';
      const fileUrl = `/api/zhiti/papers/${activePaper.id}/file`;
      try {
        if (activePaper.source_type === 'pdf') {
          const pdfjs = await getPdfJs();
          if (!pdfDoc || pdfDoc._paperId !== activePaper.id) {
            const doc = await pdfjs.getDocument(pdfDocParams(fileUrl)).promise;
            doc._paperId = activePaper.id;
            pdfDoc = doc;
          }
          totalPages = pdfDoc.numPages;
          curPage = Math.max(1, Math.min(totalPages, curPage));
          pageIn.max = String(totalPages);
          pageIn.value = String(curPage);
          pageTotalEl.textContent = String(totalPages);

          const page = await pdfDoc.getPage(curPage);
          const displayVp = page.getViewport({ scale: zoom });
          const hiScale = Math.max(3.0, zoom * 2.4);
          const hiVp = page.getViewport({ scale: hiScale });
          dispW = Math.floor(displayVp.width);
          dispH = Math.floor(displayVp.height);
          canvas.width = Math.floor(hiVp.width);
          canvas.height = Math.floor(hiVp.height);
          canvas.style.width = `${dispW}px`;
          canvas.style.height = `${dispH}px`;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: hiVp }).promise;
        } else {
          totalPages = 1;
          curPage = 1;
          pageIn.max = '1';
          pageIn.value = '1';
          pageTotalEl.textContent = '1';
          const img = await new Promise((res, rej) => {
            const im = new Image();
            im.onload = () => res(im);
            im.onerror = rej;
            im.src = fileUrl;
          });
          dispW = Math.round(img.naturalWidth * zoom * 0.75);
          dispH = Math.round(img.naturalHeight * zoom * 0.75);
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.style.width = `${dispW}px`;
          canvas.style.height = `${dispH}px`;
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        }
        svgEl.setAttribute('viewBox', `0 0 ${dispW} ${dispH}`);
        svgEl.style.width = `${dispW}px`;
        svgEl.style.height = `${dispH}px`;
        zoomLbl.textContent = `${Math.round(zoom * 100)}%`;
        selInfo.textContent = '请在上方试卷中按住左键拖拽框选配图';
        bindSvgDrag();
        drawSvg(null, null);
      } catch (err) {
        selInfo.textContent = '加载原试卷失败：' + err.message;
        toastFn('加载原试卷失败：' + err.message);
      } finally {
        renderBusy = false;
      }
    }

    const close = () => {
      if (typeof opts.onCancel === 'function') opts.onCancel();
      else modalRoot.classList.add('hidden');
    };
    document.getElementById('pf-close').addEventListener('click', close);
    document.getElementById('pf-cancel').addEventListener('click', close);

    paperSel.addEventListener('change', () => {
      const next = availablePapers.find(p => Number(p.id) === Number(paperSel.value));
      if (!next) return;
      activePaper = next;
      curPage = Number(activePaper.id) === Number(question.paper_id) ? savedPage : 1;
      renderPage();
    });
    document.getElementById('pf-prev').addEventListener('click', () => {
      if (curPage > 1) { curPage--; renderPage(); }
    });
    document.getElementById('pf-next').addEventListener('click', () => {
      if (curPage < totalPages) { curPage++; renderPage(); }
    });
    pageIn.addEventListener('change', () => {
      const v = Math.max(1, Math.min(totalPages, Number(pageIn.value) || 1));
      curPage = v;
      renderPage();
    });
    document.getElementById('pf-zoom-out').addEventListener('click', () => {
      zoom = Math.max(0.45, +(zoom - 0.15).toFixed(2));
      renderPage();
    });
    document.getElementById('pf-zoom-in').addEventListener('click', () => {
      zoom = Math.min(2.2, +(zoom + 0.15).toFixed(2));
      renderPage();
    });

    saveBtn.addEventListener('click', async () => {
      if (!selectedRect) return;
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span class="zt-spinner"></span><span>截取保存中...</span>';
      try {
        const sx = Math.max(0, Math.floor(selectedRect[0] * canvas.width));
        const sy = Math.max(0, Math.floor(selectedRect[1] * canvas.height));
        const sw = Math.min(canvas.width - sx, Math.max(16, Math.ceil(selectedRect[2] * canvas.width)));
        const sh = Math.min(canvas.height - sy, Math.max(16, Math.ceil(selectedRect[3] * canvas.height)));
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = sw;
        cropCanvas.height = sh;
        cropCanvas.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
        const cropDataUrl = cropCanvas.toDataURL('image/png');

        const insertMode = posSel.value;
        const merged = await appendFigureToQuestionImage(
          question.image || '',
          question.text || '',
          cropDataUrl,
          insertMode,
          hasTargetFig ? opts.targetFigIdx : -1
        );

        if (typeof opts.onSave === 'function') {
          await opts.onSave(merged);
          return;
        }
        await api(`/api/zhiti/questions/${question.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ image: merged.image, text: merged.text })
        });
        modalRoot.classList.add('hidden');
        await refreshCoreData();
        toastFn('✓ 已从原试卷截取配图并嵌入本题！');
        renderShell();
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.textContent = '✓ 截取并插入本题';
        toastFn('截取配图失败：' + err.message);
      }
    });

    renderPage();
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
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
              <label style="margin:0;">KaTeX 公式实时渲染预览</label>
              ${!isNew ? `<button type="button" class="btn zt-fig-from-paper-btn" id="m-btn-paper-fig">📄 从原卷补截配图</button>` : ''}
            </div>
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
    const textAreaEl = document.getElementById('m-text');
    const previewEl = document.getElementById('m-preview');

    function patchFigureTagInText(srcText, figIdx, patch = {}) {
      let count = 0;
      const pattern = /!\[([^\]]*)\]\(bbox:([0-9.,\s]+)((?:\|[a-zA-Z0-9_]+=[^|)]+)*)\)|^(?:>\s*)?\[图示\]\s*$/gm;
      return String(srcText || '').replace(pattern, (match, alt, coords, paramStr) => {
        if (count++ === figIdx && coords) {
          const cur = parseFigureOpts(paramStr);
          const merged = {
            widthPct: patch.widthPct !== undefined ? patch.widthPct : cur.widthPct,
            hasWidth: patch.hasWidth !== undefined ? patch.hasWidth : cur.hasWidth,
            darken: patch.darken !== undefined ? patch.darken : cur.darken,
            erase: patch.erase !== undefined ? patch.erase : cur.erase
          };
          return formatFigureTag(alt || '图示', coords, merged);
        }
        return match;
      });
    }

    function removeFigureTagInText(srcText, figIdx) {
      let count = 0;
      const pattern = /!\[([^\]]*)\]\(bbox:[0-9.,\s]+(?:\|[a-zA-Z0-9_]+=[^|)]+)*\)|^(?:>\s*)?\[图示\]\s*$/gm;
      return String(srcText || '')
        .replace(pattern, (match) => (count++ === figIdx ? '' : match))
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    async function syncModalFigurePatchToDb(figIdx, patch) {
      const nextArea = patchFigureTagInText(textAreaEl.value, figIdx, patch);
      textAreaEl.value = nextArea;
      if (isNew || !q.id) return;
      const nextSaved = patchFigureTagInText(q.text, figIdx, patch);
      if (nextSaved === q.text) return;
      q.text = nextSaved;
      const inList = zt.questions.find(x => x.id === q.id);
      if (inList) inList.text = nextSaved;
      const inAll = zt.allQuestions.find(x => x.id === q.id);
      if (inAll) inAll.text = nextSaved;
      try {
        await api(`/api/zhiti/questions/${q.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ text: nextSaved })
        });
      } catch (err) {
        toastFn('保存图片设置失败：' + err.message);
      }
    }

    function snapshotModalDraft(overrideText) {
      return {
        ...q,
        subject: document.getElementById('m-subj').value,
        question_type: document.getElementById('m-type').value,
        difficulty: Number(document.getElementById('m-diff').value),
        knowledge: document.getElementById('m-kp').value.split(/[,，、;；]/).map(s => s.trim()).filter(Boolean),
        text: overrideText !== undefined ? overrideText : textAreaEl.value,
        answer: document.getElementById('m-ans').value,
        analysis: document.getElementById('m-ana').value
      };
    }

    function bindModalPreviewEvents() {
      previewEl.querySelectorAll('.zt-fig-darken-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const figIdx = Number(btn.dataset.darkenIdx);
          const lv = Number(btn.dataset.darkenVal) || 0;
          const box = btn.closest('.zt-fig-box');
          if (!box || !q.image) return;
          const img = box.querySelector('.zt-fig-img');
          const bbox = (box.dataset.bbox || '').split(',').map(Number);
          if (bbox.length !== 4) return;
          box.dataset.darken = String(lv);
          box.querySelectorAll('.zt-fig-darken-btn').forEach(b => {
            b.classList.toggle('active', Number(b.dataset.darkenVal) === lv);
          });
          try {
            const cropped = await cropFigureFromImage(q.image, bbox, { darken: lv, erase: box.dataset.erase || '' });
            if (cropped && img) img.src = cropped;
          } catch (_) {}
          await syncModalFigurePatchToDb(figIdx, { darken: lv });
        });
      });

      previewEl.querySelectorAll('.zt-fig-size-slider').forEach(slider => {
        const box = slider.closest('.zt-fig-box');
        const img = box && box.querySelector('.zt-fig-img');
        const valLbl = box && box.querySelector('.zt-fig-size-val');
        slider.addEventListener('input', () => {
          const pct = Number(slider.value);
          if (img) img.style.width = `${pct}%`;
          if (valLbl) valLbl.textContent = `${pct}%`;
        });
        slider.addEventListener('change', () => {
          const pct = Number(slider.value);
          syncModalFigurePatchToDb(Number(slider.dataset.sizeIdx), { widthPct: pct, hasWidth: true });
        });
      });

      previewEl.querySelectorAll('.zt-fig-size-preset').forEach(btn => {
        btn.addEventListener('click', () => {
          const pct = Number(btn.dataset.sizeVal);
          const box = btn.closest('.zt-fig-box');
          const img = box && box.querySelector('.zt-fig-img');
          const slider = box && box.querySelector('.zt-fig-size-slider');
          const valLbl = box && box.querySelector('.zt-fig-size-val');
          if (img) img.style.width = `${pct}%`;
          if (slider) slider.value = String(pct);
          if (valLbl) valLbl.textContent = `${pct}%`;
          syncModalFigurePatchToDb(Number(btn.dataset.sizeIdx), { widthPct: pct, hasWidth: true });
        });
      });

      previewEl.querySelectorAll('.zt-fig-del-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const figIdx = Number(btn.dataset.delFigIdx);
          if (!confirm('确认删除这道题中的这张内嵌图示吗？（不会删除题目原图，可随时重新框选）')) return;
          const nextArea = removeFigureTagInText(textAreaEl.value, figIdx);
          textAreaEl.value = nextArea;
          refreshPreview(nextArea);
          if (!isNew && q.id) {
            const nextSaved = removeFigureTagInText(q.text, figIdx);
            q.text = nextSaved;
            const inList = zt.questions.find(x => x.id === q.id);
            if (inList) inList.text = nextSaved;
            const inAll = zt.allQuestions.find(x => x.id === q.id);
            if (inAll) inAll.text = nextSaved;
            try {
              await api(`/api/zhiti/questions/${q.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ text: nextSaved })
              });
              toastFn('✓ 已删除该内嵌图示');
            } catch (err) {
              toastFn('删除图示失败：' + err.message);
            }
          }
        });
      });

      previewEl.querySelectorAll('.zt-fig-edit-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const figIdx = Number(btn.dataset.editFigIdx);
          const draft = snapshotModalDraft();
          openFigureEditModal(draft, figIdx, {
            onCancel: () => openQuestionModal(draft),
            onSave: async (finalText, eraseStr) => {
              const updatedDraft = { ...draft, text: finalText };
              if (!isNew && q.id) {
                const nextSaved = patchFigureTagInText(q.text, figIdx, { erase: eraseStr });
                try {
                  await api(`/api/zhiti/questions/${q.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ text: nextSaved })
                  });
                  q.text = nextSaved;
                  const inList = zt.questions.find(x => x.id === q.id);
                  if (inList) inList.text = nextSaved;
                  const inAll = zt.allQuestions.find(x => x.id === q.id);
                  if (inAll) inAll.text = nextSaved;
                  toastFn(eraseStr ? '✓ 图片擦除效果已保存' : '✓ 已恢复图片原貌');
                } catch (err) {
                  toastFn('保存擦除效果失败：' + err.message);
                }
              }
              openQuestionModal(updatedDraft);
            }
          });
        });
      });

      previewEl.querySelectorAll('.zt-fig-from-paper-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const figIdx = Number(btn.dataset.paperFigIdx);
          const draft = snapshotModalDraft();
          openPaperFigureCropModal(draft, {
            targetFigIdx: figIdx,
            onCancel: () => openQuestionModal(draft),
            onSave: async (merged) => {
              const updatedDraft = { ...draft, image: merged.image, text: merged.text };
              if (!isNew && q.id) {
                await api(`/api/zhiti/questions/${q.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ image: merged.image, text: merged.text })
                });
                q.image = merged.image;
                q.text = merged.text;
                const inList = zt.questions.find(x => x.id === q.id);
                if (inList) { inList.image = merged.image; inList.text = merged.text; }
                const inAll = zt.allQuestions.find(x => x.id === q.id);
                if (inAll) { inAll.image = merged.image; inAll.text = merged.text; }
                toastFn('✓ 已从原试卷补截配图并保存');
              }
              openQuestionModal(updatedDraft);
            }
          });
        });
      });

      previewEl.querySelectorAll('.zt-fig-pick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const figIdx = Number(btn.dataset.pickFigIdx);
          const draft = snapshotModalDraft();
          openFigureCropModal(draft, figIdx, {
            onCancel: () => openQuestionModal(draft),
            onSave: async (finalText) => {
              const updatedDraft = { ...draft, text: finalText };
              if (!isNew && q.id) {
                try {
                  await api(`/api/zhiti/questions/${q.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ text: finalText })
                  });
                  q.text = finalText;
                  const inList = zt.questions.find(x => x.id === q.id);
                  if (inList) inList.text = finalText;
                  const inAll = zt.allQuestions.find(x => x.id === q.id);
                  if (inAll) inAll.text = finalText;
                  toastFn('✓ 裁剪区域已更新');
                } catch (err) {
                  toastFn('保存裁剪框失败：' + err.message);
                }
              }
              openQuestionModal(updatedDraft);
            }
          });
        });
      });
    }

    const refreshPreview = (val) => {
      previewEl.innerHTML = renderMathHtml(val, { questionId: q.id || 0 });
      if (q.image) hydrateInlineFigures(previewEl, () => q.image);
      bindModalPreviewEvents();
    };
    refreshPreview(q.text || '');
    textAreaEl.addEventListener('input', (e) => refreshPreview(e.target.value));
    const modalPaperFigBtn = document.getElementById('m-btn-paper-fig');
    if (modalPaperFigBtn) {
      modalPaperFigBtn.addEventListener('click', () => {
        const draft = snapshotModalDraft();
        openPaperFigureCropModal(draft, {
          targetFigIdx: -1,
          onCancel: () => openQuestionModal(draft),
          onSave: async (merged) => {
            const updatedDraft = { ...draft, image: merged.image, text: merged.text };
            if (!isNew && q.id) {
              await api(`/api/zhiti/questions/${q.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ image: merged.image, text: merged.text })
              });
              q.image = merged.image;
              q.text = merged.text;
              const inList = zt.questions.find(x => x.id === q.id);
              if (inList) { inList.image = merged.image; inList.text = merged.text; }
              const inAll = zt.allQuestions.find(x => x.id === q.id);
              if (inAll) { inAll.image = merged.image; inAll.text = merged.text; }
              toastFn('✓ 已从原试卷补截配图并保存');
            }
            openQuestionModal(updatedDraft);
          }
        });
      });
    }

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
      const saveModalBtn = document.getElementById('zt-modal-save');
      if (isNew) {
        const normTxt = (s) => String(s || '')
          .replace(/!\[[^\]]*\]\(bbox:[^)]+\)/g, '')
          .replace(/[\s\p{P}]/gu, '')
          .toLowerCase();
        const curNorm = normTxt(payload.text);
        if (curNorm.length >= 12) {
          const pool = (zt.allQuestions && zt.allQuestions.length) ? zt.allQuestions : zt.questions;
          const dup = pool.find(item => {
            const oldNorm = normTxt(item.text);
            if (oldNorm.length < 12) return false;
            return oldNorm === curNorm || (oldNorm.length >= 20 && (oldNorm.includes(curNorm) || curNorm.includes(oldNorm)));
          });
          if (dup) {
            if (!confirm(`检测到题库中已有高度相似的题目 #${dup.id}，确认仍要作为新题保存吗？`)) {
              return;
            }
          }
        }
      }
      if (saveModalBtn) {
        saveModalBtn.disabled = true;
        saveModalBtn.innerHTML = '<span class="zt-spinner"></span><span>保存中...</span>';
      }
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
        if (saveModalBtn) {
          saveModalBtn.disabled = false;
          saveModalBtn.textContent = '保存到本地 SQLite 题库';
        }
        toastFn(err.message);
      }
    });
  }

  // ==================== 4. 组卷导出视图 ====================
  function renderExportView(elRoot) {
    const sourceList = (zt.allQuestions && zt.allQuestions.length) ? zt.allQuestions : zt.questions;
    const qMap = new Map(sourceList.map(q => [q.id, q]));
    const selectedQuestions = zt.selectedIds.map(id => qMap.get(id)).filter(Boolean);
    const validSelectedSet = new Set(selectedQuestions.map(q => q.id));
    zt.exportCheckedIds = zt.exportCheckedIds.filter(id => validSelectedSet.has(id));
    const allChecked = selectedQuestions.length > 0 && zt.exportCheckedIds.length === selectedQuestions.length;
    const o = zt.exportOpts;
    const activeSet = zt.activeSetId ? zt.questionSets.find(s => s.id === zt.activeSetId) || null : null;
    const exPageSize = zt.exportPageSize || 10;
    const exTotal = selectedQuestions.length;
    const exTotalPages = Math.max(1, Math.ceil(exTotal / exPageSize));
    zt.exportPage = Math.max(1, Math.min(exTotalPages, zt.exportPage || 1));
    const exStartIdx = (zt.exportPage - 1) * exPageSize;
    const pageSelected = selectedQuestions.slice(exStartIdx, exStartIdx + exPageSize);
    const exRangeStart = exTotal ? exStartIdx + 1 : 0;
    const exRangeEnd = exStartIdx + pageSelected.length;

    const buildExPagerHtml = (pos) => {
      if (exTotal === 0) return '';
      const pageNums = [];
      for (let p = 1; p <= exTotalPages; p++) {
        if (p === 1 || p === exTotalPages || Math.abs(p - zt.exportPage) <= 2) {
          pageNums.push(p);
        } else if (pageNums[pageNums.length - 1] !== '...') {
          pageNums.push('...');
        }
      }
      if (pos === 'inline') {
        return `
          <div class="zt-pager-btns" style="display:inline-flex;align-items:center;gap:4px;">
            <button type="button" class="btn zt-pager-btn" data-ex-pg="${zt.exportPage - 1}" ${zt.exportPage <= 1 ? 'disabled' : ''}>◀</button>
            ${pageNums.map(p => p === '...'
              ? `<span style="padding:0 3px;color:var(--text-muted);">...</span>`
              : `<button type="button" class="btn zt-pager-btn ${p === zt.exportPage ? 'active' : ''}" data-ex-pg="${p}">${p}</button>`
            ).join('')}
            <button type="button" class="btn zt-pager-btn" data-ex-pg="${zt.exportPage + 1}" ${zt.exportPage >= exTotalPages ? 'disabled' : ''}>▶</button>
            <span style="font-size:12px;color:var(--text-muted);margin-left:2px;">第 ${zt.exportPage}/${exTotalPages} 页</span>
          </div>
        `;
      }
      return `
        <div class="zt-bank-pager bottom" style="margin-top:12px;">
          <span style="font-size:12.5px;color:var(--text-secondary);">
            第 <strong>${zt.exportPage}</strong> / <strong>${exTotalPages}</strong> 页（显示第 ${exRangeStart}–${exRangeEnd} 题，每页 ${exPageSize} 题，共 ${exTotal} 题）
          </span>
          <div class="zt-pager-btns">
            <button type="button" class="btn zt-pager-btn" data-ex-pg="1" ${zt.exportPage <= 1 ? 'disabled' : ''}>⏮ 首页</button>
            <button type="button" class="btn zt-pager-btn" data-ex-pg="${zt.exportPage - 1}" ${zt.exportPage <= 1 ? 'disabled' : ''}>◀ 上一页</button>
            ${pageNums.map(p => p === '...'
              ? `<span style="padding:0 4px;color:var(--text-muted);">...</span>`
              : `<button type="button" class="btn zt-pager-btn ${p === zt.exportPage ? 'active' : ''}" data-ex-pg="${p}">${p}</button>`
            ).join('')}
            <button type="button" class="btn zt-pager-btn" data-ex-pg="${zt.exportPage + 1}" ${zt.exportPage >= exTotalPages ? 'disabled' : ''}>下一页 ▶</button>
            <button type="button" class="btn zt-pager-btn" data-ex-pg="${exTotalPages}" ${zt.exportPage >= exTotalPages ? 'disabled' : ''}>末页 ⏭</button>
          </div>
        </div>
      `;
    };

    const fmtSetTime = (ts) => {
      if (!ts) return '';
      const d = new Date(String(ts).includes('T') ? ts : String(ts).replace(' ', 'T') + 'Z');
      if (Number.isNaN(d.getTime())) return String(ts).slice(5, 16);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const mi = String(d.getMinutes()).padStart(2, '0');
      return `${mm}-${dd} ${hh}:${mi}`;
    };

    elRoot.innerHTML = `
      <div class="zt-export-grid">
        <div class="zt-export-sidebar">
          <div class="zt-card">
            <h3 style="font-size:16px;font-weight:800;margin-bottom:10px;">试卷版式与导出参数</h3>

            <div class="zt-set-status ${activeSet ? 'is-loaded' : ''}">
              <div style="font-size:12px;color:var(--text-secondary);line-height:1.45;">
                ${activeSet
                  ? `当前题单：<strong style="color:var(--zt-primary);">${esc(activeSet.name)}</strong>`
                  : '当前状态：<strong>新建题单（未存档）</strong>'}
              </div>
              <div class="zt-set-status-btns">
                ${activeSet
                  ? `<button class="btn btn-zt" id="btn-set-update" style="padding:4px 10px;font-size:12px;">💾 保存更新</button>
                     <button class="btn" id="btn-set-save-new" style="padding:4px 10px;font-size:12px;">📑 另存为新题单</button>`
                  : `<button class="btn btn-zt" id="btn-set-save-new" style="padding:4px 10px;font-size:12px;">💾 保存题单到数据库</button>`}
                <button class="btn" id="btn-set-create-blank" style="padding:4px 10px;font-size:12px;">＋ 新建题单</button>
              </div>
            </div>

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
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
              <h3 style="font-size:15px;font-weight:800;">已保存题单（${zt.questionSets.length} 份）</h3>
              <span style="font-size:11.5px;color:var(--text-muted);">独立存档 · 随时读取</span>
            </div>
            ${zt.questionSets.length === 0 ? `
              <div style="padding:18px 12px;text-align:center;color:#94a3b8;font-size:12.5px;border:1px dashed var(--border-subtle);border-radius:10px;">
                暂无已保存题单。<br/>选好题目后点击上方「💾 保存题单到数据库」，新建题单不会影响旧题单读取。
              </div>
            ` : `
              <div class="zt-saved-sets-list">
                ${zt.questionSets.map(s => {
                  const isCurrent = activeSet && activeSet.id === s.id;
                  return `
                    <div class="zt-saved-set-item ${isCurrent ? 'active' : ''}">
                      <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <strong style="font-size:13px;color:var(--text-primary);word-break:break-all;">${esc(s.name)}</strong>
                          ${isCurrent ? `<span class="badge" style="background:var(--zt-primary);color:#fff;font-size:10.5px;">当前</span>` : ''}
                        </div>
                        <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
                          共 ${s.questionCount} 题 · ${esc(fmtSetTime(s.updated_at || s.created_at))}
                        </div>
                      </div>
                      <div class="zt-saved-set-actions">
                        <button class="btn ${isCurrent ? '' : 'btn-zt'}" data-load-set="${s.id}" style="padding:3px 9px;font-size:11.5px;">读取</button>
                        <button class="btn" data-copy-set="${s.id}" style="padding:3px 9px;font-size:11.5px;" title="复制此题单及所含全部题目生成一份独立新题单">复制</button>
                        <button class="btn" data-rename-set="${s.id}" style="padding:3px 8px;font-size:11.5px;">改名</button>
                        <button class="btn btn-danger-soft" data-del-set="${s.id}" style="padding:3px 8px;font-size:11.5px;">删除</button>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          </div>
        </div>

        <div class="zt-card" id="zt-export-list-card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              ${selectedQuestions.length > 0 ? `
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;font-weight:700;color:var(--text-secondary);">
                  <input type="checkbox" id="ex-chk-all" ${allChecked ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--zt-primary);cursor:pointer;" />
                  全选
                </label>
              ` : ''}
              <h3 style="font-size:16px;font-weight:800;">已选组卷题目（${selectedQuestions.length} 题，支持调整顺序）</h3>
              ${buildExPagerHtml('inline')}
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
          ` : pageSelected.map((q, localIdx) => {
            const idx = exStartIdx + localIdx;
            const isChecked = zt.exportCheckedIds.includes(q.id);
            return `
              <div class="zt-paper-item" style="${isChecked ? 'border-color:var(--zt-primary);background:var(--zt-soft);' : ''}">
                <label style="display:flex;align-items:center;cursor:pointer;padding-right:4px;flex-shrink:0;">
                  <input type="checkbox" class="ex-item-chk" data-ex-id="${q.id}" ${isChecked ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--zt-primary);cursor:pointer;" />
                </label>
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:800;font-size:13.5px;margin-bottom:4px;">
                    <span>第 ${idx + 1} 题 ·</span>
                    <select class="badge zt-badge-select ${q.subject === '通用技术' ? 'badge-gt' : 'badge-it'}" data-quick-subj="${q.id}" title="点击直接修改分类">
                      ${(SUBJECTS.includes(q.subject) ? SUBJECTS : [q.subject, ...SUBJECTS]).map(s => `<option value="${esc(s)}" ${q.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                    </select>
                    <span class="badge badge-neutral">${esc(q.question_type)}</span>
                    <span class="badge badge-neutral" title="数据库题目编号">题库 #${q.id}</span>
                    <button type="button" class="btn" data-edit-sel="${q.id}" style="padding:2px 9px;font-size:11.5px;">✎ 编辑</button>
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
          ${buildExPagerHtml('bottom')}
        </div>
      </div>
    `;

    function syncOpts(persist = false) {
      zt.exportOpts.title = document.getElementById('ex-title').value;
      zt.exportOpts.subtitle = document.getElementById('ex-sub').value;
      zt.exportOpts.fileName = document.getElementById('ex-file').value;
      zt.exportOpts.pageSize = document.getElementById('ex-size').value;
      zt.exportOpts.margin = Number(document.getElementById('ex-margin').value) || 18;
      zt.exportOpts.showNumber = document.getElementById('ex-num').checked;
      zt.exportOpts.showAnswer = document.getElementById('ex-ans').checked;
      zt.exportOpts.onePerPage = document.getElementById('ex-one').checked;
      if (persist) saveBasketToDb(false);
    }

    ['ex-title', 'ex-sub', 'ex-file', 'ex-margin'].forEach(id => {
      document.getElementById(id).addEventListener('input', () => syncOpts(true));
    });
    ['ex-size', 'ex-num', 'ex-ans', 'ex-one'].forEach(id => {
      document.getElementById(id).addEventListener('change', () => syncOpts(true));
    });

    // 题单存档操作：保存为新题单 / 更新当前题单 / 新建空白题单 / 读取 / 重命名 / 删除
    const saveNewBtn = document.getElementById('btn-set-save-new');
    if (saveNewBtn) {
      saveNewBtn.addEventListener('click', async () => {
        syncOpts(false);
        if (!selectedQuestions.length) {
          toastFn('请先选择至少一道题目再保存题单');
          return;
        }
        const suggested = (zt.exportOpts.title && zt.exportOpts.title.trim())
          || (zt.exportOpts.subtitle && zt.exportOpts.subtitle.trim())
          || `题单 ${zt.questionSets.length + 1}`;
        const name = prompt('请输入新题单名称（将以独立记录存入数据库，不会覆盖旧题单）：', suggested);
        if (name === null) return;
        const cleanName = name.trim();
        if (!cleanName) { toastFn('题单名称不能为空'); return; }
        try {
          const res = await api('/api/zhiti/sets', {
            method: 'POST',
            body: JSON.stringify({
              name: cleanName,
              questionIds: zt.selectedIds,
              exportOpts: { ...zt.exportOpts }
            })
          });
          await refreshQuestionSets();
          zt.activeSetId = res.set ? res.set.id : null;
          saveBasketToDb(true);
          toastFn(`✓ 已保存新题单「${cleanName}」（共 ${zt.selectedIds.length} 题）`);
          renderShell();
        } catch (err) {
          toastFn('保存题单失败：' + err.message);
        }
      });
    }

    const updateSetBtn = document.getElementById('btn-set-update');
    if (updateSetBtn && activeSet) {
      updateSetBtn.addEventListener('click', async () => {
        syncOpts(false);
        if (!selectedQuestions.length) {
          toastFn('当前题单为空，无法保存更新');
          return;
        }
        try {
          await api(`/api/zhiti/sets/${activeSet.id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              questionIds: zt.selectedIds,
              exportOpts: { ...zt.exportOpts }
            })
          });
          await refreshQuestionSets();
          saveBasketToDb(true);
          toastFn(`✓ 已更新题单「${activeSet.name}」（共 ${zt.selectedIds.length} 题）`);
          renderShell();
        } catch (err) {
          toastFn('更新题单失败：' + err.message);
        }
      });
    }

    const newBlankBtn = document.getElementById('btn-set-create-blank');
    if (newBlankBtn) {
      newBlankBtn.addEventListener('click', () => {
        if (!activeSet && zt.selectedIds.length > 0) {
          if (!confirm('当前组卷篮尚未保存为题单，新建空白题单会清空当前临时列表（不会影响已保存的旧题单）。是否继续？')) {
            return;
          }
        }
        zt.activeSetId = null;
        zt.selectedIds = [];
        zt.exportCheckedIds = [];
        zt.exportPage = 1;
        zt.exportOpts = {
          ...DEFAULT_EXPORT_OPTS,
          title: zt.exportOpts.title || DEFAULT_EXPORT_OPTS.title,
          subtitle: ''
        };
        saveBasketToDb(true);
        toastFn('✓ 已新建空白题单，已保存的旧题单不受影响');
        renderShell();
      });
    }

    elRoot.querySelectorAll('[data-load-set]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.loadSet);
        const target = zt.questionSets.find(s => s.id === id);
        if (!target) return;
        zt.activeSetId = target.id;
        zt.selectedIds = Array.isArray(target.questionIds) ? [...target.questionIds] : [];
        zt.exportCheckedIds = [];
        zt.exportPage = 1;
        if (target.exportOpts && typeof target.exportOpts === 'object') {
          zt.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...target.exportOpts };
        }
        saveBasketToDb(true);
        toastFn(`✓ 已读取题单「${target.name}」（共 ${zt.selectedIds.length} 题）`);
        renderShell();
      });
    });

    elRoot.querySelectorAll('[data-copy-set]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.copySet);
        const target = zt.questionSets.find(s => s.id === id);
        if (!target) return;
        const isCurrent = activeSet && activeSet.id === id;
        if (isCurrent) syncOpts(false);
        const sourceIds = isCurrent
          ? [...zt.selectedIds]
          : (Array.isArray(target.questionIds) ? [...target.questionIds] : []);
        const sourceOpts = isCurrent
          ? { ...zt.exportOpts }
          : { ...DEFAULT_EXPORT_OPTS, ...(target.exportOpts || {}) };
        const suggested = `${target.name} - 副本`;
        const nextName = prompt(`请输入复制后的新题单名称（将完整复制原题单的 ${sourceIds.length} 道题目与排版设置，原题单不受影响）：`, suggested);
        if (nextName === null) return;
        const cleanName = nextName.trim();
        if (!cleanName) { toastFn('题单名称不能为空'); return; }
        const copiedOpts = { ...sourceOpts };
        if (!copiedOpts.title || copiedOpts.title.trim() === target.name) {
          copiedOpts.title = cleanName;
        }
        btn.disabled = true;
        try {
          const res = await api('/api/zhiti/sets', {
            method: 'POST',
            body: JSON.stringify({
              name: cleanName,
              questionIds: sourceIds,
              exportOpts: copiedOpts
            })
          });
          await refreshQuestionSets();
          if (res.set) {
            zt.activeSetId = res.set.id;
            zt.selectedIds = Array.isArray(res.set.questionIds) ? [...res.set.questionIds] : sourceIds;
            zt.exportCheckedIds = [];
            zt.exportPage = 1;
            zt.exportOpts = { ...DEFAULT_EXPORT_OPTS, ...copiedOpts };
            saveBasketToDb(true);
          }
          toastFn(`✓ 已复制生成新题单「${cleanName}」（共 ${sourceIds.length} 题），并已自动切换到新题单`);
          renderShell();
        } catch (err) {
          btn.disabled = false;
          toastFn('复制题单失败：' + err.message);
        }
      });
    });

    elRoot.querySelectorAll('[data-rename-set]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.renameSet);
        const target = zt.questionSets.find(s => s.id === id);
        if (!target) return;
        const nextName = prompt('请输入新的题单名称：', target.name);
        if (nextName === null) return;
        const clean = nextName.trim();
        if (!clean || clean === target.name) return;
        try {
          await api(`/api/zhiti/sets/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: clean })
          });
          await refreshQuestionSets();
          toastFn(`✓ 已重命名为「${clean}」`);
          renderShell();
        } catch (err) {
          toastFn('重命名失败：' + err.message);
        }
      });
    });

    elRoot.querySelectorAll('[data-del-set]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.delSet);
        const target = zt.questionSets.find(s => s.id === id);
        if (!target) return;
        if (!confirm(`确认从数据库删除题单「${target.name}」？（题库中的题目本身不会被删除）`)) return;
        try {
          await api(`/api/zhiti/sets/${id}`, { method: 'DELETE' });
          if (zt.activeSetId === id) {
            zt.activeSetId = null;
            saveBasketToDb(true);
          }
          await refreshQuestionSets();
          toastFn(`✓ 已删除题单「${target.name}」`);
          renderShell();
        } catch (err) {
          toastFn('删除题单失败：' + err.message);
        }
      });
    });

    elRoot.querySelectorAll('[data-ex-pg]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextPg = Number(btn.dataset.exPg);
        if (nextPg >= 1 && nextPg <= exTotalPages && nextPg !== zt.exportPage) {
          zt.exportPage = nextPg;
          renderShell();
          const card = document.getElementById('zt-export-list-card');
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    document.getElementById('ex-pick-modal').addEventListener('click', () => {
      syncOpts(true);
      openBatchPickQuestionsModal();
    });

    const chkAllEl = document.getElementById('ex-chk-all');
    if (chkAllEl) {
      chkAllEl.addEventListener('change', () => {
        const y = window.scrollY;
        zt.exportCheckedIds = chkAllEl.checked ? selectedQuestions.map(q => q.id) : [];
        renderShell();
        window.scrollTo(0, y);
      });
    }

    elRoot.querySelectorAll('.ex-item-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const y = window.scrollY;
        const id = Number(chk.dataset.exId);
        if (chk.checked) {
          if (!zt.exportCheckedIds.includes(id)) zt.exportCheckedIds.push(id);
        } else {
          zt.exportCheckedIds = zt.exportCheckedIds.filter(x => x !== id);
        }
        renderShell();
        window.scrollTo(0, y);
      });
    });

    const batchRmBtn = document.getElementById('ex-batch-remove');
    if (batchRmBtn) {
      batchRmBtn.addEventListener('click', () => {
        const rmSet = new Set(zt.exportCheckedIds);
        const cnt = rmSet.size;
        zt.selectedIds = zt.selectedIds.filter(id => !rmSet.has(id));
        zt.exportCheckedIds = [];
        saveBasketToDb(true);
        toastFn(`已批量移出 ${cnt} 道题目`);
        renderShell();
      });
    }

    document.getElementById('ex-add-all').addEventListener('click', () => {
      const listAll = (zt.allQuestions && zt.allQuestions.length) ? zt.allQuestions : zt.questions;
      zt.selectedIds = listAll.map(q => q.id);
      zt.exportCheckedIds = [];
      saveBasketToDb(true);
      toastFn(`已将当前题库全部 ${zt.selectedIds.length} 道题加入组卷篮`);
      renderShell();
    });

    const clearBtn = document.getElementById('ex-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        zt.selectedIds = [];
        zt.exportCheckedIds = [];
        saveBasketToDb(true);
        renderShell();
      });
    }

    elRoot.querySelectorAll('[data-mv-up]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.mvUp);
        if (i > 0) {
          [zt.selectedIds[i - 1], zt.selectedIds[i]] = [zt.selectedIds[i], zt.selectedIds[i - 1]];
          zt.exportPage = Math.floor((i - 1) / exPageSize) + 1;
          saveBasketToDb(true);
          renderShell();
        }
      });
    });
    elRoot.querySelectorAll('[data-mv-dn]').forEach(b => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.mvDn);
        if (i < zt.selectedIds.length - 1) {
          [zt.selectedIds[i + 1], zt.selectedIds[i]] = [zt.selectedIds[i], zt.selectedIds[i + 1]];
          zt.exportPage = Math.floor((i + 1) / exPageSize) + 1;
          saveBasketToDb(true);
          renderShell();
        }
      });
    });
    elRoot.querySelectorAll('[data-edit-sel]').forEach(b => {
      b.addEventListener('click', () => {
        const id = Number(b.dataset.editSel);
        const target = qMap.get(id);
        if (target) {
          syncOpts(true);
          openQuestionModal(target);
        }
      });
    });
    elRoot.querySelectorAll('[data-quick-subj]').forEach(sel => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.quickSubj);
        const nextSubj = sel.value;
        const target = qMap.get(id);
        if (!target || target.subject === nextSubj) return;
        const prevSubj = target.subject;
        sel.disabled = true;
        sel.classList.toggle('badge-gt', nextSubj === '通用技术');
        sel.classList.toggle('badge-it', nextSubj !== '通用技术');
        try {
          const data = await api(`/api/zhiti/questions/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ subject: nextSubj })
          });
          const updated = data.question || { ...target, subject: nextSubj };
          const idx = zt.questions.findIndex(x => x.id === id);
          if (idx >= 0) zt.questions[idx] = updated;
          const allIdx = zt.allQuestions.findIndex(x => x.id === id);
          if (allIdx >= 0) zt.allQuestions[allIdx] = updated;
          qMap.set(id, updated);
          toastFn(`✓ #${id} 分类已修改为「${nextSubj}」`);
        } catch (err) {
          sel.value = prevSubj;
          sel.classList.toggle('badge-gt', prevSubj === '通用技术');
          sel.classList.toggle('badge-it', prevSubj !== '通用技术');
          toastFn('修改分类失败：' + err.message);
        } finally {
          sel.disabled = false;
        }
      });
    });
    elRoot.querySelectorAll('[data-rm-sel]').forEach(b => {
      b.addEventListener('click', () => {
        const id = Number(b.dataset.rmSel);
        zt.selectedIds = zt.selectedIds.filter(x => x !== id);
        zt.exportCheckedIds = zt.exportCheckedIds.filter(x => x !== id);
        saveBasketToDb(true);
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

  /** 组卷导出页：批量勾选导入 / 移出 / 删除题目弹窗（原地增量更新，绝不跳滚动条） */
  async function openBatchPickQuestionsModal() {
    const modalRoot = document.getElementById('modal-root');
    const res = await api('/api/zhiti/questions');
    const allQuestions = res.questions || [];
    let filterSubj = '全部';
    let filterKeyword = '';
    const checked = new Set();
    const inBasket = new Set(zt.selectedIds);

    modalRoot.classList.remove('hidden');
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
          <input id="bp-kw" type="text" placeholder="关键词筛选题干/出处..." style="flex:1;min-width:180px;padding:7px 11px;border-radius:9px;border:1px solid var(--border-strong);font-size:13px;" />
          <select id="bp-subj" style="padding:7px 10px;border-radius:9px;border:1px solid var(--border-strong);font-size:13px;">
            <option value="全部">全部学科</option>
            ${SUBJECTS.map(s => `<option value="${s}">${s}</option>`).join('')}
          </select>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:700;cursor:pointer;padding:0 6px;">
            <input type="checkbox" id="bp-all" style="width:16px;height:16px;accent-color:var(--zt-primary);" />
            <span id="bp-all-lbl">全选当前 (${allQuestions.length})</span>
          </label>
          <button class="btn" id="bp-pick-unadded" style="padding:5px 10px;font-size:12px;">仅勾未加入</button>
        </div>

        <div id="bp-list-scroll" style="max-height:46vh;overflow-y:auto;padding-right:4px;margin-bottom:14px;"></div>

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding-top:10px;border-top:1px solid var(--border-subtle);">
          <span style="font-size:13px;color:var(--text-secondary);">已勾选 <strong id="bp-count">0</strong> 道题</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-danger-soft" id="bp-del-db" disabled>永久删除选中 (0)</button>
            <button class="btn" id="bp-rm-basket" disabled>批量移出组卷篮</button>
            <button class="btn btn-zt" id="bp-add-basket" disabled>＋ 批量加入组卷篮 (0)</button>
          </div>
        </div>
      </div>
    `;

    const close = () => modalRoot.classList.add('hidden');
    const listBox = document.getElementById('bp-list-scroll');
    const allChk = document.getElementById('bp-all');
    const allLbl = document.getElementById('bp-all-lbl');
    const countEl = document.getElementById('bp-count');
    const delBtn = document.getElementById('bp-del-db');
    const rmBtn = document.getElementById('bp-rm-basket');
    const addBtn = document.getElementById('bp-add-basket');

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

    function updateFooterAndHeader() {
      const list = getFiltered();
      allLbl.textContent = `全选当前 (${list.length})`;
      allChk.checked = list.length > 0 && list.every(q => checked.has(q.id));
      const n = checked.size;
      countEl.textContent = String(n);
      delBtn.disabled = n === 0;
      delBtn.textContent = `永久删除选中 (${n})`;
      rmBtn.disabled = n === 0;
      addBtn.disabled = n === 0;
      addBtn.textContent = `＋ 批量加入组卷篮 (${n})`;
    }

    function renderListOnly() {
      const prevScroll = listBox.scrollTop;
      const list = getFiltered();
      listBox.innerHTML = list.length === 0
        ? `<div style="padding:32px;text-align:center;color:#94a3b8;">没有匹配的题目</div>`
        : list.map(q => {
          const isChk = checked.has(q.id);
          const isIn = inBasket.has(q.id);
          return `
            <label class="zt-paper-item bp-row" data-row-id="${q.id}" style="cursor:pointer;${isChk ? 'border-color:var(--zt-primary);background:var(--zt-soft);' : ''}">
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
        }).join('');

      listBox.querySelectorAll('.bp-chk').forEach(chk => {
        chk.addEventListener('change', () => {
          const id = Number(chk.dataset.bpId);
          if (chk.checked) checked.add(id);
          else checked.delete(id);
          const row = chk.closest('.bp-row');
          if (row) {
            row.style.borderColor = chk.checked ? 'var(--zt-primary)' : '';
            row.style.background = chk.checked ? 'var(--zt-soft)' : '';
          }
          updateFooterAndHeader();
        });
      });

      listBox.scrollTop = prevScroll;
      updateFooterAndHeader();
    }

    document.getElementById('bp-close').addEventListener('click', close);
    document.getElementById('bp-kw').addEventListener('input', (e) => { filterKeyword = e.target.value; renderListOnly(); });
    document.getElementById('bp-subj').addEventListener('change', (e) => { filterSubj = e.target.value; renderListOnly(); });

    allChk.addEventListener('change', () => {
      const list = getFiltered();
      if (allChk.checked) list.forEach(q => checked.add(q.id));
      else list.forEach(q => checked.delete(q.id));
      listBox.querySelectorAll('.bp-chk').forEach(chk => {
        const id = Number(chk.dataset.bpId);
        const on = checked.has(id);
        chk.checked = on;
        const row = chk.closest('.bp-row');
        if (row) {
          row.style.borderColor = on ? 'var(--zt-primary)' : '';
          row.style.background = on ? 'var(--zt-soft)' : '';
        }
      });
      updateFooterAndHeader();
    });

    document.getElementById('bp-pick-unadded').addEventListener('click', () => {
      const list = getFiltered();
      checked.clear();
      list.forEach(q => { if (!inBasket.has(q.id)) checked.add(q.id); });
      listBox.querySelectorAll('.bp-chk').forEach(chk => {
        const id = Number(chk.dataset.bpId);
        const on = checked.has(id);
        chk.checked = on;
        const row = chk.closest('.bp-row');
        if (row) {
          row.style.borderColor = on ? 'var(--zt-primary)' : '';
          row.style.background = on ? 'var(--zt-soft)' : '';
        }
      });
      updateFooterAndHeader();
    });

    addBtn.addEventListener('click', async () => {
      if (addBtn.disabled || checked.size === 0) return;
      const pickedCount = checked.size;
      addBtn.disabled = true;
      rmBtn.disabled = true;
      delBtn.disabled = true;
      addBtn.innerHTML = `<span class="zt-spinner"></span><span>正在加入组卷篮 (${pickedCount})...</span>`;
      try {
        let added = 0;
        checked.forEach(id => {
          if (!zt.selectedIds.includes(id)) { zt.selectedIds.push(id); added++; }
        });
        await api('/api/zhiti/basket', {
          method: 'PUT',
          body: JSON.stringify({ selectedIds: zt.selectedIds, exportOpts: zt.exportOpts, activeSetId: zt.activeSetId })
        });
        await refreshCoreData();
        close();
        toastFn(`✓ 已批量加入 ${added} 道新题到组卷篮并保存至数据库（当前共 ${zt.selectedIds.length} 题）`);
        renderShell();
      } catch (err) {
        updateFooterAndHeader();
        toastFn('加入组卷篮失败：' + err.message);
      }
    });

    rmBtn.addEventListener('click', async () => {
      if (rmBtn.disabled || checked.size === 0) return;
      addBtn.disabled = true;
      rmBtn.disabled = true;
      delBtn.disabled = true;
      rmBtn.innerHTML = `<span class="zt-spinner"></span><span>正在移出...</span>`;
      try {
        const before = zt.selectedIds.length;
        zt.selectedIds = zt.selectedIds.filter(id => !checked.has(id));
        zt.exportCheckedIds = zt.exportCheckedIds.filter(id => !checked.has(id));
        await api('/api/zhiti/basket', {
          method: 'PUT',
          body: JSON.stringify({ selectedIds: zt.selectedIds, exportOpts: zt.exportOpts, activeSetId: zt.activeSetId })
        });
        close();
        toastFn(`✓ 已从组卷篮批量移出 ${before - zt.selectedIds.length} 道题`);
        renderShell();
      } catch (err) {
        rmBtn.textContent = '批量移出组卷篮';
        updateFooterAndHeader();
        toastFn('移出组卷篮失败：' + err.message);
      }
    });

    delBtn.addEventListener('click', async () => {
      if (delBtn.disabled || checked.size === 0) return;
      if (!confirm(`确认从 SQLite 题库中永久删除选中的 ${checked.size} 道题目吗？此操作不可恢复。`)) return;
      addBtn.disabled = true;
      rmBtn.disabled = true;
      delBtn.disabled = true;
      const ids = Array.from(checked);
      try {
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          delBtn.innerHTML = `<span class="zt-spinner"></span><span>删除中 ${i + 1}/${ids.length}...</span>`;
          await api(`/api/zhiti/questions/${id}`, { method: 'DELETE' });
          zt.selectedIds = zt.selectedIds.filter(x => x !== id);
          zt.exportCheckedIds = zt.exportCheckedIds.filter(x => x !== id);
        }
        await refreshCoreData();
        close();
        toastFn(`✓ 已永久删除 ${ids.length} 道题目`);
        renderShell();
      } catch (err) {
        updateFooterAndHeader();
        toastFn('删除题目失败：' + err.message);
      }
    });

    renderListOnly();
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
    container.innerHTML = `<div style="text-align:center;padding:60px;color:#64748b;">正在加载智能题库...</div>`;
    await refreshCoreData();
    renderShell();
  }

  global.ZhiTiApp = { mount };
})(window);
