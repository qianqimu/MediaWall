/**
 * MediaWall 屏媒云 — 可运行 MVP 服务
 * 零第三方依赖，Node 18+ 直接运行：node server.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const createExtensions = require('./extensions');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const UPLOADS = path.join(ROOT, 'uploads');
const ASSETS = path.join(ROOT, 'assets');
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const STORE = path.join(DATA, 'store.json');
const PLAYLOGS_FILE = path.join(DATA, 'playlogs.json');
const PORT = Number(process.env.PORT || 8787);

[UPLOADS, DATA].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return 'MW-' + seg() + '-' + seg();
}
function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}
function defaults() {
  return {
    assets: [
      { id: 'a1', name: '春季主视觉', type: 'IMAGE', uri: '/assets/spring.svg', duration: 8, size: '本地示例' },
      { id: 'a2', name: '新品宣传片（演示）', type: 'VIDEO_FILE', uri: '/assets/demo', duration: 0, size: '演示动画' },
      { id: 'a3', name: '门店活动预告', type: 'IMAGE', uri: '/assets/event.svg', duration: 8, size: '本地示例' },
      { id: 'a4', name: '品牌直播间', type: 'VIDEO_LINK', uri: 'https://live.example.com/brand.m3u8', duration: 20, size: '外链' },
      { id: 'a5', name: '会员礼遇', type: 'IMAGE', uri: '/assets/member.svg', duration: 8, size: '本地示例' }
    ],
    playlists: [
      {
        id: 'p1', name: '春季新品轮播', version: 1,
        screenRatio: '19:9', resolution: '3840x1620', orientation: 'landscape',
        items: [
          { assetId: 'a1', duration: 8, transition: 'fade', fit: 'cover', ratio: 'auto', mute: true, bgBlur: true },
          { assetId: 'a2', duration: 12, transition: 'fade', fit: 'cover', ratio: 'auto', mute: true, bgBlur: true },
          { assetId: 'a3', duration: 8, transition: 'slide', fit: 'cover', ratio: 'auto', mute: true, bgBlur: true },
          { assetId: 'a4', duration: 20, transition: 'fade', fit: 'cover', ratio: 'auto', mute: true, bgBlur: true },
          { assetId: 'a5', duration: 8, transition: 'fade', fit: 'cover', ratio: 'auto', mute: true, bgBlur: true }
        ]
      }
    ],
    devices: [
      {
        code: 'MW-7K3P-9Q2M', name: '演示大屏 · 前厅', group: '华东-上海', status: '在线',
        screenRatio: '19:9', resolution: '3840x1620', orientation: 'landscape',
        playlistId: 'p1', version: 1, seq: 0, lastHeartbeat: Date.now(), pending: null
      }
    ],
    tasks: [],
    templates: [],
    schedules: []
  };
}
let db = fs.existsSync(STORE) ? JSON.parse(fs.readFileSync(STORE, 'utf8')) : defaults();
if (!Array.isArray(db.templates)) db.templates = [];
if (!Array.isArray(db.schedules)) db.schedules = [];
// 播放日志独立文件存储：高频写入不触碰主 store.json，最多保留 MAX_LOGS 条
const MAX_LOGS = 5000;
let playlogs = fs.existsSync(PLAYLOGS_FILE)
  ? (() => { try { const a = JSON.parse(fs.readFileSync(PLAYLOGS_FILE, 'utf8')); return Array.isArray(a) ? a : []; } catch (e) { return []; } })()
  : [];
let logSaveTimer = null;
function saveLogs() {
  if (playlogs.length > MAX_LOGS) playlogs = playlogs.slice(0, MAX_LOGS);
  fs.writeFileSync(PLAYLOGS_FILE, JSON.stringify(playlogs));
}
function scheduleLogSave() {
  if (logSaveTimer) return;
  logSaveTimer = setTimeout(() => { logSaveTimer = null; try { saveLogs(); } catch (e) {} }, 300);
}
process.on('exit', () => { try { saveLogs(); } catch (e) {} });
function save() { fs.writeFileSync(STORE, JSON.stringify(db, null, 2)); }

// 一次性迁移：旧数据默认「完整显示」改为「铺满裁切」，用户之后手动选择的不受影响
if (!db._coverMigrated) {
  (db.playlists || []).forEach(pl => (pl.items || []).forEach(it => { if (it.fit === 'contain') it.fit = 'cover'; }));
  db._coverMigrated = true;
  save();
}

const clients = new Map(); // code -> Set<res>
const snapshots = new Map(); // code -> 最近一次画面快照（内存，不落盘）
function broadcast(code, data) {
  const set = clients.get(code);
  if (!set) return;
  const chunk = 'data: ' + JSON.stringify(data) + '\n\n';
  for (const res of set) { try { res.write(chunk); } catch (e) { set.delete(res); } }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg', '.mkv': 'video/x-matroska'
};
// 静态文件服务：支持 HTTP Range（206 Partial Content），否则 moov 在尾部的 MP4 无法在浏览器播放/拖动
function serveFile(req, res, file, cache = false) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
  const ext = path.extname(file).toLowerCase();
  const size = fs.statSync(file).size;
  const base = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  if (!cache) base['Cache-Control'] = 'no-store';
  const range = req && req.headers.range;
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (m) {
    let start = m[1] === '' ? null : parseInt(m[1], 10);
    let end = m[2] === '' ? null : parseInt(m[2], 10);
    if (start === null && end !== null) { start = Math.max(0, size - end); end = size - 1; } // 后缀范围 bytes=-N
    else { if (start === null) start = 0; if (end === null || end >= size) end = size - 1; }
    if (isNaN(start) || isNaN(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end();
    }
    res.writeHead(206, { ...base, 'Content-Range': 'bytes ' + start + '-' + end + '/' + size, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => { buf += c; if (buf.length > 80 * 1024 * 1024) reject(new Error('too large')); });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function json(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function findDevice(code) { return db.devices.find(d => d.code === code); }
function assetById(id) { return db.assets.find(a => a.id === id); }
// 按 data URL 的 MIME 或原文件名推断上传文件扩展名，避免 webm/mov 被硬存成 .mp4 导致 MIME 不符
const MIME_EXT = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/ogg': '.ogv', 'video/x-matroska': '.mkv'
};
const ALLOWED_EXT = { IMAGE: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'], VIDEO_FILE: ['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv'] };
function pickUploadExt(type, dataUrl, hint) {
  const allowed = ALLOWED_EXT[type] || ['.bin'];
  const mime = String(dataUrl || '').match(/^data:([^;]+);/);
  const candidates = [mime && MIME_EXT[mime[1]], hint && String(hint).toLowerCase().match(/\.[a-z0-9]+$/i)?.[0]];
  for (const c of candidates) if (c && allowed.includes(c)) return c;
  return type === 'VIDEO_FILE' ? '.mp4' : '.png';
}

// 素材扩展元数据：文件夹、标签、有效期、网页素材、数据源配置
function normalizeAssetMeta(a, body) {
  if (body.folder !== undefined) a.folder = String(body.folder || '').trim().slice(0, 40) || '默认';
  if (body.tags !== undefined) a.tags = Array.isArray(body.tags) ? [...new Set(body.tags.map(t => String(t).trim()).filter(Boolean))].slice(0, 12) : [];
  if (body.validFrom !== undefined) a.validFrom = body.validFrom ? Number(body.validFrom) || '' : '';
  if (body.validUntil !== undefined) a.validUntil = body.validUntil ? Number(body.validUntil) || '' : '';
  if (a.type === 'WEB_PAGE' && body.webCfg) a.webCfg = { url: String(body.webCfg.url || '').trim().slice(0, 1000), transparent: !!body.webCfg.transparent };
  if (a.type === 'DATA_SOURCE' && body.dataCfg) a.dataCfg = {
    kind: body.dataCfg.kind === 'json' ? 'json' : 'weather',
    city: String(body.dataCfg.city || '北京').trim().slice(0, 40),
    url: String(body.dataCfg.url || '').trim().slice(0, 1000),
    refreshSec: Math.min(600, Math.max(10, Number(body.dataCfg.refreshSec) || 60)),
    title: String(body.dataCfg.title || '').trim().slice(0, 40),
    theme: String(body.dataCfg.theme || 'dark').slice(0, 20),
    fields: Array.isArray(body.dataCfg.fields) ? body.dataCfg.fields.map(x => String(x).slice(0, 40)).slice(0, 8) : []
  };
  return a;
}

function normalizeItem(i) {
  const ws = i.widgetStyle && typeof i.widgetStyle === 'object' ? i.widgetStyle : {};
  const style = {};
  if (typeof ws.bg === 'string') style.bg = ws.bg;
  if (ws.opacity !== undefined && ws.opacity !== null && ws.opacity !== '') {
    const n = Number(ws.opacity);
    if (!isNaN(n)) style.opacity = Math.min(100, Math.max(20, Math.round(n)));
  }
  return {
    assetId: i.assetId, duration: (i.duration === 0 || i.duration === '0') ? 0 : (Number(i.duration) || 8),
    transition: i.transition || 'fade', fit: i.fit || 'cover', ratio: i.ratio || 'auto',
    mute: i.mute !== false, bgBlur: i.bgBlur !== false,
    ...(Object.keys(style).length ? { widgetStyle: style } : {})
  };
}
// 窗口边框归一化：{ on, type, color, color2, angle, width }
function normalizeBorder(b) {
  const hex = (v, def) => /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? v : def;
  const num = (v, lo, hi, def) => { const n = Number(v); return isNaN(n) ? def : Math.min(hi, Math.max(lo, n)); };
  return {
    on: b && (b.on === true || b.on === 'true'),
    type: b && b.type === 'gradient' ? 'gradient' : 'solid',
    color: hex(b && b.color, '#3b82f6'),
    color2: hex(b && b.color2, '#8b5cf6'),
    angle: num(b && b.angle, 0, 360, 135),
    width: num(b && b.width, 1, 20, 4)
  };
}
function normalizeLayout(layout, fallbackItems) {
  if (!layout || layout.mode !== 'multi') return { mode: 'single' };
  const clamp = (v, min, max, def) => {
    const n = Number(v);
    return isNaN(n) ? def : Math.min(max, Math.max(min, n));
  };
  return {
    mode: 'multi',
    template: layout.template || 'custom',
    windows: (layout.windows || []).map((w, idx) => ({
      id: w.id || ('w' + idx),
      x: clamp(w.x, 0, 100, 0), y: clamp(w.y, 0, 100, 0),
      w: clamp(w.w, 5, 100, 50), h: clamp(w.h, 5, 100, 50),
      border: normalizeBorder(w.border),
      items: (w.items || []).map(normalizeItem)
    }))
  };
}
// 节目背景归一化：{ assetId, fit, blur, dim }
function normalizeBg(bg) {
  if (!bg || !bg.assetId) return { assetId: '', fit: 'cover', blur: 0, dim: 0 };
  const fit = ['cover', 'contain', 'stretch'].includes(bg.fit) ? bg.fit : 'cover';
  const clamp = (v, lo, hi, def) => { const n = Number(v); return isNaN(n) ? def : Math.min(hi, Math.max(lo, Math.round(n))); };
  return {
    assetId: String(bg.assetId), fit,
    blur: clamp(bg.blur, 0, 30, 0),
    dim: clamp(bg.dim, 0, 80, 0)
  };
}
// 屏幕参数归一化：屏幕比例 / 分辨率 / 横竖屏
const SCREEN_RATIOS = ['19:9', '21:9', '16:9', '16:10', '4:3', '3:2', '1:1', '9:16', '3:4', '9:19.5', 'custom'];
function normalizeScreen(body = {}) {
  const ratio = String(body.screenRatio || '').trim();
  const resolution = String(body.resolution || '').trim().replace(/[×X*]/g, 'x').slice(0, 30);
  const orientation = body.orientation === 'portrait' || body.orientation === '竖屏' ? 'portrait' : 'landscape';
  return {
    screenRatio: SCREEN_RATIOS.includes(ratio) || /^\d+(\.\d+)?:\d+(\.\d+)?$/.test(ratio) ? ratio : '19:9',
    resolution,
    orientation
  };
}
function applyScreen(target, body) {
  if (body.screenRatio !== undefined || body.resolution !== undefined || body.orientation !== undefined) {
    Object.assign(target, normalizeScreen({ ...target, ...body }));
  }
}
// 直播源频道归一化：{ name, url }
function normalizeChannels(list) {
  if (!Array.isArray(list)) return [];
  return list.map(c => ({
    name: String(c?.name || '').trim().slice(0, 60) || '未命名频道',
    url: String(c?.url || '').trim().slice(0, 1000)
  })).filter(c => c.url);
}
function normalizeLiveCfg(cfg = {}, count) {
  const def = Number(cfg.defaultIndex);
  return {
    defaultIndex: isNaN(def) ? 0 : Math.min(Math.max(0, Math.floor(def)), Math.max(0, count - 1)),
    autoRotate: cfg.autoRotate === true || cfg.autoRotate === 'true',
    rotateSec: Math.min(600, Math.max(3, Number(cfg.rotateSec) || 15)),
    showBar: cfg.showBar !== false
  };
}
// 一次性迁移：旧设备/节目补齐屏幕参数（默认 19:9 横屏）
if (!db._screenMigrated) {
  (db.devices || []).forEach(d => Object.assign(d, normalizeScreen(d)));
  (db.playlists || []).forEach(pl => Object.assign(pl, normalizeScreen(pl)));
  db._screenMigrated = true;
  save();
}
// 素材有效期判断：未设置或处于有效期内视为启用，过期自动下线
function assetActive(a) {
  if (!a) return false;
  const now = Date.now();
  if (a.validFrom && now < Number(a.validFrom)) return false;
  if (a.validUntil && now > Number(a.validUntil)) return false;
  return true;
}
// 把节目展开为可直接下发/插播播放的结构（素材内联、窗口同源）
function expandPlaylist(pl) {
  if (!pl) return null;
  const withAsset = list => (list || []).map(i => ({
    fit: 'cover', ratio: 'auto', transition: 'fade', mute: true, bgBlur: true,
    ...i, asset: assetById(i.assetId)
  })).filter(i => assetActive(i.asset));
  const windows = (pl.layout?.mode === 'multi' ? pl.layout.windows : []).map(w => ({
    id: w.id, x: w.x, y: w.y, w: w.w, h: w.h,
    border: normalizeBorder(w.border),
    items: withAsset(w.items)
  }));
  const layout = normalizeLayout(pl.layout, pl.items);
  const bg = normalizeBg(pl.bg);
  return {
    id: pl.id, name: pl.name, version: pl.version,
    screen: {
      screenRatio: pl.screenRatio || '19:9', resolution: pl.resolution || '',
      orientation: pl.orientation || 'landscape'
    },
    layout: { ...layout, windows },
    bg: bg ? { ...bg, asset: bg.assetId && assetActive(assetById(bg.assetId)) ? assetById(bg.assetId) : null } : null,
    items: withAsset(pl.items),
    windows
  };
}
// 紧急插播归一化：{ kind:'text'|'asset'|'playlist', text?, assetId?, playlistId?, seconds, until }
function normalizeUrgent(raw = {}, legacyText = '', legacySeconds = 15) {
  const u = raw && typeof raw === 'object' ? raw : {};
  const kind = ['text', 'asset', 'playlist'].includes(u.kind) ? u.kind
    : (u.assetId ? 'asset' : (u.playlistId ? 'playlist' : 'text'));
  const seconds = Math.min(600, Math.max(1, Number(u.seconds ?? legacySeconds) || 15));
  const out = { kind, seconds, until: Date.now() + seconds * 1000 };
  if (kind === 'text') out.text = String(u.text || legacyText || '紧急通知').trim().slice(0, 200) || '紧急通知';
  if (kind === 'asset') out.assetId = String(u.assetId || '');
  if (kind === 'playlist') out.playlistId = String(u.playlistId || '');
  return out;
}
// 下发时把插播内容展开（素材/节目内联），过期自动视为无插播
function expandUrgent(u) {
  if (!u || !u.until || u.until <= Date.now()) return null;
  const out = { ...u };
  if (u.kind === 'asset' && u.assetId) out.asset = assetById(u.assetId) || null;
  if (u.kind === 'playlist' && u.playlistId) out.playlist = expandPlaylist(db.playlists.find(p => p.id === u.playlistId));
  return out;
}
function setDeviceUrgent(d, raw, legacyText, legacySeconds) {
  d.urgent = normalizeUrgent(raw, legacyText, legacySeconds);
  return d.urgent;
}
function stateFor(code) {
  const d = findDevice(code);
  if (!d) return null;
  if (d.status === '停用') return { code: d.code, name: d.name, status: '停用', disabled: true, version: d.version, seq: d.seq, playlist: null, urgent: null, pending: null, ctrl: ext.deviceCtrl(d), serverTime: Date.now() };
  const pl = db.playlists.find(p => p.id === d.playlistId) || db.playlists[0];
  return {
    code: d.code, name: d.name, status: d.status, version: d.version, seq: d.seq,
    screen: {
      screenRatio: d.screenRatio || '19:9', resolution: d.resolution || '',
      orientation: d.orientation || 'landscape'
    },
    serverTime: Date.now(),
    playlist: expandPlaylist(pl),
    urgent: expandUrgent(d.urgent),
    pending: d.pending || null,
    ctrl: ext.deviceCtrl(d)
  };
}

/* ---------- 定时排期引擎 ---------- */
function parseWeekdays(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))];
}
function normalizeSchedule(s) {
  const hhmm = (v, def) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
    if (!m) return def;
    const h = Math.min(23, Math.max(0, +m[1])), mi = Math.min(59, Math.max(0, +m[2]));
    return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
  };
  const date = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').trim()) ? String(v).trim() : '';
  return {
    id: s.id || ('s' + Date.now() + Math.random().toString(36).slice(2, 5)),
    name: String(s.name || '未命名排期').trim().slice(0, 40),
    enabled: s.enabled !== false,
    targets: Array.isArray(s.targets) ? s.targets.filter(c => findDevice(c)) : [],
    groups: Array.isArray(s.groups) ? s.groups.map(x => String(x).trim()).filter(Boolean) : [],
    playlistId: s.playlistId || '',
    priority: Math.min(100, Math.max(0, Number(s.priority) || 1)),
    startDate: date(s.startDate),
    endDate: date(s.endDate),
    weekdays: parseWeekdays(s.weekdays),
    startTime: hhmm(s.startTime, '00:00'),
    endTime: hhmm(s.endTime, '23:59'),
    createdAt: s.createdAt || Date.now()
  };
}
function hhmmToMin(s) {
  const [h, m] = String(s || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
function scheduleMatches(s, d, now) {
  if (!s.enabled) return false;
  if ((s.tenantId || null) !== (d.tenantId || null)) return false; // 排期只在所属租户内生效
  if (!s.playlistId || !db.playlists.some(p => p.id === s.playlistId)) return false;
  if (s.targets.length || s.groups.length) {
    const byCode = s.targets.includes(d.code);
    const byGroup = s.groups.includes(d.group || '未分组');
    if (!byCode && !byGroup) return false;
  }
  const pad = n => String(n).padStart(2, '0');
  const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  if (s.startDate && today < s.startDate) return false;
  if (s.endDate && today > s.endDate) return false;
  if (s.weekdays.length && !s.weekdays.includes(now.getDay())) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  const st = hhmmToMin(s.startTime), en = hhmmToMin(s.endTime);
  if (st <= en) return cur >= st && cur <= en;
  return cur >= st || cur <= en; // 跨午夜时段
}
function desiredPlaylistFor(d, now) {
  const hits = db.schedules.filter(s => scheduleMatches(s, d, now));
  hits.sort((a, b) => (b.priority - a.priority) || (b.createdAt - a.createdAt));
  return hits[0] || null;
}
function pushToDevices(targets, playlistId, opts = {}) {
  const pl = db.playlists.find(x => x.id === playlistId);
  if (!pl || !targets.length) return null;
  const commandId = 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const priority = opts.priority || '普通';
  const source = opts.source || 'manual';
  const task = {
    commandId, playlistId: pl.id, playlistName: pl.name, version: pl.version,
    targets, priority, status: '待确认', createdAt: Date.now(), ackAt: null, source
  };
  db.tasks.unshift(task);
  if (db.tasks.length > 100) db.tasks.length = 100;
  targets.forEach(code => {
    const d = findDevice(code);
    if (!d || d.status === '停用') return;
    d.seq += 1;
    d.pending = { commandId, playlistId: pl.id, version: pl.version, priority, seq: d.seq, source };
    if (opts.urgent) setDeviceUrgent(d, opts.urgent, opts.urgentText, opts.urgentSeconds);
    else if (opts.urgentText) setDeviceUrgent(d, { kind: 'text', text: opts.urgentText, seconds: opts.urgentSeconds });
    broadcast(code, { type: 'PUSH', commandId, playlistId: pl.id, version: pl.version, priority, seq: d.seq, urgent: expandUrgent(d.urgent), source });
  });
  save();
  return task;
}
function tickSchedules() {
  if (!db.schedules.length) return;
  const now = new Date();
  for (const d of db.devices) {
    if (d.status === '停用') continue; // 停用设备不参与定时排期
    if (d.manualUntil && d.manualUntil > now.getTime()) continue; // 手动推送覆盖期内不自动切换
    const hit = desiredPlaylistFor(d, now);
    // 命中排期 → 切到规则节目；无命中且此前由排期接管 → 恢复兜底节目
    const ownDefault = db.playlists.find(p => (p.tenantId || null) === (d.tenantId || null))?.id || null;
    const want = hit ? hit.playlistId : (d.scheduledPlaylistId ? (d.fallbackPlaylistId || ownDefault) : null);
    if (!want) continue;
    if (want === d.playlistId && !d.pending) continue;
    if (d.pending && d.pending.playlistId === want) continue;
    const t = pushToDevices([d.code], want, { priority: '定时', source: 'schedule' });
    if (t) { d.scheduledPlaylistId = want; d.manualUntil = 0; }
  }
}
// 把推送目标中的分组名展开为设备码；scope 非空时按账号（用户 id）隔离，避免同名分组串台
function expandTargets(body, scope) {
  const ok = d => d.status !== '停用' && (!scope || scope._implicit === true || (scope.platform === true ? false : d.tenantId === scope.id));
  const set = new Set((body.targets || []).filter(c => findDevice(c) && ok(findDevice(c))));
  if (Array.isArray(body.groups) && body.groups.length) {
    const gs = new Set(body.groups.map(x => String(x).trim()));
    db.devices.forEach(d => { if (ok(d) && gs.has(d.group || '未分组')) set.add(d.code); });
  }
  return Array.from(set);
}

const ext = createExtensions({
  db, DATA, readBody, json, broadcast, findDevice, assetById, expandTargets, expandPlaylist, pushToDevices, save,
  getPlaylogs: () => playlogs
});

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  try {
    /* ---------- static ---------- */
    if (p === '/' || p === '/admin') return serveFile(req, res, path.join(PUBLIC, 'admin.html'));
    if (p === '/screen') return serveFile(req, res, path.join(PUBLIC, 'screen.html'));
    if (p === '/mobile' || p === '/m') return serveFile(req, res, path.join(PUBLIC, 'mobile.html'));
    if (p === '/sw.js') return serveFile(req, res, path.join(PUBLIC, 'sw.js'));
    if (p.startsWith('/assets/')) return serveFile(req, res, path.join(ASSETS, path.basename(p)), true);
    if (p.startsWith('/uploads/')) return serveFile(req, res, path.join(UPLOADS, path.basename(p)), true);
    if (p.startsWith('/public/')) return serveFile(req, res, path.join(PUBLIC, path.basename(p)));

    /* ---------- 扩展模块：鉴权闸门 + 新接口 ---------- */
    const gate = ext.authGate(req, res, u, p);
    if (!gate.ok) return;
    await ext.handle(req, res, u, p);
    if (res.writableEnded) return;

    /* ---------- bootstrap（按租户隔离） ---------- */
    const CUR = gate.user;
    if (p === '/api/bootstrap' && req.method === 'GET') {
      return json(res, {
        devices: ext.scopeList(CUR, db.devices).map(d => ({ ...d, lastHeartbeat: d.lastHeartbeat })),
        assets: ext.scopeList(CUR, db.assets), playlists: ext.scopeList(CUR, db.playlists),
        tasks: ext.scopeList(CUR, db.tasks).slice(0, 30),
        templates: ext.scopeList(CUR, db.templates), schedules: ext.scopeList(CUR, db.schedules),
        serverTime: Date.now()
      });
    }

    /* ---------- device ---------- */
    if (p === '/api/device/activate' && req.method === 'POST') {
      // 后台带 token 新增设备时受租户设备上限约束；大屏首次自动申领（无 token）进入待绑定，不占配额
      if (CUR && !ext.canAddDevice(CUR)) return json(res, ext.quotaErr(CUR, 'device'), 403);
      const body = await readBody(req);
      let code = makeCode();
      while (findDevice(code)) code = makeCode();
      const ownPl = ext.scopeList(CUR, db.playlists)[0];
      const d = {
        code, name: body.name || '新设备 ' + code.slice(-4), group: body.group || '未分组',
        ...normalizeScreen(body),
        ...(CUR ? { tenantId: ext.scopeOf(CUR) } : {}),
        status: '待绑定', playlistId: ownPl?.id || null, version: 0, seq: 0,
        lastHeartbeat: Date.now(), pending: null
      };
      db.devices.unshift(d); save();
      return json(res, { code, secret: crypto.randomBytes(16).toString('hex'), device: d });
    }
    // 凭设备 APP 生成的唯一永久设备码注册（后台新增设备）
    if (p === '/api/device/register' && req.method === 'POST') {
      const body = await readBody(req);
      const code = normalizeCode(body.code);
      if (!/^[A-Z0-9-]{4,32}$/.test(code)) return json(res, { error: '设备码格式不正确（4~32 位字母、数字或连字符）' }, 400);
      if (findDevice(code)) return json(res, { error: '设备码已注册：' + code }, 409);
      if (CUR && !ext.canAddDevice(CUR)) return json(res, ext.quotaErr(CUR, 'device'), 403);
      const ownPl = ext.scopeList(CUR, db.playlists)[0];
      const d = {
        code, name: String(body.name || '').trim() || ('设备 ' + code.slice(-4)),
        group: String(body.group || '').trim() || '未分组',
        location: String(body.location || '').trim(),
        ...normalizeScreen(body),
        ...(CUR ? { tenantId: ext.scopeOf(CUR) } : {}),
        status: '离线', playlistId: ownPl?.id || null, version: 0, seq: 0,
        lastHeartbeat: 0, pending: null,
        fallbackPlaylistId: body.fallbackPlaylistId || '', manualOverrideMin: Math.min(1440, Math.max(0, Number(body.manualOverrideMin) || 0))
      };
      db.devices.unshift(d); save();
      return json(res, { ok: true, device: d });
    }
    // 删除设备
    if (p === '/api/device/delete' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false, reason: 'unknown device' }, 404);
      if (!ext.owns(CUR, d)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      db.devices = db.devices.filter(x => x.code !== body.code);
      (db.schedules || []).forEach(s => { if (Array.isArray(s.targets)) s.targets = s.targets.filter(c => c !== body.code); });
      save();
      broadcast(body.code, { type: 'REMOVED', code: body.code });
      return json(res, { ok: true });
    }
    // 停用 / 启用设备
    if (p === '/api/device/status' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false, reason: 'unknown device' }, 404);
      if (!ext.owns(CUR, d)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      const disabled = body.disabled === true || body.status === '停用';
      if (disabled) {
        d.status = '停用';
        d.pending = null;
      } else {
        d.status = '离线';
        d.lastHeartbeat = Date.now();
      }
      save();
      broadcast(d.code, { type: disabled ? 'DISABLED' : 'ENABLED', code: d.code });
      return json(res, { ok: true, device: d });
    }
    if (p === '/api/device/update' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false, reason: 'unknown device' }, 404);
      if (!ext.owns(CUR, d)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      if (body.name !== undefined && String(body.name).trim()) d.name = String(body.name).trim();
      if (body.group !== undefined && String(body.group).trim()) d.group = String(body.group).trim();
      if (body.fallbackPlaylistId !== undefined) d.fallbackPlaylistId = body.fallbackPlaylistId || '';
      if (body.manualOverrideMin !== undefined) d.manualOverrideMin = Math.min(1440, Math.max(0, Number(body.manualOverrideMin) || 0));
      applyScreen(d, body);
      save();
      broadcast(d.code, { type: 'RELOAD', seq: d.seq, message: '屏幕设置已更新' });
      return json(res, { ok: true, device: d });
    }
    if (p === '/api/device/bind' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false, reason: 'unknown device' }, 404);
      if (!ext.owns(CUR, d)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      // 绑定大屏自动申领的待绑定设备时，同样占用租户设备名额
      if (CUR && !d.tenantId) {
        if (!ext.canAddDevice(CUR)) return json(res, ext.quotaErr(CUR, 'device'), 403);
        d.tenantId = ext.scopeOf(CUR);
      }
      if (body.name) d.name = body.name;
      if (body.group) d.group = body.group;
      if (body.fallbackPlaylistId !== undefined) d.fallbackPlaylistId = body.fallbackPlaylistId || '';
      applyScreen(d, body);
      d.status = '在线'; d.lastHeartbeat = Date.now();
      save();
      broadcast(d.code, { type: 'BOUND', code: d.code });
      return json(res, { ok: true, device: d });
    }
    if (p === '/api/device/heartbeat' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false, reason: 'unknown device' }, 404);
      if (d.status === '停用') return json(res, { ok: true, disabled: true, serverTime: Date.now() });
      d.lastHeartbeat = Date.now();
      if (d.status === '待绑定' || d.status === '离线') { const was = d.status; d.status = '在线'; ext.emitHook('device.online', { code: d.code, name: d.name, prev: was }); }
      save();
      return json(res, { ok: true, serverTime: Date.now() });
    }
    if (p === '/api/device/ack' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false }, 404);
      if (body.commandId && d.pending?.commandId === body.commandId) {
        d.version = d.pending.version;
        d.playlistId = d.pending.playlistId;
        d.pending = null;
        const t = db.tasks.find(t => t.commandId === body.commandId);
        if (t) { t.status = body.status === 'SUCCESS' ? '已回执' : '失败'; t.ackAt = Date.now(); }
        ext.emitHook('push.ack', { code: d.code, commandId: body.commandId, status: body.status, playlistId: d.playlistId });
      }
      d.lastHeartbeat = Date.now(); save();
      return json(res, { ok: true });
    }
    if (p === '/api/state' && req.method === 'GET') {
      const code = u.searchParams.get('code');
      const s = stateFor(code);
      return s ? json(res, s) : json(res, { error: 'unknown device' }, 404);
    }
    if (p === '/api/events' && req.method === 'GET') {
      const code = u.searchParams.get('code');
      if (!findDevice(code)) return json(res, { error: 'unknown device' }, 404);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      if (!clients.has(code)) clients.set(code, new Set());
      clients.get(code).add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 15000);
      req.on('close', () => { clearInterval(ping); clients.get(code)?.delete(res); });
      return;
    }

    /* ---------- assets ---------- */
    if (p === '/api/assets' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.name || !body.type) return json(res, { error: 'name/type required' }, 400);
      if (!ext.canUseAssetType(CUR, body.type)) return json(res, ext.quotaErr(CUR, 'type'), 403);
      if (!ext.canAddAsset(CUR)) return json(res, ext.quotaErr(CUR, 'asset'), 403);
      const URI_TYPES = ['LIVE_SOURCE', 'WEB_PAGE', 'DATA_SOURCE'];
      if (!URI_TYPES.includes(body.type) && !body.data) return json(res, { error: 'data required' }, 400);
      const isFile = body.type === 'IMAGE' || body.type === 'VIDEO_FILE';
      const fileExt = isFile ? pickUploadExt(body.type, body.data, body.fileName || body.name) : '';
      const file = 'u_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7) + fileExt;
      if (isFile) fs.writeFileSync(path.join(UPLOADS, file), Buffer.from(body.data.split(',')[1] || body.data, 'base64'));
      const INLINE_URI_TYPES = ['VIDEO_LINK', 'TICKER', 'WEATHER_CLOCK', 'WEB_PAGE', 'DATA_SOURCE'];
      const a = {
        id: 'a' + Date.now(), name: body.name, type: body.type,
        uri: URI_TYPES.includes(body.type) ? '' : (INLINE_URI_TYPES.includes(body.type) ? body.data : '/uploads/' + file),
        duration: Number(body.duration) || (body.type === 'IMAGE' || body.type === 'TICKER' ? 8 : body.type === 'WEATHER_CLOCK' || body.type === 'DATA_SOURCE' ? 60 : 0),
        size: body.size || '本地上传',
        ...(CUR ? { tenantId: ext.scopeOf(CUR) } : {})
      };
      if (body.type === 'TICKER') a.ticker = body.ticker || {};
      if (body.type === 'WEATHER_CLOCK') a.widget = body.widget || {};
      normalizeAssetMeta(a, body);
      if (body.type === 'LIVE_SOURCE') {
        a.channels = normalizeChannels(body.channels);
        a.liveCfg = normalizeLiveCfg(body.liveCfg, a.channels.length);
        a.size = a.channels.length + ' 个频道';
        a.duration = 0; // 直播常驻，靠自动轮播或手动切换频道
      }
      db.assets.unshift(a); save();
      return json(res, { ok: true, asset: a });
    }
    if (p === '/api/assets' && req.method === 'PUT') {
      const body = await readBody(req);
      const a = db.assets.find(x => x.id === body.id);
      if (!a) return json(res, { error: 'asset not found' }, 404);
      if (!ext.owns(CUR, a)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      if (body.name !== undefined) a.name = String(body.name).trim() || a.name;
      if (body.duration !== undefined && body.duration !== '') a.duration = Number(body.duration) || a.duration;
      if (body.size !== undefined) a.size = body.size;
      // 外链 / 跑马灯：内容直接存在 uri
      if (body.data !== undefined && body.data !== '') {
        if (['VIDEO_LINK', 'TICKER', 'WEATHER_CLOCK', 'WEB_PAGE', 'DATA_SOURCE'].includes(a.type)) a.uri = body.data;
        else if (a.type === 'IMAGE' || a.type === 'VIDEO_FILE') {
          const fileExt = pickUploadExt(a.type, body.data, body.fileName || body.name);
          const file = 'u_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7) + fileExt;
          fs.writeFileSync(path.join(UPLOADS, file), Buffer.from(body.data.split(',')[1] || body.data, 'base64'));
          const old = a.uri;
          a.uri = '/uploads/' + file;
          if (old && old.startsWith('/uploads/')) { try { fs.unlinkSync(path.join(UPLOADS, path.basename(old))); } catch (e) {} }
        }
      }
      if (a.type === 'TICKER' && body.ticker) a.ticker = body.ticker;
      if (a.type === 'WEATHER_CLOCK' && body.widget) a.widget = body.widget;
      normalizeAssetMeta(a, body);
      if (a.type === 'LIVE_SOURCE') {
        if (Array.isArray(body.channels)) a.channels = normalizeChannels(body.channels);
        if (body.liveCfg) a.liveCfg = normalizeLiveCfg(body.liveCfg, a.channels.length);
        else a.liveCfg = normalizeLiveCfg(a.liveCfg, a.channels.length);
        a.size = a.channels.length + ' 个频道';
      }
      save(); return json(res, { ok: true, asset: a });
    }
    if (p === '/api/assets' && req.method === 'DELETE') {
      const body = await readBody(req);
      const a = db.assets.find(x => x.id === body.id);
      if (!a) return json(res, { error: 'asset not found' }, 404);
      if (!ext.owns(CUR, a)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      if (a.uri && a.uri.startsWith('/uploads/')) {
        try { fs.unlinkSync(path.join(UPLOADS, path.basename(a.uri))); } catch (e) {}
      }
      db.assets = db.assets.filter(x => x.id !== body.id);
      // 同步清理节目与窗口内对该素材的引用，避免留下空项
      let removedRefs = 0;
      db.playlists.forEach(pl => {
        const before = (pl.items || []).length;
        pl.items = (pl.items || []).filter(i => i.assetId !== body.id);
        removedRefs += before - pl.items.length;
        if (pl.layout?.mode === 'multi' && Array.isArray(pl.layout.windows)) {
          pl.layout.windows.forEach(w => {
            const b = (w.items || []).length;
            w.items = (w.items || []).filter(i => i.assetId !== body.id);
            removedRefs += b - w.items.length;
          });
        }
      });
      save(); return json(res, { ok: true, removedRefs });
    }

    /* ---------- playlists ---------- */
    if (p === '/api/playlists' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.name) return json(res, { error: 'name required' }, 400);
      const id = body.id || 'p' + Date.now();
      const old = db.playlists.find(x => x.id === id);
      if (old && !ext.owns(CUR, old)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      // 节目内引用的素材必须属于当前租户且类型在允许范围内
      const refIds = new Set();
      (body.items || []).forEach(x => refIds.add(x.assetId));
      if (body.layout?.mode === 'multi' && Array.isArray(body.layout.windows)) body.layout.windows.forEach(w => (w.items || []).forEach(x => refIds.add(x.assetId)));
      if (body.bg?.assetId) refIds.add(body.bg.assetId);
      for (const aid of refIds) {
        if (!aid) continue;
        const a = assetById(aid);
        if (!a || !ext.owns(CUR, a) || !ext.canUseAssetType(CUR, a.type)) return json(res, { error: '节目包含无权使用的素材：' + (a?.name || aid) }, 403);
      }
      const pl = {
        id, name: body.name, version: old ? old.version + 1 : 1,
        ...normalizeScreen({ ...(old || {}), ...body }),
        tenantId: old ? old.tenantId : (CUR ? ext.scopeOf(CUR) : null),
        items: (body.items || []).map((x, i) => ({ ...normalizeItem(x), sortNo: i + 1 })),
        layout: normalizeLayout(body.layout, body.items || []),
        bg: normalizeBg(body.bg !== undefined ? body.bg : (old && old.bg))
      };
      if (old) Object.assign(old, pl); else db.playlists.push(pl);
      save(); return json(res, { ok: true, playlist: pl });
    }
    if (p === '/api/playlists' && req.method === 'DELETE') {
      const body = await readBody(req);
      const pl = db.playlists.find(x => x.id === body.id);
      if (pl && !ext.owns(CUR, pl)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      const ownPls = ext.scopeList(CUR, db.playlists);
      if (ownPls.length <= 1) return json(res, { error: '至少保留一个节目' }, 400);
      db.playlists = db.playlists.filter(x => x.id !== body.id);
      save(); return json(res, { ok: true });
    }

    /* ---------- custom templates ---------- */
    if (p === '/api/templates' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.name || !Array.isArray(body.cells) || !body.cells.length) return json(res, { error: 'name/cells required' }, 400);
      const clamp = (v, min, max, def) => { const n = Number(v); return isNaN(n) ? def : Math.min(max, Math.max(min, n)); };
      const cells = body.cells.map(c => [clamp(c[0], 0, 100, 0), clamp(c[1], 0, 100, 0), clamp(c[2], 1, 100, 50), clamp(c[3], 1, 100, 50)]);
      const tpl = { id: body.id || ('t' + Date.now()), name: String(body.name).slice(0, 30), cells, ...(CUR ? { tenantId: ext.scopeOf(CUR) } : {}) };
      const old = db.templates.find(x => x.id === tpl.id);
      if (old) { if (!ext.owns(CUR, old)) return json(res, ext.quotaErr(CUR, 'own'), 403); Object.assign(old, tpl); } else db.templates.push(tpl);
      save(); return json(res, { ok: true, template: tpl });
    }
    if (p === '/api/templates' && req.method === 'DELETE') {
      const body = await readBody(req);
      const t = db.templates.find(x => x.id === body.id);
      if (t && !ext.owns(CUR, t)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      db.templates = db.templates.filter(x => x.id !== body.id);
      save(); return json(res, { ok: true });
    }

    /* ---------- schedules ---------- */
    if (p === '/api/schedules' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.name || !body.playlistId) return json(res, { error: 'name/playlistId required' }, 400);
      const pl = db.playlists.find(x => x.id === body.playlistId);
      if (!pl) return json(res, { error: 'playlist not found' }, 400);
      if (!ext.owns(CUR, pl)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      const s = normalizeSchedule(body);
      const targets = expandTargets(s, CUR);
      if (targets.some(code => !ext.owns(CUR, findDevice(code)))) return json(res, ext.quotaErr(CUR, 'own'), 403);
      const old = db.schedules.find(x => x.id === s.id);
      if (old && !ext.owns(CUR, old)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      s.tenantId = old ? old.tenantId : (CUR ? ext.scopeOf(CUR) : null);
      if (old) Object.assign(old, s); else db.schedules.push(s);
      save(); tickSchedules();
      return json(res, { ok: true, schedule: old || s });
    }
    if ((p === '/api/schedules' && req.method === 'DELETE') || (p === '/api/schedules/delete' && req.method === 'POST')) {
      const body = await readBody(req);
      const s = db.schedules.find(x => x.id === body.id);
      if (s && !ext.owns(CUR, s)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      db.schedules = db.schedules.filter(x => x.id !== body.id);
      save(); tickSchedules();
      return json(res, { ok: true });
    }

    /* ---------- push ---------- */
    if (p === '/api/push' && req.method === 'POST') {
      const body = await readBody(req);
      const targets = expandTargets(body, CUR);
      if (!targets.length) return json(res, { error: 'no target device' }, 400);
      if (targets.some(code => !ext.owns(CUR, findDevice(code)))) return json(res, ext.quotaErr(CUR, 'own'), 403);
      const pl = db.playlists.find(x => x.id === body.playlistId);
      if (body.playlistId && !pl) return json(res, { error: 'playlist not found' }, 400);
      if (pl && !ext.owns(CUR, pl)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      const targetPl = pl || ext.scopeList(CUR, db.playlists)[0];
      if (!targetPl) return json(res, { error: 'no playlist' }, 400);
      const overrideMin = body.manualOverrideMin !== undefined ? Math.min(1440, Math.max(0, Number(body.manualOverrideMin) || 0)) : 60;
      const isUrgent = body.priority === '插播' || body.urgent;
      const task = pushToDevices(targets, targetPl.id, {
        priority: body.priority || '普通', source: 'manual',
        urgent: isUrgent ? body.urgent : null,
        urgentText: isUrgent ? body.urgentText : '',
        urgentSeconds: body.urgentSeconds
      });
      if (task) {
        targets.forEach(code => {
          const d = findDevice(code);
          if (d) { d.manualUntil = overrideMin > 0 ? Date.now() + overrideMin * 60000 : 0; d.scheduledPlaylistId = null; }
        });
        save();
      }
      if (task) ext.emitHook('push.created', { commandId: task.commandId, targets, playlistId: targetPl.id, priority: task.priority });
      return json(res, { ok: true, task, commandId: task?.commandId });
    }
    if (p === '/api/device/command' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false }, 404);
      if (!ext.owns(CUR, d)) return json(res, ext.quotaErr(CUR, 'own'), 403);
      d.seq += 1;
      broadcast(body.code, { type: body.command || 'RELOAD', seq: d.seq, message: body.message || '' });
      save(); return json(res, { ok: true });
    }

    /* ---------- 紧急插播（独立触发 / 立即结束，不改原节目） ---------- */
    if (p === '/api/device/urgent' && req.method === 'POST') {
      const body = await readBody(req);
      const targets = expandTargets(body, CUR);
      if (!targets.length) return json(res, { error: 'no target device' }, 400);
      if (targets.some(code => !ext.owns(CUR, findDevice(code)))) return json(res, ext.quotaErr(CUR, 'own'), 403);
      targets.forEach(code => {
        const d = findDevice(code);
        if (!d) return;
        if (body.clear === true || (!body.urgent && !body.urgentText)) d.urgent = null;
        else setDeviceUrgent(d, body.urgent || { kind: 'text', text: body.urgentText, seconds: body.urgentSeconds });
        broadcast(code, { type: 'URGENT', urgent: expandUrgent(d.urgent), seq: d.seq });
      });
      save();
      return json(res, { ok: true, targets });
    }

    /* ---------- 远程截图 / 实时画面预览 ---------- */
    if (p === '/api/device/snapshot' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (!d) return json(res, { ok: false }, 404);
      // 大屏端上报快照无 token（CUR=null）放行；后台请求需校验归属
      snapshots.set(body.code, {
        code: body.code, at: Date.now(), status: d.status,
        playlistId: d.playlistId,
        playlistName: db.playlists.find(x => x.id === d.playlistId)?.name || '',
        playlist: body.playlist || null,
        screen: body.screen || { screenRatio: d.screenRatio || '19:9', resolution: d.resolution || '', orientation: d.orientation || 'landscape' },
        bg: body.bg || null,
        windows: Array.isArray(body.windows) ? body.windows.slice(0, 20) : [],
        urgent: expandUrgent(d.urgent)
      });
      return json(res, { ok: true });
    }
    if (p === '/api/snapshots' && req.method === 'GET') {
      const out = {};
      for (const [code, s] of snapshots) {
        if (CUR && !ext.owns(CUR, findDevice(code))) continue;
        out[code] = s;
      }
      return json(res, { snapshots: out, serverTime: Date.now() });
    }
    if (p === '/api/device/snapshot-request' && req.method === 'POST') {
      const body = await readBody(req);
      const targets = expandTargets(body, CUR);
      if (targets.some(code => !ext.owns(CUR, findDevice(code)))) return json(res, ext.quotaErr(CUR, 'own'), 403);
      targets.forEach(code => broadcast(code, { type: 'SNAPSHOT_REQUEST', seq: findDevice(code)?.seq || 0 }));
      return json(res, { ok: true, targets });
    }

    /* ---------- play logs (播出证明) ---------- */
    if (p === '/api/playlog' && req.method === 'POST') {
      const body = await readBody(req);
      const d = findDevice(body.code);
      if (body.action === 'start') {
        const pl = db.playlists.find(x => x.id === body.playlistId);
        const rec = {
          id: String(body.logId || (Date.now() + '_' + Math.random().toString(36).slice(2, 6))),
          code: body.code, deviceName: d?.name || '', group: d?.group || '',
          playlistId: body.playlistId || '', playlistName: body.playlistName || pl?.name || '',
          assetId: body.assetId || '', assetName: body.assetName || '', assetType: body.assetType || '',
          windowId: body.windowId || '', startedAt: Date.now(), endedAt: null, durationMs: 0, status: '播放中'
        };
        playlogs.unshift(rec);
        scheduleLogSave();
        return json(res, { ok: true, id: rec.id });
      }
      if (body.action === 'end') {
        const rec = playlogs.find(x => x.id === String(body.logId));
        if (rec) {
          rec.endedAt = Date.now();
          rec.durationMs = Math.max(0, Number(body.durationMs) || (rec.endedAt - rec.startedAt));
          rec.status = '完成';
          scheduleLogSave();
        }
        return json(res, { ok: true });
      }
      return json(res, { error: 'invalid action' }, 400);
    }
    if ((p === '/api/playlogs' || p === '/api/playlogs/export.csv') && req.method === 'GET') {
      const code = u.searchParams.get('code') || '';
      const from = u.searchParams.get('from') || '';
      const to = u.searchParams.get('to') || '';
      const q = (u.searchParams.get('q') || '').trim().toLowerCase();
      const limit = Math.min(2000, Math.max(1, Number(u.searchParams.get('limit')) || 300));
      const pad = n => String(n).padStart(2, '0');
      const dayOf = ts => { const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
      const rows = playlogs.filter(r => {
        if (CUR && !ext.owns(CUR, findDevice(r.code))) return false;
        if (code && r.code !== code) return false;
        const day = dayOf(r.startedAt);
        if (from && day < from) return false;
        if (to && day > to) return false;
        if (q && !((r.assetName + ' ' + r.playlistName + ' ' + r.deviceName + ' ' + r.code).toLowerCase().includes(q))) return false;
        return true;
      });
      if (p === '/api/playlogs/export.csv') {
        const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
        const header = ['开始时间', '结束时间', '设备码', '设备名称', '分组', '节目', '素材', '类型', '时长(秒)', '状态', '窗口'];
        const lines = [header.map(esc).join(',')];
        rows.slice(0, limit).forEach(r => lines.push([
          new Date(r.startedAt).toLocaleString('zh-CN'), r.endedAt ? new Date(r.endedAt).toLocaleString('zh-CN') : '',
          r.code, r.deviceName, r.group, r.playlistName, r.assetName, r.assetType,
          (r.durationMs / 1000).toFixed(1), r.status, r.windowId
        ].map(esc).join(',')));
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="playlogs.csv"' });
        return res.end('\ufeff' + lines.join('\r\n'));
      }
      return json(res, { total: rows.length, logs: rows.slice(0, limit), serverTime: Date.now() });
    }

    return json(res, { error: 'not found' }, 404);
  } catch (e) {
    return json(res, { error: e.message || 'server error' }, 500);
  }
});

server.listen(PORT, () => {
  tickSchedules();
  setInterval(tickSchedules, 10000); // 每 10 秒求值一次排期，整分钟前后自动切换
  setInterval(() => { try { ext.tick(); } catch (e) {} }, 1000); // 扩展模块：定时开关机 / Webhook 重试
  setInterval(() => { // 清理过期插播，避免过期后大屏轮询重新拉起
    const now = Date.now(); let changed = false;
    for (const d of db.devices) {
      if (d.urgent && d.urgent.until <= now) {
        d.urgent = null; changed = true;
        broadcast(d.code, { type: 'URGENT', urgent: null, seq: d.seq });
      }
    }
    if (changed) save();
  }, 5000);
  console.log('MediaWall running at http://localhost:' + PORT);
  console.log('  Screen : http://localhost:' + PORT + '/screen?code=MW-7K3P-9Q2M');
  console.log('  Admin  : http://localhost:' + PORT + '/admin');
});
