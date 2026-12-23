'use strict';

/* ================= Утилиты ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = (sec) => {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};
const fmtDb = (v) => `${v > 0 ? '+' : ''}${v} дБ`;
const hueOf = (s) => [...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const artistOf = (t) => t.artist || 'Без исполнителя';

const MAX_BYTES = 13 * 1024 * 1024;   // 13 МБ
const MAX_SECONDS = 4 * 60;           // 4 минуты
const BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const PRESETS = {
  'Ровно':   [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Бас':     [6, 5, 4, 2, 1, 0, 0, 0, 0, 0],
  'Рок':     [4, 3, 2, 0, -1, 0, 2, 3, 4, 4],
  'Поп':     [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  'Вокал':   [-2, -2, -1, 2, 4, 4, 3, 1, 0, -1],
  'Высокие': [0, 0, 0, 0, 1, 2, 4, 5, 6, 6],
};
const ACCENTS = ['#ff6b35', '#3ddc97', '#4cc9f0', '#f72585', '#ffd166'];

/* ================= Настройки и хранилище ================= */
const store = {
  get(k, d) {
    try { const v = localStorage.getItem('vm.' + k); return v === null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) { try { localStorage.setItem('vm.' + k, JSON.stringify(v)); } catch { /* переполнено */ } },
};
const defaults = {
  theme: 'dark', accent: ACCENTS[0], lyricOffset: 0, viz: true, volume: 0.9,
  eq: { on: true, preamp: 0, gains: PRESETS['Ровно'].slice(), preset: 'Ровно' },
};
const settings = { ...defaults, ...store.get('settings', {}) };
settings.eq = { ...defaults.eq, ...(settings.eq || {}) };
const saveSettings = () => store.set('settings', settings);

// Избранное — список id треков
const S = {
  locals: [],                                   // все загруженные треки
  favs: store.get('favs', []).filter((x) => typeof x === 'string'),
};
const lyrCache = new Map();

/* ================= IndexedDB ================= */
const DB = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('vibe-music', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('tracks', { keyPath: 'id' });
      req.onsuccess = () => resolve((this._db = req.result));
      req.onerror = () => reject(req.error);
    });
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tracks', mode);
      const req = fn(tx.objectStore('tracks'));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  },
  put(rec) { return this.run('readwrite', (s) => s.put(rec)); },
  get(id) { return this.run('readonly', (s) => s.get(id)); },
  del(id) { return this.run('readwrite', (s) => s.delete(id)); },
  all() { return this.run('readonly', (s) => s.getAll()); },
  clear() { return this.run('readwrite', (s) => s.clear()); },
};

/* ================= Уведомления ================= */
let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

/* ================= Имя файла → исполнитель и название ================= */
function parseName(filename) {
  let s = filename.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  // убираем мусор вроде (Official Video), [Lyrics], (Remastered 2011)
  s = s.replace(/[(\[][^)\]]*(official|video|lyrics?|audio|hd|hq|mv|clip|remaster\w*)[^)\]]*[)\]]/gi, '').trim();
  const m = s.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: s };
}

/* ================= Поиск обложки и исполнителя (iTunes) ================= */
async function findItunes(t) {
  const term = [t.artist, t.title].filter(Boolean).join(' ');
  const qs = new URLSearchParams({ term, media: 'music', entity: 'song', limit: '5' });
  const r = await fetch('https://itunes.apple.com/search?' + qs);
  if (!r.ok) return null;
  const j = await r.json();
  const want = norm(t.title);
  const hit = (j.results || []).find((x) => {
    const n = norm(x.trackName);
    return n && want && (n === want || n.includes(want) || want.includes(n));
  });
  if (!hit) return null;
  return {
    cover: (hit.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    artist: hit.artistName || '',
  };
}

// Не блокирует интерфейс: обложка и исполнитель появляются, когда ответ пришёл
async function enrich(t) {
  if (!t || t.lookedUp) return;
  let info = null;
  try { info = await findItunes(t); } catch { /* сеть недоступна */ }
  t.lookedUp = true;
  if (info) {
    if (info.cover) t.cover = info.cover;
    if (!t.artist && info.artist) t.artist = info.artist;
  }
  try {
    const rec = await DB.get(t.id);
    if (rec) {
      rec.cover = t.cover || null;
      rec.artist = t.artist;
      rec.lookedUp = true;
      await DB.put(rec);
    }
  } catch { /* не критично */ }
  refreshAll();
  if (P.cur && P.cur.id === t.id) onTrackChanged();
}

/* ================= Списки треков ================= */
const isFav = (t) => !!t && S.favs.includes(t.id);
const favTracks = () => S.favs.map((id) => S.locals.find((l) => l.id === id)).filter(Boolean);

function toggleFav(t) {
  if (!t) return;
  if (isFav(t)) {
    S.favs = S.favs.filter((x) => x !== t.id);
    toast('Убрано из избранного');
  } else {
    S.favs = [...S.favs, t.id];
    toast('Добавлено в избранное');
  }
  store.set('favs', S.favs);
  refreshAll();
}

function rowHTML(t, i, opts) {
  const cur = P.cur && P.cur.id === t.id ? ' is-current' : '';
  const cover = t.cover
    ? `<img loading="lazy" src="${esc(t.cover)}" alt="">`
    : `<div class="cover-ph" style="--h:${hueOf(t.title)}">♪</div>`;
  const del = opts.remove ? `<button class="icon-btn" data-del="${i}" aria-label="Удалить">✕</button>` : '';
  return `<div class="row${cur}" data-i="${i}" data-id="${esc(t.id)}">
    <div class="cover">${cover}<span class="glyph">▶</span></div>
    <div class="meta">
      <div class="title">${esc(t.title)}</div>
      <div class="sub">${esc(artistOf(t))}</div>
    </div>
    <span class="dur">${t.duration ? fmt(t.duration) : ''}</span>
    <button class="icon-btn fav${isFav(t) ? ' on' : ''}" data-fav="${i}" aria-label="В избранное">♥</button>
    ${del}
  </div>`;
}

function renderList(container, list, opts = {}) {
  container._list = list;
  if (!list.length) {
    container.innerHTML = opts.empty ? `<p class="muted empty">${esc(opts.empty)}</p>` : '';
    return;
  }
  container.innerHTML = list.map((t, i) => rowHTML(t, i, opts)).join('');
}

function bindList(container) {
  container.addEventListener('click', (e) => {
    const list = container._list || [];
    const fav = e.target.closest('[data-fav]');
    if (fav) { toggleFav(list[+fav.dataset.fav]); return; }
    const del = e.target.closest('[data-del]');
    if (del) { deleteTrack(list[+del.dataset.del]); return; }
    const row = e.target.closest('.row[data-i]');
    if (!row) return;
    const i = +row.dataset.i;
    if (container.id === 'queue-list') playIndex(i);
    else playList(list, i);
  });
}

function renderLibrary() {
  const q = $('#filter').value.trim().toLowerCase();
  const list = q
    ? S.locals.filter((t) => (t.title + ' ' + t.artist).toLowerCase().includes(q))
    : S.locals;
  renderList($('#library'), list, {
    remove: true,
    empty: S.locals.length ? 'Ничего не найдено' : 'Здесь пока пусто. Добавьте первые треки кнопкой выше.',
  });
}

function refreshAll() {
  renderLibrary();
  renderList($('#favs'), favTracks(), { empty: 'В избранном пока пусто. Нажмите ♥ у трека.' });
  renderList($('#queue-list'), P.list, { empty: 'Очередь пуста' });
  updateLikeBtn();
}

/* ================= Загруженные треки ================= */
function localTrack(rec) {
  return {
    id: rec.id,
    title: rec.title,
    artist: rec.artist || '',
    cover: rec.cover || null,
    duration: rec.duration,
    lookedUp: !!rec.lookedUp,
    src: URL.createObjectURL(rec.blob),
  };
}

function probeDuration(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = 'metadata';
    const done = () => URL.revokeObjectURL(url);
    a.onloadedmetadata = () => {
      const d = a.duration;
      done();
      if (isFinite(d) && d > 0) resolve(d);
      else reject(new Error('duration'));
    };
    a.onerror = () => { done(); reject(new Error('decode')); };
    a.src = url;
  });
}

async function addUploads(fileList) {
  const pending = [];
  for (const f of Array.from(fileList || [])) {
    const isAudio = /^audio\//.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i.test(f.name);
    if (!isAudio) { toast(`«${f.name}» — это не аудиофайл`); continue; }
    if (f.size > MAX_BYTES) { toast(`«${f.name}» больше 13 МБ`); continue; }
    let dur = 0;
    try { dur = await probeDuration(f); }
    catch { toast(`Не удалось прочитать «${f.name}»`); continue; }
    if (dur > MAX_SECONDS) { toast(`«${f.name}» длиннее 4 минут`); continue; }
    const { artist, title } = parseName(f.name);
    const rec = {
      id: 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      title, artist, duration: dur, size: f.size, addedAt: Date.now(),
      blob: f, cover: null, lookedUp: false,
    };
    try { await DB.put(rec); }
    catch { toast('Не удалось сохранить файл в этом браузере'); continue; }
    const t = localTrack(rec);
    S.locals.unshift(t);
    pending.push(t);
  }
  refreshAll();
  if (pending.length) toast(`Добавлено треков: ${pending.length}`);
  // обложки ищем параллельно, не дожидаясь друг друга
  pending.forEach((t) => enrich(t));
}

async function deleteTrack(t) {
  if (!t || !confirm(`Удалить «${t.title}»?`)) return;
  try { await DB.del(t.id); } catch { /* ignore */ }
  URL.revokeObjectURL(t.src);
  S.locals = S.locals.filter((l) => l.id !== t.id);
  if (S.favs.includes(t.id)) {
    S.favs = S.favs.filter((x) => x !== t.id);
    store.set('favs', S.favs);
  }
  P.list = P.list.filter((x) => x.id !== t.id);
  if (P.cur && P.cur.id === t.id) stopPlayback();
  refreshAll();
}

/* ================= Плеер ================= */
const audio = new Audio();
audio.preload = 'auto';
audio.volume = settings.volume;
const P = { cur: null, list: [], idx: -1, repeat: 'off', shuffle: false };

// Web Audio: эквалайзер и анализатор. Треки свои, поэтому CORS не мешает.
let ac = null, preGain = null, filters = [], analyser = null;

function ensureAudio() {
  if (!ac) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    ac = new Ctx();
    const srcNode = ac.createMediaElementSource(audio);
    preGain = ac.createGain();
    filters = BANDS.map((f, i) => {
      const b = ac.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    analyser = ac.createAnalyser();
    analyser.fftSize = 256;
    srcNode.connect(preGain);
    let node = preGain;
    filters.forEach((f) => { node.connect(f); node = f; });
    node.connect(analyser);
    analyser.connect(ac.destination);
    applyEq();
  }
  if (ac.state === 'suspended') ac.resume();
}

function applyEq() {
  const on = settings.eq.on;
  filters.forEach((b, i) => { b.gain.value = on ? settings.eq.gains[i] : 0; });
  if (preGain) preGain.gain.value = on ? Math.pow(10, settings.eq.preamp / 20) : 1;
}

audio.addEventListener('play', () => onPlayState(true));
audio.addEventListener('pause', () => onPlayState(false));
audio.addEventListener('ended', () => next(true));
audio.addEventListener('timeupdate', () => tick());
audio.addEventListener('loadedmetadata', () => {
  if (!P.cur) return;
  if (!P.cur.duration && isFinite(audio.duration)) P.cur.duration = audio.duration;
  tick();
});
audio.addEventListener('error', () => {
  if (P.cur) toast('Не удалось открыть файл');
});

function loadAndPlay(t) {
  P.cur = t;
  try { ensureAudio(); } catch { /* без эквалайзера */ }
  audio.src = t.src;
  audio.play().catch(() => { /* автозапуск заблокирован, нажмите play */ });
  onTrackChanged();
}

function playList(list, i) {
  if (!list[i]) return;
  P.list = list.slice();
  playIndex(i);
}

function playIndex(i) {
  if (i < 0 || i >= P.list.length) return;
  P.idx = i;
  loadAndPlay(P.list[i]);
  renderList($('#queue-list'), P.list, { empty: 'Очередь пуста' });
}

function nextIndex(auto) {
  if (!P.list.length) return -1;
  if (auto && P.repeat === 'one') return P.idx;
  if (P.shuffle && P.list.length > 1) {
    let r;
    do { r = Math.floor(Math.random() * P.list.length); } while (r === P.idx);
    return r;
  }
  let n = P.idx + 1;
  if (n >= P.list.length) {
    if (P.repeat === 'all') n = 0;
    else return -1;
  }
  return n;
}

function next(auto = false) {
  const n = nextIndex(auto);
  if (n < 0) {
    audio.pause();
    audio.currentTime = 0;
    onPlayState(false);
    return;
  }
  playIndex(n);
}

function prev() {
  if (audio.currentTime > 3 || P.idx <= 0) { audio.currentTime = 0; return; }
  playIndex(P.idx - 1);
}

function togglePlay() {
  if (!P.cur) {
    if (S.locals.length) playList(S.locals, 0);
    return;
  }
  if (audio.paused) {
    try { ensureAudio(); } catch { /* ignore */ }
    audio.play().catch(() => {});
  } else {
    audio.pause();
  }
}

function stopPlayback() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  P.cur = null;
  P.list = [];
  P.idx = -1;
  resetNowPlaying();
}

function resetNowPlaying() {
  $('#np-title').textContent = 'Ничего не играет';
  $('#np-artist').textContent = '';
  setCover($('#np-img'), $('#np-ph'), null);
  setCover($('#sheet-cover-img'), $('#sheet-cover-ph'), null);
  $('#lyrics-box').innerHTML = '';
  $('#lyrics-note').textContent = '';
  lyr.id = null; lyr.synced = []; lyr.els = []; lyr.active = -1;
  document.title = 'Vibe Music';
  updateLikeBtn();
}

let raf = 0;
function frame() {
  tick();
  if (!audio.paused) raf = requestAnimationFrame(frame);
}

function onPlayState(playing) {
  $('#play').textContent = playing ? '❚❚' : '▶';
  $('#play').setAttribute('aria-label', playing ? 'Пауза' : 'Играть');
  cancelAnimationFrame(raf);
  if (playing) raf = requestAnimationFrame(frame);
  else tick();
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
}

let seekDragging = false;
function tick() {
  const t = audio.currentTime || 0;
  const d = audio.duration || (P.cur && P.cur.duration) || 0;
  if (!seekDragging) {
    $('#seek').max = d || 0;
    $('#seek').value = t;
  }
  $('#t-now').textContent = fmt(t);
  $('#t-dur').textContent = fmt(d);
  lyricsTick(t);
  if (settings.viz && !$('#sheet').hidden) drawViz();
}

function setCover(img, ph, t) {
  if (t && t.cover) {
    img.src = t.cover;
    img.hidden = false;
    ph.hidden = true;
  } else {
    img.removeAttribute('src');
    img.hidden = true;
    ph.hidden = false;
    ph.style.setProperty('--h', hueOf(t ? t.title : ''));
  }
}

function onTrackChanged() {
  const t = P.cur;
  if (!t) return;
  $('#np-title').textContent = t.title;
  $('#np-artist').textContent = artistOf(t);
  setCover($('#np-img'), $('#np-ph'), t);
  setCover($('#sheet-cover-img'), $('#sheet-cover-ph'), t);
  document.title = `${t.title} — ${artistOf(t)} · Vibe Music`;
  $$('.row').forEach((r) => r.classList.toggle('is-current', r.dataset.id === t.id));
  renderList($('#queue-list'), P.list, { empty: 'Очередь пуста' });
  updateLikeBtn();
  updateMediaSession(t);
  $('#lyrics-note').textContent = 'Текст из LRCLIB. Синхронизация по полной длине файла.';
  loadLyrics(t);
}

function updateLikeBtn() {
  $('#np-like').classList.toggle('on', !!P.cur && isFav(P.cur));
}

function updateMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title,
    artist: artistOf(t),
    artwork: t.cover ? [{ src: t.cover, sizes: '600x600', type: 'image/jpeg' }] : [],
  });
}

function seekBy(sec) {
  if (!P.cur) return;
  const d = audio.duration || 0;
  audio.currentTime = clamp(audio.currentTime + sec, 0, d || Infinity);
}

/* ================= Синхронизированный текст (LRCLIB) ================= */
const lyr = { id: null, synced: [], els: [], active: -1 };

function parseLrc(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const line = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) out.push({ t: +s[1] * 60 + parseFloat(s[2]), text: line });
  }
  return out.sort((a, b) => a.t - b.t);
}

async function getLyrics(t) {
  if (lyrCache.has(t.id)) return lyrCache.get(t.id);
  const dur = Math.round(t.duration || 0);
  let data = null;
  if (t.artist) {
    try {
      const qs = new URLSearchParams({
        track_name: t.title,
        artist_name: t.artist,
        ...(dur ? { duration: String(dur) } : {}),
      });
      const r = await fetch('https://lrclib.net/api/get?' + qs);
      if (r.ok) data = await r.json();
    } catch { /* пробуем поиск */ }
  }
  if (!data) {
    try {
      const qs = new URLSearchParams({ track_name: t.title, ...(t.artist ? { artist_name: t.artist } : {}) });
      const r = await fetch('https://lrclib.net/api/search?' + qs);
      const arr = r.ok ? await r.json() : [];
      data = arr.find((x) => x.syncedLyrics) || arr[0] || null;
    } catch { /* текста нет */ }
  }
  const res = data
    ? { synced: data.syncedLyrics ? parseLrc(data.syncedLyrics) : [], plain: data.plainLyrics || '' }
    : { synced: [], plain: '' };
  lyrCache.set(t.id, res);
  return res;
}

async function loadLyrics(t) {
  lyr.id = t.id;
  lyr.synced = [];
  lyr.els = [];
  lyr.active = -1;
  const box = $('#lyrics-box');
  box.innerHTML = '<p class="muted">Загружаем текст…</p>';
  const res = await getLyrics(t);
  if (lyr.id !== t.id) return;   // трек уже сменился
  if (res.synced.length) {
    box.innerHTML = res.synced
      .map((l, i) => `<p class="lyric" data-i="${i}"><span>${esc(l.text) || '&nbsp;'}</span></p>`)
      .join('');
    lyr.synced = res.synced;
    lyr.els = $$('.lyric span', box);
    box.onclick = (e) => {
      const p = e.target.closest('.lyric');
      if (!p || !P.cur) return;
      audio.currentTime = Math.max(0, lyr.synced[+p.dataset.i].t + settings.lyricOffset);
    };
  } else if (res.plain) {
    box.innerHTML = `<div class="plain">${res.plain.split('\n').map((x) => `<p>${esc(x) || '&nbsp;'}</p>`).join('')}</div>`;
    box.onclick = null;
  } else {
    box.innerHTML = '<p class="muted">Текст для этого трека не найден в LRCLIB</p>';
    box.onclick = null;
  }
}

function lyricsTick(time) {
  const L = lyr.synced;
  if (!L.length) return;
  const t = time - settings.lyricOffset;
  let i = -1;
  for (let k = 0; k < L.length && L[k].t <= t; k++) i = k;
  if (i !== lyr.active) {
    if (lyr.active >= 0 && lyr.els[lyr.active]) lyr.els[lyr.active].parentElement.classList.remove('active');
    lyr.active = i;
    if (i >= 0) {
      const p = lyr.els[i].parentElement;
      p.classList.add('active');
      scrollLyricIntoView(p);
    }
  }
  if (i >= 0) {
    const a = L[i].t;
    const b = L[i + 1] ? L[i + 1].t : a + 5;
    const pct = clamp((t - a) / Math.max(0.1, b - a) * 100, 0, 100);
    lyr.els[i].style.setProperty('--p', pct.toFixed(1) + '%');
  }
}

function scrollLyricIntoView(p) {
  const box = $('#lyrics-box');
  const top = p.offsetTop - box.clientHeight / 2 + p.offsetHeight / 2;
  box.scrollTo({ top, behavior: 'smooth' });
}

/* ================= Визуализатор ================= */
const viz = $('#viz');
const vctx = viz.getContext('2d');
let vizData = null;

function drawViz() {
  const dpr = window.devicePixelRatio || 1;
  const W = viz.clientWidth;
  const H = viz.clientHeight;
  if (!W || !H) return;
  if (viz.width !== Math.round(W * dpr) || viz.height !== Math.round(H * dpr)) {
    viz.width = Math.round(W * dpr);
    viz.height = Math.round(H * dpr);
  }
  vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  vctx.clearRect(0, 0, W, H);
  if (!analyser) return;
  if (!vizData) vizData = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(vizData);
  const bars = 42, gap = 3;
  const bw = (W - gap * (bars - 1)) / bars;
  vctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff6b35';
  for (let i = 0; i < bars; i++) {
    const v = vizData[Math.floor(i * vizData.length * 0.6 / bars)] / 255;
    const h = Math.max(2, v * H);
    vctx.fillRect(i * (bw + gap), H - h, bw, h);
  }
}

/* ================= Панель текста / очереди ================= */
let sheetPane = 'lyrics';
function showSheet(pane) {
  sheetPane = pane;
  $('#sheet').hidden = false;
  $$('[data-sheet]').forEach((b) => b.classList.toggle('active', b.dataset.sheet === pane));
  $('#sheet-lyrics').hidden = pane !== 'lyrics';
  $('#sheet-queue').hidden = pane !== 'queue';
  if (pane === 'lyrics' && lyr.active >= 0) scrollLyricIntoView(lyr.els[lyr.active].parentElement);
}
function toggleSheet(pane) {
  if (!$('#sheet').hidden && sheetPane === pane) $('#sheet').hidden = true;
  else showSheet(pane);
}

/* ================= Эквалайзер ================= */
function buildEq() {
  $('#eq-bands').innerHTML = BANDS.map((f, i) => {
    const v = settings.eq.gains[i];
    const label = f >= 1000 ? `${f / 1000} кГц` : `${f} Гц`;
    return `<label class="band"><span class="hz">${label}</span>
      <input type="range" min="-12" max="12" step="0.5" value="${v}" data-band="${i}">
      <span class="db">${fmtDb(v)}</span></label>`;
  }).join('');
  $('#eq-preset').innerHTML = [...Object.keys(PRESETS), 'Своя']
    .map((n) => `<option${n === settings.eq.preset ? ' selected' : ''}>${n}</option>`).join('');
  $('#eq-preamp').value = settings.eq.preamp;
  $('#eq-preamp-val').textContent = fmtDb(settings.eq.preamp);
  $('#eq-on').checked = settings.eq.on;
}

function bindEq() {
  $('#eq-bands').addEventListener('input', (e) => {
    const i = e.target.dataset.band;
    if (i == null) return;
    settings.eq.gains[+i] = +e.target.value;
    settings.eq.preset = 'Своя';
    e.target.nextElementSibling.textContent = fmtDb(+e.target.value);
    $('#eq-preset').value = 'Своя';
    applyEq();
    saveSettings();
  });
  $('#eq-preamp').addEventListener('input', (e) => {
    settings.eq.preamp = +e.target.value;
    $('#eq-preamp-val').textContent = fmtDb(settings.eq.preamp);
    applyEq();
    saveSettings();
  });
  $('#eq-on').addEventListener('change', (e) => {
    settings.eq.on = e.target.checked;
    applyEq();
    saveSettings();
  });
  $('#eq-preset').addEventListener('change', (e) => {
    const g = PRESETS[e.target.value];
    if (!g) return;
    settings.eq.gains = g.slice();
    settings.eq.preset = e.target.value;
    buildEq();
    applyEq();
    saveSettings();
  });
  $('#eq-reset').addEventListener('click', () => {
    settings.eq.gains = PRESETS['Ровно'].slice();
    settings.eq.preamp = 0;
    settings.eq.preset = 'Ровно';
    buildEq();
    applyEq();
    saveSettings();
  });
  $('#eq-close').addEventListener('click', () => { $('#eq-modal').hidden = true; });
  $('#eq-modal').addEventListener('click', (e) => { if (e.target.id === 'eq-modal') $('#eq-modal').hidden = true; });
}

/* ================= Настройки ================= */
function applyTheme() {
  const theme = settings.theme === 'auto'
    ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : settings.theme;
  document.documentElement.dataset.theme = theme;
}

function applyAccent() {
  document.documentElement.style.setProperty('--accent', settings.accent);
  $$('.swatch').forEach((s) => {
    s.style.borderColor = s.dataset.c === settings.accent ? 'var(--text)' : 'transparent';
  });
}

function buildSettings() {
  const sel = $('#set-theme');
  sel.value = settings.theme;
  sel.addEventListener('change', () => { settings.theme = sel.value; saveSettings(); applyTheme(); });

  $('#set-accent').innerHTML = ACCENTS
    .map((c) => `<button class="swatch" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join('');
  $('#set-accent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    settings.accent = b.dataset.c;
    saveSettings();
    applyAccent();
  });
  applyAccent();

  const off = $('#set-offset');
  const offVal = () => { $('#set-offset-val').textContent = `${settings.lyricOffset.toFixed(1)} с`; };
  off.value = settings.lyricOffset;
  offVal();
  off.addEventListener('input', () => {
    settings.lyricOffset = +off.value;
    offVal();
    saveSettings();
  });

  const vizBox = $('#set-viz');
  vizBox.checked = settings.viz;
  vizBox.addEventListener('change', () => { settings.viz = vizBox.checked; saveSettings(); });

  $('#clear-favs').addEventListener('click', () => {
    if (!confirm('Очистить избранное?')) return;
    S.favs = [];
    store.set('favs', S.favs);
    refreshAll();
  });
  $('#clear-uploads').addEventListener('click', async () => {
    if (!confirm('Удалить все загруженные треки?')) return;
    try { await DB.clear(); } catch { /* ignore */ }
    S.locals.forEach((l) => URL.revokeObjectURL(l.src));
    S.locals = [];
    S.favs = [];
    store.set('favs', S.favs);
    stopPlayback();
    refreshAll();
  });
}

/* ================= Навигация ================= */
function showView(name) {
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
}

/* ================= Медиа-клавиши и клавиатура ================= */
function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const handlers = {
    play: () => audio.play().catch(() => {}),
    pause: () => audio.pause(),
    previoustrack: () => prev(),
    nexttrack: () => next(),
    seekbackward: () => seekBy(-10),
    seekforward: () => seekBy(10),
    seekto: (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; },
  };
  for (const [k, f] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(k, f); } catch { /* не поддерживается */ }
  }
}

function bindKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select, button')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowRight') { seekBy(5); }
    else if (e.code === 'ArrowLeft') { seekBy(-5); }
    else if (e.key === 'n' || e.key === 'N') { next(); }
    else if (e.key === 'p' || e.key === 'P') { prev(); }
  });
}

/* ================= Инициализация ================= */
function init() {
  applyTheme();
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyTheme);

  // Вкладки и тема
  $$('.tab').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  $('#theme-btn').addEventListener('click', () => {
    const order = ['dark', 'light', 'auto'];
    settings.theme = order[(order.indexOf(settings.theme) + 1) % order.length];
    saveSettings();
    applyTheme();
    $('#set-theme').value = settings.theme;
    toast('Тема: ' + { dark: 'тёмная', light: 'светлая', auto: 'как в системе' }[settings.theme]);
  });

  // Библиотека
  $('#filter').addEventListener('input', renderLibrary);
  ['#library', '#favs', '#queue-list'].forEach((s) => bindList($(s)));

  const fileInput = $('#file-input');
  fileInput.addEventListener('change', (e) => { addUploads(e.target.files); e.target.value = ''; });
  const drop = $('#drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    addUploads(e.dataTransfer.files);
  });

  // Плеер
  $('#play').addEventListener('click', togglePlay);
  $('#next').addEventListener('click', () => next());
  $('#prev').addEventListener('click', prev);
  $('#shuffle').addEventListener('click', () => {
    P.shuffle = !P.shuffle;
    $('#shuffle').classList.toggle('on', P.shuffle);
  });
  $('#repeat').addEventListener('click', () => {
    P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat];
    const b = $('#repeat');
    b.classList.toggle('on', P.repeat !== 'off');
    b.textContent = P.repeat === 'one' ? '↻1' : '↻';
    b.title = { off: 'Повтор выключен', all: 'Повтор очереди', one: 'Повтор трека' }[P.repeat];
  });
  $('#np-like').addEventListener('click', () => toggleFav(P.cur));
  $('#np-open').addEventListener('click', () => toggleSheet('lyrics'));
  $('#btn-lyrics').addEventListener('click', () => toggleSheet('lyrics'));
  $('#btn-queue').addEventListener('click', () => toggleSheet('queue'));
  $('#btn-eq').addEventListener('click', () => { buildEq(); $('#eq-modal').hidden = false; });
  $('#sheet-close').addEventListener('click', () => { $('#sheet').hidden = true; });
  $$('[data-sheet]').forEach((b) => b.addEventListener('click', () => showSheet(b.dataset.sheet)));

  const seek = $('#seek');
  seek.addEventListener('pointerdown', () => { seekDragging = true; });
  seek.addEventListener('input', () => { $('#t-now').textContent = fmt(+seek.value); });
  seek.addEventListener('change', () => {
    if (P.cur) audio.currentTime = +seek.value;
    seekDragging = false;
  });

  const vol = $('#volume');
  vol.value = settings.volume;
  vol.addEventListener('input', () => {
    settings.volume = +vol.value;
    audio.volume = settings.volume;
    saveSettings();
  });

  bindEq();
  buildSettings();
  bindKeyboard();
  setupMediaSession();
  resetNowPlaying();
  $('#eq-modal').hidden = true;

  // Треки из прошлых визитов
  DB.all()
    .then((recs) => {
      S.locals = (recs || []).sort((a, b) => b.addedAt - a.addedAt).map(localTrack);
      refreshAll();
      // обложки для старых треков, которые ещё не искали
      S.locals.filter((t) => !t.lookedUp).forEach((t) => enrich(t));
    })
    .catch(() => {
      toast('Хранилище браузера недоступно, треки не сохранятся');
      refreshAll();
    });
  refreshAll();
}

init();
