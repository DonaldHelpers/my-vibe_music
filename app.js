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
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Иконки Lucide
function icons() {
  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
}
function setIcon(el, name) {
  el.innerHTML = `<i data-lucide="${name}"></i>`;
  icons();
}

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

/* ================= Настройки и метаданные ================= */
const store = {
  get(k, d) {
    try { const v = localStorage.getItem('vm.' + k); return v === null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) { try { localStorage.setItem('vm.' + k, JSON.stringify(v)); } catch { /* переполнено */ } },
};
const defaults = {
  theme: 'dark', accent: ACCENTS[0], lyricOffset: 0, volume: 0.9,
  eq: { on: true, preamp: 0, gains: PRESETS['Ровно'].slice(), preset: 'Ровно' },
};
const settings = { ...defaults, ...store.get('settings', {}) };
settings.eq = { ...defaults.eq, ...(settings.eq || {}) };
const saveSettings = () => store.set('settings', settings);

const S = {
  locals: [],                                            // все треки (с src)
  favs: store.get('favs', []).filter((x) => typeof x === 'string'),
};
const lyrCache = new Map();

// Метаданные треков (без blob) — в localStorage. Сами файлы — в Blob-хранилище.
function saveMeta() {
  store.set('tracks', S.locals.map(({ src, ...m }) => m));
}

/* ================= Blob-хранилище ================= */
// 1) IndexedDB  2) Cache API  3) память (до перезагрузки)
const memBlobs = new Map();
const blobDB = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('no idb')); return; }
      const req = indexedDB.open('vibe-music-blobs', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('blobs', { keyPath: 'id' });
      req.onsuccess = () => resolve((this._db = req.result));
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', mode);
      const req = fn(tx.objectStore('blobs'));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('abort'));
    });
  },
};
const CACHE_NAME = 'vm-blobs';

async function saveBlob(id, file) {
  try { await blobDB.run('readwrite', (s) => s.put({ id, blob: file })); return 'idb'; } catch { /* дальше */ }
  try {
    const c = await caches.open(CACHE_NAME);
    await c.put('/blob/' + id, new Response(file));
    return 'cache';
  } catch { /* дальше */ }
  memBlobs.set(id, file);
  return 'memory';
}

async function getBlob(id) {
  if (memBlobs.has(id)) return memBlobs.get(id);
  try {
    const r = await blobDB.run('readonly', (s) => s.get(id));
    if (r && r.blob) return r.blob;
  } catch { /* дальше */ }
  try {
    const c = await caches.open(CACHE_NAME);
    const m = await c.match('/blob/' + id);
    if (m) return await m.blob();
  } catch { /* нет */ }
  return null;
}

async function delBlob(id) {
  memBlobs.delete(id);
  try { await blobDB.run('readwrite', (s) => s.delete(id)); } catch { /* ignore */ }
  try { const c = await caches.open(CACHE_NAME); await c.delete('/blob/' + id); } catch { /* ignore */ }
}

async function clearAllBlobs() {
  memBlobs.clear();
  try { await blobDB.run('readwrite', (s) => s.clear()); } catch { /* ignore */ }
  try { await caches.delete(CACHE_NAME); } catch { /* ignore */ }
}

/* ================= Уведомления ================= */
let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

let noticeTrack = null;
function showNotice(text, track) {
  noticeTrack = track;
  $('#notice-text').textContent = text;
  $('#notice').hidden = false;
}
function hideNotice() { $('#notice').hidden = true; noticeTrack = null; }

/* ================= Имя файла → исполнитель и название ================= */
function parseName(filename) {
  let s = filename.replace(/\.[^.]+$/, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/[(\[][^)\]]*(official|video|lyrics?|audio|hd|hq|mv|clip|remaster\w*)[^)\]]*[)\]]/gi, '').trim();
  const m = s.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: s };
}

const trackKey = (artist, title) => norm(artist) + '|' + norm(title);
function findDuplicate(artist, title) {
  const k = trackKey(artist, title);
  return S.locals.find((t) => trackKey(t.artist, t.title) === k) || null;
}

/* ================= Обложка и исполнитель (iTunes) ================= */
async function itunesSearch(term, country) {
  const qs = new URLSearchParams({ term, country, media: 'music', entity: 'song', limit: '10' });
  const r = await fetch('https://itunes.apple.com/search?' + qs);
  if (!r.ok) throw new Error('itunes ' + r.status);
  const j = await r.json();
  return j.results || [];
}

// Ищем по «исполнитель + название», потом по одному названию; в российском и мировом каталоге
async function findItunes(t) {
  const terms = [...new Set([[t.artist, t.title].filter(Boolean).join(' '), t.title].filter(Boolean))];
  const want = norm(t.title);
  const wantArtist = norm(t.artist);
  const titleOk = (x) => {
    const n = norm(x.trackName);
    return !!n && !!want && (n === want || n.includes(want) || want.includes(n));
  };
  const artistOk = (x) => {
    if (!wantArtist) return true;
    const a = norm(x.artistName);
    return !!a && (a.includes(wantArtist) || wantArtist.includes(a));
  };
  let hit = null;
  for (const term of terms) {
    for (const country of ['RU', 'US']) {
      const results = await itunesSearch(term, country);
      hit = results.find((x) => x.artworkUrl100 && titleOk(x) && artistOk(x)) || null;
      if (hit) break;
    }
    if (hit) break;
  }
  if (!hit) return null;
  return {
    thumb: hit.artworkUrl100.replace('100x100bb', '200x200bb'),   // для списков — легче
    cover: hit.artworkUrl100.replace('100x100bb', '400x400bb'),   // для полного плеера
    artist: hit.artistName || '',
  };
}

async function enrich(t) {
  if (!t || t.lookedUp) return;
  let info = null;
  try { info = await findItunes(t); }
  catch { return; }          // сеть недоступна — попробуем при следующем открытии
  t.lookedUp = true;
  if (info) {
    t.thumb = info.thumb;
    t.cover = info.cover;
    if (!t.artist && info.artist) t.artist = info.artist;
    // прогреваем кэш браузера, чтобы картинка открылась сразу
    const img = new Image();
    img.decoding = 'async';
    img.src = t.thumb;
  }
  saveMeta();
  refreshAll();
  if (P.cur && P.cur.id === t.id) onTrackChanged();
}

/* ================= Списки ================= */
const isFav = (t) => !!t && S.favs.includes(t.id);
const favTracks = () => S.favs.map((id) => S.locals.find((l) => l.id === id)).filter(Boolean);

function toggleFav(t) {
  if (!t) return;
  S.favs = isFav(t) ? S.favs.filter((x) => x !== t.id) : [...S.favs, t.id];
  store.set('favs', S.favs);
  refreshAll();
}

function rowHTML(t, i, opts) {
  const cur = P.cur && P.cur.id === t.id ? ' is-current' : '';
  const img = t.thumb || t.cover;
  const cover = img
    ? `<img loading="lazy" decoding="async" src="${esc(img)}" alt="">`
    : `<span class="ph"><i data-lucide="music"></i></span>`;
  const del = opts.remove
    ? `<button class="icon-btn" data-del="${i}" aria-label="Удалить"><i data-lucide="x"></i></button>`
    : '';
  return `<div class="row${cur}" data-i="${i}" data-id="${esc(t.id)}">
    <div class="cover">${cover}</div>
    <div class="meta">
      <span class="title">${esc(t.title)}</span>
      <span class="sub">${esc(t.artist)}</span>
    </div>
    <span class="dur">${t.duration ? fmt(t.duration) : ''}</span>
    <button class="icon-btn fav${isFav(t) ? ' on' : ''}" data-fav="${i}" aria-label="В избранное"><i data-lucide="heart"></i></button>
    ${del}
  </div>`;
}

function renderList(container, list, opts = {}) {
  container._list = list;
  if (container.id === 'queue-list') $('#queue-count').textContent = list.length;
  if (!list.length) {
    container.innerHTML = opts.addButton
      ? `<button class="empty-add" data-add aria-label="Добавить треки"><i data-lucide="plus"></i></button>`
      : '';
  } else {
    container.innerHTML = list.map((t, i) => rowHTML(t, i, opts)).join('');
  }
  icons();
}

function bindList(container) {
  container.addEventListener('click', (e) => {
    if (e.target.closest('[data-add]')) { $('#file-input').click(); return; }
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
  renderList($('#library'), list, { remove: true, addButton: !S.locals.length });
  searchAudius(q);
}

/* ================= Audius (открытый каталог треков) ================= */
const AUDIUS = 'https://api.audius.co/v1';
const AUDIUS_APP = 'VibeMusic';
const streamUrl = (aid) => `${AUDIUS}/tracks/${encodeURIComponent(aid)}/stream?app_name=${AUDIUS_APP}`;
const artUrl = (x, size) => (x.artwork && (x.artwork[size] || x.artwork['480x480'] || x.artwork['150x150'])) || null;

async function audiusSearch(q) {
  const params = { query: q, limit: '15', app_name: AUDIUS_APP };
  // два варианта адреса поиска: пробуем по очереди
  const attempts = [
    `${AUDIUS}/tracks/search?${new URLSearchParams(params)}`,
    `${AUDIUS}/search/full?${new URLSearchParams({ ...params, kind: 'tracks' })}`,
  ];
  let items = null, lastErr = null;
  for (const url of attempts) {
    try {
      const r = await fetch(url);
      if (!r.ok) { lastErr = new Error('HTTP ' + r.status); continue; }
      const j = await r.json();
      const d = j.data;
      const arr = Array.isArray(d) ? d : (d && Array.isArray(d.tracks) ? d.tracks : null);
      if (arr) { items = arr; break; }
    } catch (e) { lastErr = e; }
  }
  if (!items) throw lastErr || new Error('bad response');
  return toTracks(items);
}

// Новинки Audius: показываются, когда строка поиска пустая
async function audiusNew() {
  const qs = new URLSearchParams({ limit: '20', app_name: AUDIUS_APP });
  // сначала новинки, если адрес не работает или пусто — популярное
  const sources = [
    { path: '/tracks/best_new_releases', label: 'Новинки на VM' },
    { path: '/tracks/trending', label: 'В тренде на VM' },
  ];
  let lastErr = new Error('empty');
  for (const s of sources) {
    try {
      const r = await fetch(`${AUDIUS}${s.path}?${qs}`);
      if (!r.ok) { lastErr = new Error('HTTP ' + r.status); continue; }
      const j = await r.json();
      const d = j.data;
      const arr = Array.isArray(d) ? d : (d && Array.isArray(d.tracks) ? d.tracks : []);
      const list = toTracks(arr);
      if (list.length) return { list, label: s.label };
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

function toTracks(items) {
  return items.filter((x) => x && x.id && x.title).map((x) => ({
    id: 'audius-' + x.id,
    aid: x.id,
    remote: true,
    title: x.title,
    artist: (x.user && x.user.name) || '',
    duration: Number(x.duration) || 0,
    thumb: artUrl(x, '150x150'),
    cover: artUrl(x, '480x480'),
    lookedUp: true,
    addedAt: Date.now(),
    src: streamUrl(x.id),
  }));
}

let auditTimer = null, auditSeq = 0;
let newCache = null;
async function loadNewReleases() {
  const box = $('#audius'), head = $('#audius-title');
  if (!newCache) {
    try { newCache = await audiusNew(); }
    catch (e) {
      const why = String(e && e.message).startsWith('HTTP') ? e.message : 'нет связи с сервером';
      head.hidden = false;
      head.textContent = 'Новинки: ' + why;
      box._list = []; box.innerHTML = '';
      return;
    }
  }
  head.hidden = false;
  head.textContent = newCache.label;
  renderList(box, newCache.list);
}
function searchAudius(q) {
  clearTimeout(auditTimer);
  const box = $('#audius'), head = $('#audius-title');
  if (q.length < 2) { clearTimeout(auditTimer); loadNewReleases(); return; }
  auditTimer = setTimeout(async () => {
    const seq = ++auditSeq;
    let list = [], failed = false;
    try { list = await audiusSearch(q); } catch { failed = true; }
    if (seq !== auditSeq) return;             // ответ устарел — пришёл новый запрос
    head.hidden = false;
    head.textContent = failed ? 'В Audius: нет связи с сервером'
      : list.length ? 'В Audius' : 'В Audius: ничего не найдено';
    renderList(box, list);
  }, 450);
}

// Нажатие на результат Audius: трек сохраняется в библиотеку и начинает играть
$('#audius').addEventListener('click', (e) => {
  const list = $('#audius')._list || [];
  const row = e.target.closest('.row[data-i]');
  const fav = e.target.closest('[data-fav]');
  const i = fav ? +fav.dataset.fav : row ? +row.dataset.i : -1;
  const t = list[i];
  if (!t) return;
  if (!S.locals.some((x) => x.id === t.id)) {
    S.locals.unshift({ ...t });
    saveMeta();
  }
  if (fav) { toggleFav(S.locals.find((x) => x.id === t.id)); return; }
  playList(list, i);
  refreshAll();
});

function refreshAll() {
  renderLibrary();
  renderList($('#favs'), favTracks());
  renderList($('#queue-list'), P.list);
  updateLikeBtn();
}

/* ================= Загрузка ================= */
function trackFromRec(meta, blob) {
  return { ...meta, src: URL.createObjectURL(blob) };
}

async function addUploads(fileList) {
  const added = [];
  let storage = 'idb';
  for (const f of Array.from(fileList || [])) {
    const isAudio = /^audio\//.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus)$/i.test(f.name);
    if (!isAudio) { toast('Это не аудиофайл'); continue; }

    // Проверка дубликата: тот же исполнитель и название — не загружаем, предлагаем слушать
    const { artist, title } = parseName(f.name);
    const dup = findDuplicate(artist, title);
    if (dup) { showNotice('Такой трек уже есть', dup); continue; }

    if (f.size > MAX_BYTES) { toast('Файл больше 13 МБ'); continue; }
    let dur = 0;
    try { dur = await probeDuration(f); }
    catch { toast('Не удалось прочитать файл'); continue; }
    if (dur > MAX_SECONDS) { toast('Трек длиннее 4 минут'); continue; }

    const id = 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    storage = await saveBlob(id, f);
    const meta = {
      id, title, artist, name: f.name, duration: dur, addedAt: Date.now(),
      thumb: null, cover: null, lookedUp: false,
    };
    const t = trackFromRec(meta, f);
    S.locals.unshift(t);
    added.push(t);
  }
  saveMeta();
  refreshAll();
  if (added.length) toast(added.length === 1 ? 'Трек добавлен' : `Добавлено: ${added.length}`);
  if (storage === 'memory' && added.length) {
    toast('Браузер не сохраняет файлы: после закрытия страницы треки пропадут');
  }
  added.forEach((t) => enrich(t));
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

async function deleteTrack(t) {
  if (!t || !confirm(`Удалить «${t.title}»?`)) return;
  await delBlob(t.id);
  URL.revokeObjectURL(t.src);
  S.locals = S.locals.filter((l) => l.id !== t.id);
  if (S.favs.includes(t.id)) {
    S.favs = S.favs.filter((x) => x !== t.id);
    store.set('favs', S.favs);
  }
  P.list = P.list.filter((x) => x.id !== t.id);
  saveMeta();
  if (P.cur && P.cur.id === t.id) stopPlayback();
  refreshAll();
}

/* ================= Плеер ================= */
const audio = new Audio();
audio.preload = 'auto';
audio.volume = settings.volume;
const P = { cur: null, list: [], idx: -1, repeat: 'off', shuffle: false };

// Web Audio: эквалайзер. Треки свои, CORS не мешает.
let ac = null, preGain = null, filters = [];
let mainGain = null;           // громкость основного трека (для сведения)
let fading = null;             // уходящий трек при сведении

function ensureAudio() {
  // В APK звук идёт напрямую через плеер: через Web Audio в фоне он хрипит
  if (isNative()) return;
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
    mainGain = ac.createGain();
    srcNode.connect(mainGain);
    mainGain.connect(preGain);
    let node = preGain;
    filters.forEach((f) => { node.connect(f); node = f; });
    node.connect(ac.destination);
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
audio.addEventListener('error', () => { if (P.cur) toast('Не удалось открыть файл'); });

function loadAndPlay(t) {
  P.cur = t;
  try { ensureAudio(); } catch { /* без эквалайзера */ }
  stopFade();
  resetMainGain();
  audio.crossOrigin = t.remote && !isNative() ? 'anonymous' : null;   // CORS нужен только для эквалайзера в браузере
  audio.src = t.src;
  audio.play().catch(() => {});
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
  $('#mini').hidden = true;
  document.body.classList.remove('has-mini');
  closeFull();
  updateLikeBtn();
  renderList($('#queue-list'), P.list);
}

let raf = 0;
function frame() {
  tick();
  if (!audio.paused) raf = requestAnimationFrame(frame);
}

/* ================= Фон и экран блокировки (только в APK) ================= */
const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
if (isNative()) document.documentElement.classList.add('native');
function nativeCall(plugin, method, opts) {
  const c = window.Capacitor;
  if (!c) return;
  try {
    const p = typeof c.nativePromise === 'function'
      ? c.nativePromise(plugin, method, opts)
      : c.Plugins && c.Plugins[plugin] && c.Plugins[plugin][method](opts);
    if (p && p.catch) p.catch(() => {});
  } catch { /* ignore */ }
}
// служба с уведомлением держит звук при выключенном экране
function syncBackground(playing) {
  if (!isNative()) return;
  if (playing && P.cur) nativeCall('Playback', 'start', { title: P.cur.title || '', artist: P.cur.artist || '' });
  else if (!playing) nativeCall('Playback', 'stop');
}
// Chrome приостанавливает AudioContext в фоне — возвращаем его, когда играет
function resumeAudioCtx() {
  if (ac && ac.state === 'suspended' && !audio.paused) ac.resume().catch(() => {});
}
document.addEventListener('visibilitychange', resumeAudioCtx);

function onPlayState(playing) {
  syncBackground(playing);
  if (playing) resumeAudioCtx();
  const icon = playing ? 'pause' : 'play';
  setIcon($('#play'), icon);
  setIcon($('#mini-play'), icon);
  setIcon($('#compact-play'), icon);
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
  $('#mini-progress').style.width = d ? (t / d * 100) + '%' : '0%';
  maybeCrossfade();
  lyricsTick(t);
}

/* ================= Сведение треков ================= */
const XF = 4; // секунд перехода: уходящий трек гаснет, следующий нарастает
function stopFade() {
  if (!fading) return;
  clearTimeout(fading.timer);
  try { fading.el.pause(); fading.el.removeAttribute('src'); fading.el.load(); } catch { /* ignore */ }
  fading = null;
}
function resetMainGain() {
  if (!mainGain || !ac) return;
  mainGain.gain.cancelScheduledValues(ac.currentTime);
  mainGain.gain.setValueAtTime(1, ac.currentTime);
}
function maybeCrossfade() {
  if (!ac || !mainGain || !preGain || !P.cur || audio.paused || fading) return;
  const d = audio.duration;
  if (!isFinite(d) || d < XF * 3 || d - audio.currentTime > XF || P.repeat === 'one') return;
  const n = nextIndex(true);
  if (n < 0 || n === P.idx) return;
  const now = ac.currentTime;
  // уходящий трек продолжает играть отдельно и тихо гаснет
  const old = new Audio();
  old.src = audio.src;
  old.crossOrigin = audio.crossOrigin;
  old.volume = audio.volume;
  old.currentTime = audio.currentTime;
  const g = ac.createGain();
  ac.createMediaElementSource(old).connect(g);
  g.connect(preGain);
  g.gain.setValueAtTime(1, now);
  g.gain.linearRampToValueAtTime(0, now + XF);
  old.play().catch(() => {});
  fading = { el: old, timer: setTimeout(stopFade, XF * 1000 + 300) };
  // следующий трек стартует тихо и нарастает
  P.idx = n;
  P.cur = P.list[n];
  audio.crossOrigin = P.cur.remote ? 'anonymous' : null;
  audio.src = P.cur.src;
  audio.play().catch(() => {});
  mainGain.gain.cancelScheduledValues(now);
  mainGain.gain.setValueAtTime(0, now);
  mainGain.gain.linearRampToValueAtTime(1, now + XF);
  onTrackChanged();
}

function setCover(img, ph, t, key = 'cover') {
  const src = t ? (t[key] || (key === 'thumb' ? t.cover : t.thumb)) : null;
  if (src) {
    img.src = src;
    img.hidden = false;
    ph.hidden = true;
  } else {
    img.removeAttribute('src');
    img.hidden = true;
    ph.hidden = false;
  }
}

function onTrackChanged() {
  const t = P.cur;
  if (!t) return;
  $('#mini').hidden = !$('#full').hidden;
  document.body.classList.add('has-mini');
  $('#mini-title').textContent = t.title;
  $('#mini-artist').textContent = t.artist;
  setCover($('#mini-img'), $('#mini-ph'), t, 'thumb');
  updateFull();
  updateLikeBtn();
  renderList($('#queue-list'), P.list);
  $$('.row').forEach((r) => r.classList.toggle('is-current', r.dataset.id === t.id));
  updateMediaSession(t);
  loadLyrics(t);
  document.title = t.artist ? `${t.title} — ${t.artist}` : t.title;
}

function updateFull() {
  const t = P.cur;
  if (!t) return;
  $('#full-title').textContent = t.title;
  $('#full-artist').textContent = t.artist;
  setCover($('#full-img'), $('#full-ph'), t, 'cover');
  $('#compact-title').textContent = t.title;
  $('#compact-artist').textContent = t.artist;
  setCover($('#compact-img'), $('#compact-ph'), t, 'thumb');
  const bg = $('#full-bg');
  if (t.cover) { bg.src = t.cover; bg.hidden = false; } else { bg.removeAttribute('src'); bg.hidden = true; }
}

function updateLikeBtn() {
  const on = !!P.cur && isFav(P.cur);
  $('#full-like').classList.toggle('on', on);
}

function updateMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title,
    artist: t.artist,
    artwork: t.cover ? [{ src: t.cover, sizes: '400x400', type: 'image/jpeg' }] : [],
  });
}

function seekBy(sec) {
  if (!P.cur) return;
  const d = audio.duration || 0;
  audio.currentTime = clamp(audio.currentTime + sec, 0, d || Infinity);
}

/* ================= Полноэкранный плеер ================= */
function openFull() {
  if (!P.cur) return;
  $('#full').hidden = false;
  $('#mini').hidden = true;
  document.body.style.overflow = 'hidden';
  updateFull();
}
function closeFull() {
  $('#full').hidden = true;
  document.body.style.overflow = '';
  if (P.cur) {
    $('#mini').hidden = false;
    document.body.classList.add('has-mini');
  }
}

// Полоска над вкладками: тянем вниз — текст закрывается, открывается плеер с обложкой
function bindSheetGrip() {
  const grip = $('#sheet-handle');
  const sheet = grip && grip.parentElement;
  if (!grip || !sheet) return;
  let startY = null;
  let dy = 0;
  grip.addEventListener('pointerdown', (e) => {
    startY = e.clientY;
    dy = 0;
    grip.setPointerCapture(e.pointerId);
    sheet.classList.add('dragging');
  });
  grip.addEventListener('pointermove', (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.clientY - startY);
    sheet.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (startY === null) return;
    const close = dy > 60 && $('#full').classList.contains('lyrics-mode');
    startY = null;
    sheet.classList.remove('dragging');
    sheet.style.transform = '';
    if (close) setPane('queue');
  };
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

function setPane(name) {
  $$('[data-pane]').forEach((b) => b.classList.toggle('active', b.dataset.pane === name));
  $('#pane-lyrics').hidden = name !== 'lyrics';
  $('#pane-queue').hidden = name !== 'queue';
  $('#full').classList.toggle('lyrics-mode', name === 'lyrics');
  if (name === 'lyrics' && lyr.active >= 0) scrollLyricIntoView(lyr.els[lyr.active].parentElement);
}

/* ================= Текст (LRCLIB) ================= */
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

// запрос к LRCLIB; при ошибке сети — null
async function lrcFetch(kind, params) {
  try {
    const r = await fetch(`https://lrclib.net/api/${kind}?${new URLSearchParams(params)}`);
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// Запасной вариант, если синхронизированного текста нет: строки распределяются по длительности трека
function estimateSync(plain, dur) {
  const lines = plain.split(/\r?\n/).map((s) => s.trim());
  if (!dur || lines.every((s) => !s)) return [];
  const weights = lines.map((s) => (s ? Math.max(4, s.length) : 2));
  const total = weights.reduce((a, b) => a + b, 0);
  const intro = Math.min(12, dur * 0.1);
  const outro = Math.min(6, dur * 0.05);
  const span = Math.max(1, dur - intro - outro);
  let acc = 0;
  return lines.map((text, i) => {
    const t = intro + span * (acc / total);
    acc += weights[i];
    return { t, text };
  });
}

async function getLyrics(t) {
  if (lyrCache.has(t.id)) return lyrCache.get(t.id);
  const dur = Math.round(t.duration || 0);
  const title = t.title || '';
  const artist = t.artist || '';
  // название без скобок и хвоста «feat.» — ещё один шанс найти запись
  const cleanTitle = title.replace(/\s*\([^)]*\)|\s*\[[^\]]*\]/g, '').replace(/\s+(feat|ft)\.?\s.*$/i, '').trim() || title;
  const steps = [];
  if (artist) steps.push(['get', { track_name: title, artist_name: artist, ...(dur ? { duration: String(dur) } : {}) }]);
  steps.push(['search', { track_name: title, ...(artist ? { artist_name: artist } : {}) }]);
  if (cleanTitle !== title) steps.push(['search', { track_name: cleanTitle, ...(artist ? { artist_name: artist } : {}) }]);
  steps.push(['search', { track_name: cleanTitle }]);

  // сразу перебираем варианты, пока не найдём версию с таймкодами
  let synced = null;
  let plain = '';
  for (const [kind, params] of steps) {
    const data = await lrcFetch(kind, params);
    const arr = kind === 'get' ? (data ? [data] : []) : Array.isArray(data) ? data : [];
    const hit = arr.find((x) => x.syncedLyrics);
    if (hit) { synced = hit; break; }
    if (!plain) plain = (arr.find((x) => x.plainLyrics) || {}).plainLyrics || '';
  }
  const durSec = t.duration || (P.cur === t && isFinite(audio.duration) ? audio.duration : 0);
  let res;
  if (synced) res = { synced: parseLrc(synced.syncedLyrics), plain: synced.plainLyrics || '', estimated: false };
  else if (plain) res = { synced: estimateSync(plain, durSec), plain, estimated: true };
  else res = { synced: [], plain: '', estimated: false };
  // не кэшируем вариант без таймкодов, если длительность ещё неизвестна
  if (res.synced.length || !plain || durSec) lyrCache.set(t.id, res);
  return res;
}

async function loadLyrics(t) {
  lyr.id = t.id;
  lyr.synced = [];
  lyr.els = [];
  lyr.active = -1;
  const box = $('#lyrics');
  box.innerHTML = '<p class="muted">…</p>';
  box.onclick = null;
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
  } else {
    box.innerHTML = '<p class="muted">Текст не найден</p>';
  }
}

let introState = '';
function setIntro(s) {
  if (s === introState) return;
  introState = s;
  const el = $('#lyrics-intro');
  if (!s) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  if (s[0] === 'd') {
    // s = 'd1'..'d3': сколько точек уже «заполнено»
    const n = +s[1];
    el.innerHTML = `<span class="dots">${[0, 1, 2].map((k) => `<i class="${k < n ? 'on' : ''}"></i>`).join('')}</span>`;
  } else {
    el.innerHTML = `<span class="count">${s.slice(1)}</span>`;
  }
}

function lyricsTick(time) {
  const L = lyr.synced;
  if (!L.length) { setIntro(''); return; }
  const t = time - settings.lyricOffset;
  let i = -1;
  for (let k = 0; k < L.length && L[k].t <= t; k++) i = k;
  if (i !== lyr.active) {
    lyr.active = i;
    // спетые строки — белые, текущая — с заливкой, будущие — серые
    lyr.els.forEach((span, k) => {
      const p = span.parentElement;
      p.classList.toggle('past', k < i);
      p.classList.toggle('active', k === i);
    });
    if (i >= 0 && !$('#pane-lyrics').hidden) scrollLyricIntoView(lyr.els[i].parentElement);
  }
  // индикатор как во ВК: точки заполняются на протяжении паузы,
  // за 3 секунды до строки — отсчёт 3-2-1, каждая цифра ровно секунду
  const COUNT = 3;
  const introFor = (from, to) => {
    const rem = to - t;
    if (rem <= 0) return '';
    if (rem <= COUNT) return 'c' + Math.ceil(rem);
    const span = to - COUNT - from;
    const f = span > 0 ? (t - from) / span : 1;
    return 'd' + (Math.min(2, Math.floor(clamp(f, 0, 0.999) * 3)) + 1);
  };
  let intro = '';
  if (i === -1) intro = introFor(0, L[0].t);
  else if (L[i + 1] && L[i + 1].t - L[i].t > 8 && t - L[i].t > 4) intro = introFor(L[i].t + 4, L[i + 1].t);
  setIntro(intro);
}

function scrollLyricIntoView(p) {
  // .lyrics позиционирован, поэтому offsetTop отсчитывается от него
  const box = $('#lyrics');
  const top = p.offsetTop - box.clientHeight * 0.35;
  box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

/* ================= Эквалайзер ================= */
function buildEq() {
  $('#eq-bands').innerHTML = BANDS.map((f, i) => {
    const v = settings.eq.gains[i];
    const label = f >= 1000 ? `${f / 1000}k` : `${f}`;
    return `<label class="band"><span class="hz">${label}</span>
      <input type="range" min="-12" max="12" step="0.5" value="${v}" data-band="${i}" aria-label="${label} Гц">
      <span class="db">${v > 0 ? '+' : ''}${v}</span></label>`;
  }).join('');
  $('#eq-preset').innerHTML = [...Object.keys(PRESETS), 'Своя']
    .map((n) => `<option${n === settings.eq.preset ? ' selected' : ''}>${n}</option>`).join('');
  $('#eq-preamp').value = settings.eq.preamp;
  $('#eq-preamp-val').textContent = `${settings.eq.preamp > 0 ? '+' : ''}${settings.eq.preamp}`;
  $('#eq-on').checked = settings.eq.on;
  icons();
}

function bindEq() {
  $('#eq-bands').addEventListener('input', (e) => {
    const i = e.target.dataset.band;
    if (i == null) return;
    settings.eq.gains[+i] = +e.target.value;
    settings.eq.preset = 'Своя';
    e.target.nextElementSibling.textContent = `${+e.target.value > 0 ? '+' : ''}${e.target.value}`;
    $('#eq-preset').value = 'Своя';
    applyEq();
    saveSettings();
  });
  $('#eq-preamp').addEventListener('input', (e) => {
    settings.eq.preamp = +e.target.value;
    $('#eq-preamp-val').textContent = `${settings.eq.preamp > 0 ? '+' : ''}${settings.eq.preamp}`;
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
  $$('[data-theme-set]').forEach((b) => b.classList.toggle('active', b.dataset.themeSet === settings.theme));
}

function applyAccent() {
  document.documentElement.style.setProperty('--accent', settings.accent);
  $$('.swatch').forEach((s) => {
    s.style.borderColor = s.dataset.c === settings.accent ? 'var(--text)' : 'transparent';
  });
}

function buildSettings() {
  $$('[data-theme-set]').forEach((b) => b.addEventListener('click', () => {
    settings.theme = b.dataset.themeSet;
    saveSettings();
    applyTheme();
  }));
  applyTheme();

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

  $('#clear-favs').addEventListener('click', () => {
    if (!confirm('Очистить избранное?')) return;
    S.favs = [];
    store.set('favs', S.favs);
    refreshAll();
  });
  $('#clear-uploads').addEventListener('click', async () => {
    if (!confirm('Удалить все треки?')) return;
    await clearAllBlobs();
    S.locals.forEach((l) => URL.revokeObjectURL(l.src));
    S.locals = [];
    S.favs = [];
    store.set('favs', S.favs);
    store.set('tracks', []);
    stopPlayback();
    refreshAll();
  });
}

/* ================= Навигация ================= */
const VIEW_TITLES = { library: 'Мои треки', favorites: 'Избранное', settings: 'Настройки' };
function showView(name) {
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  $('.topbar h1').textContent = VIEW_TITLES[name] || '';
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
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyTheme);

  $$('.tab').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

  $('#filter').addEventListener('input', renderLibrary);
  ['#library', '#favs', '#queue-list'].forEach((s) => bindList($(s)));

  $('#file-input').addEventListener('change', (e) => { addUploads(e.target.files); e.target.value = ''; });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) addUploads(e.dataTransfer.files);
  });

  // уведомление о дубликате
  $('#notice-play').addEventListener('click', () => {
    const t = noticeTrack;
    hideNotice();
    if (!t) return;
    const i = S.locals.indexOf(t);
    if (i >= 0) playList(S.locals, i);
    openFull();
  });
  $('#notice-x').addEventListener('click', hideNotice);

  // мини-плеер
  $('#mini-open').addEventListener('click', openFull);
  $('#mini-play').addEventListener('click', togglePlay);
  $('#mini-next').addEventListener('click', () => next());

  // полный плеер
  $('#full-close').addEventListener('click', closeFull);
  $('#compact-close').addEventListener('click', closeFull);
  $('#compact-play').addEventListener('click', togglePlay);
  $('#compact-next').addEventListener('click', () => next());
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
    setIcon(b, P.repeat === 'one' ? 'repeat-1' : 'repeat');
  });
  $('#full-like').addEventListener('click', () => toggleFav(P.cur));
  $('#full-download').addEventListener('click', downloadCurrent);
  $('#full-lyrics').addEventListener('click', () => setPane('lyrics'));
  $('#full-eq').addEventListener('click', () => { buildEq(); $('#eq-modal').hidden = false; });
  $$('[data-pane]').forEach((b) => b.addEventListener('click', () => setPane(b.dataset.pane)));
  bindSheetGrip();

  const seek = $('#seek');
  seek.addEventListener('pointerdown', () => { seekDragging = true; });
  seek.addEventListener('input', () => { $('#t-now').textContent = fmt(+seek.value); });
  seek.addEventListener('change', () => {
    if (P.cur) audio.currentTime = +seek.value;
    seekDragging = false;
  });

  bindEq();
  buildEq();
  buildSettings();
  bindKeyboard();
  setupMediaSession();
  setIcon($('#play'), 'play');
  setIcon($('#mini-play'), 'play');
  setIcon($('#repeat'), 'repeat');
  $('#eq-modal').hidden = true;
  showView('library');
  setPane('queue');

  // Треки из прошлых визитов: метаданные + Blob
  const metas = store.get('tracks', []);
  Promise.all(metas.map(async (m) => {
    if (m.remote) return { ...m, src: streamUrl(m.aid) };   // трек Audius: поток по ID, файла нет
    const blob = await getBlob(m.id);
    return blob ? trackFromRec(m, blob) : null;
  })).then((list) => {
    S.locals = list.filter(Boolean).sort((a, b) => b.addedAt - a.addedAt);
    // один раз пересчитываем обложки у треков, у которых их не нашли раньше
    if (store.get('coverV', 0) < 2) {
      S.locals.forEach((t) => { if (!t.cover) t.lookedUp = false; });
      store.set('coverV', 2);
    }
    saveMeta();
    refreshAll();
    S.locals.filter((t) => !t.lookedUp).forEach((t) => enrich(t));
  });
  refreshAll();
}

function downloadCurrent() {
  const t = P.cur;
  if (!t) return;
  const a = document.createElement('a');
  a.href = t.src;
  a.download = t.name || (t.artist ? `${t.artist} - ${t.title}` : t.title);
  document.body.appendChild(a);
  a.click();
  a.remove();
}

window.addEventListener('load', icons);
init();
