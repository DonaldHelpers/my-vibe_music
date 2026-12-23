/* Проверка обновлений APK. Работает только внутри приложения (Capacitor), в браузере ничего не делает.
   Новая версия берётся из последнего релиза GitHub: каждая сборка публикует APK с номером версии. */
(() => {
  const REPO = 'DonaldHelpers/my-vibe_music';
  const cap = window.Capacitor;
  if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return;

  // Прямой вызов нативного плагина (без импорта JS-обёртки, которой на странице может не быть)
  const native = (plugin, method, opts) => {
    if (typeof cap.nativePromise === 'function') return cap.nativePromise(plugin, method, opts);
    return cap.Plugins[plugin][method](opts);
  };

  // сравнение версий вида 1.0.12
  const cmp = (a, b) => {
    const x = String(a).split('.').map(Number);
    const y = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d;
    }
    return 0;
  };

  function showBanner(url) {
    if (document.getElementById('update-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'update-bar';
    bar.style.cssText = [
      'position:fixed', 'left:12px', 'right:12px',
      'top:calc(env(safe-area-inset-top,0px) + 10px)', 'z-index:9999',
      'display:flex', 'align-items:center', 'gap:10px', 'padding:10px 12px',
      'border-radius:14px', 'background:#1f1f26', 'color:#fff',
      'box-shadow:0 6px 24px rgba(0,0,0,.4)', 'font:15px/1.3 system-ui,sans-serif',
    ].join(';');

    const text = document.createElement('span');
    text.textContent = 'Вышла новая версия приложения';
    text.style.flex = '1';

    const btn = document.createElement('button');
    btn.textContent = 'Обновить';
    btn.style.cssText = 'border:0;border-radius:10px;padding:8px 12px;background:#ff6b35;color:#fff;font-weight:600;';
    btn.addEventListener('click', () => {
      // скачивание и окно установки делает нативный плагин; если его нет — откроем ссылку в браузере
      btn.disabled = true;
      btn.textContent = 'Скачиваю…';
      native('ApkInstaller', 'downloadAndInstall', { url })
        .catch(() => native('Browser', 'open', { url }).catch(() => window.open(url, '_blank')));
    });

    const close = document.createElement('button');
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Закрыть');
    close.style.cssText = 'border:0;background:none;color:#aaa;font-size:16px;padding:4px;';
    close.addEventListener('click', () => bar.remove());

    bar.append(text, btn, close);
    document.body.appendChild(bar);
  }

  async function check() {
    try {
      const info = await native('App', 'getInfo');           // versionName установленного APK
      const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!r.ok) return;
      const rel = await r.json();
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      const apk = (rel.assets || []).find((a) => a.name.endsWith('.apk'));
      if (!latest || !apk || cmp(latest, info.version) <= 0) return;
      showBanner(apk.browser_download_url);
    } catch { /* нет сети — молча пропускаем */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();
})();
