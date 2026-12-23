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
      native('Browser', 'open', { url }).catch(() => window.open(url, '_blank'));
    });

    const close = document.createElement('button');
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Закрыть');
    close.style.cssText = 'border:0;background:none;color:#aaa;font-size:16px;padding:4px;';
    close.addEventListener('click', () => bar.remove());

    bar.append(text, btn, close);
    document.body.appendChild(bar);
  }

  // ВРЕМЕННО: строка внизу экрана с ходом проверки, чтобы понять, где она останавливается
  function dbg(msg) {
    const d = document.createElement('div');
    d.textContent = '[upd] ' + msg;
    d.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;background:#333;color:#fff;font:12px/1.3 sans-serif;padding:6px 8px;border-radius:8px;opacity:.92';
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 20000);
  }

  async function check() {
    dbg('старт, native=' + (typeof cap.nativePromise));
    try {
      const info = await native('App', 'getInfo');           // versionName установленного APK
      dbg('установлена ' + info.version);
      const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!r.ok) { dbg('GitHub ответил ' + r.status); return; }
      const rel = await r.json();
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      const apk = (rel.assets || []).find((a) => a.name.endsWith('.apk'));
      dbg('последняя ' + latest + (apk ? '' : ', APK не найден'));
      if (!latest || !apk || cmp(latest, info.version) <= 0) { dbg('обновлений нет'); return; }
      showBanner(apk.browser_download_url);
    } catch (e) { dbg('ошибка: ' + (e && e.message || e)); }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();
})();
