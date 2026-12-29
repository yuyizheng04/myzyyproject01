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
  const QUESTION_TYPES = ['单选题', '多选题', '综合题', '填空题', '判断题', '解答题', '计算题', '实验题', '其他'];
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

  function hasQImg(q) {
    return Boolean(q && ((q.image && String(q.image).trim()) || q.has_image));
  }

  function hasAnsImg(q) {
    return Boolean(q && ((q.answer_image && String(q.answer_image).trim()) || q.has_answer_image));
  }

  function getQImgSrc(q) {
    if (!q) return '';
    if (q.image && String(q.image).trim()) return q.image;
    if (q.has_image && q.id) {
      return `/api/zhiti/questions/${q.id}/image?v=${encodeURIComponent(q.image_sig || '1')}`;
    }
    return '';
  }

  function getAnsImgSrc(q) {
    if (!q) return '';
    if (q.answer_image && String(q.answer_image).trim()) return q.answer_image;
    if (q.has_answer_image && q.id) {
      return `/api/zhiti/questions/${q.id}/answer-image?v=${encodeURIComponent(q.answer_image_sig || '1')}`;
    }
    return '';
  }

  function hasActiveBankFilters() {
    return Boolean(
      (zt.filters.q && zt.filters.q.trim()) ||
      zt.filters.subject !== '全部' ||
      zt.filters.question_type !== '全部' ||
      zt.filters.difficulty !== '全部' ||
      zt.filters.knowledge !== '全部' ||
      zt.filters.paper_id !== '全部' ||
      zt.filters.unrecognized
    );
  }

  function mergeQuestionIntoState(fullQ) {
    if (!fullQ || !fullQ.id) return fullQ;
    const i1 = zt.questions.findIndex(x => x.id === fullQ.id);
    if (i1 >= 0) zt.questions[i1] = fullQ;
    const i2 = zt.allQuestions.findIndex(x => x.id === fullQ.id);
    if (i2 >= 0) zt.allQuestions[i2] = fullQ;
    return fullQ;
  }

  async function ensureQuestionFull(qOrId) {
    const id = typeof qOrId === 'object' && qOrId ? Number(qOrId.id) : Number(qOrId);
    const local = zt.questions.find(x => x.id === id)
      || zt.allQuestions.find(x => x.id === id)
      || (typeof qOrId === 'object' ? qOrId : null);
    if (!id) return local;
    const needImg = local ? (Boolean(local.has_image) && !local.image) : true;
    const needAnsImg = local ? (Boolean(local.has_answer_image) && !local.answer_image) : true;
    if (local && !needImg && !needAnsImg) return local;
    const res = await api(`/api/zhiti/questions/${id}`);
    return res && res.question ? mergeQuestionIntoState(res.question) : local;
  }

  async function ensureQuestionsImages(questions) {
    const list = Array.isArray(questions) ? questions : [];
    const needIds = [];
    for (const q of list) {
      if (!q || !q.id) continue;
      if ((q.has_image && !q.image) || (q.has_answer_image && !q.answer_image)) {
        needIds.push(q.id);
      }
    }
    if (!needIds.length) return list;
    const res = await api('/api/zhiti/questions/images', {
      method: 'POST',
      body: JSON.stringify({ ids: needIds })
    });
    const imgMap = (res && res.images) || {};
    for (const q of list) {
      const entry = imgMap[q.id];
      if (!entry) continue;
      if (entry.image) q.image = entry.image;
      if (entry.answer_image) q.answer_image = entry.answer_image;
      const inList = zt.questions.find(x => x.id === q.id);
      if (inList && inList !== q) {
        if (entry.image) inList.image = entry.image;
        if (entry.answer_image) inList.answer_image = entry.answer_image;
      }
      const inAll = zt.allQuestions.find(x => x.id === q.id);
      if (inAll && inAll !== q) {
        if (entry.image) inAll.image = entry.image;
        if (entry.answer_image) inAll.answer_image = entry.answer_image;
      }
    }
    return list;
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
      api('/api/zhiti/questions?lite=1'),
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
    if (hasActiveBankFilters()) {
      await refreshQuestions();
    } else {
      zt.questions = [...zt.allQuestions];
    }
  }

  async function refreshQuestions() {
    const qs = new URLSearchParams();
    qs.set('lite', '1');
    if (zt.filters.q) qs.set('q', zt.filters.q);
    if (zt.filters.subject !== '全部') qs.set('subject', zt.filters.subject);
    if (zt.filters.question_type !== '全部') qs.set('question_type', zt.filters.question_type);
    if (zt.filters.difficulty !== '全部') qs.set('difficulty', zt.filters.difficulty);
    if (zt.filters.knowledge !== '全部') qs.set('knowledge', zt.filters.knowledge);
    if (zt.filters.paper_id !== '全部') qs.set('paper_id', zt.filters.paper_id);
    if (zt.filters.unrecognized) qs.set('unrecognized', '1');
    const res = await api(`/api/zhiti/questions?${qs.toString()}`);
    zt.questions = res.questions || [];
    if (!hasActiveBankFilters()) {
      zt.allQuestions = [...zt.questions];
    }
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
    let singleMatchPaperId = null;

    const ACCEPTED_EXT_RE = /\.(pdf|docx|png|jpe?g|webp|bmp)$/i;
    const unmatchedPapers = zt.papers.filter(p => !p.file_path);

    function detectFileSourceType(file) {
      const lower = String(file?.name || '').toLowerCase();
      if (lower.endsWith('.docx')) return 'docx';
      if (/\.(png|jpe?g|webp|bmp)$/.test(lower)) return 'image';
      return 'pdf';
    }

    async function detectFilePageCount(file, type) {
      if (type !== 'pdf') return 1;
      try {
        const pdfjs = await getPdfJs();
        const buf = await file.arrayBuffer();
        const doc = await pdfjs.getDocument(pdfDocParams(buf)).promise;
        return Math.max(1, Number(doc.numPages) || 1);
      } catch (_) {
        return null;
      }
    }

    async function attachLocalFileToPaper(paperId, file) {
      const sourceType = detectFileSourceType(file);
      const pages = await detectFilePageCount(file, sourceType);
      const fd = new FormData();
      fd.append('file', file);
      fd.append('source_type', sourceType);
      if (pages) fd.append('page_count', String(pages));
      return api(`/api/zhiti/papers/${paperId}/attach`, { method: 'POST', body: fd });
    }

    function normalizeMatchText(str) {
      return String(str || '')
        .replace(ACCEPTED_EXT_RE, '')
        .toLowerCase()
        .replace(/[\s_\-—·()（）【】[\].,，。、:：]+/g, '');
    }

    function calcBigrams(s) {
      const set = new Set();
      if (s.length < 2) {
        if (s) set.add(s);
        return set;
      }
      for (let i = 0; i < s.length - 1; i++) {
        set.add(s.slice(i, i + 2));
      }
      return set;
    }

    function scorePaperAgainstFile(paper, fileName) {
      const fileNorm = normalizeMatchText(fileName);
      if (!fileNorm) return { score: 0, level: 'none' };

      const candidates = [paper.title, paper.source_name]
        .map(normalizeMatchText)
        .filter(Boolean);

      let bestScore = 0;
      for (const target of candidates) {
        if (target === fileNorm) return { score: 100, level: 'exact' };
        const minLen = Math.min(target.length, fileNorm.length);
        const maxLen = Math.max(target.length, fileNorm.length);
        if (minLen >= 4 && (target.includes(fileNorm) || fileNorm.includes(target))) {
          const s = 85 + Math.round(12 * (minLen / maxLen));
          if (s > bestScore) bestScore = s;
          continue;
        }

        // 二元组相似度 + 试卷期号/年份数字校验（如 2611、2610）
        const a = calcBigrams(target);
        const b = calcBigrams(fileNorm);
        let inter = 0;
        for (const bg of a) if (b.has(bg)) inter++;
        let score = (a.size + b.size) > 0 ? Math.round((2 * inter / (a.size + b.size)) * 82) : 0;

        const targetCodes = target.match(/\d{4}/g) || [];
        const fileCodes = fileNorm.match(/\d{4}/g) || [];
        if (targetCodes.length && fileCodes.length) {
          const sameCode = targetCodes.some(c => fileCodes.includes(c));
          score += sameCode ? 14 : -26;
        }
        if (score > bestScore) bestScore = score;
      }

      if (bestScore >= 94) return { score: bestScore, level: 'exact' };
      if (bestScore >= 48) return { score: bestScore, level: 'fuzzy' };
      return { score: Math.max(0, bestScore), level: 'none' };
    }

    function autoAssignFilesToPapers(papersList, filesList) {
      const pairs = [];
      papersList.forEach((p, pi) => {
        filesList.forEach((f, fi) => {
          const res = scorePaperAgainstFile(p, f.name);
          if (res.level !== 'none') {
            pairs.push({ pi, fi, score: res.score, level: res.level });
          }
        });
      });
      pairs.sort((a, b) => b.score - a.score);

      const usedPapers = new Set();
      const usedFiles = new Set();
      const assignments = new Map(); // paper.id -> { fi, score, level }
      for (const pair of pairs) {
        if (usedPapers.has(pair.pi) || usedFiles.has(pair.fi)) continue;
        usedPapers.add(pair.pi);
        usedFiles.add(pair.fi);
        assignments.set(papersList[pair.pi].id, {
          fi: pair.fi,
          score: pair.score,
          level: pair.level
        });
      }
      return assignments;
    }

    elRoot.innerHTML = `
      <input type="file" id="zt-single-match-input" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" style="display:none;" />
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
          <div id="zt-dup-match-slot"></div>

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
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
            <div>
              <h3 style="font-size:16px;font-weight:800;margin:0;">已导入试卷列表（${zt.papers.length} 份）</h3>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
                ${unmatchedPapers.length > 0
                  ? `其中 <strong style="color:#c2410c;">${unmatchedPapers.length}</strong> 份尚未关联本机原卷，可单份匹配或批量一键匹配`
                  : '所有试卷均已关联本机原卷，随时可继续框选切题或原卷补图'}
              </div>
            </div>
            ${zt.papers.length > 0 ? `
              <button class="btn-match-paper" id="zt-btn-batch-match" title="选择多个本地文件或整个试卷文件夹，按文件名自动匹配并绑定到题库试卷">
                ${iconMarkup('folder', '#0369a1')} 批量匹配本地试卷${unmatchedPapers.length > 0 ? ` (${unmatchedPapers.length})` : ''}
              </button>
            ` : ''}
          </div>
          ${zt.papers.length === 0 ? `<div style="padding:36px;text-align:center;color:#94a3b8;">暂未导入试卷，请在左侧上传 PDF / Word / 图片试卷。</div>` : zt.papers.map(p => `
            <div class="zt-paper-item">
              <div style="min-width:0;">
                <div style="font-size:14.5px;font-weight:800;color:var(--text-primary);word-break:break-word;">${esc(p.title)}</div>
                <div class="zt-paper-meta">
                  <span class="badge ${p.subject === '通用技术' ? 'badge-gt' : 'badge-it'}">${esc(p.subject)}</span>
                  <span>${p.year} 年</span>
                  <span>${esc(p.grade)}</span>
                  <span>${String(p.source_type || 'pdf').toUpperCase()} · ${p.page_count} 页</span>
                  <span>已切出 <strong>${p.question_count || 0}</strong> 题</span>
                  ${!p.file_path ? `<span class="zt-paper-unmatched-tag">未匹配原卷</span>` : ''}
                </div>
              </div>
              <div style="display:flex;gap:8px;flex-shrink:0;align-items:center;">
                ${p.file_path
                  ? `<button class="btn btn-zt" data-go-cut="${p.id}" style="padding:6px 12px;font-size:12.5px;">框选切题</button>
                     <button class="btn-rematch-soft" data-match-paper="${p.id}" title="重新选择本地文件替换该试卷的原卷绑定">${iconMarkup('link', 'currentColor')} 重配</button>`
                  : `<button class="btn-match-paper" data-match-paper="${p.id}" title="从本机选择对应的 PDF / Word / 图片原卷进行绑定">${iconMarkup('link', '#0369a1')} 匹配本地试卷</button>`}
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
    const dupSlot = document.getElementById('zt-dup-match-slot');
    const titleIn = document.getElementById('zt-p-title');
    const pagesIn = document.getElementById('zt-p-pages');
    const singleMatchInput = document.getElementById('zt-single-match-input');

    function renderDuplicateMatchHint(file) {
      if (!dupSlot) return;
      dupSlot.innerHTML = '';
      if (!file || !unmatchedPapers.length) return;
      let bestPaper = null;
      let bestScore = 0;
      for (const p of unmatchedPapers) {
        const res = scorePaperAgainstFile(p, file.name);
        if (res.score > bestScore) {
          bestScore = res.score;
          bestPaper = p;
        }
      }
      if (!bestPaper || bestScore < 65) return;

      dupSlot.innerHTML = `
        <div class="zt-dup-match-banner">
          <span>检测到已有未关联原卷的试卷「<strong>${esc(bestPaper.title)}</strong>」，可直接匹配绑定（避免重复建卷）</span>
          <button type="button" class="btn-match-paper" id="zt-btn-quick-attach">${iconMarkup('link', '#0369a1')} 直接匹配绑定</button>
        </div>
      `;
      const qBtn = document.getElementById('zt-btn-quick-attach');
      qBtn?.addEventListener('click', async () => {
        qBtn.disabled = true;
        qBtn.textContent = '绑定中...';
        try {
          const { paper } = await attachLocalFileToPaper(bestPaper.id, file);
          toastFn(`「${paper.title}」已成功匹配本机原卷！`);
          await refreshCoreData();
          renderShell();
        } catch (err) {
          toastFn(err.message);
          qBtn.disabled = false;
          qBtn.innerHTML = `${iconMarkup('link', '#0369a1')} 直接匹配绑定`;
        }
      });
    }

    async function handleFile(file) {
      if (!file) return;
      pendingFile = file;
      detectedType = detectFileSourceType(file);

      titleIn.value = file.name.replace(ACCEPTED_EXT_RE, '').replace(/[_-]+/g, ' ').trim();
      hint.innerHTML = `<strong style="color:var(--zt-primary);">已选择：${esc(file.name)}</strong>（${(file.size / 1024).toFixed(0)} KB）`;
      renderDuplicateMatchHint(file);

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

    // 单份匹配 / 重新匹配本地试卷
    elRoot.querySelectorAll('[data-match-paper]').forEach(btn => {
      btn.addEventListener('click', () => {
        singleMatchPaperId = Number(btn.dataset.matchPaper);
        singleMatchInput.value = '';
        singleMatchInput.click();
      });
    });

    singleMatchInput.addEventListener('change', async () => {
      const file = singleMatchInput.files && singleMatchInput.files[0];
      const pid = singleMatchPaperId;
      singleMatchPaperId = null;
      if (!file || !pid) return;

      const triggerBtn = elRoot.querySelector(`[data-match-paper="${pid}"]`);
      const origHtml = triggerBtn ? triggerBtn.innerHTML : '';
      if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = '匹配中...';
      }
      try {
        const { paper } = await attachLocalFileToPaper(pid, file);
        toastFn(`「${paper.title}」已匹配本地原卷（${paper.page_count} 页），可直接框选切题！`);
        await refreshCoreData();
        renderShell();
      } catch (err) {
        toastFn(err.message);
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.innerHTML = origHtml;
        }
      }
    });

    // 批量智能匹配本地试卷弹窗
    function openBatchMatchModal() {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';

      let localFiles = [];
      let includeAlreadyBound = unmatchedPapers.length === 0;
      let manualChoice = new Map(); // paperId -> file index (-1 表示暂不匹配)
      let matchLevels = new Map(); // paperId -> 'exact' | 'fuzzy' | 'none'
      let running = false;

      function getTargetPapers() {
        return includeAlreadyBound ? zt.papers : zt.papers.filter(p => !p.file_path);
      }

      function addLocalFiles(fileList) {
        const incoming = Array.from(fileList || []).filter(f => ACCEPTED_EXT_RE.test(f.name || ''));
        if (!incoming.length) {
          toastFn('未发现支持的试卷文件（仅支持 .pdf / .docx / .png / .jpg / .webp）');
          return;
        }
        const existedKeys = new Set(localFiles.map(f => `${f.name}|${f.size}|${f.lastModified}`));
        let added = 0;
        for (const f of incoming) {
          const key = `${f.name}|${f.size}|${f.lastModified}`;
          if (!existedKeys.has(key)) {
            existedKeys.add(key);
            localFiles.push(f);
            added++;
          }
        }
        recomputeAutoMatch(false);
        renderModal();
        toastFn(`已加载 ${localFiles.length} 个本地试卷文件（本次新增 ${added} 个）`);
      }

      function recomputeAutoMatch(resetManual) {
        const targets = getTargetPapers();
        const auto = autoAssignFilesToPapers(targets, localFiles);
        if (resetManual) {
          manualChoice = new Map();
        }
        matchLevels = new Map();
        for (const p of targets) {
          const hit = auto.get(p.id);
          if (!manualChoice.has(p.id) || manualChoice.get(p.id) === -1) {
            if (hit) {
              manualChoice.set(p.id, hit.fi);
              matchLevels.set(p.id, hit.level);
            } else {
              manualChoice.set(p.id, -1);
              matchLevels.set(p.id, 'none');
            }
          } else {
            const chosenIdx = manualChoice.get(p.id);
            const f = localFiles[chosenIdx];
            if (f) {
              const s = scorePaperAgainstFile(p, f.name);
              matchLevels.set(p.id, s.level === 'none' ? 'fuzzy' : s.level);
            } else {
              manualChoice.set(p.id, -1);
              matchLevels.set(p.id, 'none');
            }
          }
        }
      }

      function closeModal() {
        if (running) return;
        backdrop.remove();
      }

      function renderModal() {
        const targets = getTargetPapers();
        const selectedPairs = targets
          .map(p => ({ paper: p, fi: manualChoice.has(p.id) ? manualChoice.get(p.id) : -1 }))
          .filter(item => item.fi >= 0 && localFiles[item.fi]);

        backdrop.innerHTML = `
          <div class="modal-card" style="max-width:860px;">
            <div class="modal-header">
              <div>
                <h3 style="font-size:17px;font-weight:800;margin:0;">批量匹配本地试卷原卷</h3>
                <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">
                  选择本机存放试卷的多个文件或整个文件夹，系统按文件名自动匹配已有试卷并原地绑定（不会产生重复试卷）
                </div>
              </div>
              <button type="button" class="btn btn-outline" id="zt-bm-close" style="padding:5px 11px;font-size:12.5px;" ${running ? 'disabled' : ''}>关闭</button>
            </div>

            <div class="zt-match-dropzone" id="zt-bm-dropzone">
              <input type="file" id="zt-bm-files" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" multiple style="display:none;" />
              <input type="file" id="zt-bm-folder" webkitdirectory directory multiple style="display:none;" />
              <div style="font-size:14px;font-weight:700;color:#0369a1;margin-bottom:8px;">
                拖拽多个试卷文件到这里，或点击下方按钮选择
              </div>
              <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
                <button type="button" class="btn-match-paper" id="zt-bm-pick-files" ${running ? 'disabled' : ''}>
                  ${iconMarkup('upload', '#0369a1')} 选择多个本地试卷
                </button>
                <button type="button" class="btn-match-paper" id="zt-bm-pick-folder" ${running ? 'disabled' : ''}>
                  ${iconMarkup('folder', '#0369a1')} 选择本地试卷文件夹
                </button>
                ${localFiles.length > 0 ? `<button type="button" class="btn btn-outline" id="zt-bm-clear-files" style="padding:5px 10px;font-size:12px;" ${running ? 'disabled' : ''}>清空已选文件 (${localFiles.length})</button>` : ''}
              </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text-secondary);cursor:pointer;">
                <input type="checkbox" id="zt-bm-show-all" ${includeAlreadyBound ? 'checked' : ''} ${running ? 'disabled' : ''} />
                同时显示已匹配原卷的试卷（共 ${zt.papers.length} 份）
              </label>
              <div style="font-size:12.5px;color:var(--text-muted);">
                已加载 <strong style="color:var(--text-primary);">${localFiles.length}</strong> 个本地文件 · 已匹配 <strong style="color:#15803d;">${selectedPairs.length} / ${targets.length}</strong> 份试卷
              </div>
            </div>

            <div class="zt-match-list" id="zt-bm-list">
              ${targets.length === 0 ? `
                <div style="padding:28px;text-align:center;color:#64748b;font-size:13px;">
                  当前所有试卷均已匹配本地原卷。如需替换，请勾选上方「同时显示已匹配原卷的试卷」。
                </div>
              ` : targets.map(p => {
                const chosenFi = manualChoice.has(p.id) ? manualChoice.get(p.id) : -1;
                const level = chosenFi >= 0 ? (matchLevels.get(p.id) || 'fuzzy') : 'none';
                const levelLabel = level === 'exact' ? '精确匹配' : level === 'fuzzy' ? '智能匹配' : '未匹配';
                return `
                  <div class="zt-match-row ${chosenFi >= 0 ? 'matched' : ''}" data-bm-row="${p.id}">
                    <div style="min-width:0;">
                      <div style="font-size:13.5px;font-weight:700;color:var(--text-primary);word-break:break-word;">${esc(p.title)}</div>
                      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:4px;font-size:11.5px;color:var(--text-muted);">
                        <span class="zt-match-score ${level}">${levelLabel}</span>
                        <span>${p.page_count} 页 · 已切 ${p.question_count || 0} 题</span>
                        ${p.file_path ? `<span style="color:#059669;">已有原卷</span>` : ''}
                      </div>
                    </div>
                    <div>
                      <select class="zt-match-select" data-bm-select="${p.id}" ${running ? 'disabled' : ''}>
                        <option value="-1">-- 暂不匹配 --</option>
                        ${localFiles.map((f, idx) => `<option value="${idx}" ${idx === chosenFi ? 'selected' : ''}>${esc(f.name)} (${(f.size / 1024).toFixed(0)} KB)</option>`).join('')}
                      </select>
                      <div class="zt-bm-row-status" data-bm-status="${p.id}" style="font-size:11.5px;margin-top:3px;min-height:16px;"></div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:16px;padding-top:12px;border-top:1px solid var(--border-subtle);">
              <div id="zt-bm-progress" style="font-size:12.5px;color:var(--text-muted);">
                ${selectedPairs.length > 0 ? `准备绑定 ${selectedPairs.length} 份本地原卷（不会影响已有题目）` : '请先选择本地试卷文件或文件夹'}
              </div>
              <div style="display:flex;gap:8px;">
                <button type="button" class="btn btn-outline" id="zt-bm-cancel" style="padding:8px 14px;" ${running ? 'disabled' : ''}>取消</button>
                <button type="button" class="btn btn-zt" id="zt-bm-apply" style="padding:8px 16px;" ${running || selectedPairs.length === 0 ? 'disabled' : ''}>
                  ${iconMarkup('link', '#fff')} 确认绑定 (${selectedPairs.length} 份)
                </button>
              </div>
            </div>
          </div>
        `;

        backdrop.querySelector('#zt-bm-close')?.addEventListener('click', closeModal);
        backdrop.querySelector('#zt-bm-cancel')?.addEventListener('click', closeModal);

        const filesIn = backdrop.querySelector('#zt-bm-files');
        const folderIn = backdrop.querySelector('#zt-bm-folder');
        const dropEl = backdrop.querySelector('#zt-bm-dropzone');

        backdrop.querySelector('#zt-bm-pick-files')?.addEventListener('click', () => filesIn?.click());
        backdrop.querySelector('#zt-bm-pick-folder')?.addEventListener('click', () => folderIn?.click());
        filesIn?.addEventListener('change', () => addLocalFiles(filesIn.files));
        folderIn?.addEventListener('change', () => addLocalFiles(folderIn.files));

        backdrop.querySelector('#zt-bm-clear-files')?.addEventListener('click', () => {
          localFiles = [];
          manualChoice = new Map();
          matchLevels = new Map();
          renderModal();
        });

        dropEl?.addEventListener('dragover', e => { e.preventDefault(); dropEl.classList.add('dragging'); });
        dropEl?.addEventListener('dragleave', () => dropEl.classList.remove('dragging'));
        dropEl?.addEventListener('drop', e => {
          e.preventDefault();
          dropEl.classList.remove('dragging');
          if (!running) addLocalFiles(e.dataTransfer.files);
        });

        backdrop.querySelector('#zt-bm-show-all')?.addEventListener('change', (e) => {
          includeAlreadyBound = e.target.checked;
          recomputeAutoMatch(false);
          renderModal();
        });

        backdrop.querySelectorAll('[data-bm-select]').forEach(sel => {
          sel.addEventListener('change', () => {
            const pid = Number(sel.dataset.bmSelect);
            const idx = Number(sel.value);
            manualChoice.set(pid, idx);
            if (idx >= 0 && localFiles[idx]) {
              const p = zt.papers.find(x => x.id === pid);
              const s = p ? scorePaperAgainstFile(p, localFiles[idx].name) : { level: 'fuzzy' };
              matchLevels.set(pid, s.level === 'none' ? 'fuzzy' : s.level);
            } else {
              matchLevels.set(pid, 'none');
            }
            renderModal();
          });
        });

        backdrop.querySelector('#zt-bm-apply')?.addEventListener('click', async () => {
          if (running || !selectedPairs.length) return;
          running = true;
          const progressEl = backdrop.querySelector('#zt-bm-progress');
          const applyBtn = backdrop.querySelector('#zt-bm-apply');
          const cancelBtn = backdrop.querySelector('#zt-bm-cancel');
          const closeBtn = backdrop.querySelector('#zt-bm-close');
          if (applyBtn) { applyBtn.disabled = true; applyBtn.textContent = '正在绑定...'; }
          if (cancelBtn) cancelBtn.disabled = true;
          if (closeBtn) closeBtn.disabled = true;
          backdrop.querySelectorAll('[data-bm-select]').forEach(s => { s.disabled = true; });

          let okCount = 0;
          let failCount = 0;
          for (let i = 0; i < selectedPairs.length; i++) {
            const { paper, fi } = selectedPairs[i];
            const file = localFiles[fi];
            const stEl = backdrop.querySelector(`[data-bm-status="${paper.id}"]`);
            if (progressEl) progressEl.textContent = `正在绑定 (${i + 1}/${selectedPairs.length})：${paper.title}...`;
            if (stEl) { stEl.style.color = '#0369a1'; stEl.textContent = '正在解析并上传绑定...'; }
            try {
              const res = await attachLocalFileToPaper(paper.id, file);
              okCount++;
              if (stEl) { stEl.style.color = '#15803d'; stEl.textContent = `✓ 已绑定（${res.paper.page_count} 页）`; }
            } catch (err) {
              failCount++;
              if (stEl) { stEl.style.color = '#dc2626'; stEl.textContent = `✗ 失败：${err.message}`; }
            }
          }

          running = false;
          await refreshCoreData();
          if (failCount === 0) {
            backdrop.remove();
            toastFn(`批量匹配完成！成功绑定 ${okCount} 份本地原卷`);
            renderShell();
          } else {
            if (progressEl) progressEl.textContent = `完成：成功 ${okCount} 份，失败 ${failCount} 份`;
            if (cancelBtn) { cancelBtn.disabled = false; cancelBtn.textContent = '关闭并刷新'; }
            if (closeBtn) closeBtn.disabled = false;
            cancelBtn?.addEventListener('click', () => { backdrop.remove(); renderShell(); }, { once: true });
            closeBtn?.addEventListener('click', () => { backdrop.remove(); renderShell(); }, { once: true });
            toastFn(`绑定完成：成功 ${okCount} 份，失败 ${failCount} 份`);
          }
        });
      }

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
      });

      document.body.appendChild(backdrop);
      renderModal();
    }

    document.getElementById('zt-btn-batch-match')?.addEventListener('click', openBatchMatchModal);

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

    // 2. 同试卷切图精确一致 / 视觉指纹相似度检测
    const newFp = await getImageFingerprint(null, stitchedDataUrl);
    for (const q of pool) {
      if (matchedIds.has(q.id) || !hasQImg(q)) continue;
      if (q.image && q.image === stitchedDataUrl) {
        matchedIds.add(q.id);
        matches.push({
          question: q,
          score: 1,
          reason: '与题库中已有切图完全一致'
        });
        continue;
      }
      if (!newFp) continue;
      // 为避免拉取无关试卷的全库大图，视觉指纹对比仅检测同试卷或内存已加载图片的题目
      if (!q.image && Number(q.paper_id) !== Number(paperId)) continue;
      const imgSrc = getQImgSrc(q);
      if (!imgSrc) continue;
      const fpKey = `${q.id}:${q.image_sig || (q.image ? q.image.length : 1)}`;
      const oldFp = await getImageFingerprint(fpKey, imgSrc);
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
              ${hasQImg(q) ? `<img src="${getQImgSrc(q)}" alt="已有题目切图" />` : `<div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px;">（纯文字题目）</div>`}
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
    const unrecognizedCount = zt.questions.filter(q => !q.text.trim() && hasQImg(q)).length;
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
                    <select class="badge zt-badge-select ${q.question_type === '综合题' ? 'zt-badge-type-comp' : q.question_type === '多选题' ? 'zt-badge-type-multi' : 'badge-neutral'}" data-quick-type="${q.id}" title="点击直接修改题型">
                      ${(QUESTION_TYPES.includes(q.question_type) ? QUESTION_TYPES : [q.question_type, ...QUESTION_TYPES]).map(t => `<option value="${esc(t)}" ${q.question_type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                    </select>
                    ${q.analysis_done ? `<span class="badge zt-badge-analyzed" title="数据库已标记完成解析（批量解析将自动跳过）">✓ 已解析</span>` : ''}
                    ${((q.answer || '').trim() || hasAnsImg(q)) ? `<span class="badge zt-badge-answered" title="${(q.answer || '').trim() ? '已录入参考答案' : '已上传参考答案截图'}">✓ 已录答案</span>` : ''}
                    ${q.paper_title ? `<span style="font-size:12px;color:var(--text-muted);">出处：${esc(q.paper_title)}</span>` : ''}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    ${(q.knowledge || []).map(k => `<span class="zt-kp-tag">${esc(k)}</span>`).join('')}
                  </div>
                </div>

                <div class="zt-q-body">
                  ${q.text ? `<div class="zt-q-text">${renderMathHtml(q.text, { questionId: q.id, showFigureControls: false })}</div>` : `<div style="font-size:12.5px;color:#d97706;">（尚未识别文字，可点击下方「AI 识题」转为可编辑文字与 LaTeX 公式）</div>`}
                  ${hasQImg(q) ? ((q.text || '').trim()
                    ? `<details class="zt-orig-details"><summary>查看题目原始整图（备查）</summary><div class="zt-q-img-wrap" style="margin-top:6px;"><img data-lazy-src="${getQImgSrc(q)}" loading="lazy" alt="题目原图" /></div></details>`
                    : `<div class="zt-q-img-wrap"><img src="${getQImgSrc(q)}" loading="lazy" alt="题目原图" /></div>`) : ''}
                  ${q.answer ? `
                    <details class="zt-fold-details zt-fold-answer">
                      <summary><span>参考答案</span><span class="zt-fold-hint">点击展开详情</span></summary>
                      <div class="zt-fold-body">${renderMathHtml(q.answer)}</div>
                    </details>
                  ` : ''}
                  ${hasAnsImg(q) ? `
                    <details class="zt-orig-details">
                      <summary>查看参考答案截图（点击展开）</summary>
                      <div class="zt-q-img-wrap" style="margin-top:6px;"><img data-lazy-src="${getAnsImgSrc(q)}" loading="lazy" alt="答案原图" /></div>
                    </details>
                  ` : ''}
                  ${q.analysis ? `
                    <details class="zt-fold-details zt-fold-analysis">
                      <summary><span>解析 / AI 题目理解</span><span class="zt-fold-hint">点击展开详情</span></summary>
                      <div class="zt-fold-body">${renderMathHtml(q.analysis)}</div>
                    </details>
                  ` : ''}
                  <div class="zt-q-overflow-mask">
                    <button type="button" class="zt-q-detail-pill" data-detail-q="${q.id}">显示详情 / 编辑本题 →</button>
                  </div>
                </div>

                <div class="zt-q-actions" style="justify-content:space-between;align-items:center;">
                  <button class="btn btn-zt" data-detail-q="${q.id}" style="padding:6px 14px;font-size:12.5px;">显示详情 / 编辑</button>
                  <button class="btn btn-danger-soft" data-del-q="${q.id}" style="padding:6px 11px;font-size:12px;">删除</button>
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
        const targets = zt.questions.filter(q => !(q.text || '').trim() && hasQImg(q));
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

    elRoot.querySelectorAll('[data-quick-type]').forEach(sel => {
      sel.addEventListener('change', async () => {
        const id = Number(sel.dataset.quickType);
        const nextType = sel.value;
        const q = zt.questions.find(x => x.id === id);
        if (!q || q.question_type === nextType) return;
        const prevType = q.question_type;
        const applyTypeCls = (elSel, t) => {
          elSel.classList.toggle('zt-badge-type-comp', t === '综合题');
          elSel.classList.toggle('zt-badge-type-multi', t === '多选题');
          elSel.classList.toggle('badge-neutral', t !== '综合题' && t !== '多选题');
        };
        sel.disabled = true;
        applyTypeCls(sel, nextType);
        try {
          const data = await api(`/api/zhiti/questions/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ question_type: nextType })
          });
          const updated = data.question || { ...q, question_type: nextType };
          const idx = zt.questions.findIndex(x => x.id === id);
          if (idx >= 0) zt.questions[idx] = updated;
          const allIdx = zt.allQuestions.findIndex(x => x.id === id);
          if (allIdx >= 0) zt.allQuestions[allIdx] = updated;
          toastFn(`✓ #${id} 题型已修改为「${nextType}」`);
          if (zt.filters.question_type !== '全部' && zt.filters.question_type !== nextType) {
            const y = window.scrollY;
            await refreshQuestions();
            renderShell();
            window.scrollTo(0, y);
            return;
          }
        } catch (err) {
          sel.value = prevType;
          applyTypeCls(sel, prevType);
          toastFn('修改题型失败：' + err.message);
        } finally {
          sel.disabled = false;
        }
      });
    });

    elRoot.querySelectorAll('[data-detail-q]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = zt.questions.find(x => x.id === Number(btn.dataset.detailQ));
        if (q) openQuestionDetailPage(q);
      });
    });

    elRoot.querySelectorAll('[data-edit-q]').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = zt.questions.find(x => x.id === Number(btn.dataset.editQ));
        if (q) openQuestionDetailPage(q);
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

    // 固定高度题卡溢出检测：内容超出可视区域时自动展示底部渐隐与「显示详情」按钮
    const refreshCardOverflowStates = () => {
      elRoot.querySelectorAll('.zt-q-grid .zt-q-body').forEach(bodyEl => {
        const overflowing = bodyEl.scrollHeight > bodyEl.clientHeight + 4;
        bodyEl.classList.toggle('is-overflowing', overflowing);
      });
    };

    // 异步裁剪并渲染所有内嵌图示 ![图示](bbox:x,y,w,h)（仅按需加载当前页有配图的二进制原图）
    const qImgMap = new Map(pageQuestions.map(q => [q.id, getQImgSrc(q)]));
    Promise.resolve(hydrateInlineFigures(elRoot, qid => qImgMap.get(qid) || '')).then(() => {
      requestAnimationFrame(refreshCardOverflowStates);
      setTimeout(refreshCardOverflowStates, 120);
    });
    requestAnimationFrame(refreshCardOverflowStates);
    elRoot.querySelectorAll('.zt-q-grid .zt-q-body details').forEach(dt => {
      dt.addEventListener('toggle', () => {
        if (dt.open) {
          dt.querySelectorAll('img[data-lazy-src]').forEach(img => {
            if (!img.getAttribute('src')) {
              img.src = img.dataset.lazySrc;
            }
          });
        }
        requestAnimationFrame(refreshCardOverflowStates);
      });
    });
    elRoot.querySelectorAll('.zt-q-grid .zt-q-body img').forEach(img => {
      img.addEventListener('load', () => requestAnimationFrame(refreshCardOverflowStates));
    });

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

  // ==================== 多子题参考答案识别与交互编辑器 ====================
  const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

  function extractCircledLabels(text) {
    const out = [];
    const seen = new Set();
    for (const ch of String(text || '')) {
      if (CIRCLED_NUMS.includes(ch) && !seen.has(ch)) {
        seen.add(ch);
        out.push(ch);
      }
    }
    return out;
  }

  function detectSubQuestionLabels(stemText) {
    if (!stemText) return [];
    const rawText = String(stemText)
      .replace(/\r\n/g, '\n')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    const cleaned = rawText.replace(/```[\s\S]*?```/g, '');
    const lines = cleaned.split('\n');

    // 统计题目中独立选项组（A. / （A）等）的出现位置与数量，避免把带 ①② 或条件列表的单选题误判为多子题
    const optionALineIndices = [];
    lines.forEach((line, idx) => {
      if (/^\s*(?:[（(]?A[)）]|A[.、．])\s*\S/.test(line)) {
        optionALineIndices.push(idx);
      }
    });
    const optionACount = optionALineIndices.length;
    const firstOptALine = optionACount > 0 ? optionALineIndices[0] : -1;

    // 1. 优先识别行首独立数字小题号（如 "1. 关于..."、"2. 下列..."、"23. ..."、"24. ..."）
    const dotHits = [];
    const dotSeen = new Set();
    lines.forEach((line, idx) => {
      const m = line.match(/^\s*(\d{1,2})\s*[.、．]\s*(\S)/);
      if (m) {
        const num = Number(m[1]);
        if (num >= 1 && num <= 60 && !dotSeen.has(num)) {
          dotSeen.add(num);
          dotHits.push({ label: `${num}.`, lineIdx: idx });
        }
      }
    });
    if (dotHits.length >= 2) {
      // 若整道题只有一组 A/B/C/D 选项且所有数字项都在选项 A 之前，通常是单选题的条件列举，不视为多子题
      const allBeforeOnlyChoice = optionACount === 1 && dotHits.every(h => h.lineIdx < firstOptALine);
      if (!allBeforeOnlyChoice) {
        return dotHits.map(h => h.label);
      }
    }

    // 2. 识别括号小题号（如 "(1)"、"（1）"），忽略选项行内部出现的括号编号；
    //    若某个括号小题内部还包含多个 ①②③ 填空位（且该小题本身不是选择题），自动展开为 "(2) ①"、"(2) ②"、"(2) ③"
    const nonOptionLines = lines
      .map((line, idx) => ({ line, idx }))
      .filter(({ line }) => !/^\s*(?:[（(]?[A-D][)）]|[A-D][.、．])\s*/.test(line));
    const parenHits = [];
    const parenSeen = new Set();
    const parenRe = /[（(](\d{1,2})[)）]/g;
    for (const { line, idx } of nonOptionLines) {
      let pm;
      parenRe.lastIndex = 0;
      while ((pm = parenRe.exec(line)) !== null) {
        const num = Number(pm[1]);
        if (num >= 1 && num <= 20 && !parenSeen.has(num)) {
          parenSeen.add(num);
          parenHits.push({ num, label: `(${num})`, lineIdx: idx });
        }
      }
    }
    if (parenHits.length >= 2 && parenSeen.has(1) && parenSeen.has(2)) {
      const allBeforeOnlyChoice = optionACount === 1 && parenHits.every(h => h.lineIdx < firstOptALine);
      if (!allBeforeOnlyChoice) {
        // 在保留代码块的 rawText 中按 (1)、(2)... 切分段，检查各小题内是否有 ①②③ 填空位
        const segMatches = [];
        const rawSegRe = /(?:^|\n)[ \t]*[（(](\d{1,2})[)）]/g;
        let sm;
        while ((sm = rawSegRe.exec(rawText)) !== null) {
          segMatches.push({ num: Number(sm[1]), pos: sm.index });
        }
        if (segMatches.length >= 2) {
          const expanded = [];
          const usedNums = new Set();
          for (let i = 0; i < segMatches.length; i++) {
            const cur = segMatches[i];
            if (usedNums.has(cur.num)) continue;
            usedNums.add(cur.num);
            const end = i + 1 < segMatches.length ? segMatches[i + 1].pos : rawText.length;
            const segText = rawText.slice(cur.pos, end);
            const segNoCode = segText.replace(/```[\s\S]*?```/g, '');
            const segHasChoice = /(?:^|\n)[ \t]*(?:[（(]?A[)）]|A[.、．])\s*\S/.test(segNoCode);
            // 情况1：段内出现多行以带圈数字开头的独立小问（如 ①请在... ②请在... ③由图b可知...），即便某小问含选项也展开
            const lineStartCircles = [];
            const lineStartSeen = new Set();
            segNoCode.split('\n').forEach(ln => {
              const cm = ln.match(/^\s*([①②③④⑤⑥⑦⑧⑨⑩])\s*\S/);
              if (cm && !lineStartSeen.has(cm[1])) {
                lineStartSeen.add(cm[1]);
                lineStartCircles.push(cm[1]);
              }
            });
            // 情况2：段内不含 A/B/C/D 选项，但正文/代码块含多个带圈填空位（如 ___①___ ___②___ ___③___）
            const segCircles = lineStartCircles.length >= 2
              ? lineStartCircles
              : (segHasChoice ? [] : extractCircledLabels(segText));
            if (segCircles.length >= 2) {
              segCircles.forEach(c => expanded.push(`(${cur.num}) ${c}`));
            } else {
              expanded.push(`(${cur.num})`);
            }
          }
          if (expanded.length >= 2) return expanded;
        }
        return parenHits.map(h => h.label);
      }
    }

    // 3. 识别带圈数字小题/填空位（如 "①"、"②"、"③"，包含 Python 代码块内的填空位！）：
    //    仅在无 A/B/C/D 选择项的填空/综合题中自动启用；带选项的题目（如程序填空单选/组合单选）保持单题答案
    if (optionACount === 0) {
      const circleLabels = extractCircledLabels(rawText);
      if (circleLabels.length >= 2) return circleLabels;
    }

    return [];
  }

  function parseSubAnswersText(answerStr) {
    const raw = String(answerStr || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return null;

    // 情况 A：按行拆分（如 "1. A\n2. C"、"(1) 8\n(2) ① x"、"① x\n② y\n③ z"）
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const linePrefixRe = /^([（(]\d{1,2}[)）]\s*[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}\s*[.、．]|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩])\s*(.*)$/;
    const parsedLines = [];
    let allMatched = lines.length >= 2;
    for (const line of lines) {
      const m = line.match(linePrefixRe);
      if (m) {
        parsedLines.push({
          label: m[1].replace(/^（(\d+)）/, '($1)').replace(/\s+/g, ' ').replace(/^(\d+)\s+([.、．])$/, '$1$2').trim(),
          value: (m[2] || '').trim()
        });
      } else {
        allMatched = false;
        break;
      }
    }
    if (allMatched && parsedLines.length >= 2) return parsedLines;

    // 情况 B：单行紧凑格式（如 "1. A  2. C" 或 "(1) A (2) B" 或 "① 8 ② 闭环"）
    if (lines.length === 1) {
      const tokenRe = /(?:^|\s)([（(]\d{1,2}[)）]\s*[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、．]|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩])\s*/g;
      const hits = [];
      let m;
      while ((m = tokenRe.exec(raw)) !== null) {
        hits.push({
          label: m[1].replace(/^（(\d+)）/, '($1)').replace(/\s+/g, ' ').trim(),
          start: m.index,
          contentStart: tokenRe.lastIndex
        });
      }
      if (hits.length >= 2) {
        return hits.map((h, idx) => {
          const end = idx + 1 < hits.length ? hits[idx + 1].start : raw.length;
          return { label: h.label, value: raw.slice(h.contentStart, end).trim() };
        });
      }
    }
    return null;
  }

  function inferSubLabelStyle(labels) {
    const first = String((labels && labels[0]) || '');
    if (CIRCLED_NUMS.includes(first)) return 'circle';
    if (/^[（(]\d+[)）]/.test(first)) return 'paren';
    return 'dot';
  }

  function formatSubLabelByStyle(idx, style, startNum = 1) {
    const n = startNum + idx;
    if (style === 'circle') return CIRCLED_NUMS[n - 1] || `(${n})`;
    if (style === 'paren') return `(${n})`;
    return `${n}.`;
  }

  function nextSubLabel(rows, style) {
    if (!rows.length) return formatSubLabelByStyle(0, style, 1);
    const last = String(rows[rows.length - 1].label || '').trim();
    const comboMatch = last.match(/^([（(]\d+[)）])\s*([①②③④⑤⑥⑦⑧⑨⑩])$/);
    if (comboMatch) {
      const ci = CIRCLED_NUMS.indexOf(comboMatch[2]);
      if (ci >= 0 && CIRCLED_NUMS[ci + 1]) return `${comboMatch[1]} ${CIRCLED_NUMS[ci + 1]}`;
    }
    const cIdx = CIRCLED_NUMS.indexOf(last);
    if (cIdx >= 0) return CIRCLED_NUMS[cIdx + 1] || `(${cIdx + 2})`;
    const pMatch = last.match(/^[（(](\d+)[)）]$/);
    if (pMatch) return `(${Number(pMatch[1]) + 1})`;
    const dMatch = last.match(/^(\d+)[.、．]?$/);
    if (dMatch) return `${Number(dMatch[1]) + 1}.`;
    return formatSubLabelByStyle(rows.length, style, 1);
  }

  function serializeSubAnswers(rows) {
    return rows
      .filter(r => String(r.value || '').trim() !== '')
      .map(r => {
        const lbl = String(r.label || '').trim();
        const val = String(r.value || '').trim();
        return lbl ? `${lbl} ${val}` : val;
      })
      .join('\n');
  }

  const MULTI_SELECT_HINT_RE = /多选|多项选择|全选对|选不全|少选|不止一个/;

  function isMultiChoiceValue(val) {
    const clean = String(val || '').trim().toUpperCase();
    return /^[A-D]{2,4}$/.test(clean) && new Set(clean.split('')).size === clean.length;
  }

  function isOptSelectedInAnswer(ansVal, optVal, isMulti) {
    const trimmed = String(ansVal || '').trim();
    if (/^[A-D]$/.test(optVal)) {
      const upper = trimmed.toUpperCase();
      if (/^[A-D]{1,4}$/.test(upper) && (isMulti || upper.length > 1)) {
        return upper.includes(optVal);
      }
      return upper === optVal;
    }
    return trimmed === optVal;
  }

  function toggleMultiChoiceOption(curVal, letter) {
    const clean = String(curVal || '').trim().toUpperCase().replace(/[\s,，、]+/g, '');
    const set = new Set(/^[A-D]{1,4}$/.test(clean) ? clean.split('') : []);
    if (set.has(letter)) set.delete(letter);
    else set.add(letter);
    return ['A', 'B', 'C', 'D'].filter(ch => set.has(ch)).join('');
  }

  function isObjectiveAnswerValue(val) {
    const trimmed = String(val || '').trim();
    if (!trimmed) return false;
    if (trimmed === '正确' || trimmed === '错误') return true;
    return /^[A-D]{1,4}$/i.test(trimmed);
  }

  function detectSubRowTypesInStem(stemText) {
    const raw = String(stemText || '').replace(/\r\n/g, '\n');
    const noCode = raw.replace(/```[\s\S]*?```/g, '');
    const subMultiKeys = new Set();
    const subFillKeys = new Set();
    const wholeHasMulti = MULTI_SELECT_HINT_RE.test(noCode);

    const hasChoiceInSeg = (seg) =>
      /(?:^|\n)[ \t]*(?:[（(]?A[)）]|A[.、．])\s*\S/.test(seg)
      || /[（(]?\s*(?:单选|多选|多项选择|填字母)/.test(seg)
      || /A[.、．]\s*\S+[\s\S]{0,20}B[.、．]\s*\S+/.test(seg);

    const hasFillHintInSeg = (seg) =>
      /请在划线处|填入合适的代码|处应填入|请写出|分析产生|说明原因|简述|填写|填空|补全/.test(seg);

    // 1. 按 (1)/(2) 或行首 1./2. 切分各小题文本
    const segRe = /(?:^|\n)[ \t]*(?:[（(](\d{1,2})[)）]|(\d{1,2})\s*[.、．])/g;
    const hits = [];
    let m;
    while ((m = segRe.exec(noCode)) !== null) {
      const num = m[1] || m[2];
      hits.push({ key: String(Number(num)), pos: m.index });
    }
    for (let i = 0; i < hits.length; i++) {
      const end = i + 1 < hits.length ? hits[i + 1].pos : noCode.length;
      const seg = noCode.slice(hits[i].pos, end);
      const k = hits[i].key;
      if (MULTI_SELECT_HINT_RE.test(seg)) {
        subMultiKeys.add(k);
      }

      // 检查该小题内是否拆分为多个以带圈数字开头的子问（如 ①... ②... ③...）
      const cRe = /(?:^|\n)[ \t]*([①②③④⑤⑥⑦⑧⑨⑩])/g;
      const cHits = [];
      let cm;
      while ((cm = cRe.exec(seg)) !== null) {
        cHits.push({ ch: cm[1], pos: cm.index });
      }
      if (cHits.length >= 2) {
        for (let ci = 0; ci < cHits.length; ci++) {
          const cEnd = ci + 1 < cHits.length ? cHits[ci + 1].pos : seg.length;
          const cSeg = seg.slice(cHits[ci].pos, cEnd);
          const ck = `${k}${cHits[ci].ch}`;
          if (MULTI_SELECT_HINT_RE.test(cSeg)) subMultiKeys.add(ck);
          if (!hasChoiceInSeg(cSeg)) subFillKeys.add(ck);
        }
      } else if (!hasChoiceInSeg(seg)) {
        subFillKeys.add(k);
        // 若该小题内包含代码块填空（如 (2) ①、(2) ②、(2) ③），统一标为填空
        for (const ch of CIRCLED_NUMS) {
          subFillKeys.add(`${k}${ch}`);
        }
      } else if (hasFillHintInSeg(seg) && !hasChoiceInSeg(seg)) {
        subFillKeys.add(k);
      }
    }

    // 2. 纯带圈填空题（无括号/数字小题头，如独立程序填空 ① ② ③）
    if (hits.length === 0 && !hasChoiceInSeg(noCode)) {
      for (const ch of CIRCLED_NUMS) subFillKeys.add(ch);
    }

    return { subKeys: subMultiKeys, subFillKeys, wholeHasMulti };
  }

  function extractLabelNormKey(label) {
    return String(label || '').replace(/[.、．()（）\s]/g, '');
  }

  function extractLabelNumKey(label) {
    const m = String(label || '').match(/(\d{1,2})/);
    return m ? String(Number(m[1])) : '';
  }

  /**
   * 挂载可复用的「单题 / 多子题」参考答案编辑器，实时双向同步至底层 textarea（支持单选、多选与填空模式）
   */
  function mountSubAnswerEditor({ hostEl, textareaEl, getStemText, getQuestionType, onChange, quickOptsBarEl }) {
    if (!hostEl || !textareaEl) return null;

    const initialStem = getStemText ? getStemText() : '';
    const initialStemLabels = detectSubQuestionLabels(initialStem);
    const initialRowHints = detectSubRowTypesInStem(initialStem);
    const initialParsed = parseSubAnswersText(textareaEl.value);

    const shouldRowBeFill = (lbl, val, rowHints) => {
      const trimmed = String(val || '').trim();
      if (trimmed && !isObjectiveAnswerValue(trimmed)) return true;
      if (trimmed && isObjectiveAnswerValue(trimmed)) return false;
      const nk = extractLabelNormKey(lbl);
      const numK = extractLabelNumKey(lbl);
      if (!rowHints || !rowHints.subFillKeys) return false;
      return rowHints.subFillKeys.has(nk) || (!/[①-⑩]/.test(nk) && rowHints.subFillKeys.has(numK));
    };

    const shouldRowBeMulti = (lbl, val, rowHints) => {
      if (isMultiChoiceValue(val)) return true;
      if (shouldRowBeFill(lbl, val, rowHints)) return false;
      const nk = extractLabelNormKey(lbl);
      const numK = extractLabelNumKey(lbl);
      return Boolean(rowHints && rowHints.subKeys && (rowHints.subKeys.has(nk) || (!/[①-⑩]/.test(nk) && rowHints.subKeys.has(numK))));
    };

    let mode = 'single'; // 'single' | 'multi'
    let labelStyle = 'dot'; // 'dot' | 'paren' | 'circle'
    let singleMultiSelect = isMultiChoiceValue(textareaEl.value)
      || (getQuestionType && getQuestionType() === '多选题')
      || initialRowHints.wholeHasMulti;
    let rows = [];

    if (initialParsed && initialParsed.length >= 2) {
      mode = 'multi';
      rows = initialParsed.map(r => ({
        ...r,
        fillBlank: shouldRowBeFill(r.label, r.value, initialRowHints),
        multiSelect: shouldRowBeMulti(r.label, r.value, initialRowHints)
      }));
      labelStyle = inferSubLabelStyle(rows.map(r => r.label));
      // 若题干里检测到更多小题号，补齐尚未录入的子题行
      if (initialStemLabels.length > rows.length) {
        const existingLbls = new Set(rows.map(r => extractLabelNormKey(r.label)));
        for (const lbl of initialStemLabels) {
          const key = extractLabelNormKey(lbl);
          if (!existingLbls.has(key)) {
            existingLbls.add(key);
            rows.push({
              label: lbl,
              value: '',
              fillBlank: shouldRowBeFill(lbl, '', initialRowHints),
              multiSelect: shouldRowBeMulti(lbl, '', initialRowHints)
            });
          }
        }
      }
    } else if (initialStemLabels.length >= 2) {
      mode = 'multi';
      labelStyle = inferSubLabelStyle(initialStemLabels);
      const firstVal = textareaEl.value.trim();
      rows = initialStemLabels.map((lbl, idx) => {
        const v = idx === 0 ? firstVal : '';
        return {
          label: lbl,
          value: v,
          fillBlank: shouldRowBeFill(lbl, v, initialRowHints),
          multiSelect: shouldRowBeMulti(lbl, v, initialRowHints)
        };
      });
    }

    function syncToTextarea() {
      if (mode === 'multi') {
        textareaEl.value = serializeSubAnswers(rows);
      }
      if (onChange) onChange(textareaEl.value);
    }

    function switchToMulti(withExtraRow = false) {
      const stemNow = getStemText ? getStemText() : '';
      const parsed = parseSubAnswersText(textareaEl.value);
      const stemLabels = detectSubQuestionLabels(stemNow);
      const rowHints = detectSubRowTypesInStem(stemNow);
      if (parsed && parsed.length >= 2) {
        rows = parsed.map(r => ({
          ...r,
          fillBlank: shouldRowBeFill(r.label, r.value, rowHints),
          multiSelect: shouldRowBeMulti(r.label, r.value, rowHints)
        }));
        labelStyle = inferSubLabelStyle(rows.map(r => r.label));
      } else if (stemLabels.length >= 2) {
        labelStyle = inferSubLabelStyle(stemLabels);
        const cur = textareaEl.value.trim();
        rows = stemLabels.map((lbl, idx) => {
          const v = idx === 0 ? cur : '';
          return {
            label: lbl,
            value: v,
            fillBlank: shouldRowBeFill(lbl, v, rowHints),
            multiSelect: shouldRowBeMulti(lbl, v, rowHints)
          };
        });
      } else if (!rows.length) {
        const cur = textareaEl.value.trim();
        rows = [
          { label: formatSubLabelByStyle(0, labelStyle, 1), value: cur, fillBlank: Boolean(cur && !isObjectiveAnswerValue(cur)), multiSelect: isMultiChoiceValue(cur) },
          { label: formatSubLabelByStyle(1, labelStyle, 1), value: '', fillBlank: false, multiSelect: false }
        ];
      }
      if (withExtraRow && rows.length >= 2 && rows.every(r => r.value.trim() !== '')) {
        rows.push({ label: nextSubLabel(rows, labelStyle), value: '', fillBlank: false, multiSelect: false });
      }
      mode = 'multi';
      syncToTextarea();
      render();
      const focusIdx = rows.findIndex(r => !r.value.trim());
      const targetInput = hostEl.querySelector(`.zt-subans-val[data-idx="${focusIdx >= 0 ? focusIdx : rows.length - 1}"]`);
      if (targetInput) targetInput.focus();
    }

    function switchToSingle() {
      if (mode === 'multi') {
        textareaEl.value = serializeSubAnswers(rows);
      }
      mode = 'single';
      if (isMultiChoiceValue(textareaEl.value)) singleMultiSelect = true;
      render();
      if (onChange) onChange(textareaEl.value);
      textareaEl.focus();
    }

    function applyStyle(nextStyle) {
      labelStyle = nextStyle;
      let startNum = 1;
      if (rows.length) {
        const m = String(rows[0].label || '').match(/(\d+)/);
        if (m && nextStyle !== 'circle') startNum = Math.max(1, Number(m[1]));
      }
      rows = rows.map((r, idx) => ({
        ...r,
        label: formatSubLabelByStyle(idx, labelStyle, startNum)
      }));
      syncToTextarea();
      render();
    }

    function detectFromStemNow() {
      const stemNow = getStemText ? getStemText() : '';
      const stemLabels = detectSubQuestionLabels(stemNow);
      const rowHints = detectSubRowTypesInStem(stemNow);
      if (stemLabels.length < 2) {
        toastFn('未在题干中识别到 2 个及以上小题号，可点击「+ 添加子题」手动增加');
        return;
      }
      labelStyle = inferSubLabelStyle(stemLabels);
      const prevByKey = new Map(rows.map(r => [extractLabelNormKey(r.label), r.value]));
      const prevVals = rows.map(r => r.value);
      rows = stemLabels.map((lbl, idx) => {
        const k = extractLabelNormKey(lbl);
        const v = prevByKey.has(k) ? prevByKey.get(k) : (prevVals[idx] || '');
        return {
          label: lbl,
          value: v,
          fillBlank: shouldRowBeFill(lbl, v, rowHints),
          multiSelect: shouldRowBeMulti(lbl, v, rowHints)
        };
      });
      mode = 'multi';
      syncToTextarea();
      render();
      toastFn(`✓ 已从题干识别出 ${stemLabels.length} 个子题（${stemLabels.join(' ')}）`);
    }

    function render() {
      textareaEl.style.display = mode === 'multi' ? 'none' : '';
      if (quickOptsBarEl) {
        quickOptsBarEl.style.display = mode === 'multi' ? 'none' : 'flex';
      }

      if (mode === 'single') {
        const curVal = textareaEl.value.trim();
        hostEl.innerHTML = `
          <div class="zt-subans-head">
            <div class="zt-subans-mode-pills">
              <button type="button" class="zt-subans-mode-btn active" data-sa-mode="single">单题答案</button>
              <button type="button" class="zt-subans-mode-btn" data-sa-mode="multi">多子题答案</button>
            </div>
            <div class="zt-subans-tools">
              <button type="button" class="btn" data-sa-add-from-single style="padding:3px 10px;font-size:12px;">+ 添加子题答案</button>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
            <span style="font-size:12px;font-weight:700;color:var(--text-secondary);">客观题快填：</span>
            ${['A', 'B', 'C', 'D', '正确', '错误'].map(opt => `<button type="button" class="zt-subans-qbtn ${isOptSelectedInAnswer(curVal, opt, singleMultiSelect) ? 'active' : ''}" data-sa-single-opt="${opt}" style="height:28px;padding:0 11px;font-size:12.5px;">${opt}</button>`).join('')}
            <button type="button" class="zt-subans-multi-btn ${singleMultiSelect ? 'active' : ''}" data-sa-single-multi style="height:28px;padding:0 9px;font-size:12px;" title="开启后可同时点选多个字母（如 AC、ABD）">${singleMultiSelect ? '✓ 多选模式' : '多选'}</button>
          </div>
        `;
      } else {
        hostEl.innerHTML = `
          <div class="zt-subans-head">
            <div class="zt-subans-mode-pills">
              <button type="button" class="zt-subans-mode-btn" data-sa-mode="single">单题答案</button>
              <button type="button" class="zt-subans-mode-btn active" data-sa-mode="multi">多子题答案（${rows.length} 小题）</button>
            </div>
            <div class="zt-subans-tools">
              <span style="font-size:11.5px;color:var(--text-muted);">编号：</span>
              <button type="button" class="zt-subans-style-btn ${labelStyle === 'dot' ? 'active' : ''}" data-sa-style="dot">1. 2.</button>
              <button type="button" class="zt-subans-style-btn ${labelStyle === 'paren' ? 'active' : ''}" data-sa-style="paren">(1) (2)</button>
              <button type="button" class="zt-subans-style-btn ${labelStyle === 'circle' ? 'active' : ''}" data-sa-style="circle">① ②</button>
              <button type="button" class="btn" data-sa-detect style="padding:3px 9px;font-size:12px;" title="根据题干自动识别 1. 2. / (1) (2) / ① ② 小题号">识别小题</button>
              <button type="button" class="btn btn-zt" data-sa-add style="padding:3px 10px;font-size:12px;">+ 添加子题</button>
            </div>
          </div>
          <div class="zt-subans-list">
            ${rows.map((r, idx) => `
              <div class="zt-subans-row ${r.fillBlank ? 'is-fill' : ''}" data-sa-row="${idx}">
                <input type="text" class="zt-subans-label" data-idx="${idx}" value="${esc(r.label)}" title="小题编号，可手动修改" />
                <input type="text" class="zt-subans-val" data-idx="${idx}" value="${esc(r.value)}" placeholder="${r.fillBlank ? `填空/简答：直接输入完整文字或代码答案（支持公式 $...$）` : (r.multiSelect ? `多选题：点击右侧多个选项（如 AC）` : `输入第 ${idx + 1} 小题答案（如 A、8、闭环 或 $x^2$）`)}" />
                <div class="zt-subans-quick">
                  ${r.fillBlank ? '' : `
                    ${[
                      { label: 'A', val: 'A' },
                      { label: 'B', val: 'B' },
                      { label: 'C', val: 'C' },
                      { label: 'D', val: 'D' },
                      { label: '对', val: '正确' },
                      { label: '错', val: '错误' }
                    ].map(opt => `<button type="button" class="zt-subans-qbtn ${isOptSelectedInAnswer(r.value, opt.val, r.multiSelect) ? 'active' : ''}" data-idx="${idx}" data-val="${opt.val}">${opt.label}</button>`).join('')}
                    <button type="button" class="zt-subans-multi-btn ${r.multiSelect ? 'active' : ''}" data-sa-row-multi="${idx}" title="切换该小题为多选（开启后点选 A/B/C/D 将累加，如 AC）">多选</button>
                  `}
                  <button type="button" class="zt-subans-fill-btn ${r.fillBlank ? 'active' : ''}" data-sa-row-fill="${idx}" title="${r.fillBlank ? '当前为填空题模式（全宽输入）；点击切回选择题按钮' : '切换为填空题模式（隐藏选项按钮，加宽代码/文字输入框）'}">${r.fillBlank ? '✓ 填空' : '填空'}</button>
                </div>
                <button type="button" class="zt-subans-del" data-sa-del="${idx}" title="删除该小题" ${rows.length <= 1 ? 'disabled' : ''}>×</button>
              </div>
            `).join('')}
            <div class="zt-subans-foot">
              <span style="font-size:11.5px;color:var(--text-muted);">支持按小题切换「单选 / 多选 / 填空」；填空模式自动展开宽输入框方便输入代码与文字。</span>
              <button type="button" class="btn" data-sa-add-bottom style="padding:3px 10px;font-size:12px;">+ 再加一个子题</button>
            </div>
          </div>
        `;
      }

      // 绑定事件
      hostEl.querySelector('[data-sa-mode="single"]')?.addEventListener('click', () => {
        if (mode !== 'single') switchToSingle();
      });
      hostEl.querySelector('[data-sa-mode="multi"]')?.addEventListener('click', () => {
        if (mode !== 'multi') switchToMulti(false);
      });
      hostEl.querySelector('[data-sa-add-from-single]')?.addEventListener('click', () => switchToMulti(true));

      if (mode === 'single') {
        const refreshSingleOptHighlight = () => {
          const cur = textareaEl.value.trim();
          hostEl.querySelectorAll('[data-sa-single-opt]').forEach(b => {
            b.classList.toggle('active', isOptSelectedInAnswer(cur, b.dataset.saSingleOpt, singleMultiSelect));
          });
        };
        hostEl.querySelector('[data-sa-single-multi]')?.addEventListener('click', () => {
          singleMultiSelect = !singleMultiSelect;
          render();
        });
        hostEl.querySelectorAll('[data-sa-single-opt]').forEach(btn => {
          btn.addEventListener('click', () => {
            const optVal = btn.dataset.saSingleOpt;
            if (singleMultiSelect && /^[A-D]$/.test(optVal)) {
              textareaEl.value = toggleMultiChoiceOption(textareaEl.value, optVal);
            } else {
              textareaEl.value = optVal;
            }
            refreshSingleOptHighlight();
            if (onChange) onChange(textareaEl.value);
            textareaEl.focus();
          });
        });
        if (!textareaEl._saSingleHighlightBound) {
          textareaEl._saSingleHighlightBound = true;
          textareaEl.addEventListener('input', () => {
            if (mode === 'single') {
              if (isMultiChoiceValue(textareaEl.value) && !singleMultiSelect) {
                singleMultiSelect = true;
                render();
                return;
              }
              refreshSingleOptHighlight();
            }
          });
        }
      }

      if (mode === 'multi') {
        const addRow = () => {
          rows.push({ label: nextSubLabel(rows, labelStyle), value: '', fillBlank: false, multiSelect: false });
          syncToTextarea();
          render();
          const lastIn = hostEl.querySelector(`.zt-subans-val[data-idx="${rows.length - 1}"]`);
          if (lastIn) lastIn.focus();
        };

        hostEl.querySelector('[data-sa-add]')?.addEventListener('click', addRow);
        hostEl.querySelector('[data-sa-add-bottom]')?.addEventListener('click', addRow);
        hostEl.querySelector('[data-sa-detect]')?.addEventListener('click', detectFromStemNow);

        hostEl.querySelectorAll('[data-sa-style]').forEach(btn => {
          btn.addEventListener('click', () => applyStyle(btn.dataset.saStyle));
        });

        hostEl.querySelectorAll('[data-sa-row-multi]').forEach(btn => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.saRowMulti);
            if (!rows[idx]) return;
            rows[idx].fillBlank = false;
            rows[idx].multiSelect = !rows[idx].multiSelect;
            render();
          });
        });

        hostEl.querySelectorAll('[data-sa-row-fill]').forEach(btn => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.saRowFill);
            if (!rows[idx]) return;
            rows[idx].fillBlank = !rows[idx].fillBlank;
            if (rows[idx].fillBlank) rows[idx].multiSelect = false;
            render();
            const valIn = hostEl.querySelector(`.zt-subans-val[data-idx="${idx}"]`);
            if (valIn) valIn.focus();
          });
        });

        hostEl.querySelectorAll('.zt-subans-label').forEach(inp => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.idx);
            if (rows[idx]) {
              rows[idx].label = inp.value;
              syncToTextarea();
            }
          });
        });

        hostEl.querySelectorAll('.zt-subans-val').forEach(inp => {
          inp.addEventListener('input', () => {
            const idx = Number(inp.dataset.idx);
            if (!rows[idx]) return;
            rows[idx].value = inp.value;
            if (isMultiChoiceValue(inp.value) && !rows[idx].multiSelect) {
              rows[idx].multiSelect = true;
              const mBtn = inp.closest('.zt-subans-row')?.querySelector('[data-sa-row-multi]');
              if (mBtn) mBtn.classList.add('active');
            }
            const rowEl = inp.closest('.zt-subans-row');
            rowEl?.querySelectorAll('.zt-subans-qbtn').forEach(qb => {
              qb.classList.toggle('active', isOptSelectedInAnswer(inp.value, qb.dataset.val, rows[idx].multiSelect));
            });
            syncToTextarea();
          });
          inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const idx = Number(inp.dataset.idx);
              const nextIn = hostEl.querySelector(`.zt-subans-val[data-idx="${idx + 1}"]`);
              if (nextIn) {
                nextIn.focus();
                nextIn.select();
              } else {
                addRow();
              }
            }
          });
        });

        hostEl.querySelectorAll('.zt-subans-qbtn').forEach(btn => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.idx);
            const val = btn.dataset.val;
            if (!rows[idx]) return;
            const isMulti = Boolean(rows[idx].multiSelect);
            if (isMulti && /^[A-D]$/.test(val)) {
              rows[idx].value = toggleMultiChoiceOption(rows[idx].value, val);
            } else {
              rows[idx].value = val;
            }
            const rowEl = btn.closest('.zt-subans-row');
            const valInput = rowEl?.querySelector('.zt-subans-val');
            if (valInput) valInput.value = rows[idx].value;
            rowEl?.querySelectorAll('.zt-subans-qbtn').forEach(qb => {
              qb.classList.toggle('active', isOptSelectedInAnswer(rows[idx].value, qb.dataset.val, isMulti));
            });
            syncToTextarea();
            // 单选点完自动跳到下一未填小题；多选留在当前行方便继续勾选其他选项
            if (!isMulti || !/^[A-D]$/.test(val)) {
              const nextEmptyIdx = rows.findIndex((r, i) => i > idx && !r.value.trim());
              const nextEl = hostEl.querySelector(`.zt-subans-val[data-idx="${nextEmptyIdx >= 0 ? nextEmptyIdx : idx + 1}"]`);
              if (nextEl) nextEl.focus();
            }
          });
        });

        hostEl.querySelectorAll('[data-sa-del]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (rows.length <= 1) return;
            const idx = Number(btn.dataset.saDel);
            rows.splice(idx, 1);
            syncToTextarea();
            render();
          });
        });
      }
    }

    render();
    if (mode === 'multi') syncToTextarea();

    return {
      sync: syncToTextarea,
      getMode: () => mode
    };
  }

  /** 录入/导入参考答案弹窗：支持【截图粘贴/上传 + AI 提取】与【手动输入答案与解析（含多子题模式）】双模式 */
  function openImportAnswerModal(question, opts = {}) {
    const modalRoot = document.getElementById('modal-root');
    modalRoot.classList.remove('hidden');
    let imgDataUrl = question.answer_image || '';
    let activeMode = opts.initialMode === 'img' ? 'img' : 'manual'; // 默认打开手动输入或截图，均可一键切换
    let manualAns = question.answer || '';
    let manualAna = question.analysis || '';

    modalRoot.innerHTML = `
      <div class="modal-card" style="max-width:780px;">
        <div class="modal-header">
          <div>
            <h3 style="font-size:16.5px;font-weight:900;">录入 / 导入参考答案（题目 #${question.id}）</h3>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">支持单题或多子题逐一录入答案与解析，也可粘贴/上传答案截图由 AI 自动提取</div>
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
          <div class="zt-form-grid" style="margin-bottom:12px;">
            <div class="zt-field full">
              <label>参考答案 *（支持多子题逐一录入、Markdown 代码块与 LaTeX 公式 $...$）</label>
              <div id="ans-sub-editor-host"></div>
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
    switchMode(activeMode);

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
      const ansPrefix = a.includes('\n') ? '<strong>参考答案：</strong>\n' : '<strong>参考答案：</strong>';
      manualPreview.innerHTML =
        (a ? `${ansPrefix}${renderMathHtml(a)}` : '') +
        (a && b ? '<hr style="border:none;border-top:1px dashed #a7f3d0;margin:8px 0;"/>' : '') +
        (b ? `<strong>解析：</strong>\n${renderMathHtml(b)}` : '');
    }

    const subAnsEditor = mountSubAnswerEditor({
      hostEl: document.getElementById('ans-sub-editor-host'),
      textareaEl: manualInput,
      getStemText: () => question.text || '',
      getQuestionType: () => question.question_type || '',
      onChange: updateManualPreview
    });

    updateManualPreview();
    manualInput.addEventListener('input', updateManualPreview);
    manualAnaInput.addEventListener('input', updateManualPreview);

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
        if (typeof opts.onSaved === 'function') opts.onSaved();
        else renderShell();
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
        if (typeof opts.onSaved === 'function') opts.onSaved();
        else renderShell();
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
        if (typeof opts.onSaved === 'function') opts.onSaved();
        else renderShell();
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
            <canvas id="fe-canvas" class="zt-fe-canvas mode-rect" style="display:block;touch-action:none;"></canvas>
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
      // 框选擦除实时虚线预览框与彩色辅助十字线
      if (mode === 'rect' && hoverPt) {
        const hx = hoverPt.x * imgW;
        const hy = hoverPt.y * imgH;
        ctx.save();
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
        ctx.lineWidth = Math.max(1, 1.2 / zoom);
        ctx.setLineDash([Math.max(4, 5 / zoom), Math.max(3, 4 / zoom)]);
        ctx.beginPath();
        ctx.moveTo(hx, 0); ctx.lineTo(hx, imgH);
        ctx.moveTo(0, hy); ctx.lineTo(imgW, hy);
        ctx.stroke();
        ctx.restore();
      }
      if (mode === 'rect' && curRect && curRect.w > 0 && curRect.h > 0) {
        ctx.save();
        ctx.fillStyle = 'rgba(249, 115, 22, 0.16)';
        ctx.fillRect(curRect.x * imgW, curRect.y * imgH, curRect.w * imgW, curRect.h * imgH);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = Math.max(1.6, 2.2 / zoom);
        ctx.setLineDash([Math.max(4, 6 / zoom), Math.max(3, 4 / zoom)]);
        ctx.strokeRect(curRect.x * imgW, curRect.y * imgH, curRect.w * imgW, curRect.h * imgH);
        ctx.restore();
      }
      // 画笔模式高对比彩色悬浮光标（白底醒目）
      if (mode === 'brush' && hoverPt) {
        const cx = hoverPt.x * imgW;
        const cy = hoverPt.y * imgH;
        const radius = Math.max(2, (brushPx / 2) / zoom);
        const crossArm = Math.max(3, 5 / zoom);
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(249, 115, 22, 0.24)';
        ctx.fill();
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = Math.max(1.5, 2 / zoom);
        ctx.stroke();
        // 中心蓝色十字定位点
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = Math.max(1.2, 1.6 / zoom);
        ctx.beginPath();
        ctx.moveTo(cx - crossArm, cy); ctx.lineTo(cx + crossArm, cy);
        ctx.moveTo(cx, cy - crossArm); ctx.lineTo(cx, cy + crossArm);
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
        redraw();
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
        redraw();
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
      canvas.classList.toggle('mode-rect', mode === 'rect');
      canvas.classList.toggle('mode-brush', mode === 'brush');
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
  let detailOpenSeq = 0;

  /** 独立全屏题目详情与编辑页面：左栏完整预览与原图对照，右栏一站式编辑（含多子题答案、配图调整、AI 辅助与上下题切换） */
  async function openQuestionDetailPage(questionOrId, draftOverride = null) {
    const seq = ++detailOpenSeq;
    const targetId = typeof questionOrId === 'object' ? questionOrId.id : Number(questionOrId);
    let baseQ = null;
    try {
      baseQ = await ensureQuestionFull(questionOrId);
    } catch (_) {
      baseQ = zt.questions.find(x => x.id === targetId)
        || zt.allQuestions.find(x => x.id === targetId)
        || (typeof questionOrId === 'object' ? questionOrId : null);
    }
    if (seq !== detailOpenSeq) return;
    const listIdx = zt.questions.findIndex(x => x.id === targetId);
    if (!baseQ) {
      toastFn('未找到该题目');
      return;
    }

    const q = draftOverride ? { ...baseQ, ...draftOverride } : { ...baseQ };
    const prevQ = listIdx > 0 ? zt.questions[listIdx - 1] : null;
    const nextQ = (listIdx >= 0 && listIdx + 1 < zt.questions.length) ? zt.questions[listIdx + 1] : null;
    const isSel = zt.selectedIds.includes(q.id);
    let isDirty = Boolean(draftOverride);

    const existingOverlay = document.getElementById('zt-detail-page-overlay');
    const savedScrollY = existingOverlay && existingOverlay.dataset.savedScrollY !== undefined
      ? Number(existingOverlay.dataset.savedScrollY)
      : window.scrollY;
    if (existingOverlay) {
      if (typeof existingOverlay._cleanup === 'function') existingOverlay._cleanup();
      existingOverlay.remove();
    }

    const overlay = document.createElement('div');
    overlay.id = 'zt-detail-page-overlay';
    overlay.className = 'zt-detail-page';
    overlay.dataset.savedScrollY = String(savedScrollY);
    document.body.style.overflow = 'hidden';

    overlay.innerHTML = `
      <header class="zt-detail-topbar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;">
          <button type="button" class="btn" id="dp-back" style="padding:6px 13px;font-weight:800;">← 返回题库</button>
          <span style="font-size:17px;font-weight:900;color:var(--text-primary);">题目 #${q.id}</span>
          ${q.paper_title ? `<span style="font-size:12.5px;color:var(--text-muted);max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(q.paper_title)}">出处：${esc(q.paper_title)}</span>` : ''}
          ${q.analysis_done ? `<span class="badge zt-badge-analyzed">✓ 已解析</span>` : ''}
          <span id="dp-answered-tag" class="badge zt-badge-answered" style="${((q.answer || '').trim() || (q.answer_image || '').trim()) ? '' : 'display:none;'}">✓ 已录答案</span>
          <span id="dp-dirty-tag" class="zt-detail-dirty-tag" style="${isDirty ? '' : 'display:none;'}">未保存修改</span>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;cursor:pointer;margin-left:4px;padding:4px 10px;border-radius:8px;background:#f8fafc;border:1px solid var(--border-subtle);">
            <input type="checkbox" id="dp-basket-chk" ${isSel ? 'checked' : ''} /> 加入组卷篮
          </label>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${listIdx >= 0 ? `
            <span style="font-size:12px;color:var(--text-muted);margin-right:2px;">第 ${listIdx + 1} / ${zt.questions.length} 题</span>
            <button type="button" class="btn" id="dp-prev" style="padding:6px 11px;font-size:12.5px;" ${prevQ ? '' : 'disabled'}>← 上一题</button>
            <button type="button" class="btn" id="dp-next" style="padding:6px 11px;font-size:12.5px;" ${nextQ ? '' : 'disabled'}>下一题 →</button>
          ` : ''}
          <button type="button" class="btn btn-zt" id="dp-save" style="padding:7px 18px;font-size:13px;font-weight:800;">✓ 保存修改 (Ctrl+S)</button>
        </div>
      </header>

      <div class="zt-detail-ai-bar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          ${q.image ? `<button type="button" class="btn" id="dp-ai-rec" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 识题</button>` : ''}
          <button type="button" class="btn" id="dp-paper-fig" style="padding:5px 11px;font-size:12px;">📄 从原卷补截配图</button>
          <button type="button" class="btn" id="dp-import-ans-img" style="padding:5px 11px;font-size:12px;">📷 录入 / 导入答案</button>
          ${q.answer_image ? `<button type="button" class="btn" id="dp-ai-rec-ans" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} 重新提取答案解析</button>` : ''}
          <button type="button" class="btn" id="dp-ai-gen-ans" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 生成答案</button>
          <button type="button" class="btn" id="dp-ai-kp" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 推荐知识点</button>
          <button type="button" class="btn" id="dp-ai-ana" style="padding:5px 11px;font-size:12px;">${iconMarkup('sparkles')} AI 题目理解</button>
          <button type="button" class="btn btn-danger-soft" id="dp-del" style="padding:5px 11px;font-size:12px;">删除本题</button>
        </div>
      </div>

      <main class="zt-detail-main">
        <!-- 左栏：完整实时预览与原图对照 -->
        <section class="zt-detail-pane">
          <div class="zt-detail-pane-title">
            <span>题目完整预览（KaTeX 公式 & 内嵌配图）</span>
            <span style="font-size:11.5px;font-weight:600;color:var(--text-muted);">点击配图/原图可全屏放大</span>
          </div>
          <div id="dp-preview-stem" class="zt-detail-preview-box">${q.text ? renderMathHtml(q.text, { questionId: q.id }) : '<span style="color:#d97706;">（尚未录入或识别题干正文，请在右侧编辑或点击上方「AI 识题」）</span>'}</div>
          <div id="dp-preview-ans"></div>
          <div id="dp-preview-ana"></div>
          ${q.image ? `
            <details class="zt-orig-details" style="margin-top:14px;" ${!(q.text || '').trim() ? 'open' : ''}>
              <summary>查看题目原始整图（对照校对）</summary>
              <div class="zt-q-img-wrap" style="margin-top:8px;"><img src="${q.image}" alt="题目原图" style="cursor:zoom-in;" data-dp-zoom="题目 #${q.id} 原始整图" /></div>
            </details>
          ` : ''}
          ${q.answer_image ? `
            <details class="zt-orig-details" style="margin-top:10px;">
              <summary>查看参考答案原始截图</summary>
              <div class="zt-q-img-wrap" style="margin-top:8px;"><img src="${q.answer_image}" alt="答案截图" style="cursor:zoom-in;" data-dp-zoom="题目 #${q.id} 参考答案截图" /></div>
            </details>
          ` : ''}
        </section>

        <!-- 右栏：一站式完整编辑表单 -->
        <section class="zt-detail-pane">
          <div class="zt-detail-pane-title">
            <span>编辑与校对本题</span>
            <span style="font-size:11.5px;font-weight:600;color:var(--text-muted);">左侧实时预览排版效果</span>
          </div>
          <div class="zt-form-grid" style="margin-bottom:0;">
            <div class="zt-field">
              <label>学科</label>
              <select id="dp-subj">${(SUBJECTS.includes(q.subject) ? SUBJECTS : [q.subject, ...SUBJECTS]).map(s => `<option value="${esc(s)}" ${q.subject === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
            </div>
            <div class="zt-field">
              <label>题型</label>
              <select id="dp-type">${(QUESTION_TYPES.includes(q.question_type) ? QUESTION_TYPES : [q.question_type, ...QUESTION_TYPES]).map(t => `<option value="${esc(t)}" ${q.question_type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
            </div>
            <div class="zt-field">
              <label>难度（1-5）</label>
              <select id="dp-diff">${[1, 2, 3, 4, 5].map(d => `<option value="${d}" ${(q.difficulty || 3) === d ? 'selected' : ''}>${DIFF_LABELS[d]}</option>`).join('')}</select>
            </div>
            <div class="zt-field">
              <label>知识点标签（逗号分隔）</label>
              <input id="dp-kp" type="text" value="${esc((q.knowledge || []).join('，'))}" placeholder="例如：数据与信息，人工智能应用" />
            </div>
            <div class="zt-field full">
              <label>题干正文（支持 Markdown 代码块与 LaTeX 公式 $...$）</label>
              <textarea id="dp-text" rows="10" style="min-height:190px;line-height:1.65;">${esc(q.text)}</textarea>
            </div>
            <div class="zt-field full">
              <label>参考答案（支持单题或多子题逐一录入）</label>
              <div id="dp-sub-ans-host"></div>
              <textarea id="dp-ans" rows="3" placeholder="输入参考答案，或切换上方「多子题答案」逐小题录入...">${esc(q.answer)}</textarea>
            </div>
            <div class="zt-field full">
              <label>题目理解与解析（支持 Markdown 与 LaTeX）</label>
              <textarea id="dp-ana" rows="6" style="min-height:120px;line-height:1.65;" placeholder="输入解题思路、考点分析或评分细则...">${esc(q.analysis)}</textarea>
            </div>
          </div>
        </section>
      </main>
    `;

    document.body.appendChild(overlay);

    const subjEl = overlay.querySelector('#dp-subj');
    const typeEl = overlay.querySelector('#dp-type');
    const diffEl = overlay.querySelector('#dp-diff');
    const kpEl = overlay.querySelector('#dp-kp');
    const textEl = overlay.querySelector('#dp-text');
    const ansEl = overlay.querySelector('#dp-ans');
    const anaEl = overlay.querySelector('#dp-ana');
    const dirtyTagEl = overlay.querySelector('#dp-dirty-tag');
    const stemPreviewEl = overlay.querySelector('#dp-preview-stem');
    const ansPreviewEl = overlay.querySelector('#dp-preview-ans');
    const anaPreviewEl = overlay.querySelector('#dp-preview-ana');

    const markDirty = (flag = true) => {
      isDirty = flag;
      if (dirtyTagEl) dirtyTagEl.style.display = flag ? '' : 'none';
    };

    const snapshotDraft = (overrideText) => ({
      ...q,
      subject: subjEl.value,
      question_type: typeEl.value,
      difficulty: Number(diffEl.value),
      knowledge: kpEl.value.split(/[,，、;；]/).map(s => s.trim()).filter(Boolean),
      text: overrideText !== undefined ? overrideText : textEl.value,
      answer: ansEl.value,
      analysis: anaEl.value
    });

    function patchFigInText(srcText, figIdx, patch = {}) {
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

    function removeFigInText(srcText, figIdx) {
      let count = 0;
      const pattern = /!\[([^\]]*)\]\(bbox:[0-9.,\s]+(?:\|[a-zA-Z0-9_]+=[^|)]+)*\)|^(?:>\s*)?\[图示\]\s*$/gm;
      return String(srcText || '')
        .replace(pattern, (match) => (count++ === figIdx ? '' : match))
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    async function syncFigPatchToDb(figIdx, patch) {
      const nextArea = patchFigInText(textEl.value, figIdx, patch);
      textEl.value = nextArea;
      const nextSaved = patchFigInText(q.text, figIdx, patch);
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

    function bindStemPreviewEvents() {
      stemPreviewEl.querySelectorAll('.zt-fig-darken-btn').forEach(btn => {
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
          await syncFigPatchToDb(figIdx, { darken: lv });
        });
      });

      stemPreviewEl.querySelectorAll('.zt-fig-size-slider').forEach(slider => {
        const box = slider.closest('.zt-fig-box');
        const img = box && box.querySelector('.zt-fig-img');
        const valLbl = box && box.querySelector('.zt-fig-size-val');
        slider.addEventListener('input', () => {
          const pct = Number(slider.value);
          if (img) img.style.width = `${pct}%`;
          if (valLbl) valLbl.textContent = `${pct}%`;
        });
        slider.addEventListener('change', () => {
          syncFigPatchToDb(Number(slider.dataset.sizeIdx), { widthPct: Number(slider.value), hasWidth: true });
        });
      });

      stemPreviewEl.querySelectorAll('.zt-fig-size-preset').forEach(btn => {
        btn.addEventListener('click', () => {
          const pct = Number(btn.dataset.sizeVal);
          const box = btn.closest('.zt-fig-box');
          const img = box && box.querySelector('.zt-fig-img');
          const slider = box && box.querySelector('.zt-fig-size-slider');
          const valLbl = box && box.querySelector('.zt-fig-size-val');
          if (img) img.style.width = `${pct}%`;
          if (slider) slider.value = String(pct);
          if (valLbl) valLbl.textContent = `${pct}%`;
          syncFigPatchToDb(Number(btn.dataset.sizeIdx), { widthPct: pct, hasWidth: true });
        });
      });

      stemPreviewEl.querySelectorAll('.zt-fig-del-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const figIdx = Number(btn.dataset.delFigIdx);
          if (!confirm('确认删除这道题中的这张内嵌图示吗？（不会删除题目原图，可随时重新框选）')) return;
          textEl.value = removeFigInText(textEl.value, figIdx);
          refreshStemPreview();
          const nextSaved = removeFigInText(q.text, figIdx);
          q.text = nextSaved;
          try {
            await api(`/api/zhiti/questions/${q.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ text: nextSaved })
            });
            await refreshCoreData();
            toastFn('✓ 已删除该内嵌图示');
          } catch (err) {
            toastFn('删除图示失败：' + err.message);
          }
        });
      });

      const hideSubModal = () => {
        const mr = document.getElementById('modal-root');
        if (mr) mr.classList.add('hidden');
      };

      stemPreviewEl.querySelectorAll('.zt-fig-edit-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const figIdx = Number(btn.dataset.editFigIdx);
          const draft = snapshotDraft();
          openFigureEditModal(draft, figIdx, {
            onCancel: hideSubModal,
            onSave: async (finalText, eraseStr) => {
              hideSubModal();
              const nextSaved = patchFigInText(q.text, figIdx, { erase: eraseStr });
              try {
                await api(`/api/zhiti/questions/${q.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ text: nextSaved })
                });
                await refreshCoreData();
              } catch (err) {
                toastFn('保存擦除结果失败：' + err.message);
              }
              openQuestionDetailPage(q.id, { ...draft, text: finalText });
            }
          });
        });
      });

      stemPreviewEl.querySelectorAll('.zt-fig-pick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const figIdx = Number(btn.dataset.pickFigIdx);
          const draft = snapshotDraft();
          openFigureCropModal(draft, figIdx, {
            onCancel: hideSubModal,
            onSave: async (finalText) => {
              hideSubModal();
              try {
                await api(`/api/zhiti/questions/${q.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ text: finalText })
                });
                await refreshCoreData();
                toastFn('✓ 裁剪区域已更新');
              } catch (err) {
                toastFn('保存裁剪框失败：' + err.message);
              }
              openQuestionDetailPage(q.id, { ...draft, text: finalText });
            }
          });
        });
      });

      stemPreviewEl.querySelectorAll('.zt-fig-from-paper-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const figIdx = Number(btn.dataset.paperFigIdx);
          const draft = snapshotDraft();
          openPaperFigureCropModal(draft, {
            targetFigIdx: figIdx,
            onCancel: hideSubModal,
            onSave: async (merged) => {
              hideSubModal();
              try {
                await api(`/api/zhiti/questions/${q.id}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ text: merged.text, image: merged.image })
                });
                await refreshCoreData();
                toastFn('✓ 已从原试卷补截配图并保存');
              } catch (err) {
                toastFn('保存原卷插图失败：' + err.message);
              }
              openQuestionDetailPage(q.id, { ...draft, text: merged.text, image: merged.image });
            }
          });
        });
      });

      stemPreviewEl.querySelectorAll('.zt-fig-img').forEach(img => {
        img.addEventListener('click', () => {
          if (img.src) openImageLightbox(img.src, `题目 #${q.id} 内嵌图示`);
        });
      });
    }

    function refreshStemPreview() {
      const val = textEl.value;
      stemPreviewEl.innerHTML = val.trim()
        ? renderMathHtml(val, { questionId: q.id })
        : '<span style="color:#d97706;">（尚未录入或识别题干正文，请在右侧编辑或点击上方「AI 识题」）</span>';
      if (q.image) {
        hydrateInlineFigures(stemPreviewEl, () => q.image);
      }
      bindStemPreviewEvents();
    }

    function refreshAnsAndAnaPreview() {
      const a = ansEl.value.trim();
      const b = anaEl.value.trim();
      ansPreviewEl.innerHTML = a
        ? `<div class="zt-detail-ans-card"><div style="font-weight:800;margin-bottom:4px;">参考答案</div>${renderMathHtml(a)}</div>`
        : '';
      anaPreviewEl.innerHTML = b
        ? `<div class="zt-detail-ana-card"><div style="font-weight:800;margin-bottom:4px;">解析 / AI 题目理解</div>${renderMathHtml(b)}</div>`
        : '';
    }

    const subAnsEditor = mountSubAnswerEditor({
      hostEl: overlay.querySelector('#dp-sub-ans-host'),
      textareaEl: ansEl,
      getStemText: () => textEl.value,
      getQuestionType: () => typeEl.value,
      onChange: () => {
        refreshAnsAndAnaPreview();
        markDirty(true);
      }
    });
    // 初始加载不误判为脏状态
    markDirty(Boolean(draftOverride));

    refreshStemPreview();
    refreshAnsAndAnaPreview();

    overlay.querySelectorAll('[data-dp-zoom]').forEach(img => {
      img.addEventListener('click', () => {
        if (img.src) openImageLightbox(img.src, img.dataset.dpZoom || '原图预览');
      });
    });

    textEl.addEventListener('input', () => { refreshStemPreview(); markDirty(true); });
    ansEl.addEventListener('input', () => { refreshAnsAndAnaPreview(); markDirty(true); });
    anaEl.addEventListener('input', () => { refreshAnsAndAnaPreview(); markDirty(true); });
    [subjEl, typeEl, diffEl, kpEl].forEach(elItem => {
      elItem.addEventListener('input', () => markDirty(true));
      elItem.addEventListener('change', () => markDirty(true));
    });

    async function saveDetail() {
      if (subAnsEditor) subAnsEditor.sync();
      const saveBtn = overlay.querySelector('#dp-save');
      const oldHtml = saveBtn ? saveBtn.innerHTML : '';
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中...'; }
      const payload = {
        subject: subjEl.value,
        question_type: typeEl.value,
        difficulty: Number(diffEl.value),
        knowledge: kpEl.value.split(/[,，、;；]/).map(s => s.trim()).filter(Boolean),
        text: textEl.value,
        answer: ansEl.value,
        analysis: anaEl.value
      };
      try {
        const res = await api(`/api/zhiti/questions/${q.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload)
        });
        Object.assign(q, res.question || payload);
        const ansTagEl = overlay.querySelector('#dp-answered-tag');
        if (ansTagEl) {
          ansTagEl.style.display = ((q.answer || '').trim() || (q.answer_image || '').trim()) ? '' : 'none';
        }
        markDirty(false);
        await refreshCoreData();
        toastFn(`✓ 已保存题目 #${q.id}`);
        if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = oldHtml; }
        return true;
      } catch (err) {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = oldHtml; }
        toastFn(err.message);
        return false;
      }
    }

    const onKeydown = (e) => {
      const modalRoot = document.getElementById('modal-root');
      const hasSubModal = modalRoot && !modalRoot.classList.contains('hidden');
      if (hasSubModal) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveDetail();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeDetailPage();
      }
    };
    window.addEventListener('keydown', onKeydown);

    overlay._cleanup = () => {
      window.removeEventListener('keydown', onKeydown);
      document.body.style.overflow = '';
    };

    function closeDetailPage(skipConfirm = false) {
      if (!skipConfirm && isDirty && !confirm('当前题目有未保存的修改，确认放弃并返回题库吗？')) return;
      overlay._cleanup();
      overlay.remove();
      renderShell();
      window.scrollTo(0, savedScrollY);
    }

    overlay.querySelector('#dp-back')?.addEventListener('click', () => closeDetailPage(false));
    overlay.querySelector('#dp-save')?.addEventListener('click', saveDetail);

    overlay.querySelector('#dp-prev')?.addEventListener('click', () => {
      if (!prevQ) return;
      if (isDirty && !confirm('当前题目有未保存的修改，确认放弃并切换到上一题吗？')) return;
      openQuestionDetailPage(prevQ.id);
    });
    overlay.querySelector('#dp-next')?.addEventListener('click', () => {
      if (!nextQ) return;
      if (isDirty && !confirm('当前题目有未保存的修改，确认放弃并切换到下一题吗？')) return;
      openQuestionDetailPage(nextQ.id);
    });

    overlay.querySelector('#dp-basket-chk')?.addEventListener('change', (e) => {
      if (e.target.checked) {
        if (!zt.selectedIds.includes(q.id)) zt.selectedIds.push(q.id);
        toastFn(`已将题目 #${q.id} 加入组卷篮`);
      } else {
        zt.selectedIds = zt.selectedIds.filter(x => x !== q.id);
        toastFn(`已将题目 #${q.id} 移出组卷篮`);
      }
      saveBasketState();
    });

    async function runDetailAi(btn, endpoint, payload, okMsg) {
      const oldHtml = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'AI 处理中...';
      try {
        await api(endpoint, { method: 'POST', body: JSON.stringify(payload) });
        await refreshCoreData();
        toastFn(okMsg);
        openQuestionDetailPage(q.id);
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = oldHtml;
        toastFn(err.message);
      }
    }

    overlay.querySelector('#dp-ai-rec')?.addEventListener('click', (e) => {
      runDetailAi(e.currentTarget, '/api/zhiti/ai/recognize-question', { questionId: q.id }, '✓ AI 识题完成');
    });
    overlay.querySelector('#dp-ai-rec-ans')?.addEventListener('click', (e) => {
      runDetailAi(e.currentTarget, '/api/zhiti/ai/recognize-answer', { questionId: q.id }, '✓ 已从答案截图提取参考答案与解析');
    });
    overlay.querySelector('#dp-ai-gen-ans')?.addEventListener('click', (e) => {
      runDetailAi(e.currentTarget, '/api/zhiti/ai/generate-answer', { questionId: q.id }, '✓ AI 参考答案已生成');
    });
    overlay.querySelector('#dp-ai-kp')?.addEventListener('click', (e) => {
      runDetailAi(e.currentTarget, '/api/zhiti/ai/recommend-knowledge', { questionId: q.id }, '✓ AI 知识点标签已更新');
    });
    overlay.querySelector('#dp-ai-ana')?.addEventListener('click', (e) => {
      if (q.analysis_done && (q.analysis || '').trim()) {
        if (!confirm(`题目 #${q.id} 已标记为「已解析」，确定重新调用 AI 覆盖现有解析吗？`)) return;
      }
      runDetailAi(e.currentTarget, '/api/zhiti/ai/analyze-question', { questionId: q.id }, '✓ AI 题目理解已生成');
    });

    overlay.querySelector('#dp-import-ans-img')?.addEventListener('click', () => {
      openImportAnswerModal(q, {
        initialMode: 'img',
        onSaved: () => openQuestionDetailPage(q.id)
      });
    });

    overlay.querySelector('#dp-paper-fig')?.addEventListener('click', () => {
      const draft = snapshotDraft();
      const hideSubModal = () => {
        const mr = document.getElementById('modal-root');
        if (mr) mr.classList.add('hidden');
      };
      openPaperFigureCropModal(draft, {
        targetFigIdx: -1,
        onCancel: hideSubModal,
        onSave: async (merged) => {
          hideSubModal();
          try {
            await api(`/api/zhiti/questions/${q.id}`, {
              method: 'PATCH',
              body: JSON.stringify({ text: merged.text, image: merged.image })
            });
            await refreshCoreData();
            toastFn('✓ 已从原试卷补截配图并保存');
          } catch (err) {
            toastFn('保存原卷插图失败：' + err.message);
          }
          openQuestionDetailPage(q.id, { ...draft, text: merged.text, image: merged.image });
        }
      });
    });

    overlay.querySelector('#dp-del')?.addEventListener('click', async () => {
      if (!confirm(`确认删除题目 #${q.id}？`)) return;
      await api(`/api/zhiti/questions/${q.id}`, { method: 'DELETE' });
      zt.selectedIds = zt.selectedIds.filter(x => x !== q.id);
      await refreshCoreData();
      toastFn('题目已删除');
      closeDetailPage(true);
    });
  }

  async function openQuestionModal(question) {
    const modalRoot = document.getElementById('modal-root');
    const isNew = !question;
    let resolvedQ = question;
    if (!isNew && question.id && ((question.has_image && !question.image) || (question.has_answer_image && !question.answer_image))) {
      try {
        resolvedQ = (await ensureQuestionFull(question.id)) || question;
      } catch (_) {}
    }
    const q = resolvedQ || {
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
            <label>参考答案（支持单题或多子题逐一录入）</label>
            <div id="m-sub-ans-host"></div>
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
    const mAnsEl = document.getElementById('m-ans');

    mountSubAnswerEditor({
      hostEl: document.getElementById('m-sub-ans-host'),
      textareaEl: mAnsEl,
      getStemText: () => textAreaEl.value,
      getQuestionType: () => document.getElementById('m-type')?.value || ''
    });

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
              <div class="zt-saved-sets-list" id="zt-saved-sets-list">
                ${zt.questionSets.map((s, sIdx) => {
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
                        <button type="button" class="btn" data-mv-set-up="${sIdx}" ${sIdx === 0 ? 'disabled' : ''} style="padding:3px 7px;font-size:11.5px;" title="上移此题单">↑</button>
                        <button type="button" class="btn" data-mv-set-dn="${sIdx}" ${sIdx === zt.questionSets.length - 1 ? 'disabled' : ''} style="padding:3px 7px;font-size:11.5px;" title="下移此题单">↓</button>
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
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button class="btn btn-zt" id="ex-pick-modal" style="padding:5px 12px;font-size:12px;">＋ 批量勾选导入题目</button>
              <button class="btn" id="ex-add-all" style="padding:5px 12px;font-size:12px;">导入全部题库</button>
              ${zt.exportCheckedIds.length > 0 ? `<button class="btn btn-danger-soft" id="ex-batch-remove" style="padding:5px 12px;font-size:12px;">批量移出选中 (${zt.exportCheckedIds.length})</button>` : ''}
              ${selectedQuestions.length > 0 ? `<button class="btn btn-danger-soft" id="ex-clear" style="padding:5px 12px;font-size:12px;">清空组卷篮</button>` : ''}
              ${selectedQuestions.length > 1 ? `
                <button class="btn" id="ex-reverse" style="padding:5px 11px;font-size:12px;" title="将当前题单的题目顺序完全首尾反转（第1题变最后一题）">⇅ 反转顺序</button>
                <button class="btn" id="ex-sort-asc" style="padding:5px 10px;font-size:12px;" title="按题库编号升序排列（小号在前）">↑ 升序</button>
                <button class="btn" id="ex-sort-desc" style="padding:5px 10px;font-size:12px;" title="按题库编号降序排列（大号在前）">↓ 降序</button>
                <button class="btn" id="ex-sort-orig" style="padding:5px 11px;font-size:12px;" title="按原试卷题号从小到大排序（如 1→7→8→…→14）">按原卷题号排序</button>
              ` : ''}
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
                    <select class="badge zt-badge-select ${q.question_type === '综合题' ? 'zt-badge-type-comp' : q.question_type === '多选题' ? 'zt-badge-type-multi' : 'badge-neutral'}" data-quick-type="${q.id}" title="点击直接修改题型">
                      ${(QUESTION_TYPES.includes(q.question_type) ? QUESTION_TYPES : [q.question_type, ...QUESTION_TYPES]).map(t => `<option value="${esc(t)}" ${q.question_type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                    </select>
                    <span class="badge badge-neutral" title="数据库题目编号">题库 #${q.id}</span>
                    <button type="button" class="btn" data-edit-sel="${q.id}" style="padding:2px 9px;font-size:11.5px;">✎ 编辑</button>
                    ${q.paper_title ? `<span style="font-size:12px;font-weight:500;color:var(--text-muted);max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(q.paper_title)}">出处：${esc(q.paper_title)}</span>` : ''}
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
      zt.exportOpts.fileName = (zt.exportOpts.title || '').trim() || '浙江高中技术专题卷';
      zt.exportOpts.pageSize = document.getElementById('ex-size').value;
      zt.exportOpts.margin = Number(document.getElementById('ex-margin').value) || 18;
      zt.exportOpts.showNumber = document.getElementById('ex-num').checked;
      zt.exportOpts.showAnswer = document.getElementById('ex-ans').checked;
      zt.exportOpts.onePerPage = document.getElementById('ex-one').checked;
      if (persist) saveBasketToDb(false);
    }

    ['ex-title', 'ex-sub', 'ex-margin'].forEach(id => {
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

    const moveSavedSet = async (fromIdx, toIdx) => {
      if (toIdx < 0 || toIdx >= zt.questionSets.length) return;
      const listEl = document.getElementById('zt-saved-sets-list');
      const prevScrollTop = listEl ? listEl.scrollTop : 0;
      const nextList = [...zt.questionSets];
      [nextList[fromIdx], nextList[toIdx]] = [nextList[toIdx], nextList[fromIdx]];
      zt.questionSets = nextList;
      try {
        const res = await api('/api/zhiti/sets/reorder', {
          method: 'PUT',
          body: JSON.stringify({ ids: nextList.map(s => s.id) })
        });
        if (res && Array.isArray(res.sets)) {
          zt.questionSets = res.sets;
        }
        renderShell();
        const newListEl = document.getElementById('zt-saved-sets-list');
        if (newListEl) newListEl.scrollTop = prevScrollTop;
      } catch (err) {
        await refreshQuestionSets();
        toastFn('调整题单顺序失败：' + err.message);
        renderShell();
      }
    };

    elRoot.querySelectorAll('[data-mv-set-up]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.mvSetUp);
        if (idx > 0) moveSavedSet(idx, idx - 1);
      });
    });

    elRoot.querySelectorAll('[data-mv-set-dn]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.mvSetDn);
        if (idx < zt.questionSets.length - 1) moveSavedSet(idx, idx + 1);
      });
    });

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

    const revBtn = document.getElementById('ex-reverse');
    if (revBtn) {
      revBtn.addEventListener('click', () => {
        const y = window.scrollY;
        zt.selectedIds = selectedQuestions.map(q => q.id).reverse();
        zt.exportPage = 1;
        saveBasketToDb(true);
        toastFn(`✓ 已将当前 ${zt.selectedIds.length} 道题目顺序首尾反转`);
        renderShell();
        window.scrollTo(0, y);
      });
    }

    const sortAscBtn = document.getElementById('ex-sort-asc');
    if (sortAscBtn) {
      sortAscBtn.addEventListener('click', () => {
        const y = window.scrollY;
        zt.selectedIds = selectedQuestions.map(q => q.id).sort((a, b) => a - b);
        zt.exportPage = 1;
        saveBasketToDb(true);
        toastFn(`✓ 已按题库编号升序排列（#${zt.selectedIds[0]} → #${zt.selectedIds[zt.selectedIds.length - 1]}）`);
        renderShell();
        window.scrollTo(0, y);
      });
    }

    const sortDescBtn = document.getElementById('ex-sort-desc');
    if (sortDescBtn) {
      sortDescBtn.addEventListener('click', () => {
        const y = window.scrollY;
        zt.selectedIds = selectedQuestions.map(q => q.id).sort((a, b) => b - a);
        zt.exportPage = 1;
        saveBasketToDb(true);
        toastFn(`✓ 已按题库编号降序排列（#${zt.selectedIds[0]} → #${zt.selectedIds[zt.selectedIds.length - 1]}）`);
        renderShell();
        window.scrollTo(0, y);
      });
    }

    const extractOriginalQNum = (q) => {
      const raw = String((q && q.text) || '').replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, '').trim();
      if (!raw) return null;
      // 1. 题首直接是题号（如 "7. 某算法..."、"14. ..."、"25．..."）
      let m = raw.match(/^(\d{1,2})\s*[.．、]\s*\S/);
      if (m) return Number(m[1]);
      // 2. 材料题题头（如 "阅读下列材料，回答第 1 至 6 题" / "完成第 23-24 题"）
      m = raw.match(/(?:回答|完成)第\s*(\d{1,2})\s*(?:[至\-~—]\s*\d{1,2}\s*)?题/);
      if (m) return Number(m[1]);
      // 3. 题首 "第 7 题"
      m = raw.match(/^第\s*(\d{1,2})\s*题/);
      if (m) return Number(m[1]);
      // 4. 题干材料后独立成行的原卷题号（如 "如图a所示...\n22.电烙铁支架..."）
      m = raw.match(/\n[ \t]*(\d{1,2})\s*[.．、]\s*\S/);
      if (m) return Number(m[1]);
      return null;
    };

    const sortOrigBtn = document.getElementById('ex-sort-orig');
    if (sortOrigBtn) {
      sortOrigBtn.addEventListener('click', () => {
        const y = window.scrollY;
        const decorated = selectedQuestions.map((q, idx) => ({
          id: q.id,
          origNum: extractOriginalQNum(q),
          idx
        }));
        const matchedCnt = decorated.filter(x => x.origNum !== null).length;
        decorated.sort((a, b) => {
          const na = a.origNum === null ? Number.POSITIVE_INFINITY : a.origNum;
          const nb = b.origNum === null ? Number.POSITIVE_INFINITY : b.origNum;
          if (na !== nb) return na - nb;
          return a.idx - b.idx;
        });
        zt.selectedIds = decorated.map(x => x.id);
        zt.exportPage = 1;
        saveBasketToDb(true);
        toastFn(`✓ 已按原卷题号从小到大排序（识别到 ${matchedCnt} / ${decorated.length} 题原卷题号）`);
        renderShell();
        window.scrollTo(0, y);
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
        toastFn(`正在加载题目配图并生成 ${label}...`);
        await ensureQuestionsImages(selectedQuestions);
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
    const res = await api('/api/zhiti/questions?lite=1');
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
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <h3 style="font-size:16px;font-weight:800;">同步空间与本地存储设置</h3>
            ${(st.storage && st.storage.isCustomSyncDir)
              ? `<span class="badge" style="background:#dcfce7;color:#166534;font-weight:700;">☁️ 已启用网盘同步空间</span>`
              : `<span class="badge" style="background:#fef3c7;color:#92400e;font-weight:700;">📁 默认项目目录</span>`}
          </div>
          <p style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px;line-height:1.55;">
            将整理好的<strong>高清题图</strong>、<strong>原题 PDF</strong> 和<strong>题库快照（不含 AI 密钥）</strong>保存到本地百度网盘同步目录；GitHub 仅同步项目代码，换电脑只需填好对应盘符的同步路径即可一键恢复全部题库与原卷。
          </p>

          <div class="zt-field full" style="margin-bottom:10px;">
            <label style="font-weight:700;">百度网盘同步空间目录（本机独立保存，不影响 Git）</label>
            <input id="s-sync-dir" type="text" value="${esc((st.storage && st.storage.syncDir) || '')}" placeholder="例如：F:\\tongbukongjian\\BaiduSyncdisk\\dianzitik" ${(st.storage && st.storage.fromEnv) ? 'disabled' : ''} />
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;line-height:1.5;">
              目录结构：<code>snapshot.json</code>（题库文字/解析/题单） · <code>images\\</code>（高清题图） · <code>papers\\</code>（原题 PDF）
            </div>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
            <button type="button" class="btn btn-zt" id="s-sync-save-export" style="padding:6px 13px;font-size:12.5px;">💾 保存路径并同步当前题库到空间</button>
            <button type="button" class="btn btn-primary-it" id="s-sync-save-import" style="padding:6px 13px;font-size:12.5px;">⬇️ 从同步空间导入题库到本地</button>
            <button type="button" class="btn" id="s-sync-export-now" style="padding:6px 11px;font-size:12.5px;">🔄 立即重新导出</button>
            ${(st.storage && st.storage.isCustomSyncDir && !st.storage.fromEnv)
              ? `<button type="button" class="btn" id="s-sync-reset-dir" style="padding:6px 11px;font-size:12.5px;">↩️ 恢复默认目录</button>`
              : ''}
          </div>

          <div id="s-sync-msg" style="display:none;margin-bottom:12px;padding:9px 12px;border-radius:10px;background:#f0fdf4;border:1px solid #bbf7d0;color:#166534;font-size:12.5px;line-height:1.5;"></div>

          <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;margin-bottom:16px;">
            <div class="zt-region-chip"><span>已导入试卷 / 题库总题数</span><strong>${st.papersCount ?? 0} 份 · ${st.questionsCount ?? 0} 题（已解析 ${st.analyzedCount ?? 0}）</strong></div>
            <div class="zt-region-chip"><span>已保存题单 / 知识点标签</span><strong>${st.questionSetsCount ?? 0} 份 · ${st.knowledgeCount ?? 0} 个</strong></div>
            <div class="zt-region-chip">
              <span>同步空间高清图 / 原卷 PDF</span>
              <strong>${st.storage?.imagesStats?.count ?? 0} 张（${((st.storage?.imagesStats?.bytes || 0) / 1024 / 1024).toFixed(1)} MB） · ${st.storage?.papersStats?.count ?? 0} 份（${((st.storage?.papersStats?.bytes || 0) / 1024 / 1024).toFixed(1)} MB）</strong>
            </div>
            <div style="font-size:12px;color:var(--text-muted);padding:10px;background:#f8fafc;border-radius:10px;word-break:break-all;line-height:1.6;">
              <div><strong>同步快照目录：</strong>${esc(st.storage?.bankDataDir || '')}</div>
              <div><strong>高清题图目录：</strong>${esc(st.storage?.imagesDir || '')}</div>
              <div><strong>原题 PDF 目录：</strong>${esc(st.storage?.papersDir || st.papersDir || '')}</div>
              <div><strong>本机 SQLite（含 AI 密钥，不同步）：</strong>${esc(st.dbPath || '')}</div>
              ${st.storage?.exportedAt ? `<div><strong>最近同步时间：</strong>${esc(new Date(st.storage.exportedAt).toLocaleString('zh-CN'))}（${st.storage.inSync ? '已与本地一致' : '有待同步变更'}）</div>` : ''}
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

    const showSyncMsg = (text, isErr = false) => {
      const box = document.getElementById('s-sync-msg');
      if (!box) return;
      box.style.display = 'block';
      box.style.background = isErr ? '#fef2f2' : '#f0fdf4';
      box.style.borderColor = isErr ? '#fecaca' : '#bbf7d0';
      box.style.color = isErr ? '#991b1b' : '#166534';
      box.textContent = text;
    };

    const saveExportBtn = document.getElementById('s-sync-save-export');
    if (saveExportBtn) {
      saveExportBtn.addEventListener('click', async () => {
        const dirVal = (document.getElementById('s-sync-dir').value || '').trim();
        if (!dirVal) {
          toastFn('请先填写同步空间完整路径，例如 F:\\tongbukongjian\\BaiduSyncdisk\\dianzitik');
          return;
        }
        saveExportBtn.disabled = true;
        saveExportBtn.textContent = '正在迁移原卷并同步高清图...';
        try {
          const res = await api('/api/zhiti/storage', {
            method: 'PUT',
            body: JSON.stringify({ syncDir: dirVal, mode: 'export' })
          });
          await refreshCoreData();
          const mig = res.migration || {};
          const exp = res.exportRes || {};
          const msg = `✓ 已启用同步空间「${res.storage?.bankDataDir || dirVal}」：同步 ${exp.questionsCount ?? 0} 道题、${exp.imagesCount ?? 0} 张高清图、迁移原卷 ${mig.copiedCount ?? 0} 份（已存在跳过 ${mig.skippedCount ?? 0} 份）。`;
          toastFn('✓ 同步空间设置成功，高清图与原卷已同步');
          renderShell();
          showSyncMsg(msg);
        } catch (err) {
          saveExportBtn.disabled = false;
          saveExportBtn.textContent = '💾 保存路径并同步当前题库到空间';
          showSyncMsg('设置失败：' + err.message, true);
          toastFn('设置失败：' + err.message);
        }
      });
    }

    const saveImportBtn = document.getElementById('s-sync-save-import');
    if (saveImportBtn) {
      saveImportBtn.addEventListener('click', async () => {
        const dirVal = (document.getElementById('s-sync-dir').value || '').trim();
        if (!dirVal) {
          toastFn('请先填写已同步到本地的百度网盘目录路径');
          return;
        }
        if (!confirm(`确认从「${dirVal}」导入题库快照、高清题图与原卷绑定并覆盖当前本地题库吗？（本机 AI API 密钥会完整保留）`)) return;
        saveImportBtn.disabled = true;
        saveImportBtn.textContent = '正在从同步空间导入...';
        try {
          const res = await api('/api/zhiti/storage', {
            method: 'PUT',
            body: JSON.stringify({ syncDir: dirVal, mode: 'import' })
          });
          await refreshCoreData();
          const imp = res.importRes || {};
          const msg = `✓ 已从同步空间导入 ${imp.papersCount ?? 0} 份试卷（已匹配原卷 ${imp.matchedPaperFiles ?? 0} 份）、${imp.questionsCount ?? 0} 道题、${imp.questionSetsCount ?? 0} 份题单（已保留本地 AI 密钥）。`;
          toastFn('✓ 已从同步空间导入全部题库');
          renderShell();
          showSyncMsg(msg);
        } catch (err) {
          saveImportBtn.disabled = false;
          saveImportBtn.textContent = '⬇️ 从同步空间导入题库到本地';
          showSyncMsg('导入失败：' + err.message, true);
          toastFn('导入失败：' + err.message);
        }
      });
    }

    const exportNowBtn = document.getElementById('s-sync-export-now');
    if (exportNowBtn) {
      exportNowBtn.addEventListener('click', async () => {
        exportNowBtn.disabled = true;
        exportNowBtn.textContent = '正在同步...';
        try {
          const res = await api('/api/zhiti/sync/export', { method: 'POST' });
          await refreshCoreData();
          const msg = `✓ 已导出同步至「${res.bankDataDir || ''}」：${res.questionsCount ?? 0} 道题、${res.imagesCount ?? 0} 张高清图${res.migration ? `、补齐原卷 ${res.migration.copiedCount} 份` : ''}。`;
          toastFn('✓ 题库快照与高清图已同步');
          renderShell();
          showSyncMsg(msg);
        } catch (err) {
          exportNowBtn.disabled = false;
          exportNowBtn.textContent = '🔄 立即重新导出';
          showSyncMsg('导出失败：' + err.message, true);
          toastFn('导出失败：' + err.message);
        }
      });
    }

    const resetDirBtn = document.getElementById('s-sync-reset-dir');
    if (resetDirBtn) {
      resetDirBtn.addEventListener('click', async () => {
        if (!confirm('确认恢复为默认项目目录吗？（不会删除百度网盘同步空间中已保存的文件）')) return;
        try {
          await api('/api/zhiti/storage', {
            method: 'PUT',
            body: JSON.stringify({ syncDir: '', mode: 'save_only' })
          });
          await refreshCoreData();
          toastFn('✓ 已恢复为默认项目存储目录');
          renderShell();
        } catch (err) {
          toastFn('恢复失败：' + err.message);
        }
      });
    }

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
