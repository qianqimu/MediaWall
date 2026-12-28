/* MediaWall 管理后台 — 零依赖 */
(function () {
  const $ = s => document.querySelector(s);
  let db = { devices: [], assets: [], playlists: [], tasks: [] };
  let selected = new Set(['MW-7K3P-9Q2M']);
  let editing = false;
  let activePlaylistId = null;
  window.selected = selected;

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  const AUTH_TOKEN_KEY = 'mw_admin_token';
  const token = () => localStorage.getItem(AUTH_TOKEN_KEY) || '';
  function showLogin() {
    const m = $('#loginMask'); if (m) m.style.display = 'flex';
  }
  async function api(path, options) {
    const opt = options || {};
    opt.headers = { ...(opt.headers || {}), ...(token() ? { 'X-Token': token() } : {}) };
    const r = await fetch(path, opt);
    if (r.status === 401) {
      const j = await r.json().catch(() => ({}));
      if (j.needLogin) { localStorage.removeItem(AUTH_TOKEN_KEY); showLogin(); }
      throw new Error(j.error || 'HTTP 401');
    }
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error || ('HTTP ' + r.status));
    }
    return r.json();
  }
  const post = (p, b) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
  const put = (p, b) => api(p, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });

  async function load() {
    try {
      const d = await api('/api/bootstrap');
      db = d;
      if (CAPS && !CAPS.isPlatformAdmin) { CAPS.deviceCount = db.devices.length; CAPS.assetCount = db.assets.length; renderQuotaBadge(); const ab = document.getElementById('btnAddDev'); if (ab && CAPS.maxDevices !== null) { const full = db.devices.length >= CAPS.maxDevices; ab.disabled = full; ab.textContent = full ? ('设备已达上限 ' + CAPS.maxDevices + ' 台') : '+ 新增设备'; } }
      renderStats(); renderGroupFilter(); renderDevices(); renderAssets(); renderPlaylistSelect();
      if (!activePlaylistId || !db.playlists.some(p => p.id === activePlaylistId)) activePlaylistId = db.playlists[0]?.id;
      renderPlaylistList();
      if (!editing) renderPlaylistEditor();
      renderTasks(); renderSchedules(); renderGroupChips(); renderUrgentSelects();
      if (document.getElementById('playlogs').classList.contains('on')) loadPlaylogs();
      if (document.getElementById('liveview').classList.contains('on')) loadSnapshots();
      if (document.getElementById('sync').classList.contains('on')) renderSyncSelects();
      if (document.getElementById('users').classList.contains('on')) { loadUsers(); loadAudit(); }
      if (document.getElementById('tenants').classList.contains('on')) loadTenants();
      if (document.getElementById('settings').classList.contains('on')) loadSettings();
    } catch (e) { toast('服务连接失败：' + e.message); }
  }
  window.load = load;

  function renderStats() {
    $('#s1').textContent = db.devices.length;
    $('#s1b').textContent = db.devices.filter(d => d.status === '在线').length;
    $('#s2').textContent = db.assets.length;
    $('#s3').textContent = db.playlists.length;
    $('#s4').textContent = db.tasks.length;
    $('#dashTasks').innerHTML = (db.tasks.slice(0, 5).map(t => `<tr><td class="code">${t.commandId}</td><td>${t.playlistName}</td><td>${t.targets.join(', ')}</td><td>${t.priority}</td><td>${status(t.status)}</td><td>${new Date(t.createdAt).toLocaleString('zh-CN')}</td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--muted)">暂无推送任务</td></tr>');
  }
  function status(s) {
    const cls = s === '在线' || s === '已回执' ? '' : s === '待确认' ? 'wait' : s === '离线' ? 'off' : 'bad';
    return `<span class="status ${cls}">${s}</span>`;
  }
  window.status = status;

  const ORI_CN = { landscape: '横屏', portrait: '竖屏' };
  function screenLabel(s) {
    if (!s) return '—';
    const parts = [s.screenRatio || '19:9', s.resolution || '', ORI_CN[s.orientation] || '横屏'].filter(Boolean);
    return parts.join(' · ');
  }
  function screenRatioNum(s) {
    const r = String(s?.screenRatio || '').trim();
    const m = r.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (m && +m[2] > 0) return +m[1] / +m[2];
    const res = String(s?.resolution || '').trim().match(/^(\d+)x(\d+)$/i);
    if (res) {
      let w = +res[1], h = +res[2];
      const portrait = s?.orientation === 'portrait';
      if (portrait && w > h) [w, h] = [h, w];
      if (!portrait && w < h) [w, h] = [h, w];
      return w / h;
    }
    return s?.orientation === 'portrait' ? 9 / 19 : 19 / 9;
  }
  function allGroups() {
    return [...new Set(db.devices.map(d => d.group || '未分组'))].sort();
  }
  function renderGroupFilter() {
    const sel = $('#devGroupFilter'); if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">全部分组</option>' + allGroups().map(g => `<option value="${g}">${g}</option>`).join('');
    if (allGroups().includes(cur)) sel.value = cur;
    // 播放记录设备下拉
    const ls = $('#logDevice');
    if (ls) {
      const lcur = ls.value;
      ls.innerHTML = '<option value="">全部设备</option>' + db.devices.map(d => `<option value="${d.code}">${d.name} (${d.code})</option>`).join('');
      if (db.devices.some(d => d.code === lcur)) ls.value = lcur;
    }
  }
  window.selectGroupDevices = () => {
    const kw = ($('#devSearch')?.value || '').trim().toLowerCase();
    const g = $('#devGroupFilter')?.value || '';
    db.devices.filter(d => (!g || (d.group || '未分组') === g) && (!kw || d.code.toLowerCase().includes(kw) || d.name.includes(kw)))
      .forEach(d => selected.add(d.code));
    renderDevices(); renderTargetChips(); toast('已选中筛选结果 ' + selected.size + ' 台');
  };
  function filteredDevicesForTable() {
    const kw = ($('#devSearch')?.value || '').trim().toLowerCase();
    const g = $('#devGroupFilter')?.value || '';
    return db.devices.filter(d => (!g || (d.group || '未分组') === g) && (!kw || d.code.toLowerCase().includes(kw) || d.name.includes(kw)));
  }
  function renderDevices() {
    const rows = filteredDevicesForTable();
    $('#devBody').innerHTML = rows.map(d => {
      const pl = db.playlists.find(p => p.id === d.playlistId);
      return `<tr class="${selected.has(d.code) ? 'sel' : ''}">
        <td><input type="checkbox" ${selected.has(d.code) ? 'checked' : ''} onchange="toggleDev('${d.code}',this.checked)"/> <span class="code">${d.code}</span></td>
        <td>${d.name}</td><td>${d.group || '未分组'}</td><td style="color:var(--muted)">${d.location || '—'}</td>
        <td style="font-size:11px;color:var(--muted)">${screenLabel(d)}</td>
        <td>${status(d.status)}</td><td>${pl ? pl.name + ' v' + pl.version : '—'}</td>
        <td>${d.lastHeartbeat ? new Date(d.lastHeartbeat).toLocaleTimeString('zh-CN') : '—'}</td>
        <td><button class="btn sm" onclick="openScreen('${d.code}')">大屏</button>
            <button class="btn sm" onclick="toggleDevStatus('${d.code}')">${d.status === '停用' ? '启用' : '停用'}</button>
            <button class="btn sm" onclick="openCtrl('${d.code}')">控制</button>
            <button class="btn sm" onclick="remoteCmd('${d.code}','RELOAD','重新加载')">重载</button>
            <button class="btn sm" onclick="previewDevice('${d.code}')">画面</button>
            <button class="btn sm" onclick="editDev('${d.code}')">设置</button>
            <button class="btn sm" onclick="delDev('${d.code}')" style="color:#f87171">删除</button></td></tr>`;
    }).join('') || '<tr><td colspan="9" style="text-align:center;color:var(--muted)">无匹配设备</td></tr>';
    $('#selHint').textContent = '已选中 ' + selected.size + ' 台';
  }
  window.renderDevices = renderDevices;
  window.toggleDev = (code, on) => { on ? selected.add(code) : selected.delete(code); renderDevices(); renderTargetChips(); };
  window.openScreen = code => window.open('/screen?code=' + encodeURIComponent(code), '_blank');
  window.previewDevice = code => { go('liveview'); requestSnapshots([code]); setTimeout(loadSnapshots, 1000); };
  window.remoteCmd = async (code, command, message) => {
    try { await post('/api/device/command', { code, command, message }); toast('已下发：' + message); }
    catch (e) { toast(e.message); }
  };

  // 屏幕参数表单联动（设备 dv / 节目 pl 共用）
  const RATIO_PRESETS = { '19:9': 19 / 9, '21:9': 21 / 9, '16:9': 16 / 9, '16:10': 16 / 10, '4:3': 4 / 3, '3:2': 3 / 2, '1:1': 1, '9:16': 9 / 16, '3:4': 3 / 4, '9:19.5': 9 / 19.5 };
  function ratioToPreset(r) {
    for (const [k, v] of Object.entries(RATIO_PRESETS)) if (Math.abs(v - r) < 0.015) return k;
    return 'custom';
  }
  function setScreenFields(prefix, s = {}) {
    const ratio = s.screenRatio || '19:9';
    const custom = !RATIO_PRESETS[ratio] && !/^\d+(\.\d+)?:\d+(\.\d+)?$/.test(ratio);
    $('#' + prefix + 'Ratio').value = custom ? 'custom' : (RATIO_PRESETS[ratio] && !Object.keys(RATIO_PRESETS).includes(ratio) ? ratioToPreset(RATIO_PRESETS[ratio]) : ratio);
    $('#' + prefix + 'RatioCustom').value = custom ? ratio : '';
    $('#' + prefix + 'RatioCustom').style.display = custom ? '' : 'none';
    $('#' + prefix + 'Res').value = s.resolution || '';
    $('#' + prefix + 'Ori').value = s.orientation === 'portrait' ? 'portrait' : 'landscape';
  }
  function readScreenFields(prefix) {
    const sel = $('#' + prefix + 'Ratio').value;
    let screenRatio = sel === 'custom' ? ($('#' + prefix + 'RatioCustom').value || '').trim() : sel;
    if (!/^\d+(\.\d+)?:\d+(\.\d+)?$/.test(screenRatio)) screenRatio = '19:9';
    const resolution = ($('#' + prefix + 'Res').value || '').trim().replace(/[×X*]/g, 'x');
    const orientation = $('#' + prefix + 'Ori').value === 'portrait' ? 'portrait' : 'landscape';
    return { screenRatio, resolution, orientation };
  }
  window.onRatioChange = prefix => {
    const sel = $('#' + prefix + 'Ratio');
    const custom = sel.value === 'custom';
    $('#' + prefix + 'RatioCustom').style.display = custom ? '' : 'none';
    if (custom) return;
    const r = RATIO_PRESETS[sel.value];
    if (r) $('#' + prefix + 'Ori').value = r < 1 ? 'portrait' : 'landscape';
  };
  window.onResChange = prefix => {
    const inp = $('#' + prefix + 'Res');
    const m = (inp.value || '').trim().replace(/[×X*]/g, 'x').match(/^(\d+)x(\d+)$/i);
    if (!m) return;
    let w = +m[1], h = +m[2];
    inp.value = w + 'x' + h;
    const portrait = h > w;
    $('#' + prefix + 'Ori').value = portrait ? 'portrait' : 'landscape';
    // 约分比例并匹配预设
    const gcd = (a, b) => b ? gcd(b, a % b) : a;
    const g = gcd(w, h);
    const rw = w / g, rh = h / g;
    const exact = rw + ':' + rh;
    const preset = RATIO_PRESETS[exact] ? exact : ratioToPreset(w / h);
    if (preset === 'custom') {
      $('#' + prefix + 'Ratio').value = 'custom';
      $('#' + prefix + 'RatioCustom').style.display = '';
      $('#' + prefix + 'RatioCustom').value = (w / h).toFixed(2).replace(/\.?0+$/, '') + ':1';
    } else {
      $('#' + prefix + 'Ratio').value = preset;
      $('#' + prefix + 'RatioCustom').style.display = 'none';
      $('#' + prefix + 'RatioCustom').value = '';
    }
  };
  window.onOriChange = prefix => {
    const ori = $('#' + prefix + 'Ori').value;
    const r = $('#' + prefix + 'Ratio').value;
    if (r !== 'custom' && RATIO_PRESETS[r]) {
      const wantPortrait = ori === 'portrait';
      const isPortrait = RATIO_PRESETS[r] < 1;
      if (wantPortrait !== isPortrait) {
        const p = ratioToPreset(1 / RATIO_PRESETS[r]);
        if (p !== 'custom') $('#' + prefix + 'Ratio').value = p;
        else { $('#' + prefix + 'Ratio').value = 'custom'; $('#' + prefix + 'RatioCustom').style.display = ''; $('#' + prefix + 'RatioCustom').value = (1 / RATIO_PRESETS[r]).toFixed(2).replace(/\.?0+$/, '') + ':1'; }
      }
    }
    const m = ($('#' + prefix + 'Res').value || '').trim().replace(/[×X*]/g, 'x').match(/^(\d+)x(\d+)$/i);
    if (m) {
      let w = +m[1], h = +m[2];
      if ((ori === 'portrait' && w > h) || (ori === 'landscape' && w < h)) $('#' + prefix + 'Res').value = h + 'x' + w;
    }
  };

  let devModalCode = null;
  window.closeDevModal = () => $('#devMask').classList.remove('show');
  window.createDevice = () => openDevModal(null);
  window.editDev = code => openDevModal(code);
  function openDevModal(code) {
    devModalCode = code || null;
    const d = code ? db.devices.find(x => x.code === code) : null;
    $('#devMaskTitle').textContent = code ? '设备设置 · ' + code : '新增设备（凭设备码注册）';
    $('#devSaveBtn').textContent = code ? '保存' : '注册设备';
    $('#dvCode').value = d ? d.code : '';
    $('#dvCode').readOnly = !!code;
    $('#dvCode').style.opacity = code ? '0.6' : '';
    $('#dvName').value = d ? d.name : '门店大屏';
    $('#dvGroup').value = d ? (d.group || '未分组') : '未分组';
    $('#dvLocation').value = d ? (d.location || '') : '';
    $('#dvFallback').innerHTML = '<option value="">默认（第一个节目）</option>' + db.playlists.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
    $('#dvFallback').value = d?.fallbackPlaylistId || '';
    $('#dvOverride').value = d?.manualOverrideMin ?? 60;
    setScreenFields('dv', d || { screenRatio: '19:9', resolution: '3840x1620', orientation: 'landscape' });
    $('#devMask').classList.add('show');
  }
  window.saveDevModal = async () => {
    const body = {
      name: $('#dvName').value.trim() || '门店大屏',
      group: $('#dvGroup').value.trim() || '未分组',
      location: $('#dvLocation').value.trim(),
      fallbackPlaylistId: $('#dvFallback').value,
      manualOverrideMin: Number($('#dvOverride').value) || 0,
      ...readScreenFields('dv')
    };
    try {
      if (devModalCode) {
        await post('/api/device/update', { code: devModalCode, ...body });
        toast('设备设置已保存');
      } else {
        const code = ($('#dvCode').value || '').trim().toUpperCase();
        if (!code) return toast('请填写设备 APP 首页显示的设备码');
        await post('/api/device/register', { code, ...body });
        toast('设备已注册：' + code + '，等待 APP 连接后自动上线');
      }
      closeDevModal(); await load();
    } catch (e) { toast('保存失败：' + e.message); }
  };
  window.delDev = async code => {
    if (!confirm('确定删除设备 ' + code + '？删除后该设备 APP 将显示「等待后台注册」，需重新凭设备码注册。')) return;
    try { await post('/api/device/delete', { code }); toast('设备已删除：' + code); await load(); }
    catch (e) { toast('删除失败：' + e.message); }
  };
  window.toggleDevStatus = async code => {
    const d = db.devices.find(x => x.code === code);
    if (!d) return;
    const disable = d.status !== '停用';
    try {
      await post('/api/device/status', { code, disabled: disable });
      toast(disable ? '设备已停用：' + code : '设备已启用：' + code);
      await load();
    } catch (e) { toast('操作失败：' + e.message); }
  };
  $('#devMask').addEventListener('click', e => { if (e.target.id === 'devMask') closeDevModal(); });

  function assetExpired(a) {
    const n = Date.now();
    return !!(a.validUntil && n > Number(a.validUntil)) || !!(a.validFrom && n < Number(a.validFrom));
  }
  function renderAssets() {
    // 文件夹下拉
    const fsel = $('#assetFolder');
    if (fsel) {
      const folders = [...new Set(db.assets.map(a => a.folder || '默认'))].sort();
      const cur = fsel.value;
      fsel.innerHTML = '<option value="">全部文件夹</option>' + folders.map(f => `<option value="${f}">${f}</option>`).join('');
      if (folders.includes(cur)) fsel.value = cur;
    }
    const kw = ($('#assetSearch')?.value || '').trim().toLowerCase();
    const folder = $('#assetFolder')?.value || '';
    const st = $('#assetStatus')?.value || '';
    const list = db.assets.filter(a => {
      if (kw && !(a.name + ' ' + (a.tags || []).join(' ')).toLowerCase().includes(kw)) return false;
      if (folder && (a.folder || '默认') !== folder) return false;
      if (st === 'active' && assetExpired(a)) return false;
      if (st === 'expired' && !assetExpired(a)) return false;
      return true;
    });
    const stat = $('#assetStat'); if (stat) stat.textContent = '显示 ' + list.length + ' / ' + db.assets.length + ' 个素材';
    $('#assetGrid').innerHTML = list.map(a => {
      const cls = a.type === 'IMAGE' ? 'a' : a.type === 'VIDEO_LINK' ? 'b' : a.type === 'LIVE_SOURCE' ? 'b' : 'c';
      let thumb;
      if (a.type === 'IMAGE') thumb = `<img src="${a.uri}" onerror="this.style.display='none'"/>`;
      else if (a.type === 'TICKER') thumb = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:28px;opacity:.85">📢</div>';
      else if (a.type === 'WEATHER_CLOCK') thumb = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:28px;opacity:.85">🕐🌤️</div>';
      else if (a.type === 'LIVE_SOURCE') thumb = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:28px;opacity:.85">📡</div>';
      else if (a.type === 'WEB_PAGE') thumb = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:28px;opacity:.85">🌐</div>';
      else if (a.type === 'DATA_SOURCE') thumb = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:28px;opacity:.85">📊</div>';
      else thumb = '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:36px;opacity:.7">' + (a.type === 'VIDEO_LINK' ? '↗' : '▶') + '</div>';
      const sub = a.type === 'VIDEO_LINK' ? a.uri
        : a.type === 'TICKER' ? (a.uri || '').slice(0, 40)
        : a.type === 'WEATHER_CLOCK' ? ([a.widget?.city, a.widget?.weather, a.widget?.temp].filter(Boolean).join(' ') || '实时时钟')
        : a.type === 'LIVE_SOURCE' ? ((a.channels?.length || 0) + ' 个频道 · ' + (a.liveCfg?.autoRotate ? '自动轮播' : '手动选台'))
        : a.type === 'WEB_PAGE' ? (a.webCfg?.url || '')
        : a.type === 'DATA_SOURCE' ? ((a.dataCfg?.kind === 'json' ? 'JSON 看板' : '实时天气 ' + (a.dataCfg?.city || '')))
        : a.size;
      const expired = assetExpired(a);
      const meta = [a.folder && a.folder !== '默认' ? '📁' + a.folder : '', ...(a.tags || []).map(t => '#' + t), expired ? '⚠已过期' : ''].filter(Boolean).join(' ');
      return `<div class="asset" style="${expired ? 'opacity:.6' : ''}"><div class="thumb ${cls}"><span class="tag">${TYPE_CN[a.type] || a.type}</span>${thumb}</div><div class="body"><b title="${a.name}">${a.name}</b><small title="${sub}">${sub}</small>${meta ? `<small style="color:var(--accent)">${meta}</small>` : ''}</div><div class="ops"><button class="btn sm" onclick="editAsset('${a.id}')">修改</button><button class="btn sm danger" onclick="delAsset('${a.id}')">删除</button></div></div>`;
    }).join('') || '<div style="padding:30px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:10px;grid-column:1/-1">无匹配素材</div>';
  }
  window.renderAssets = renderAssets;
  // 图片上传前压缩：最长边 1920、JPEG 0.85，减小体积与传输
  function compressImage(dataUrl, maxSide) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, (maxSide || 1920) / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }
  window.uploadFile = async e => {
    const file = e.target.files[0]; if (!file) return;
    toast('正在上传 ' + file.name + ' …');
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const isVideoExt = /\.(mp4|m4v|webm|mov|ogv|mkv|avi)$/i.test(file.name);
        const type = (file.type.startsWith('video') || isVideoExt) ? 'VIDEO_FILE' : 'IMAGE';
        let data = reader.result;
        if (type === 'IMAGE') data = await compressImage(data, 1920);
        await post('/api/assets', { name: file.name, fileName: file.name, type, data, size: (file.size / 1024 / 1024).toFixed(1) + ' MB', duration: type === 'IMAGE' ? 8 : 0 });
        toast('上传完成'); await load();
      } catch (err) { toast('上传失败：' + err.message); }
    };
    reader.readAsDataURL(file); e.target.value = '';
  };
  window.addLink = () => openAssetEdit(null, 'VIDEO_LINK');

  /* ---------- 素材修改 / 删除 ---------- */
  // 素材扩展元数据（文件夹/标签/有效期）共用读取与回填
  const dtLocal = ts => { if (!ts) return ''; const d = new Date(Number(ts)); const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); };
  function readMeta(prefix) {
    const dtVal = id => { const v = $(id)?.value; return v ? new Date(v).getTime() : ''; };
    return {
      folder: $('#' + prefix + 'Folder')?.value.trim() || '',
      tags: ($('#' + prefix + 'Tags')?.value || '').split(/[,，]/).map(s => s.trim()).filter(Boolean),
      validFrom: dtVal('#' + prefix + 'From'),
      validUntil: dtVal('#' + prefix + 'Until')
    };
  }
  function fillMeta(a, prefix) {
    const set = (id, v) => { const el = $('#' + id); if (el) el.value = v || ''; };
    set(prefix + 'Folder', a?.folder || '');
    set(prefix + 'Tags', (a?.tags || []).join(','));
    set(prefix + 'From', dtLocal(a?.validFrom));
    set(prefix + 'Until', dtLocal(a?.validUntil));
  }
  function metaHtml(prefix) {
    return `<div style="display:grid;grid-template-columns:1fr 1.4fr;gap:12px;margin-top:6px">
      <div class="field"><label>文件夹</label><input id="${prefix}Folder" type="text" placeholder="默认"/></div>
      <div class="field"><label>标签（逗号分隔）</label><input id="${prefix}Tags" type="text" placeholder="例如：春季,主推"/></div>
    </div><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="field"><label>生效起始时间（可空）</label><input id="${prefix}From" type="datetime-local"/></div>
      <div class="field"><label>失效时间（可空，过期自动下线）</label><input id="${prefix}Until" type="datetime-local"/></div>
    </div>`;
  }
  window.metaHtml = metaHtml; window.fillMeta = fillMeta; window.readMeta = readMeta;
  // 给直播源/跑马灯/天气时钟弹窗统一挂载「文件夹/标签/有效期」区
  [['liveMask', 'lv'], ['tickerMask', 'tk'], ['widgetMask', 'wc']].forEach(([mask, prefix]) => {
    const body = document.querySelector('#' + mask + ' .modal-body');
    if (body) { const d = document.createElement('div'); d.id = prefix + 'MetaWrap'; d.innerHTML = metaHtml(prefix); body.appendChild(d); }
  });

  let assetEditId = null, assetEditFile = null;
  window.openAssetEdit = (id, newType) => {
    const a = id ? db.assets.find(x => x.id === id) : null;
    assetEditId = a ? a.id : null;
    assetEditFile = null;
    const isLink = a ? a.type === 'VIDEO_LINK' : newType === 'VIDEO_LINK';
    $('#aeTitle').textContent = a ? '修改素材' : '添加视频链接';
    $('#aeName').value = a ? a.name : '新的视频链接';
    $('#aeUrl').value = a ? a.uri : '';
    $('#aeDuration').value = a ? (a.duration ?? '') : 20;
    $('#aeFile').value = '';
    $('#aeUrlField').style.display = isLink ? '' : 'none';
    $('#aeFileField').style.display = a && (a.type === 'IMAGE' || a.type === 'VIDEO_FILE') ? '' : 'none';
    fillMeta(a, 'ae');
    $('#assetEditMask').classList.add('show');
  };
  window.closeAssetEdit = () => $('#assetEditMask').classList.remove('show');
  window.assetEditFile = null;
  window.saveAssetEdit = async () => {
    const name = $('#aeName').value.trim();
    if (!name) return toast('请输入素材名称');
    const body = { name, duration: $('#aeDuration').value, ...readMeta('ae') };
    if (assetEditId) {
      const a = db.assets.find(x => x.id === assetEditId);
      if (a?.type === 'VIDEO_LINK') body.data = $('#aeUrl').value.trim();
      if (assetEditFile) {
        const reader = new FileReader();
        reader.onload = async () => {
          try { body.data = reader.result; await put('/api/assets', { ...body, id: assetEditId }); closeAssetEdit(); toast('素材已更新'); await load(); }
          catch (e) { toast('保存失败：' + e.message); }
        };
        reader.readAsDataURL(assetEditFile);
        return;
      }
      try { await put('/api/assets', { ...body, id: assetEditId }); closeAssetEdit(); toast('素材已更新'); await load(); }
      catch (e) { toast('保存失败：' + e.message); }
    } else {
      const url = $('#aeUrl').value.trim();
      if (!url) return toast('请输入视频链接');
      try { await post('/api/assets', { name, type: 'VIDEO_LINK', data: url, duration: Number($('#aeDuration').value) || 20, size: '外链', ...readMeta('ae') }); closeAssetEdit(); toast('已添加视频链接'); await load(); }
      catch (e) { toast('添加失败：' + e.message); }
    }
  };
  window.editAsset = id => {
    const a = db.assets.find(x => x.id === id); if (!a) return;
    if (a.type === 'TICKER') openTicker(id);
    else if (a.type === 'WEATHER_CLOCK') openWidget(id);
    else if (a.type === 'LIVE_SOURCE') openLive(id);
    else openAssetEdit(id);
  };
  window.delAsset = async id => {
    const a = db.assets.find(x => x.id === id); if (!a) return;
    let refCount = 0;
    db.playlists.forEach(pl => {
      refCount += (pl.items || []).filter(i => i.assetId === id).length;
      (pl.layout?.windows || []).forEach(w => { refCount += (w.items || []).filter(i => i.assetId === id).length; });
    });
    const warn = refCount ? '\n\n有 ' + refCount + ' 处节目正在引用此素材，删除后会一并移除这些引用，记得重新保存节目。' : '';
    if (!confirm('确定删除素材「' + a.name + '」？' + warn)) return;
    try { const r = await api('/api/assets', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); toast('已删除素材' + (r.removedRefs ? '，并清理 ' + r.removedRefs + ' 处节目引用' : '')); await load(); }
    catch (e) { toast('删除失败：' + e.message); }
  };
  $('#assetEditMask').addEventListener('click', e => { if (e.target.id === 'assetEditMask') closeAssetEdit(); });

  /* ---------- 直播源（一组频道） ---------- */
  let editingLiveId = null;
  function liveRows() {
    return Array.from(document.querySelectorAll('#lvChannels .lv-row')).map(row => ({
      name: row.querySelector('.lv-cname').value.trim(),
      url: row.querySelector('.lv-curl').value.trim()
    })).filter(c => c.url);
  }
  function renderLiveRows(channels) {
    const box = $('#lvChannels');
    box.innerHTML = '';
    (channels || []).forEach(c => appendLiveRow(c.name, c.url));
    refreshLiveDefault();
  }
  function appendLiveRow(name, url) {
    const box = $('#lvChannels');
    const row = document.createElement('div');
    row.className = 'lv-row';
    row.style.cssText = 'display:grid;grid-template-columns:minmax(90px,1fr) minmax(160px,2.2fr) auto;gap:6px;align-items:center';
    row.innerHTML = '<input class="lv-cname" type="text" placeholder="频道名" value="' + (name || '').replace(/"/g, '&quot;') + '" style="padding:6px 8px"/>' +
      '<input class="lv-curl" type="text" placeholder="https://.../live.m3u8" value="' + (url || '').replace(/"/g, '&quot;') + '" style="padding:6px 8px;font-family:Consolas,monospace"/>' +
      '<button class="btn sm danger" type="button" onclick="this.parentNode.remove();refreshLiveDefault()">✕</button>';
    box.appendChild(row);
  }
  function refreshLiveDefault() {
    const ch = liveRows();
    const sel = $('#lvDefault'); const prev = sel.value;
    sel.innerHTML = ch.map((c, i) => '<option value="' + i + '">' + (i + 1) + '. ' + (c.name || '频道 ' + (i + 1)) + '</option>').join('') || '<option value="0">（暂无频道）</option>';
    if (ch.length && prev !== '' && Number(prev) < ch.length) sel.value = prev;
    $('#lvCount').textContent = ch.length;
  }
  window.addLiveRow = () => { appendLiveRow('', ''); refreshLiveDefault(); $('#lvChannels').lastElementChild?.querySelector('.lv-cname').focus(); };
  window.parseLiveBulk = () => {
    const txt = ($('#lvBulk').value || '').trim();
    if (!txt) return toast('请先粘贴 M3U 列表或「频道名,链接」');
    const parsed = [];
    let pendingName = '';
    txt.split(/\r?\n/).forEach(raw => {
      const line = raw.trim();
      if (!line || line.startsWith('#EXTM3U')) return;
      if (line.startsWith('#EXTINF')) {
        const m = line.match(/,([^,]*)$/);
        pendingName = m ? m[1].trim() : '';
        return;
      }
      if (/^#/.test(line)) return;
      // 支持「频道名,链接」或纯链接
      const c = line.match(/^([^,，\s]+)[,，]\s*(https?:\/\/\S+)$/);
      if (c) parsed.push({ name: c[1], url: c[2] });
      else if (/^https?:\/\/\S+/.test(line)) parsed.push({ name: pendingName || ('频道 ' + (parsed.length + 1)), url: line.split(/\s+/)[0] });
      pendingName = '';
    });
    if (!parsed.length) return toast('未解析出有效链接（需 http/https 开头）');
    parsed.forEach(c => appendLiveRow(c.name, c.url));
    refreshLiveDefault();
    $('#lvBulk').value = '';
    toast('已追加 ' + parsed.length + ' 个频道');
  };
  window.lvRotateToggle = () => { $('#lvRotate').disabled = $('#lvAuto').value !== 'true'; };
  window.openLive = id => {
    const a = id ? db.assets.find(x => x.id === id) : null;
    editingLiveId = a ? a.id : null;
    const cfg = a?.liveCfg || {};
    $('#lvTitle').textContent = a ? '修改直播源' : '添加直播源';
    $('#lvSaveBtn').textContent = a ? '保存修改' : '确认添加';
    $('#lvName').value = a ? a.name : '电视频道直播 ' + (db.assets.filter(x => x.type === 'LIVE_SOURCE').length + 1);
    $('#lvBulk').value = '';
    renderLiveRows(a?.channels || []);
    $('#lvDefault').value = String(cfg.defaultIndex || 0);
    $('#lvAuto').value = cfg.autoRotate ? 'true' : 'false';
    $('#lvRotate').value = cfg.rotateSec || 15;
    $('#lvShowBar').checked = cfg.showBar !== false;
    fillMeta(a, 'lv');
    lvRotateToggle();
    $('#liveMask').classList.add('show');
  };
  window.closeLive = () => $('#liveMask').classList.remove('show');
  window.saveLive = async () => {
    const name = $('#lvName').value.trim();
    if (!name) return toast('请输入素材名称');
    const channels = liveRows();
    if (!channels.length) return toast('请至少添加一个频道（可粘贴 M3U 列表）');
    const liveCfg = {
      defaultIndex: Number($('#lvDefault').value) || 0,
      autoRotate: $('#lvAuto').value === 'true',
      rotateSec: Number($('#lvRotate').value) || 15,
      showBar: $('#lvShowBar').checked
    };
    try {
      if (editingLiveId) {
        await put('/api/assets', { id: editingLiveId, name, channels, liveCfg, ...readMeta('lv') });
        toast('直播源已更新');
      } else {
        await post('/api/assets', { name, type: 'LIVE_SOURCE', channels, liveCfg, duration: 0, size: channels.length + ' 个频道', ...readMeta('lv') });
        toast('已添加直播源：' + channels.length + ' 个频道');
      }
      closeLive(); await load();
    } catch (e) { toast('保存失败：' + e.message); }
  };
  $('#liveMask').addEventListener('click', e => { if (e.target.id === 'liveMask') closeLive(); });

  /* ---------- 文字跑马灯 ---------- */
  const TICKER_BG = {
    dark: 'linear-gradient(120deg,#0b1220,#1e293b)',
    purple: 'linear-gradient(120deg,#1a0b2e,#6d28d9)',
    blue: 'linear-gradient(120deg,#0f2027,#1d4ed8)',
    green: 'linear-gradient(120deg,#052e2b,#0f766e)',
    none: 'transparent'
  };
  function tickerConfig() {
    const mode = $('#tkMode').value, dir = $('#tkDir').value;
    return {
      mode, dir: mode === 'vertical' ? 'up' : dir,
      speed: Number($('#tkSpeed').value) || 15,
      size: Number($('#tkSize').value) || 5,
      color: $('#tkColor').value || '#ffffff',
      bg: $('#tkBg').value || 'dark',
      bold: $('#tkBold').checked
    };
  }
  // 生成跑马灯 DOM（后台预览与大屏共用同一套结构约定）
  function tickerHTML(text, cfg) {
    const bg = TICKER_BG[cfg.bg] || TICKER_BG.dark;
    const fw = cfg.bold ? '800' : '400';
    const size = cfg.size + 'cqw';
    const esc = String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>');
    const dur = cfg.speed + 's';
    if (cfg.mode === 'static') {
      return `<div style="position:absolute;inset:0;background:${bg};display:flex;align-items:center;justify-content:center;text-align:center;padding:0 4%;color:${cfg.color};font-size:${size};font-weight:${fw}">${esc}</div>`;
    }
    if (cfg.mode === 'vertical') {
      const anim = 'tk-up ' + dur + ' linear infinite';
      return `<div style="position:absolute;inset:0;background:${bg};overflow:hidden"><div style="position:absolute;left:0;right:0;top:100%;text-align:center;color:${cfg.color};font-size:${size};font-weight:${fw};animation:${anim}">${esc}</div></div>`;
    }
    const rev = cfg.dir === 'right' ? ';animation-direction:reverse' : '';
    const anim = 'tk-scroll ' + dur + ' linear infinite' + rev;
    return `<div style="position:absolute;inset:0;background:${bg};overflow:hidden;display:flex;align-items:center"><div style="display:flex;white-space:nowrap;color:${cfg.color};font-size:${size};font-weight:${fw};animation:${anim}"><span style="padding-right:3em">${esc}</span><span style="padding-right:3em">${esc}</span></div></div>`;
  }
  window.tickerPreview = () => {
    const box = $('#tkPreview'); if (!box) return;
    const text = $('#tkText').value.trim() || '欢迎光临 · 文字跑马灯示例';
    box.innerHTML = tickerHTML(text, tickerConfig());
  };
  let editingTickerId = null;
  window.openTicker = id => {
    const a = id ? db.assets.find(x => x.id === id) : null;
    editingTickerId = a ? a.id : null;
    const cfg = a?.ticker || {};
    $('#tkTitle').textContent = a ? '修改文字跑马灯' : '添加文字跑马灯';
    $('#tkSaveBtn').textContent = a ? '保存修改' : '确认添加';
    $('#tkName').value = a ? a.name : '跑马灯 ' + (db.assets.filter(x => x.type === 'TICKER').length + 1);
    $('#tkText').value = a ? (a.uri || '') : '';
    $('#tkMode').value = cfg.mode || 'horizontal'; $('#tkDir').value = cfg.dir || 'left';
    $('#tkSpeed').value = String(cfg.speed || 15); $('#tkSize').value = String(cfg.size || 5);
    $('#tkColor').value = cfg.color || '#ffffff'; $('#tkBg').value = cfg.bg || 'purple';
    $('#tkBold').checked = cfg.bold !== false;
    fillMeta(a, 'tk');
    tickerPreview();
    $('#tickerMask').classList.add('show');
  };
  window.closeTicker = () => $('#tickerMask').classList.remove('show');
  window.saveTicker = async () => {
    const text = $('#tkText').value.trim();
    if (!text) return toast('请输入显示文字');
    const cfg = tickerConfig();
    try {
      const payload = {
        name: $('#tkName').value.trim() || text.slice(0, 20), type: 'TICKER',
        data: text, duration: cfg.speed, size: '文字跑马灯', ticker: cfg, ...readMeta('tk')
      };
      if (editingTickerId) await put('/api/assets', { ...payload, id: editingTickerId });
      else await post('/api/assets', payload);
      closeTicker(); toast(editingTickerId ? '跑马灯已更新' : '跑马灯已添加，记得加入节目并保存'); await load();
    } catch (e) { toast(e.message); }
  };
  $('#tickerMask').addEventListener('click', e => { if (e.target.id === 'tickerMask') closeTicker(); });

  /* ---------- 天气时钟 ---------- */
  // 天气时钟样式表（后台预览与大屏渲染共用同一套约定）
  const WIDGET_STYLES = {
    dark:   { bg: 'linear-gradient(120deg,#0b1220,#1e293b)' },
    purple: { bg: 'linear-gradient(120deg,#1a0b2e,#6d28d9)' },
    blue:   { bg: 'linear-gradient(120deg,#0f2027,#1d4ed8)' },
    green:  { bg: 'linear-gradient(120deg,#052e2b,#0f766e)' },
    sunset: { bg: 'linear-gradient(120deg,#4a1238,#b45309 55%,#f59e0b)' },
    aurora: { bg: 'linear-gradient(125deg,#0b1220,#065f46 40%,#6d28d9 80%,#0b1220)' },
    glass:  { bg: 'rgba(255,255,255,.12)', border: '1px solid rgba(255,255,255,.28)', blur: 'blur(18px)', radius: '24px', inset: '5%' },
    card:   { bg: 'rgba(15,23,42,.9)', border: '1px solid rgba(255,255,255,.16)', radius: '18px', inset: '5%', shadow: '0 18px 60px rgba(0,0,0,.45)' },
    neon:   { bg: '#0b1220', border: '2px solid #22d3ee', radius: '16px', inset: '5%', shadow: '0 0 32px rgba(34,211,238,.35),inset 0 0 24px rgba(34,211,238,.12)' },
    none:   { bg: 'transparent' }
  };
  function widgetBoxStyle(cfg) {
    const st = WIDGET_STYLES[cfg.bg] || WIDGET_STYLES.dark;
    const ins = st.inset ? 'left:' + st.inset + ';top:' + st.inset + ';right:' + st.inset + ';bottom:' + st.inset + ';' : 'inset:0;';
    const opacity = Math.min(1, Math.max(0.2, (Number(cfg.opacity) || 100) / 100));
    return 'position:absolute;' + ins + 'background:' + st.bg + ';' +
      (st.border ? 'border:' + st.border + ';' : '') +
      (st.radius ? 'border-radius:' + st.radius + ';' : '') +
      (st.shadow ? 'box-shadow:' + st.shadow + ';' : '') +
      (st.blur ? 'backdrop-filter:' + st.blur + ';-webkit-backdrop-filter:' + st.blur + ';' : '') +
      'opacity:' + opacity + ';container-type:inline-size;display:flex;align-items:center;justify-content:center;padding:0 5%';
  }
  function widgetConfig() {
    return {
      city: $('#wcCity').value.trim(), weather: $('#wcWeather').value.trim(), temp: $('#wcTemp').value.trim(),
      layout: $('#wcLayout').value, hour12: $('#wcHour12').value === 'true',
      size: Number($('#wcSize').value) || 8, color: $('#wcColor').value || '#ffffff',
      auto: $('#wcAuto').checked, showSeconds: $('#wcSec').checked, showDate: $('#wcDate').checked
    };
  }
  function widgetPreviewHTML(c, bg, opacity) {
    const pad = n => String(n).padStart(2, '0');
    const d = new Date();
    let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM';
    if (c.hour12) h = h % 12 || 12;
    const t = pad(h) + ':' + pad(d.getMinutes()) + (c.showSeconds ? ':' + pad(d.getSeconds()) : '') + (c.hour12 ? ' ' + ap : '');
    const date = c.showDate ? (d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '  ' + ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][d.getDay()]) : '';
    const wx = [c.city, c.weather, c.temp].filter(Boolean).join('  ');
    return '<div style="' + widgetBoxStyle({ bg, opacity }) + '"><div style="display:flex;flex-direction:' + (c.layout === 'v' ? 'column' : 'row') + ';align-items:center;justify-content:center;gap:' + (c.size * 0.6) + 'cqw;color:' + c.color + ';width:100%;text-align:' + (c.layout === 'v' ? 'center' : 'left') + '"><div style="font-size:' + c.size + 'cqw;font-weight:800;line-height:1.05">' + t + '<div style="font-size:28%;opacity:.72;margin-top:.4em;font-weight:500">' + date + '</div></div><div style="font-size:' + (c.size * 0.34) + 'cqw;opacity:.9">' + wx + '</div></div></div>';
  }
  window.widgetPreview = () => {
    const box = $('#wcPreview'); if (!box) return;
    const c = widgetConfig();
    // 素材库预览不代表条目最终背景，用棋盘底 + 默认深色示意，避免影响所有屏幕的误解
    box.innerHTML = widgetPreviewHTML(c, 'dark', 100);
  };
  let editingWidgetId = null;
  window.openWidget = id => {
    const a = id ? db.assets.find(x => x.id === id) : null;
    editingWidgetId = a ? a.id : null;
    const c = a?.widget || {};
    $('#wcTitle').textContent = a ? '修改天气时钟' : '添加天气时钟';
    $('#wcSaveBtn').textContent = a ? '保存修改' : '确认添加';
    $('#wcName').value = a ? a.name : '天气时钟 ' + (db.assets.filter(x => x.type === 'WEATHER_CLOCK').length + 1);
    $('#wcCity').value = c.city || ''; $('#wcWeather').value = c.weather || ''; $('#wcTemp').value = c.temp || '';
    $('#wcLayout').value = c.layout || 'h'; $('#wcHour12').value = String(!!c.hour12);
    $('#wcSize').value = String(c.size || 8); $('#wcColor').value = c.color || '#ffffff';
    $('#wcAuto').checked = !!c.auto; $('#wcSec').checked = c.showSeconds !== false; $('#wcDate').checked = c.showDate !== false;
    fillMeta(a, 'wc');
    widgetPreview(); $('#widgetMask').classList.add('show');
  };
  window.closeWidget = () => $('#widgetMask').classList.remove('show');
  window.saveWidget = async () => {
    const cfg = widgetConfig();
    const name = $('#wcName').value.trim() || '天气时钟';
    try {
      const payload = { name, type: 'WEATHER_CLOCK', data: [cfg.city, cfg.weather, cfg.temp].filter(Boolean).join(' · '), duration: 60, size: '天气时钟', widget: cfg, ...readMeta('wc') };
      if (editingWidgetId) await put('/api/assets', { ...payload, id: editingWidgetId });
      else await post('/api/assets', payload);
      closeWidget(); toast(editingWidgetId ? '天气时钟已更新' : '天气时钟已添加，加入节目后即可显示'); await load();
    } catch (e) { toast(e.message); }
  };
  setInterval(() => { if ($('#widgetMask').classList.contains('show')) widgetPreview(); }, 1000);
  $('#widgetMask').addEventListener('click', e => { if (e.target.id === 'widgetMask') closeWidget(); });

  /* ---------- 节目单条目级：天气时钟背景设置 ---------- */
  let ibScope = null; // { i, winId }
  function ibItem() {
    if (!ibScope) return null;
    const items = targetItems(ibScope.winId);
    return items ? items[ibScope.i] : null;
  }
  window.openItemBg = (i, winId) => {
    const items = targetItems(winId); const it = items && items[i]; if (!it) return;
    const a = db.assets.find(x => x.id === it.assetId);
    if (!a || a.type !== 'WEATHER_CLOCK') return;
    ibScope = { i, winId: winId || null };
    const def = a.widget || {};
    const ws = it.widgetStyle || {};
    $('#ibBg').value = ws.bg || '';
    const follow = ws.opacity === undefined;
    $('#ibFollowOpacity').checked = follow;
    $('#ibOpacity').value = ws.opacity ?? def.opacity ?? 100;
    $('#ibOpacityField').style.display = follow ? 'none' : '';
    itemBgPreview(); $('#itemBgMask').classList.add('show');
  };
  window.closeItemBg = () => { $('#itemBgMask').classList.remove('show'); ibScope = null; };
  window.itemBgPreview = () => {
    const it = ibItem(); if (!it) return;
    const a = db.assets.find(x => x.id === it.assetId); if (!a) return;
    $('#ibOpacityField').style.display = $('#ibFollowOpacity').checked ? 'none' : '';
    $('#ibOpacityVal').textContent = ($('#ibOpacity').value || 100) + '%';
    const bg = $('#ibBg').value || (a.widget?.bg || 'dark');
    const opacity = $('#ibFollowOpacity').checked ? (a.widget?.opacity ?? 100) : Number($('#ibOpacity').value);
    $('#ibPreview').innerHTML = widgetPreviewHTML(a.widget || {}, bg, opacity);
  };
  window.saveItemBg = () => {
    const it = ibItem(); if (!it) return;
    const winId = ibScope.winId;
    const bg = $('#ibBg').value;
    const style = {};
    if (bg) style.bg = bg;
    if (!$('#ibFollowOpacity').checked) style.opacity = Number($('#ibOpacity').value) || 100;
    if (Object.keys(style).length) it.widgetStyle = style; else delete it.widgetStyle;
    editing = true; closeItemBg();
    if (winId) { renderCanvas(); renderWindowList(); } else renderTimeline();
    toast('天气时钟背景已更新，记得点「保存节目」');
  };
  $('#itemBgMask').addEventListener('click', e => { if (e.target.id === 'itemBgMask') closeItemBg(); });

  function renderPlaylistSelect() {
    const sel = $('#pushPlaylist'); const cur = sel.value;
    sel.innerHTML = db.playlists.map(p => `<option value="${p.id}">${p.name} v${p.version}</option>`).join('');
    if (cur && db.playlists.some(p => p.id === cur)) sel.value = cur;
    renderUrgentSelects();
    renderTargetChips();
  }
  function renderUrgentSelects() {
    const aSel = $('#urgentAsset'), pSel = $('#urgentPlaylist');
    if (aSel) {
      const cur = aSel.value;
      aSel.innerHTML = db.assets.map(a => `<option value="${a.id}">${a.name}（${TYPE_CN[a.type] || a.type}）</option>`).join('');
      if (cur && db.assets.some(a => a.id === cur)) aSel.value = cur;
    }
    if (pSel) {
      const cur = pSel.value;
      pSel.innerHTML = db.playlists.map(p => `<option value="${p.id}">${p.name} v${p.version}</option>`).join('');
      if (cur && db.playlists.some(p => p.id === cur)) pSel.value = cur;
    }
  }
  function renderTargetChips() {
    const box = $('#targetChips'); if (!box) return;
    box.innerHTML = db.devices.map(d => `<button class="chip ${selected.has(d.code) ? 'on' : ''}" data-code="${d.code}" title="${d.name} · ${d.group || '未分组'}">${d.code}</button>`).join('');
    box.querySelectorAll('.chip').forEach(c => c.onclick = () => {
      const code = c.dataset.code; selected.has(code) ? selected.delete(code) : selected.add(code);
      c.classList.toggle('on', selected.has(code)); renderDevices(); renderGroupChips();
    });
  }
  function renderGroupChips() {
    const box = $('#groupChips'); if (!box) return;
    box.innerHTML = allGroups().map(g => {
      const codes = db.devices.filter(d => (d.group || '未分组') === g).map(d => d.code);
      const allOn = codes.length && codes.every(c => selected.has(c));
      return `<button class="chip ${allOn ? 'on' : ''}" data-group="${g}">${g} (${codes.length})</button>`;
    }).join('');
    box.querySelectorAll('.chip').forEach(c => c.onclick = () => {
      const g = c.dataset.group;
      const codes = db.devices.filter(d => (d.group || '未分组') === g).map(d => d.code);
      const allOn = codes.every(code => selected.has(code));
      codes.forEach(code => allOn ? selected.delete(code) : selected.add(code));
      renderDevices(); renderTargetChips(); renderGroupChips();
    });
  }
  function activePl() { return db.playlists.find(p => p.id === activePlaylistId) || db.playlists[0]; }
  function options(list, cur) {
    return list.map(o => `<option value="${o.v}" ${String(cur) === String(o.v) ? 'selected' : ''}>${o.t}</option>`).join('');
  }
  const DURATIONS = [{ v: 0, t: '关闭（不自动轮播）' }, ...[5, 8, 10, 15, 20, 30, 45, 60].map(v => ({ v, t: v + ' 秒' }))];
  const TRANSITIONS = [{ v: 'fade', t: '淡入淡出' }, { v: 'slide', t: '滑动' }, { v: 'none', t: '直接切换' }];
  const FITS = [{ v: 'cover', t: '铺满裁切（默认）' }, { v: 'contain', t: '完整显示（留边）' }, { v: 'stretch', t: '拉伸变形' }];
  const RATIOS = [{ v: 'auto', t: '自动' }, { v: '19:9', t: '19:9 超宽' }, { v: '16:9', t: '16:9 宽屏' }, { v: '4:3', t: '4:3' }, { v: '1:1', t: '1:1 方形' }, { v: '9:16', t: '9:16 竖屏' }];
  const TYPE_CN = { IMAGE: '图片', VIDEO_FILE: '视频', VIDEO_LINK: '视频链接', LIVE_SOURCE: '直播源', TEXT: '文字', TICKER: '跑马灯', WEATHER_CLOCK: '天气时钟', WEB_PAGE: '网页', DATA_SOURCE: '数据源' };

  // 固定布局模板：每个格子 [x, y, w, h] 单位百分比
  const TEMPLATES = [
    { id: '2h', name: '左右等分', cells: [[0,0,50,100],[50,0,50,100]] },
    { id: '2h-21', name: '左大右小', cells: [[0,0,66.67,100],[66.67,0,33.33,100]] },
    { id: '2v', name: '上下等分', cells: [[0,0,100,50],[0,50,100,50]] },
    { id: '3h', name: '三栏等分', cells: [[0,0,33.33,100],[33.33,0,33.33,100],[66.67,0,33.33,100]] },
    { id: '3a', name: '左大右二', cells: [[0,0,60,100],[60,0,40,50],[60,50,40,50]] },
    { id: '3b', name: '上一下二', cells: [[0,0,100,50],[0,50,50,50],[50,50,50,50]] },
    { id: '4grid', name: '四宫格', cells: [[0,0,50,50],[50,0,50,50],[0,50,50,50],[50,50,50,50]] },
    { id: '1big2', name: '主屏+底两条', cells: [[0,0,100,65],[0,65,50,35],[50,65,50,35]] },
    { id: 'custom', name: '自定义', cells: [[0,0,50,100],[50,0,50,100]] }
  ];
  function allTemplates() {
    const mine = (db.templates || []).map(t => ({ id: 'my:' + t.id, rawId: t.id, name: t.name, cells: t.cells, mine: true }));
    return [...TEMPLATES, ...mine];
  }
  function makeWindows(tplId) {
    const tpl = allTemplates().find(t => t.id === tplId) || TEMPLATES[0];
    return tpl.cells.map((c, i) => ({ id: 'w' + (i + 1), x: c[0], y: c[1], w: c[2], h: c[3], items: [] }));
  }
  function ensureLayout(pl) {
    if (!pl.layout || pl.layout.mode !== 'multi') pl.layout = { mode: 'single', template: '', windows: [] };
    if (!Array.isArray(pl.layout.windows)) pl.layout.windows = [];
    return pl.layout;
  }
  function mediaCount(pl) {
    if (pl.layout?.mode === 'multi') return (pl.layout.windows || []).reduce((n, w) => n + (w.items?.length || 0), 0);
    return (pl.items || []).length;
  }

  function renderPlaylistList() {
    const box = $('#plList'); if (!box) return;
    box.innerHTML = db.playlists.map(p => `<div class="pl-item ${p.id === activePlaylistId ? 'on' : ''}" onclick="selectPlaylist('${p.id}')">
      <div><b>${p.name}</b><small>v${p.version} · ${screenLabel(p)} · ${p.layout?.mode === 'multi' ? (p.layout.windows?.length || 0) + '窗口 · ' : ''}${mediaCount(p)} 个媒体</small></div>
      <button onclick="event.stopPropagation();delPlaylist('${p.id}')" title="删除节目">✕</button></div>`).join('');
  }
  window.selectPlaylist = id => {
    if (editing && !confirm('当前修改尚未保存，切换节目会丢失修改，继续？')) return;
    activePlaylistId = id; editing = false; renderPlaylistList(); renderPlaylistEditor();
  };
  let plModalEdit = false;
  window.closePlModal = () => $('#plMask').classList.remove('show');
  window.newPlaylist = () => openPlModal(false);
  window.editPlScreen = () => openPlModal(true);
  function openPlModal(isEdit) {
    plModalEdit = !!isEdit;
    const pl = activePl();
    $('#plMaskTitle').textContent = isEdit ? '修改节目画面设置' : '新建节目';
    $('#plSaveBtn').textContent = isEdit ? '保存' : '创建节目';
    $('#plNewNameField').style.display = isEdit ? 'none' : '';
    if (!isEdit) $('#plNewName').value = '新节目 ' + (db.playlists.length + 1);
    const selDev = db.devices.find(d => selected.has(d.code)) || db.devices[0];
    const src = isEdit ? pl : (selDev || { screenRatio: '19:9', resolution: '3840x1620', orientation: 'landscape' });
    setScreenFields('pl', src);
    $('#plMask').classList.add('show');
  }
  window.savePlModal = async () => {
    const screen = readScreenFields('pl');
    if (plModalEdit) {
      const pl = activePl(); if (!pl) return;
      Object.assign(pl, screen);
      editing = true;
      closePlModal(); renderPlaylistEditor(); renderPlaylistList();
      toast('画面设置已修改，点「保存节目」生效');
      return;
    }
    const name = $('#plNewName').value.trim() || ('新节目 ' + (db.playlists.length + 1));
    try {
      const r = await post('/api/playlists', { name, items: [], ...screen });
      closePlModal(); activePlaylistId = r.playlist.id; editing = false; toast('已创建节目：' + name); await load();
    } catch (e) { toast(e.message); }
  };
  $('#plMask').addEventListener('click', e => { if (e.target.id === 'plMask') closePlModal(); });
  window.delPlaylist = async id => {
    if (!confirm('确定删除这个节目？已推送到设备的版本不受影响。')) return;
    try { await api('/api/playlists', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }); toast('节目已删除'); await load(); }
    catch (e) { toast(e.message); }
  };

  function renderPlaylistEditor() {
    const pl = activePl(); if (!pl) return;
    const layout = ensureLayout(pl);
    $('#plName').value = pl.name;
    $('#plScreenText').textContent = screenLabel(pl);
    renderBgInfo();
    const multi = layout.mode === 'multi';
    $('#modeSingle').classList.toggle('on', !multi);
    $('#modeMulti').classList.toggle('on', multi);
    $('#singleEditor').style.display = multi ? 'none' : '';
    $('#multiEditor').style.display = multi ? '' : 'none';
    if (multi) { renderTemplates(); renderCanvas(); renderWindowList(); }
    else renderTimeline();
  }
  window.setMode = mode => {
    const pl = activePl(); if (!pl) return;
    const layout = ensureLayout(pl);
    if (mode === layout.mode) return;
    if (mode === 'multi') {
      const oldItems = (pl.items || []).slice();
      layout.mode = 'multi'; layout.template = '2h'; layout.windows = makeWindows('2h');
      if (oldItems.length && !layout.windows[0].items.length) layout.windows[0].items = oldItems;
    } else {
      if (!(pl.items || []).length && layout.windows?.[0]?.items?.length) pl.items = layout.windows[0].items.slice();
      layout.mode = 'single'; layout.template = ''; layout.windows = [];
    }
    editing = true; renderPlaylistEditor(); renderPlaylistList();
  };
  window.applyTemplate = tplId => {
    const pl = activePl(); const layout = ensureLayout(pl);
    const oldItems = (layout.windows || []).map(w => w.items || []);
    layout.template = tplId;
    layout.windows = makeWindows(tplId);
    layout.windows.forEach((w, i) => { if (oldItems[i]) w.items = oldItems[i]; });
    editing = true; renderTemplates(); renderCanvas(); renderWindowList(); renderPlaylistList();
  };
  function renderTemplates() {
    const layout = ensureLayout(activePl());
    $('#tplGrid').innerHTML = allTemplates().map(t => {
      const cells = t.cells.map(c => `<i style="left:${c[0]}%;top:${c[1]}%;width:${c[2]}%;height:${c[3]}%"></i>`).join('');
      const del = t.mine ? `<button class="tpl-del" title="删除模板" onclick="event.stopPropagation();delMyTemplate('${t.rawId}')">✕</button>` : '';
      return `<div class="tpl-card ${t.mine ? 'mine' : ''} ${layout.template === t.id ? 'on' : ''}" onclick="applyTemplate('${t.id}')">${del}<div class="tpl-preview">${cells}</div><b>${t.name}</b><small>${t.cells.length} 窗口${t.mine ? ' · 我的' : ''}</small></div>`;
    }).join('');
  }
  window.saveMyTemplate = async () => {
    const layout = ensureLayout(activePl());
    if (!layout.windows?.length) return toast('当前没有窗口布局');
    const name = prompt('给这个布局起个名字（常用模板）', '我的布局 ' + ((db.templates || []).length + 1));
    if (!name) return;
    const cells = layout.windows.map(w => [w.x, w.y, w.w, w.h]);
    try {
      const r = await post('/api/templates', { name, cells });
      layout.template = 'my:' + r.template.id;
      editing = true; toast('已保存常用模板：' + name);
      await load(); renderTemplates();
    } catch (e) { toast(e.message); }
  };
  window.delMyTemplate = async rawId => {
    if (!confirm('确定删除这个常用模板？已保存的节目不受影响。')) return;
    try {
      await api('/api/templates', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: rawId }) });
      const layout = ensureLayout(activePl());
      if (layout.template === 'my:' + rawId) layout.template = 'custom';
      toast('模板已删除'); await load(); renderTemplates();
    } catch (e) { toast(e.message); }
  };
  // 窗口几何：防重叠 + 比例显示
  function overlapArea(a, b) {
    const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return ox * oy;
  }
  function totalOverlap(cand, wins, selfId) {
    return wins.reduce((s, o) => o.id === selfId ? s : s + overlapArea(cand, o), 0);
  }
  // 沿 key 轴从目标值向原值方向逐步退回，找「重叠不超过基准 baseOv」的最近位置（贴边停住，不跳远处空位）
  // baseOv 为起点的重叠面积：正常无重叠时=0；若起点本就有重叠，允许往减少重叠方向调整，不会锁死
  function clampAxisNoOverlap(cand, wins, selfId, key, origVal, baseOv) {
    const base = baseOv || 0;
    const limits = { x: [0, 100 - cand.w], y: [0, 100 - cand.h], w: [5, 100 - cand.x], h: [5, 100 - cand.y] };
    const [lo, hi] = limits[key];
    const lIdx = Math.round(lo * 10), hIdx = Math.round(hi * 10);
    const clampIdx = v => Math.min(hIdx, Math.max(lIdx, Math.round(v * 10)));
    const tIdx = clampIdx(cand[key]);
    const test = i => totalOverlap({ ...cand, [key]: i / 10 }, wins, selfId) <= base + 0.01;
    if (test(tIdx)) return { ...cand, [key]: tIdx / 10 };
    const dir = clampIdx(origVal) <= tIdx ? -1 : 1;
    for (let i = tIdx + dir; i >= lIdx && i <= hIdx; i += dir) if (test(i)) return { ...cand, [key]: i / 10 };
    for (let i = tIdx - dir; i >= lIdx && i <= hIdx; i -= dir) if (test(i)) return { ...cand, [key]: i / 10 };
    return null;
  }
  // 保持左上角与宽高比，等比缩小窗口直到重叠不超过基准
  function shrinkNoOverlap(cand, wins, selfId, baseOv) {
    const base = baseOv || 0;
    for (let s = 1; s >= 0.1; s -= 0.02) {
      const t = { ...cand, w: Math.round(cand.w * s * 10) / 10, h: Math.round(cand.h * s * 10) / 10 };
      if (t.w >= 5 && t.h >= 5 && totalOverlap(t, wins, selfId) <= base + 0.01) return t;
    }
    return null;
  }
  // 解析手动输入的比例：支持 "16:9" / "1.78:1" / 纯小数 "1.78"
  function parseRatioInput(str) {
    const s = String(str || '').trim();
    const m = s.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
    if (m && +m[2] > 0) return +m[1] / +m[2];
    const n = Number(s);
    return (s && !isNaN(n) && n > 0) ? n : null;
  }
  function winAspect(w, h) {
    const base = screenRatioNum(activePl());
    const r = ((w / 100) * base) / (h / 100);
    const presets = [[21, 9], [19, 9], [16, 9], [16, 10], [3, 2], [4, 3], [1, 1], [3, 4], [2, 3], [9, 16]];
    for (const [a, b] of presets) if (Math.abs(r - a / b) < 0.06) return a + ':' + b;
    return r.toFixed(2) + ':1';
  }
  // 边框 CSS（纯色 / 渐变），画布预览与大屏渲染共用同一约定
  function borderCss(b) {
    if (!b || !b.on) return '';
    const w = Math.min(20, Math.max(1, Number(b.width) || 4));
    if (b.type === 'gradient') {
      const angle = Number(b.angle) || 135;
      return 'border:' + w + 'px solid transparent;border-image:linear-gradient(' + angle + 'deg,' + (b.color || '#3b82f6') + ',' + (b.color2 || '#8b5cf6') + ') 1';
    }
    return 'border:' + w + 'px solid ' + (b.color || '#3b82f6');
  }
  function renderCanvas() {
    const layout = ensureLayout(activePl());
    const canvas = $('#screenCanvas');
    canvas.style.aspectRatio = String(screenRatioNum(activePl()));
    canvas.innerHTML = layout.windows.map((w, i) => `<div class="canvas-win ${selectedWin === w.id ? 'sel' : ''} ${totalOverlap(w, layout.windows, w.id) > 0.01 ? 'colliding' : ''}" data-wid="${w.id}" style="left:${w.x}%;top:${w.y}%;width:${w.w}%;height:${w.h}%">
      <span class="bd-frame" style="${borderCss(w.border)}"></span>
      <span class="wlabel" id="cl_${w.id}">窗口 ${i + 1} · ${(w.items || []).length} 媒体 · ${winAspect(w.w, w.h)}</span><span class="wresize"></span></div>`).join('');
    bindCanvasDrag();
  }
  let selectedWin = null;
  function bindCanvasDrag() {
    const canvas = $('#screenCanvas');
    canvas.querySelectorAll('.canvas-win').forEach(el => {
      el.onmousedown = e => {
        const wid = el.dataset.wid;
        selectedWin = wid;
        canvas.querySelectorAll('.canvas-win').forEach(x => x.classList.toggle('sel', x.dataset.wid === wid));
        const wins = ensureLayout(activePl()).windows;
        const w = wins.find(x => x.id === wid);
        const isResize = e.target.classList.contains('wresize');
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX, sy = e.clientY;
        const orig = { x: w.x, y: w.y, w: w.w, h: w.h };
        const baseOv = totalOverlap(orig, wins, wid); // 起点重叠基准：只允许「不增加重叠」的调整
        let preview = { ...orig };
        let lastFree = { ...orig }; // 拖拽途中最后一个无重叠位置（仅移动使用）
        const paint = (g, colliding) => {
          el.style.left = g.x + '%'; el.style.top = g.y + '%';
          el.style.width = g.w + '%'; el.style.height = g.h + '%';
          el.classList.toggle('colliding', !!colliding);
          const idx = wins.indexOf(w);
          const lbl = document.getElementById('cl_' + w.id);
          if (lbl) lbl.textContent = '窗口 ' + (idx + 1) + ' · ' + (w.items || []).length + ' 媒体 · ' + winAspect(g.w, g.h);
          const ri = document.getElementById('ri_' + w.id);
          if (ri) ri.value = winAspect(g.w, g.h);
          const ra = document.getElementById('ra_' + w.id);
          if (ra) ra.textContent = '占屏 ' + (g.w * g.h / 100).toFixed(1) + '%';
        };
        const move = ev => {
          const dx = (ev.clientX - sx) / rect.width * 100;
          const dy = (ev.clientY - sy) / rect.height * 100;
          if (isResize) {
            // 缩放逐轴贴边、两轴解耦：先定宽（高度用原值参照），再定高（宽度用已定宽度参照）
            // 缩小永远自由，某一方向碰壁只限制该方向，绝不整帧弹回原尺寸/比例
            const nw = Math.min(100 - orig.x, Math.max(5, Math.round((orig.w + dx) * 10) / 10));
            const nh = Math.min(100 - orig.y, Math.max(5, Math.round((orig.h + dy) * 10) / 10));
            const cw = clampAxisNoOverlap({ ...orig, w: nw, h: orig.h }, wins, wid, 'w', orig.w, baseOv);
            const wFinal = cw ? cw.w : orig.w;
            const ch = clampAxisNoOverlap({ ...orig, w: wFinal, h: nh }, wins, wid, 'h', orig.h, baseOv);
            preview = { x: orig.x, y: orig.y, w: wFinal, h: ch ? ch.h : orig.h };
          } else {
            const nx = Math.min(100 - orig.w, Math.max(0, Math.round((orig.x + dx) * 10) / 10));
            const ny = Math.min(100 - orig.h, Math.max(0, Math.round((orig.y + dy) * 10) / 10));
            preview = { x: nx, y: ny, w: orig.w, h: orig.h };
          }
          const hit = totalOverlap(preview, wins, wid) > baseOv + 0.01;
          if (!hit) lastFree = { ...preview };
          paint(preview, hit);
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          // 缩放已在 move 中逐轴贴边防重叠，直接用落点；移动若重叠则停在途中最后一个无重叠位置
          const final = isResize ? preview : (totalOverlap(preview, wins, wid) > baseOv + 0.01 ? lastFree : preview);
          if (!isResize && final !== preview) toast('与其他窗口重叠，已停在无重叠位置');
          Object.assign(w, final);
          ensureLayout(activePl()).template = 'custom';
          paint(w, false);
          syncGeomInputs(w);
          editing = true;
          renderTemplates(); renderWindowList();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
        e.preventDefault();
      };
    });
  }
  function syncGeomInputs(w) {
    ['x', 'y', 'w', 'h'].forEach(k => { const inp = document.getElementById('gi_' + w.id + '_' + k); if (inp) inp.value = w[k]; });
    const ri = document.getElementById('ri_' + w.id); if (ri) ri.value = winAspect(w.w, w.h);
    const ra = document.getElementById('ra_' + w.id); if (ra) ra.textContent = '占屏 ' + (w.w * w.h / 100).toFixed(1) + '%';
  }
  window.setWinGeom = (wid, key, val) => {
    const layout = ensureLayout(activePl());
    const w = layout.windows.find(x => x.id === wid); if (!w) return;
    const n = Number(val); if (isNaN(n) || val === '') return;
    const cand = { ...w };
    if (key === 'x') cand.x = Math.min(100 - w.w, Math.max(0, n));
    else if (key === 'y') cand.y = Math.min(100 - w.h, Math.max(0, n));
    else if (key === 'w') cand.w = Math.min(100 - w.x, Math.max(5, n));
    else if (key === 'h') cand.h = Math.min(100 - w.y, Math.max(5, n));
    // 不重叠：命中则沿该轴贴边停住，不跳远处空位（以起点重叠为基准，缩小/减少重叠永远允许）
    const baseOv = totalOverlap(w, layout.windows, wid);
    const final = clampAxisNoOverlap(cand, layout.windows, wid, key, w[key], baseOv);
    if (!final) { toast('该方向没有足够空间，已保持原值'); renderCanvas(); renderTemplates(); renderWindowList(); return; }
    Object.assign(w, final);
    layout.template = 'custom'; editing = true;
    renderCanvas(); renderTemplates(); renderWindowList();
  };
  // 手动输入窗口比例 a:b，保持左上角与面积，按目标比例换算宽高，不吸附、不弹回
  window.setWinRatio = (wid, val) => {
    const layout = ensureLayout(activePl());
    const w = layout.windows.find(x => x.id === wid); if (!w) return;
    const R = parseRatioInput(val);
    if (!R) { syncGeomInputs(w); return toast('比例格式请输入如 16:9 或 1.78'); }
    const base = screenRatioNum(activePl());   // 画布宽/高
    const k = R / base;                        // 目标 w% / h%
    const area = w.w * w.h;
    // 保持面积求 w、h，再夹紧到画布内并保持比例
    let nw = Math.sqrt(area * k), nh = Math.sqrt(area / k);
    const maxW = 100 - w.x, maxH = 100 - w.y;
    if (nw > maxW) nw = maxW;
    nh = nw / k;
    if (nh > maxH) { nh = maxH; nw = nh * k; }
    nw = Math.min(maxW, Math.max(5, Math.round(nw * 10) / 10));
    nh = Math.min(maxH, Math.max(5, Math.round(nh * 10) / 10));
    const cand = { ...w, w: nw, h: nh };
    // 不重叠：命中则等比缩小到刚好不重叠（以起点重叠为基准）
    const baseOv = totalOverlap(w, layout.windows, wid);
    const final = totalOverlap(cand, layout.windows, wid) > baseOv + 0.01
      ? shrinkNoOverlap(cand, layout.windows, wid, baseOv) : cand;
    if (!final) { toast('空间不足，无法在不重叠前提下应用该比例'); renderCanvas(); renderTemplates(); renderWindowList(); return; }
    w.w = final.w; w.h = final.h;
    layout.template = 'custom'; editing = true;
    renderCanvas(); renderTemplates(); renderWindowList();
  };
  window.addWindow = () => {
    const layout = ensureLayout(activePl());
    const id = 'w' + Date.now();
    const tries = [
      { x: 0, y: 0, w: 50, h: 50 }, { x: 50, y: 0, w: 50, h: 50 },
      { x: 0, y: 50, w: 50, h: 50 }, { x: 50, y: 50, w: 50, h: 50 },
      { x: 0, y: 0, w: 33, h: 50 }, { x: 33, y: 0, w: 34, h: 50 },
      { x: 67, y: 0, w: 33, h: 50 }, { x: 0, y: 50, w: 33, h: 50 },
      { x: 33, y: 50, w: 34, h: 50 }, { x: 67, y: 50, w: 33, h: 50 },
      { x: 20, y: 20, w: 30, h: 30 }, { x: 60, y: 20, w: 30, h: 30 },
      { x: 20, y: 60, w: 30, h: 30 }, { x: 60, y: 60, w: 30, h: 30 }
    ];
    const slot = tries.find(t => totalOverlap(t, layout.windows, id) < 0.01)
      || { x: 0, y: 0, w: 25, h: 25 };
    layout.windows.push({ id, x: slot.x, y: slot.y, w: slot.w, h: slot.h, items: [] });
    layout.template = 'custom'; selectedWin = id; editing = true;
    renderTemplates(); renderCanvas(); renderWindowList(); renderPlaylistList();
  };
  window.delWindow = wid => {
    const layout = ensureLayout(activePl());
    if (layout.windows.length <= 1) return toast('至少保留一个窗口');
    layout.windows = layout.windows.filter(w => w.id !== wid);
    layout.template = 'custom'; editing = true;
    renderTemplates(); renderCanvas(); renderWindowList(); renderPlaylistList();
  };
  function renderWindowList() {
    const layout = ensureLayout(activePl());
    $('#windowList').innerHTML = layout.windows.map((w, wi) => {
      return `<div class="win-card"><div class="win-card-head"><b>窗口 ${wi + 1}</b>
        <span style="color:var(--muted);font-size:11px">${(w.items || []).length} 个媒体</span>
        <span style="flex:1"></span><button class="btn sm" onclick="openBorder('${w.id}')">${w.border?.on ? '● 边框' : '边框设置'}</button>
        <button class="btn sm" onclick="addItem('${w.id}')">+ 添加素材</button>
        <button class="btn sm danger" onclick="delWindow('${w.id}')">删除窗口</button></div>
        <div class="win-geom">
          <label>左 <input id="gi_${w.id}_x" type="number" min="0" max="100" step="0.5" value="${w.x}" onchange="setWinGeom('${w.id}','x',this.value)"/>%</label>
          <label>上 <input id="gi_${w.id}_y" type="number" min="0" max="100" step="0.5" value="${w.y}" onchange="setWinGeom('${w.id}','y',this.value)"/>%</label>
          <label>宽 <input id="gi_${w.id}_w" type="number" min="5" max="100" step="0.5" value="${w.w}" onchange="setWinGeom('${w.id}','w',this.value)"/>%</label>
          <label>高 <input id="gi_${w.id}_h" type="number" min="5" max="100" step="0.5" value="${w.h}" onchange="setWinGeom('${w.id}','h',this.value)"/>%</label>
          <label class="ratio-edit">比例 <input id="ri_${w.id}" type="text" value="${winAspect(w.w, w.h)}" onchange="setWinRatio('${w.id}',this.value)" title="输入如 16:9、4:3、1:1，回车生效"/> <span class="ratio-area" id="ra_${w.id}">占屏 ${(w.w * w.h / 100).toFixed(1)}%</span></label>
          <span>（直接输入数值或在上方预览拖动，比例可手动输入）</span></div>
        <div class="win-items"><div class="tl-head"><span>序号</span><span>媒体</span><span>停留时长</span><span>切换效果</span><span>填充方式</span><span>画面比例</span><span>静音</span><span>背景</span><span>操作</span></div>
        ${renderItemRows(w.items || [], { winId: w.id })}</div></div>`;
    }).join('');
  }
  function renderItemRows(items, scope) {
    return items.map((it, i) => {
      const a = db.assets.find(x => x.id === it.assetId);
      const kind = TYPE_CN[a?.type] || '媒体';
      return `<div class="tl-item"><div class="no">${i + 1}</div>
        <div><b title="${a?.name || ''}">${a?.name || '素材已删除'}</b><small style="color:var(--muted);font-size:10px">${kind}</small></div>
        <select onchange="setItem(${i},'duration',this.value,'${scope.winId || ''}')">${options(DURATIONS, it.duration === 0 ? 0 : (it.duration || 8))}</select>
        <select onchange="setItem(${i},'transition',this.value,'${scope.winId || ''}')">${options(TRANSITIONS, it.transition || 'fade')}</select>
        <select onchange="setItem(${i},'fit',this.value,'${scope.winId || ''}')">${options(FITS, it.fit || 'cover')}</select>
        <select onchange="setItem(${i},'ratio',this.value,'${scope.winId || ''}')">${options(RATIOS, it.ratio || 'auto')}</select>
        <label style="font-size:11px"><input type="checkbox" ${it.mute !== false ? 'checked' : ''} onchange="setItem(${i},'mute',this.checked,'${scope.winId || ''}')"/> 静音</label>
        ${a?.type === 'WEATHER_CLOCK'
          ? `<button class="btn sm" onclick="openItemBg(${i},'${scope.winId || ''}')">${it.widgetStyle?.bg ? '● 背景' : '背景设置'}</button>`
          : `<label style="font-size:11px"><input type="checkbox" ${it.bgBlur !== false ? 'checked' : ''} onchange="setItem(${i},'bgBlur',this.checked,'${scope.winId || ''}')"/> 模糊</label>`}
        <button class="btn sm danger" onclick="delItem(${i},'${scope.winId || ''}')">删除</button></div>`;
    }).join('') || '<div style="padding:14px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:8px">该区域还没有媒体，点「添加素材」</div>';
  }
  function renderTimeline() {
    const pl = activePl(); if (!pl) return;
    $('#plName').value = pl.name;
    $('#timeline').innerHTML = renderItemRows(pl.items || [], {});
  }
  function targetItems(winId) {
    const pl = activePl();
    if (!winId) return pl.items;
    const w = ensureLayout(pl).windows.find(x => x.id === winId);
    return w ? w.items : null;
  }
  window.setItem = (i, key, val, winId) => {
    const items = targetItems(winId); if (!items || !items[i]) return;
    items[i][key] = key === 'duration' ? Number(val) : val;
    editing = true;
  };
  window.delItem = (i, winId) => {
    const items = targetItems(winId); if (!items) return;
    items.splice(i, 1); editing = true;
    if (winId) { renderCanvas(); renderWindowList(); renderPlaylistList(); } else renderTimeline();
  };
  let pickedOrder = [], pickedWinId = null, pickMode = 'items';
  window.addItem = (winId) => {
    if (!activePl()) return toast('请先新建节目');
    pickMode = 'items'; pickedWinId = winId || null;
    pickedOrder = [];
    $('#assetMask .modal-head h3').textContent = '从素材库添加';
    $('#pickSearch').value = '';
    $('#assetMask').classList.add('show');
    renderPicker();
  };
  window.openBgPicker = () => {
    const pl = activePl(); if (!pl) return toast('请先新建节目');
    pickMode = 'bg'; pickedWinId = null;
    pickedOrder = pl.bg?.assetId ? [pl.bg.assetId] : [];
    $('#assetMask .modal-head h3').textContent = '选择节目背景（单选）';
    $('#pickSearch').value = '';
    $('#assetMask').classList.add('show');
    renderPicker();
  };
  function renderBgInfo() {
    const pl = activePl(); if (!pl) return;
    const bg = pl.bg || {};
    const a = bg.assetId ? db.assets.find(x => x.id === bg.assetId) : null;
    const box = $('#bgInfo');
    if (!a) {
      box.innerHTML = '<span style="color:var(--muted);font-size:12px">未设置背景（纯色底）</span> <button class="btn sm" onclick="openBgPicker()">+ 选择背景素材</button>';
      $('#bgCtrl').style.display = 'none';
    } else {
      const thumb = a.type === 'IMAGE'
        ? '<img src="' + a.uri + '" style="width:44px;height:28px;object-fit:cover;border-radius:4px;border:1px solid #d1d5db"/>'
        : '<span style="display:inline-grid;place-items:center;width:44px;height:28px;border-radius:4px;background:#eef4ff;font-size:15px">' + (a.type === 'LIVE_SOURCE' ? '📡' : '▶') + '</span>';
      box.innerHTML = thumb + '<b style="font-size:12px">' + a.name + '</b><span style="color:var(--muted);font-size:11px">' + (TYPE_CN[a.type] || a.type) + '</span>' +
        '<button class="btn sm" onclick="openBgPicker()">更换</button><button class="btn sm" onclick="clearBg()">清除</button>';
      $('#bgCtrl').style.display = 'flex';
      $('#bgFit').value = bg.fit || 'cover';
      $('#bgBlur').value = bg.blur || 0; $('#bgBlurVal').textContent = bg.blur || 0;
      $('#bgDim').value = bg.dim || 0; $('#bgDimVal').textContent = bg.dim || 0;
    }
  }
  /* ---------- 窗口边框设置 ---------- */
  let editingBorderWin = null;
  function borderFormCfg() {
    return {
      on: $('#bdOn').checked,
      type: $('#bdType').value,
      color: $('#bdColor').value,
      color2: $('#bdColor2').value,
      angle: Number($('#bdAngle').value) || 0,
      width: Number($('#bdWidth').value) || 4
    };
  }
  window.borderPreview = () => {
    const c = borderFormCfg();
    $('#bdColor1Label').textContent = c.type === 'gradient' ? '渐变起始色' : '颜色';
    $('#bdColor2Field').style.display = c.type === 'gradient' ? '' : 'none';
    $('#bdAngleField').style.display = c.type === 'gradient' ? '' : 'none';
    $('#bdAngleVal').textContent = c.angle + '°';
    $('#bdWidthVal').textContent = c.width;
    const box = $('#bdPreview'); if (!box) return;
    const innerWidth = c.on ? Math.min(20, Math.max(1, c.width)) : 0;
    const css = borderCss(c);
    box.innerHTML = '<div style="position:absolute;inset:0;' + css + '"></div>' +
      (c.on ? '<span style="position:relative;z-index:1;font-size:11px;opacity:.6">' + innerWidth + 'px ' + (c.type === 'gradient' ? '渐变' : '纯色') + '边框</span>' : '<span style="opacity:.6">边框已关闭</span>');
  };
  window.openBorder = winId => {
    const layout = ensureLayout(activePl());
    const w = layout.windows.find(x => x.id === winId); if (!w) return;
    editingBorderWin = winId;
    const b = w.border || {};
    $('#bdTitle').textContent = '窗口边框设置';
    $('#bdOn').checked = !!b.on;
    $('#bdType').value = b.type || 'solid';
    $('#bdColor').value = b.color || '#3b82f6';
    $('#bdColor2').value = b.color2 || '#8b5cf6';
    $('#bdAngle').value = b.angle ?? 135;
    $('#bdWidth').value = b.width || 4;
    borderPreview(); $('#borderMask').classList.add('show');
  };
  window.closeBorder = () => $('#borderMask').classList.remove('show');
  window.saveBorder = () => {
    const layout = ensureLayout(activePl());
    const w = layout.windows.find(x => x.id === editingBorderWin); if (!w) return;
    w.border = borderFormCfg();
    layout.template = 'custom'; editing = true;
    renderCanvas(); renderWindowList(); closeBorder();
    toast('窗口边框已更新，记得点「保存节目」');
  };
  $('#borderMask').addEventListener('click', e => { if (e.target.id === 'borderMask') closeBorder(); });

  window.clearBg = () => {
    const pl = activePl(); if (!pl) return;
    pl.bg = { assetId: '', fit: 'cover', blur: 0, dim: 0 };
    editing = true; renderBgInfo();
  };
  window.setBgCfg = () => {
    const pl = activePl(); if (!pl) return;
    const bg = pl.bg || (pl.bg = { assetId: '', fit: 'cover', blur: 0, dim: 0 });
    bg.fit = $('#bgFit').value;
    bg.blur = Number($('#bgBlur').value) || 0; $('#bgBlurVal').textContent = bg.blur;
    bg.dim = Number($('#bgDim').value) || 0; $('#bgDimVal').textContent = bg.dim;
    editing = true;
  };
  window.closeAssetPicker = () => $('#assetMask').classList.remove('show');
  function renderPicker() {
    const kw = ($('#pickSearch').value || '').trim().toLowerCase();
    const allowed = pickMode === 'bg' ? ['IMAGE', 'VIDEO_FILE', 'VIDEO_LINK', 'LIVE_SOURCE'] : null;
    const list = db.assets.filter(a => (!kw || a.name.toLowerCase().includes(kw)) && (!allowed || allowed.includes(a.type)));
    $('#pickerGrid').innerHTML = list.map(a => {
      const cls = a.type === 'IMAGE' ? 'a' : (a.type === 'VIDEO_LINK' || a.type === 'LIVE_SOURCE') ? 'b' : 'c';
      const thumb = a.type === 'IMAGE'
        ? '<img src="' + a.uri + '" onerror="this.style.display=\'none\'"/>'
        : a.type === 'TICKER'
          ? '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:26px;opacity:.85">📢</div>'
          : a.type === 'WEATHER_CLOCK'
            ? '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:26px;opacity:.85">🕐🌤️</div>'
            : a.type === 'LIVE_SOURCE'
              ? '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:26px;opacity:.85">📡</div>'
              : '<div style="position:absolute;inset:0;display:grid;place-items:center;font-size:30px;opacity:.75">' + (a.type === 'VIDEO_LINK' ? '↗' : '▶') + '</div>';
      const sub = a.type === 'VIDEO_LINK' ? a.uri : a.type === 'LIVE_SOURCE' ? ((a.channels?.length || 0) + ' 个频道') : a.size;
      return '<div class="pick ' + (pickedOrder.includes(a.id) ? 'on' : '') + '" data-id="' + a.id + '">' +
        '<span class="check">✓</span><div class="thumb ' + cls + '"><span class="tag">' + (TYPE_CN[a.type] || a.type) + '</span>' + thumb + '</div>' +
        '<div class="body"><b>' + a.name + '</b><small>' + sub + '</small></div></div>';
    }).join('') || '<div style="padding:30px;text-align:center;color:var(--muted);grid-column:1/-1">没有匹配的素材，请先在「素材库」上传</div>';
    $('#pickHint').textContent = '已选 ' + pickedOrder.length + ' 个';
    document.querySelectorAll('#pickerGrid .pick').forEach(el => el.onclick = () => togglePick(el.dataset.id));
  }
  function togglePick(id) {
    if (pickMode === 'bg') {
      pickedOrder = pickedOrder[0] === id ? [] : [id];
    } else {
      const i = pickedOrder.indexOf(id);
      if (i >= 0) pickedOrder.splice(i, 1); else pickedOrder.push(id);
    }
    renderPicker();
  }
  window.confirmAssetPicker = () => {
    if (pickMode === 'bg') {
      const pl = activePl(); if (!pl) return toast('请先新建节目');
      const id = pickedOrder[0] || '';
      const a = db.assets.find(x => x.id === id);
      if (a && !['IMAGE', 'VIDEO_FILE', 'VIDEO_LINK', 'LIVE_SOURCE'].includes(a.type)) {
        return toast('跑马灯/天气时钟不适合做背景，请选择图片、视频或直播源');
      }
      pl.bg = { assetId: id, fit: pl.bg?.fit || 'cover', blur: pl.bg?.blur || 0, dim: pl.bg?.dim || 0 };
      editing = true; renderBgInfo(); closeAssetPicker();
      toast(a ? '背景已设为：' + a.name + '，记得点「保存节目」' : '已清除背景');
      return;
    }
    if (!pickedOrder.length) return toast('请先选择素材');
    const items = targetItems(pickedWinId); if (!items) return toast('目标窗口不存在');
    pickedOrder.forEach(id => {
      const a = db.assets.find(x => x.id === id);
      if (!a) return;
      items.push({
        assetId: a.id, duration: a.type === 'IMAGE' ? 8 : a.type === 'TICKER' ? (Number(a.ticker?.speed) || 15) : a.type === 'WEATHER_CLOCK' ? 60 : 15,
        transition: 'fade', fit: 'cover', ratio: 'auto', mute: true, bgBlur: a.type !== 'TICKER' && a.type !== 'WEATHER_CLOCK'
      });
    });
    editing = true;
    if (pickedWinId) { renderCanvas(); renderWindowList(); } else renderTimeline();
    renderPlaylistList(); closeAssetPicker();
    toast('已添加 ' + pickedOrder.length + ' 个素材，记得点「保存节目」');
  };
  $('#assetMask').addEventListener('click', e => { if (e.target.id === 'assetMask') closeAssetPicker(); });
  window.savePlaylist = async () => {
    const pl = activePl(); if (!pl) return toast('请先新建节目');
    const layout = ensureLayout(pl);
    try {
      const r = await post('/api/playlists', { id: pl.id, name: $('#plName').value || pl.name, items: pl.items || [], layout,
        screenRatio: pl.screenRatio, resolution: pl.resolution, orientation: pl.orientation, bg: pl.bg || { assetId: '' } });
      editing = false; toast('节目已保存：' + r.playlist.name + ' v' + r.playlist.version); await load();
    } catch (e) { toast(e.message); }
  };

  function renderTasks() {
    $('#taskBody').innerHTML = (db.tasks.map(t => `<tr><td class="code">${t.commandId}</td><td>${t.playlistName}</td><td>${t.targets.join(', ')}</td><td>${t.priority}</td><td>${status(t.status)}</td><td>${new Date(t.createdAt).toLocaleString('zh-CN')}</td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--muted)">暂无推送任务</td></tr>');
  }
  window.onUrgentKind = () => {
    const k = $('#urgentKind').value;
    $('#urgentText').style.display = k === 'text' ? '' : 'none';
    $('#urgentAsset').style.display = k === 'asset' ? '' : 'none';
    $('#urgentPlaylist').style.display = k === 'playlist' ? '' : 'none';
  };
  window.stopUrgent = async () => {
    if (!selected.size) return toast('请先选择目标设备');
    try { await post('/api/device/urgent', { targets: Array.from(selected), clear: true }); toast('已结束选中设备的插播'); await load(); }
    catch (e) { toast('结束插播失败：' + e.message); }
  };
  window.doPush = async () => {
    if (!selected.size) return toast('请先选择目标设备');
    const priority = $('#pushPrio').value;
    const targets = Array.from(selected);
    if (priority === '插播') {
      const kind = $('#urgentKind').value;
      const seconds = Number($('#urgentSeconds').value) || 15;
      const urgent = { kind, seconds };
      if (kind === 'text') urgent.text = $('#urgentText').value;
      else if (kind === 'asset') urgent.assetId = $('#urgentAsset').value;
      else if (kind === 'playlist') urgent.playlistId = $('#urgentPlaylist').value;
      if (kind === 'asset' && !urgent.assetId) return toast('请选择插播素材');
      if (kind === 'playlist' && !urgent.playlistId) return toast('请选择插播节目');
      try {
        await post('/api/device/urgent', { targets, urgent });
        toast('已全屏插播到 ' + targets.length + ' 台设备，' + seconds + ' 秒后自动恢复原节目');
      } catch (e) { toast('插播失败：' + e.message); }
      return;
    }
    const body = {
      playlistId: $('#pushPlaylist').value, targets, priority,
      manualOverrideMin: Number($('#pushOverride')?.value ?? 60)
    };
    try { await post('/api/push', body); toast('推送已下发到 ' + targets.length + ' 台设备'); await load(); }
    catch (e) { toast('推送失败：' + e.message); }
  };
  $('#pushPrio').addEventListener('change', e => {
    const isUrgent = e.target.value === '插播';
    $('#urgentBox').style.display = isUrgent ? '' : 'none';
    $('#pushSubmitBtn').textContent = isUrgent ? '开始全屏插播' : '确认推送';
    if (isUrgent) onUrgentKind();
  });

  window.go = p => {
    if (CAPS && !(CAPS.panels || []).includes(p)) return;
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.p === p));
    document.querySelectorAll('.panel').forEach(x => x.classList.toggle('on', x.id === p));
    if (p === 'push') { renderTargetChips(); renderGroupChips(); renderUrgentSelects(); }
    if (p === 'schedules') renderSchedules();
    if (p === 'playlogs') loadPlaylogs();
    if (p === 'liveview') { loadSnapshots(); toggleSnapAuto(); }
    if (p === 'sync') renderSyncSelects();
    if (p === 'users') { loadUsers(); loadAudit(); }
    if (p === 'tenants') loadTenants();
    if (p === 'settings') loadSettings();
  };
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => go(b.dataset.p));
  $('#plName').addEventListener('input', () => { editing = true; });

  /* ---------- 定时排期 ---------- */
  const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];
  let schScope = null;
  function renderSchedules() {
    const list = db.schedules || [];
    $('#schBody').innerHTML = list.map(s => {
      const pl = db.playlists.find(p => p.id === s.playlistId);
      const wk = s.weekdays?.length ? s.weekdays.map(w => '周' + WEEK_CN[w]).join(' ') : '每天';
      const date = (s.startDate || s.endDate) ? ((s.startDate || '不限') + ' ~ ' + (s.endDate || '不限')) : '不限';
      const scope = (s.targets.length || s.groups.length)
        ? [...s.groups.map(g => '组:' + g), ...s.targets].join(', ') : '全部设备';
      return `<tr>
        <td><b>${s.name}</b></td><td>${pl ? pl.name : '（节目已删）'}</td>
        <td>${s.startTime} – ${s.endTime}</td><td>${wk}</td><td>${date}</td>
        <td style="font-size:11px;max-width:200px">${scope}</td><td>${s.priority}</td>
        <td>${s.enabled ? '<span class="status">启用</span>' : '<span class="status off">停用</span>'}</td>
        <td><button class="btn sm" onclick="openSchModal('${s.id}')">编辑</button> <button class="btn sm danger" onclick="delSchedule('${s.id}')">删除</button></td></tr>`;
    }).join('') || '<tr><td colspan="9" style="text-align:center;color:var(--muted)">暂无排期规则，点「新增排期」创建</td></tr>';
    const now = Date.now();
    $('#schDevBody').innerHTML = db.devices.map(d => {
      const pl = db.playlists.find(p => p.id === d.playlistId);
      const fb = db.playlists.find(p => p.id === d.fallbackPlaylistId) || db.playlists[0];
      return `<tr><td class="code">${d.code}</td><td>${d.name}</td><td>${d.group || '未分组'}</td>
        <td>${pl ? pl.name + ' v' + pl.version : '—'}</td>
        <td>${d.scheduledPlaylistId ? '<span class="status">排期接管</span>' : '<span class="status off">手动</span>'}</td>
        <td>${d.manualUntil && d.manualUntil > now ? new Date(d.manualUntil).toLocaleString('zh-CN') : '—'}</td>
        <td>${fb ? fb.name : '—'}</td></tr>`;
    }).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--muted)">暂无设备</td></tr>';
  }
  function pickChips(box, items, selectedSet, onToggle) {
    box.innerHTML = items.map(o => `<button type="button" class="chip ${selectedSet.has(o.v) ? 'on' : ''}" data-v="${o.v}">${o.t}</button>`).join('') || '<span style="color:var(--muted);font-size:11px">无选项</span>';
    box.querySelectorAll('.chip').forEach(c => c.onclick = () => {
      const v = c.dataset.v; selectedSet.has(v) ? selectedSet.delete(v) : selectedSet.add(v);
      c.classList.toggle('on', selectedSet.has(v)); if (onToggle) onToggle();
    });
  }
  window.openSchModal = id => {
    const s = id ? (db.schedules || []).find(x => x.id === id) : null;
    schScope = {
      id: s?.id || null,
      weekdays: new Set(s?.weekdays || []),
      groups: new Set(s?.groups || []),
      targets: new Set(s?.targets || [])
    };
    $('#schTitle').textContent = s ? '编辑排期' : '新增排期';
    $('#scName').value = s ? s.name : '';
    $('#scEnabled').checked = s ? s.enabled !== false : true;
    $('#scPlaylist').innerHTML = db.playlists.map(p => `<option value="${p.id}">${p.name} v${p.version}</option>`).join('');
    $('#scPlaylist').value = s?.playlistId || db.playlists[0]?.id || '';
    $('#scStart').value = s?.startTime || '08:00';
    $('#scEnd').value = s?.endTime || '18:00';
    $('#scPriority').value = s?.priority ?? 1;
    $('#scFrom').value = s?.startDate || '';
    $('#scTo').value = s?.endDate || '';
    pickChips($('#scWeekdays'), WEEK_CN.map((t, v) => ({ v: String(v), t: '周' + t })), schScope.weekdays);
    pickChips($('#scGroups'), allGroups().map(g => ({ v: g, t: g })), schScope.groups);
    pickChips($('#scTargets'), db.devices.map(d => ({ v: d.code, t: d.code + ' ' + d.name })), schScope.targets);
    $('#schMask').classList.add('show');
  };
  window.closeSchModal = () => $('#schMask').classList.remove('show');
  window.saveSchModal = async () => {
    const body = {
      id: schScope.id || undefined,
      name: $('#scName').value.trim() || '未命名排期',
      enabled: $('#scEnabled').checked,
      playlistId: $('#scPlaylist').value,
      priority: Number($('#scPriority').value) || 1,
      startTime: $('#scStart').value, endTime: $('#scEnd').value,
      startDate: $('#scFrom').value, endDate: $('#scTo').value,
      weekdays: Array.from(schScope.weekdays).map(Number),
      groups: Array.from(schScope.groups),
      targets: Array.from(schScope.targets)
    };
    try { await post('/api/schedules', body); closeSchModal(); toast('排期已保存'); await load(); }
    catch (e) { toast('保存失败：' + e.message); }
  };
  window.delSchedule = async id => {
    if (!confirm('确认删除此排期规则？')) return;
    try { await post('/api/schedules/delete', { id }); toast('排期已删除'); await load(); } catch (e) { toast(e.message); }
  };
  $('#schMask').addEventListener('click', e => { if (e.target.id === 'schMask') closeSchModal(); });

  /* ---------- 播放记录 ---------- */
  let playlogRows = [];
  function playlogsQuery() {
    const p = new URLSearchParams();
    const code = $('#logDevice')?.value; if (code) p.set('code', code);
    const from = $('#logFrom')?.value; if (from) p.set('from', from);
    const to = $('#logTo')?.value; if (to) p.set('to', to);
    const q = ($('#logSearch')?.value || '').trim(); if (q) p.set('q', q);
    p.set('limit', '500');
    return p.toString();
  }
  window.loadPlaylogs = async () => {
    try {
      const d = await api('/api/playlogs?' + playlogsQuery());
      playlogRows = d.logs || [];
      $('#logStat').textContent = '共 ' + d.total + ' 条（显示最近 ' + playlogRows.length + ' 条）';
      $('#logBody').innerHTML = playlogRows.map(r => `<tr>
        <td>${new Date(r.startedAt).toLocaleString('zh-CN')}</td>
        <td>${r.endedAt ? new Date(r.endedAt).toLocaleTimeString('zh-CN') : '—'}</td>
        <td class="code">${r.code}</td><td>${r.group || '—'}</td>
        <td>${r.playlistName || '—'}</td><td>${r.assetName || '—'}</td>
        <td>${TYPE_CN[r.assetType] || r.assetType || '—'}</td>
        <td>${(r.durationMs / 1000).toFixed(1)}</td>
        <td>${r.status === '完成' ? '<span class="status">完成</span>' : '<span class="status wait">播放中</span>'}</td>
        <td>${r.windowId || '—'}</td></tr>`).join('') || '<tr><td colspan="10" style="text-align:center;color:var(--muted)">暂无播放记录，大屏播放后会自动上报</td></tr>';
    } catch (e) { toast('加载播放记录失败：' + e.message); }
  };
  window.exportPlaylogs = () => { window.open('/api/playlogs/export.csv?' + playlogsQuery(), '_blank'); };

  /* ---------- 实时画面预览 ---------- */
  let snapData = {}, snapAutoTimer = null;
  const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function snapBorderCss(b) {
    if (!b || !b.on) return '';
    const bw = Math.min(20, Math.max(1, Number(b.width) || 4));
    if (b.type === 'gradient') return `border:${bw}px solid transparent;border-image:linear-gradient(${Number(b.angle) || 135}deg,${b.color || '#3b82f6'},${b.color2 || '#8b5cf6'}) 1`;
    return `border:${bw}px solid ${b.color || '#3b82f6'}`;
  }
  window.loadSnapshots = async () => {
    try { const d = await api('/api/snapshots'); snapData = d.snapshots || {}; renderSnapshots(); }
    catch (e) { toast('加载实时画面失败：' + e.message); }
  };
  function renderSnapshots() {
    const grid = $('#snapGrid'); if (!grid) return;
    grid.innerHTML = db.devices.map(d => {
      const s = snapData[d.code] || null;
      const ratio = screenRatioNum(d);
      const wins = (s && s.windows) || [];
      const bg = (s && s.bg) || {};
      const bgHtml = bg.thumb ? `<img src="${bg.thumb}" alt=""/>` : '';
      const winHtml = wins.length ? wins.map(win => {
        const box = `left:${win.x}%;top:${win.y}%;width:${win.w}%;height:${win.h}%`;
        const inner = win.thumb
          ? `<img src="${win.thumb}" alt=""/>`
          : `<div class="snap-win-empty">${escHtml(win.channel || win.assetName || win.assetType || '等待画面')}</div>`;
        const bd = snapBorderCss(win.border);
        return `<div class="snap-win" style="${box}">${inner}</div>${bd ? `<div class="snap-frame" style="${box};${bd}"></div>` : ''}`;
      }).join('') : `<div class="snap-win-empty" style="position:absolute;inset:0;z-index:1">${s ? '暂无窗口画面' : '尚未收到画面快照'}</div>`;
      const plName = s?.playlist?.name || (db.playlists.find(p => p.id === (s?.playlistId || d.playlistId))?.name || '—');
      return `<div class="snap-card">
        <div class="snap-head"><div><b>${escHtml(d.name)}</b><span class="code">${d.code}</span></div>${status(d.status)}</div>
        <div class="snap-stage" style="aspect-ratio:${ratio.toFixed(4)}">
          <div class="snap-bg">${bgHtml}</div>
          ${winHtml}
          ${s?.urgent ? '<div class="snap-urgent">紧急插播中</div>' : ''}
        </div>
        <div class="snap-foot"><span>节目：${escHtml(plName)} · ${s?.at ? new Date(s.at).toLocaleTimeString('zh-CN') : '无快照'}</span>
          <button class="btn sm" onclick="refreshOneSnapshot('${d.code}')">刷新</button></div>
      </div>`;
    }).join('') || '<div style="color:var(--muted)">暂无设备</div>';
  }
  window.requestSnapshots = async (targets, silent) => {
    if (!targets || !targets.length) return;
    try { await post('/api/device/snapshot-request', { targets }); if (!silent) toast('已请求 ' + targets.length + ' 台设备回传画面'); }
    catch (e) { if (!silent) toast(e.message); }
  };
  window.refreshOneSnapshot = code => { requestSnapshots([code]); setTimeout(loadSnapshots, 1000); };
  window.refreshAllSnapshots = () => {
    const online = db.devices.filter(d => d.status === '在线').map(d => d.code);
    requestSnapshots(online.length ? online : db.devices.map(d => d.code));
    setTimeout(loadSnapshots, 1200);
  };
  window.toggleSnapAuto = () => {
    clearInterval(snapAutoTimer); snapAutoTimer = null;
    if ($('#snapAuto')?.checked) {
      snapAutoTimer = setInterval(() => {
        if (!$('#liveview').classList.contains('on')) return;
        loadSnapshots();
        const online = db.devices.filter(d => d.status === '在线').map(d => d.code);
        requestSnapshots(online, true);
      }, 10000);
    }
  };

  /* ---------- 登录鉴权 ---------- */
  window.doLogin = async () => {
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: $('#loginUser').value.trim(), password: $('#loginPass').value }) });
      const j = await r.json();
      if (!r.ok) { $('#loginErr').textContent = j.error || '登录失败'; return; }
      localStorage.setItem(AUTH_TOKEN_KEY, j.token);
      $('#loginMask').style.display = 'none'; $('#loginErr').textContent = '';
      updateUserBar(j.user); toast('欢迎回来，' + (j.user.name || j.user.username));
      await initAuth();
      await load();
    } catch (e) { $('#loginErr').textContent = e.message; }
  };
  window.doLogout = async () => {
    try { await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token': token() }, body: JSON.stringify({ token: token() }) }); } catch (e) {}
    localStorage.removeItem(AUTH_TOKEN_KEY);
    $('#curUser').textContent = ''; $('#logoutBtn').style.display = 'none';
    showLogin(); toast('已退出登录');
    setTimeout(() => location.reload(), 400);
  };
  let CAPS = null;
  const PANEL_CN = { dash:'总览', devices:'设备管理', assets:'素材库', playlists:'节目编排', push:'推送管理', schedules:'定时排期', sync:'同步联动', playlogs:'播放记录', liveview:'实时画面', users:'用户与权限', tenants:'账号类型', settings:'系统设置' };
  function renderQuotaBadge() {
    const badge = document.getElementById('tenantBadge');
    if (!badge || !CAPS) return;
    if (CAPS.isPlatformAdmin) {
      badge.style.display = '';
      badge.textContent = '平台管理员 · 仅审核账号与分配类型';
      return;
    }
    badge.style.display = '';
    badge.textContent = (CAPS.tenant?.name || '业务账号') + ' · 设备 ' + CAPS.deviceCount + '/' + CAPS.maxDevices + ' · 素材 ' + CAPS.assetCount + (CAPS.maxAssets ? '/' + CAPS.maxAssets : '') + ' · ' + (CAPS.allowedAssetTypes || []).length + ' 种类型（数据独立）';
  }
  window.applyCapabilities = function (caps) {
    CAPS = caps;
    if (!caps) return;
    const panels = caps.panels || [];
    document.querySelectorAll('nav button[data-p]').forEach(b => {
      b.style.display = panels.includes(b.dataset.p) ? '' : 'none';
    });
    document.querySelectorAll('.panel').forEach(x => {
      if (!x.id) return;
      if (!panels.includes(x.id)) x.classList.remove('on');
    });
    const active = document.querySelector('.panel.on');
    if (!active || !panels.includes(active.id)) {
      const first = panels[0];
      if (first) go(first);
    }
    const allowed = caps.allowedAssetTypes || [];
    document.querySelectorAll('#assetAddBtns button[data-at]').forEach(b => {
      const need = b.dataset.at.split(',');
      b.style.display = need.some(t => allowed.includes(t)) ? '' : 'none';
    });
    const addBtn = document.getElementById('btnAddDev');
    if (addBtn) {
      const full = caps.maxDevices !== null && caps.maxDevices !== undefined && caps.deviceCount >= caps.maxDevices;
      addBtn.disabled = full;
      addBtn.textContent = full ? ('设备已达上限 ' + caps.maxDevices + ' 台') : '+ 新增设备';
      addBtn.title = full ? '请联系平台管理员提升设备配额' : '';
    }
    renderQuotaBadge();
  };
  function updateUserBar(u) {
    if (!u) { $('#curUser').textContent = ''; $('#logoutBtn').style.display = 'none'; return; }
    $('#curUser').textContent = (u.name || u.username) + ' · ' + u.role;
    $('#logoutBtn').style.display = u.implicit ? 'none' : '';
  }
  async function initAuth() {
    try {
      const r = await fetch('/api/me', { headers: token() ? { 'X-Token': token() } : {} });
      const j = await r.json();
      updateUserBar(j.user);
      window.applyCapabilities(j.capabilities);
      if (j.authEnabled && !j.user) showLogin();
    } catch (e) {}
  }

  /* ---------- 远程控制 ---------- */
  let ctrlCode = null;
  window.openCtrl = code => {
    ctrlCode = code;
    const d = db.devices.find(x => x.code === code);
    $('#ctrlTitle').textContent = '远程控制 · ' + (d ? d.name + ' (' + code + ')' : code);
    $('#ctrlVol').value = d?.ctrl?.volume ?? 100; $('#volVal').textContent = $('#ctrlVol').value;
    $('#ctrlPwInfo').textContent = '当前未设置定时开关机（可在「系统设置」底部配置）';
    $('#ctrlMask').classList.add('show');
    get('/api/device/power-schedule').then(r => {
      const ps = r.schedules?.[code];
      if (ps && ps.enabled) $('#ctrlPwInfo').textContent = '每日 ' + ps.onTime + ' 开机 / ' + ps.offTime + ' 关机';
    }).catch(() => {});
  };
  window.closeCtrl = () => $('#ctrlMask').classList.remove('show');
  window.sendCtrl = async action => {
    if (!ctrlCode) return;
    try {
      await post('/api/device/control', { targets: [ctrlCode], action, value: Number($('#ctrlVol').value) });
      toast('已下发控制指令：' + action);
    } catch (e) { toast('控制失败：' + e.message); }
  };
  $('#ctrlMask').addEventListener('click', e => { if (e.target.id === 'ctrlMask') closeCtrl(); });

  /* ---------- 网页素材 / 数据源弹窗 ---------- */
  let editingWebId = null, editingDsId = null;
  window.openWeb = id => {
    const a = id ? db.assets.find(x => x.id === id) : null;
    editingWebId = a ? a.id : null;
    $('#webTitle').textContent = a ? '修改网页素材' : '添加网页素材';
    $('#wbName').value = a ? a.name : '网页素材';
    $('#wbUrl').value = a ? (a.webCfg?.url || a.uri || '') : '';
    $('#wbTransparent').checked = a ? !!a.webCfg?.transparent : false;
    $('#wbMeta').innerHTML = metaHtml('wb'); fillMeta(a, 'wb');
    $('#webMask').classList.add('show');
  };
  window.closeWeb = () => $('#webMask').classList.remove('show');
  window.saveWeb = async () => {
    const name = $('#wbName').value.trim(), url = $('#wbUrl').value.trim();
    if (!name) return toast('请输入素材名称');
    if (!/^https?:\/\//i.test(url)) return toast('请输入 http/https 网页地址');
    const payload = { name, type: 'WEB_PAGE', uri: url, duration: 15, size: '网页', webCfg: { url, transparent: $('#wbTransparent').checked }, ...readMeta('wb') };
    try {
      if (editingWebId) await put('/api/assets', { ...payload, id: editingWebId });
      else await post('/api/assets', payload);
      closeWeb(); toast('网页素材已保存'); await load();
    } catch (e) { toast('保存失败：' + e.message); }
  };
  $('#webMask').addEventListener('click', e => { if (e.target.id === 'webMask') closeWeb(); });

  window.dsKindToggle = () => {
    const k = $('#dsKind').value;
    $('#dsWeatherCfg').style.display = k === 'weather' ? '' : 'none';
    $('#dsJsonCfg').style.display = k === 'json' ? '' : 'none';
  };
  window.openDataSource = id => {
    const a = id ? db.assets.find(x => x.id === id) : null;
    editingDsId = a ? a.id : null;
    const cfg = a?.dataCfg || {};
    $('#dsTitle').textContent = a ? '修改数据源组件' : '添加数据源组件';
    $('#dsName').value = a ? a.name : (cfg.kind === 'json' ? 'JSON 看板' : '实时天气');
    $('#dsKind').value = cfg.kind || 'weather';
    $('#dsCity').value = cfg.city || '北京';
    $('#dsUrl').value = cfg.url || '';
    $('#dsDsTitle').value = cfg.title || '';
    $('#dsFields').value = (cfg.fields || []).join(',');
    $('#dsRefresh').value = cfg.refreshSec || 60;
    $('#dsMeta').innerHTML = metaHtml('ds'); fillMeta(a, 'ds');
    dsKindToggle();
    $('#dsMask').classList.add('show');
  };
  window.closeDataSource = () => $('#dsMask').classList.remove('show');
  window.saveDataSource = async () => {
    const name = $('#dsName').value.trim();
    if (!name) return toast('请输入素材名称');
    const kind = $('#dsKind').value;
    const cfg = {
      kind, city: $('#dsCity').value.trim() || '北京', url: $('#dsUrl').value.trim(),
      title: $('#dsDsTitle').value.trim(), refreshSec: Number($('#dsRefresh').value) || 60,
      fields: $('#dsFields').value.split(/[,，]/).map(s => s.trim()).filter(Boolean)
    };
    if (kind === 'json' && !/^https?:\/\//i.test(cfg.url)) return toast('请输入 http/https JSON 接口地址');
    const payload = { name, type: 'DATA_SOURCE', data: kind === 'json' ? cfg.url : ('天气 ' + cfg.city), duration: 60, size: kind === 'json' ? 'JSON 看板' : '实时天气', dataCfg: cfg, ...readMeta('ds') };
    try {
      if (editingDsId) await put('/api/assets', { ...payload, id: editingDsId });
      else await post('/api/assets', payload);
      closeDataSource(); toast('数据源组件已保存'); await load();
    } catch (e) { toast('保存失败：' + e.message); }
  };
  $('#dsMask').addEventListener('click', e => { if (e.target.id === 'dsMask') closeDataSource(); });

  /* ---------- 多屏同步 ---------- */
  let syncSel = new Set();
  function renderSyncSelects() {
    const ps = $('#syncPlaylist');
    if (ps) {
      const cur = ps.value;
      ps.innerHTML = db.playlists.map(p => `<option value="${p.id}">${p.name} v${p.version}</option>`).join('');
      if (cur && db.playlists.some(p => p.id === cur)) ps.value = cur;
    }
    const gc = $('#syncGroupChips');
    if (gc) gc.innerHTML = allGroups().map(g => `<button class="chip" data-g="${g}">${g}</button>`).join('');
    const tc = $('#syncTargetChips');
    if (tc) tc.innerHTML = db.devices.map(d => `<button class="chip ${syncSel.has(d.code) ? 'on' : ''}" data-c="${d.code}">${d.code}</button>`).join('');
    document.querySelectorAll('#syncTargetChips .chip').forEach(c => c.onclick = () => { syncSel.has(c.dataset.c) ? syncSel.delete(c.dataset.c) : syncSel.add(c.dataset.c); c.classList.toggle('on', syncSel.has(c.dataset.c)); });
    document.querySelectorAll('#syncGroupChips .chip').forEach(c => c.onclick = () => {
      const g = c.dataset.g; const devs = db.devices.filter(d => (d.group || '未分组') === g);
      const allOn = devs.every(d => syncSel.has(d.code));
      devs.forEach(d => allOn ? syncSel.delete(d.code) : syncSel.add(d.code));
      renderSyncSelects();
    });
  }
  window.doSync = async () => {
    if (!syncSel.size) return toast('请先选择目标设备');
    try {
      const r = await post('/api/sync', { playlistId: $('#syncPlaylist').value, targets: Array.from(syncSel), delaySec: Number($('#syncDelay').value) || 3, itemIndex: (Number($('#syncIndex').value) || 1) - 1 });
      $('#syncResult').textContent = '已下发同步：' + r.targets.length + ' 台设备将在 ' + new Date(r.startAt).toLocaleTimeString('zh-CN') + ' 同步切换';
      toast('同步播放已下发');
    } catch (e) { toast('同步失败：' + e.message); }
  };

  /* ---------- 用户与审核 ---------- */
  const ROLE_CN = { viewer: '只读', editor: '编辑', operator: '排程发布', admin: '管理员' };
  const STATUS_CN = { active: '已通过', pending: '待审核', disabled: '已停用' };
  const STATUS_COLOR = { active: 'var(--ok)', pending: '#d97706', disabled: 'var(--bad)' };
  let tenantNameMap = {};
  window.loadUsers = async () => {
    try {
      const r = await get('/api/users');
      db._users = r.users;
      const tMap = {}; (r.tenants || []).forEach(t => tMap[t.id] = t.name);
      tenantNameMap = tMap;
      $('#userBody').innerHTML = r.users.map(u => {
        const st = u.status || 'active';
        const typeName = u.platform ? '<b>平台管理员</b>' : (u.typeId ? (tMap[u.typeId] || u.typeId) : '未分配');
        const statusCell = u.platform ? '—' : `<b style="color:${STATUS_COLOR[st]}">${STATUS_CN[st] || st}</b>`;
        const auditBtns = u.platform ? '' : (st === 'active'
          ? `<button class="btn sm" onclick="auditUser('${u.id}','disabled')">停用</button>`
          : `<button class="btn sm primary" onclick="auditUser('${u.id}','active')">通过审核</button>`);
        return `<tr><td>${u.username}</td><td>${u.name || '—'}</td><td>${typeName}</td><td>${statusCell}</td><td>${new Date(u.createdAt).toLocaleString('zh-CN')}</td><td>${auditBtns} <button class="btn sm" onclick="openUserModal('${u.id}')">编辑</button> <button class="btn sm danger" onclick="delUser('${u.id}')">删除</button></td></tr>`;
      }).join('');
    } catch (e) { toast('加载用户失败：' + e.message); }
  };
  window.auditUser = async (id, status) => {
    try { await post('/api/users/audit', { id, status }); toast(status === 'active' ? '已审核通过，用户可以登录' : '账号已停用'); loadUsers(); }
    catch (e) { toast('审核失败：' + e.message); }
  };
  window.loadAudit = async () => {
    try {
      const r = await get('/api/audit');
      $('#auditBody').innerHTML = r.logs.slice(0, 60).map(a => `<tr><td>${new Date(a.at).toLocaleString('zh-CN')}</td><td>${a.user}</td><td>${ROLE_CN[a.role] || a.role || '—'}</td><td>${a.action}</td><td>${a.target || '—'}</td><td>${a.ip || '—'}</td></tr>`).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--muted)">暂无操作日志</td></tr>';
    } catch (e) {}
  };
  let editUserId = null;
  function fillTenantSelect(sel) {
    const el = $('#usrTenant');
    if (!el) return;
    el.innerHTML = (sel || []).map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  }
  window.openUserModal = async id => {
    editUserId = id || null;
    $('#userTitle').textContent = id ? '编辑用户' : '新增用户';
    $('#usrName').disabled = !!id;
    $('#usrPass').value = '';
    $('#userMask').classList.add('show');
    try {
      const r = await get('/api/users');
      db._users = r.users;
      fillTenantSelect(r.tenants || []);
      const u = id ? r.users.find(x => x.id === id) : null;
      $('#usrName').value = u ? u.username : '';
      $('#usrDisplayName').value = u ? u.name : '';
      $('#usrTenant').value = u && u.typeId ? u.typeId : ((r.tenants || [])[0]?.id || '');
      $('#usrStatus').value = u && !u.platform ? (u.status || 'active') : 'pending';
      const isPlat = !!(u && u.platform);
      $('#usrTenant').disabled = isPlat;
      $('#usrStatus').disabled = isPlat;
    } catch (e) { toast('加载用户失败：' + e.message); }
  };
  window.closeUserModal = () => $('#userMask').classList.remove('show');
  window.saveUserModal = async () => {
    const typeId = $('#usrTenant').value;
    const status = $('#usrStatus').value;
    if (!typeId && !editUserId) return toast('请分配用户类型');
    try {
      await post('/api/users', { id: editUserId, username: $('#usrName').value.trim(), name: $('#usrDisplayName').value.trim(), password: $('#usrPass').value, typeId, status });
      closeUserModal(); toast('用户已保存'); loadUsers();
    } catch (e) { toast('保存失败：' + e.message); }
  };
  window.delUser = async id => {
    if (!confirm('确定删除该用户？该用户的独立数据（素材/节目/设备）将不再可访问。')) return;
    try { await post('/api/users/delete', { id }); toast('用户已删除'); loadUsers(); }
    catch (e) { toast('删除失败：' + e.message); }
  };
  $('#userMask').addEventListener('click', e => { if (e.target.id === 'userMask') closeUserModal(); });

  /* ---------- 账号类型：素材类型 / 设备数量 / 功能菜单 ---------- */
  let editTenantId = null;
  window.loadTenants = async () => {
    try {
      const r = await get('/api/tenants');
      db._tenantMeta = { assetTypes: r.assetTypes || [], panels: r.panels || [] };
      $('#tenantBody').innerHTML = (r.tenants || []).map(t => {
        const types = (t.allowedAssetTypes || []).map(x => TYPE_CN[x] || x).join('、');
        const panels = (t.features || []).map(x => PANEL_CN[x] || x).join('、');
        const badge = t.builtin ? ' <span style="font-size:10px;color:var(--accent);background:var(--soft);padding:2px 6px;border-radius:5px">预置</span>' : '';
        return `<tr><td><b>${t.name}</b>${badge}${t.note ? '<div style="font-size:11px;color:var(--muted)">' + t.note + '</div>' : ''}</td><td>${t.maxDevices} 台/账号</td><td>${t.maxAssets ? t.maxAssets + ' 个/账号' : '不限'}</td><td style="max-width:220px;font-size:11px">${types}</td><td style="max-width:240px;font-size:11px">${panels}</td><td>${t.activeUserCount || 0} / ${t.userCount || 0}</td><td><button class="btn sm" onclick="openTenantModal('${t.id}')">编辑</button> <button class="btn sm danger" onclick="delTenant('${t.id}')">删除</button></td></tr>`;
      }).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--muted)">暂无账号类型，点击右上角「+ 新增账号类型」开始</td></tr>';
    } catch (e) { toast('加载账号类型失败：' + e.message); }
  };
  function renderCheckGroup(elId, values, selected, dict) {
    const el = document.getElementById(elId);
    if (!el) return;
    el.innerHTML = values.map(v => `<label style="display:inline-flex;align-items:center;gap:5px;padding:5px 9px;border:1px solid var(--line);border-radius:7px;font-size:12px;cursor:pointer;background:#fff"><input type="checkbox" value="${v}" ${selected.includes(v) ? 'checked' : ''} style="width:auto"/> ${dict[v] || v}</label>`).join('');
  }
  window.openTenantModal = async id => {
    editTenantId = id || null;
    $('#tenantTitle').textContent = id ? '编辑账号类型' : '新增账号类型';
    $('#tnInitBox').style.display = id ? 'none' : '';
    $('#tenantMask').classList.add('show');
    try {
      const r = await get('/api/tenants');
      db._tenantMeta = { assetTypes: r.assetTypes || [], panels: r.panels || [] };
      const t = id ? (r.tenants || []).find(x => x.id === id) : null;
      $('#tnName').value = t ? t.name : '';
      $('#tnMaxDev').value = t ? t.maxDevices : 3;
      $('#tnMaxAsset').value = t ? t.maxAssets : 0;
      $('#tnNote').value = t ? (t.note || '') : '';
      $('#tnInitUser').value = ''; $('#tnInitPass').value = '123456'; $('#tnInitName').value = '';
      renderCheckGroup('tnTypes', r.assetTypes || [], t ? t.allowedAssetTypes : ['IMAGE', 'VIDEO_FILE'], TYPE_CN);
      renderCheckGroup('tnPanels', r.panels || [], t ? t.features : ['dash', 'devices', 'assets', 'playlists', 'push', 'playlogs'], PANEL_CN);
    } catch (e) { toast('加载账号类型配置失败：' + e.message); }
  };
  window.closeTenantModal = () => $('#tenantMask').classList.remove('show');
  window.saveTenantModal = async () => {
    const checked = id => Array.from(document.querySelectorAll('#' + id + ' input:checked')).map(x => x.value);
    const body = {
      id: editTenantId, name: $('#tnName').value.trim(),
      maxDevices: Number($('#tnMaxDev').value) || 3,
      maxAssets: Number($('#tnMaxAsset').value) || 0,
      allowedAssetTypes: checked('tnTypes'), features: checked('tnPanels'),
      note: $('#tnNote').value.trim()
    };
    if (!editTenantId) {
      body.initUsername = $('#tnInitUser').value.trim();
      body.initPassword = $('#tnInitPass').value.trim() || '123456';
      body.initName = $('#tnInitName').value.trim();
    }
    if (!body.name) return toast('请填写账号类型名称');
    if (!body.allowedAssetTypes.length) return toast('至少勾选一种素材类型');
    if (!body.features.length) return toast('至少勾选一个功能');
    try {
      const r = await post('/api/tenants', body);
      closeTenantModal(); toast('账号类型已保存'); loadTenants();
      if (r.createdUser) alert('已创建待审核账号，请到「用户与审核」通过审核后转交对方：\n用户名：' + r.createdUser.username + '\n密码：' + r.createdUser.password + '\n登录地址：/admin');
    } catch (e) { toast('保存失败：' + e.message); }
  };
  window.delTenant = async id => {
    if (!confirm('确定删除该账号类型？')) return;
    try { await post('/api/tenants/delete', { id }); toast('账号类型已删除'); loadTenants(); }
    catch (e) { toast('删除失败：' + e.message); }
  };
  $('#tenantMask').addEventListener('click', e => { if (e.target.id === 'tenantMask') closeTenantModal(); });

  /* ---------- 系统设置：鉴权 / Webhook / API Key / 定时开关机 ---------- */
  const HOOK_EVENTS = ['device.online', 'device.control', 'device.power', 'push.created', 'push.ack', 'urgent.trigger', 'sync.play'];
  const HOOK_CN = { 'device.online': '设备上线', 'device.control': '远程控制', 'device.power': '电源状态', 'push.created': '推送下发', 'push.ack': '推送回执', 'urgent.trigger': '紧急插播', 'sync.play': '同步播放' };
  let curSettings = {};
  window.loadSettings = async () => {
    try {
      const r = await get('/api/settings'); curSettings = r;
      $('#setAuthOn').checked = !!r.authEnabled;
      $('#setHookUrl').value = r.webhookUrl || '';
      $('#setHookSecret').value = r.webhookSecret || '';
      $('#hookEvents').innerHTML = HOOK_EVENTS.map(e => `<button class="chip ${(r.webhookEvents || []).includes(e) ? 'on' : ''}" data-e="${e}">${HOOK_CN[e] || e}</button>`).join('');
      document.querySelectorAll('#hookEvents .chip').forEach(c => c.onclick = () => c.classList.toggle('on'));
      $('#apiKeyBody').innerHTML = (r.apiKeys || []).map(k => `<tr><td>${k.name}</td><td class="code">${k.key}</td><td>${new Date(k.createdAt).toLocaleString('zh-CN')}</td><td><button class="btn sm danger" onclick="delApiKey('${k.id}')">吊销</button></td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center;color:var(--muted)">暂无 API 密钥</td></tr>';
      const pw = $('#pwDev');
      if (pw) { const cur = pw.value; pw.innerHTML = db.devices.map(d => `<option value="${d.code}">${d.name} (${d.code})</option>`).join(''); if (cur && db.devices.some(d => d.code === cur)) pw.value = cur; loadPowerSchedule(); }
    } catch (e) { toast('加载设置失败：' + e.message); }
  };
  function collectSettings() {
    return {
      authEnabled: $('#setAuthOn').checked,
      webhookUrl: $('#setHookUrl').value.trim(),
      webhookSecret: $('#setHookSecret').value.trim(),
      webhookEvents: Array.from(document.querySelectorAll('#hookEvents .chip.on')).map(c => c.dataset.e)
    };
  }
  window.saveSettings = async () => {
    try { await post('/api/settings', collectSettings()); toast('设置已保存'); loadSettings(); }
    catch (e) { toast('保存失败：' + e.message); }
  };
  window.genApiKey = async () => {
    try { await post('/api/settings', { ...collectSettings(), genApiKey: true, keyName: $('#setKeyName').value.trim() || '开放接口密钥' }); $('#setKeyName').value = ''; toast('已生成 API 密钥，请立即复制保存'); loadSettings(); }
    catch (e) { toast('生成失败：' + e.message); }
  };
  window.delApiKey = async id => {
    if (!confirm('确定吊销该密钥？')) return;
    try { await post('/api/settings', { ...collectSettings(), delApiKeyId: id }); toast('密钥已吊销'); loadSettings(); }
    catch (e) { toast('操作失败：' + e.message); }
  };
  window.loadPowerSchedule = async () => {
    const code = $('#pwDev')?.value; if (!code) return;
    try {
      const r = await get('/api/device/power-schedule');
      const ps = r.schedules?.[code];
      $('#pwEnabled').checked = !!(ps && ps.enabled);
      $('#pwOn').value = ps?.onTime || '08:00';
      $('#pwOff').value = ps?.offTime || '22:00';
    } catch (e) {}
  };
  window.savePowerSchedule = async () => {
    const code = $('#pwDev')?.value; if (!code) return;
    try { await post('/api/device/power-schedule', { code, enabled: $('#pwEnabled').checked, onTime: $('#pwOn').value, offTime: $('#pwOff').value }); toast('定时开关机已保存'); }
    catch (e) { toast('保存失败：' + e.message); }
  };
  async function get(path) { return api(path); }

  initAuth();
  load();
  setInterval(() => { if (!editing) load(); }, 8000);
})();
