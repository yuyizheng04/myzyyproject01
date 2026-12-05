/**
 * 浙江高中技术选考原理动画实验室 - 前端主控与路由模块
 */
(function () {
  const root = document.getElementById('app-root');
  const toastEl = document.getElementById('toast');
  const searchInput = document.getElementById('global-search');
  const searchDropdown = document.getElementById('search-dropdown');

  let state = {
    view: 'home',       // 'home' | 'subject'
    subjectId: null,    // 'it' | 'gt'
    lessonId: null,
    curriculum: null,
    lessonData: null,
    activeTab: 'knowledge', // 'knowledge' | 'quiz' | 'notes'
    quizSelections: {},
    quizResults: null
  };

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: '请求失败' }));
      throw new Error(err.error || '请求失败');
    }
    return res.json();
  }

  function updateNavHighlight() {
    document.querySelectorAll('.top-nav .nav-pill').forEach(btn => {
      const r = btn.dataset.route;
      const active =
        (state.view === 'home' && r === 'home') ||
        (state.view === 'subject' && state.subjectId === r) ||
        (state.view === 'bank' && r === 'bank');
      btn.classList.toggle('active', active);
    });
  }

  function navigate(path, push = true) {
    if (push && window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    handleRoute(path);
  }

  async function handleRoute(pathname) {
    SVGKit.runCleanup('lesson-stage');
    SVGKit.runCleanup('portal-it-art');
    SVGKit.runCleanup('portal-gt-art');
    SVGKit.runCleanup('portal-zt-art');

    const parts = pathname.split('/').filter(Boolean);
    if (parts.length === 0) {
      state.view = 'home';
      state.subjectId = null;
      state.lessonId = null;
      updateNavHighlight();
      await renderPortalHome();
      return;
    }

    const subj = parts[0];
    if (subj === 'it' || subj === 'gt') {
      state.view = 'subject';
      state.subjectId = subj;
      state.lessonId = parts[1] || null;
      updateNavHighlight();
      await renderSubjectWorkspace(subj, state.lessonId);
      return;
    }

    if (subj === 'bank') {
      state.view = 'bank';
      state.subjectId = null;
      state.lessonId = null;
      updateNavHighlight();
      await window.ZhiTiApp.mount(root, parts[1] || 'bank', showToast);
      return;
    }

    navigate('/', true);
  }

  // ==================== 1. 双入口首页 ====================
  async function renderPortalHome() {
    root.innerHTML = `<div style="text-align:center;padding:60px;color:#64748b;">正在加载浙江高中技术双学科入口...</div>`;
    try {
      const { subjects, zhitiStats } = await api('/api/overview');
      const it = subjects.it;
      const gt = subjects.gt;
      const ztStat = zhitiStats || { papersCount: 0, questionsCount: 0, knowledgeCount: 0 };
      const itPct = it.stats.totalLessons ? Math.round((it.stats.completedLessons / it.stats.totalLessons) * 100) : 0;
      const gtPct = gt.stats.totalLessons ? Math.round((gt.stats.completedLessons / gt.stats.totalLessons) * 100) : 0;

      root.innerHTML = `
        <section class="portal-hero">
          <div class="hero-badge">
            <span class="hero-dot"></span>
            紧扣浙江省普通高中技术新课标 · 100% 代码绘制 SVG 动态原理实验室
          </div>
          <h1>
            <span class="it-grad">信息技术</span> × <span class="gt-grad">通用技术</span><br />
            双入口交互式原理动画平台
          </h1>
          <p>告别死记硬背！通过可单步追踪的 Python 与数据结构动画、可调节参数的金工木工与电子控制电路 SVG 实验，透彻理解浙江技术选考核心重难点。</p>
        </section>

        <section class="dual-portal-grid">
          <!-- 信息技术入口 -->
          <article class="portal-card portal-card-it" id="enter-it">
            <div class="portal-canvas-wrap">
              <div id="portal-it-svg" style="width:100%;height:100%;"></div>
              <span class="portal-tag">PORTAL 01 · INFORMATION TECHNOLOGY</span>
            </div>
            <div class="portal-body">
              <div class="portal-header-row">
                <div>
                  <h2 class="portal-title">${escapeHtml(it.name)}</h2>
                  <div class="portal-subtitle">${escapeHtml(it.subtitle)}</div>
                </div>
                <div id="ring-it" title="课程掌握进度"></div>
              </div>
              <p class="portal-desc">${escapeHtml(it.description)}</p>
              <div class="portal-modules">
                <span class="module-chip">Python 索引切片</span>
                <span class="module-chip">循环流程追踪</span>
                <span class="module-chip">递归调用栈</span>
                <span class="module-chip">二维列表模拟链表</span>
                <span class="module-chip">栈与循环队列</span>
                <span class="module-chip">二叉树遍历</span>
                <span class="module-chip">排序与对分查找</span>
              </div>
              <div class="portal-footer">
                <div class="portal-metrics">
                  <span>实验课：<strong>${it.stats.completedLessons}/${it.stats.totalLessons}</strong></span>
                  <span>交互次数：<strong>${it.stats.animationRuns}</strong></span>
                  <span>均分：<strong>${it.stats.avgScore}</strong></span>
                </div>
                <button class="portal-enter-btn" type="button">进入信息技术 →</button>
              </div>
            </div>
          </article>

          <!-- 通用技术入口 -->
          <article class="portal-card portal-card-gt" id="enter-gt">
            <div class="portal-canvas-wrap">
              <div id="portal-gt-svg" style="width:100%;height:100%;"></div>
              <span class="portal-tag">PORTAL 02 · GENERAL TECHNOLOGY</span>
            </div>
            <div class="portal-body">
              <div class="portal-header-row">
                <div>
                  <h2 class="portal-title">${escapeHtml(gt.name)}</h2>
                  <div class="portal-subtitle">${escapeHtml(gt.subtitle)}</div>
                </div>
                <div id="ring-gt" title="课程掌握进度"></div>
              </div>
              <p class="portal-desc">${escapeHtml(gt.description)}</p>
              <div class="portal-modules">
                <span class="module-chip">金工手锯锯割</span>
                <span class="module-chip">平锉双臂力矩平衡</span>
                <span class="module-chip">台钻与攻丝排屑</span>
                <span class="module-chip">传统木工榫卯装拆</span>
                <span class="module-chip">五种基本受力形变</span>
                <span class="module-chip">三极管光控继电器</span>
                <span class="module-chip">逻辑门与比较器</span>
              </div>
              <div class="portal-footer">
                <div class="portal-metrics">
                  <span>实验课：<strong>${gt.stats.completedLessons}/${gt.stats.totalLessons}</strong></span>
                  <span>交互次数：<strong>${gt.stats.animationRuns}</strong></span>
                  <span>均分：<strong>${gt.stats.avgScore}</strong></span>
                </div>
                <button class="portal-enter-btn" type="button">进入通用技术 →</button>
              </div>
            </div>
          </article>
        </section>

        <!-- 知题 · AI 智能题库一体化入口横幅 -->
        <section class="zhiti-portal-banner" id="enter-zhiti">
          <div class="zhiti-banner-info">
            <div class="zhiti-banner-badge">集成 ZhiTi 知题引擎 · 本地 SQLite 题库与组卷工作台</div>
            <h3 class="zhiti-banner-title">知题 · 试卷导入 / SVG 框选切题 / AI 识题 / 多格式组卷导出</h3>
            <p class="zhiti-banner-desc">
              支持导入 PDF / Word / 图片试卷，跨页多区域 SVG 框选合并切题，接入 DeepSeek / 通义千问等视觉与文本模型自动转录 LaTeX 公式、推荐考点与解析，一键导出 Word / PDF / PPT / ZIP。
            </p>
            <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;font-size:13px;color:var(--text-secondary);">
              <span>试卷库：<strong>${ztStat.papersCount}</strong> 份</span>
              <span>智能题库：<strong>${ztStat.questionsCount}</strong> 题</span>
              <span>知识点标签：<strong>${ztStat.knowledgeCount}</strong> 个</span>
              <button class="btn btn-zt" type="button" style="margin-left:auto;padding:8px 18px;">进入知题智能题库 →</button>
            </div>
          </div>
          <div class="zhiti-banner-art" id="portal-zt-svg"></div>
        </section>

        <section class="feature-strip">
          <div class="feature-item">
            <h4>全代码绘制 SVG 原理动画</h4>
            <p>所有齿轮、电路、锯齿、链表指针与波形均由 JavaScript 动态绘制为无损矢量 SVG，支持自由调参。</p>
          </div>
          <div class="feature-item">
            <h4>高度贴合浙江选考命题</h4>
            <p>内置二维列表模拟链表、对分查找结束边界、攻丝正反转、光控电路 Rp 阈值调节等高频压轴考点。</p>
          </div>
          <div class="feature-item">
            <h4>随堂真题即时批改解析</h4>
            <p>15 个专题配备 30 道浙江选考风格选择题，服务端自动判分并给出详细考点拆解。</p>
          </div>
          <div class="feature-item">
            <h4>SQLite 持久化学习档案</h4>
            <p>基于 Node.js + SQLite 本地存储学习完成度、动画实验次数、最高成绩与个人随堂笔记。</p>
          </div>
        </section>
      `;

      SVGKit.renderPortalITArtwork(document.getElementById('portal-it-svg'));
      SVGKit.renderPortalGTArtwork(document.getElementById('portal-gt-svg'));
      SVGKit.renderZhiTiBannerArtwork(document.getElementById('portal-zt-svg'));
      SVGKit.renderProgressRing(document.getElementById('ring-it'), itPct, '#2563eb', 58);
      SVGKit.renderProgressRing(document.getElementById('ring-gt'), gtPct, '#d97706', 58);

      document.getElementById('enter-it').addEventListener('click', () => navigate('/it'));
      document.getElementById('enter-gt').addEventListener('click', () => navigate('/gt'));
      document.getElementById('enter-zhiti').addEventListener('click', () => navigate('/bank'));
    } catch (err) {
      root.innerHTML = `<div style="padding:40px;text-align:center;color:#ef4444;">加载失败：${escapeHtml(err.message)}</div>`;
    }
  }

  // ==================== 2. 学科工作台视图 ====================
  async function renderSubjectWorkspace(subjectId, targetLessonId) {
    try {
      const data = await api(`/api/subjects/${subjectId}/curriculum`);
      state.curriculum = data;

      const allLessons = data.categories.flatMap(c => c.lessons);
      const chosenLessonId = (targetLessonId && allLessons.some(l => l.id === targetLessonId))
        ? targetLessonId
        : (allLessons[0] ? allLessons[0].id : null);

      state.lessonId = chosenLessonId;
      const isGT = subjectId === 'gt';

      const completedTotal = allLessons.filter(l => l.completed).length;
      const pct = allLessons.length ? Math.round((completedTotal / allLessons.length) * 100) : 0;

      root.innerHTML = `
        <div class="workspace-layout">
          <aside class="sidebar">
            <div class="sidebar-subject-header">
              <div>
                <div class="sidebar-subject-title" style="color:${isGT ? 'var(--gt-primary)' : 'var(--it-primary)'}">${escapeHtml(data.subject.name)}</div>
                <div class="sidebar-subject-sub">已掌握 ${completedTotal} / ${allLessons.length} 节</div>
              </div>
              <div id="sidebar-ring"></div>
            </div>
            <div id="sidebar-lesson-list"></div>
          </aside>

          <section class="lesson-main" id="lesson-detail-container">
            <div style="padding:60px;text-align:center;color:#64748b;">正在加载交互式原理实验...</div>
          </section>
        </div>
      `;

      SVGKit.renderProgressRing(document.getElementById('sidebar-ring'), pct, isGT ? '#d97706' : '#2563eb', 48);
      renderSidebarList();

      if (chosenLessonId) {
        await loadAndRenderLesson(chosenLessonId);
      }
    } catch (err) {
      root.innerHTML = `<div style="padding:40px;text-align:center;color:#ef4444;">加载学科失败：${escapeHtml(err.message)}</div>`;
    }
  }

  function renderSidebarList() {
    const listEl = document.getElementById('sidebar-lesson-list');
    if (!listEl || !state.curriculum) return;
    const subj = state.subjectId;

    listEl.innerHTML = state.curriculum.categories.map(cat => `
      <div class="cat-group">
        <div class="cat-header">
          <span>${escapeHtml(cat.name)}</span>
          <span style="font-size:10px;opacity:0.75;">${escapeHtml(cat.code)}</span>
        </div>
        ${cat.lessons.map(l => `
          <button class="lesson-nav-item ${subj} ${l.id === state.lessonId ? 'active' : ''}" data-lid="${l.id}">
            <span class="lesson-status-dot ${l.completed ? 'done' : ''}">${l.completed ? '✓' : ''}</span>
            <div style="flex:1;min-width:0;">
              <div class="lesson-nav-title">${escapeHtml(l.title)}</div>
              <div class="lesson-nav-meta">
                <span class="weight-pill">${escapeHtml(l.exam_weight)}</span>
                ${l.best_score > 0 ? `<span>测验 ${l.best_score}分</span>` : ''}
                ${l.bookmarked ? `<span>★</span>` : ''}
              </div>
            </div>
          </button>
        `).join('')}
      </div>
    `).join('');

    listEl.querySelectorAll('.lesson-nav-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const lid = btn.dataset.lid;
        if (lid !== state.lessonId) {
          state.lessonId = lid;
          state.activeTab = 'knowledge';
          window.history.pushState({}, '', `/${state.subjectId}/${lid}`);
          renderSidebarList();
          loadAndRenderLesson(lid);
        }
      });
    });
  }

  async function loadAndRenderLesson(lessonId) {
    SVGKit.runCleanup('lesson-stage');
    const container = document.getElementById('lesson-detail-container');
    if (!container) return;

    try {
      const data = await api(`/api/lessons/${lessonId}`);
      state.lessonData = data;
      state.quizSelections = {};
      state.quizResults = null;

      const { lesson, progress } = data;
      const isGT = lesson.subject_id === 'gt';
      const stars = '★'.repeat(lesson.difficulty) + '☆'.repeat(3 - lesson.difficulty);

      container.innerHTML = `
        <div class="lesson-header-card">
          <div>
            <div class="lesson-badges">
              <span class="badge ${isGT ? 'badge-gt' : 'badge-it'}">${isGT ? '通用技术' : '信息技术'}</span>
              <span class="badge badge-neutral">${escapeHtml(lesson.exam_weight)}</span>
              <span class="badge badge-neutral">难度 ${stars}</span>
              <span class="badge badge-neutral">实验交互 ${progress.animation_runs} 次</span>
            </div>
            <h1 class="lesson-title">${escapeHtml(lesson.title)}</h1>
            <p class="lesson-subtitle">${escapeHtml(lesson.subtitle)}</p>
          </div>
          <div class="lesson-actions">
            <button class="btn" id="btn-bookmark">${progress.bookmarked ? '★ 已收藏' : '☆ 收藏重点'}</button>
            <button class="btn ${progress.completed ? 'btn-success' : (isGT ? 'btn-primary-gt' : 'btn-primary-it')}" id="btn-complete">
              ${progress.completed ? '✓ 已掌握' : '标记为已掌握'}
            </button>
          </div>
        </div>

        <!-- SVG 交互原理实验台 -->
        <div class="stage-card ${isGT ? 'gt-stage' : ''}">
          <div class="stage-toolbar">
            <div class="stage-controls" id="anim-toolbar"></div>
          </div>
          <div class="stage-svg-container" id="anim-stage"></div>
          <div class="stage-status-bar" id="anim-status"></div>
        </div>

        <!-- 知识/代码/真题/笔记 标签页 -->
        <div class="content-tabs-card">
          <div class="tabs-header">
            <button class="tab-btn ${isGT ? 'gt' : ''} ${state.activeTab === 'knowledge' ? 'active' : ''}" data-tab="knowledge">核心原理与考纲代码</button>
            <button class="tab-btn ${isGT ? 'gt' : ''} ${state.activeTab === 'quiz' ? 'active' : ''}" data-tab="quiz">浙江选考真题自测 (${data.quizzes.length})</button>
            <button class="tab-btn ${isGT ? 'gt' : ''} ${state.activeTab === 'notes' ? 'active' : ''}" data-tab="notes">个人学习笔记 (${data.notes.length})</button>
          </div>
          <div class="tab-panel" id="tab-panel-body"></div>
        </div>
      `;

      // 绑定收藏与完成按钮
      document.getElementById('btn-bookmark').addEventListener('click', async () => {
        const nextVal = !state.lessonData.progress.bookmarked;
        const res = await api(`/api/lessons/${lesson.id}/progress`, {
          method: 'POST',
          body: JSON.stringify({ bookmarked: nextVal })
        });
        state.lessonData.progress = res.progress;
        syncSidebarItem(lesson.id, res.progress);
        document.getElementById('btn-bookmark').textContent = res.progress.bookmarked ? '★ 已收藏' : '☆ 收藏重点';
        showToast(nextVal ? '已加入重点收藏' : '已取消收藏');
      });

      document.getElementById('btn-complete').addEventListener('click', async () => {
        const nextVal = !state.lessonData.progress.completed;
        const res = await api(`/api/lessons/${lesson.id}/progress`, {
          method: 'POST',
          body: JSON.stringify({ completed: nextVal })
        });
        state.lessonData.progress = res.progress;
        syncSidebarItem(lesson.id, res.progress);
        const btn = document.getElementById('btn-complete');
        btn.className = `btn ${res.progress.completed ? 'btn-success' : (isGT ? 'btn-primary-gt' : 'btn-primary-it')}`;
        btn.textContent = res.progress.completed ? '✓ 已掌握' : '标记为已掌握';
        showToast(nextVal ? '恭喜！已标记掌握本节知识点' : '已重置为未掌握状态');
      });

      // 绑定标签页切换
      container.querySelectorAll('.tab-btn').forEach(tb => {
        tb.addEventListener('click', () => {
          state.activeTab = tb.dataset.tab;
          container.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('active', x.dataset.tab === state.activeTab));
          renderTabPanel();
        });
      });

      // 挂载对应的 SVG 原理动画
      let interactThrottle = 0;
      const onInteract = () => {
        const now = Date.now();
        if (now - interactThrottle < 3000) return;
        interactThrottle = now;
        api(`/api/lessons/${lesson.id}/progress`, {
          method: 'POST',
          body: JSON.stringify({ incrementAnimation: true })
        }).then(res => {
          state.lessonData.progress = res.progress;
        }).catch(() => {});
      };

      const mountFn = (window.ITAnimations && window.ITAnimations[lesson.animation_type])
        || (window.GTAnimations && window.GTAnimations[lesson.animation_type]);

      if (mountFn) {
        mountFn({
          toolbar: document.getElementById('anim-toolbar'),
          stage: document.getElementById('anim-stage'),
          status: document.getElementById('anim-status'),
          onInteract
        });
      }

      renderTabPanel();
    } catch (err) {
      container.innerHTML = `<div style="padding:40px;color:#ef4444;">加载课程详情失败：${escapeHtml(err.message)}</div>`;
    }
  }

  function syncSidebarItem(lessonId, progress) {
    if (!state.curriculum) return;
    for (const cat of state.curriculum.categories) {
      const target = cat.lessons.find(l => l.id === lessonId);
      if (target) {
        target.completed = progress.completed;
        target.bookmarked = progress.bookmarked;
        target.best_score = progress.best_score;
      }
    }
    const allLessons = state.curriculum.categories.flatMap(c => c.lessons);
    const done = allLessons.filter(l => l.completed).length;
    const pct = allLessons.length ? Math.round((done / allLessons.length) * 100) : 0;
    const isGT = state.subjectId === 'gt';
    const subEl = document.querySelector('.sidebar-subject-sub');
    if (subEl) subEl.textContent = `已掌握 ${done} / ${allLessons.length} 节`;
    const ringEl = document.getElementById('sidebar-ring');
    if (ringEl) SVGKit.renderProgressRing(ringEl, pct, isGT ? '#d97706' : '#2563eb', 48);
    renderSidebarList();
  }

  // ==================== 3. 知识 / 真题 / 笔记标签页渲染 ====================
  function renderTabPanel() {
    const panel = document.getElementById('tab-panel-body');
    if (!panel || !state.lessonData) return;
    const { lesson, quizzes, notes } = state.lessonData;
    const isGT = lesson.subject_id === 'gt';

    if (state.activeTab === 'knowledge') {
      panel.innerHTML = `
        <div class="summary-box ${isGT ? 'gt' : ''}">${escapeHtml(lesson.summary)}</div>
        <div class="kp-grid">
          ${lesson.key_points.map(kp => `
            <div class="kp-card">
              <h4>${escapeHtml(kp.title)}</h4>
              <p>${escapeHtml(kp.content)}</p>
              <div class="kp-tip">💡 ${escapeHtml(kp.tip)}</div>
            </div>
          `).join('')}
        </div>
        <h4 style="font-size:14.5px;font-weight:800;margin-bottom:8px;">${isGT ? '工艺参数与电路逻辑速记' : '浙江选考标准 Python 代码模板'}</h4>
        <div class="code-block-wrap">${escapeHtml(lesson.code_snippet)}</div>
        <div class="exam-tips-box">
          <h4>🎯 浙江选考高频易错点与命题规律</h4>
          <ul>
            ${lesson.exam_tips.map(tip => `<li>${escapeHtml(tip)}</li>`).join('')}
          </ul>
        </div>
      `;
    } else if (state.activeTab === 'quiz') {
      const letters = ['A', 'B', 'C', 'D'];
      const resMap = {};
      if (state.quizResults) {
        state.quizResults.results.forEach(r => { resMap[r.id] = r; });
      }

      panel.innerHTML = `
        ${state.quizResults ? `
          <div class="summary-box ${isGT ? 'gt' : ''}" style="display:flex;justify-content:space-between;align-items:center;">
            <span>本次测验得分：<strong>${state.quizResults.score} 分</strong>（答对 ${state.quizResults.correctCount} / ${state.quizResults.total} 题）</span>
            <span>${state.quizResults.score === 100 ? '🎉 全对通关！已自动标记本节为已掌握' : '查看下方解析巩固易错点'}</span>
          </div>
        ` : ''}
        ${quizzes.map((q, qi) => {
          const r = resMap[q.id];
          return `
            <div class="quiz-card">
              <div class="quiz-q-header">
                <span class="quiz-question">${qi + 1}. ${escapeHtml(q.question)}</span>
                <span class="badge badge-neutral">${escapeHtml(q.source_tag)}</span>
              </div>
              <div class="quiz-options">
                ${q.options.map((opt, oi) => {
                  let cls = 'quiz-option';
                  if (state.quizSelections[q.id] === oi) cls += ' selected';
                  if (r) {
                    if (oi === r.correctIndex) cls += ' correct';
                    else if (r.selected === oi && !r.isCorrect) cls += ' wrong';
                  }
                  return `
                    <div class="${cls}" data-qid="${q.id}" data-oi="${oi}">
                      <strong>${letters[oi]}.</strong>
                      <span>${escapeHtml(opt)}</span>
                    </div>
                  `;
                }).join('')}
              </div>
              ${r ? `
                <div class="quiz-explanation ${r.isCorrect ? '' : 'wrong'}">
                  <strong>${r.isCorrect ? '✓ 回答正确！' : `✘ 回答错误（正确答案：${letters[r.correctIndex]}）`}</strong><br/>
                  ${escapeHtml(r.explanation)}
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
        <div style="display:flex;gap:12px;margin-top:16px;">
          <button class="btn ${isGT ? 'btn-primary-gt' : 'btn-primary-it'}" id="btn-submit-quiz">提交答案并评分（保存至 SQLite）</button>
          ${state.quizResults ? `<button class="btn" id="btn-retry-quiz">重新作答</button>` : ''}
        </div>
      `;

      panel.querySelectorAll('.quiz-option').forEach(optEl => {
        optEl.addEventListener('click', () => {
          if (state.quizResults) return;
          const qid = Number(optEl.dataset.qid);
          const oi = Number(optEl.dataset.oi);
          state.quizSelections[qid] = oi;
          renderTabPanel();
        });
      });

      const submitBtn = document.getElementById('btn-submit-quiz');
      if (submitBtn) {
        submitBtn.addEventListener('click', async () => {
          if (Object.keys(state.quizSelections).length < quizzes.length) {
            showToast('请先完成所有题目再提交！');
            return;
          }
          try {
            const res = await api(`/api/lessons/${lesson.id}/quiz-submit`, {
              method: 'POST',
              body: JSON.stringify({ answers: state.quizSelections })
            });
            state.quizResults = res;
            state.lessonData.progress = res.progress;
            syncSidebarItem(lesson.id, res.progress);
            renderTabPanel();
            showToast(`测验完成！得分 ${res.score} 分，成绩已记录`);
          } catch (e) {
            showToast(e.message);
          }
        });
      }

      const retryBtn = document.getElementById('btn-retry-quiz');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => {
          state.quizSelections = {};
          state.quizResults = null;
          renderTabPanel();
        });
      }
    } else if (state.activeTab === 'notes') {
      panel.innerHTML = `
        <div class="note-form">
          <textarea id="note-input" placeholder="记下本节的易错点、口诀或课堂推导过程（将持久化保存在本地 SQLite 数据库）..."></textarea>
          <div>
            <button class="btn ${isGT ? 'btn-primary-gt' : 'btn-primary-it'}" id="btn-save-note">保存学习笔记</button>
          </div>
        </div>
        <div id="notes-list">
          ${notes.length === 0 ? `<div style="color:#94a3b8;font-size:13.5px;padding:12px 0;">暂无笔记，写下你的第一条复习心得吧！</div>` : notes.map(n => `
            <div class="note-item">
              <div>
                <div class="note-content">${escapeHtml(n.content)}</div>
                <div class="note-time">保存于 ${escapeHtml(n.updated_at)}</div>
              </div>
              <button class="btn" data-del-note="${n.id}" style="padding:5px 10px;font-size:12px;">删除</button>
            </div>
          `).join('')}
        </div>
      `;

      document.getElementById('btn-save-note').addEventListener('click', async () => {
        const ta = document.getElementById('note-input');
        const content = ta.value.trim();
        if (!content) { showToast('请输入笔记内容'); return; }
        try {
          const { note } = await api(`/api/lessons/${lesson.id}/notes`, {
            method: 'POST',
            body: JSON.stringify({ content })
          });
          state.lessonData.notes.unshift(note);
          updateNotesTabCount();
          renderTabPanel();
          showToast('笔记已保存至 SQLite');
        } catch (e) {
          showToast(e.message);
        }
      });

      panel.querySelectorAll('[data-del-note]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const nid = Number(btn.dataset.delNote);
          await api(`/api/notes/${nid}`, { method: 'DELETE' });
          state.lessonData.notes = state.lessonData.notes.filter(n => n.id !== nid);
          updateNotesTabCount();
          renderTabPanel();
          showToast('笔记已删除');
        });
      });
    }
  }

  function updateNotesTabCount() {
    const tabBtn = document.querySelector('.tab-btn[data-tab="notes"]');
    if (tabBtn && state.lessonData) {
      tabBtn.textContent = `个人学习笔记 (${state.lessonData.notes.length})`;
    }
  }

  // ==================== 4. 顶部导航与全局搜索 ====================
  document.getElementById('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    navigate('/');
  });

  document.querySelectorAll('.top-nav .nav-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      const r = btn.dataset.route;
      navigate(r === 'home' ? '/' : `/${r}`);
    });
  });

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (!q) {
      searchDropdown.classList.add('hidden');
      return;
    }
    searchTimer = setTimeout(async () => {
      try {
        const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
        if (results.length === 0) {
          searchDropdown.innerHTML = `<div class="search-item" style="color:#94a3b8;cursor:default;">未找到与“${escapeHtml(q)}”相关的知识点</div>`;
        } else {
          searchDropdown.innerHTML = results.map(item => `
            <div class="search-item" data-path="/${item.subject_id}/${item.id}">
              <div>
                <div class="search-item-title">${escapeHtml(item.title)}</div>
                <div class="search-item-sub">${escapeHtml(item.subtitle)}</div>
              </div>
              <span class="badge ${item.subject_id === 'gt' ? 'badge-gt' : 'badge-it'}">${item.subject_id === 'gt' ? '通用' : '信息'}</span>
            </div>
          `).join('');
          searchDropdown.querySelectorAll('.search-item[data-path]').forEach(elItem => {
            elItem.addEventListener('click', () => {
              searchDropdown.classList.add('hidden');
              searchInput.value = '';
              navigate(elItem.dataset.path);
            });
          });
        }
        searchDropdown.classList.remove('hidden');
      } catch (_) {}
    }, 180);
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-box')) {
      searchDropdown.classList.add('hidden');
    }
  });

  window.addEventListener('popstate', () => {
    handleRoute(window.location.pathname);
  });

  // 初始化代码绘制的界面 SVG（Logo、搜索图标、动态工程蓝图背景）
  SVGKit.renderBrandLogo(document.getElementById('brand-logo-svg'));
  SVGKit.renderSearchIcon(document.getElementById('search-icon-svg'));
  SVGKit.renderBlueprintBg(document.getElementById('bg-svg-layer'));

  // 启动初始路由
  handleRoute(window.location.pathname);
})();
