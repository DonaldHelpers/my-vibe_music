
(() => {
  'use strict';

  /*
   * Vibe Music + MusOak
   * Отдельный модуль поиска и воспроизведения через MusOak API.
   *
   * Требования:
   * - MusOak server с доступным HTTP API;
   * - разрешённый CORS для домена Vibe Music;
   * - существующий app.js загружен раньше этого файла.
   */

  const CONFIG_KEY = 'vibe-musoak-config-v1';

  const state = {
    server: '',
    token: '',
    results: [],
    query: '',
    loading: false,
    error: '',
    request: null
  };

  const $ = (selector, root = document) => root.querySelector(selector);

  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}');
      state.server = String(saved.server || '').replace(/\/+$/, '');
      state.token = String(saved.token || '');
    } catch {
      state.server = '';
      state.token = '';
    }
  }

  function saveConfig() {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      server: state.server,
      token: state.token
    }));
  }

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);
  }

  function notify(message) {
    if (typeof window.toast === 'function') {
      window.toast(message);
    } else {
      console.log('[MusOak]', message);
    }
  }

  function apiURL(path) {
    return state.server.replace(/\/+$/, '') + path;
  }

  function getHeaders(json = false) {
    const result = {};

    if (json) {
      result['Content-Type'] = 'application/json';
    }

    if (state.token.trim()) {
      result.Authorization = `Bearer ${state.token.trim()}`;
    }

    return result;
  }

  async function api(path, options = {}) {
    if (!state.server) {
      throw new Error('Не указан адрес MusOak-сервера.');
    }

    const response = await fetch(apiURL(path), {
      ...options,
      headers: {
        ...getHeaders(options.body !== undefined),
        ...(options.headers || {})
      }
    });

    if (!response.ok) {
      let message = `Ошибка сервера: HTTP ${response.status}`;

      try {
        const data = await response.json();
        message = data.message || data.error || message;
      } catch {
        // Сервер мог вернуть обычный текст.
      }

      throw new Error(message);
    }

    if (response.status === 204) return null;

    const contentType = response.headers.get('content-type') || '';

    if (contentType.includes('application/json')) {
      return response.json();
    }

    return response;
  }

  function formatDuration(milliseconds) {
    const seconds = Math.floor(Number(milliseconds || 0) / 1000);

    if (!seconds) return '';

    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;

    return `${minutes}:${String(rest).padStart(2, '0')}`;
  }

  function getArtists(track) {
    if (Array.isArray(track.artists)) {
      return track.artists
        .map(item => typeof item === 'string' ? item : item.name || '')
        .filter(Boolean)
        .join(', ');
    }

    return track.artist || track.artistName || 'Неизвестный исполнитель';
  }

  function normalizeGroup(group) {
    const track = group.track || group;

    const variants = Array.isArray(group.variants)
      ? group.variants
      : [];

    return {
      id: track.id,
      title: track.title || track.name || 'Без названия',
      artist: getArtists(track),
      durationMs: Number(
        track.durationMs ||
        track.duration_ms ||
        0
      ),
      variants: variants
        .filter(item => item && item.id)
        .map(item => ({
          id: item.id,
          trackId: item.trackId || track.id,
          provider: item.provider || 'MusOak',
          downloadable: item.downloadable !== false,
          durationMs: Number(item.durationMs || track.durationMs || 0)
        }))
    };
  }

  function extractGroups(data) {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.groups)) return data.groups;
    if (Array.isArray(data?.results)) return data.results;
    if (Array.isArray(data?.items)) return data.items;
    return [];
  }

  async function searchTracks(query) {
    const q = query.trim();

    if (q.length < 2) {
      state.results = [];
      renderResults();
      return;
    }

    if (!state.server) {
      state.error = 'Сначала укажи адрес MusOak-сервера в настройках.';
      renderResults();
      return;
    }

    if (state.request) {
      state.request.abort();
    }

    const controller = new AbortController();
    state.request = controller;
    state.query = q;
    state.loading = true;
    state.error = '';
    renderResults();

    try {
      const params = new URLSearchParams({
        q,
        limit: '15'
      });

      const data = await api(
        `/api/v1/search?${params.toString()}`,
        { signal: controller.signal }
      );

      if (state.query !== q) return;

      state.results = extractGroups(data)
        .map(normalizeGroup)
        .filter(track => track.id);

    } catch (error) {
      if (error.name === 'AbortError') return;

      state.results = [];
      state.error = error.message || 'Не удалось выполнить поиск.';
    } finally {
      if (state.query === q) {
        state.loading = false;
        renderResults();
      }
    }
  }

  function selectVariant(track) {
    if (!track.variants.length) return null;

    // Сначала выбираем доступный вариант.
    const available = track.variants.filter(item => item.downloadable);

    if (!available.length) return null;

    // Предпочитаем YouTube, если сервер вернул несколько источников.
    return available.find(item =>
      String(item.provider).toLowerCase().includes('youtube')
    ) || available[0];
  }

  async function resolveVariant(track) {
    const existing = selectVariant(track);

    if (existing) return existing;

    const data = await api(
      `/api/v1/tracks/${encodeURIComponent(track.id)}/resolve`,
      { method: 'POST' }
    );

    const variants = Array.isArray(data?.variants)
      ? data.variants
      : Array.isArray(data?.group?.variants)
        ? data.group.variants
        : [];

    const normalized = variants
      .filter(item => item && item.id)
      .map(item => ({
        id: item.id,
        trackId: item.trackId || track.id,
        provider: item.provider || 'MusOak',
        downloadable: item.downloadable !== false,
        durationMs: Number(item.durationMs || track.durationMs || 0)
      }));

    const resolvedTrack = {
      ...track,
      variants: normalized
    };

    const variant = selectVariant(resolvedTrack);

    if (!variant) {
      throw new Error('Для этого трека нет доступного аудио.');
    }

    return variant;
  }

  async function prepareTrack(track) {
    notify('Подготавливаю трек...');

    const variant = await resolveVariant(track);
    const variantId = encodeURIComponent(variant.id);

    // Запускаем загрузку и подготовку аудио на MusOak.
    await api(
      `/api/v1/media/${variantId}/download?wait=1&priority=1`,
      { method: 'POST' }
    );

    return {
      id: `musoak-${variant.id}`,
      aid: `musoak-${variant.id}`,
      title: track.title,
      artist: track.artist,
      duration: Math.floor(
        (variant.durationMs || track.durationMs || 0) / 1000
      ),
      thumb: null,
      cover: null,
      lookedUp: true,
      addedAt: Date.now(),
      remote: true,
      musoak: true,
      provider: variant.provider,
      src: apiURL(`/api/v1/media/${variantId}`)
    };
  }

  async function playTrack(track) {
    try {
      if (typeof window.playList !== 'function') {
        throw new Error('Плеер Vibe Music ещё не загружен.');
      }

      const prepared = await prepareTrack(track);

      window.playList([prepared], 0);

      if (typeof window.openFull === 'function') {
        window.openFull();
      }

    } catch (error) {
      console.error('[MusOak]', error);
      notify(`MusOak: ${error.message}`);
    }
  }

  function renderResults() {
    const container = $('#musoak-results');
    if (!container) return;

    if (state.loading) {
      container.innerHTML = `
        <div class="musoak-message">
          <span class="musoak-spinner"></span>
          Ищем музыку...
        </div>
      `;
      return;
    }

    if (state.error) {
      container.innerHTML = `
        <div class="musoak-message musoak-error">
          ${escapeHTML(state.error)}
        </div>
      `;
      return;
    }

    if (!state.results.length) {
      container.innerHTML = state.query
        ? '<div class="musoak-message">Ничего не найдено</div>'
        : '';
      return;
    }

    container.innerHTML = state.results.map((track, index) => `
      <button
        type="button"
        class="musoak-track"
        data-musoak-index="${index}"
      >
        <span class="musoak-cover">
          <span class="musoak-cover-icon">♫</span>
        </span>

        <span class="musoak-info">
          <span class="musoak-title">
            ${escapeHTML(track.title)}
          </span>
          <span class="musoak-artist">
            ${escapeHTML(track.artist)}
          </span>
        </span>

        <span class="musoak-duration">
          ${formatDuration(track.durationMs)}
        </span>

        <span class="musoak-play-icon">▶</span>
      </button>
    `).join('');

    container.querySelectorAll('[data-musoak-index]').forEach(button => {
      button.addEventListener('click', () => {
        const track = state.results[Number(button.dataset.musoakIndex)];
        if (track) playTrack(track);
      });
    });
  }

  function injectStyles() {
    if ($('#musoak-styles')) return;

    const style = document.createElement('style');
    style.id = 'musoak-styles';

    style.textContent = `
      #musoak-results {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin-top: 8px;
      }

      .musoak-track {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        min-width: 0;
        padding: 8px;
        border: 0;
        border-radius: 12px;
        color: inherit;
        background: transparent;
        text-align: left;
        font: inherit;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
        transition: background .15s ease;
      }

      .musoak-track:hover {
        background: rgba(128,128,128,.10);
      }

      .musoak-track:active {
        background: rgba(128,128,128,.16);
      }

      .musoak-cover {
        width: 46px;
        height: 46px;
        flex: 0 0 46px;
        display: grid;
        place-items: center;
        border-radius: 9px;
        background: var(--surface, rgba(128,128,128,.14));
      }

      .musoak-cover-icon {
        font-size: 23px;
        opacity: .65;
      }

      .musoak-info {
        display: flex;
        flex: 1;
        min-width: 0;
        flex-direction: column;
        gap: 4px;
      }

      .musoak-title,
      .musoak-artist {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .musoak-title {
        font-size: 14px;
        font-weight: 600;
      }

      .musoak-artist {
        font-size: 12px;
        opacity: .62;
      }

      .musoak-duration {
        flex: 0 0 auto;
        font-size: 12px;
        opacity: .55;
        font-variant-numeric: tabular-nums;
      }

      .musoak-play-icon {
        flex: 0 0 auto;
        width: 28px;
        text-align: center;
        font-size: 13px;
        color: var(--accent, #ff6b35);
      }

      .musoak-message {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 16px 8px;
        font-size: 13px;
        opacity: .65;
      }

      .musoak-error {
        color: #e66b6b;
        opacity: 1;
      }

      .musoak-spinner {
        width: 15px;
        height: 15px;
        border: 2px solid currentColor;
        border-right-color: transparent;
        border-radius: 50%;
        animation: musoak-spin .7s linear infinite;
      }

      @keyframes musoak-spin {
        to { transform: rotate(360deg); }
      }

      .musoak-settings-input {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 11px 12px;
        border: 1px solid var(--border, rgba(128,128,128,.2));
        border-radius: 10px;
        outline: none;
        color: inherit;
        background: var(--surface, rgba(128,128,128,.08));
        font: inherit;
        font-size: 13px;
      }

      .musoak-settings-input:focus {
        border-color: var(--accent, #ff6b35);
      }

      .musoak-settings-help {
        margin: 0;
        font-size: 12px;
        line-height: 1.5;
        opacity: .6;
      }

      .musoak-save {
        padding: 10px 15px;
        border: 0;
        border-radius: 10px;
        color: #fff;
        background: var(--accent, #ff6b35);
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }

      .musoak-status {
        font-size: 12px;
        opacity: .65;
      }
    `;

    document.head.appendChild(style);
  }

  function injectSearchSection() {
    if ($('#musoak-results')) return;

    const audius = $('#audius');
    if (!audius) return;

    const heading = document.createElement('p');
    heading.id = 'musoak-title';
    heading.className = 'sub-head';
    heading.textContent = 'MusOak';

    const results = document.createElement('div');
    results.id = 'musoak-results';
    results.className = 'list';

    audius.insertAdjacentElement('afterend', results);
    results.insertAdjacentElement('beforebegin', heading);
  }

  function injectSettings() {
    const view = $('#view-settings');
    if (!view || $('#musoak-settings')) return;

    const section = document.createElement('div');
    section.id = 'musoak-settings';
    section.className = 'set col';

    section.innerHTML = `
      <span>MusOak</span>

      <input
        id="musoak-server"
        class="musoak-settings-input"
        type="url"
        inputmode="url"
        placeholder="https://music.example.com"
        autocomplete="url"
      >

      <input
        id="musoak-token"
        class="musoak-settings-input"
        type="password"
        placeholder="Bearer token (если требуется)"
        autocomplete="off"
      >

      <button id="musoak-save" class="musoak-save" type="button">
        Сохранить настройки
      </button>

      <p class="musoak-settings-help">
        Укажи адрес работающего MusOak-сервера. Если сервер разрешает
        гостевой доступ, поле токена можно оставить пустым.
        Токен хранится локально в этом браузере.
      </p>

      <span id="musoak-status" class="musoak-status">
        Сервер не проверен
      </span>
    `;

    view.insertBefore(section, view.firstElementChild);

    $('#musoak-server').value = state.server;
    $('#musoak-token').value = state.token;

    $('#musoak-save').addEventListener('click', async () => {
      const server = $('#musoak-server').value.trim().replace(/\/+$/, '');
      const token = $('#musoak-token').value.trim();

      if (!server) {
        notify('Укажи адрес MusOak-сервера.');
        return;
      }

      try {
        const url = new URL(server);

        if (!['http:', 'https:'].includes(url.protocol)) {
          throw new Error('Нужен адрес HTTP или HTTPS.');
        }
      } catch (error) {
        notify(error.message || 'Неправильный адрес сервера.');
        return;
      }

      state.server = server;
      state.token = token;
      saveConfig();

      $('#musoak-status').textContent = 'Проверяю подключение...';

      try {
        const params = new URLSearchParams({
          q: 'test',
          limit: '1'
        });

        await api(`/api/v1/search?${params.toString()}`);

        $('#musoak-status').textContent = 'Сервер доступен';
        notify('Настройки MusOak сохранены.');

      } catch (error) {
        $('#musoak-status').textContent = `Ошибка: ${error.message}`;
        notify(`MusOak: ${error.message}`);
      }
    });
  }

  function bindSearch() {
    const input = $('#filter');
    if (!input || input.dataset.musoakBound) return;

    input.dataset.musoakBound = '1';

    input.addEventListener('input', () => {
      clearTimeout(bindSearch.timer);

      const query = input.value.trim();

      bindSearch.timer = setTimeout(() => {
        searchTracks(query);
      }, 400);
    });
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;

    loadConfig();
    injectStyles();
    injectSearchSection();
    injectSettings();
    bindSearch();

    console.log('[MusOak] Module initialized');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  // Небольшой публичный интерфейс для диагностики.
  window.VibeMusOak = {
    search: searchTracks,
    play: playTrack,
    getConfig: () => ({
      server: state.server,
      configured: Boolean(state.server)
    })
  };
})();
