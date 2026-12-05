/**
 * 通用技术（GT）7 套可交互代码绘制 SVG 原理动画
 * 涵盖金工（锯割、锉削、钻孔与攻丝）、木工（榫卯装配、基本受力形变）与电子控制（三极管光控继电器、逻辑门与比较器）
 */
(function (global) {
  const { el, txt, createSvg, addArrowMarker, addBlueprintGrid, registerCleanup } = global.SVGKit;

  function makeBtn(label, onClick, active = false) {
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

  // ==================== 1. 金工手锯锯割与起锯工艺 ====================
  function mountGtMetalSaw({ toolbar, stage, status, onInteract }) {
    let mode = 'normal'; // 'start' | 'normal' | 'error'
    let playing = true;
    let rafId = 0;
    let t = 0;

    function stop() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const g = makeGroup('工艺模式');
      g.appendChild(makeBtn('① 15° 起锯定位', () => { mode = 'start'; onInteract(); renderToolbar(); rebuildSvg(); }, mode === 'start'));
      g.appendChild(makeBtn('② 正常推拉锯割', () => { mode = 'normal'; onInteract(); renderToolbar(); rebuildSvg(); }, mode === 'normal'));
      g.appendChild(makeBtn('⚠ 常见错误对比', () => { mode = 'error'; onInteract(); renderToolbar(); rebuildSvg(); }, mode === 'error'));
      toolbar.append(
        g,
        makeBtn(playing ? '⏸ 暂停运动' : '▶ 继续锯割', () => {
          playing = !playing;
          onInteract();
          renderToolbar();
        })
      );
    }

    let sawG, forceG, chipsG, kerfRect, workG, strokeLabel;

    function rebuildSvg() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 380');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'saw-grid', 26, 'rgba(251,191,36,0.07)');
      addArrowMarker(defs, 'saw-arr', '#f59e0b', 8);
      addArrowMarker(defs, 'saw-err', '#ef4444', 8);
      el('rect', { width: 860, height: 380, fill: 'url(#saw-grid)' }, svg);

      // 工作台面
      el('rect', { x: 40, y: 312, width: 780, height: 22, rx: 4, fill: '#44403c', stroke: '#78716c' }, svg);
      txt('金工操作台面', { x: 740, y: 327, fill: '#a8a29e', 'font-size': 11 }, svg);

      // 台虎钳主体（位于右侧夹持，工件伸出左侧便于右手推锯）
      el('rect', { x: 370, y: 244, width: 170, height: 68, rx: 6, fill: '#334155', stroke: '#64748b', 'stroke-width': 2 }, svg);
      el('rect', { x: 348, y: 214, width: 42, height: 42, rx: 4, fill: '#475569', stroke: '#94a3b8', 'stroke-width': 2 }, svg);
      el('rect', { x: 486, y: 214, width: 42, height: 42, rx: 4, fill: '#475569', stroke: '#94a3b8', 'stroke-width': 2 }, svg);
      // 虎钳摇柄
      el('line', { x1: 540, y1: 278, x2: 590, y2: 278, stroke: '#cbd5e1', 'stroke-width': 5, 'stroke-linecap': 'round' }, svg);
      el('line', { x1: 590, y1: 248, x2: 590, y2: 308, stroke: '#94a3b8', 'stroke-width': 4, 'stroke-linecap': 'round' }, svg);
      txt('台虎钳（夹持牢固）', { x: 455, y: 284, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 12 }, svg);

      // 金属工件（错误模式下伸出过长产生剧烈抖动）
      workG = el('g', {}, svg);
      const workX = mode === 'error' ? 175 : 275;
      const workW = mode === 'error' ? 220 : 120;
      el('rect', { x: workX, y: 220, width: workW, height: 28, rx: 2, fill: '#94a3b8', stroke: '#e2e8f0', 'stroke-width': 1.8 }, workG);
      // 锯割线与锯缝
      const cutX = mode === 'error' ? 220 : 326;
      el('line', { x1: cutX, y1: 214, x2: cutX, y2: 254, stroke: '#fbbf24', 'stroke-width': 1.4, 'stroke-dasharray': '4 3' }, workG);
      kerfRect = el('rect', { x: cutX - 2, y: 220, width: 4, height: 10, fill: '#161412' }, workG);

      // 飞溅金属铁屑组
      chipsG = el('g', {}, svg);
      for (let i = 0; i < 6; i++) {
        el('circle', { cx: cutX, cy: 230, r: 2.2, fill: '#fbbf24', opacity: 0 }, chipsG);
      }

      // 手锯整体分组（由 rAF 驱动移动）
      sawG = el('g', {}, svg);
      // 弓形锯架
      el('path', {
        d: 'M 190 212 L 190 124 Q 190 106 212 106 L 520 106 Q 542 106 542 124 L 542 212',
        fill: 'none', stroke: '#cbd5e1', 'stroke-width': 10, 'stroke-linecap': 'round'
      }, sawG);
      // 木质手柄（右侧）
      el('path', {
        d: 'M 542 186 L 635 196 Q 648 206 635 218 L 542 214 Z',
        fill: '#b45309', stroke: '#f59e0b', 'stroke-width': 2
      }, sawG);
      // 翼形张紧螺母（左侧）
      el('rect', { x: 170, y: 198, width: 16, height: 16, rx: 3, fill: '#f59e0b' }, sawG);
      txt('张紧螺母', { x: 176, y: 188, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 10 }, sawG);
      // 锯条本体
      el('rect', { x: 192, y: 204, width: 348, height: 11, fill: '#475569', stroke: '#e2e8f0', 'stroke-width': 1.2 }, sawG);
      // 代码绘制精确锯齿（正常：齿尖朝左前方推进方向；错误：齿尖装反朝手柄）
      let teethD = 'M 205 215';
      for (let tx = 205; tx < 525; tx += 12) {
        if (mode === 'error') {
          teethD += ` L ${tx + 4} 222 L ${tx + 12} 215`;
        } else {
          teethD += ` L ${tx + 8} 222 L ${tx + 12} 215`;
        }
      }
      el('path', { d: teethD, fill: 'none', stroke: mode === 'error' ? '#f87171' : '#fbbf24', 'stroke-width': 2 }, sawG);

      // 动态施力指示箭头组
      forceG = el('g', {}, svg);
      el('line', { x1: 350, y1: 68, x2: 260, y2: 68, stroke: '#f59e0b', 'stroke-width': 4, 'marker-end': 'url(#saw-arr)' }, forceG);
      el('line', { x1: 350, y1: 68, x2: 350, y2: 98, stroke: '#f59e0b', 'stroke-width': 4, 'marker-end': 'url(#saw-arr)' }, forceG);
      txt('推锯：向前推送 + 施加下压力', { x: 368, y: 74, fill: '#fbbf24', 'font-size': 13, 'font-weight': 800 }, forceG);

      // 顶部状态标语与考题纠错标签
      strokeLabel = txt('', { x: 430, y: 34, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15.5, 'font-weight': 800 }, svg);

      // 锯齿放大特写框
      el('rect', { x: 642, y: 46, width: 196, height: 110, rx: 10, fill: 'rgba(28,25,23,0.9)', stroke: mode === 'error' ? '#ef4444' : '#f59e0b', 'stroke-width': 1.5 }, svg);
      txt('锯齿安装方向放大镜', { x: 740, y: 68, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 11.5, 'font-weight': 700 }, svg);
      const zoomTeeth = mode === 'error'
        ? 'M 664 106 L 680 126 L 700 106 L 716 126 L 736 106 L 752 126 L 772 106 L 788 126 L 812 106'
        : 'M 664 106 L 688 126 L 700 106 L 724 126 L 736 106 L 760 126 L 772 106 L 796 126 L 812 106';
      el('path', { d: zoomTeeth, fill: 'none', stroke: mode === 'error' ? '#f87171' : '#34d399', 'stroke-width': 2.6 }, svg);
      txt(mode === 'error' ? '✘ 错误：齿尖朝后（推锯打滑）' : '✓ 正确：齿尖朝前（← 推进方向）', {
        x: 740, y: 146, 'text-anchor': 'middle', fill: mode === 'error' ? '#f87171' : '#34d399', 'font-size': 11, 'font-weight': 700
      }, svg);

      if (mode === 'start') {
        // 15° 起锯角标注
        el('path', { d: 'M 250 220 A 75 75 0 0 1 255 198', fill: 'none', stroke: '#34d399', 'stroke-width': 2 }, svg);
        txt('起锯角 ≈ 15°（行程短、压力小、拇指靠锯条导向）', { x: 240, y: 360, 'text-anchor': 'middle', fill: '#34d399', 'font-size': 13, 'font-weight': 700 }, svg);
      } else if (mode === 'error') {
        txt('⚠ 错误 1：工件伸出虎钳口过长，锯割剧烈抖动！   ⚠ 错误 2：锯条装反，锯齿无法有效切削！', {
          x: 430, y: 362, 'text-anchor': 'middle', fill: '#f87171', 'font-size': 13, 'font-weight': 800
        }, svg);
      } else {
        txt('规范锯程 ≥ 锯条全长的 2/3  |  推锯加压切削，回拉轻轻提起不加压', {
          x: 430, y: 362, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 13, 'font-weight': 700
        }, svg);
      }

      stage.appendChild(svg);
    }

    function animate() {
      if (playing && sawG) {
        t += 0.045;
        const amp = mode === 'start' ? 28 : 76;
        const phase = Math.sin(t); // cos > 0 向左推还是向右？设 dx = -amp * sin(t)
        const dx = -amp * phase;
        const pushing = Math.cos(t) > 0; // 向左推进
        const liftY = pushing ? 0 : -4;
        const tilt = mode === 'start' ? 15 : 0;

        sawG.setAttribute('transform', `translate(${dx.toFixed(1)}, ${liftY}) rotate(${tilt} 326 220)`);

        if (mode === 'error') {
          const vib = Math.sin(t * 9) * 2.5;
          workG.setAttribute('transform', `translate(0, ${vib.toFixed(1)})`);
          forceG.setAttribute('opacity', '0.25');
          strokeLabel.textContent = '⚠ 常见错误演示：工件悬伸过长抖动 + 锯齿装反打滑';
          status.innerHTML = `<span>状态：<strong>操作错误</strong>（齿尖朝手柄且伸出钳口过长）</span><span>后果：锯缝歪斜、崩齿、无法切入</span>`;
        } else {
          workG.setAttribute('transform', 'translate(0, 0)');
          forceG.setAttribute('opacity', pushing ? '1' : '0.15');
          const depth = mode === 'start' ? 5 : (8 + ((t * 1.4) % 14));
          kerfRect.setAttribute('height', depth.toFixed(1));

          // 铁屑粒子动画
          Array.from(chipsG.children).forEach((c, idx) => {
            if (pushing) {
              const p = (t * 2.5 + idx * 0.4) % 1;
              c.setAttribute('cx', (324 - p * (35 + idx * 9)).toFixed(1));
              c.setAttribute('cy', (224 + p * p * 65 - p * 18).toFixed(1));
              c.setAttribute('opacity', (1 - p).toFixed(2));
            } else {
              c.setAttribute('opacity', '0');
            }
          });

          strokeLabel.textContent = pushing
            ? (mode === 'start' ? '① 起锯推锯阶段：15° 倾角轻推切出引导槽' : '▶ 推锯切削行程：双手加压，锯齿切入金属产生铁屑')
            : '◀ 回拉空行程：放松压力不切削，保护锯齿寿命';
          status.innerHTML = `<span>当前行程：<strong>${pushing ? '推锯加压（切削）' : '回拉不加压（空回）'}</strong></span><span>锯齿方向：<strong>齿尖朝前</strong> | 锯程：<strong>${mode === 'start' ? '短行程起锯' : '≥ 2/3 全长'}</strong></span>`;
        }
      }
      rafId = requestAnimationFrame(animate);
    }

    renderToolbar();
    rebuildSvg();
    rafId = requestAnimationFrame(animate);
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 2. 金工锉削与双臂施力平衡 ====================
  function mountGtMetalFile({ toolbar, stage, status, onInteract }) {
    let pos = 0.2; // 0..1 前推进程
    let autoPlay = true;
    let dir = 1;
    let rafId = 0;

    let fileG, leftArrow, rightArrow, leftText, rightText, sliderEl;

    function stop() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }

    toolbar.innerHTML = '';
    const playBtn = makeBtn('⏸ 暂停推锉', () => {
      autoPlay = !autoPlay;
      playBtn.textContent = autoPlay ? '⏸ 暂停推锉' : '▶ 自动推锉';
      onInteract();
    }, true);
    const sGroup = makeGroup('手动拖动锉刀位置');
    sliderEl = document.createElement('input');
    sliderEl.type = 'range'; sliderEl.min = '0'; sliderEl.max = '100'; sliderEl.value = '20';
    sliderEl.addEventListener('input', () => {
      autoPlay = false;
      playBtn.textContent = '▶ 自动推锉';
      pos = Number(sliderEl.value) / 100;
      dir = 1;
      onInteract();
      updateFrame();
    });
    sGroup.appendChild(sliderEl);
    toolbar.append(playBtn, sGroup);

    stage.innerHTML = '';
    const svg = createSvg('0 0 860 370');
    const defs = el('defs', {}, svg);
    addBlueprintGrid(defs, 'file-grid', 26, 'rgba(251,191,36,0.07)');
    addArrowMarker(defs, 'arr-l', '#38bdf8', 7);
    addArrowMarker(defs, 'arr-r', '#f59e0b', 7);
    el('rect', { width: 860, height: 370, fill: 'url(#file-grid)' }, svg);

    txt('平锉水平推锉双臂力矩平衡原理（支点：工件中心）', {
      x: 430, y: 32, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15.5, 'font-weight': 800
    }, svg);

    // 虎钳与水平工件
    el('rect', { x: 356, y: 248, width: 148, height: 84, rx: 6, fill: '#334155', stroke: '#64748b', 'stroke-width': 2 }, svg);
    el('rect', { x: 382, y: 214, width: 96, height: 36, rx: 3, fill: '#94a3b8', stroke: '#e2e8f0', 'stroke-width': 2 }, svg);
    // 支点三角形标记
    el('polygon', { points: '430,214 422,226 438,226', fill: '#34d399' }, svg);
    txt('支点 O（工件表面）', { x: 430, y: 274, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 12 }, svg);

    // 锉刀组
    fileG = el('g', {}, svg);
    // 锉身 + 细密锉纹
    el('rect', { x: 180, y: 196, width: 320, height: 18, rx: 2, fill: '#64748b', stroke: '#e2e8f0', 'stroke-width': 1.6 }, fileG);
    for (let fx = 192; fx < 490; fx += 12) {
      el('line', { x1: fx, y1: 196, x2: fx + 8, y2: 214, stroke: '#1e293b', 'stroke-width': 1.2 }, fileG);
    }
    // 木手柄
    el('path', { d: 'M 500 198 L 592 192 Q 608 205 592 218 L 500 212 Z', fill: '#b45309', stroke: '#f59e0b', 'stroke-width': 2 }, fileG);
    // 左右手握持标记
    el('circle', { cx: 214, cy: 196, r: 9, fill: '#38bdf8' }, fileG);
    txt('左手', { x: 214, y: 234, 'text-anchor': 'middle', fill: '#7dd3fc', 'font-size': 12, 'font-weight': 800 }, fileG);
    el('circle', { cx: 545, cy: 196, r: 9, fill: '#f59e0b' }, fileG);
    txt('右手', { x: 545, y: 234, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 12, 'font-weight': 800 }, fileG);

    // 动态力箭头（跟随锉刀并随行程改变长度）
    leftArrow = el('line', { x1: 214, y1: 100, x2: 214, y2: 182, stroke: '#38bdf8', 'stroke-width': 4.5, 'marker-end': 'url(#arr-l)' }, fileG);
    rightArrow = el('line', { x1: 545, y1: 150, x2: 545, y2: 182, stroke: '#f59e0b', 'stroke-width': 4.5, 'marker-end': 'url(#arr-r)' }, fileG);
    leftText = txt('', { x: 214, y: 88, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, fileG);
    rightText = txt('', { x: 545, y: 88, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, fileG);

    // 底部结论框
    el('rect', { x: 110, y: 316, width: 640, height: 38, rx: 8, fill: 'rgba(28,25,23,0.9)', stroke: 'rgba(251,191,36,0.35)' }, svg);
    txt('口诀：前推时【左手压力由大变小，右手压力由小变大】，回拉不加压；用钢丝刷顺锉纹清屑！', {
      x: 430, y: 340, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 12.5, 'font-weight': 700
    }, svg);

    stage.appendChild(svg);

    function updateFrame() {
      // pos 0 (靠右起推) -> pos 1 (推向左侧终点)
      const dx = 150 - pos * 230;
      const isPush = dir > 0;
      fileG.setAttribute('transform', `translate(${dx.toFixed(1)}, ${isPush ? 0 : -4})`);

      const fLeft = isPush ? Math.round(90 - pos * 75) : 0;   // 90% -> 15%
      const fRight = isPush ? Math.round(15 + pos * 75) : 0;  // 15% -> 90%

      const lLen = Math.max(14, fLeft * 1.15);
      const rLen = Math.max(14, fRight * 1.15);

      leftArrow.setAttribute('y1', (182 - lLen).toFixed(1));
      leftArrow.setAttribute('opacity', isPush ? '1' : '0.18');
      rightArrow.setAttribute('y1', (182 - rLen).toFixed(1));
      rightArrow.setAttribute('opacity', isPush ? '1' : '0.18');

      leftText.setAttribute('y', (172 - lLen).toFixed(1));
      leftText.textContent = isPush ? `F左=${fLeft}%` : '回拉 0N';
      rightText.setAttribute('y', (172 - rLen).toFixed(1));
      rightText.textContent = isPush ? `F右=${fRight}%` : '回拉 0N';

      status.innerHTML = `<span>当前行程：<strong>${isPush ? '向前推锉（力矩动态平衡）' : '向后回拉（不加压）'}</strong></span><span>左手压力：<strong>${fLeft}%</strong> (${pos < 0.4 ? '大' : pos < 0.7 ? '中' : '小'}) | 右手压力：<strong>${fRight}%</strong> (${pos < 0.4 ? '小' : pos < 0.7 ? '中' : '大'})</span>`;
    }

    function loop() {
      if (autoPlay) {
        pos += dir * 0.008;
        if (pos >= 1) { pos = 1; dir = -1; }
        if (pos <= 0) { pos = 0; dir = 1; }
        sliderEl.value = String(Math.round(pos * 100));
        updateFrame();
      }
      rafId = requestAnimationFrame(loop);
    }

    updateFrame();
    rafId = requestAnimationFrame(loop);
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 3. 台钻钻孔与攻丝排屑原理 ====================
  function mountGtMetalDrillTap({ toolbar, stage, status, onInteract }) {
    let tab = 'drill'; // 'drill' | 'tap'
    let drillStep = 3; // 0:划线 1:冲眼 2:平口钳夹紧 3:钻孔动画
    let rafId = 0;
    let t = 0;

    function stop() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const sw = makeGroup();
      sw.appendChild(makeBtn('台钻钻孔规范', () => { tab = 'drill'; onInteract(); renderToolbar(); buildScene(); }, tab === 'drill'));
      sw.appendChild(makeBtn('攻丝排屑原理（正转半圈退1/4圈）', () => { tab = 'tap'; onInteract(); renderToolbar(); buildScene(); }, tab === 'tap'));
      toolbar.appendChild(sw);

      if (tab === 'drill') {
        const sg = makeGroup('四步流程');
        ['1.划线', '2.样冲冲眼', '3.平口钳夹紧', '4.启动钻孔'].forEach((lbl, idx) => {
          sg.appendChild(makeBtn(lbl, () => { drillStep = idx; onInteract(); renderToolbar(); buildScene(); }, drillStep === idx));
        });
        toolbar.appendChild(sg);
      }
    }

    let drillHeadG, fluteLines = [], holeMask, tapWrenchG, tapAngleText, tapPhaseText, tapDepthRect, tapChip;

    function buildScene() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 370');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'dt-grid', 26, 'rgba(251,191,36,0.07)');
      el('rect', { width: 860, height: 370, fill: 'url(#dt-grid)' }, svg);

      if (tab === 'drill') {
        // 台钻立柱与底座
        el('rect', { x: 160, y: 40, width: 32, height: 295, rx: 4, fill: '#475569', stroke: '#94a3b8' }, svg);
        el('rect', { x: 130, y: 325, width: 380, height: 22, rx: 4, fill: '#334155', stroke: '#64748b' }, svg);
        // 机头箱
        el('rect', { x: 145, y: 44, width: 260, height: 56, rx: 10, fill: '#1e293b', stroke: '#f59e0b', 'stroke-width': 2 }, svg);
        txt('台钻主轴箱', { x: 275, y: 78, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 14, 'font-weight': 800 }, svg);

        // 可上下进给的钻夹头与麻花钻头
        drillHeadG = el('g', {}, svg);
        el('rect', { x: 326, y: 100, width: 36, height: 42, rx: 4, fill: '#64748b', stroke: '#cbd5e1', 'stroke-width': 1.5 }, drillHeadG);
        el('path', { d: 'M 336 142 L 352 142 L 352 214 L 344 226 L 336 214 Z', fill: '#e2e8f0', stroke: '#94a3b8' }, drillHeadG);
        fluteLines = [];
        for (let y = 148; y < 210; y += 12) {
          fluteLines.push(el('line', { x1: 336, y1: y, x2: 352, y2: y + 8, stroke: '#334155', 'stroke-width': 2.2 }, drillHeadG));
        }

        // 平口钳（第 3、4 步夹紧）
        const clamped = drillStep >= 2;
        el('rect', { x: 230, y: 276, width: 230, height: 48, rx: 5, fill: clamped ? '#334155' : 'rgba(51,65,85,0.28)', stroke: clamped ? '#34d399' : '#64748b', 'stroke-width': 2, 'stroke-dasharray': clamped ? 'none' : '5 4' }, svg);
        txt(clamped ? '平口钳已牢靠夹紧工件' : '待用平口钳夹紧工件', { x: 345, y: 306, 'text-anchor': 'middle', fill: clamped ? '#34d399' : '#94a3b8', 'font-size': 12 }, svg);

        // 钢板工件
        el('rect', { x: 266, y: 246, width: 156, height: 30, rx: 2, fill: '#94a3b8', stroke: '#f8fafc', 'stroke-width': 1.5 }, svg);
        // 划线十字中心 + 冲眼凹坑
        el('line', { x1: 344, y1: 238, x2: 344, y2: 282, stroke: '#fbbf24', 'stroke-width': 1.4, 'stroke-dasharray': '4 3' }, svg);
        if (drillStep >= 1) {
          el('polygon', { points: '339,246 349,246 344,253', fill: '#f59e0b' }, svg);
        }
        holeMask = el('rect', { x: 336, y: 246, width: 16, height: 0, fill: '#161412' }, svg);

        // 右侧安全操作规范卡
        el('rect', { x: 540, y: 48, width: 290, height: 280, rx: 14, fill: 'rgba(28,25,23,0.9)', stroke: 'rgba(251,191,36,0.35)' }, svg);
        txt('浙江选考台钻安全铁律', { x: 562, y: 80, fill: '#fbbf24', 'font-size': 15, 'font-weight': 800 }, svg);
        const rules = [
          ['✓ 必须佩戴防护眼镜', '#34d399'],
          ['✓ 必须用平口钳夹紧工件', '#34d399'],
          ['✓ 钻孔前必须用样冲冲眼定位', '#34d399'],
          ['✘ 严禁戴手套（防卷入主轴！）', '#f87171'],
          ['✘ 严禁用手直接扶住工件', '#f87171'],
          ['✘ 严禁用嘴吹或手抹铁屑', '#f87171']
        ];
        rules.forEach(([r, c], idx) => {
          txt(r, { x: 562, y: 122 + idx * 32, fill: c, 'font-size': 13, 'font-weight': 700 }, svg);
        });
      } else {
        // 攻丝排屑动画：左侧俯视旋转丝锥扳手 + 右侧内螺纹剖面
        txt('攻丝（内螺纹加工）：正转半圈切削 (+180°) → 反转 1/4 圈断屑 (-90°)', {
          x: 430, y: 32, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15, 'font-weight': 800
        }, svg);

        // 左侧俯视刻度盘 + 丝锥扳手
        const cx = 230, cy = 198;
        el('circle', { cx, cy, r: 108, fill: 'rgba(28,25,23,0.75)', stroke: 'rgba(251,191,36,0.3)', 'stroke-width': 2, 'stroke-dasharray': '6 4' }, svg);
        el('circle', { cx, cy, r: 24, fill: '#475569', stroke: '#cbd5e1', 'stroke-width': 2 }, svg);
        tapWrenchG = el('g', {}, svg);
        el('rect', { x: cx - 125, y: cy - 8, width: 250, height: 16, rx: 8, fill: '#d97706', stroke: '#fde68a', 'stroke-width': 2 }, tapWrenchG);
        el('rect', { x: cx - 22, y: cy - 16, width: 44, height: 32, rx: 6, fill: '#334155', stroke: '#fbbf24', 'stroke-width': 2 }, tapWrenchG);
        el('circle', { cx, cy, r: 7, fill: '#f8fafc' }, tapWrenchG);

        tapAngleText = txt('', { x: cx, y: 338, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 13.5, 'font-weight': 800, 'font-family': 'monospace' }, svg);

        // 右侧：钢件底孔攻丝剖面图
        el('rect', { x: 470, y: 150, width: 110, height: 160, fill: '#64748b', stroke: '#cbd5e1', 'stroke-width': 2 }, svg);
        el('rect', { x: 650, y: 150, width: 110, height: 160, fill: '#64748b', stroke: '#cbd5e1', 'stroke-width': 2 }, svg);
        // 底孔倒角
        el('polygon', { points: '570,150 580,150 580,160', fill: '#161412' }, svg);
        el('polygon', { points: '650,150 660,150 650,160', fill: '#161412' }, svg);
        // 丝锥垂直旋入杆
        tapDepthRect = el('g', {}, svg);
        el('rect', { x: 590, y: 74, width: 50, height: 135, rx: 4, fill: '#e2e8f0', stroke: '#f59e0b', 'stroke-width': 2 }, tapDepthRect);
        for (let ty = 135; ty < 200; ty += 12) {
          el('line', { x1: 586, y1: ty, x2: 644, y2: ty + 6, stroke: '#b45309', 'stroke-width': 2.4 }, tapDepthRect);
        }
        txt('M6 丝锥（垂直底孔）', { x: 615, y: 66, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 12 }, svg);
        // 折断掉落的切屑粒子
        tapChip = el('circle', { cx: 615, cy: 230, r: 5, fill: '#f59e0b', opacity: 0 }, svg);
        tapPhaseText = txt('', { x: 615, y: 340, 'text-anchor': 'middle', fill: '#34d399', 'font-size': 13.5, 'font-weight': 800 }, svg);
      }

      stage.appendChild(svg);
    }

    function loop() {
      t += 0.04;
      if (tab === 'drill' && drillHeadG) {
        if (drillStep === 3) {
          const feed = 26 * (0.5 - 0.5 * Math.cos(t * 0.8));
          drillHeadG.setAttribute('transform', `translate(0, ${(20 + feed).toFixed(1)})`);
          holeMask.setAttribute('height', Math.max(0, (feed * 1.15)).toFixed(1));
          fluteLines.forEach((ln, idx) => {
            const shift = ((t * 40 + idx * 12) % 60);
            ln.setAttribute('y1', (148 + shift).toFixed(1));
            ln.setAttribute('y2', (156 + shift).toFixed(1));
          });
          status.innerHTML = `<span>当前步骤：<strong>4. 启动台钻匀速进给钻孔</strong>（平口钳夹紧、禁戴手套）</span><span>麻花钻头高速旋转切削，进给深度同步更新</span>`;
        } else {
          drillHeadG.setAttribute('transform', 'translate(0, 0)');
          const stepMsgs = [
            '1. 划线定位：使用划针和钢直尺确定圆孔十字中心线',
            '2. 样冲冲眼：在十字交点冲出小凹坑，防止钻头起钻打滑偏移！',
            '3. 平口钳夹紧：将工件稳固装夹于平口钳中，严禁用手扶！'
          ];
          status.innerHTML = `<span>当前步骤：<strong>${stepMsgs[drillStep]}</strong></span><span>点击下一步查看钻孔动画</span>`;
        }
      } else if (tab === 'tap' && tapWrenchG) {
        // 每周期 2π：0..1.35π 正转 +180°，1.35π..2π 反转 -90° 断屑
        const cycle = (t * 0.7) % (Math.PI * 2);
        const cycleNum = Math.floor((t * 0.7) / (Math.PI * 2)) % 4;
        let localDeg, phaseStr, breaking = false;
        if (cycle < Math.PI * 1.35) {
          const frac = cycle / (Math.PI * 1.35);
          localDeg = frac * 180;
          phaseStr = '▶ 顺时针正转 1/2 圈：切削形成内螺纹';
        } else {
          const frac = (cycle - Math.PI * 1.35) / (Math.PI * 0.65);
          localDeg = 180 - frac * 90;
          phaseStr = '◀ 逆时针反转 1/4 圈：折断铁屑排出（防丝锥卡断！）';
          breaking = true;
        }
        const totalDeg = cycleNum * 90 + localDeg;
        tapWrenchG.setAttribute('transform', `rotate(${totalDeg.toFixed(1)} 230 198)`);
        const depthY = (totalDeg / 360) * 58;
        tapDepthRect.setAttribute('transform', `translate(0, ${depthY.toFixed(1)})`);
        tapAngleText.textContent = `累计净进给角：${Math.round(totalDeg)}°`;
        tapPhaseText.textContent = phaseStr;
        tapPhaseText.setAttribute('fill', breaking ? '#fbbf24' : '#34d399');

        if (breaking) {
          const p = (cycle - Math.PI * 1.35) / (Math.PI * 0.65);
          tapChip.setAttribute('cy', (220 + p * 85).toFixed(1));
          tapChip.setAttribute('opacity', (1 - p * 0.7).toFixed(2));
        } else {
          tapChip.setAttribute('opacity', '0');
        }
        status.innerHTML = `<span>${phaseStr}</span><span>底孔要求：<strong>M6 螺纹钻 φ5mm 底孔</strong> + 加机油润滑</span>`;
      }
      rafId = requestAnimationFrame(loop);
    }

    renderToolbar();
    buildScene();
    rafId = requestAnimationFrame(loop);
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 4. 传统木工榫卯装配与拆解 ====================
  function mountGtWoodMortise({ toolbar, stage, status, onInteract }) {
    let joint = 'dovetail'; // 'through' | 'dovetail' | 'cross'
    let progress = 0.2; // 0 = 拆解爆炸态, 1 = 完整装配
    let autoAnim = true;
    let dir = 1;
    let rafId = 0;
    let sliderEl;

    function stop() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const g = makeGroup('榫卯类型');
      g.appendChild(makeBtn('燕尾榫（抗拉自锁）', () => { joint = 'dovetail'; onInteract(); renderToolbar(); renderSvg(); }, joint === 'dovetail'));
      g.appendChild(makeBtn('透榫（直榫贯穿）', () => { joint = 'through'; onInteract(); renderToolbar(); renderSvg(); }, joint === 'through'));
      g.appendChild(makeBtn('十字搭接榫', () => { joint = 'cross'; onInteract(); renderToolbar(); renderSvg(); }, joint === 'cross'));

      const sG = makeGroup('装配进度');
      sliderEl = document.createElement('input');
      sliderEl.type = 'range'; sliderEl.min = '0'; sliderEl.max = '100'; sliderEl.value = String(Math.round(progress * 100));
      sliderEl.addEventListener('input', () => {
        autoAnim = false;
        progress = Number(sliderEl.value) / 100;
        onInteract();
        renderSvg();
      });
      sG.appendChild(sliderEl);

      toolbar.append(
        g, sG,
        makeBtn(autoAnim ? '⏸ 暂停装拆' : '▶ 自动演示装拆', () => {
          autoAnim = !autoAnim; onInteract(); renderToolbar();
        })
      );
    }

    function renderSvg() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 370');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'wood-grid', 26, 'rgba(251,191,36,0.07)');
      addArrowMarker(defs, 'w-arr', '#34d399', 7);
      el('rect', { width: 860, height: 370, fill: 'url(#wood-grid)' }, svg);

      const gap = (1 - progress) * 140;
      const locked = progress > 0.94;

      if (joint === 'dovetail') {
        txt('燕尾榫（Dovetail Joint）— 垂直方向滑入装配，水平方向实现梯形机械自锁', {
          x: 430, y: 32, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15, 'font-weight': 800
        }, svg);

        // 左侧固定卯件（带梯形凹槽）
        el('path', {
          d: 'M 140 110 L 380 110 L 380 156 L 310 142 L 310 238 L 380 224 L 380 270 L 140 270 Z',
          fill: '#92400e', stroke: '#fbbf24', 'stroke-width': 2.2
        }, svg);
        txt('卯（带梯形燕尾槽）', { x: 230, y: 196, 'text-anchor': 'middle', fill: '#fef3c7', 'font-size': 14, 'font-weight': 700 }, svg);

        // 右侧活动榫件（梯形燕尾榫头，沿垂直或斜向装入，这里沿轴线展示清晰梯形咬合）
        const tx = gap;
        const ty = -gap * 0.65;
        const tenonG = el('g', { transform: `translate(${tx.toFixed(1)}, ${ty.toFixed(1)})` }, svg);
        el('path', {
          d: 'M 380 156 L 310 142 L 310 238 L 380 224 L 380 270 L 580 270 L 580 110 L 380 110 Z',
          fill: '#d97706', stroke: '#fde68a', 'stroke-width': 2.2, opacity: 0.92
        }, tenonG);
        txt('榫（梯形燕尾榫头）', { x: 486, y: 196, 'text-anchor': 'middle', fill: '#fff', 'font-size': 14, 'font-weight': 700 }, tenonG);

        if (locked) {
          el('rect', { x: 250, y: 298, width: 360, height: 40, rx: 10, fill: 'rgba(16,185,129,0.22)', stroke: '#34d399', 'stroke-width': 2 }, svg);
          txt('✓ 机械自锁完成！水平向右拉扯时梯形斜面死锁不脱出', { x: 430, y: 323, 'text-anchor': 'middle', fill: '#34d399', 'font-size': 13, 'font-weight': 800 }, svg);
        } else {
          txt('↑ 只能沿垂直于板面的唯一方向滑入装配', { x: 430, y: 324, 'text-anchor': 'middle', fill: '#fcd34d', 'font-size': 13 }, svg);
        }
      } else if (joint === 'through') {
        txt('透榫（Through Mortise & Tenon）— 榫头贯穿立柱榫眼，刚度高抗弯曲', {
          x: 430, y: 32, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15, 'font-weight': 800
        }, svg);

        // 左侧立柱（带中间通透卯眼）
        el('rect', { x: 240, y: 74, width: 110, height: 240, rx: 4, fill: '#92400e', stroke: '#fbbf24', 'stroke-width': 2 }, svg);
        el('rect', { x: 240, y: 158, width: 110, height: 68, fill: 'rgba(22,20,18,0.75)', stroke: '#fde68a', 'stroke-dasharray': '5 4' }, svg);
        txt('立柱（透卯眼）', { x: 295, y: 112, 'text-anchor': 'middle', fill: '#fef3c7', 'font-size': 13, 'font-weight': 700 }, svg);

        // 右侧横梁（带凸出透榫头）
        const tenonG = el('g', { transform: `translate(${gap.toFixed(1)}, 0)` }, svg);
        el('path', {
          d: 'M 240 160 L 350 160 L 350 132 L 585 132 L 585 252 L 350 252 L 350 224 L 240 224 Z',
          fill: '#d97706', stroke: '#fde68a', 'stroke-width': 2.2, opacity: 0.92
        }, tenonG);
        txt('横梁（直榫头贯穿）', { x: 468, y: 198, 'text-anchor': 'middle', fill: '#fff', 'font-size': 14, 'font-weight': 700 }, tenonG);

        txt(locked ? '✓ 装配到位：榫肩顶紧立柱，承受垂直弯矩与剪切力！' : '沿横梁轴线水平推入榫眼...', {
          x: 430, y: 342, 'text-anchor': 'middle', fill: locked ? '#34d399' : '#fcd34d', 'font-size': 13.5, 'font-weight': 700
        }, svg);
      } else {
        txt('十字搭接榫（Cross Halving）— 两木料各锯去一半厚度，交叉嵌合表面齐平', {
          x: 430, y: 32, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15, 'font-weight': 800
        }, svg);

        // 水平木料（中间开上半槽）
        el('path', {
          d: 'M 170 164 L 385 164 L 385 196 L 475 196 L 475 164 L 690 164 L 690 228 L 170 228 Z',
          fill: '#92400e', stroke: '#fbbf24', 'stroke-width': 2.2
        }, svg);
        txt('横向构件（上开半槽）', { x: 270, y: 204, 'text-anchor': 'middle', fill: '#fef3c7', 'font-size': 13 }, svg);

        // 垂直木料（从上方落入嵌合）
        const dy = -gap * 0.85;
        const vG = el('g', { transform: `translate(0, ${dy.toFixed(1)})` }, svg);
        el('rect', { x: 385, y: 74, width: 90, height: 244, rx: 3, fill: '#d97706', stroke: '#fde68a', 'stroke-width': 2.2, opacity: 0.9 }, vG);
        el('rect', { x: 385, y: 196, width: 90, height: 32, fill: 'rgba(146,64,14,0.65)', stroke: '#fef3c7', 'stroke-dasharray': '4 3' }, vG);
        txt('纵向构件', { x: 430, y: 120, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13, 'font-weight': 700 }, vG);

        txt(locked ? '✓ 十字嵌合齐平：大幅增强框架节点抗扭转刚度！' : '对齐半槽垂直压入嵌合...', {
          x: 430, y: 344, 'text-anchor': 'middle', fill: locked ? '#34d399' : '#fcd34d', 'font-size': 13.5, 'font-weight': 700
        }, svg);
      }

      stage.appendChild(svg);
      const pct = Math.round(progress * 100);
      status.innerHTML = `<span>当前榫卯：<strong>${joint === 'dovetail' ? '燕尾榫' : joint === 'through' ? '透榫' : '十字搭接榫'}</strong></span><span>装配进度：<strong>${pct}%</strong> ${locked ? '（已锁定！）' : ''}</span>`;
    }

    function loop() {
      if (autoAnim) {
        progress += dir * 0.008;
        if (progress >= 1) { progress = 1; dir = -1; }
        if (progress <= 0) { progress = 0; dir = 1; }
        if (sliderEl) sliderEl.value = String(Math.round(progress * 100));
        renderSvg();
      }
      rafId = requestAnimationFrame(loop);
    }

    renderToolbar();
    renderSvg();
    rafId = requestAnimationFrame(loop);
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 5. 构件五种基本受力与形变 ====================
  function mountGtWoodForces({ toolbar, stage, status, onInteract }) {
    let forceType = 'bend'; // 'tension' | 'compress' | 'shear' | 'bend' | 'torsion'
    let load = 0.72; // 0..1

    const meta = {
      tension: { name: '拉力 (Tension)', desc: '轴向向外拉伸：构件伸长、横截面微缩（例：吊索、受拉二力杆）', color: '#38bdf8' },
      compress: { name: '压力 (Compression)', desc: '轴向向内挤压：构件缩短、横截面微鼓（例：桥墩、受压立柱）', color: '#fbbf24' },
      shear: { name: '剪切力 (Shear)', desc: '一对极近反向错动力：横截面产生剪切错动（例：销轴、铆钉、剪刀）', color: '#f87171' },
      bend: { name: '弯曲力 (Bending)', desc: '垂直轴线施力：横梁弯折，上表面受压缩短、下表面受拉伸长！', color: '#a78bfa' },
      torsion: { name: '扭转力 (Torsion)', desc: '绕轴相反力偶：截面相对扭转（例：拧螺丝刀杆、汽车传动轴）', color: '#34d399' }
    };

    function renderToolbar() {
      toolbar.innerHTML = '';
      const g = makeGroup('受力形式');
      Object.entries(meta).forEach(([k, v]) => {
        g.appendChild(makeBtn(v.name.split(' ')[0], () => { forceType = k; onInteract(); renderToolbar(); renderSvg(); }, forceType === k));
      });
      const lg = makeGroup('外力荷载大小');
      const sl = document.createElement('input');
      sl.type = 'range'; sl.min = '0'; sl.max = '100'; sl.value = String(Math.round(load * 100));
      sl.addEventListener('input', () => { load = Number(sl.value) / 100; onInteract(); renderSvg(); });
      lg.appendChild(sl);
      toolbar.append(g, lg);
    }

    function renderSvg() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 360');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'force-grid', 26, 'rgba(251,191,36,0.07)');
      addArrowMarker(defs, 'f-vec', meta[forceType].color, 8);
      el('rect', { width: 860, height: 360, fill: 'url(#force-grid)' }, svg);

      txt(`${meta[forceType].name} — 实时弹性形变模拟（荷载 ${Math.round(load * 100)}%）`, {
        x: 430, y: 34, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 15.5, 'font-weight': 800
      }, svg);

      const c = meta[forceType].color;

      if (forceType === 'tension' || forceType === 'compress') {
        const stretch = forceType === 'tension' ? load * 64 : -load * 58;
        const thick = forceType === 'tension' ? -load * 12 : load * 14;
        const w = 360 + stretch;
        const h = 68 + thick;
        const x = 430 - w / 2, y = 185 - h / 2;

        // 原始尺寸虚线框
        el('rect', { x: 250, y: 151, width: 360, height: 68, fill: 'none', stroke: 'rgba(148,163,184,0.35)', 'stroke-dasharray': '6 4' }, svg);
        // 形变后构件
        el('rect', { x, y, width: w, height: h, rx: 6, fill: 'rgba(217,119,6,0.32)', stroke: c, 'stroke-width': 2.8 }, svg);
        // 轴向网格线
        for (let i = 1; i < 6; i++) {
          const lx = x + (w / 6) * i;
          el('line', { x1: lx, y1: y, x2: lx, y2: y + h, stroke: c, opacity: 0.4, 'stroke-width': 1.4 }, svg);
        }
        // 左右外力矢量箭头
        if (forceType === 'tension') {
          el('line', { x1: x, y1: 185, x2: x - 68, y2: 185, stroke: c, 'stroke-width': 4, 'marker-end': 'url(#f-vec)' }, svg);
          el('line', { x1: x + w, y1: 185, x2: x + w + 68, y2: 185, stroke: c, 'stroke-width': 4, 'marker-end': 'url(#f-vec)' }, svg);
        } else {
          el('line', { x1: x - 72, y1: 185, x2: x - 6, y2: 185, stroke: c, 'stroke-width': 4, 'marker-end': 'url(#f-vec)' }, svg);
          el('line', { x1: x + w + 72, y1: 185, x2: x + w + 6, y2: 185, stroke: c, 'stroke-width': 4, 'marker-end': 'url(#f-vec)' }, svg);
        }
        txt(forceType === 'tension' ? '← F拉' : 'F压 →', { x: x - 44, y: 162, 'text-anchor': 'middle', fill: c, 'font-size': 14, 'font-weight': 800 }, svg);
        txt(forceType === 'tension' ? 'F拉 →' : '← F压', { x: x + w + 44, y: 162, 'text-anchor': 'middle', fill: c, 'font-size': 14, 'font-weight': 800 }, svg);
      } else if (forceType === 'shear') {
        const shift = load * 26;
        // 上下两块钢板 + 中间受剪销轴
        el('rect', { x: 180 - shift * 0.6, y: 132, width: 280, height: 48, rx: 4, fill: '#475569', stroke: '#cbd5e1', 'stroke-width': 2 }, svg);
        el('rect', { x: 400 + shift * 0.6, y: 182, width: 280, height: 48, rx: 4, fill: '#475569', stroke: '#cbd5e1', 'stroke-width': 2 }, svg);
        // 销轴上下错位形变
        el('rect', { x: 412 - shift * 0.5, y: 118, width: 36, height: 64, rx: 4, fill: '#f59e0b', stroke: '#fde68a', 'stroke-width': 2 }, svg);
        el('rect', { x: 412 + shift * 0.5, y: 182, width: 36, height: 64, rx: 4, fill: '#f59e0b', stroke: '#fde68a', 'stroke-width': 2 }, svg);
        // 剪切截面红线
        el('line', { x1: 380, y1: 182, x2: 480, y2: 182, stroke: '#ef4444', 'stroke-width': 3.5, 'stroke-dasharray': '6 4' }, svg);
        txt('⚡ 销轴剪切面（最易剪断处！）', { x: 430, y: 278, 'text-anchor': 'middle', fill: '#fca5a5', 'font-size': 14, 'font-weight': 800 }, svg);
        // 错动外力
        el('line', { x1: 170, y1: 156, x2: 100, y2: 156, stroke: c, 'stroke-width': 4, 'marker-end': 'url(#f-vec)' }, svg);
        el('line', { x1: 690, y1: 206, x2: 760, y2: 206, stroke: c, 'stroke-width': 4, 'marker-end': 'url(#f-vec)' }, svg);
      } else if (forceType === 'bend') {
        const sag = load * 66;
        // 两侧支座三角形
        el('polygon', { points: '175,204 150,254 200,254', fill: '#475569', stroke: '#94a3b8' }, svg);
        el('polygon', { points: '685,204 660,254 710,254', fill: '#475569', stroke: '#94a3b8' }, svg);
        // 弯曲梁（二次贝塞尔曲线上下边）
        const dTop = `M 160 172 Q 430 ${172 + sag} 700 172`;
        const dBot = `M 160 206 Q 430 ${206 + sag} 700 206`;
        el('path', { d: `${dTop} L 700 206 Q 430 ${206 + sag} 160 206 Z`, fill: 'rgba(167,139,250,0.28)' }, svg);
        el('path', { d: dTop, fill: 'none', stroke: '#fbbf24', 'stroke-width': 3.5 }, svg);
        el('path', { d: dBot, fill: 'none', stroke: '#38bdf8', 'stroke-width': 3.5 }, svg);
        // 中间向下荷载箭头
        el('line', { x1: 430, y1: 72, x2: 430, y2: 162 + sag * 0.5, stroke: c, 'stroke-width': 4.5, 'marker-end': 'url(#f-vec)' }, svg);
        txt('F (弯曲荷载)', { x: 452, y: 108, fill: c, 'font-size': 14, 'font-weight': 800 }, svg);
        txt('上表面：受压缩短 (橙色)', { x: 430, y: 274, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': 13, 'font-weight': 700 }, svg);
        txt('下表面：受拉伸长 (青色)', { x: 430, y: 298, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 13, 'font-weight': 700 }, svg);
      } else {
        // 扭转力（圆柱轴表面纵向线发生螺旋扭曲）
        const twist = load * 36;
        el('rect', { x: 220, y: 145, width: 420, height: 80, fill: 'rgba(52,211,153,0.18)', stroke: '#34d399', 'stroke-width': 2.2 }, svg);
        el('ellipse', { cx: 220, cy: 185, rx: 16, ry: 40, fill: '#065f46', stroke: '#34d399', 'stroke-width': 2 }, svg);
        el('ellipse', { cx: 640, cy: 185, rx: 16, ry: 40, fill: '#064e3b', stroke: '#34d399', 'stroke-width': 2 }, svg);
        // 随荷载倾斜的螺旋素线
        for (let i = 0; i < 5; i++) {
          const yStart = 152 + i * 16;
          const yEnd = Math.min(222, Math.max(148, yStart + twist));
          el('path', { d: `M 232 ${yStart} C 380 ${yStart}, 480 ${yEnd}, 628 ${yEnd}`, fill: 'none', stroke: '#a7f3d0', 'stroke-width': 1.8 }, svg);
        }
        // 左右相反旋转力偶弧箭头
        el('path', { d: 'M 176 138 A 48 48 0 0 0 176 232', fill: 'none', stroke: '#34d399', 'stroke-width': 3.5, 'marker-end': 'url(#f-vec)' }, svg);
        el('path', { d: 'M 684 232 A 48 48 0 0 0 684 138', fill: 'none', stroke: '#34d399', 'stroke-width': 3.5, 'marker-end': 'url(#f-vec)' }, svg);
        txt('反向扭矩 M', { x: 150, y: 122, 'text-anchor': 'middle', fill: '#34d399', 'font-size': 13, 'font-weight': 800 }, svg);
        txt('正向扭矩 M', { x: 710, y: 122, 'text-anchor': 'middle', fill: '#34d399', 'font-size': 13, 'font-weight': 800 }, svg);
      }

      stage.appendChild(svg);
      status.innerHTML = `<span>${meta[forceType].desc}</span><span>荷载强度：<strong>${Math.round(load * 100)}%</strong></span>`;
    }

    renderToolbar();
    renderSvg();
  }

  // ==================== 6. 三极管开关与光控继电器电路 ====================
  function mountGtCircuitTransistor({ toolbar, stage, status, onInteract }) {
    let light = 25;   // 光照强度 0(漆黑) .. 100(烈日)
    let rp = 10;      // 可调电阻 Rp (kΩ): 2 .. 30
    let rafId = 0;
    let dashOffset = 0;

    function stop() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }

    toolbar.innerHTML = '';
    const gLight = makeGroup('☀ 光照强度（暗↔亮）');
    const slLight = document.createElement('input');
    slLight.type = 'range'; slLight.min = '0'; slLight.max = '100'; slLight.value = String(light);
    const lblLight = document.createElement('strong'); lblLight.textContent = `${light}%`;
    slLight.addEventListener('input', () => {
      light = Number(slLight.value); lblLight.textContent = `${light}%`;
      onInteract(); renderCircuit();
    });
    gLight.append(slLight, lblLight);

    const gRp = makeGroup('⚙ 电位器 Rp (kΩ)');
    const slRp = document.createElement('input');
    slRp.type = 'range'; slRp.min = '2'; slRp.max = '30'; slRp.value = String(rp);
    const lblRp = document.createElement('strong'); lblRp.textContent = `${rp}kΩ`;
    slRp.addEventListener('input', () => {
      rp = Number(slRp.value); lblRp.textContent = `${rp}kΩ`;
      onInteract(); renderCircuit();
    });
    gRp.append(slRp, lblRp);

    const presets = makeGroup('快速场景');
    presets.appendChild(makeBtn('🌙 夜晚开灯', () => {
      light = 15; rp = 10; slLight.value = '15'; lblLight.textContent = '15%'; slRp.value = '10'; lblRp.textContent = '10kΩ';
      onInteract(); renderCircuit();
    }));
    presets.appendChild(makeBtn('☀ 白天熄灯', () => {
      light = 85; rp = 10; slLight.value = '85'; lblLight.textContent = '85%'; slRp.value = '10'; lblRp.textContent = '10kΩ';
      onInteract(); renderCircuit();
    }));
    toolbar.append(gLight, gRp, presets);

    let flowIbPath, flowIcPath, flowLoadPath;
    let currentState = { isOn: false, mode: '截止' };

    function computePhysics() {
      // 光敏电阻 Rg：0% 黑暗约 24kΩ，100% 强光约 0.8kΩ
      const rg = +(0.8 + 23.2 * Math.pow(1 - light / 100, 1.8)).toFixed(1);
      const vcc = 6.0;
      const ubOpen = vcc * (rg / (rp + rg));
      let mode = '截止 (OFF)';
      let isOn = false;
      let ub = ubOpen;
      if (ubOpen >= 0.72) {
        mode = '饱和导通 (ON)';
        isOn = true;
        ub = 0.72;
      } else if (ubOpen >= 0.52) {
        mode = '放大过渡区';
        isOn = false;
      }
      return { rg, ub: ub.toFixed(2), ubOpen: ubOpen.toFixed(2), mode, isOn };
    }

    function renderCircuit() {
      const phy = computePhysics();
      currentState = phy;
      stage.innerHTML = '';
      const svg = createSvg('0 0 880 390');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'circ-grid', 24, 'rgba(251,191,36,0.06)');
      el('rect', { width: 880, height: 390, fill: 'url(#circ-grid)' }, svg);

      const wireCol = '#94a3b8';
      const activeCol = '#38bdf8';

      // 电源轨 +6V 与 GND
      el('line', { x1: 60, y1: 48, x2: 530, y2: 48, stroke: '#f87171', 'stroke-width': 2.6 }, svg);
      txt('+6V (Vcc)', { x: 64, y: 38, fill: '#f87171', 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, svg);
      el('line', { x1: 60, y1: 336, x2: 530, y2: 336, stroke: '#64748b', 'stroke-width': 2.6 }, svg);
      txt('GND (0V)', { x: 64, y: 356, fill: '#94a3b8', 'font-size': 12, 'font-family': 'monospace' }, svg);

      // 左侧分压支路：上 Rp，下光敏电阻 Rg
      el('line', { x1: 150, y1: 48, x2: 150, y2: 96, stroke: wireCol, 'stroke-width': 2.2 }, svg);
      // 电位器 Rp
      el('rect', { x: 136, y: 96, width: 28, height: 68, rx: 3, fill: '#1c1917', stroke: '#fbbf24', 'stroke-width': 2 }, svg);
      el('line', { x1: 122, y1: 152, x2: 178, y2: 108, stroke: '#fbbf24', 'stroke-width': 2 }, svg);
      txt(`Rp = ${rp}kΩ`, { x: 184, y: 124, fill: '#fcd34d', 'font-size': 12.5, 'font-weight': 700, 'font-family': 'monospace' }, svg);

      // 分压节点 A (连向基极)
      el('line', { x1: 150, y1: 164, x2: 150, y2: 218, stroke: wireCol, 'stroke-width': 2.2 }, svg);
      el('circle', { cx: 150, cy: 192, r: 4.5, fill: '#38bdf8' }, svg);

      // 光敏电阻 Rg
      el('rect', { x: 136, y: 218, width: 28, height: 66, rx: 3, fill: '#1c1917', stroke: '#38bdf8', 'stroke-width': 2 }, svg);
      el('circle', { cx: 150, cy: 251, r: 24, fill: 'none', stroke: 'rgba(56,189,248,0.45)', 'stroke-width': 1.4 }, svg);
      // 入射光线箭头（随光照强度变亮）
      const rayOp = (0.15 + (light / 100) * 0.85).toFixed(2);
      el('line', { x1: 84, y1: 218, x2: 118, y2: 240, stroke: '#fde047', 'stroke-width': 2.4, opacity: rayOp }, svg);
      el('line', { x1: 80, y1: 238, x2: 114, y2: 260, stroke: '#fde047', 'stroke-width': 2.4, opacity: rayOp }, svg);
      txt(light < 40 ? '🌙 暗' : '☀ 亮', { x: 64, y: 234, fill: '#fde047', 'font-size': 13 }, svg);
      txt(`Rg = ${phy.rg}kΩ`, { x: 184, y: 256, fill: '#7dd3fc', 'font-size': 12.5, 'font-weight': 700, 'font-family': 'monospace' }, svg);
      el('line', { x1: 150, y1: 284, x2: 150, y2: 336, stroke: wireCol, 'stroke-width': 2.2 }, svg);

      // 基极限流电阻 Rb -> NPN 三极管 V1
      el('line', { x1: 150, y1: 192, x2: 235, y2: 192, stroke: wireCol, 'stroke-width': 2.2 }, svg);
      el('rect', { x: 235, y: 182, width: 46, height: 20, rx: 3, fill: '#1c1917', stroke: '#94a3b8', 'stroke-width': 1.8 }, svg);
      txt('Rb', { x: 258, y: 175, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 11.5, 'font-family': 'monospace' }, svg);
      el('line', { x1: 281, y1: 192, x2: 344, y2: 192, stroke: wireCol, 'stroke-width': 2.2 }, svg);

      // NPN 三极管 V1 符号
      const v1Stroke = phy.isOn ? '#34d399' : '#fbbf24';
      el('circle', { cx: 364, cy: 192, r: 34, fill: phy.isOn ? 'rgba(16,185,129,0.18)' : 'rgba(251,191,36,0.08)', stroke: v1Stroke, 'stroke-width': 2.2 }, svg);
      el('line', { x1: 348, y1: 174, x2: 348, y2: 210, stroke: v1Stroke, 'stroke-width': 3.2 }, svg); // 基极竖线
      el('line', { x1: 348, y1: 183, x2: 382, y2: 162, stroke: v1Stroke, 'stroke-width': 2.2 }, svg); // 集电极 C
      el('line', { x1: 348, y1: 201, x2: 382, y2: 222, stroke: v1Stroke, 'stroke-width': 2.2 }, svg); // 发射极 E
      // NPN 发射极向外箭头
      el('polygon', { points: '378,220 366,217 371,209', fill: v1Stroke }, svg);
      txt('V1 (NPN)', { x: 364, y: 244, 'text-anchor': 'middle', fill: v1Stroke, 'font-size': 12, 'font-weight': 800, 'font-family': 'monospace' }, svg);
      txt(`Ub=${phy.ub}V`, { x: 312, y: 214, 'text-anchor': 'middle', fill: '#38bdf8', 'font-size': 11.5, 'font-family': 'monospace' }, svg);

      // 发射极接地
      el('line', { x1: 382, y1: 222, x2: 382, y2: 336, stroke: wireCol, 'stroke-width': 2.2 }, svg);
      // 集电极接继电器线圈 J + 续流二极管 VD
      el('line', { x1: 382, y1: 162, x2: 382, y2: 144, stroke: wireCol, 'stroke-width': 2.2 }, svg);
      // 继电器线圈 J
      el('rect', {
        x: 366, y: 78, width: 32, height: 66, rx: 4,
        fill: phy.isOn ? 'rgba(245,158,11,0.42)' : '#1c1917',
        stroke: phy.isOn ? '#fde047' : '#f59e0b', 'stroke-width': 2.2
      }, svg);
      el('line', { x1: 366, y1: 132, x2: 398, y2: 90, stroke: '#fbbf24', 'stroke-width': 1.8 }, svg);
      txt('继电器 J', { x: 356, y: 114, 'text-anchor': 'end', fill: '#fcd34d', 'font-size': 12, 'font-weight': 700 }, svg);
      el('line', { x1: 382, y1: 78, x2: 382, y2: 48, stroke: wireCol, 'stroke-width': 2.2 }, svg);

      // 反向并联续流保护二极管 VD
      el('path', { d: 'M 382 64 L 462 64 L 462 152 L 382 152', fill: 'none', stroke: wireCol, 'stroke-width': 1.8 }, svg);
      // 二极管三角朝上（负极接 Vcc，正极接 C）
      el('polygon', { points: '462,96 450,118 474,118', fill: '#0ea5e9', stroke: '#7dd3fc', 'stroke-width': 1.6 }, svg);
      el('line', { x1: 450, y1: 96, x2: 474, y2: 96, stroke: '#7dd3fc', 'stroke-width': 2.4 }, svg);
      txt('VD 续流保护', { x: 482, y: 112, fill: '#7dd3fc', 'font-size': 11.5, 'font-weight': 700 }, svg);

      // 磁力耦合虚线 -> 继电器常开触点 J-1 -> 路灯负载回路
      el('line', { x1: 400, y1: 110, x2: 610, y2: 110, stroke: phy.isOn ? '#fde047' : '#475569', 'stroke-width': 2, 'stroke-dasharray': '6 5' }, svg);
      txt(phy.isOn ? '电磁吸合！' : '无磁释放', { x: 548, y: 98, 'text-anchor': 'middle', fill: phy.isOn ? '#fde047' : '#64748b', 'font-size': 11.5 }, svg);

      // 右侧受控负载电路（220V 路灯）
      el('rect', { x: 586, y: 44, width: 256, height: 294, rx: 14, fill: 'rgba(15,23,42,0.55)', stroke: 'rgba(148,163,184,0.25)', 'stroke-dasharray': '6 4' }, svg);
      txt('受控工作回路（路灯负载）', { x: 714, y: 68, 'text-anchor': 'middle', fill: '#cbd5e1', 'font-size': 12.5, 'font-weight': 700 }, svg);

      el('path', { d: 'M 632 104 L 632 88 L 786 88 L 786 168 M 786 226 L 786 306 L 632 306 L 632 162', fill: 'none', stroke: wireCol, 'stroke-width': 2.4 }, svg);
      // 触点动臂（吸合/断开机械动画）
      el('circle', { cx: 632, cy: 104, r: 4, fill: '#fbbf24' }, svg);
      el('circle', { cx: 632, cy: 162, r: 4, fill: '#fbbf24' }, svg);
      el('line', {
        x1: 632, y1: 162,
        x2: phy.isOn ? 632 : 662, y2: phy.isOn ? 104 : 114,
        stroke: phy.isOn ? '#34d399' : '#f87171', 'stroke-width': 3.2, 'stroke-linecap': 'round'
      }, svg);
      txt('J-1 常开触点', { x: 646, y: 146, fill: phy.isOn ? '#34d399' : '#94a3b8', 'font-size': 11.5 }, svg);

      // 路灯灯泡（点亮时发光）
      if (phy.isOn) {
        el('circle', { cx: 786, cy: 197, r: 46, fill: 'rgba(253, 224, 71, 0.25)' }, svg);
      }
      el('circle', { cx: 786, cy: 197, r: 26, fill: phy.isOn ? '#fde047' : '#1e293b', stroke: phy.isOn ? '#fef08a' : '#64748b', 'stroke-width': 2.5 }, svg);
      el('path', { d: 'M 772 183 L 800 211 M 800 183 L 772 211', stroke: phy.isOn ? '#b45309' : '#475569', 'stroke-width': 2 }, svg);
      txt(phy.isOn ? '路灯：点亮！' : '路灯：熄灭', { x: 786, y: 248, 'text-anchor': 'middle', fill: phy.isOn ? '#fde047' : '#94a3b8', 'font-size': 13.5, 'font-weight': 800 }, svg);

      // 流动电流粒子路径（仅饱和导通时显示动态电流）
      flowIbPath = el('path', {
        d: 'M 150 48 L 150 192 L 348 192 L 382 222 L 382 336',
        fill: 'none', stroke: activeCol, 'stroke-width': 3, 'stroke-dasharray': '8 18',
        opacity: phy.isOn ? 0.9 : 0
      }, svg);
      flowIcPath = el('path', {
        d: 'M 382 48 L 382 336',
        fill: 'none', stroke: '#34d399', 'stroke-width': 3.5, 'stroke-dasharray': '10 16',
        opacity: phy.isOn ? 0.95 : 0
      }, svg);
      flowLoadPath = el('path', {
        d: 'M 632 162 L 632 88 L 786 88 L 786 306 L 632 306 L 632 162',
        fill: 'none', stroke: '#fde047', 'stroke-width': 3, 'stroke-dasharray': '10 18',
        opacity: phy.isOn ? 0.95 : 0
      }, svg);

      stage.appendChild(svg);
      status.innerHTML = `<span>光敏电阻 <strong>Rg=${phy.rg}kΩ</strong> | 分压电位 <strong>Ub=${phy.ubOpen}V</strong> → 三极管状态：<strong>${phy.mode}</strong></span><span>提示：调大 Rp 可使天更暗才触发亮灯！</span>`;
    }

    function animate() {
      if (currentState.isOn && flowIbPath) {
        dashOffset = (dashOffset - 1.5) % 260;
        flowIbPath.setAttribute('stroke-dashoffset', String(dashOffset));
        flowIcPath.setAttribute('stroke-dashoffset', String(dashOffset * 1.3));
        flowLoadPath.setAttribute('stroke-dashoffset', String(dashOffset * 1.4));
      }
      rafId = requestAnimationFrame(animate);
    }

    renderCircuit();
    rafId = requestAnimationFrame(animate);
    registerCleanup('lesson-stage', stop);
  }

  // ==================== 7. 数字逻辑门与电压比较器波形 ====================
  function mountGtCircuitLogic({ toolbar, stage, status, onInteract }) {
    let tab = 'gate'; // 'gate' | 'comp'
    let gate = 'NAND'; // 'AND' | 'OR' | 'NOT' | 'NAND'
    let inA = 1, inB = 0;
    const history = [
      { a: 0, b: 0 }, { a: 0, b: 1 }, { a: 1, b: 0 }, { a: 1, b: 1 }, { a: 1, b: 0 }
    ];
    let vPlus = 3.2, vMinus = 2.5;

    function evalGate(type, a, b) {
      if (type === 'AND') return a & b;
      if (type === 'OR') return a | b;
      if (type === 'NOT') return a ? 0 : 1;
      if (type === 'NAND') return (a & b) ? 0 : 1;
      return 0;
    }

    function pushHistory() {
      history.push({ a: inA, b: inB });
      if (history.length > 8) history.shift();
    }

    function renderToolbar() {
      toolbar.innerHTML = '';
      const sw = makeGroup();
      sw.appendChild(makeBtn('数字逻辑门 + 时序图', () => { tab = 'gate'; onInteract(); renderToolbar(); renderSvg(); }, tab === 'gate'));
      sw.appendChild(makeBtn('电压比较器 (V+ vs V-)', () => { tab = 'comp'; onInteract(); renderToolbar(); renderSvg(); }, tab === 'comp'));
      toolbar.appendChild(sw);

      if (tab === 'gate') {
        const gType = makeGroup('门类型');
        ['AND', 'OR', 'NOT', 'NAND'].forEach(gt => {
          gType.appendChild(makeBtn(gt, () => { gate = gt; onInteract(); renderToolbar(); renderSvg(); }, gate === gt));
        });
        const gIn = makeGroup('切换输入');
        gIn.appendChild(makeBtn(`A = ${inA}`, () => { inA = inA ? 0 : 1; pushHistory(); onInteract(); renderToolbar(); renderSvg(); }, inA === 1));
        if (gate !== 'NOT') {
          gIn.appendChild(makeBtn(`B = ${inB}`, () => { inB = inB ? 0 : 1; pushHistory(); onInteract(); renderToolbar(); renderSvg(); }, inB === 1));
        }
        toolbar.append(gType, gIn);
      } else {
        const gp = makeGroup('同相端 V+');
        const sp = document.createElement('input'); sp.type = 'range'; sp.min = '0'; sp.max = '50'; sp.value = String(Math.round(vPlus * 10));
        const lp = document.createElement('strong'); lp.textContent = `${vPlus.toFixed(1)}V`;
        sp.addEventListener('input', () => { vPlus = Number(sp.value) / 10; lp.textContent = `${vPlus.toFixed(1)}V`; onInteract(); renderSvg(); });
        gp.append(sp, lp);

        const gm = makeGroup('反相端 V-');
        const sm = document.createElement('input'); sm.type = 'range'; sm.min = '0'; sm.max = '50'; sm.value = String(Math.round(vMinus * 10));
        const lm = document.createElement('strong'); lm.textContent = `${vMinus.toFixed(1)}V`;
        sm.addEventListener('input', () => { vMinus = Number(sm.value) / 10; lm.textContent = `${vMinus.toFixed(1)}V`; onInteract(); renderSvg(); });
        gm.append(sm, lm);

        toolbar.append(gp, gm);
      }
    }

    function renderSvg() {
      stage.innerHTML = '';
      const svg = createSvg('0 0 860 370');
      const defs = el('defs', {}, svg);
      addBlueprintGrid(defs, 'log-grid', 24, 'rgba(251,191,36,0.06)');
      el('rect', { width: 860, height: 370, fill: 'url(#log-grid)' }, svg);

      if (tab === 'gate') {
        const yOut = evalGate(gate, inA, inB);
        const colA = inA ? '#34d399' : '#64748b';
        const colB = inB ? '#34d399' : '#64748b';
        const colY = yOut ? '#fbbf24' : '#64748b';

        // 左侧逻辑门电路图（国标矩形符号）
        txt(`${gate} 门实时逻辑模拟（点击上方 A / B 按钮翻转电平）`, { x: 240, y: 30, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 14.5, 'font-weight': 800 }, svg);

        // 输入导线
        if (gate === 'NOT') {
          el('line', { x1: 72, y1: 120, x2: 180, y2: 120, stroke: colA, 'stroke-width': 3.5 }, svg);
          el('rect', { x: 34, y: 104, width: 38, height: 32, rx: 6, fill: inA ? '#059669' : '#334155' }, svg);
          txt(`A=${inA}`, { x: 53, y: 125, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        } else {
          el('line', { x1: 72, y1: 96, x2: 180, y2: 96, stroke: colA, 'stroke-width': 3.5 }, svg);
          el('line', { x1: 72, y1: 144, x2: 180, y2: 144, stroke: colB, 'stroke-width': 3.5 }, svg);
          el('rect', { x: 34, y: 80, width: 38, height: 32, rx: 6, fill: inA ? '#059669' : '#334155' }, svg);
          txt(`A=${inA}`, { x: 53, y: 101, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, svg);
          el('rect', { x: 34, y: 128, width: 38, height: 32, rx: 6, fill: inB ? '#059669' : '#334155' }, svg);
          txt(`B=${inB}`, { x: 53, y: 149, 'text-anchor': 'middle', fill: '#fff', 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        }

        // 逻辑门国标方块符号（& / >=1 / 1）
        el('rect', { x: 180, y: 68, width: 96, height: 104, rx: 8, fill: '#1e293b', stroke: '#fbbf24', 'stroke-width': 2.5 }, svg);
        const symMap = { AND: '&', OR: '≥1', NOT: '1', NAND: '&' };
        txt(symMap[gate], { x: 228, y: 132, 'text-anchor': 'middle', fill: '#fde68a', 'font-size': 34, 'font-weight': 900, 'font-family': 'monospace' }, svg);
        if (gate === 'NOT' || gate === 'NAND') {
          el('circle', { cx: 284, cy: 120, r: 7, fill: '#161412', stroke: '#fbbf24', 'stroke-width': 2.5 }, svg);
        }

        // 输出导线与 LED 指示灯
        const outStart = (gate === 'NOT' || gate === 'NAND') ? 291 : 276;
        el('line', { x1: outStart, y1: 120, x2: 374, y2: 120, stroke: colY, 'stroke-width': 3.5 }, svg);
        if (yOut) el('circle', { cx: 400, cy: 120, r: 30, fill: 'rgba(251,191,36,0.24)' }, svg);
        el('circle', { cx: 400, cy: 120, r: 20, fill: yOut ? '#fbbf24' : '#334155', stroke: yOut ? '#fef08a' : '#64748b', 'stroke-width': 2.2 }, svg);
        txt(`Y=${yOut}`, { x: 400, y: 125, 'text-anchor': 'middle', fill: yOut ? '#1c1917' : '#cbd5e1', 'font-size': 14, 'font-weight': 900, 'font-family': 'monospace' }, svg);

        // 右上角：实时真值表
        el('rect', { x: 494, y: 42, width: 334, height: 158, rx: 12, fill: 'rgba(15,23,42,0.88)', stroke: 'rgba(251,191,36,0.3)' }, svg);
        txt(`${gate} 门真值表（当前状态高亮）`, { x: 661, y: 66, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': 13, 'font-weight': 800 }, svg);
        const ttRows = gate === 'NOT' ? [[0, '-', 1], [1, '-', 0]] : [[0, 0, evalGate(gate, 0, 0)], [0, 1, evalGate(gate, 0, 1)], [1, 0, evalGate(gate, 1, 0)], [1, 1, evalGate(gate, 1, 1)]];
        txt('A          B          输出 Y', { x: 661, y: 90, 'text-anchor': 'middle', fill: '#94a3b8', 'font-size': 12, 'font-family': 'monospace' }, svg);
        ttRows.forEach(([ra, rb, ry], idx) => {
          const isCur = ra === inA && (gate === 'NOT' || rb === inB);
          const y = 114 + idx * 22;
          if (isCur) {
            el('rect', { x: 512, y: y - 15, width: 298, height: 21, rx: 5, fill: 'rgba(251,191,36,0.22)' }, svg);
          }
          txt(`${ra}          ${rb}            ${ry}`, {
            x: 661, y, 'text-anchor': 'middle',
            fill: isCur ? '#fde047' : '#cbd5e1', 'font-size': 13, 'font-weight': isCur ? 800 : 400, 'font-family': 'monospace'
          }, svg);
        });

        // 底部：动态 SVG 时序波形图（Timing Diagram）
        el('rect', { x: 34, y: 218, width: 794, height: 136, rx: 12, fill: 'rgba(15,23,42,0.9)', stroke: 'rgba(56,189,248,0.28)' }, svg);
        txt('实时时序波形图（Timing Diagram — 每次切换 A/B 自动追加脉冲）', { x: 52, y: 240, fill: '#38bdf8', 'font-size': 12, 'font-weight': 700 }, svg);

        function drawWave(label, vals, baseY, color) {
          txt(label, { x: 54, y: baseY - 4, fill: color, 'font-size': 13, 'font-weight': 800, 'font-family': 'monospace' }, svg);
          const stepW = 86, x0 = 96;
          let d = '';
          vals.forEach((v, i) => {
            const x1 = x0 + i * stepW;
            const x2 = x1 + stepW;
            const y = v ? baseY - 22 : baseY;
            if (i === 0) d += `M ${x1} ${y} L ${x2} ${y}`;
            else d += ` L ${x1} ${y} L ${x2} ${y}`;
          });
          el('path', { d, fill: 'none', stroke: color, 'stroke-width': 2.6 }, svg);
        }

        drawWave('A', history.map(h => h.a), 274, '#34d399');
        if (gate !== 'NOT') drawWave('B', history.map(h => h.b), 308, '#38bdf8');
        drawWave('Y', history.map(h => evalGate(gate, h.a, h.b)), 342, '#fbbf24');

        stage.appendChild(svg);
        status.innerHTML = `<span>逻辑运算：<strong>${gate}(A=${inA}${gate === 'NOT' ? '' : ', B=' + inB}) = ${yOut}</strong></span><span>提示：尝试将与非门 A 设为 1、翻转 B，验证与非门等效非门！</span>`;
      } else {
        // 电压比较器视图
        const high = vPlus >= vMinus;
        const vOut = high ? 5.0 : 0.0;

        txt('电压比较器（模拟量转数字量）：V+ > V- 输出高电平 (5V)，V+ < V- 输出低电平 (0V)', {
          x: 430, y: 32, 'text-anchor': 'middle', fill: '#f8fafc', 'font-size': 14.5, 'font-weight': 800
        }, svg);

        // 运放比较器三角形符号
        el('polygon', { points: '230,86 230,226 360,156', fill: '#1e293b', stroke: '#fbbf24', 'stroke-width': 2.8 }, svg);
        txt('+', { x: 248, y: 126, fill: '#34d399', 'font-size': 22, 'font-weight': 900 }, svg);
        txt('−', { x: 248, y: 196, fill: '#f87171', 'font-size': 22, 'font-weight': 900 }, svg);

        el('line', { x1: 110, y1: 118, x2: 230, y2: 118, stroke: '#34d399', 'stroke-width': 3 }, svg);
        el('line', { x1: 110, y1: 188, x2: 230, y2: 188, stroke: '#f87171', 'stroke-width': 3 }, svg);
        txt(`V+ = ${vPlus.toFixed(1)}V`, { x: 102, y: 123, 'text-anchor': 'end', fill: '#34d399', 'font-size': 15, 'font-weight': 800, 'font-family': 'monospace' }, svg);
        txt(`V- = ${vMinus.toFixed(1)}V`, { x: 102, y: 193, 'text-anchor': 'end', fill: '#f87171', 'font-size': 15, 'font-weight': 800, 'font-family': 'monospace' }, svg);

        el('line', { x1: 360, y1: 156, x2: 472, y2: 156, stroke: high ? '#fbbf24' : '#64748b', 'stroke-width': 3.5 }, svg);
        el('rect', { x: 472, y: 128, width: 146, height: 56, rx: 10, fill: high ? 'rgba(251,191,36,0.22)' : 'rgba(51,65,85,0.6)', stroke: high ? '#fbbf24' : '#64748b', 'stroke-width': 2 }, svg);
        txt(`Vo = ${vOut.toFixed(1)}V`, { x: 545, y: 153, 'text-anchor': 'middle', fill: high ? '#fde047' : '#cbd5e1', 'font-size': 16, 'font-weight': 900, 'font-family': 'monospace' }, svg);
        txt(high ? '逻辑高电平 (1)' : '逻辑低电平 (0)', { x: 545, y: 173, 'text-anchor': 'middle', fill: high ? '#34d399' : '#94a3b8', 'font-size': 11.5 }, svg);

        // 右侧：模拟电位柱状对比图
        el('rect', { x: 656, y: 66, width: 170, height: 186, rx: 12, fill: 'rgba(15,23,42,0.88)', stroke: 'rgba(148,163,184,0.25)' }, svg);
        const hP = (vPlus / 5) * 126;
        const hM = (vMinus / 5) * 126;
        el('rect', { x: 690, y: 220 - hP, width: 38, height: hP, rx: 4, fill: '#10b981' }, svg);
        el('rect', { x: 754, y: 220 - hM, width: 38, height: hM, rx: 4, fill: '#ef4444' }, svg);
        txt('V+', { x: 709, y: 240, 'text-anchor': 'middle', fill: '#34d399', 'font-size': 12.5, 'font-weight': 800 }, svg);
        txt('V-', { x: 773, y: 240, 'text-anchor': 'middle', fill: '#f87171', 'font-size': 12.5, 'font-weight': 800 }, svg);

        // 底部：正弦模拟信号 vs 阈值 V- 转换成方波示意
        el('rect', { x: 46, y: 266, width: 778, height: 84, rx: 10, fill: 'rgba(15,23,42,0.9)', stroke: 'rgba(56,189,248,0.28)' }, svg);
        const refY = 336 - (vMinus / 5) * 56;
        el('line', { x1: 68, y1: refY, x2: 800, y2: refY, stroke: '#f87171', 'stroke-width': 1.6, 'stroke-dasharray': '6 4' }, svg);
        txt(`参考阈值 V- = ${vMinus.toFixed(1)}V`, { x: 74, y: refY - 5, fill: '#fca5a5', 'font-size': 11 }, svg);
        let sinD = '', sqD = '';
        for (let px = 0; px <= 720; px += 6) {
          const val = 2.5 + 2.1 * Math.sin(px * 0.026);
          const x = 74 + px;
          const sy = 336 - (val / 5) * 56;
          const qy = val >= vMinus ? 280 : 336;
          sinD += (px === 0 ? `M ${x} ${sy.toFixed(1)}` : ` L ${x} ${sy.toFixed(1)}`);
          sqD += (px === 0 ? `M ${x} ${qy}` : ` L ${x} ${qy}`);
        }
        el('path', { d: sinD, fill: 'none', stroke: '#34d399', 'stroke-width': 2 }, svg);
        el('path', { d: sqD, fill: 'none', stroke: '#fbbf24', 'stroke-width': 2.2, opacity: 0.85 }, svg);

        stage.appendChild(svg);
        status.innerHTML = `<span>比较结果：<strong>V+(${vPlus.toFixed(1)}V) ${high ? '≥' : '<'} V-(${vMinus.toFixed(1)}V)</strong> → 输出 <strong>Vo = ${vOut.toFixed(1)}V</strong></span><span>下方波形演示了改变阈值 V- 如何调整输出方波占空比！</span>`;
      }
    }

    renderToolbar();
    renderSvg();
  }

  global.GTAnimations = {
    gt_metal_saw: mountGtMetalSaw,
    gt_metal_file: mountGtMetalFile,
    gt_metal_drill_tap: mountGtMetalDrillTap,
    gt_wood_mortise: mountGtWoodMortise,
    gt_wood_forces: mountGtWoodForces,
    gt_circuit_transistor: mountGtCircuitTransistor,
    gt_circuit_logic: mountGtCircuitLogic
  };
})(window);
