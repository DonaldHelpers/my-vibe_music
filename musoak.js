
(() => {
  'use strict';

  const API_DEFAULT = '';
  const STORAGE_KEY = 'vibe.musoak.settings';

  const settings = (() => {
    try {
      return {
        url: API_DEFAULT,
        token: '',
        ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
      };
    } catch {
      return { url: API_DEFAULT, token: '' };
    }
  })();

  let searchTimer = null;
  let requestController = null;
  let lastQuery = '';
  let providers = [];
  let initialized = false;

  const $ = (selector, root = document) => root.querySelector(selector);

  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);

  const saveSettings = () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  };

  const apiURL = path => {
    const base = settings.url.trim().replace(/\/+$/, '');
    if (!base) throw new Error('Сначала укажи адрес MusOak сервера');
    return base + path;
  };

  async function api(path, options = {}) {
    const headers = {
      Accept: 'application/json',
      ...(options.headers || {})
    };

    if (settings.token.trim()) {
      headers.Authorization = 'Bearer ' + settings.token.trim();
    }

    const response = await fetch(apiURL(path), {
      ...options,
      headers,
      signal: options.signal
    });

    if (!response.ok) {
      let message = 'Ошибка сервера: ' + response.status;
      try {
        const data = await response.json();
        message = data.error || data.message || message;
      } catch {}
      throw new Error(message);
    }

    const type = response.headers.get('content-type') || '';
    return type.includes('application/json')
      ? response.json()
      : response;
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

  function formatDuration(ms) {
    const seconds = Math.floor((Number(ms) || 0) / 1000);
    if (!seconds) return '';
    return Math.floor(seconds / 60) + ':' +
      String(seconds % 60).padStart(2, '0');
  }

  function normalizeTrack(group) {
    const track = group.track || group;
    const variants = Array.isArray(group.variants) ? group.variants : [];

    const variant = variants.find(v => v.downloadable !== false) || variants[0];

    const artists = Array.isArray(track.artists)
      ? track.artists.map(a => typeof a === 'string' ? a : a.name).filter(Boolean).join(', ')
      : '';

    const title = track.title || track.name || 'Без названия';

    return {
      id: track.id,
      title,
      artist: artists || track.artist || 'Неизвестный исполнитель',
      duration: (Number(track.durationMs || track.duration_ms) || 0) / 1000,
      artwork: track.artwork || track.cover || null,
      variants,
      variant
    };
  }

  function artworkURL(track) {
    const art = track.artwork;
    if (!art) return '';
    if (typeof art === 'string') return art;
    return art.url || art.large || art.medium || art.small || '';
  }

  function createInterface() {
    if (initialized) return;
    initialized = true;

    const style = document.createElement('style');
    style.textContent = `
      #musoak-panel { margin-top: 24px; }
      #musoak-panel .mo-heading {
        display:flex; align-items:center; justify-content:space-between;
        gap:12px; margin:18px 0 12px;
      }
      #musoak-panel .mo-heading strong { font-size:15px; }
      #musoak-panel .mo-status {
        color:var(--muted, #999); font-size:12px;
      }
      #musoak-panel .mo-results { display:flex; flex-direction:column; }
      #musoak-panel .mo-track {
        display:flex; align-items:center; gap:12px;
        min-height:64px; padding:7px 4px; cursor:pointer;
        border-bottom:1px solid var(--border, rgba(128,128,128,.15));
      }
      #musoak-panel .mo-track:active { opacity:.65; }
      #musoak-panel .mo-cover {
        width:48px; height:48px; flex:none; border-radius:9px;
        object-fit:cover; background:var(--surface, #222);
      }
      #musoak-panel .mo-placeholder {
        display:grid; place-items:center; font-size:19px;
      }
      #musoak-panel .mo-meta {
        min-width:0; flex:1; display:flex; flex-direction:column; gap:4px;
      }
      #musoak-panel .mo-title {
        font-size:14px; font-weight:600; overflow:hidden;
        white-space:nowrap; text-overflow:ellipsis;
      }
      #musoak-panel .mo-artist {
        font-size:12px; color:var(--muted, #999);
        overflow:hidden; white-space:nowrap; text-overflow:ellipsis;
      }
      #musoak-panel .mo-duration {
        font-size:12px; color:var(--muted, #999);
      }
      #musoak-panel .mo-empty {
        padding:20px 4px; color:var(--muted, #999);
        font-size:13px; text-align:center;
      }
      #musoak-settings {
        margin-top:20px; padding:14px;
        border:1px solid var(--border, rgba(128,128,128,.2));
        border-radius:14px; display:flex; flex-direction:column; gap:10px;
      }
      #musoak-settings input {
        width:100%; min-width:0; box-sizing:border-box;
        padding:12px; border-radius:10px;
        border:1px solid var(--border, #555);
        background:var(--surface, #222);
        color:inherit; font:inherit; outline:none;
      }
      #musoak-settings button {
        border:0; border-radius:10px; padding:12px 16px;
        background:var(--accent, #ff6b35); color:white;
        font:inherit; font-weight:600; cursor:pointer;
      }
      #musoak-settings small {
        color:var(--muted, #999); line-height:1.5;
      }
    `;
    document.head.appendChild(style);

    const panel = document.createElement('section');
    panel.id = 'musoak-panel';
    panel.innerHTML = `
      <div class="mo-heading">
        <strong>MusOak</strong>
        <span class="mo-status" id="mo-status">Не подключён</span>
      </div>
      <div class="mo-results" id="mo-results">
        <div class="mo-empty">Подключи MusOak в настройках, чтобы искать музыку.</div>
      </div>
      <div id="musoak-settings">
        <strong>Подключение MusOak</strong>
        <input id="mo-url" type="url" placeholder="https://адрес-твоего-сервера" autocomplete="url">
        <input id="mo-token" type="password" placeholder="Токен доступа (если нужен)" autocomplete="off">
        <button id="mo-connect" type="button">Подключить сервер</button>
        <small>Укажи адрес работающего MusOak API. Адрес и токен сохраняются на устройстве.</small>
      </div>
    `;

    const audius = $('#audius');
    if (audius) audius.insertAdjacentElement('afterend', panel);
    else document.querySelector('main')?.appendChild(panel);

    $('#mo-url').value = settings.url;
    $('#mo-token').value = settings.token;

    $('#mo-connect').addEventListener('click', async () => {
      settings.url = $('#mo-url').value.trim().replace(/\/+$/, '');
      settings.token = $('#mo-token').value.trim();
      saveSettings();

      if (!settings.url) {
        setStatus('Укажи адрес сервера');
        return;
      }

      await connect();
    });

    const filter = $('#filter');
    if (filter) {
      filter.addEventListener('input', () => {
        clearTimeout(searchTimer);
        const query = filter.value.trim();

        if (query.length < 2) {
          $('#mo-results').innerHTML =
            '<div class="mo-empty">Введи название или исполнителя.</div>';
          return;
        }

        searchTimer = setTimeout(() => search(query), 500);
      });
    }
  }

  function setStatus(message) {
    const status = $('#mo-status');
    if (status) status.textContent = message;
  }

  async function connect() {
    setStatus('Подключение...');

    try {
      const result = await api('/api/v1/providers');
      providers = Array.isArray(result)
        ? result
        : result.providers || result.data || [];

      setStatus('Сервер подключён');
      notify('MusOak подключён');
    } catch (error) {
      setStatus('Ошибка подключения');
      notify(error.message);
    }
  }

  async function search(query) {
    if (query === lastQuery) return;
    lastQuery = query;

    if (!settings.url) {
      $('#mo-results').innerHTML =
        '<div class="mo-empty">Сначала подключи сервер MusOak в настройках ниже.</div>';
      return;
    }

    if (requestController) requestController.abort();
    requestController = new AbortController();

    setStatus('Поиск...');

    try {
      const result = await api(
        '/api/v1/search?q=' + encodeURIComponent(query) + '&limit=20',
        { signal: requestController.signal }
      );

      const groups = Array.isArray(result.groups)
        ? result.groups
        : Array.isArray(result.data)
          ? result.data
          : [];

      const tracks = groups.map(normalizeTrack).filter(t => t.id);

      renderResults(tracks);
      setStatus(tracks.length ? 'Найдено: ' + tracks.length : 'Ничего не найдено');
    } catch (error) {
      if (error.name === 'AbortError') return;
      $('#mo-results').innerHTML =
        '<div class="mo-empty">' + escapeHTML(error.message) + '</div>';
      setStatus('Ошибка поиска');
    }
  }

  function renderResults(tracks) {
    const box = $('#mo-results');
    if (!box) return;

    if (!tracks.length) {
      box.innerHTML = '<div class="mo-empty">Ничего не найдено.</div>';
      return;
    }

    box.innerHTML = tracks.map((track, index) => {
      const art = artworkURL(track);
      const cover = art
        ? `<img class="mo-cover" src="${escapeHTML(art)}" alt="" loading="lazy">`
        : '<div class="mo-cover mo-placeholder">♫</div>';

      return `
        <div class="mo-track" data-mo-index="${index}">
          ${cover}
          <div class="mo-meta">
            <span class="mo-title">${escapeHTML(track.title)}</span>
            <span class="mo-artist">${escapeHTML(track.artist)}</span>
          </div>
          <span class="mo-duration">${formatDuration(track.duration * 1000)}</span>
        </div>
      `;
    }).join('');

    box.querySelectorAll('[data-mo-index]').forEach((row, index) => {
      row.addEventListener('click', () => playTrack(tracks[index]));
    });
  }

  async function playTrack(track) {
    if (!track || !track.id) return;

    if (!settings.url) {
      notify('Сначала подключи MusOak');
      return;
    }

    notify('Подготавливаю трек...');

    try {
      let variant = track.variant;

      if (!variant) {
        const resolved = await api(
          '/api/v1/tracks/' + encodeURIComponent(track.id) + '/resolve',
          { method: 'POST' }
        );

        const variants = resolved.variants ||
          resolved.data?.variants || [];

        variant = variants.find(v => v.downloadable !== false) || variants[0];
      }

      if (!variant || !variant.id) {
        throw new Error('Для этого трека нет доступного аудио');
      }

      const download = await api(
        '/api/v1/media/' + encodeURIComponent(variant.id) + '/download?wait=1',
        { method: 'POST' }
      );

      const mediaPath =
        download.url ||
        download.mediaUrl ||
        download.media_url ||
        download.media?.url ||
        download.data?.url ||
        ('/api/v1/media/' + encodeURIComponent(variant.id));

      const source = /^https?:\/\//i.test(mediaPath)
        ? mediaPath
        : apiURL(mediaPath.startsWith('/') ? mediaPath : '/' + mediaPath);

      const playable = {
        id: 'musoak-' + track.id,
        title: track.title,
        artist: track.artist,
        duration: track.duration,
        thumb: artworkURL(track),
        cover: artworkURL(track),
        lookedUp: true,
        remote: true,
        src: source,
        addedAt: Date.now()
      };

      if (typeof window.playList !== 'function') {
        throw new Error('Плеер Vibe Music не найден');
      }

      window.playList([playable], 0);
      notify('Воспроизведение');
    } catch (error) {
      console.error('[MusOak]', error);
      notify(error.message || 'Не удалось воспроизвести трек');
    }
  }

  function init() {
    if (!document.body || !$('#filter')) return;
    createInterface();

    if (settings.url) connect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
