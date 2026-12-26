/**
 * Code-Drawn SVG Engine & UI Procedural Animations
 * 所有界面图标、背景蓝图网格、双入口主视觉动画、进度环与课程原理动画均使用原生 SVG DOM + JS 数学绘制。
 */
(function (global) {
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs = {}, parent = null) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function txt(content, attrs = {}, parent = null) {
    const node = el('text', attrs, parent);
    node.textContent = content;
    return node;
  }

  function createSvg(viewBox, extraAttrs = {}) {
    return el('svg', {
      viewBox,
      xmlns: SVG_NS,
      preserveAspectRatio: 'xMidYMid meet',
      ...extraAttrs
    });
  }

  function addArrowMarker(defs, id, color = '#38bdf8', size = 8) {
    const marker = el('marker', {
      id,
      viewBox: '0 0 10 10',
      refX: '8',
      refY: '5',
      markerWidth: size,
      markerHeight: size,
      orient: 'auto-start-reverse'
    }, defs);
    el('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: color }, marker);
    return marker;
  }

  function addBlueprintGrid(defs, id, step = 28, stroke = 'rgba(148,163,184,0.12)') {
    const pattern = el('pattern', {
      id,
      width: step,
      height: step,
      patternUnits: 'userSpaceOnUse'
    }, defs);
    el('path', {
      d: `M ${step} 0 L 0 0 0 ${step}`,
      fill: 'none',
      stroke,
      'stroke-width': 1
    }, pattern);
    return pattern;
  }

  // 生成精确的渐开线风格齿轮路径（代码数学绘制）
  function gearPath(cx, cy, teeth, outerR, innerR, holeR = 0) {
    const step = (Math.PI * 2) / teeth;
    let d = '';
    for (let i = 0; i < teeth; i++) {
      const a0 = i * step;
      const a1 = a0 + step * 0.22;
      const a2 = a0 + step * 0.34;
      const a3 = a0 + step * 0.66;
      const a4 = a0 + step * 0.78;
      const pts = [
        [cx + Math.cos(a0) * innerR, cy + Math.sin(a0) * innerR],
        [cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR],
        [cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR],
        [cx + Math.cos(a3) * outerR, cy + Math.sin(a3) * outerR],
        [cx + Math.cos(a4) * innerR, cy + Math.sin(a4) * innerR]
      ];
      d += (i === 0 ? `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}` : ` L ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`);
      for (let j = 1; j < pts.length; j++) {
        d += ` L ${pts[j][0].toFixed(2)} ${pts[j][1].toFixed(2)}`;
      }
    }
    d += ' Z';
    if (holeR > 0) {
      d += ` M ${cx + holeR} ${cy} A ${holeR} ${holeR} 0 1 0 ${cx - holeR} ${cy} A ${holeR} ${holeR} 0 1 0 ${cx + holeR} ${cy} Z`;
    }
    return d;
  }

  // 活动动画句柄管理，切换视图时自动释放 rAF / timer，防止内存泄漏
  const activeCleanups = new Map();
  function registerCleanup(key, fn) {
    if (activeCleanups.has(key)) {
      try { activeCleanups.get(key)(); } catch (_) {}
    }
    activeCleanups.set(key, fn);
  }
  function runCleanup(key) {
    if (activeCleanups.has(key)) {
      try { activeCleanups.get(key)(); } catch (_) {}
      activeCleanups.delete(key);
    }
  }

  // ================= 1. 代码绘制顶部 Brand Logo（齿轮 + 二叉节点融合动画） =================
  function renderBrandLogo(container) {
    container.innerHTML = '';
    const svg = createSvg('0 0 44 44', { width: 40, height: 40 });
    const defs = el('defs', {}, svg);
    const grad = el('linearGradient', { id: 'logoGrad', x1: '0%', y1: '0%', x2: '100%', y2: '100%' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#2563eb' }, grad);
    el('stop', { offset: '100%', 'stop-color': '#d97706' }, grad);

    el('rect', { x: 2, y: 2, width: 40, height: 40, rx: 12, fill: '#0f172a' }, svg);
    const gearG = el('g', {}, svg);
    el('path', {
      d: gearPath(22, 22, 8, 15.5, 12, 7),
      fill: 'url(#logoGrad)',
      'fill-rule': 'evenodd',
      opacity: 0.92
    }, gearG);
    el('circle', { cx: 22, cy: 22, r: 3.5, fill: '#38bdf8' }, svg);
    container.appendChild(svg);

    let angle = 0;
    let rafId = 0;
    function tick() {
      angle = (angle + 0.35) % 360;
      gearG.setAttribute('transform', `rotate(${angle.toFixed(2)} 22 22)`);
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    registerCleanup('brand-logo', () => cancelAnimationFrame(rafId));
  }

  // 搜索图标（代码绘制）
  function renderSearchIcon(container) {
    container.innerHTML = '';
    const svg = createSvg('0 0 20 20', { width: 16, height: 16 });
    el('circle', { cx: 8.5, cy: 8.5, r: 5.8, fill: 'none', stroke: '#64748b', 'stroke-width': 2 }, svg);
    el('line', { x1: 13, y1: 13, x2: 17.5, y2: 17.5, stroke: '#64748b', 'stroke-width': 2.2, 'stroke-linecap': 'round' }, svg);
    container.appendChild(svg);
  }

  // ================= 2. 代码绘制全局动态工程蓝图背景 =================
  function renderBlueprintBg(container) {
    container.innerHTML = '';
    const svg = createSvg('0 0 1440 900', { width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid slice' });
    const defs = el('defs', {}, svg);
    addBlueprintGrid(defs, 'bg-grid-sm', 36, 'rgba(15, 23, 42, 0.045)');
    addBlueprintGrid(defs, 'bg-grid-lg', 144, 'rgba(37, 99, 235, 0.065)');

    el('rect', { width: 1440, height: 900, fill: 'url(#bg-grid-sm)' }, svg);
    el('rect', { width: 1440, height: 900, fill: 'url(#bg-grid-lg)' }, svg);

    // 左侧信息蓝图流动折线 + 右侧通用工程折线
    const traces = [
      { d: 'M 0 180 L 220 180 L 280 240 L 520 240', color: '#2563eb' },
      { d: 'M 0 620 L 180 620 L 240 560 L 420 560', color: '#06b6d4' },
      { d: 'M 1440 200 L 1200 200 L 1140 260 L 920 260', color: '#d97706' },
      { d: 'M 1440 680 L 1220 680 L 1160 620 L 960 620', color: '#ea580c' }
    ];

    const animatedPaths = [];
    traces.forEach((tr) => {
      el('path', { d: tr.d, fill: 'none', stroke: tr.color, 'stroke-width': 1.2, opacity: 0.14 }, svg);
      const pulse = el('path', {
        d: tr.d,
        fill: 'none',
        stroke: tr.color,
        'stroke-width': 2.2,
        'stroke-dasharray': '48 560',
        'stroke-linecap': 'round',
        opacity: 0.45
      }, svg);
      animatedPaths.push(pulse);
    });

    container.appendChild(svg);

    let offset = 0;
    let rafId = 0;
    function loop() {
      offset = (offset - 1.2) % 608;
      animatedPaths.forEach((p, idx) => {
        p.setAttribute('stroke-dashoffset', String(offset - idx * 140));
      });
      rafId = requestAnimationFrame(loop);
    }
    rafId = requestAnimationFrame(loop);
    registerCleanup('bg-svg', () => cancelAnimationFrame(rafId));
  }

  // ================= 3. 代码绘制进度环 SVG =================
  function renderProgressRing(container, percent, color = '#2563eb', size = 56) {
    container.innerHTML = '';
    const r = (size - 8) / 2;
    const c = 2 * Math.PI * r;
    const clamped = Math.max(0, Math.min(100, percent));
    const svg = createSvg(`0 0 ${size} ${size}`, { width: size, height: size });
    el('circle', {
      cx: size / 2, cy: size / 2, r,
      fill: 'none', stroke: 'rgba(15,23,42,0.08)', 'stroke-width': 5
    }, svg);
    const arc = el('circle', {
      cx: size / 2, cy: size / 2, r,
      fill: 'none', stroke: color, 'stroke-width': 5,
      'stroke-linecap': 'round',
      'stroke-dasharray': c.toFixed(2),
      'stroke-dashoffset': c.toFixed(2),
      transform: `rotate(-90 ${size / 2} ${size / 2})`
    }, svg);
    txt(`${clamped}%`, {
      x: size / 2, y: size / 2 + 4,
      'text-anchor': 'middle',
      fill: '#0f172a',
      'font-size': 12,
      'font-weight': 800,
      'font-family': 'var(--font-mono)'
    }, svg);
    container.appendChild(svg);

    // 帧动画平滑填充
    requestAnimationFrame(() => {
      arc.style.transition = 'stroke-dashoffset 0.8s cubic-bezier(0.22, 1, 0.36, 1)';
      arc.setAttribute('stroke-dashoffset', (c * (1 - clamped / 100)).toFixed(2));
    });
  }

  // ================= 4. 首页【信息技术】代码绘制动态主视觉 SVG =================
  function renderPortalITArtwork(container) {
    container.innerHTML = '';
    const svg = createSvg('0 0 600 280');
    const defs = el('defs', {}, svg);
    addBlueprintGrid(defs, 'it-portal-grid', 24, 'rgba(56,189,248,0.09)');
    el('rect', { width: 600, height: 280, fill: 'url(#it-portal-grid)' }, svg);

    // 左侧：Python 代码终端卡片 + 实时高亮光标
    const codeG = el('g', { transform: 'translate(28, 52)' }, svg);
    el('rect', { width: 224, height: 186, rx: 12, fill: 'rgba(15, 23, 42, 0.88)', stroke: 'rgba(56,189,248,0.4)', 'stroke-width': 1.2 }, codeG);
    el('circle', { cx: 16, cy: 15, r: 4, fill: '#f87171' }, codeG);
    el('circle', { cx: 30, cy: 15, r: 4, fill: '#fbbf24' }, codeG);
    el('circle', { cx: 44, cy: 15, r: 4, fill: '#34d399' }, codeG);
    txt('python_lab.py', { x: 60, y: 19, fill: '#94a3b8', 'font-size': 10, 'font-family': 'monospace' }, codeG);

    const hlBar = el('rect', { x: 8, y: 34, width: 208, height: 20, rx: 4, fill: 'rgba(56,189,248,0.18)' }, codeG);
    const lines = [
      'def bsearch(a, key):',
      '  i, j = 0, len(a)-1',
      '  while i <= j:',
      '    m = (i + j) // 2',
      '    if a[m] == key:',
      '      return m',
      '  return -1'
    ];
    lines.forEach((ln, idx) => {
      txt(ln, {
        x: 16, y: 48 + idx * 20,
        fill: idx === 0 ? '#60a5fa' : (idx === 3 ? '#34d399' : '#e2e8f0'),
        'font-size': 11,
        'font-family': 'monospace'
      }, codeG);
    });

    // 右上方：动态二叉树遍历脉冲
    const treeG = el('g', { transform: 'translate(310, 32)' }, svg);
    const nodes = [
      { id: 'A', x: 125, y: 26 },
      { id: 'B', x: 65, y: 78 },
      { id: 'C', x: 185, y: 78 },
      { id: 'D', x: 35, y: 128 },
      { id: 'E', x: 95, y: 128 },
      { id: 'F', x: 155, y: 128 },
      { id: 'G', x: 215, y: 128 }
    ];
    const edges = [[0, 1], [0, 2], [1, 3], [1, 4], [2, 5], [2, 6]];
    edges.forEach(([u, v]) => {
      el('line', {
        x1: nodes[u].x, y1: nodes[u].y, x2: nodes[v].x, y2: nodes[v].y,
        stroke: 'rgba(96,165,250,0.45)', 'stroke-width': 2
      }, treeG);
    });
    const nodeCircles = nodes.map(n => {
      const g = el('g', {}, treeG);
      const c = el('circle', { cx: n.x, cy: n.y, r: 16, fill: '#1e3a8a', stroke: '#38bdf8', 'stroke-width': 2 }, g);
      txt(n.id, { x: n.x, y: n.y + 4, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 12, 'font-weight': 700, 'font-family': 'monospace' }, g);
      return c;
    });
    const pulseDot = el('circle', { cx: nodes[0].x, cy: nodes[0].y, r: 5, fill: '#34d399' }, treeG);

    // 右下方：动态排序柱状图
    const barG = el('g', { transform: 'translate(300, 188)' }, svg);
    const baseHeights = [26, 52, 34, 62, 42, 20, 56, 46];
    const bars = baseHeights.map((h, i) => {
      return el('rect', {
        x: i * 32, y: 66 - h, width: 22, height: h, rx: 5,
        fill: i % 2 === 0 ? '#3b82f6' : '#06b6d4', opacity: 0.9
      }, barG);
    });

    container.appendChild(svg);

    let t = 0;
    let rafId = 0;
    const visitOrder = [0, 1, 3, 4, 2, 5, 6];
    function animate() {
      t += 0.025;
      // 代码高亮行循环移动
      const activeLine = Math.floor(t * 1.4) % lines.length;
      hlBar.setAttribute('y', String(34 + activeLine * 20));

      // 二叉树前序脉冲移动
      const seg = (t * 0.9) % visitOrder.length;
      const idxA = Math.floor(seg);
      const idxB = (idxA + 1) % visitOrder.length;
      const frac = seg - idxA;
      const nA = nodes[visitOrder[idxA]];
      const nB = nodes[visitOrder[idxB]];
      pulseDot.setAttribute('cx', (nA.x + (nB.x - nA.x) * frac).toFixed(1));
      pulseDot.setAttribute('cy', (nA.y + (nB.y - nA.y) * frac).toFixed(1));
      nodeCircles.forEach((c, idx) => {
        const active = idx === visitOrder[idxA];
        c.setAttribute('fill', active ? '#0284c7' : '#1e3a8a');
        c.setAttribute('stroke', active ? '#34d399' : '#38bdf8');
      });

      // 柱状图波动
      bars.forEach((b, i) => {
        const h = 24 + 22 * (0.5 + 0.5 * Math.sin(t * 1.8 + i * 0.75));
        b.setAttribute('height', h.toFixed(1));
        b.setAttribute('y', (66 - h).toFixed(1));
      });

      rafId = requestAnimationFrame(animate);
    }
    rafId = requestAnimationFrame(animate);
    registerCleanup('portal-it-art', () => cancelAnimationFrame(rafId));
  }

  // ================= 5. 首页【通用技术】代码绘制动态主视觉 SVG =================
  function renderPortalGTArtwork(container) {
    container.innerHTML = '';
    const svg = createSvg('0 0 600 280');
    const defs = el('defs', {}, svg);
    addBlueprintGrid(defs, 'gt-portal-grid', 24, 'rgba(251,191,36,0.09)');
    el('rect', { width: 600, height: 280, fill: 'url(#gt-portal-grid)' }, svg);

    // 左侧：啮合传动双齿轮（代码数学精确生成）
    const gear1G = el('g', {}, svg);
    el('path', {
      d: gearPath(122, 148, 12, 58, 46, 18),
      fill: 'rgba(217, 119, 6, 0.25)',
      stroke: '#f59e0b',
      'stroke-width': 2.2,
      'fill-rule': 'evenodd'
    }, gear1G);
    el('circle', { cx: 122, cy: 148, r: 8, fill: '#fbbf24' }, gear1G);

    const gear2G = el('g', {}, svg);
    el('path', {
      d: gearPath(214, 112, 8, 38, 28, 10),
      fill: 'rgba(234, 88, 12, 0.28)',
      stroke: '#fb923c',
      'stroke-width': 2.2,
      'fill-rule': 'evenodd'
    }, gear2G);
    el('circle', { cx: 214, cy: 112, r: 5, fill: '#fed7aa' }, gear2G);

    // 中下部：简化的榫卯拼装动态示意
    const mortiseG = el('g', { transform: 'translate(290, 165)' }, svg);
    // 卯眼块
    el('path', {
      d: 'M 130 10 L 250 10 L 250 80 L 130 80 L 130 58 L 175 58 L 175 32 L 130 32 Z',
      fill: 'rgba(180, 83, 9, 0.35)', stroke: '#fbbf24', 'stroke-width': 2
    }, mortiseG);
    // 活动榫头块
    const tenonBlock = el('path', {
      d: 'M 0 10 L 95 10 L 95 32 L 140 32 L 140 58 L 95 58 L 95 80 L 0 80 Z',
      fill: 'rgba(245, 158, 11, 0.48)', stroke: '#fde68a', 'stroke-width': 2
    }, mortiseG);
    txt('榫卯装配 · MORTISE', { x: 125, y: 98, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 10.5, 'font-family': 'monospace' }, mortiseG);

    // 右上方：实时电子控制三极管电路 + 流动电子
    const circG = el('g', { transform: 'translate(295, 38)' }, svg);
    el('rect', { width: 270, height: 108, rx: 12, fill: 'rgba(28, 25, 23, 0.85)', stroke: 'rgba(251,191,36,0.35)', 'stroke-width': 1.2 }, circG);
    // 电路导线
    el('path', { d: 'M 26 24 L 244 24 M 26 90 L 244 90 M 64 24 L 64 42 M 64 72 L 64 90 M 64 58 L 122 58 M 150 44 L 150 24 M 150 72 L 150 90', fill: 'none', stroke: '#94a3b8', 'stroke-width': 1.8 }, circG);
    // 电阻与三极管符号
    el('rect', { x: 56, y: 42, width: 16, height: 30, fill: '#1c1917', stroke: '#fbbf24', 'stroke-width': 1.8 }, circG);
    el('circle', { cx: 142, cy: 58, r: 17, fill: 'rgba(245,158,11,0.12)', stroke: '#fbbf24', 'stroke-width': 1.8 }, circG);
    el('line', { x1: 134, y1: 48, x2: 134, y2: 68, stroke: '#fbbf24', 'stroke-width': 2.4 }, circG);
    el('line', { x1: 134, y1: 53, x2: 150, y2: 44, stroke: '#fbbf24', 'stroke-width': 1.8 }, circG);
    el('line', { x1: 134, y1: 63, x2: 150, y2: 72, stroke: '#fbbf24', 'stroke-width': 1.8 }, circG);
    // 指示灯 LED
    const ledGlow = el('circle', { cx: 214, cy: 56, r: 16, fill: '#f59e0b', opacity: 0.25 }, circG);
    const ledBulb = el('circle', { cx: 214, cy: 56, r: 9, fill: '#fbbf24', stroke: '#fef3c7', 'stroke-width': 1.5 }, circG);
    el('line', { x1: 214, y1: 24, x2: 214, y2: 47, stroke: '#94a3b8', 'stroke-width': 1.8 }, circG);
    el('line', { x1: 214, y1: 65, x2: 214, y2: 90, stroke: '#94a3b8', 'stroke-width': 1.8 }, circG);
    txt('+5V', { x: 16, y: 20, fill: '#f87171', 'font-size': 10, 'font-family': 'monospace' }, circG);
    txt('NPN', { x: 129, y: 84, fill: '#fcd34d', 'font-size': 9.5, 'font-family': 'monospace' }, circG);

    // 电流流动路径
    const flowPath = el('path', {
      d: 'M 26 24 L 214 24 L 214 90 L 26 90',
      fill: 'none', stroke: '#38bdf8', 'stroke-width': 2.4,
      'stroke-dasharray': '10 22', 'stroke-linecap': 'round'
    }, circG);

    container.appendChild(svg);

    let t = 0;
    let rafId = 0;
    function animate() {
      t += 0.025;
      const a1 = (t * 28) % 360;
      const a2 = (-a1 * (12 / 8) + 22) % 360;
      gear1G.setAttribute('transform', `rotate(${a1.toFixed(2)} 122 148)`);
      gear2G.setAttribute('transform', `rotate(${a2.toFixed(2)} 214 112)`);

      // 榫卯平滑往复插合
      const dx = 18 * (1 + Math.sin(t * 1.25));
      tenonBlock.setAttribute('transform', `translate(${dx.toFixed(2)}, 0)`);

      // 电流脉冲与 LED 呼吸
      flowPath.setAttribute('stroke-dashoffset', String((-t * 48).toFixed(1)));
      const glow = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * 2.4));
      ledGlow.setAttribute('opacity', glow.toFixed(2));
      ledGlow.setAttribute('r', (14 + glow * 8).toFixed(1));
      ledBulb.setAttribute('fill', glow > 0.42 ? '#fde047' : '#f59e0b');

      rafId = requestAnimationFrame(animate);
    }
    rafId = requestAnimationFrame(animate);
    registerCleanup('portal-gt-art', () => cancelAnimationFrame(rafId));
  }

  // ================= 6. 知题 AI 智能题库横幅动态 SVG（代码绘制扫描框选 + 公式解析动画） =================
  function renderZhiTiBannerArtwork(container) {
    container.innerHTML = '';
    const svg = createSvg('0 0 360 120');
    const defs = el('defs', {}, svg);
    addBlueprintGrid(defs, 'zt-mini-grid', 18, 'rgba(192,86,46,0.12)');
    el('rect', { width: 360, height: 120, rx: 14, fill: '#1b1411' }, svg);
    el('rect', { width: 360, height: 120, rx: 14, fill: 'url(#zt-mini-grid)' }, svg);

    // 左侧模拟试卷页
    el('rect', { x: 20, y: 14, width: 92, height: 92, rx: 6, fill: '#fff', opacity: 0.94 }, svg);
    [28, 40, 52, 66, 78, 90].forEach((y, i) => {
      el('rect', { x: 30, y, width: i % 2 === 0 ? 70 : 52, height: 5, rx: 2, fill: i === 2 ? '#c0562e' : '#94a3b8' }, svg);
    });
    // 动态 SVG 切题框选虚线
    const cropBox = el('rect', {
      x: 26, y: 24, width: 80, height: 34, rx: 3,
      fill: 'rgba(192,86,46,0.18)', stroke: '#f97316', 'stroke-width': 2, 'stroke-dasharray': '5 3'
    }, svg);

    // 中间激光转换箭头
    const beam = el('line', { x1: 124, y1: 60, x2: 190, y2: 60, stroke: '#fb923c', 'stroke-width': 2.6, 'stroke-dasharray': '8 6' }, svg);
    txt('AI 识题', { x: 157, y: 48, 'text-anchor': 'middle', fill: '#fdba74', 'font-size': 11, 'font-weight': 800 }, svg);

    // 右侧结构化公式 + 四格式导出徽章
    el('rect', { x: 200, y: 16, width: 142, height: 88, rx: 10, fill: 'rgba(255,255,255,0.07)', stroke: 'rgba(251,146,60,0.45)', 'stroke-width': 1.4 }, svg);
    txt('f(x) = Σ aᵢ · xⁱ', { x: 271, y: 44, 'text-anchor': 'middle', fill: '#fde68a', 'font-size': 13, 'font-weight': 700, 'font-family': 'monospace' }, svg);
    const pills = [
      { l: 'PDF', x: 210, c: '#ef4444' },
      { l: 'DOCX', x: 243, c: '#3b82f6' },
      { l: 'PPT', x: 281, c: '#f97316' },
      { l: 'ZIP', x: 312, c: '#10b981' }
    ];
    pills.forEach(p => {
      el('rect', { x: p.x, y: 66, width: p.l.length > 3 ? 34 : 28, height: 20, rx: 5, fill: p.c, opacity: 0.9 }, svg);
      txt(p.l, { x: p.x + (p.l.length > 3 ? 17 : 14), y: 80, 'text-anchor': 'middle', fill: '#fff', 'font-size': 9.5, 'font-weight': 800, 'font-family': 'monospace' }, svg);
    });

    container.appendChild(svg);

    let t = 0;
    let rafId = 0;
    function tick() {
      t += 0.035;
      const cy = 22 + 28 * (0.5 + 0.5 * Math.sin(t));
      cropBox.setAttribute('y', cy.toFixed(1));
      beam.setAttribute('stroke-dashoffset', String((-t * 28).toFixed(1)));
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    registerCleanup('portal-zt-art', () => cancelAnimationFrame(rafId));
  }

  // 代码绘制常用功能 SVG 图标字符串（16x16）
  function iconMarkup(name, color = 'currentColor') {
    const paths = {
      upload: `<path d="M8 11V3M5 6l3-3 3 3M2.5 11.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      scissors: `<circle cx="4.5" cy="4.5" r="2" stroke="${color}" stroke-width="1.5" fill="none"/><circle cx="4.5" cy="11.5" r="2" stroke="${color}" stroke-width="1.5" fill="none"/><path d="M6.2 5.7L13.5 12M6.2 10.3L13.5 4" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`,
      bank: `<rect x="2.5" y="2.5" width="11" height="11" rx="2" stroke="${color}" stroke-width="1.5" fill="none"/><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`,
      export: `<path d="M8 3v7M5.5 7.5L8 10l2.5-2.5M3 12.5h10" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      settings: `<circle cx="8" cy="8" r="2.3" stroke="${color}" stroke-width="1.5" fill="none"/><path d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`,
      sparkles: `<path d="M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4L8 2z" stroke="${color}" stroke-width="1.4" fill="none" stroke-linejoin="round"/>`,
      link: `<path d="M6.8 9.2l2.4-2.4M5.4 6.4L4 7.8a2.5 2.5 0 0 0 3.5 3.5l1.4-1.4M10.6 9.6L12 8.2a2.5 2.5 0 0 0-3.5-3.5L7.1 6.1" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      folder: `<path d="M2.2 4.5a1.3 1.3 0 0 1 1.3-1.3h2.8l1.4 1.5h4.8a1.3 1.3 0 0 1 1.3 1.3v5.7a1.3 1.3 0 0 1-1.3 1.3h-9a1.3 1.3 0 0 1-1.3-1.3V4.5z" stroke="${color}" stroke-width="1.4" stroke-linejoin="round" fill="none"/>`
    };
    return `<svg width="15" height="15" viewBox="0 0 16 16" style="vertical-align:-2px;flex-shrink:0;">${paths[name] || ''}</svg>`;
  }

  global.SVGKit = {
    SVG_NS,
    el,
    txt,
    createSvg,
    addArrowMarker,
    addBlueprintGrid,
    gearPath,
    registerCleanup,
    runCleanup,
    renderBrandLogo,
    renderSearchIcon,
    renderBlueprintBg,
    renderProgressRing,
    renderPortalITArtwork,
    renderPortalGTArtwork,
    renderZhiTiBannerArtwork,
    iconMarkup
  };
})(window);
