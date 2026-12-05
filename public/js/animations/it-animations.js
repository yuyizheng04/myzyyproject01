/**
 * 信息技术（IT）8 套可交互代码绘制 SVG 原理动画
 * 涵盖 Python 语法（切片/引用、分支循环、递归调用栈）与数据结构算法（链表、栈与循环队列、二叉树、排序、对分查找）
 */
(function (global) {
  const { el, txt, createSvg, addArrowMarker, addBlueprintGrid, registerCleanup } = global.SVGKit;

  function makeToolbarBtn(label, onClick, active = false) {
    const b = document.createElement('button');
    b.className = 'btn btn-ghost-dark' + (active ? ' active' : '');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function makeGroup(labelText) {
    const g = document.createElement('div');
    g.className = 'stage-control-group';
    if (labelText) {
      const sp = document.createElement('span');
      sp.textContent = labelText;
      g.appendChild(sp);
    }
    return g;
  }

  // ==================== 1. Python 序列索引、切片与内存引用 ====================
  function mountPySlice({ toolbar, stage, status, onInteract }) {
    const str = 'ZJTECH2026';
    let mode = 'slice'; // 'slice' | 'ref'
    let startVal = '0';
    let endVal = '6';
    let stepVal = '2';
    let timer = null;
    let animIdx = -1;
    let selectedIndices = [];
    let mutated = false;

    function computeSlice(s, stStr, edStr, spStr) {
      const n = s.length;
      let step = parseInt(spStr, 10);
      if (!step || Number.isNaN(step)) step = 1;
      let start = stStr.trim() === '' ? (step > 0 ? 0 : n - 1) : parseInt(stStr, 10);
      let end = edStr.trim() === '' ? (step > 0 ? n : -n - 1) : parseInt(edStr, 10);

      if (stStr.trim() !== '') {
        if (start < 0) start += n;
        if (step > 0) start = Math.max(0, Math.min(n, start));
        else start = Math.max(-1, Math.min(n - 1, start));
      }
      if (edStr.trim() !== '') {
        if (end < 0) end += n;
        if (step > 0) end = Math.max(0, Math.min(n, end));
        else end = Math.max(-1, Math.min(n - 1, end));
      }
      const indices = [];
      if (step > 0) {
        for (let i = start; i < end; i += step) {
          if (i >= 0 && i < n) indices.push(i);
        }
      } else {
        for (let i = start; i > end; i += step) {
          if (i >= 0 && i < n) indices.push(i);
        }
      }
      return { indices, expr: `s[${stStr}:${edStr}:${step}]` };
    }

    function stopTimer() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const modeGroup = makeGroup();
      modeGroup.appendChild(makeToolbarBtn('序列切片动画', () => { stopTimer(); mode = 'slice'; renderToolbar(); runSliceAnim(); }, mode === 'slice'));
      modeGroup.appendChild(makeToolbarBtn('引用赋值 vs 切片拷贝', () => { stopTimer(); mode = 'ref'; mutated = false; renderToolbar(); renderRefSvg(); }, mode === 'ref'));
      toolbar.appendChild(modeGroup);

      if (mode === 'slice') {
        const ctl = makeGroup('s[');
        const inS = document.createElement('input'); inS.type = 'text'; inS.value = startVal; inS.style.width = '42px';
        const inE = document.createElement('input'); inE.type = 'text'; inE.value = endVal; inE.style.width = '42px';
        const inP = document.createElement('input'); inP.type = 'text'; inP.value = stepVal; inP.style.width = '42px';
        ctl.append(inS, document.createTextNode(':'), inE, document.createTextNode(':'), inP, document.createTextNode(']'));
        const runBtn = makeToolbarBtn('▶ 执行切片', () => {
          startVal = inS.value; endVal = inE.value; stepVal = inP.value;
          onInteract();
          runSliceAnim();
        }, true);
        toolbar.append(ctl, runBtn);

        const presets = [
          ['s[0:6:2]', '0', '6', '2'],
          ['s[-4:]', '-4', '', '1'],
          ['s[::-1]', '', '', '-1'],
          ['s[7:1:-2]', '7', '1', '-2']
        ];
        const pGroup = makeGroup('考题预设');
        presets.forEach(([lbl, a, b, c]) => {
          pGroup.appendChild(makeToolbarBtn(lbl, () => {
            startVal = a; endVal = b; stepVal = c;
            inS.value = a; inE.value = b; inP.value = c;
            onInteract();
            runSliceAnim();
          }));
        });
        toolbar.appendChild(pGroup);
      } else {
        const actG = makeGroup('内存实验');
        actG.appendChild(makeToolbarBtn(mutated ? '已执行 b[0] = 99' : '⚡ 执行 b[0] = 99', () => {
          mutated = true; onInteract(); renderRefSvg();
        }, mutated));
        actG.appendChild(makeToolbarBtn('↺ 重置内存', () => {
          mutated = false; renderRefSvg();
        }));
        toolbar.appendChild(actG);
      }
    }

    function renderSliceSvg(stepProgress) {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 360');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'slice-grid', 28, 'rgba(148,163,184,0.08)');
      addArrowMarker(defs, 'arr-cyan', '#38bdf8', 7);
      el('rect', { width: 860, height: 360, fill: 'url(#slice-grid)' }, svg);

      const { indices, expr } = computeSlice(str, startVal, endVal, stepVal);
      selectedIndices = indices;

      txt(`字符串序列 s = "${str}"   |   当前切片：${expr}`, {
        x: 430, y: 34, 'text-anchor': 'middle', fill: '#e2e8f0', 'font-size': 16, 'font-weight': 700, 'font-family': 'monospace'
      }, svg);

      const boxW = 68, gap = 8, startX = 54, boxY = 104;
      txt('正索引 →', { x: 46, y: 84, 'text-anchor': 'end', fill: '#38bdf8', 'font-size': 11, 'font-family': 'monospace' }, svg);
      txt('负索引 ←', { x: 46, y: 192, 'text-anchor': 'end', fill: '#f59e0b', 'font-size': 11, 'font-family': 'monospace' }, svg);

      const shown = stepProgress < 0 ? indices : indices.slice(0, stepProgress + 1);
      const activePos = stepProgress >= 0 && stepProgress < indices.length ? indices[stepProgress] : -1;

      for (let i = 0; i < str.length; i++) {
        const x = startX + i * (boxW + gap);
        const isPicked = shown.includes(i);
        const isCurrent = i === activePos;

        // 正索引
        txt(String(i), {
          x: x + boxW / 2, y: boxY - 14, 'text-anchor': 'middle',
          fill: isCurrent ? '#34d399' : '#38bdf8', 'font-size': 13, 'font-weight': 700, 'font-family': 'monospace'
        }, svg);

        // 字符方块
        el('rect', {
          x, y: boxY, width: boxW, height: 64, rx: 10,
          fill: isCurrent ? 'rgba(52, 211, 153, 0.34)' : (isPicked ? 'rgba(37, 99, 235, 0.42)' : 'rgba(30, 41, 59, 0.9)'),
          stroke: isCurrent ? '#34d399' : (isPicked ? '#38bdf8' : '#475569'),
          'stroke-width': isCurrent ? 3 : 1.8
        }, svg);

        txt(str[i], {
          x: x + boxW / 2, y: boxY + 41, 'text-anchor': 'middle',
          fill: '#f8fafc', 'font-size': 24, 'font-weight': 800, 'font-family': 'monospace'
        }, svg);

        // 负索引
        txt(String(i - str.length), {
          x: x + boxW / 2, y: boxY + 86, 'text-anchor': 'middle',
          fill: '#fbbf24', 'font-size': 13, 'font-weight': 700, 'font-family': 'monospace'
        }, svg);
      }

      // 步长跳跃弧线
      for (let k = 0; k < shown.length - 1; k++) {
        const i1 = shown[k], i2 = shown[k + 1];
        const x1 = startX + i1 * (boxW + gap) + boxW / 2;
        const x2 = startX + i2 * (boxW + gap) + boxW / 2;
        const midX = (x1 + x2) / 2;
        const arcY = boxY - 34 - Math.min(24, Math.abs(i2 - i1) * 5);
        el('path', {
          d: `M ${x1} ${boxY - 26} Q ${midX} ${arcY} ${x2} ${boxY - 26}`,
          fill: 'none', stroke: '#34d399', 'stroke-width': 2, 'marker-end': 'url(#arr-cyan)'
        }, svg);
      }

      // 提取结果区
      el('rect', { x: 80, y: 236, width: 700, height: 92, rx: 14, fill: 'rgba(15, 23, 42, 0.9)', stroke: 'rgba(56,189,248,0.35)', 'stroke-width': 1.5 }, svg);
      txt('切片输出新序列（按提取顺序）：', { x: 106, y: 262, fill: '#94a3b8', 'font-size': 12.5 }, svg);

      const resChars = shown.map(idx => str[idx]);
      if (resChars.length === 0) {
        txt('""  (空字符串：检查步长方向与起止边界)', { x: 430, y: 302, 'text-anchor': 'middle', fill: '#f87171', 'font-size': 16, 'font-family': 'monospace' }, svg);
      } else {
        const rw = 46, rgap = 8;
        const totalW = resChars.length * (rw + rgap) - rgap;
        const rx0 = Math.max(106, 430 - totalW / 2);
        resChars.forEach((ch, idx) => {
          const rx = rx0 + idx * (rw + rgap);
          el('rect', { x: rx, y: 274, width: rw, height: 40, rx: 8, fill: '#0284c7', stroke: '#7dd3fc', 'stroke-width': 1.6 }, svg);
          txt(ch, { x: rx + rw / 2, y: 301, 'text-anchor': 'middle', fill: '#fff', 'font-size': 18, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        });
      }

      stage.appendChild(svg);
      const finalStr = indices.map(i => str[i]).join('');
      status.innerHTML = `<span>表达式 <strong>${expr}</strong> 提取下标序列：[${indices.join(', ')}]</span><span>最终结果：<strong>"${finalStr}"</strong>（长度 ${finalStr.length}）</span>`;
    }

    function runSliceAnim() {
      stopTimer();
      const { indices } = computeSlice(str, startVal, endVal, stepVal);
      if (indices.length === 0) {
        renderSliceSvg(-1);
        return;
      }
      animIdx = 0;
      renderSliceSvg(0);
      timer = setInterval(() => {
        animIdx++;
        if (animIdx >= indices.length) {
          stopTimer();
          renderSliceSvg(-1);
        } else {
          renderSliceSvg(animIdx);
        }
      }, 420);
    }

    function renderRefSvg() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 360');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'ref-grid', 28, 'rgba(148,163,184,0.08)');
      addArrowMarker(defs, 'arr-ref', '#38bdf8', 8);
      addArrowMarker(defs, 'arr-copy', '#34d399', 8);
      el('rect', { width: 860, height: 360, fill: 'url(#ref-grid)' }, svg);

      txt('Python 可变对象内存模型：b = a（引用共享） vs c = a[:]（切片浅拷贝）', {
        x: 430, y: 34, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 16, 'font-weight': 700
      }, svg);

      // 变量标签区
      const vars = [
        { name: 'a', y: 92, color: '#38bdf8', desc: 'a = [10, 20, 30]' },
        { name: 'b', y: 178, color: '#f59e0b', desc: 'b = a (同地址)' },
        { name: 'c', y: 274, color: '#34d399', desc: 'c = a[:] (新对象)' }
      ];
      vars.forEach(v => {
        el('rect', { x: 64, y: v.y - 24, width: 170, height: 48, rx: 10, fill: 'rgba(30,41,59,0.92)', stroke: v.color, 'stroke-width': 2 }, svg);
        txt(v.name, { x: 90, y: v.y + 6, fill: v.color, 'font-size': 20, 'font-weight': 900, 'font-family': 'monospace' }, svg);
        txt(v.desc, { x: 118, y: v.y + 5, fill: '#cbd5e1', 'font-size': 11.5, 'font-family': 'monospace' }, svg);
      });

      // 堆内存对象 1 (a 与 b 共享)
      const val0 = mutated ? 99 : 10;
      el('rect', {
        x: 380, y: 84, width: 400, height: 106, rx: 14,
        fill: mutated ? 'rgba(239, 68, 68, 0.16)' : 'rgba(37, 99, 235, 0.18)',
        stroke: mutated ? '#f87171' : '#38bdf8', 'stroke-width': 2.2
      }, svg);
      txt('堆内存对象 @0x10A0 （a 与 b 共同指向）', { x: 400, y: 110, fill: mutated ? '#fca5a5' : '#7dd3fc', 'font-size': 12.5, 'font-family': 'monospace' }, svg);
      [val0, 20, 30].forEach((num, idx) => {
        const bx = 408 + idx * 116;
        el('rect', {
          x: bx, y: 124, width: 96, height: 48, rx: 8,
          fill: (idx === 0 && mutated) ? '#dc2626' : '#1e3a8a',
          stroke: (idx === 0 && mutated) ? '#fca5a5' : '#60a5fa', 'stroke-width': 1.8
        }, svg);
        txt(String(num), { x: bx + 48, y: 155, 'text-anchor': 'middle', fill: '#fff', 'font-size': 20, 'font-weight': 800, 'font-family': 'monospace' }, svg);
      });

      // 堆内存对象 2 (c 独立拷贝)
      el('rect', {
        x: 380, y: 224, width: 400, height: 106, rx: 14,
        fill: 'rgba(16, 185, 129, 0.14)', stroke: '#34d399', 'stroke-width': 2.2
      }, svg);
      txt('堆内存对象 @0x20B4 （切片 c = a[:] 新建独立列表）', { x: 400, y: 250, fill: '#6ee7b7', 'font-size': 12.5, 'font-family': 'monospace' }, svg);
      [10, 20, 30].forEach((num, idx) => {
        const bx = 408 + idx * 116;
        el('rect', { x: bx, y: 264, width: 96, height: 48, rx: 8, fill: '#065f46', stroke: '#34d399', 'stroke-width': 1.8 }, svg);
        txt(String(num), { x: bx + 48, y: 295, 'text-anchor': 'middle', fill: '#fff', 'font-size': 20, 'font-weight': 800, 'font-family': 'monospace' }, svg);
      });

      // 引用指针连线
      el('path', { d: 'M 234 92 C 300 92, 310 120, 376 120', fill: 'none', stroke: '#38bdf8', 'stroke-width': 2.5, 'marker-end': 'url(#arr-ref)' }, svg);
      el('path', { d: 'M 234 178 C 300 178, 310 154, 376 154', fill: 'none', stroke: '#f59e0b', 'stroke-width': 2.5, 'marker-end': 'url(#arr-ref)' }, svg);
      el('path', { d: 'M 234 274 L 376 274', fill: 'none', stroke: '#34d399', 'stroke-width': 2.5, 'marker-end': 'url(#arr-copy)' }, svg);

      stage.appendChild(svg);
      status.innerHTML = mutated
        ? `<span>修改 b[0] = 99 后：<strong>a = [99, 20, 30]</strong>（同步改变！）</span><span>独立切片拷贝：<strong>c = [10, 20, 30]</strong>（不受影响）</span>`
        : `<span>当前状态：<strong>a == b == c == [10, 20, 30]</strong>，但 id(a) == id(b) ≠ id(c)</span><span>点击上方按钮体验修改 b[0] 的连锁效应</span>`;
    }

    renderToolbar();
    runSliceAnim();
    registerCleanup('lesson-stage', stopTimer);
  }

  // ==================== 2. 条件分支与循环执行流程 ====================
  function mountPyFlow({ toolbar, stage, status, onInteract }) {
    const trace = [
      { line: 0, node: 'init', i: '-', total: 0, msg: '初始化 total = 0，准备进入 for 循环 range(1, 10)' },
      { line: 1, node: 'loop', i: 1, total: 0, msg: '第 1 轮迭代：取出 i = 1' },
      { line: 2, node: 'even', i: 1, total: 0, msg: '判断 1 % 2 == 0？为 False，不跳过' },
      { line: 4, node: 'add', i: 1, total: 1, msg: '累加 total = 0 + 1 = 1' },
      { line: 5, node: 'chk', i: 1, total: 1, msg: '判断 total(1) > 15？False，继续下一轮' },

      { line: 1, node: 'loop', i: 2, total: 1, msg: '第 2 轮迭代：取出 i = 2' },
      { line: 2, node: 'even', i: 2, total: 1, msg: '判断 2 % 2 == 0？为 True！执行 continue' },
      { line: 3, node: 'cont', i: 2, total: 1, msg: 'continue 直接跳过后续累加，回到循环头' },

      { line: 1, node: 'loop', i: 3, total: 1, msg: '第 3 轮迭代：取出 i = 3' },
      { line: 4, node: 'add', i: 3, total: 4, msg: '3 为奇数，累加 total = 1 + 3 = 4 (≤15)' },

      { line: 1, node: 'loop', i: 4, total: 4, msg: '第 4 轮迭代：i = 4 为偶数，continue 跳过' },
      { line: 3, node: 'cont', i: 4, total: 4, msg: 'continue 跳过偶数 4' },

      { line: 1, node: 'loop', i: 5, total: 4, msg: '第 5 轮迭代：取出 i = 5' },
      { line: 4, node: 'add', i: 5, total: 9, msg: '5 为奇数，累加 total = 4 + 5 = 9 (≤15)' },

      { line: 1, node: 'loop', i: 6, total: 9, msg: '第 6 轮迭代：i = 6 为偶数，continue 跳过' },
      { line: 3, node: 'cont', i: 6, total: 9, msg: 'continue 跳过偶数 6' },

      { line: 1, node: 'loop', i: 7, total: 9, msg: '第 7 轮迭代：取出 i = 7' },
      { line: 4, node: 'add', i: 7, total: 16, msg: '7 为奇数，累加 total = 9 + 7 = 16' },
      { line: 5, node: 'chk', i: 7, total: 16, msg: '判断 total(16) > 15？为 True！触发 break' },
      { line: 6, node: 'brk', i: 7, total: 16, msg: 'break 立即跳出整个 for 循环！i 停留在 7' },
      { line: 7, node: 'end', i: 7, total: 16, msg: '输出最终结果：total = 16, last i = 7' }
    ];

    const codeLines = [
      'total = 0',
      'for i in range(1, 10):',
      '    if i % 2 == 0:',
      '        continue',
      '    total += i',
      '    if total > 15:',
      '        break',
      'print(total, i)'
    ];

    let step = 0;
    let playing = false;
    let timer = null;

    function stop() {
      playing = false;
      if (timer) { clearInterval(timer); timer = null; }
      updatePlayBtn();
    }

    let playBtn;
    function updatePlayBtn() {
      if (playBtn) playBtn.textContent = playing ? '⏸ 暂停' : '▶ 自动播放';
    }

    toolbar.innerHTML = '';
    playBtn = makeToolbarBtn('▶ 自动播放', () => {
      onInteract();
      if (playing) { stop(); return; }
      if (step >= trace.length - 1) step = 0;
      playing = true; updatePlayBtn();
      timer = setInterval(() => {
        step++;
        render();
        if (step >= trace.length - 1) stop();
      }, 850);
    }, true);
    toolbar.append(
      playBtn,
      makeToolbarBtn('⏭ 单步执行', () => { stop(); onInteract(); step = Math.min(trace.length - 1, step + 1); render(); }),
      makeToolbarBtn('⏮ 上一步', () => { stop(); step = Math.max(0, step - 1); render(); }),
      makeToolbarBtn('↺ 重置', () => { stop(); step = 0; render(); })
    );

    function render() {
      const cur = trace[step];
      stage.innerHTML = '';
      const svg = createSvg('0 0 880 390');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'flow-grid', 26, 'rgba(148,163,184,0.07)');
      addArrowMarker(defs, 'f-arr', '#64748b', 7);
      addArrowMarker(defs, 'f-arr-hi', '#34d399', 7);
      el('rect', { width: 880, height: 390, fill: 'url(#flow-grid)' }, svg);

      // 左侧流程图
      function nodeBox(id, x, y, w, h, label, shape = 'rect') {
        const active = cur.node === id;
        const fill = active ? 'rgba(14, 165, 233, 0.35)' : 'rgba(30, 41, 59, 0.9)';
        const stroke = active ? '#34d399' : '#475569';
        const sw = active ? 2.8 : 1.6;
        if (shape === 'diamond') {
          const pts = `${x},${y - h / 2} ${x + w / 2},${y} ${x},${y + h / 2} ${x - w / 2},${y}`;
          el('polygon', { points: pts, fill, stroke, 'stroke-width': sw }, svg);
        } else {
          el('rect', { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: shape === 'pill' ? 20 : 8, fill, stroke, 'stroke-width': sw }, svg);
        }
        txt(label, { x, y: y + 4, 'text-anchor': 'middle', fill: active ? '#fff' : '#cbd5e1', 'font-size': 12.5, 'font-weight': 700, 'font-family': 'monospace' }, svg);
      }

      // 流程连线
      el('line', { x1: 210, y1: 52, x2: 210, y2: 76, stroke: '#64748b', 'stroke-width': 2, 'marker-end': 'url(#f-arr)' }, svg);
      el('line', { x1: 210, y1: 112, x2: 210, y2: 140, stroke: '#64748b', 'stroke-width': 2, 'marker-end': 'url(#f-arr)' }, svg);
      el('line', { x1: 210, y1: 196, x2: 210, y2: 222, stroke: '#64748b', 'stroke-width': 2, 'marker-end': 'url(#f-arr)' }, svg);
      el('line', { x1: 210, y1: 258, x2: 210, y2: 284, stroke: '#64748b', 'stroke-width': 2, 'marker-end': 'url(#f-arr)' }, svg);

      // continue 旁路（左侧回环）
      const contActive = cur.node === 'cont';
      el('path', {
        d: 'M 122 168 L 54 168 L 54 94 L 116 94',
        fill: 'none', stroke: contActive ? '#fbbf24' : '#64748b', 'stroke-width': contActive ? 3 : 1.8, 'stroke-dasharray': contActive ? 'none' : '5 4',
        'marker-end': contActive ? 'url(#f-arr-hi)' : 'url(#f-arr)'
      }, svg);
      txt('True: continue', { x: 60, y: 156, fill: contActive ? '#fbbf24' : '#94a3b8', 'font-size': 10.5, 'font-family': 'monospace' }, svg);

      // 正常循环回环（右侧）
      el('path', {
        d: 'M 296 312 L 368 312 L 368 94 L 304 94',
        fill: 'none', stroke: '#64748b', 'stroke-width': 1.8, 'marker-end': 'url(#f-arr)'
      }, svg);
      txt('False: 下一轮', { x: 304, y: 304, fill: '#94a3b8', 'font-size': 10.5 }, svg);

      // break 跳出连线
      const brkActive = cur.node === 'brk' || cur.node === 'end';
      el('line', {
        x1: 210, y1: 340, x2: 210, y2: 356,
        stroke: brkActive ? '#f87171' : '#64748b', 'stroke-width': brkActive ? 3 : 2, 'marker-end': 'url(#f-arr)'
      }, svg);
      txt('True: break', { x: 222, y: 352, fill: brkActive ? '#f87171' : '#94a3b8', 'font-size': 10.5, 'font-family': 'monospace' }, svg);

      nodeBox('init', 210, 34, 150, 34, 'total = 0', 'pill');
      nodeBox('loop', 210, 94, 184, 36, 'for i in range(1,10)', 'rect');
      nodeBox('even', 210, 168, 176, 56, 'i % 2 == 0 ?', 'diamond');
      nodeBox('add', 210, 240, 150, 36, 'total += i', 'rect');
      nodeBox('chk', 210, 312, 172, 56, 'total > 15 ?', 'diamond');
      nodeBox('end', 210, 372, 170, 30, 'print(total, i)', 'pill');

      // 右侧代码同步高亮窗 + 实时变量面板
      const codeX = 430;
      el('rect', { x: codeX, y: 20, width: 420, height: 228, rx: 12, fill: 'rgba(15, 23, 42, 0.92)', stroke: 'rgba(56,189,248,0.35)', 'stroke-width': 1.4 }, svg);
      txt('Python 代码单步追踪', { x: codeX + 16, y: 44, fill: '#38bdf8', 'font-size': 12.5, 'font-weight': 700 }, svg);

      el('rect', { x: codeX + 10, y: 54 + cur.line * 23, width: 400, height: 22, rx: 5, fill: 'rgba(52, 211, 153, 0.22)' }, svg);
      codeLines.forEach((ln, idx) => {
        const isCur = idx === cur.line;
        txt(`${idx + 1}  ${ln}`, {
          x: codeX + 18, y: 69 + idx * 23,
          fill: isCur ? '#34d399' : '#cbd5e1', 'font-size': 13, 'font-weight': isCur ? 800 : 400, 'font-family': 'monospace'
        }, svg);
      });

      // 变量监视面板
      el('rect', { x: codeX, y: 266, width: 420, height: 108, rx: 12, fill: 'rgba(30, 41, 59, 0.9)', stroke: 'rgba(251,191,36,0.35)', 'stroke-width': 1.4 }, svg);
      txt('实时内存变量监视表', { x: codeX + 16, y: 290, fill: '#fbbf24', 'font-size': 12.5, 'font-weight': 700 }, svg);

      const vars = [
        { k: '当前循环变量 i', v: String(cur.i), c: '#38bdf8' },
        { k: '累加器 total', v: String(cur.total), c: '#34d399' },
        { k: '执行进度', v: `${step + 1} / ${trace.length}`, c: '#fbbf24' }
      ];
      vars.forEach((item, idx) => {
        const vx = codeX + 16 + idx * 134;
        el('rect', { x: vx, y: 304, width: 122, height: 56, rx: 8, fill: '#0f172a', stroke: 'rgba(148,163,184,0.2)' }, svg);
        txt(item.k, { x: vx + 61, y: 322, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 10.5 }, svg);
        txt(item.v, { x: vx + 61, y: 348, 'text-anchor': 'middle', fill: item.c, 'font-size': 20, 'font-weight': 800, 'font-family': 'monospace' }, svg);
      });

      stage.appendChild(svg);
      status.innerHTML = `<span>步骤 <strong>#${step + 1}</strong>：${cur.msg}</span><span>变量状态：<strong>i = ${cur.i}</strong>, <strong>total = ${cur.total}</strong></span>`;
    }

    render();
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 3. 函数调用栈与递归原理 ====================
  function mountPyRecursion({ toolbar, stage, status, onInteract }) {
    let nVal = 4;
    let steps = [];
    let idx = 0;
    let timer = null;

    function buildFactorialSteps(n) {
      const list = [];
      const stack = [];
      const results = {};
      function rec(k) {
        stack.push({ k, state: 'calling', ret: null });
        list.push({
          phase: '递推压栈 (Push)',
          stack: stack.map(x => ({ ...x })),
          results: { ...results },
          activeK: k,
          msg: k <= 1 ? `调用 fact(${k})，触发递归出口条件 k <= 1！` : `调用 fact(${k})，压入新栈帧，等待 fact(${k - 1}) 返回...`
        });
        if (k <= 1) {
          results[k] = 1;
          stack[stack.length - 1].state = 'returning';
          stack[stack.length - 1].ret = 1;
          list.push({
            phase: '触发出口返回',
            stack: stack.map(x => ({ ...x })),
            results: { ...results },
            activeK: k,
            msg: `fact(1) 直接返回 1，准备弹栈回溯`
          });
          stack.pop();
          return 1;
        }
        const sub = rec(k - 1);
        const ans = k * sub;
        results[k] = ans;
        stack[stack.length - 1].state = 'returning';
        stack[stack.length - 1].ret = ans;
        list.push({
          phase: '回归弹栈 (Pop)',
          stack: stack.map(x => ({ ...x })),
          results: { ...results },
          activeK: k,
          msg: `fact(${k}) 收到子调用结果 ${sub}，计算 ${k} × ${sub} = ${ans} 并弹栈返回`
        });
        stack.pop();
        return ans;
      }
      rec(n);
      list.push({
        phase: '递归完成',
        stack: [],
        results: { ...results },
        activeK: null,
        msg: `全部栈帧弹出完毕！最终返回值 fact(${n}) = ${results[n]}`
      });
      return list;
    }

    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function setup(n) {
      stop();
      nVal = n;
      steps = buildFactorialSteps(n);
      idx = 0;
      render();
    }

    toolbar.innerHTML = '';
    const nGroup = makeGroup('参数 n =');
    [3, 4, 5].forEach(v => {
      nGroup.appendChild(makeToolbarBtn(`fact(${v})`, () => { onInteract(); setup(v); }));
    });
    toolbar.append(
      nGroup,
      makeToolbarBtn('▶ 播放递归', () => {
        stop(); onInteract();
        if (idx >= steps.length - 1) idx = 0;
        timer = setInterval(() => {
          idx++;
          render();
          if (idx >= steps.length - 1) stop();
        }, 900);
      }, true),
      makeToolbarBtn('⏭ 单步', () => { stop(); onInteract(); idx = Math.min(steps.length - 1, idx + 1); render(); }),
      makeToolbarBtn('↺ 重置', () => { stop(); idx = 0; render(); })
    );

    function render() {
      const cur = steps[idx];
      stage.innerHTML = '';
      const svg = createSvg('0 0 880 380');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'rec-grid', 26, 'rgba(148,163,184,0.07)');
      addArrowMarker(defs, 'rec-down', '#38bdf8', 7);
      addArrowMarker(defs, 'rec-up', '#34d399', 7);
      el('rect', { width: 880, height: 380, fill: 'url(#rec-grid)' }, svg);

      // 左侧：内存调用栈（自底向上压栈）
      txt('函数调用栈 Call Stack (LIFO)', { x: 210, y: 34, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 15, 'font-weight': 800 }, svg);
      el('path', { d: 'M 78 58 L 78 346 L 342 346 L 342 58', fill: 'none', stroke: '#475569', 'stroke-width': 3 }, svg);
      txt('栈底 (Stack Base)', { x: 210, y: 368, 'text-anchor': 'middle', fill: '#64748b', 'font-size': 11 }, svg);

      cur.stack.forEach((frame, i) => {
        const y = 290 - i * 54;
        const isTop = i === cur.stack.length - 1;
        const isRet = frame.state === 'returning';
        el('rect', {
          x: 92, y, width: 236, height: 46, rx: 8,
          fill: isRet ? 'rgba(16, 185, 129, 0.3)' : (isTop ? 'rgba(37, 99, 235, 0.42)' : 'rgba(30, 41, 59, 0.92)'),
          stroke: isRet ? '#34d399' : (isTop ? '#38bdf8' : '#475569'),
          'stroke-width': isTop ? 2.5 : 1.5
        }, svg);
        txt(`fact(n = ${frame.k})`, { x: 112, y: y + 28, fill: '#f8fafc', 'font-size': 14, 'font-weight': 700, 'font-family': 'monospace' }, svg);
        const tagText = isRet ? `返回 ${frame.ret} ↑` : (frame.k <= 1 ? '递归出口' : `等 fact(${frame.k - 1})`);
        txt(tagText, { x: 314, y: y + 28, 'text-anchor': 'end', fill: isRet ? '#34d399' : '#fbbf24', 'font-size': 12, 'font-family': 'monospace' }, svg);
      });

      // 右侧：递推与回归链条可视化
      txt('递推（展开）与 回归（回溯求值）过程', { x: 620, y: 34, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': 15, 'font-weight': 800 }, svg);
      for (let k = nVal; k >= 1; k--) {
        const row = nVal - k;
        const y = 76 + row * 58;
        const inStack = cur.stack.some(f => f.k === k);
        const solved = cur.results[k] !== undefined;
        const isAct = cur.activeK === k;

        el('rect', {
          x: 460, y: y - 18, width: 150, height: 38, rx: 10,
          fill: isAct ? '#0284c7' : (solved ? 'rgba(16,185,129,0.22)' : (inStack ? 'rgba(37,99,235,0.22)' : 'rgba(30,41,59,0.5)')),
          stroke: isAct ? '#7dd3fc' : (solved ? '#34d399' : '#475569'), 'stroke-width': isAct ? 2.5 : 1.5
        }, svg);
        txt(`fact(${k})`, { x: 535, y: y + 6, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15, 'font-weight': 800, 'font-family': 'monospace' }, svg);

        if (k > 1) {
          el('line', { x1: 500, y1: y + 20, x2: 500, y2: y + 36, stroke: '#38bdf8', 'stroke-width': 2, 'marker-end': 'url(#rec-down)' }, svg);
          el('line', { x1: 570, y1: y + 38, x2: 570, y2: y + 22, stroke: solved ? '#34d399' : '#475569', 'stroke-width': 2, 'marker-end': 'url(#rec-up)' }, svg);
        }

        // 返回结果标注
        el('rect', { x: 642, y: y - 16, width: 196, height: 34, rx: 8, fill: 'rgba(15,23,42,0.82)', stroke: 'rgba(148,163,184,0.25)' }, svg);
        const exprText = solved
          ? (k === 1 ? 'return 1' : `${k} × ${cur.results[k - 1]} = ${cur.results[k]}`)
          : (inStack ? '等待下层返回...' : '未调用');
        txt(exprText, { x: 740, y: y + 6, 'text-anchor': 'middle', fill: solved ? '#34d399' : '#94a3b8', 'font-size': 13, 'font-family': 'monospace' }, svg);
      }

      stage.appendChild(svg);
      status.innerHTML = `<span>阶段：<strong>${cur.phase}</strong> — ${cur.msg}</span><span>当前栈深度：<strong>${cur.stack.length}</strong></span>`;
    }

    setup(4);
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 4. 数组与链表（浙江二维列表模拟链表） ====================
  function mountDsLinkedList({ toolbar, stage, status, onInteract }) {
    let nodes = [];
    let head = 0;
    let highlightIdx = -1;
    let actionMsg = '点击上方按钮观察“指针重定向”与二维列表 data[p][1] 同步变化';
    let timer = null;

    function resetData() {
      if (timer) { clearInterval(timer); timer = null; }
      nodes = [
        { val: 'A', next: 2 },
        { val: 'C', next: 3 },
        { val: 'B', next: 1 },
        { val: 'D', next: -1 }
      ];
      head = 0;
      highlightIdx = -1;
      actionMsg = '初始逻辑链表：A(0) → B(2) → C(1) → D(3) → -1（注意物理下标与逻辑顺序不同！）';
      render();
    }

    function getOrder() {
      const order = [];
      let p = head;
      let guard = 0;
      while (p !== -1 && guard < 12 && nodes[p]) {
        order.push(p);
        p = nodes[p].next;
        guard++;
      }
      return order;
    }

    function runTraverse() {
      if (timer) clearInterval(timer);
      onInteract();
      const order = getOrder();
      let k = 0;
      highlightIdx = order[0];
      actionMsg = `从 head=${head} 开始沿 next 指针遍历：当前访问下标 ${order[0]} ('${nodes[order[0]].val}')`;
      render();
      timer = setInterval(() => {
        k++;
        if (k >= order.length) {
          clearInterval(timer); timer = null;
          highlightIdx = -1;
          actionMsg = `遍历完成！逻辑序列：${order.map(i => `${nodes[i].val}(${i})`).join(' → ')} → -1`;
          render();
          return;
        }
        highlightIdx = order[k];
        actionMsg = `沿指针跳转至下标 ${order[k]} ('${nodes[order[k]].val}')，其 next = ${nodes[order[k]].next}`;
        render();
      }, 700);
    }

    function insertAfterB() {
      if (timer) clearInterval(timer);
      onInteract();
      if (nodes.some(n => n.val === 'X')) {
        actionMsg = '节点 X 已插入，可点击“重置链表”重新演示！';
        render(); return;
      }
      const bIdx = nodes.findIndex(n => n.val === 'B');
      const newIdx = nodes.length;
      nodes.push({ val: 'X', next: -1 });
      highlightIdx = newIdx;
      actionMsg = `步骤 1/2（先连后）：data[${newIdx}][1] = data[${bIdx}][1]（让 X 指向 B 原来的后继 ${nodes[bIdx].next}）`;
      nodes[newIdx].next = nodes[bIdx].next;
      render();

      timer = setTimeout(() => {
        nodes[bIdx].next = newIdx;
        highlightIdx = bIdx;
        actionMsg = `步骤 2/2（再断前）：data[${bIdx}][1] = ${newIdx}（让 B 指向 X）— 插入完成，无需移动任何数组元素！`;
        render();
      }, 1100);
    }

    function deleteC() {
      if (timer) clearInterval(timer);
      onInteract();
      const order = getOrder();
      const cPos = order.findIndex(idx => nodes[idx].val === 'C');
      if (cPos <= 0) {
        actionMsg = '节点 C 已不在链表中，可点击“重置链表”重新体验！';
        render(); return;
      }
      const prevIdx = order[cPos - 1];
      const cIdx = order[cPos];
      const nextAfterC = nodes[cIdx].next;
      nodes[prevIdx].next = nextAfterC;
      highlightIdx = prevIdx;
      actionMsg = `删除节点 C(${cIdx})：令前驱 ${nodes[prevIdx].val}(${prevIdx}) 的指针域 data[${prevIdx}][1] = ${nextAfterC}，直接绕过 C！`;
      render();
    }

    toolbar.innerHTML = '';
    toolbar.append(
      makeToolbarBtn('▶ 沿指针遍历', runTraverse, true),
      makeToolbarBtn('➕ 在 B 后插入 X（两步动画）', insertAfterB),
      makeToolbarBtn('✂ 删除节点 C', deleteC),
      makeToolbarBtn('↺ 重置链表', resetData)
    );

    function render() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 880 390');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'll-grid', 26, 'rgba(148,163,184,0.07)');
      addArrowMarker(defs, 'll-arr', '#38bdf8', 7);
      addArrowMarker(defs, 'll-arr-hi', '#34d399', 8);
      el('rect', { width: 880, height: 390, fill: 'url(#ll-grid)' }, svg);

      // 上半区：逻辑链式结构
      txt('① 逻辑链表视图（按 head 指针串联）', { x: 26, y: 30, fill: '#38bdf8', 'font-size': 13.5, 'font-weight': 800 }, svg);
      const order = getOrder();

      // head 标记
      el('rect', { x: 24, y: 74, width: 68, height: 34, rx: 8, fill: '#0284c7' }, svg);
      txt(`head=${head}`, { x: 58, y: 95, 'text-anchor': 'middle', fill: '#fff', 'font-size': 12, 'font-weight': 800, 'font-family': 'monospace' }, svg);
      if (order.length > 0) {
        el('line', { x1: 92, y1: 91, x2: 122, y2: 91, stroke: '#38bdf8', 'stroke-width': 2.2, 'marker-end': 'url(#ll-arr)' }, svg);
      }

      const nodeW = 104, nodeGap = 40;
      order.forEach((physIdx, seqIdx) => {
        const x = 128 + seqIdx * (nodeW + nodeGap);
        const y = 62;
        const n = nodes[physIdx];
        const isHi = physIdx === highlightIdx;

        // 物理下标角标
        txt(`下标 ${physIdx}`, { x: x + nodeW / 2, y: y - 8, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 11, 'font-family': 'monospace' }, svg);
        // 数据域 + 指针域双格
        el('rect', {
          x, y, width: nodeW, height: 56, rx: 9,
          fill: isHi ? 'rgba(52,211,153,0.28)' : 'rgba(30,41,59,0.92)',
          stroke: isHi ? '#34d399' : '#38bdf8', 'stroke-width': isHi ? 2.8 : 1.8
        }, svg);
        el('line', { x1: x + 56, y1: y, x2: x + 56, y2: y + 56, stroke: 'rgba(148,163,184,0.35)', 'stroke-width': 1.5 }, svg);
        txt(n.val, { x: x + 28, y: y + 36, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 20, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        txt(String(n.next), { x: x + 80, y: y + 35, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': 15, 'font-weight': 700, 'font-family': 'monospace' }, svg);

        if (seqIdx < order.length - 1) {
          el('line', {
            x1: x + nodeW, y1: y + 28, x2: x + nodeW + nodeGap - 6, y2: y + 28,
            stroke: isHi ? '#34d399' : '#38bdf8', 'stroke-width': 2.2,
            'marker-end': isHi ? 'url(#ll-arr-hi)' : 'url(#ll-arr)'
          }, svg);
        } else {
          txt('NULL (-1)', { x: x + nodeW + 14, y: y + 33, fill: '#f87171', 'font-size': 12, 'font-weight': 700, 'font-family': 'monospace' }, svg);
        }
      });

      // 下半区：浙江选考二维列表内存表
      txt('② 浙江选考经典：Python 二维列表物理存储 data = [[数据域, 指针域], ...]', { x: 26, y: 186, fill: '#fbbf24', 'font-size': 13.5, 'font-weight': 800 }, svg);

      const startX = 64, cellW = 140;
      nodes.forEach((n, physIdx) => {
        const x = startX + physIdx * (cellW + 14);
        const inChain = order.includes(physIdx);
        const isHi = physIdx === highlightIdx;
        el('rect', {
          x, y: 212, width: cellW, height: 130, rx: 10,
          fill: !inChain ? 'rgba(239,68,68,0.1)' : (isHi ? 'rgba(52,211,153,0.2)' : 'rgba(15,23,42,0.88)'),
          stroke: !inChain ? '#ef4444' : (isHi ? '#34d399' : '#475569'),
          'stroke-width': isHi ? 2.4 : 1.5,
          'stroke-dasharray': inChain ? 'none' : '5 4'
        }, svg);

        txt(`data[${physIdx}]`, { x: x + cellW / 2, y: 234, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 12.5, 'font-weight': 700, 'font-family': 'monospace' }, svg);
        el('line', { x1: x + 10, y1: 244, x2: x + cellW - 10, y2: 244, stroke: 'rgba(148,163,184,0.2)' }, svg);
        txt(`值 [0]: "${n.val}"`, { x: x + 16, y: 274, fill: '#f8fafc', 'font-size': 14, 'font-family': 'monospace' }, svg);
        txt(`链 [1]: ${n.next}`, { x: x + 16, y: 304, fill: '#fbbf24', 'font-size': 14, 'font-weight': 700, 'font-family': 'monospace' }, svg);
        txt(inChain ? '✓ 在链表中' : '✘ 已逻辑脱离', { x: x + cellW / 2, y: 330, 'text-anchor': 'middle', fill: inChain ? '#34d399' : '#f87171', 'font-size': 11 }, svg);
      });

      stage.appendChild(svg);
      status.innerHTML = `<span>${actionMsg}</span><span>逻辑序列：<strong>${order.map(i => nodes[i].val).join(' → ')}</strong></span>`;
    }

    resetData();
    registerCleanup('lesson-stage', () => { if (timer) clearInterval(timer); });
  }

  // ==================== 5. 栈（LIFO）与循环队列（FIFO） ====================
  function mountDsStackQueue({ toolbar, stage, status, onInteract }) {
    let tab = 'stack'; // 'stack' | 'queue'
    const stackMax = 5;
    let stack = ['10', '25'];
    let stackCounter = 3;
    let lastOp = '初始栈中有 2 个元素，top = 1（指向栈顶）';

    // 循环队列容量 6（预留 1 位判满，最多存 5 个）
    const qCap = 6;
    let qArr = ['J1', 'J2', '', '', '', ''];
    let head = 0, tail = 2;
    let jobNum = 3;
    let qOp = '循环队列容量 n=6，初始 head=0, tail=2，当前元素数 = (2-0+6)%6 = 2';

    function renderToolbar() {
      toolbar.innerHTML = '';
      const sw = makeGroup();
      sw.appendChild(makeToolbarBtn('栈 Stack (LIFO)', () => { tab = 'stack'; renderToolbar(); render(); }, tab === 'stack'));
      sw.appendChild(makeToolbarBtn('循环队列 Circular Queue (FIFO)', () => { tab = 'queue'; renderToolbar(); render(); }, tab === 'queue'));
      toolbar.appendChild(sw);

      if (tab === 'stack') {
        toolbar.append(
          makeToolbarBtn('⬇ 入栈 Push', () => {
            onInteract();
            if (stack.length >= stackMax) { lastOp = '⚠ 栈溢出 (Stack Overflow)：top 已达最大下标 4！'; render(); return; }
            const val = String(10 * stackCounter + Math.floor(Math.random() * 9));
            stackCounter++;
            stack.push(val);
            lastOp = `入栈 Push(${val})：先 top += 1 → ${stack.length - 1}，再 st[${stack.length - 1}] = ${val}`;
            render();
          }, true),
          makeToolbarBtn('⬆ 出栈 Pop', () => {
            onInteract();
            if (stack.length === 0) { lastOp = '⚠ 栈空 (top == -1)，无法继续出栈！'; render(); return; }
            const v = stack.pop();
            lastOp = `出栈 Pop() → 返回栈顶元素 ${v}，随后 top -= 1 → ${stack.length - 1}`;
            render();
          }),
          makeToolbarBtn('↺ 重置栈', () => { stack = ['10', '25']; lastOp = '已重置栈状态'; render(); })
        );
      } else {
        toolbar.append(
          makeToolbarBtn('➕ 入队 Enqueue', () => {
            onInteract();
            if ((tail + 1) % qCap === head) {
              qOp = `⚠ 队满！(tail+1)%${qCap} == head (${head})，无法入队（预留 1 空位防空满混淆）`;
              render(); return;
            }
            const item = 'J' + (jobNum++);
            qArr[tail] = item;
            const oldT = tail;
            tail = (tail + 1) % qCap;
            qOp = `入队 ${item} 放入 q[${oldT}]，队尾指针 tail = (${oldT}+1)%${qCap} = ${tail}`;
            render();
          }, true),
          makeToolbarBtn('➖ 出队 Dequeue', () => {
            onInteract();
            if (head === tail) { qOp = '⚠ 队空 (head == tail)，没有可出队元素！'; render(); return; }
            const item = qArr[head];
            qArr[head] = '';
            const oldH = head;
            head = (head + 1) % qCap;
            qOp = `队首 ${item} 从 q[${oldH}] 出队，head = (${oldH}+1)%${qCap} = ${head}`;
            render();
          }),
          makeToolbarBtn('↺ 重置队列', () => {
            qArr = ['J1', 'J2', '', '', '', '']; head = 0; tail = 2; jobNum = 3;
            qOp = '已重置循环队列'; render();
          })
        );
      }
    }

    function render() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 370');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'sq-grid', 26, 'rgba(148,163,184,0.07)');
      addArrowMarker(defs, 'sq-arr', '#34d399', 8);
      addArrowMarker(defs, 'sq-arr-y', '#fbbf24', 8);
      el('rect', { width: 860, height: 370, fill: 'url(#sq-grid)' }, svg);

      if (tab === 'stack') {
        const topIdx = stack.length - 1;
        txt('栈（Stack）后进先出 LIFO 原理演示', { x: 240, y: 34, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 16, 'font-weight': 800 }, svg);
        // 栈筒
        el('path', { d: 'M 150 64 L 150 326 L 330 326 L 330 64', fill: 'none', stroke: '#64748b', 'stroke-width': 3.5 }, svg);

        for (let i = 0; i < stackMax; i++) {
          const y = 274 - i * 50;
          const hasVal = i < stack.length;
          const isTop = i === topIdx;
          txt(`[${i}]`, { x: 132, y: y + 29, 'text-anchor': 'end', fill: '#94a3b8', 'font-size': 13, 'font-family': 'monospace' }, svg);
          el('rect', {
            x: 162, y, width: 156, height: 42, rx: 8,
            fill: isTop ? 'rgba(52, 211, 153, 0.35)' : (hasVal ? 'rgba(37, 99, 235, 0.38)' : 'rgba(30, 41, 59, 0.45)'),
            stroke: isTop ? '#34d399' : (hasVal ? '#38bdf8' : 'rgba(148,163,184,0.2)'),
            'stroke-width': isTop ? 2.5 : 1.4
          }, svg);
          if (hasVal) {
            txt(stack[i], { x: 240, y: y + 27, 'text-anchor': 'middle', fill: '#fff', 'font-size': 18, 'font-weight': 800, 'font-family': 'monospace' }, svg);
          }
        }

        // top 指针
        const topY = topIdx >= 0 ? (295 - topIdx * 50) : 336;
        el('line', { x1: 408, y1: topY, x2: 338, y2: topY, stroke: '#34d399', 'stroke-width': 2.6, 'marker-end': 'url(#sq-arr)' }, svg);
        el('rect', { x: 412, y: topY - 16, width: 110, height: 32, rx: 8, fill: '#065f46', stroke: '#34d399' }, svg);
        txt(`top = ${topIdx}`, { x: 467, y: topY + 5, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13.5, 'font-weight': 800, 'font-family': 'monospace' }, svg);

        // 右侧选考规则卡
        el('rect', { x: 550, y: 66, width: 280, height: 258, rx: 14, fill: 'rgba(15, 23, 42, 0.88)', stroke: 'rgba(56,189,248,0.32)' }, svg);
        txt('浙江选考栈核心公式', { x: 572, y: 98, fill: '#38bdf8', 'font-size': 14, 'font-weight': 800 }, svg);
        const infoLines = [
          `当前栈顶指针：top = ${topIdx}`,
          `栈内元素个数：top + 1 = ${stack.length}`,
          `栈空判断：top == -1  (${topIdx === -1 ? 'True' : 'False'})`,
          `栈满判断：top == 4   (${topIdx === 4 ? 'True' : 'False'})`,
          '',
          '出栈口诀：',
          '最后入栈的元素最先弹出！',
          '如 1,2,3 进栈 → 不可出 3,1,2'
        ];
        infoLines.forEach((ln, i) => {
          txt(ln, { x: 572, y: 132 + i * 23, fill: i >= 5 ? '#fbbf24' : '#cbd5e1', 'font-size': 12.5, 'font-family': 'monospace' }, svg);
        });

        stage.appendChild(svg);
        status.innerHTML = `<span>${lastOp}</span><span>栈状态：<strong>[${stack.join(', ')}]</strong> | top = <strong>${topIdx}</strong></span>`;
      } else {
        // 循环队列环形 SVG 图
        const cx = 245, cy = 190, outerR = 128, innerR = 72;
        txt('循环队列（环形数组模拟，n = 6）', { x: cx, y: 30, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 15.5, 'font-weight': 800 }, svg);

        const len = (tail - head + qCap) % qCap;
        const isFull = (tail + 1) % qCap === head;
        const isEmpty = head === tail;

        for (let i = 0; i < qCap; i++) {
          const a0 = -Math.PI / 2 + (i * 2 * Math.PI) / qCap;
          const a1 = a0 + (2 * Math.PI) / qCap;
          const midA = (a0 + a1) / 2;

          const x0o = cx + Math.cos(a0) * outerR, y0o = cy + Math.sin(a0) * outerR;
          const x1o = cx + Math.cos(a1) * outerR, y1o = cy + Math.sin(a1) * outerR;
          const x1i = cx + Math.cos(a1) * innerR, y1i = cy + Math.sin(a1) * innerR;
          const x0i = cx + Math.cos(a0) * innerR, y0i = cy + Math.sin(a0) * innerR;

          const occupied = qArr[i] !== '';
          const d = `M ${x0o} ${y0o} A ${outerR} ${outerR} 0 0 1 ${x1o} ${y1o} L ${x1i} ${y1i} A ${innerR} ${innerR} 0 0 0 ${x0i} ${y0i} Z`;
          el('path', {
            d,
            fill: occupied ? 'rgba(37, 99, 235, 0.45)' : 'rgba(30, 41, 59, 0.78)',
            stroke: occupied ? '#38bdf8' : '#475569',
            'stroke-width': 2
          }, svg);

          const tx = cx + Math.cos(midA) * ((outerR + innerR) / 2);
          const ty = cy + Math.sin(midA) * ((outerR + innerR) / 2);
          txt(qArr[i] || '空', { x: tx, y: ty + 5, 'text-anchor': 'middle', fill: occupied ? '#fff' : '#64748b', 'font-size': 14, 'font-weight': 800, 'font-family': 'monospace' }, svg);

          const ix = cx + Math.cos(midA) * (outerR + 20);
          const iy = cy + Math.sin(midA) * (outerR + 20);
          txt(`[${i}]`, { x: ix, y: iy + 4, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 12, 'font-family': 'monospace' }, svg);
        }

        // head & tail 指针箭头
        function drawRingPtr(slotIdx, label, color, markerId, radOffset) {
          const midA = -Math.PI / 2 + ((slotIdx + 0.5) * 2 * Math.PI) / qCap + radOffset;
          const rStart = innerR - 32;
          const rEnd = innerR - 4;
          el('line', {
            x1: cx + Math.cos(midA) * rStart, y1: cy + Math.sin(midA) * rStart,
            x2: cx + Math.cos(midA) * rEnd, y2: cy + Math.sin(midA) * rEnd,
            stroke: color, 'stroke-width': 2.5, 'marker-end': `url(#${markerId})`
          }, svg);
        }
        drawRingPtr(head, 'H', '#34d399', 'sq-arr', -0.09);
        drawRingPtr(tail, 'T', '#fbbf24', 'sq-arr-y', 0.09);

        txt(`len = ${len}`, { x: cx, y: cy + 5, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 16, 'font-weight': 800, 'font-family': 'monospace' }, svg);

        // 右侧状态面板
        el('rect', { x: 470, y: 54, width: 356, height: 274, rx: 14, fill: 'rgba(15, 23, 42, 0.9)', stroke: 'rgba(56,189,248,0.3)' }, svg);
        txt('循环队列实时状态（取模防假溢出）', { x: 492, y: 86, fill: '#38bdf8', 'font-size': 14, 'font-weight': 800 }, svg);
        const rows = [
          [`队首指针 head (绿箭头)`, `${head}`, '#34d399'],
          [`队尾指针 tail (黄箭头)`, `${tail}`, '#fbbf24'],
          [`长度 (tail-head+6)%6`, `${len} / 5`, '#38bdf8'],
          [`队空 (head == tail)`, isEmpty ? 'True (空)' : 'False', isEmpty ? '#f87171' : '#94a3b8'],
          [`队满 ((tail+1)%6 == head)`, isFull ? 'True (满!)' : 'False', isFull ? '#f87171' : '#94a3b8']
        ];
        rows.forEach(([k, v, c], idx) => {
          const y = 122 + idx * 38;
          txt(k, { x: 492, y, fill: '#cbd5e1', 'font-size': 12.5, 'font-family': 'monospace' }, svg);
          txt(v, { x: 804, y, 'text-anchor': 'end', fill: c, 'font-size': 14, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        });

        stage.appendChild(svg);
        status.innerHTML = `<span>${qOp}</span><span><strong>head=${head}</strong> | <strong>tail=${tail}</strong> | 元素数=<strong>${len}</strong></span>`;
      }
    }

    renderToolbar();
    render();
  }

  // ==================== 6. 二叉树与四种遍历 ====================
  function mountDsBTree({ toolbar, stage, status, onInteract }) {
    const tree = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const pos = [
      { x: 430, y: 58 },
      { x: 250, y: 136 },
      { x: 610, y: 136 },
      { x: 160, y: 214 },
      { x: 340, y: 214 },
      { x: 520, y: 214 },
      { x: 700, y: 214 }
    ];
    const orders = {
      pre: { name: '前序遍历 (根→左→右)', seq: [0, 1, 3, 4, 2, 5, 6] },
      in: { name: '中序遍历 (左→根→右)', seq: [3, 1, 4, 0, 5, 2, 6] },
      post: { name: '后序遍历 (左→右→根)', seq: [3, 4, 1, 5, 6, 2, 0] },
      level: { name: '层序遍历 (逐层广度)', seq: [0, 1, 2, 3, 4, 5, 6] }
    };

    let mode = 'pre';
    let step = -1;
    let timer = null;

    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function runMode(m) {
      stop();
      onInteract();
      mode = m;
      step = 0;
      renderToolbar();
      render();
      timer = setInterval(() => {
        step++;
        if (step >= orders[mode].seq.length) {
          stop();
          step = orders[mode].seq.length - 1;
        }
        render();
      }, 650);
    }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const g = makeGroup('选择遍历方式');
      g.appendChild(makeToolbarBtn('前序 (根左右)', () => runMode('pre'), mode === 'pre'));
      g.appendChild(makeToolbarBtn('中序 (左根右)', () => runMode('in'), mode === 'in'));
      g.appendChild(makeToolbarBtn('后序 (左右根)', () => runMode('post'), mode === 'post'));
      g.appendChild(makeToolbarBtn('层序 (BFS)', () => runMode('level'), mode === 'level'));
      toolbar.append(g, makeToolbarBtn('↺ 重新播放', () => runMode(mode)));
    }

    function render() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 370');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'bt-grid', 26, 'rgba(148,163,184,0.07)');
      el('rect', { width: 860, height: 370, fill: 'url(#bt-grid)' }, svg);

      const curOrder = orders[mode];
      const visited = step >= 0 ? curOrder.seq.slice(0, step + 1) : [];
      const activeNode = step >= 0 ? curOrder.seq[step] : -1;

      txt(`${curOrder.name}  |  完全二叉树数组映射：左孩子 2i+1，右孩子 2i+2`, {
        x: 430, y: 24, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 13.5, 'font-weight': 700
      }, svg);

      // 绘制边
      for (let i = 0; i < tree.length; i++) {
        const l = 2 * i + 1, r = 2 * i + 2;
        if (l < tree.length) {
          el('line', { x1: pos[i].x, y1: pos[i].y, x2: pos[l].x, y2: pos[l].y, stroke: 'rgba(96,165,250,0.5)', 'stroke-width': 2.2 }, svg);
        }
        if (r < tree.length) {
          el('line', { x1: pos[i].x, y1: pos[i].y, x2: pos[r].x, y2: pos[r].y, stroke: 'rgba(96,165,250,0.5)', 'stroke-width': 2.2 }, svg);
        }
      }

      // 绘制节点
      for (let i = 0; i < tree.length; i++) {
        const isAct = i === activeNode;
        const isVis = visited.includes(i);
        const visPos = visited.indexOf(i);

        if (isAct) {
          el('circle', { cx: pos[i].x, cy: pos[i].y, r: 30, fill: 'rgba(52,211,153,0.22)' }, svg);
        }
        el('circle', {
          cx: pos[i].x, cy: pos[i].y, r: 23,
          fill: isAct ? '#10b981' : (isVis ? '#2563eb' : '#1e293b'),
          stroke: isAct ? '#a7f3d0' : (isVis ? '#38bdf8' : '#64748b'),
          'stroke-width': isAct ? 3 : 2
        }, svg);
        txt(tree[i], { x: pos[i].x, y: pos[i].y + 6, 'text-anchor': 'middle', fill: '#fff', 'font-size': 18, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        txt(`[${i}]`, { x: pos[i].x + 28, y: pos[i].y - 12, fill: '#94a3b8', 'font-size': 11, 'font-family': 'monospace' }, svg);
        if (isVis) {
          el('circle', { cx: pos[i].x - 22, cy: pos[i].y - 16, r: 10, fill: '#f59e0b' }, svg);
          txt(String(visPos + 1), { x: pos[i].x - 22, y: pos[i].y - 12, 'text-anchor': 'middle', fill: '#0f172a', 'font-size': 10.5, 'font-weight': 900 }, svg);
        }
      }

      // 底部：数组表示 + 遍历输出条
      el('rect', { x: 64, y: 264, width: 732, height: 86, rx: 12, fill: 'rgba(15,23,42,0.9)', stroke: 'rgba(56,189,248,0.3)' }, svg);
      txt('数组存储 tree[0..6]：', { x: 86, y: 294, fill: '#94a3b8', 'font-size': 12.5, 'font-family': 'monospace' }, svg);
      tree.forEach((ch, i) => {
        const bx = 248 + i * 74;
        const isAct = i === activeNode;
        el('rect', {
          x: bx, y: 274, width: 58, height: 32, rx: 6,
          fill: isAct ? '#10b981' : (visited.includes(i) ? '#1d4ed8' : '#1e293b'),
          stroke: isAct ? '#a7f3d0' : '#475569'
        }, svg);
        txt(`${i}:${ch}`, { x: bx + 29, y: 295, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13, 'font-weight': 700, 'font-family': 'monospace' }, svg);
      });

      const outStr = visited.map(i => tree[i]).join('  →  ');
      txt(`已遍历输出序列： ${outStr || '等待开始...'}`, {
        x: 86, y: 334, fill: '#34d399', 'font-size': 14.5, 'font-weight': 800, 'font-family': 'monospace'
      }, svg);

      stage.appendChild(svg);
      status.innerHTML = `<span>模式：<strong>${curOrder.name}</strong></span><span>当前访问：<strong>${activeNode >= 0 ? tree[activeNode] + ' (下标 ' + activeNode + ')' : '完成'}</strong> | 输出：<strong>${visited.map(i => tree[i]).join(' ')}</strong></span>`;
    }

    renderToolbar();
    runMode('pre');
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 7. 冒泡排序与选择排序 ====================
  function mountDsSorting({ toolbar, stage, status, onInteract }) {
    let algo = 'bubble'; // 'bubble' | 'select'
    let baseArr = [38, 16, 52, 24, 65, 11, 43];
    let frames = [];
    let fIdx = 0;
    let timer = null;

    function generateFrames(arr, type) {
      const a = [...arr];
      const list = [{ arr: [...a], cmp: [], swap: [], sorted: [], pass: 0, msg: '初始无序数组，准备开始排序' }];
      const n = a.length;
      let cmpCount = 0, swapCount = 0;

      if (type === 'bubble') {
        const sorted = [];
        for (let i = 0; i < n - 1; i++) {
          for (let j = 0; j < n - 1 - i; j++) {
            cmpCount++;
            list.push({ arr: [...a], cmp: [j, j + 1], swap: [], sorted: [...sorted], pass: i + 1, cmpCount, swapCount, msg: `第 ${i + 1} 趟：比较相邻元素 a[${j}]=${a[j]} 与 a[${j + 1}]=${a[j + 1]}` });
            if (a[j] > a[j + 1]) {
              [a[j], a[j + 1]] = [a[j + 1], a[j]];
              swapCount++;
              list.push({ arr: [...a], cmp: [], swap: [j, j + 1], sorted: [...sorted], pass: i + 1, cmpCount, swapCount, msg: `前大后小，交换位置 → [${a[j]}, ${a[j + 1]}]` });
            }
          }
          sorted.push(n - 1 - i);
        }
        sorted.push(0);
        list.push({ arr: [...a], cmp: [], swap: [], sorted: [...sorted], pass: n - 1, cmpCount, swapCount, msg: `冒泡排序完成！共比较 ${cmpCount} 次，交换 ${swapCount} 次` });
      } else {
        const sorted = [];
        for (let i = 0; i < n - 1; i++) {
          let k = i;
          for (let j = i + 1; j < n; j++) {
            cmpCount++;
            list.push({ arr: [...a], cmp: [k, j], minIdx: k, swap: [], sorted: [...sorted], pass: i + 1, cmpCount, swapCount, msg: `第 ${i + 1} 趟：当前最小下标 k=${k}(${a[k]}) 与 a[${j}]=${a[j]} 比较` });
            if (a[j] < a[k]) {
              k = j;
            }
          }
          if (k !== i) {
            [a[i], a[k]] = [a[k], a[i]];
            swapCount++;
            list.push({ arr: [...a], cmp: [], minIdx: i, swap: [i, k], sorted: [...sorted], pass: i + 1, cmpCount, swapCount, msg: `本趟结束，将最小元素交换至前端下标 ${i}（每趟最多交换1次！）` });
          }
          sorted.push(i);
        }
        sorted.push(n - 1);
        list.push({ arr: [...a], cmp: [], swap: [], sorted: [...sorted], pass: n - 1, cmpCount, swapCount, msg: `选择排序完成！共比较 ${cmpCount} 次，仅交换 ${swapCount} 次` });
      }
      return list;
    }

    function stop() {
      if (timer) { clearInterval(timer); timer = null; }
    }

    function rebuild() {
      stop();
      frames = generateFrames(baseArr, algo);
      fIdx = 0;
      renderToolbar();
      render();
    }

    function play() {
      stop();
      onInteract();
      if (fIdx >= frames.length - 1) fIdx = 0;
      timer = setInterval(() => {
        fIdx++;
        render();
        if (fIdx >= frames.length - 1) stop();
      }, 420);
    }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const sw = makeGroup();
      sw.appendChild(makeToolbarBtn('冒泡排序 Bubble', () => { algo = 'bubble'; onInteract(); rebuild(); }, algo === 'bubble'));
      sw.appendChild(makeToolbarBtn('选择排序 Selection', () => { algo = 'select'; onInteract(); rebuild(); }, algo === 'select'));
      toolbar.append(
        sw,
        makeToolbarBtn('▶ 播放排序', play, true),
        makeToolbarBtn('⏭ 单步', () => { stop(); onInteract(); fIdx = Math.min(frames.length - 1, fIdx + 1); render(); }),
        makeToolbarBtn('🎲 随机数据', () => {
          baseArr = Array.from({ length: 7 }, () => 10 + Math.floor(Math.random() * 60));
          rebuild();
        }),
        makeToolbarBtn('↺ 重置', () => { stop(); fIdx = 0; render(); })
      );
    }

    function render() {
      const f = frames[fIdx];
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 360');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'sort-grid', 26, 'rgba(148,163,184,0.07)');
      el('rect', { width: 860, height: 360, fill: 'url(#sort-grid)' }, svg);

      const maxVal = Math.max(...f.arr, 70);
      const barW = 72, gap = 28, startX = 94, baseY = 304;

      // 图例
      txt(`${algo === 'bubble' ? '冒泡排序（大数右沉）' : '选择排序（选最小交换到左端）'}  |  第 ${f.pass} 趟`, {
        x: 430, y: 30, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15.5, 'font-weight': 800
      }, svg);

      f.arr.forEach((v, i) => {
        const x = startX + i * (barW + gap);
        const h = Math.round((v / maxVal) * 210);
        const y = baseY - h;
        const isSwap = f.swap.includes(i);
        const isCmp = f.cmp.includes(i);
        const isSorted = f.sorted.includes(i);

        let fill = '#2563eb', stroke = '#60a5fa';
        if (isSorted) { fill = '#059669'; stroke = '#34d399'; }
        if (isCmp) { fill = '#d97706'; stroke = '#fbbf24'; }
        if (isSwap) { fill = '#dc2626'; stroke = '#fca5a5'; }

        el('rect', { x, y, width: barW, height: h, rx: 8, fill, stroke, 'stroke-width': 2 }, svg);
        txt(String(v), { x: x + barW / 2, y: y - 10, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 16, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        txt(`[${i}]`, { x: x + barW / 2, y: baseY + 22, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 12.5, 'font-family': 'monospace' }, svg);

        if (algo === 'select' && f.minIdx === i) {
          txt('k(最小)', { x: x + barW / 2, y: baseY + 42, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': 11.5, 'font-weight': 800 }, svg);
        }
      });

      // 交换弧线动画标记
      if (f.swap.length === 2) {
        const [i1, i2] = f.swap;
        const x1 = startX + i1 * (barW + gap) + barW / 2;
        const x2 = startX + i2 * (barW + gap) + barW / 2;
        el('path', {
          d: `M ${x1} 58 Q ${(x1 + x2) / 2} 32 ${x2} 58`,
          fill: 'none', stroke: '#f87171', 'stroke-width': 2.6, 'stroke-dasharray': '6 4'
        }, svg);
        txt('⇄ 交换', { x: (x1 + x2) / 2, y: 52, 'text-anchor': 'middle', fill: '#fca5a5', 'font-size': 12, 'font-weight': 800 }, svg);
      }

      stage.appendChild(svg);
      status.innerHTML = `<span>${f.msg}</span><span>比较次数：<strong>${f.cmpCount || 0}</strong> | 交换次数：<strong>${f.swapCount || 0}</strong></span>`;
    }

    rebuild();
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 8. 对分查找（二分查找） ====================
  function mountDsBSearch({ toolbar, stage, status, onInteract }) {
    const arr = [3, 7, 12, 18, 25, 31, 40, 48, 56];
    let key = 31;
    let steps = [];
    let sIdx = 0;
    let timer = null;

    function buildSteps(target) {
      const list = [];
      let i = 0, j = arr.length - 1, count = 0;
      list.push({ i, j, m: -1, found: -1, count: 0, msg: `初始查找区间 [i=${i}, j=${j}]，目标值 key = ${target}` });
      while (i <= j) {
        const m = Math.floor((i + j) / 2);
        count++;
        if (arr[m] === target) {
          list.push({ i, j, m, found: m, count, msg: `第 ${count} 次比较：m = (${i}+${j})//2 = ${m}，a[${m}]=${arr[m]} == ${target}，查找成功！` });
          return list;
        } else if (target < arr[m]) {
          list.push({ i, j, m, found: -1, count, msg: `第 ${count} 次比较：m=${m}，目标 ${target} < a[${m}](${arr[m]})，舍弃右半区，令 j = m - 1 = ${m - 1}` });
          j = m - 1;
        } else {
          list.push({ i, j, m, found: -1, count, msg: `第 ${count} 次比较：m=${m}，目标 ${target} > a[${m}](${arr[m]})，舍弃左半区，令 i = m + 1 = ${m + 1}` });
          i = m + 1;
        }
      }
      list.push({ i, j, m: -1, found: -2, count, msg: `i(${i}) > j(${j}) 退出循环！查找失败（共比较 ${count} 次），i=${i} 恰为插入位置！` });
      return list;
    }

    function stop() { if (timer) { clearInterval(timer); timer = null; } }

    function runTarget(t) {
      stop();
      key = t;
      steps = buildSteps(key);
      sIdx = 0;
      render();
    }

    toolbar.innerHTML = '';
    const tGroup = makeGroup('目标 key =');
    [31, 7, 20, 56, 1].forEach(v => {
      tGroup.appendChild(makeToolbarBtn(v === 20 || v === 1 ? `${v} (不存在)` : String(v), () => { onInteract(); runTarget(v); }));
    });
    toolbar.append(
      tGroup,
      makeToolbarBtn('▶ 播放查找', () => {
        stop(); onInteract();
        if (sIdx >= steps.length - 1) sIdx = 0;
        timer = setInterval(() => {
          sIdx++;
          render();
          if (sIdx >= steps.length - 1) stop();
        }, 950);
      }, true),
      makeToolbarBtn('⏭ 单步', () => { stop(); onInteract(); sIdx = Math.min(steps.length - 1, sIdx + 1); render(); })
    );

    function render() {
      const cur = steps[sIdx];
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 350');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'bs-grid', 26, 'rgba(148,163,184,0.07)');
      el('rect', { width: 860, height: 350, fill: 'url(#bs-grid)' }, svg);

      txt(`有序数组对分查找（目标 key = ${key}）  |  最多比较 ⌊log₂9⌋ + 1 = 4 次`, {
        x: 430, y: 34, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15.5, 'font-weight': 800
      }, svg);

      const boxW = 74, gap = 12, startX = 48, boxY = 136;

      arr.forEach((v, idx) => {
        const x = startX + idx * (boxW + gap);
        const inRange = idx >= cur.i && idx <= cur.j;
        const isM = idx === cur.m;
        const isFound = idx === cur.found;

        el('rect', {
          x, y: boxY, width: boxW, height: 66, rx: 10,
          fill: isFound ? '#059669' : (isM ? '#0284c7' : (inRange ? 'rgba(37, 99, 235, 0.32)' : 'rgba(15, 23, 42, 0.55)')),
          stroke: isFound ? '#6ee7b7' : (isM ? '#38bdf8' : (inRange ? '#60a5fa' : '#334155')),
          'stroke-width': (isM || isFound) ? 3 : 1.5,
          opacity: inRange || isFound ? 1 : 0.35
        }, svg);

        txt(String(v), { x: x + boxW / 2, y: boxY + 41, 'text-anchor': 'middle', fill: '#fff', 'font-size': 21, 'font-weight': 800, 'font-family': 'monospace', opacity: inRange || isFound ? 1 : 0.45 }, svg);
        txt(`[${idx}]`, { x: x + boxW / 2, y: boxY - 12, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 12.5, 'font-family': 'monospace' }, svg);
      });

      // 绘制 i, j, m 指针标签
      function drawPtr(idx, label, yPos, color) {
        const clamped = Math.max(-0.4, Math.min(arr.length - 0.6, idx));
        const cx = startX + clamped * (boxW + gap) + boxW / 2;
        el('rect', { x: cx - 26, y: yPos - 14, width: 52, height: 26, rx: 6, fill: color }, svg);
        txt(`${label}=${idx}`, { x: cx, y: yPos + 4, 'text-anchor': 'middle', fill: '#0f172a', 'font-size': 12, 'font-weight': 900, 'font-family': 'monospace' }, svg);
      }

      drawPtr(cur.i, 'i', 238, '#34d399');
      drawPtr(cur.j, 'j', 274, '#fbbf24');
      if (cur.m >= 0) drawPtr(cur.m, 'm', 88, '#38bdf8');

      // 判定公式条
      el('rect', { x: 140, y: 304, width: 580, height: 32, rx: 8, fill: 'rgba(15,23,42,0.88)', stroke: 'rgba(56,189,248,0.28)' }, svg);
      const formula = cur.found >= 0
        ? `✓ 命中！a[${cur.found}] == ${key}，总计比较 ${cur.count} 次`
        : (cur.found === -2
          ? `✘ 未找到（i=${cur.i} > j=${cur.j} 结束），若插入 ${key} 应放在下标 i=${cur.i}`
          : (cur.m >= 0 ? `m = (${cur.i} + ${cur.j}) // 2 = ${cur.m}  →  a[${cur.m}] = ${arr[cur.m]} vs key = ${key}` : `循环条件：while i <= j  (${cur.i} <= ${cur.j})`));
      txt(formula, { x: 430, y: 325, 'text-anchor': 'middle', fill: cur.found === -2 ? '#fca5a5' : '#7dd3fc', 'font-size': 13, 'font-family': 'monospace' }, svg);

      stage.appendChild(svg);
      status.innerHTML = `<span>${cur.msg}</span><span><strong>i=${cur.i}</strong>, <strong>j=${cur.j}</strong>, 比较次数=<strong>${cur.count}</strong></span>`;
    }

    runTarget(31);
    registerCleanup('lesson-stage', stop);
  }

  global.ITAnimations = {
    py_slice: mountPySlice,
    py_flow: mountPyFlow,
    py_recursion: mountPyRecursion,
    ds_linkedlist: mountDsLinkedList,
    ds_stack_queue: mountDsStackQueue,
    ds_btree: mountDsBTree,
    ds_sorting: mountDsSorting,
    ds_bsearch: mountDsBSearch
  };
})(window);
