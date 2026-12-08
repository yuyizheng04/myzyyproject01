/**
 * 郑老师的技术课 · 智能题库 - 前端入口与路由模块
 */
(function () {
  const root = document.getElementById('app-root');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  function updateNavHighlight() {
    document.querySelectorAll('.top-nav .nav-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.route === 'bank');
    });
  }

  function navigate(path, push = true) {
    if (push && window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    handleRoute(path);
  }

  async function handleRoute(pathname) {
    const parts = String(pathname || '').split('/').filter(Boolean);
    const validSubTabs = new Set(['import', 'cut', 'bank', 'export', 'settings']);
    let subTab = 'bank';

    if (parts[0] === 'bank' && parts[1] && validSubTabs.has(parts[1])) {
      subTab = parts[1];
    } else if (pathname !== '/bank' && pathname !== '/') {
      window.history.replaceState({}, '', '/bank');
    }

    updateNavHighlight();
    await window.ZhiTiApp.mount(root, subTab, showToast);
  }

  const brandHome = document.getElementById('brand-home');
  if (brandHome) {
    brandHome.addEventListener('click', (e) => {
      e.preventDefault();
      navigate('/bank');
    });
  }

  document.querySelectorAll('.top-nav .nav-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      navigate('/bank');
    });
  });

  window.addEventListener('popstate', () => {
    handleRoute(window.location.pathname);
  });

  // 初始化 Logo 与工程蓝图背景
  SVGKit.renderBrandLogo(document.getElementById('brand-logo-svg'));
  SVGKit.renderBlueprintBg(document.getElementById('bg-svg-layer'));

  // 直接进入智能题库
  handleRoute(window.location.pathname);
})();
