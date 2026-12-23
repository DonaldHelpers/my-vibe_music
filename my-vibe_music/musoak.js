(() => {
  'use strict';

  const STORAGE_KEY = 'vibe-musoak-settings';

  const settings = (() => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {
        url: '',
        token: ''
      };
    } catch {
      return { url: '', token: '' };
    }
  })();

  let results = [];
  let searchTimer = null;
  let requestController = null;
  let initialized = false;

  const $ = (selector, root = document) => root.querySelector(selector);

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);
  }

  function baseURL() {
    return settings.url.trim().replace(/\/+$/, '');
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  }

  function notify(message) {
    const toast = $('#toast');

    if (toast) {
      toast.textContent = message;
      toast.classList.add('show');
      clearTimeout(notify.timer);
      notify.timer = setTimeout(() => toast.classList.remove('show'), 3000);
    } else {
      console.log('[MusOak]', message);
    }
  }

  async function api(path, options = {}) {
    const headers = {
      Accept: 'application/json',
      ...(options.headers || {})
    };

    if (settings.token.trim()) {
      headers.Authorization = `Bearer ${settings.token.trim()}`;
    }

    const response = await fetch(baseURL() + path, {
      ...options,
      headers
    });

    if (!response.ok) {
      let message = `Ошибка сервера: ${response.status}`;

      try {
        const data = await response.json();
        if (data.error) message = data.error;
      } catch {}

      throw new Error(message);
    }

    if (response.status === 204) return null;
    return response.json();
  }

  function createInterface() {
    if ($('#musoak-panel')) return;

    const audius = $('#audius');
    if (!audius) return;

    const panel = document.createElement('section');
    panel.id = 'musoak-panel';
    panel.innerHTML = `
      <div class="musoak-heading">
        <span>MusOak</span>
        <button id="musoak-settings-toggle" type="button">Настроить</button>
      </div>

      <div id="musoak-settings" hidden>
        <input
          id="musoak-url"
          type="url"
          placeholder="Адрес сервера, например https://music.example.com"
          autocomplete="url"
        >
        <input
          id="musoak-token"
          type="password"
          placeholder="Токен доступа (если нужен)"
          autocomplete="off"
        >
        <button id="musoak-save" type="button">Сохранить сервер</button>
      </div>

      <div id="musoak-status">Сервер не подключён</div>
      <div id="musoak-results"></div>
    `;

    audius.after(panel);

    const style = document.createElement('style');
    style.textContent = `
      #musoak-panel {
        margin-top: 22px;
      }

      .musoak-heading {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin: 0 4px 10px;
        font-size: 14px;
        font-weight: 600;
      }

      #musoak-settings-toggle,
      #musoak-save {
        border: 0;
        border-radius: 10px;
        padding: 9px 12px;
        background: var(--surface, #222);
        color: var(--text, #fff);
        font: inherit;
        cursor: pointer;
      }

      #musoak-settings {
        display: grid;
        gap: 8px;
        margin: 0 0 12px;
      }

      #musoak-settings[hidden] {
        display: none;
      }

      #musoak-settings input {
        width: 100%;
        box-sizing: border-box;
        padding: 12px;
        border: 1px solid var(--line, #444);
        border-radius: 10px;
        background: var(--surface, #222);
        color: var(--text, #fff);
        font: inherit;
      }

      #musoak-status {
        margin: 8px 4px;
        color: var(--muted, #999);
        font-size: 13px;
      }

      .musoak-row {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 9px 4px;
        min-width: 0;
        cursor: pointer;
        border-radius: 10px;
      }

      .musoak-row:active {
        background: var(--surface, #222);
      }

      .musoak-cover {
        width: 48px;
        height: 48px;
        flex: 0 0 48px;
        border-radius: 9px;
        object-fit: cover;
        background: var(--surface, #222);
      }

      .musoak-placeholder {
        display: grid;
        place-items: center;
        color: var(--muted, #999);
        font-size: 20px;
      }

      .musoak-meta {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        gap: 4px;
      }

      .musoak-title,
      .musoak-artist {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      .musoak-title {
        color: var(--text, #fff);
        font-size: 14px;
      }

      .musoak-artist {
        color: var(--muted, #999);
        font-size: 12px;
      }

      .musoak-play {
        color: var(--muted, #999);
        font-size: 18px;
      }
    `;

    document.head.appendChild(style);

    $('#musoak-url').value = settings.url;
    $('#musoak-token').value = settings.token;

    $('#musoak-settings-toggle').addEventListener('click', () => {
      const box = $('#musoak-settings');
      box.hidden = !box.hidden;
    });

    $('#musoak-save').addEventListener('click', connect);
  }

  async function connect() {
    settings.url = $('#musoak-url').value.trim();
    settings.token = $('#musoak-token').value.trim();

    if (!settings.url) {
      notify('Укажи адрес MusOak-сервера');
      return;
    }

    try {
      new URL(settings.url);
    } catch {
      notify('Некорректный адрес сервера');
      return;
    }

    saveSettings();
    setStatus('Проверяем подключение…');

    try {
      const response = await api('/api/v1/providers');
      const providers = Array.isArray(response.providers)
        ? response.providers
        : [];

      const enabled = providers
        .filter(provider => provider.capabilities?.search)
        .map(provider => provider.name);

      setStatus(
        enabled.length
          ? `Подключено · источники: ${enabled.join(', ')}`
          : 'Сервер подключён, но источники поиска не найдены'
      );

      $('#musoak-settings').hidden = true;

      const query = $('#filter')?.value.trim();
      if (query) search(query);
    } catch (error) {
      setStatus('Не удалось подключиться: ' + error.message);
    }
  }

  function setStatus(message) {
    const element = $('#musoak-status');
    if (element) element.textContent = message;
  }

  function artworkURL(track) {
    if (!track.artworkUrl) return '';

    if (/^https?:\/\//i.test(track.artworkUrl)) {
      return track.artworkUrl;
    }

    return baseURL() + (
      track.artworkUrl.startsWith('/')
        ? track.artworkUrl
        : '/' + track.artworkUrl
    );
  }

  function renderResults() {
    const container = $('#musoak-results');
    if (!container) return;

    if (!results.length) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = results.map((item, index) => {
      const track = item.track;
      const cover = artworkURL(track);
      const artist = Array.isArray(track.artists)
        ? track.artists.join(', ')
        : '';

      const duration = Number(track.durationMs) > 0
        ? Math.floor(track.durationMs / 60000) + ':' +
          String(Math.floor(track.durationMs / 1000) % 60).padStart(2, '0')
        : '';

      return `
        <div class="musoak-row" data-musoak-index="${index}">
          ${
            cover
              ? `<img class="musoak-cover" src="${escapeHTML(cover)}" alt="" loading="lazy">`
              : `<div class="musoak-cover musoak-placeholder">♫</div>`
          }
          <div class="musoak-meta">
            <span class="musoak-title">${escapeHTML(track.title)}</span>
            <span class="musoak-artist">${escapeHTML(artist || 'Неизвестный исполнитель')}</span>
          </div>
          <span class="musoak-play">${escapeHTML(duration || '▶')}</span>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-musoak-index]').forEach(row => {
      row.addEventListener('click', () => {
        const index = Number(row.dataset.musoakIndex);
        playMusOakTrack(index);
      });
    });
  }

  async function search(query) {
    if (!baseURL()) return;

    if (requestController) requestController.abort();

    requestController = new AbortController();

    const q = query.trim();

    if (!q) {
      results = [];
      renderResults();
      setStatus('Подключён');
      return;
    }

    setStatus('Ищем в MusOak…');

    try {
      const params = new URLSearchParams({
        q,
        limit: '15'
      });

      const data = await api('/api/v1/search?' + params, {
        signal: requestController.signal
      });

      results = Array.isArray(data.groups) ? data.groups : [];
      renderResults();

      const errors = Array.isArray(data.providerErrors)
        ? data.providerErrors.length
        : 0;

      setStatus(
        results.length
          ? `Найдено: ${results.length}` +
            (errors ? ` · ошибок источников: ${errors}` : '')
          : 'Ничего не найдено'
      );
    } catch (error) {
      if (error.name === 'AbortError') return;

      results = [];
      renderResults();
      setStatus('Ошибка поиска: ' + error.message);
    }
  }

  async function playMusOakTrack(index) {
    const item = results[index];
    if (!item || !item.track) return;

    const track = item.track;
    let variants = Array.isArray(item.variants)
      ? item.variants
      : [];

    const playable = variants.find(variant => variant.downloadable);

    if (!playable) {
      notify('Подготавливаем источник…');

      try {
        const resolved = await api(
          `/api/v1/tracks/${encodeURIComponent(track.id)}/resolve`,
          { method: 'POST' }
        );

        variants = Array.isArray(resolved.variants)
          ? resolved.variants
          : [];

      } catch (error) {
        notify('Не удалось подготовить трек: ' + error.message);
        return;
      }
    }

    const variant = variants.find(item => item.downloadable);

    if (!variant) {
      notify('Для этого трека нет доступного аудио');
      return;
    }

    notify('Загружаем трек…');

    try {
      await api(
        `/api/v1/media/${encodeURIComponent(variant.id)}/download?wait=1`,
        { method: 'POST' }
      );

      const mediaURL =
        `${baseURL()}/api/v1/media/${encodeURIComponent(variant.id)}`;

      const duration = Number(track.durationMs || variant.durationMs || 0) / 1000;
      const artist = Array.isArray(track.artists)
        ? track.artists.join(', ')
        : '';

      const cover = artworkURL(track);

      const playableTrack = {
        id: 'musoak-' + track.id,
        title: track.title || variant.title || 'Без названия',
        artist: artist || (variant.artists || []).join(', '),
        duration,
        src: mediaURL,
        remote: true,
        thumb: cover || null,
        cover: cover || null,
        musoak: true
      };

      if (typeof window.playList !== 'function') {
        throw new Error('Плеер Vibe Music не найден');
      }

      window.playList([playableTrack], 0);
      notify('Воспроизведение MusOak');

    } catch (error) {
      notify('Не удалось запустить трек: ' + error.message);
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    createInterface();

    const filter = $('#filter');
    if (filter) {
      filter.addEventListener('input', () => {
        clearTimeout(searchTimer);

        searchTimer = setTimeout(() => {
          search(filter.value);
        }, 450);
      });
    }

    if (baseURL()) {
      connect();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();