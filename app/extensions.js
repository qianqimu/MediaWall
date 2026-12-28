/**
 * MediaWall 扩展模块：P1 剩余（远程控制/素材增强辅助）+ P2（多用户权限审计/多屏同步/数据源/手机端/开放API与Webhook）
 * 零第三方依赖。由 server.js 注入 ctx 后调用。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function createExtensions(ctx) {
  const { db, DATA, readBody, json, broadcast, findDevice, assetById, expandTargets, expandPlaylist, pushToDevices, save, log } = ctx;

  const SETTINGS_FILE = path.join(DATA, 'settings.json');
  const USERS_FILE = path.join(DATA, 'users.json');
  const TENANTS_FILE = path.join(DATA, 'tenants.json');
  const AUDIT_FILE = path.join(DATA, 'audit.json');
  const loadJson = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return def; } };
  const saveJson = (f, v) => { try { fs.writeFileSync(f, JSON.stringify(v, null, 2)); } catch (e) {} };

  let settings = loadJson(SETTINGS_FILE, {
    authEnabled: false, webhookUrl: '', webhookSecret: '', webhookEvents: [],
    apiKeys: [], powerSchedules: {}, syncGroups: []
  });
  if (!Array.isArray(settings.apiKeys)) settings.apiKeys = [];
  if (!Array.isArray(settings.webhookEvents)) settings.webhookEvents = [];
  if (!settings.powerSchedules || typeof settings.powerSchedules !== 'object') settings.powerSchedules = {};
  const saveSettings = () => saveJson(SETTINGS_FILE, settings);

  let users = loadJson(USERS_FILE, []);
  if (!users.length) {
    users = [{ id: 'u_admin', username: 'admin', pass: sha256('admin123'), role: 'admin', name: '管理员', platform: true, status: 'active', createdAt: Date.now() }];
    saveJson(USERS_FILE, users);
  } else {
    // 兼容历史数据：旧平台超管补 platform 标记；旧租户归属迁移为账号类型 typeId
    let changed = false;
    users.forEach(u => {
      if (!u.platform && u.role === 'admin' && !u.typeId && !u.tenantId) { u.platform = true; changed = true; }
      if (!u.platform && u.tenantId && !u.typeId) { u.typeId = u.tenantId; delete u.tenantId; changed = true; }
      if (!u.status) { u.status = 'active'; changed = true; }
    });
    if (changed) saveJson(USERS_FILE, users);
  }
  const saveUsers = () => saveJson(USERS_FILE, users);

  // ===== 账号类型（套餐）：素材类型白名单 / 设备数上限 / 功能面板裁剪 =====
  const ALL_ASSET_TYPES = ['IMAGE', 'VIDEO_FILE', 'VIDEO_LINK', 'LIVE_SOURCE', 'TICKER', 'WEATHER_CLOCK', 'WEB_PAGE', 'DATA_SOURCE'];
  const ALL_PANELS = ['dash', 'devices', 'assets', 'playlists', 'push', 'schedules', 'sync', 'playlogs', 'liveview', 'users', 'settings'];
  // 可分配给账号类型的业务功能（users/settings 为平台超管专属，不参与分配）
  const ASSIGNABLE_PANELS = ['dash', 'devices', 'assets', 'playlists', 'push', 'schedules', 'sync', 'playlogs', 'liveview'];
  const PANEL_CN = { dash: '总览', devices: '设备管理', assets: '素材库', playlists: '节目编排', push: '推送管理', schedules: '定时排期', sync: '同步联动', playlogs: '播放记录', liveview: '实时画面', users: '用户与权限', settings: '系统设置' };
  const DEFAULT_PANELS = ['dash', 'devices', 'assets', 'playlists', 'push', 'playlogs'];
  let tenants = loadJson(TENANTS_FILE, []);
  if (!Array.isArray(tenants)) tenants = [];
  // 预置「普通用户」「VIP用户」两类账号类型（不覆盖已有同名配置）
  if (!tenants.some(t => t.name === '普通用户')) {
    tenants.push({
      id: 'plan_normal', name: '普通用户', builtin: true,
      maxDevices: 2, maxAssets: 30,
      allowedAssetTypes: ['IMAGE', 'VIDEO_FILE', 'TICKER'],
      features: ['dash', 'devices', 'assets', 'playlists', 'push', 'playlogs'],
      note: '基础版：图片/视频/跑马灯，最多 2 台设备，不含定时排期与同步联动',
      createdAt: Date.now()
    });
  }
  if (!tenants.some(t => t.name === 'VIP用户')) {
    tenants.push({
      id: 'plan_vip', name: 'VIP用户', builtin: true,
      maxDevices: 20, maxAssets: 0,
      allowedAssetTypes: ALL_ASSET_TYPES.slice(),
      features: ASSIGNABLE_PANELS.slice(),
      note: '增强版：全部素材类型、最多 20 台设备，开放定时排期/同步联动/实时画面',
      createdAt: Date.now()
    });
  }
  const saveTenants = () => saveJson(TENANTS_FILE, tenants);
  saveTenants();
  function normalizeTenant(t) {
    const types = Array.isArray(t.allowedAssetTypes) ? t.allowedAssetTypes.filter(x => ALL_ASSET_TYPES.includes(x)) : ALL_ASSET_TYPES.slice();
    const panels = Array.isArray(t.features) ? t.features.filter(x => ASSIGNABLE_PANELS.includes(x)) : DEFAULT_PANELS.slice();
    const maxDevices = Math.min(1000, Math.max(1, Math.round(Number(t.maxDevices) || 3)));
    const maxAssets = Math.min(10000, Math.max(0, Math.round(Number(t.maxAssets) || 0))); // 0 = 不限
    return {
      id: t.id || ('t' + Date.now()),
      name: String(t.name || '未命名账号类型').trim().slice(0, 40),
      builtin: !!t.builtin,
      maxDevices, maxAssets,
      allowedAssetTypes: types.length ? types : ['IMAGE'],
      features: panels.length ? panels : ['dash'],
      note: String(t.note || '').slice(0, 120),
      createdAt: t.createdAt || Date.now()
    };
  }
  function tenantById(id) { return tenants.find(t => t.id === id) || null; }
  // 平台管理员 = 带 platform 标记的系统账号（或免登录时的隐式管理员）；仅负责账号审核与类型分配，不碰业务数据
  function isPlatformAdmin(user) { return !!(user && (user.platform === true || user._implicit === true)); }
  // 数据归属 scope 为每个用户自己的 id（每个账号数据完全独立）；管理员无业务数据空间
  function scopeOf(user) { return isPlatformAdmin(user) ? null : (user?.id || null); }
  // 账号类型（决定权限与配额，与数据隔离解耦）
  function ownTenant(user) { return isPlatformAdmin(user) ? null : tenantById(user?.typeId || user?.tenantId); }
  const ADMIN_PANELS = ['users', 'tenants', 'audit', 'settings'];
  function capabilitiesFor(user) {
    if (user && user._implicit === true) {
      return {
        isPlatformAdmin: true, tenant: null,
        panels: ALL_PANELS.slice(), allowedAssetTypes: ALL_ASSET_TYPES.slice(),
        maxDevices: null, maxAssets: null, deviceCount: db.devices.length, assetCount: db.assets.length
      };
    }
    if (isPlatformAdmin(user)) {
      return {
        isPlatformAdmin: true, tenant: null,
        panels: ADMIN_PANELS.slice(), allowedAssetTypes: [],
        maxDevices: null, maxAssets: null, deviceCount: 0, assetCount: 0
      };
    }
    const t = ownTenant(user);
    const scope = scopeOf(user);
    const devCount = db.devices.filter(d => d.tenantId === scope).length;
    const assetCount = db.assets.filter(a => a.tenantId === scope).length;
    return {
      isPlatformAdmin: false, tenant: t,
      panels: t ? t.features.slice() : [],
      allowedAssetTypes: t ? t.allowedAssetTypes.slice() : [],
      maxDevices: t ? t.maxDevices : 0,
      maxAssets: t ? t.maxAssets : 0,
      deviceCount: devCount, assetCount: assetCount
    };
  }
  function canUseAssetType(user, type) {
    if (user && user._implicit === true) return true; // 未开鉴权的调试模式
    if (isPlatformAdmin(user)) return false;
    const t = ownTenant(user);
    return !!(t && t.allowedAssetTypes.includes(type));
  }
  function canAddDevice(user) {
    if (user && user._implicit === true) return true;
    if (isPlatformAdmin(user)) return false;
    const t = ownTenant(user);
    if (!t) return false;
    const count = db.devices.filter(d => d.tenantId === scopeOf(user)).length;
    return count < t.maxDevices;
  }
  function canAddAsset(user) {
    if (user && user._implicit === true) return true;
    if (isPlatformAdmin(user)) return false;
    const t = ownTenant(user);
    if (!t) return false;
    if (!t.maxAssets) return true;
    return db.assets.filter(a => a.tenantId === scopeOf(user)).length < t.maxAssets;
  }
  // 校验资源归属：每个账号仅能操作自己 id 下的数据；平台管理员不持有业务数据空间
  function owns(user, resource) {
    if (user && user._implicit === true) return true; // 未开鉴权的调试模式
    if (!resource || isPlatformAdmin(user)) return false;
    return resource.tenantId === scopeOf(user);
  }
  // 过滤 bootstrap 等批量读接口，做到账号间数据完全不可见
  function scopeList(user, list) {
    if (user && user._implicit === true) return list;
    if (isPlatformAdmin(user)) return [];
    const scope = scopeOf(user);
    return (list || []).filter(x => x && x.tenantId === scope);
  }
  function quotaErr(user, kind) {
    const t = ownTenant(user);
    if (kind === 'type') return { error: '当前账号类型不允许添加该类型素材', allowedAssetTypes: t?.allowedAssetTypes || [] };
    if (kind === 'device') return { error: '设备数量已达账号类型上限（' + (t?.maxDevices || 0) + ' 台）', maxDevices: t?.maxDevices || 0 };
    if (kind === 'asset') return { error: '素材数量已达账号类型上限（' + (t?.maxAssets || 0) + ' 个）', maxAssets: t?.maxAssets || 0 };
    if (isPlatformAdmin(user)) return { error: '管理员仅负责账号审核与类型分配，不参与素材库等设备业务操作' };
    return { error: '无权操作该资源（仅可操作自己账号下的数据）' };
  }

  let audit = loadJson(AUDIT_FILE, []);
  const saveAudit = () => saveJson(AUDIT_FILE, audit.slice(0, 2000));
  const sessions = new Map(); // token -> { id, username, role, name, at }
  const ctrlState = new Map(); // code -> { volume, playing, power, paused, at }
  let dataCache = new Map(); // 数据源代理缓存
  let hookQueue = [];

  function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
  function newToken() { return crypto.randomBytes(24).toString('hex'); }
  function roleRank(r) { return { viewer: 1, editor: 2, operator: 3, admin: 4 }[r] || 0; }
  function getUserByToken(req, u) {
    const t = req.headers['x-token'] || u.searchParams.get('token') || '';
    const s = sessions.get(t);
    if (!s || s.at <= Date.now() - 7 * 86400000) return null;
    const live = users.find(x => x.id === s.id);
    if (!live) { sessions.delete(t); return null; }
    if (live.status === 'pending' || live.status === 'disabled') return null; // 停用/待审核即时失效
    return { id: live.id, username: live.username, role: live.role, name: live.name, platform: live.platform === true, typeId: live.typeId || null, status: live.status || 'active' };
  }
  function auditLog(req, user, action, target) {
    audit.unshift({ at: Date.now(), user: user?.username || 'anon', role: user?.role || '', action, target: String(target || '').slice(0, 160), ip: (req.socket?.remoteAddress || '').replace(/^::ffff:/, '') });
    if (audit.length > 2000) audit.length = 2000;
    saveAudit();
  }
  // 平台管理类接口：仅平台超管可访问，租户用户一律拦截
  const PLATFORM_ONLY = ['/api/users', '/api/users/delete', '/api/users/audit', '/api/settings', '/api/audit', '/api/tenants', '/api/tenants/delete', '/api/open-admin/'];
  function isPlatformOnly(p) { return PLATFORM_ONLY.some(x => p === x || (x.endsWith('/') && p.startsWith(x))); }
  // 接口 → 所需功能面板映射：账号类型 features 未包含时服务端强制拦截
  function featureForPath(p) {
    if (p.startsWith('/api/schedules')) return 'schedules';
    if (p === '/api/sync') return 'sync';
    if (p.startsWith('/api/playlogs')) return 'playlogs';
    if (p === '/api/snapshots' || p === '/api/device/snapshot-request') return 'liveview';
    if (p.startsWith('/api/assets')) return 'assets';
    if (p.startsWith('/api/playlists') || p.startsWith('/api/templates')) return 'playlists';
    if (p === '/api/push') return 'push';
    if (p === '/api/device/urgent' || p.startsWith('/api/device/control')) return 'push';
    if (p === '/api/device/activate' || p === '/api/device/register' || p === '/api/device/delete' || p === '/api/device/status' || p === '/api/device/update' || p === '/api/device/bind' || p === '/api/device/command' || p === '/api/device/power-schedule') return 'devices';
    return null;
  }
  // 平台管理员不做素材库/节目/设备等业务操作，仅审核账号与分配类型
  function adminBusinessBlock(user, p) {
    return user && user.platform === true && !!featureForPath(p);
  }
  // 账号类型功能白名单校验（仅对已登录的普通业务账号生效）
  function checkFeature(user, p) {
    if (!user || isPlatformAdmin(user)) return { ok: true };
    const need = featureForPath(p);
    if (!need) return { ok: true };
    const t = ownTenant(user);
    if (t && t.features.includes(need)) return { ok: true };
    return { ok: false, error: '当前账号类型未开放「' + (PANEL_CN[need] || need) + '」功能' };
  }
  // 鉴权闸门：默认 authEnabled=false 不干扰现有免登录；开启后所有写接口与敏感读接口按角色/账号类型/审核状态校验
  function authGate(req, res, u, p) {
    if (p === '/api/login' || p === '/api/me' || p === '/api/logout') return { ok: true, user: null };
    if (p.startsWith('/api/open/')) return { ok: true, user: null }; // 开放 API 使用 X-API-Key 独立鉴权
    // 大屏端接口始终放行（设备码即身份）；后台请求若带 token 则解析用户，用于资源归属与配额校验
    if (p.startsWith('/api/device/') || p === '/api/state' || p === '/api/events' || p === '/api/playlog' || p === '/api/data/') {
      const user = getUserByToken(req, u);
      if (adminBusinessBlock(user, p)) { json(res, { error: '管理员仅负责账号审核与类型分配，不参与业务操作' }, 403); return { ok: false }; }
      const f = checkFeature(user, p);
      if (!f.ok) { json(res, { error: f.error }, 403); return { ok: false }; }
      return { ok: true, user };
    }
    if (!settings.authEnabled) return { ok: true, user: { username: 'admin', role: 'admin', _implicit: true } };
    const user = getUserByToken(req, u);
    if (!user) { json(res, { error: '未登录或会话过期', needLogin: true }, 401); return { ok: false }; }
    // 平台管理接口仅平台管理员可访问
    if (isPlatformOnly(p) && !isPlatformAdmin(user)) { json(res, { error: '仅平台管理员可访问该功能' }, 403); return { ok: false }; }
    // 平台管理员不操作业务接口
    if (adminBusinessBlock(user, p)) { json(res, { error: '管理员仅负责账号审核与类型分配，不参与素材库/节目/设备等操作' }, 403); return { ok: false }; }
    // 账号类型功能白名单校验
    const f = checkFeature(user, p);
    if (!f.ok) { json(res, { error: f.error }, 403); return { ok: false }; }
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD') return { ok: true, user };
    // 写操作按角色
    let need = 'editor';
    if (p === '/api/push' || p.startsWith('/api/device/control') || p === '/api/device/urgent' || p === '/api/sync' || p.startsWith('/api/template')) need = 'operator';
    if (p.startsWith('/api/users') || p === '/api/settings' || p === '/api/tenants' || p.startsWith('/api/open-admin/')) need = 'admin';
    if (roleRank(user.role) < roleRank(need)) { json(res, { error: '权限不足，需要 ' + need + ' 及以上角色' }, 403); return { ok: false }; }
    return { ok: true, user };
  }
  // Webhook：异步投递，失败入队稍后重试一次，不阻塞主流程
  function emitHook(event, payload) {
    if (!settings.webhookUrl || (settings.webhookEvents.length && !settings.webhookEvents.includes(event))) return;
    const body = JSON.stringify({ event, at: Date.now(), data: payload });
    const sig = settings.webhookSecret ? crypto.createHmac('sha256', settings.webhookSecret).update(body).digest('hex') : '';
    const send = () => fetch(settings.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MW-Event': event, ...(sig ? { 'X-MW-Signature': sig } : {}) },
      body, signal: AbortSignal.timeout(4000)
    }).catch(() => { if (!hookQueue.some(h => h.body === body)) hookQueue.push({ body, sig, event, tries: 1 }); });
    send();
  }
  function tick() {
    // 定时开关机：按 settings.powerSchedules[code] 的 onTime/offTime 控制
    const now = new Date();
    const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const day = now.getDay();
    for (const d of db.devices) {
      const ps = settings.powerSchedules[d.code];
      if (!ps || !ps.enabled) continue;
      const days = Array.isArray(ps.weekdays) && ps.weekdays.length ? ps.weekdays : [0, 1, 2, 3, 4, 5, 6];
      if (!days.includes(day)) continue;
      const st = ctrlState.get(d.code) || { volume: 100, playing: true, power: 'on', paused: false };
      if (ps.offTime && hhmm === ps.offTime && st.power !== 'off') { st.power = 'off'; ctrlState.set(d.code, st); broadcast(d.code, { type: 'CONTROL', action: 'powerOff', seq: d.seq }); emitHook('device.power', { code: d.code, power: 'off', reason: 'schedule' }); }
      if (ps.onTime && hhmm === ps.onTime && st.power === 'off') { st.power = 'on'; ctrlState.set(d.code, st); broadcast(d.code, { type: 'CONTROL', action: 'powerOn', seq: d.seq }); emitHook('device.power', { code: d.code, power: 'on', reason: 'schedule' }); }
    }
    // Webhook 重试
    if (hookQueue.length && settings.webhookUrl) {
      const q = hookQueue.splice(0, hookQueue.length);
      q.forEach(h => fetch(settings.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(h.sig ? { 'X-MW-Signature': h.sig } : {}) }, body: h.body, signal: AbortSignal.timeout(4000) }).catch(() => {}));
    }
  }
  function deviceCtrl(d) {
    return ctrlState.get(d.code) || { volume: 100, playing: true, power: 'on', paused: false };
  }
  function setCtrl(code, patch) {
    const st = ctrlState.get(code) || { volume: 100, playing: true, power: 'on', paused: false };
    Object.assign(st, patch, { at: Date.now() });
    ctrlState.set(code, st);
    return st;
  }
  function checkApiKey(req) {
    const key = req.headers['x-api-key'] || '';
    return settings.apiKeys.find(k => k.enabled !== false && k.key === key) || null;
  }

  /* ---------- 接口分发：返回 true 表示已处理 ---------- */
  async function handle(req, res, u, p) {
    const M = req.method.toUpperCase();
    const actor = () => settings.authEnabled ? getUserByToken(req, u) : { username: 'admin', role: 'admin', _implicit: true };

    /* ===== P2-9 登录 / 用户 / 设置 / 审计 ===== */
    if (p === '/api/login' && M === 'POST') {
      const b = await readBody(req);
      const user = users.find(x => x.username === String(b.username || '').trim() && x.pass === sha256(b.password || ''));
      if (!user) { json(res, { error: '用户名或密码错误' }, 401); return true; }
      if (user.status === 'pending') { json(res, { error: '账号待管理员审核通过后才能登录' }, 403); return true; }
      if (user.status === 'disabled') { json(res, { error: '账号已被管理员停用' }, 403); return true; }
      const token = newToken();
      const s = { id: user.id, username: user.username, role: user.role, name: user.name, platform: user.platform === true, typeId: user.typeId || null, status: user.status || 'active', at: Date.now() };
      sessions.set(token, s);
      auditLog(req, user, 'login', '');
      return json(res, { ok: true, token, user: { id: s.id, username: s.username, role: s.role, name: s.name, platform: s.platform, typeId: s.typeId } });
    }
    if (p === '/api/logout' && M === 'POST') {
      const b = await readBody(req);
      const t = req.headers['x-token'] || b.token || '';
      sessions.delete(t);
      return json(res, { ok: true });
    }
    if (p === '/api/me' && M === 'GET') {
      if (!settings.authEnabled) {
        const implicit = { username: 'admin', role: 'admin', name: '管理员', implicit: true };
        return json(res, { authEnabled: false, user: implicit, capabilities: capabilitiesFor(implicit) });
      }
      const user = getUserByToken(req, u);
      return json(res, { authEnabled: true, user: user || null, capabilities: user ? capabilitiesFor(user) : null, tenants: isPlatformAdmin(user) ? tenants.map(t => ({ id: t.id, name: t.name })) : [] });
    }
    if (p === '/api/users' && M === 'GET') {
      return json(res, { users: users.map(x => ({ id: x.id, username: x.username, role: x.role, name: x.name, platform: x.platform === true, typeId: x.typeId || null, status: x.status || 'active', createdAt: x.createdAt })), roles: ['viewer', 'editor', 'operator', 'admin'], tenants: tenants.map(t => ({ id: t.id, name: t.name })) });
    }
    if (p === '/api/users' && M === 'POST') {
      const b = await readBody(req);
      const uname = String(b.username || '').trim();
      if (!uname) return json(res, { error: 'username required' }, 400);
      const typeId = b.typeId ? (tenantById(b.typeId) ? b.typeId : null) : null;
      const status = ['active', 'pending', 'disabled'].includes(b.status) ? b.status : 'pending'; // 新建账号默认待审核
      const old = users.find(x => x.id === b.id);
      if (old) {
        if (b.password) old.pass = sha256(b.password);
        if (old.platform !== true) {
          if (b.name !== undefined) old.name = String(b.name).trim() || old.name;
          if (b.typeId !== undefined && tenantById(b.typeId)) old.typeId = b.typeId;
          if (b.status !== undefined && ['active', 'pending', 'disabled'].includes(b.status)) old.status = b.status;
        } else if (b.name !== undefined) old.name = String(b.name).trim() || old.name;
        auditLog(req, getUserByToken(req, u), 'user.update', uname + (b.status ? '(' + b.status + ')' : ''));
        saveUsers();
        return json(res, { ok: true, user: { id: old.id, username: old.username, role: old.role, name: old.name, platform: old.platform === true, typeId: old.typeId || null, status: old.status || 'active' } });
      }
      if (users.some(x => x.username === uname)) return json(res, { error: '用户名已存在' }, 400);
      // 新建账号一律为业务用户并绑定账号类型；不通过此接口创建平台管理员
      if (!typeId) return json(res, { error: '请为该账号分配用户类型' }, 400);
      const nu = {
        id: 'u' + Date.now(), username: uname, pass: sha256(b.password || '123456'),
        role: ['viewer', 'editor', 'operator', 'admin'].includes(b.role) ? b.role : 'operator',
        name: String(b.name || uname), platform: false, typeId, status,
        createdAt: Date.now()
      };
      users.push(nu); saveUsers();
      auditLog(req, getUserByToken(req, u), 'user.create', uname + '(' + (tenantById(typeId)?.name || typeId) + ')');
      return json(res, { ok: true, user: { id: nu.id, username: nu.username, role: nu.role, name: nu.name, platform: false, typeId: nu.typeId, status: nu.status } });
    }
    if (p === '/api/users/delete' && M === 'POST') {
      const b = await readBody(req);
      if (users.filter(x => x.platform === true).length <= 1 && users.find(x => x.id === b.id)?.platform === true) return json(res, { error: '至少保留一个平台管理员' }, 400);
      users = users.filter(x => x.id !== b.id); saveUsers();
      auditLog(req, getUserByToken(req, u), 'user.delete', b.id);
      return json(res, { ok: true });
    }
    // 管理员审核账号：通过 / 停用 / 待审核
    if (p === '/api/users/audit' && M === 'POST') {
      const b = await readBody(req);
      const target = users.find(x => x.id === b.id);
      if (!target) return json(res, { error: 'user not found' }, 404);
      if (target.platform === true) return json(res, { error: '平台管理员账号无需审核' }, 400);
      if (!['active', 'pending', 'disabled'].includes(b.status)) return json(res, { error: 'invalid status' }, 400);
      target.status = b.status; saveUsers();
      auditLog(req, getUserByToken(req, u), 'user.audit', target.username + '->' + b.status);
      return json(res, { ok: true, status: target.status });
    }
    if (p === '/api/settings' && M === 'GET') {
      return json(res, { ...settings, apiKeys: settings.apiKeys.map(k => ({ ...k, key: k.key.slice(0, 8) + '••••' })) });
    }
    if (p === '/api/settings' && M === 'POST') {
      const b = await readBody(req);
      if (b.authEnabled !== undefined) settings.authEnabled = !!b.authEnabled;
      if (b.webhookUrl !== undefined) settings.webhookUrl = String(b.webhookUrl || '').trim().slice(0, 500);
      if (b.webhookSecret !== undefined) settings.webhookSecret = String(b.webhookSecret || '').slice(0, 200);
      if (Array.isArray(b.webhookEvents)) settings.webhookEvents = b.webhookEvents.filter(Boolean);
      if (b.powerSchedules && typeof b.powerSchedules === 'object') settings.powerSchedules = b.powerSchedules;
      if (b.genApiKey) {
        const key = 'mw_live_' + crypto.randomBytes(20).toString('hex');
        settings.apiKeys.unshift({ id: 'k' + Date.now(), key, name: String(b.keyName || '开放接口密钥').slice(0, 40), createdAt: Date.now(), enabled: true });
      }
      if (b.delApiKeyId) settings.apiKeys = settings.apiKeys.filter(k => k.id !== b.delApiKeyId);
      saveSettings();
      auditLog(req, getUserByToken(req, u), 'settings.update', Object.keys(b).join(','));
      return json(res, { ok: true, settings: { ...settings, apiKeys: settings.apiKeys.map(k => ({ ...k, key: k.key.slice(0, 8) + '••••' })) } });
    }
    if (p === '/api/audit' && M === 'GET') {
      return json(res, { total: audit.length, logs: audit.slice(0, Math.min(500, Number(u.searchParams.get('limit')) || 100)) });
    }

    /* ===== 账号类型管理（仅平台管理员；类型只决定权限与配额，数据按用户独立） ===== */
    if (p === '/api/tenants' && M === 'GET') {
      return json(res, {
        tenants: tenants.map(t => ({
          ...t,
          userCount: users.filter(x => x.typeId === t.id).length,
          activeUserCount: users.filter(x => x.typeId === t.id && (x.status || 'active') === 'active').length
        })),
        assetTypes: ALL_ASSET_TYPES, panels: ASSIGNABLE_PANELS, panelNames: PANEL_CN
      });
    }
    if (p === '/api/tenants' && M === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      if (!name) return json(res, { error: 'name required' }, 400);
      const old = tenants.find(t => t.id === b.id);
      const t = normalizeTenant({ ...(old || {}), ...b, name, id: old ? old.id : ('t' + Date.now()) });
      if (old) Object.assign(old, t); else tenants.push(t);
      saveTenants();
      // 可选：一键创建该账号类型的初始业务账号（默认待审核，需管理员审核通过）
      let createdUser = null;
      const initU = String(b.initUsername || '').trim();
      if (initU && !users.some(x => x.username === initU)) {
        const initP = String(b.initPassword || '123456');
        createdUser = { id: 'u' + Date.now(), username: initU, pass: sha256(initP), role: 'operator', name: String(b.initName || name).slice(0, 40), platform: false, typeId: t.id, status: 'pending', createdAt: Date.now() };
        users.push(createdUser); saveUsers();
      }
      auditLog(req, getUserByToken(req, u), old ? 'tenant.update' : 'tenant.create', t.name);
      return json(res, { ok: true, tenant: t, createdUser: createdUser ? { username: createdUser.username, password: String(b.initPassword || '123456'), status: 'pending' } : null });
    }
    if (p === '/api/tenants/delete' && M === 'POST') {
      const b = await readBody(req);
      if (users.some(x => x.typeId === b.id)) return json(res, { error: '该账号类型下仍有用户，请先在「用户与权限」中改绑或删除账号' }, 400);
      if (tenants.find(x => x.id === b.id)?.builtin) return json(res, { error: '预置账号类型不可删除，可直接编辑其权限' }, 400);
      tenants = tenants.filter(t => t.id !== b.id);
      saveTenants();
      auditLog(req, getUserByToken(req, u), 'tenant.delete', b.id);
      return json(res, { ok: true });
    }

    /* ===== P1-5 远程控制增强 ===== */
    if (p === '/api/device/control' && M === 'POST') {
      const b = await readBody(req);
      const A = actor();
      const targets = expandTargets(b, A);
      if (!targets.length) return json(res, { error: 'no target device' }, 400);
      if (targets.some(code => !owns(A, findDevice(code)))) return json(res, quotaErr(A, 'own'), 403);
      const action = String(b.action || '');
      const allowed = ['setVolume', 'play', 'pause', 'stop', 'sleep', 'wake', 'powerOff', 'powerOn', 'clearCache', 'reload'];
      if (!allowed.includes(action)) return json(res, { error: 'invalid action' }, 400);
      const patch = {};
      if (action === 'setVolume') patch.volume = Math.min(100, Math.max(0, Number(b.value) || 0));
      if (action === 'pause') patch.paused = true;
      if (action === 'play' || action === 'stop') patch.paused = false;
      if (action === 'powerOff' || action === 'sleep') patch.power = 'off';
      if (action === 'powerOn' || action === 'wake') patch.power = 'on';
      targets.forEach(code => {
        const d = findDevice(code); if (!d) return;
        d.seq += 1;
        if (Object.keys(patch).length) setCtrl(code, patch);
        broadcast(code, { type: 'CONTROL', action, value: patch.volume, seq: d.seq, serverTime: Date.now() });
        emitHook('device.control', { code, action, value: patch.volume });
      });
      save();
      auditLog(req, getUserByToken(req, u), 'device.control', action + ':' + targets.join(','));
      return json(res, { ok: true, targets, ctrl: targets.map(c => ({ code: c, ...deviceCtrl(findDevice(c)) })) });
    }
    if (p === '/api/device/control-state' && M === 'POST') {
      const b = await readBody(req);
      if (findDevice(b.code) && b.ctrl) setCtrl(b.code, b.ctrl);
      return json(res, { ok: true });
    }
    if (p === '/api/device/power-schedule' && M === 'GET') {
      const A = actor();
      const out = {};
      for (const [code, v] of Object.entries(settings.powerSchedules)) {
        if (owns(A, findDevice(code)) || !findDevice(code)) out[code] = v;
      }
      return json(res, { schedules: out });
    }
    if (p === '/api/device/power-schedule' && M === 'POST') {
      const b = await readBody(req);
      const code = String(b.code || '');
      if (!findDevice(code)) return json(res, { error: 'unknown device' }, 404);
      if (!owns(actor(), findDevice(code))) return json(res, quotaErr(actor(), 'own'), 403);
      if (b.enabled === false) delete settings.powerSchedules[code];
      else settings.powerSchedules[code] = {
        enabled: true,
        onTime: /^\d{2}:\d{2}$/.test(b.onTime || '') ? b.onTime : '08:00',
        offTime: /^\d{2}:\d{2}$/.test(b.offTime || '') ? b.offTime : '22:00',
        weekdays: Array.isArray(b.weekdays) ? b.weekdays.map(Number).filter(n => n >= 0 && n <= 6) : [0, 1, 2, 3, 4, 5, 6]
      };
      saveSettings();
      return json(res, { ok: true, schedule: settings.powerSchedules[code] || null });
    }

    /* ===== P2-10 多屏同步联动 ===== */
    if (p === '/api/sync' && M === 'POST') {
      const b = await readBody(req);
      const A = actor();
      const targets = expandTargets(b, A);
      if (!targets.length) return json(res, { error: 'no target device' }, 400);
      if (targets.some(code => !owns(A, findDevice(code)))) return json(res, quotaErr(A, 'own'), 403);
      const pl = db.playlists.find(x => x.id === b.playlistId) || scopeList(A, db.playlists)[0];
      if (!pl) return json(res, { error: 'no playlist' }, 400);
      if (!owns(A, pl)) return json(res, quotaErr(A, 'own'), 403);
      const startAt = Number(b.startAt) || (Date.now() + Math.max(1, Math.min(60, Number(b.delaySec) || 3)) * 1000);
      const itemIndex = Math.max(0, Number(b.itemIndex) || 0);
      const task = pushToDevices(targets, pl.id, { priority: '同步', source: 'sync' });
      const payload = { type: 'SYNC_PLAY', playlistId: pl.id, version: pl.version, startAt, itemIndex, serverTime: Date.now(), seq: 0 };
      targets.forEach(code => {
        broadcast(code, { ...payload, seq: findDevice(code)?.seq || 0 });
        const d = findDevice(code);
        if (d) d.manualUntil = Date.now() + 3600000;
      });
      save();
      auditLog(req, getUserByToken(req, u), 'sync.play', pl.name + ':' + targets.join(','));
      emitHook('sync.play', { playlistId: pl.id, targets, startAt, itemIndex });
      return json(res, { ok: true, playlistId: pl.id, targets, startAt, itemIndex, commandId: task?.commandId });
    }

    /* ===== P2-11 数据源代理（实时天气 / JSON KPI） ===== */
    if (p === '/api/data/weather' && M === 'GET') {
      const city = String(u.searchParams.get('city') || '北京').trim().slice(0, 40);
      const ck = 'w:' + city;
      const cached = dataCache.get(ck);
      if (cached && cached.at > Date.now() - 600000) return json(res, cached.data);
      try {
        const geo = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(city) + '&count=1&language=zh&format=json', { signal: AbortSignal.timeout(5000) })).json();
        const loc = geo?.results?.[0];
        if (!loc) return json(res, { city, error: '城市未找到' });
        const wx = await (await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto', { signal: AbortSignal.timeout(5000) })).json();
        const codeW = wx?.current?.weather_code ?? 0;
        const WMO = { 0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇', 51: '毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨', 71: '小雪', 73: '中雪', 75: '大雪', 80: '阵雨', 95: '雷阵雨' };
        const data = { city: loc.name, temp: wx.current.temperature_2m, feels: wx.current.apparent_temperature, humidity: wx.current.relative_humidity_2m, wind: wx.current.wind_speed_10m, weather: WMO[codeW] || '多云', code: codeW, at: Date.now() };
        dataCache.set(ck, { at: Date.now(), data });
        return json(res, data);
      } catch (e) {
        return json(res, { city, error: '天气服务暂不可用（离线）', temp: '--', weather: '--' });
      }
    }
    if (p === '/api/data/json' && M === 'GET') {
      const url = String(u.searchParams.get('url') || '').trim();
      if (!/^https?:\/\//i.test(url)) return json(res, { error: '仅支持 http/https URL' }, 400);
      const ck = 'j:' + url;
      const cached = dataCache.get(ck);
      if (cached && cached.at > Date.now() - 60000) return json(res, cached.data);
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
        const txt = await r.text();
        if (txt.length > 200000) return json(res, { error: '响应过大' }, 400);
        let data; try { data = JSON.parse(txt); } catch (e) { data = { text: txt.slice(0, 4000) }; }
        dataCache.set(ck, { at: Date.now(), data });
        return json(res, data);
      } catch (e) { return json(res, { error: '数据源获取失败：' + e.message }); }
    }

    /* ===== P2-13 开放 REST API（X-API-Key） ===== */
    if (p.startsWith('/api/open/')) {
      const keyInfo = checkApiKey(req);
      if (!keyInfo) return json(res, { error: '无效或缺失 X-API-Key' }, 401);
      const sub = p.slice('/api/open/'.length);
      if (sub === 'devices' && M === 'GET') return json(res, { devices: db.devices.map(d => ({ code: d.code, name: d.name, group: d.group, status: d.status, playlistId: d.playlistId, ...deviceCtrl(d) })) });
      if (sub === 'playlists' && M === 'GET') return json(res, { playlists: db.playlists });
      if (sub === 'assets' && M === 'GET') return json(res, { assets: db.assets });
      if (sub === 'playlogs' && M === 'GET') return json(res, { total: ctx.getPlaylogs().length, logs: ctx.getPlaylogs().slice(0, 200) });
      if (sub === 'schedules' && M === 'GET') return json(res, { schedules: db.schedules });
      if (sub === 'push' && M === 'POST') {
        const b = await readBody(req);
        const targets = expandTargets(b);
        if (!targets.length || !db.playlists.some(x => x.id === b.playlistId)) return json(res, { error: 'targets/playlistId invalid' }, 400);
        const task = pushToDevices(targets, b.playlistId, { priority: '开放API', source: 'openapi' });
        emitHook('push.created', { commandId: task?.commandId, targets, playlistId: b.playlistId });
        return json(res, { ok: true, task });
      }
      if (sub === 'urgent' && M === 'POST') {
        const b = await readBody(req);
        const targets = expandTargets(b);
        const u2 = b.clear ? null : { kind: 'text', text: b.text || '紧急通知', seconds: Number(b.seconds) || 15, until: Date.now() + (Number(b.seconds) || 15) * 1000 };
        targets.forEach(code => { const d = findDevice(code); if (d) { d.urgent = u2; broadcast(code, { type: 'URGENT', urgent: u2, seq: d.seq }); } });
        save(); emitHook('urgent.trigger', { targets, urgent: u2 });
        return json(res, { ok: true, targets });
      }
      return json(res, { error: 'open endpoint not found' }, 404);
    }

    return false;
  }

  return {
    handle, authGate, tick, emitHook, auditLog, deviceCtrl, getUserByToken, settings: () => settings,
    isPlatformAdmin, scopeOf, ownTenant, capabilitiesFor, canUseAssetType, canAddDevice, canAddAsset, owns, scopeList, quotaErr
  };
};
