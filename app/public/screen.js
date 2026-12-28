/* MediaWall 大屏播放端 — 零依赖，支持单屏与多窗口分屏 */
(function () {
  const $ = s => document.querySelector(s);
  const stage = $('#stage');
  const stageBg = $('#stageBg');
  let code = new URLSearchParams(location.search).get('code') || localStorage.getItem('mw_code');
  let state = null, urgentTimer = null, online = false, playlistKey = '';
  let players = [], currentPl = null, activeUrgentKey = null;
  let urgentPlayers = [], urgentBgPlayer = { hls: null, onStreamFail: null };
  let stageBgAsset = null; // 当前节目背景素材，供窗口内媒体模糊底复用
  let ctrl = { volume: 100, playing: true, power: 'on', paused: false }; // 远程控制状态
  const CACHE_KEY = 'mw_offline_state_' + (code || 'anon');

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2500);
  }
  // 设备码、媒体名称、进度条 5 秒无操作后淡出，仅保留右上角时间和在线状态
  let idleTimer = null;
  function wake() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => document.body.classList.add('idle'), 5000);
  }
  // 仅主动交互才唤醒；不监听 mousemove，避免鼠标移动时 5 秒计时不断重置导致状态栏常驻
  ['touchstart', 'keydown', 'click'].forEach(ev => window.addEventListener(ev, wake, { passive: true }));
  async function api(path, options) {
    const r = await fetch(path, options);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  function post(path, body) {
    return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  }
  // 播出证明：每条媒体开始/结束播放时上报，失败静默、不影响播放
  function reportLog(action, body) {
    try { post('/api/playlog', { action, code, ...body }).catch(() => {}); } catch (e) {}
  }
  function setOnline(v) {
    online = v;
    $('#netText').textContent = v ? '在线 · SSE' : '离线 · 缓存播放';
    $('#dot').classList.toggle('off', !v);
    $('#offlineOverlay').classList.toggle('show', !v && !state?.playlist);
  }

  /* ---------- 单个播放窗口：独立轮播 ---------- */
  function WindowPlayer(container, opts) {
    this.container = container;
    this.opts = opts || {};
    this.queue = []; this.index = 0;
    this.itemTimer = null; this.tickTimer = null; this.raf = null; this.video = null;
    this.clockTimer = null; this.weatherTimer = null; this.dataTimer = null;
    this.hls = null; this.liveRotate = null;
    this.logId = null; this.logStart = 0;
    this.winGeom = opts.winGeom || null; // 供远程画面快照还原窗口位置与边框
    this.noLog = !!opts.noLog; // 插播层不污染正常播出证明
  }
  WindowPlayer.prototype.endLog = function () {
    if (this.logId && !this.noLog) {
      reportLog('end', { logId: this.logId, durationMs: Date.now() - this.logStart });
      this.logId = null; this.logStart = 0;
    }
    this.logId = null; this.logStart = 0;
  };
  WindowPlayer.prototype.cleanup = function () {
    this.endLog();
    clearTimeout(this.itemTimer); clearInterval(this.tickTimer);
    clearInterval(this.clockTimer); clearInterval(this.weatherTimer); clearInterval(this.dataTimer);
    clearInterval(this.liveRotate); this.liveRotate = null;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = null; }
    if (this.hls) { try { this.hls.destroy(); } catch (e) {} this.hls = null; }
    if (this.video) { try { this.video.pause(); } catch (e) {} this.video.remove(); this.video = null; }
    this.onStreamFail = null;
    this.container.innerHTML = '';
  };
  // 挂载播放流：m3u8 优先用本地 hls.js，其余直接给 video.src（holder 持有 hls 实例与 onStreamFail 回调）
  function attachStreamTo(video, url, holder) {
    if (holder.hls) { try { holder.hls.destroy(); } catch (e) {} holder.hls = null; }
    video.removeAttribute('src');
    const isHls = /\.m3u8(\?|$)/i.test(url);
    if (isHls && window.Hls && Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: true, liveSyncDurationCount: 3 });
      hls.loadSource(url); hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); });
      hls.on(Hls.Events.ERROR, (e, data) => {
        if (data && data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else { try { hls.destroy(); } catch (er) {} holder.hls = null; if (holder.onStreamFail) holder.onStreamFail(); }
        }
      });
      holder.hls = hls;
    } else {
      video.src = url;
      video.play().catch(() => {});
    }
  }
  WindowPlayer.prototype.attachStream = function (video, url) { attachStreamTo(video, url, this); };
  WindowPlayer.prototype.setQueue = function (items) {
    this.queue = items || []; this.index = 0; this.play();
  };
  WindowPlayer.prototype.next = function () {
    this.index = (this.index + 1) % Math.max(1, this.queue.length);
    this.play();
  };
  WindowPlayer.prototype.runProgress = function (seconds, barEl) {
    clearInterval(this.tickTimer);
    const start = Date.now();
    if (barEl) barEl.style.width = '0%';
    if (this.opts.onProgress) this.opts.onProgress(0);
    this.tickTimer = setInterval(() => {
      if (!seconds) return;
      const pct = Math.min(100, (Date.now() - start) / (seconds * 1000) * 100);
      if (barEl) barEl.style.width = pct + '%';
      if (this.opts.onProgress) this.opts.onProgress(pct);
    }, 100);
  };
  WindowPlayer.prototype.applyMediaStyle = function (el, item, isVideo, mediaDiv) {
    const fit = item.fit || 'cover';
    el.style.objectFit = fit === 'stretch' ? 'fill' : fit;
    const full = (fit === 'cover' || fit === 'stretch');
    if (full) {
      el.style.width = '100%'; el.style.height = '100%';
      el.style.maxWidth = 'none'; el.style.maxHeight = 'none';
      // 单屏 .media 默认左右各 6.5% 留白，铺满类填充需去掉，否则宽度无法铺满
      if (mediaDiv) mediaDiv.style.padding = '0';
    } else {
      el.style.maxWidth = '100%'; el.style.maxHeight = '100%';
    }
    const ratio = item.ratio || 'auto';
    if (ratio !== 'auto' && ratio.includes(':')) {
      const [rw, rh] = ratio.split(':').map(Number);
      el.style.aspectRatio = rw + ' / ' + rh;
      if (rw >= rh) { el.style.width = '100%'; el.style.height = 'auto'; el.style.maxHeight = '100%'; }
      else { el.style.height = '100%'; el.style.width = 'auto'; el.style.maxWidth = '100%'; }
    }
    if (isVideo) el.style.zIndex = '2';
  };
  WindowPlayer.prototype.applyBg = function (div, item, cls) {
    if (item.bgBlur === false) {
      div.style.background = '#0b1220';
      const bg = document.createElement('div'); bg.className = 'artbg ' + cls;
      bg.style.display = 'none'; div.appendChild(bg);
    } else if (stageBgAsset && stageBgAsset.uri) {
      // 节目已设背景：窗口内「模糊底」使用同一背景素材，让背景在窗口留白处真实可见
      const a = stageBgAsset;
      const layer = document.createElement('div');
      layer.className = 'artbg';
      layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;filter:blur(26px);transform:scale(1.1)';
      if (a.type === 'IMAGE') {
        layer.innerHTML = '<img src="' + a.uri + '" style="width:100%;height:100%;object-fit:cover;display:block"/>';
      } else if (a.type === 'VIDEO_FILE' || a.type === 'VIDEO_LINK' || a.type === 'LIVE_SOURCE') {
        let url = a.uri;
        if (a.type === 'LIVE_SOURCE') {
          const chs = a.channels || [];
          const i = Math.min(Math.max(0, Number(a.liveCfg?.defaultIndex) || 0), Math.max(0, chs.length - 1));
          url = chs[i] ? chs[i].url : '';
        }
        if (url) {
          const v = document.createElement('video');
          v.autoplay = true; v.muted = true; v.loop = true; v.playsInline = true;
          v.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
          v.src = url; v.play().catch(() => {});
          layer.appendChild(v);
        }
      }
      div.appendChild(layer);
    } else {
      div.innerHTML = '<div class="artbg ' + cls + '"><div class="grid"></div></div>';
    }
  };
  WindowPlayer.prototype.fallbackVideo = function (container, title, subtitle) {
    const c = document.createElement('canvas'); c.className = 'fallback-video';
    container.appendChild(c);
    const ctx = c.getContext('2d'); let t = 0;
    const self = this;
    const draw = () => {
      const w = c.width = c.clientWidth, h = c.height = c.clientHeight;
      if (!w || !h) { self.raf = requestAnimationFrame(draw); return; }
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#1a0b2e'); g.addColorStop(.5, '#3b1d63'); g.addColorStop(1, '#6d28d9');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 4; i++) {
        const x = w * (.62 + .08 * Math.sin(t / 60 + i));
        const y = h * (.35 + .12 * Math.cos(t / 75 + i));
        const r = Math.min(w, h) * (.18 + .04 * Math.sin(t / 90 + i));
        const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, ['#f472b6', '#818cf8', '#22d3ee', '#fbbf24'][i] + 'cc');
        rg.addColorStop(1, 'transparent'); ctx.fillStyle = rg;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.max(14, w * .035) + 'px Microsoft YaHei,Arial';
      ctx.fillText(title, w * .07, h * .48);
      ctx.fillStyle = 'rgba(255,255,255,.65)'; ctx.font = Math.max(10, w * .016) + 'px Microsoft YaHei,Arial';
      ctx.fillText(subtitle, w * .07, h * .56);
      t++; self.raf = requestAnimationFrame(draw);
    };
    draw();
  };
  WindowPlayer.prototype.play = function () {
    this.cleanup();
    const self = this;
    const item = this.queue[this.index];
    const bar = this.opts.showProgress ? document.createElement('div') : null;
    if (!item || !item.asset) {
      this.container.innerHTML = '<div class="media show"><div class="artbg a"><div class="grid"></div></div><div class="copy"><div class="kicker">MEDIAWALL</div><h2>等待节目下发</h2><p>设备码 ' + code + '</p></div></div>';
      if (this.opts.onCaption) this.opts.onCaption('等待节目下发', '设备码 ' + code, '', [], 0);
      return;
    }
    const a = item.asset;
    // 开始播放上报（播出证明）
    if (!this.noLog) {
      this.logId = String(Date.now()) + '_' + Math.random().toString(36).slice(2, 8);
      this.logStart = Date.now();
      reportLog('start', {
        logId: this.logId, playlistId: state?.playlist?.id || '', playlistName: state?.playlist?.name || '',
        assetId: a.id, assetName: a.name, assetType: a.type, windowId: this.opts.windowId || ''
      });
    }
    // duration === 0 表示「关闭轮播」：常驻显示，不自动切到下一条
    const dur = (item.duration === 0) ? 0 : (Number(item.duration) || a.duration || 8);
    const typeName = { IMAGE: '图片', VIDEO_FILE: '视频', VIDEO_LINK: '视频链接', LIVE_SOURCE: '直播源', TEXT: '字幕', TICKER: '跑马灯', WEATHER_CLOCK: '天气时钟' }[a.type] || a.type;
    if (this.opts.onCaption) {
      const nextName = this.queue.length > 1 ? (this.queue[(this.index + 1) % this.queue.length].asset?.name || '') : '';
      this.opts.onCaption(a.name, '第 ' + (this.index + 1) + ' / ' + this.queue.length + ' 条 · ' + typeName + ' · ' + (state?.playlist?.name || ''),
        nextName, this.queue.map(x => x.asset?.name || ''), this.index);
    }
    if (this.opts.showName) {
      const name = document.createElement('div'); name.className = 'wname'; name.textContent = a.name;
      this.container.appendChild(name);
    }
    if (bar) { bar.className = 'wprog'; bar.innerHTML = '<b></b>'; this.container.appendChild(bar); }
    const barEl = bar ? bar.querySelector('b') : null;
    // 统一轮播调度：dur=0（关闭轮播）时只显示进度条为 0，不设定时器
    const scheduleAuto = () => {
      if (dur <= 0) { this.runProgress(0, barEl); return; }
      this.runProgress(dur, barEl);
      this.itemTimer = setTimeout(() => self.next(), dur * 1000);
    };

    if (a.type === 'WEATHER_CLOCK') {
      // 节目单条目级背景/透明度优先，覆盖素材库默认，互不影响各屏幕
      const cfg = { ...(a.widget || {}), ...(item.widgetStyle || {}) };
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
      const st = WIDGET_STYLES[cfg.bg] || WIDGET_STYLES.dark;
      const ins = st.inset ? 'left:' + st.inset + ';top:' + st.inset + ';right:' + st.inset + ';bottom:' + st.inset + ';' : 'inset:0;';
      const opacity = Math.min(1, Math.max(0.2, (Number(cfg.opacity) || 100) / 100));
      const boxStyle = 'position:absolute;' + ins + 'background:' + st.bg + ';' +
        (st.border ? 'border:' + st.border + ';' : '') +
        (st.radius ? 'border-radius:' + st.radius + ';' : '') +
        (st.shadow ? 'box-shadow:' + st.shadow + ';' : '') +
        (st.blur ? 'backdrop-filter:' + st.blur + ';-webkit-backdrop-filter:' + st.blur + ';' : '') +
        'opacity:' + opacity + ';container-type:inline-size;display:flex;align-items:center;justify-content:center;padding:0 5%';
      const color = cfg.color || '#ffffff';
      const size = (Number(cfg.size) || 8) + 'cqw';
      const div = document.createElement('div'); div.className = 'media show';
      // 透明背景时外层不加深色底，让节目背景/窗口底透出来，避免「透明变全黑」
      div.style.cssText = (cfg.bg === 'none' ? 'background:transparent' : 'background:#0b1220') + ';container-type:inline-size';
      const box = document.createElement('div'); box.style.cssText = boxStyle;
      const wx = { city: cfg.city || '', text: cfg.weather || '', temp: cfg.temp || '' };
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;flex-direction:' + (cfg.layout === 'v' ? 'column' : 'row') + ';align-items:center;justify-content:center;gap:' + (Number(cfg.size) || 8) * 0.6 + 'cqw;color:' + color + ';text-align:' + (cfg.layout === 'v' ? 'center' : 'left') + ';width:100%';
      const clockBox = document.createElement('div');
      clockBox.style.cssText = 'font-size:' + size + ';font-weight:800;line-height:1.05;letter-spacing:.02em;font-variant-numeric:tabular-nums';
      const timeText = document.createTextNode(''); clockBox.appendChild(timeText);
      const dateEl = document.createElement('div');
      dateEl.style.cssText = 'font-size:' + (Number(cfg.size) || 8) * 0.28 + 'cqw;opacity:.72;margin-top:.4em;font-weight:500;letter-spacing:.08em';
      clockBox.appendChild(dateEl);
      const wxBox = document.createElement('div');
      wxBox.style.cssText = 'display:flex;flex-direction:column;gap:.2em;font-size:' + (Number(cfg.size) || 8) * 0.34 + 'cqw;opacity:.9';
      wrap.appendChild(clockBox); wrap.appendChild(wxBox); box.appendChild(wrap); div.appendChild(box);
      this.container.appendChild(div);
      const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
      const WMO = { 0: '晴 ☀️', 1: '多云 ⛅', 2: '多云 ⛅', 3: '阴 ☁️', 45: '雾 🌫️', 48: '雾 🌫️', 51: '小雨 🌦️', 53: '小雨 🌦️', 55: '中雨 🌧️', 61: '小雨 🌧️', 63: '中雨 🌧️', 65: '大雨 🌧️', 71: '小雪 ❄️', 73: '中雪 ❄️', 75: '大雪 ❄️', 80: '阵雨 🌦️', 81: '阵雨 🌧️', 82: '暴雨 ⛈️', 95: '雷阵雨 ⛈️', 96: '雷阵雨 ⛈️', 99: '雷阵雨 ⛈️' };
      const renderClock = () => {
        const d = new Date();
        let h = d.getHours();
        const ap = h >= 12 ? 'PM' : 'AM';
        if (cfg.hour12) h = h % 12 || 12;
        const pad = n => String(n).padStart(2, '0');
        const t = pad(h) + ':' + pad(d.getMinutes()) + (cfg.showSeconds === false ? '' : ':' + pad(d.getSeconds()));
        timeText.nodeValue = t + (cfg.hour12 ? ' ' + ap : '');
        dateEl.textContent = cfg.showDate === false ? '' : (d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '  ' + WEEK[d.getDay()]);
      };
      const renderWx = () => {
        const parts = (wx.text || '').trim().split(/\s+/).filter(Boolean);
        const icon = parts.length > 1 ? parts[parts.length - 1] : '';
        const desc = parts.length > 1 ? parts.slice(0, -1).join(' ') : (wx.text || '');
        const line = [wx.city, desc, wx.temp].filter(Boolean).join(' · ');
        wxBox.innerHTML = line ? (icon ? '<div style="font-size:2em;line-height:1">' + icon + '</div>' : '') + '<div>' + line + '</div>' : '';
      };
      const loadWeather = async () => {
        if (!cfg.auto || !wx.city) return;
        try {
          const g = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(wx.city) + '&count=1&language=zh&format=json')).json();
          const loc = g.results && g.results[0]; if (!loc) return;
          const w = await (await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + loc.latitude + '&longitude=' + loc.longitude + '&current=temperature_2m,weather_code&timezone=auto')).json();
          const cur = w.current; if (!cur) return;
          wx.text = WMO[cur.weather_code] || wx.text;
          wx.temp = Math.round(cur.temperature_2m) + '°C';
          renderWx();
        } catch (e) { /* 离线时保留手动天气 */ }
      };
      renderClock(); renderWx(); loadWeather();
      this.clockTimer = setInterval(renderClock, 1000);
      if (cfg.auto) this.weatherTimer = setInterval(loadWeather, 600000);
      scheduleAuto();
    } else if (a.type === 'TICKER') {
      const cfg = a.ticker || {};
      const bgMap = {
        dark: 'linear-gradient(120deg,#0b1220,#1e293b)',
        purple: 'linear-gradient(120deg,#1a0b2e,#6d28d9)',
        blue: 'linear-gradient(120deg,#0f2027,#1d4ed8)',
        green: 'linear-gradient(120deg,#052e2b,#0f766e)',
        none: 'transparent'
      };
      const bg = bgMap[cfg.bg] || bgMap.dark;
      const color = cfg.color || '#ffffff';
      const size = (Number(cfg.size) || 5) + 'cqw';
      const fw = cfg.bold === false ? '400' : '800';
      const durSec = Number(cfg.speed) || dur || 15;
      const esc = String(a.uri || a.name || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>');
      const div = document.createElement('div'); div.className = 'media show';
      div.style.cssText = 'background:' + bg + ';container-type:inline-size;padding:0';
      let inner;
      if (cfg.mode === 'static') {
        inner = '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:0 4%;color:' + color + ';font-size:' + size + ';font-weight:' + fw + '">' + esc + '</div>';
      } else if (cfg.mode === 'vertical') {
        inner = '<div style="position:absolute;inset:0;overflow:hidden"><div style="position:absolute;left:0;right:0;top:100%;text-align:center;color:' + color + ';font-size:' + size + ';font-weight:' + fw + ';animation:tk-up ' + durSec + 's linear infinite">' + esc + '</div></div>';
      } else {
        const rev = cfg.dir === 'right' ? ';animation-direction:reverse' : '';
        inner = '<div style="position:absolute;inset:0;overflow:hidden;display:flex;align-items:center"><div style="display:flex;white-space:nowrap;color:' + color + ';font-size:' + size + ';font-weight:' + fw + ';animation:tk-scroll ' + durSec + 's linear infinite' + rev + '"><span style="padding-right:3em">' + esc + '</span><span style="padding-right:3em">' + esc + '</span></div></div>';
      }
      div.innerHTML = inner;
      this.container.appendChild(div);
      scheduleAuto();
    } else if (a.type === 'WEB_PAGE') {
      const cfg = a.webCfg || {};
      const div = document.createElement('div'); div.className = 'media show';
      div.style.cssText = 'background:' + (cfg.transparent ? 'transparent' : '#0b1220') + ';container-type:inline-size;padding:0';
      const frame = document.createElement('iframe');
      frame.src = cfg.url || a.uri || '';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
      frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;background:' + (cfg.transparent ? 'transparent' : '#fff');
      div.appendChild(frame); this.container.appendChild(div);
      scheduleAuto();
    } else if (a.type === 'DATA_SOURCE') {
      const cfg = a.dataCfg || {};
      const div = document.createElement('div'); div.className = 'media show';
      div.style.cssText = 'background:linear-gradient(120deg,#0b1220,#1e293b);container-type:inline-size;padding:0';
      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2cqw;color:#fff;padding:0 6%';
      div.appendChild(box); this.container.appendChild(div);
      const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const render = (data) => {
        if (!data || data.error) { box.innerHTML = '<div style="font-size:3cqw;opacity:.6">' + esc((data && data.error) || '数据源加载中…') + '</div>'; return; }
        if (cfg.kind === 'weather') {
          const items = [
            ['温度', (data.temp ?? '--') + '°C'], ['天气', data.weather || '--'],
            ['体感', (data.feels ?? '--') + '°C'], ['湿度', (data.humidity ?? '--') + '%'], ['风速', (data.wind ?? '--') + ' km/h']
          ];
          box.innerHTML = '<div style="font-size:3cqw;font-weight:700;letter-spacing:.05em">' + esc(data.city || cfg.city) + '</div>' +
            '<div style="font-size:9cqw;font-weight:800;line-height:1">' + esc(data.temp ?? '--') + '<span style="font-size:4cqw">°C</span> ' + esc(data.weather || '') + '</div>' +
            '<div style="display:flex;gap:3cqw;font-size:2.6cqw;opacity:.8">' + items.slice(2).map(([k, v]) => '<span>' + k + ' ' + esc(v) + '</span>').join('') + '</div>';
        } else {
          const fields = cfg.fields && cfg.fields.length ? cfg.fields : Object.keys(data).slice(0, 6);
          const cards = fields.map(k => {
            const v = data[k];
            const val = typeof v === 'object' ? JSON.stringify(v).slice(0, 40) : String(v ?? '--');
            return '<div style="background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.16);border-radius:1.5cqw;padding:2cqw 3cqw;min-width:18cqw;text-align:center"><div style="font-size:2cqw;opacity:.7">' + esc(k) + '</div><div style="font-size:4.5cqw;font-weight:800;margin-top:.4em">' + esc(val) + '</div></div>';
          }).join('');
          box.innerHTML = (cfg.title ? '<div style="font-size:3cqw;font-weight:700">' + esc(cfg.title) + '</div>' : '') +
            '<div style="display:flex;flex-wrap:wrap;gap:2cqw;justify-content:center">' + (cards || '<div style="opacity:.6">无数据</div>') + '</div>';
        }
      };
      const load = async () => {
        try {
          const url = cfg.kind === 'json' && cfg.url ? '/api/data/json?url=' + encodeURIComponent(cfg.url) : '/api/data/weather?city=' + encodeURIComponent(cfg.city || '北京');
          render(await (await fetch(url)).json());
        } catch (e) { render({ error: '数据源暂不可用' }); }
      };
      load();
      this.dataTimer = setInterval(load, Math.min(600, Math.max(10, Number(cfg.refreshSec) || 60)) * 1000);
      scheduleAuto();
    } else if (a.type === 'IMAGE') {
      const div = document.createElement('div'); div.className = 'media show';
      this.applyBg(div, item, 'b');
      const img = document.createElement('img');
      img.src = a.uri; img.onerror = () => { img.style.display = 'none'; };
      img.style.cssText = 'position:relative;z-index:2;max-width:100%;max-height:100%;object-fit:contain';
      this.applyMediaStyle(img, item, false, div);
      div.appendChild(img); this.container.appendChild(div);
      scheduleAuto();
    } else if (a.type === 'LIVE_SOURCE') {
      const channels = (a.channels || []).filter(c => c && c.url);
      const cfg = a.liveCfg || {};
      if (!channels.length) {
        this.fallbackVideo(this.container, a.name, '直播源暂无频道');
        this.runProgress(0, barEl);
        return;
      }
      const div = document.createElement('div'); div.className = 'media show';
      this.applyBg(div, item, 'c');
      this.container.appendChild(div);
      const video = document.createElement('video');
      video.autoplay = true; video.muted = item.mute !== false; video.playsInline = true;
      video.style.cssText = 'position:relative;z-index:2;width:100%;height:100%;object-fit:contain';
      this.applyMediaStyle(video, item, true, div);
      this.video = video; div.appendChild(video);
      const ensureVideo = () => {
        if (!video.isConnected) {
          div.querySelectorAll('.fallback-video').forEach(c => c.remove());
          div.appendChild(video);
          this.video = video;
        }
      };
      const linkbar = document.createElement('div'); linkbar.className = 'linkbar live-linkbar'; div.appendChild(linkbar);
      let bar = null;
      if (cfg.showBar !== false) {
        bar = document.createElement('div'); bar.className = 'chbar';
        div.appendChild(bar);
      }
      let cur = Math.min(Math.max(0, Number(cfg.defaultIndex) || 0), channels.length - 1);
      let failed = false;
      // 频道自动轮播同时受「素材库开关」与「节目条目轮播」约束：任一关闭都不自动切台
      const allowRotate = !!cfg.autoRotate && dur > 0 && channels.length > 1;
      const scheduleRotate = sec => {
        clearInterval(this.liveRotate); this.liveRotate = null;
        if (!allowRotate) return;
        this.liveRotate = setInterval(() => switchTo(cur + 1), Math.max(3, Number(sec) || 15) * 1000);
      };
      const switchTo = idx => {
        failed = false;
        cur = (idx + channels.length) % channels.length;
        const ch = channels[cur];
        linkbar.innerHTML = '<i></i>' + ch.name + ' · ' + ch.url;
        if (bar) {
          Array.from(bar.querySelectorAll('.ch')).forEach((b, i) => b.classList.toggle('on', i === cur));
          const onBtn = bar.querySelector('.ch.on');
          if (onBtn && onBtn.scrollIntoView) onBtn.scrollIntoView({ block: 'nearest' });
        }
        if (this.opts.onCaption) this.opts.onCaption(a.name + ' · ' + ch.name, '第 ' + (cur + 1) + ' / ' + channels.length + ' 频道 · ' + typeName, '', [], cur);
        ensureVideo();
        video.onerror = null; // 切换流期间忽略旧流的 error
        this.attachStream(video, ch.url);
        video.onerror = () => { if (this.onStreamFail) this.onStreamFail(); };
      };
      if (bar) {
        const tag = document.createElement('span'); tag.className = 'ch-tag'; tag.textContent = '频道';
        bar.appendChild(tag);
        channels.forEach((ch, i) => {
          const btn = document.createElement('button'); btn.className = 'ch'; btn.type = 'button';
          const no = document.createElement('span'); no.className = 'ch-no'; no.textContent = String(i + 1).padStart(2, '0');
          const nm = document.createElement('span'); nm.className = 'ch-name'; nm.textContent = ch.name || ('频道 ' + (i + 1));
          btn.appendChild(no); btn.appendChild(nm);
          btn.onclick = ev => { ev.stopPropagation(); switchTo(i); wake(); };
          bar.appendChild(btn);
        });
      }
      this.onStreamFail = () => {
        if (failed || !video.isConnected) return;
        failed = true;
        video.remove(); this.video = null;
        this.fallbackVideo(div, channels[cur]?.name || a.name, '直播信号不可用 · 可在频道条切换其他频道');
        scheduleRotate(8);
      };
      video.onerror = () => { if (this.onStreamFail) this.onStreamFail(); };
      switchTo(cur);
      this.runProgress(0, barEl);
      scheduleRotate(cfg.rotateSec);
    } else if (a.type === 'VIDEO_FILE' || a.type === 'VIDEO_LINK') {
      const div = document.createElement('div'); div.className = 'media show';
      this.applyBg(div, item, 'c');
      this.container.appendChild(div);
      if (a.uri === '/assets/demo') {
        this.fallbackVideo(div, a.name, '视频播放演示 · 实际 App 使用 Media3 ExoPlayer');
        scheduleAuto();
      } else {
        const video = document.createElement('video');
        video.src = a.uri; video.autoplay = true; video.muted = item.mute !== false; video.playsInline = true;
        video.style.cssText = 'position:relative;z-index:2;max-width:100%;max-height:100%;object-fit:contain';
        this.applyMediaStyle(video, item, true, div);
        this.video = video; div.appendChild(video);
        if (a.type === 'VIDEO_LINK') {
          const linkbar = document.createElement('div'); linkbar.className = 'linkbar';
          linkbar.innerHTML = '<i></i>' + a.uri; div.appendChild(linkbar);
        }
        let done = false;
        const finish = () => { if (done) return; done = true; self.cleanup(); self.next(); };
        if (dur === 0) { video.loop = true; } else { video.onended = finish; }
        video.onerror = () => { if (done) return; done = true; video.remove(); self.video = null; self.fallbackVideo(div, a.name, '链接不可用 · 已跳过并记录异常'); self.itemTimer = setTimeout(() => self.next(), 3000); };
        video.play().catch(() => {});
        this.runProgress(0, barEl);
        if (a.type === 'VIDEO_LINK' && dur > 0) this.itemTimer = setTimeout(() => { if (!done) { done = true; finish(); } }, dur * 1000);
      }
    } else {
      const div = document.createElement('div'); div.className = 'media show';
      div.innerHTML = '<div class="artbg a"><div class="grid"></div></div><div class="copy"><div class="kicker">NOTICE</div><h2>' + (a.name || '公告') + '</h2><p>' + (a.uri || '') + '</p></div>';
      this.container.appendChild(div);
      scheduleAuto();
    }
  };

  // 按节目/设备的屏幕参数（分辨率/屏幕比例/横竖屏）计算目标画面比例，居中显示，避免拉伸变形
  let stageRatio = 19 / 9;
  function parseRatio(screen) {
    if (!screen) return null;
    const res = String(screen.resolution || '').trim().toLowerCase().replace(/[×x*]/g, 'x');
    const m = res.match(/^(\d+)x(\d+)$/);
    if (m && +m[2] > 0) return +m[1] / +m[2];
    const r = String(screen.screenRatio || '').trim();
    const rm = r.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (rm && +rm[2] > 0) return +rm[1] / +rm[2];
    return screen.orientation === 'portrait' ? 9 / 16 : 19 / 9;
  }
  function fitStage() {
    const vw = window.innerWidth, vh = window.innerHeight, vr = vw / vh;
    let w, h, left, top;
    if (Math.abs(stageRatio - vr) < 0.02) { w = vw; h = vh; left = 0; top = 0; }
    else if (stageRatio > vr) { w = vw; h = vw / stageRatio; left = 0; top = (vh - h) / 2; }
    else { h = vh; w = vh * stageRatio; top = 0; left = (vw - w) / 2; }
    [stage, stageBg].forEach(el => {
      el.style.left = left + 'px'; el.style.top = top + 'px';
      el.style.width = w + 'px'; el.style.height = h + 'px';
      el.style.right = 'auto'; el.style.bottom = 'auto';
    });
    fitUrgentStage(left, top, w, h);
  }
  function fitUrgentStage(left, top, w, h) {
    const el = $('#urgentCanvas'); if (!el) return;
    if (left === undefined) return;
    el.style.left = left + 'px'; el.style.top = top + 'px';
    el.style.width = w + 'px'; el.style.height = h + 'px';
    el.style.right = 'auto'; el.style.bottom = 'auto';
  }
  function applyScreenFit() {
    const target = state?.playlist?.screen || state?.screen;
    stageRatio = parseRatio(target) || 19 / 9;
    fitStage();
  }
  window.addEventListener('resize', fitStage);

  function stopAllPlayers() { players.forEach(p => p.cleanup()); players = []; }
  // 节目背景：使用素材库资源铺在画面底层，支持图片/视频/视频链接/直播源 + 填充/模糊/暗度
  let bgPlayer = { hls: null, onStreamFail: null };
  function renderStageBg(pl) {
    if (bgPlayer.hls) { try { bgPlayer.hls.destroy(); } catch (e) {} bgPlayer.hls = null; }
    bgPlayer.onStreamFail = null;
    stageBg.innerHTML = '';
    stageBgAsset = null;
    document.body.classList.remove('has-bg');
    const bg = pl && pl.bg;
    const a = bg && bg.asset;
    if (!a || !a.uri) return;
    if (!['IMAGE', 'VIDEO_FILE', 'VIDEO_LINK', 'LIVE_SOURCE'].includes(a.type)) return;
    stageBgAsset = a;
    document.body.classList.add('has-bg');
    const fit = bg.fit || 'cover';
    const objFit = fit === 'stretch' ? 'fill' : fit;
    const blur = Number(bg.blur) || 0;
    const dim = Number(bg.dim) || 0;
    const layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;inset:0;overflow:hidden' + (blur > 0 ? ';filter:blur(' + blur + 'px);transform:scale(1.08)' : '');
    if (a.type === 'IMAGE') {
      const img = document.createElement('img');
      img.src = a.uri;
      img.style.cssText = 'width:100%;height:100%;object-fit:' + objFit + ';display:block';
      layer.appendChild(img);
    } else if (a.type === 'VIDEO_FILE' || a.type === 'VIDEO_LINK' || a.type === 'LIVE_SOURCE') {
      let url = a.uri;
      if (a.type === 'LIVE_SOURCE') {
        const chs = a.channels || [];
        const i = Math.min(Math.max(0, Number(a.liveCfg?.defaultIndex) || 0), Math.max(0, chs.length - 1));
        url = chs[i] ? chs[i].url : '';
      }
      if (url) {
        const video = document.createElement('video');
        video.autoplay = true; video.muted = true; video.loop = true; video.playsInline = true;
        video.style.cssText = 'width:100%;height:100%;object-fit:' + objFit + ';display:block';
        layer.appendChild(video);
        attachStreamTo(video, url, bgPlayer);
      }
    } else return; // 跑马灯/天气时钟不做背景
    stageBg.appendChild(layer);
    if (dim > 0) {
      const shade = document.createElement('div');
      shade.style.cssText = 'position:absolute;inset:0;background:rgba(0,0,0,' + (dim / 100) + ');pointer-events:none';
      stageBg.appendChild(shade);
    }
  }
  function renderPlaylist(pl, force) {
    stopAllPlayers();
    currentPl = pl;
    applyScreenFit();
    renderStageBg(pl);
    const layout = pl?.layout;
    const wins = (layout && layout.mode === 'multi' && (layout.windows || []).length) ? layout.windows : null;
    if (wins) {
      document.body.classList.add('multi-mode');
      stage.innerHTML = '<div class="multi-stage"></div>';
      const ms = stage.querySelector('.multi-stage');
      wins.forEach(w => {
        const win = document.createElement('div'); win.className = 'win';
        win.style.left = w.x + '%'; win.style.top = w.y + '%';
        win.style.width = w.w + '%'; win.style.height = w.h + '%';
        ms.appendChild(win);
        const b = w.border;
        if (b && b.on) {
          const frame = document.createElement('div'); frame.className = 'win-frame';
          frame.style.left = w.x + '%'; frame.style.top = w.y + '%';
          frame.style.width = w.w + '%'; frame.style.height = w.h + '%';
          const bw = Math.min(20, Math.max(1, Number(b.width) || 4));
          frame.style.borderWidth = bw + 'px';
          frame.style.borderStyle = 'solid';
          frame.style.borderColor = b.type === 'gradient' ? 'transparent' : (b.color || '#3b82f6');
          if (b.type === 'gradient') frame.style.borderImage = 'linear-gradient(' + (Number(b.angle) || 135) + 'deg,' + (b.color || '#3b82f6') + ',' + (b.color2 || '#8b5cf6') + ') 1';
          ms.appendChild(frame);
        }
        const p = new WindowPlayer(win, { showName: true, showProgress: true, windowId: w.id, winGeom: { x: w.x, y: w.y, w: w.w, h: w.h, border: b } });
        const items = (w.items && w.items.some(i => i.asset)) ? w.items
          : ((pl.windows || []).find(x => x.id === w.id)?.items || w.items || []);
        p.setQueue(items);
        players.push(p);
      });
    } else {
      document.body.classList.remove('multi-mode');
      stage.innerHTML = '';
      const p = new WindowPlayer(stage, {
        onCaption: (title, sub, next, names, idx) => {
          $('#capTitle').textContent = title; $('#capSub').textContent = sub;
          $('#nextText').textContent = next ? '下一节目：' + next : '';
          $('#dots').innerHTML = names.map((_, i) => '<i class="' + (i === idx ? 'on' : '') + '"></i>').join('');
        },
        onProgress: pct => { $('#bar').style.width = pct + '%'; },
        winGeom: { x: 0, y: 0, w: 100, h: 100, border: null }
      });
      p.setQueue(pl?.items || []);
      players.push(p);
    }
  }

  /* ---------- 远程控制：音量 / 播放暂停停止 / 休眠唤醒 / 清缓存 / 重载 ---------- */
  function applyVolume(vol) {
    const v = Math.min(1, Math.max(0, Number(vol) / 100));
    document.querySelectorAll('video').forEach(el => { el.volume = v; el.muted = v <= 0; });
  }
  function applyControl(action, value) {
    if (action === 'setVolume') { ctrl.volume = Number(value) || 0; applyVolume(ctrl.volume); }
    else if (action === 'pause') { ctrl.paused = true; document.querySelectorAll('video').forEach(el => { try { el.pause(); } catch (e) {} }); }
    else if (action === 'play' || action === 'stop') {
      ctrl.paused = false;
      if (action === 'stop') { players.forEach(p => p.cleanup()); if (currentPl) renderPlaylist(currentPl, true); }
      else document.querySelectorAll('video').forEach(el => { try { el.play().catch(() => {}); } catch (e) {} });
    }
    else if (action === 'powerOff' || action === 'sleep') { ctrl.power = 'off'; $('#powerOverlay').classList.add('show'); document.querySelectorAll('video').forEach(el => { try { el.pause(); } catch (e) {} }); }
    else if (action === 'powerOn' || action === 'wake') { ctrl.power = 'on'; $('#powerOverlay').classList.remove('show'); }
    else if (action === 'clearCache') {
      try { Object.keys(localStorage).filter(k => k.startsWith('mw_offline_state_') && k !== CACHE_KEY).forEach(k => localStorage.removeItem(k)); } catch (e) {}
      if ('caches' in window) caches.keys().then(ks => ks.filter(k => k.startsWith('mw-')).forEach(k => caches.delete(k))).catch(() => {});
    }
    else if (action === 'reload') location.reload();
    post('/api/device/control-state', { code, ctrl }).catch(() => {});
    toast('远程控制：' + action);
  }
  /* ---------- 离线缓存：节目与素材清单落 localStorage，断网续播 ---------- */
  function saveOfflineState(s) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), state: s })); } catch (e) {}
  }
  function loadOfflineState() {
    try { const o = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); return o && o.state ? o.state : null; } catch (e) { return null; }
  }
  function playCached() {
    const cached = loadOfflineState();
    if (!cached || !cached.playlist) return false;
    state = cached;
    const key = cached.playlist.id + ':' + cached.playlist.version;
    if (key !== playlistKey) { playlistKey = key; renderPlaylist(cached.playlist, false); }
    setOnline(false);
    return true;
  }
  /* ---------- 多屏同步：按服务器时间点对齐所有窗口的播放起点 ---------- */
  function syncPlay(msg) {
    const startAt = Number(msg.startAt) || Date.now();
    const delay = Math.max(0, startAt - Date.now());
    toast('同步播放将在 ' + Math.ceil(delay / 1000) + ' 秒后开始');
    setTimeout(() => refresh(true).then(() => {
      if (msg.itemIndex > 0) players.forEach(p => { if (msg.itemIndex < p.queue.length) { p.index = msg.itemIndex; p.play(); } });
      wake();
    }), delay);
  }

  async function boot() {
    if (!code) {
      // 设备码由设备 APP 首次启动生成并永久保存，通过 /screen?code= 传入；不再由服务器自动申领
      $('#codeText').textContent = '未获取设备码';
      $('#bindCode').textContent = '请在设备 APP 首页查看设备码';
      $('#bindOverlay').classList.add('show');
      return;
    }
    $('#codeText').textContent = code; $('#bindCode').textContent = code; $('#offCode').textContent = code;
    $('#disabledCode').textContent = code;
    drawQR($('#qr')); drawQR($('#qr2')); drawQR($('#qr3'));
    // 注册 Service Worker，缓存媒体资源供断网续播
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    wake();
    await refresh(true);
    setInterval(heartbeat, 5000);
    setInterval(() => refresh(false), 10000);
    setInterval(() => { if (state?.playlist) captureSnapshot(); }, 20000); // 自动上报画面快照供后台实时预览
    setTimeout(() => { if (state?.playlist) captureSnapshot(); }, 2500);
    connectSSE();
    heartbeat();
  }
  async function heartbeat() {
    try {
      const r = await post('/api/device/heartbeat', { code });
      if (r.disabled) { $('#disabledOverlay').classList.add('show'); $('#bindOverlay').classList.remove('show'); return; }
      setOnline(true);
      if ($('#bindOverlay').classList.contains('show')) refresh(false);
    } catch (e) {
      // 404 = 设备码未在后台注册；其它 = 网络中断
      if (e && String(e.message).includes('404')) { $('#bindOverlay').classList.add('show'); setOnline(true); }
      else { setOnline(false); if (!state?.playlist) playCached(); }
    }
  }
  let unregistered = false;
  async function refresh(force) {
    if (!code) return;
    try {
      const s = await api('/api/state?code=' + encodeURIComponent(code));
      state = s; setOnline(true); unregistered = false;
      if (s.ctrl) ctrl = s.ctrl;
      if (s.playlist) saveOfflineState(s);
      const disabled = s.status === '停用' || s.disabled;
      $('#disabledOverlay').classList.toggle('show', disabled);
      $('#bindOverlay').classList.remove('show');
      if (disabled) { players.forEach(p => p.cleanup()); if (currentPl) { currentPl = null; } $('#stage').innerHTML = ''; $('#stageBg').style.cssText = ''; $('#caption').classList.remove('hide'); $('#capTitle').textContent = '设备已停用'; $('#capSub').textContent = '请联系管理员在后台启用'; $('#bottom').classList.remove('show'); }
      if (!disabled && s.status !== '离线') $('#offlineOverlay').classList.remove('show');
      const key = s.playlist ? s.playlist.id + ':' + s.playlist.version : 'none';
      if (!disabled && (force || key !== playlistKey)) {
        const changedByPush = !force && key !== playlistKey;
        playlistKey = key;
        renderPlaylist(s.playlist, force);
        if (changedByPush) wake();
      }
      if (disabled) { hideUrgent(); return; }
      if (s.urgent) showUrgent(s.urgent); else hideUrgent();
      if (s.pending) {
        await post('/api/device/ack', { code, commandId: s.pending.commandId, status: 'SUCCESS' });
        toast('已收到新节目，正在切换…');
        wake();
        await refresh(true);
        return;
      }
    } catch (e) {
      if (e && String(e.message).includes('404')) {
        // 设备码尚未在后台注册
        unregistered = true;
        $('#bindOverlay').classList.add('show');
        $('#disabledOverlay').classList.remove('show');
        setOnline(true);
        return;
      }
      setOnline(false);
      if (!state || !state.playlist) playCached(); // 断网且无在线节目时，用缓存节目续播
    }
  }
  function connectSSE() {
    const es = new EventSource('/api/events?code=' + encodeURIComponent(code));
    es.onmessage = async e => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'PUSH') {
          toast('收到推送命令：' + msg.commandId);
          wake();
          await refresh(false);
        } else if (msg.type === 'BOUND') {
          await refresh(true);
        } else if (msg.type === 'DISABLED') {
          await refresh(true);
        } else if (msg.type === 'ENABLED') {
          $('#disabledOverlay').classList.remove('show');
          await refresh(true);
        } else if (msg.type === 'REMOVED') {
          unregistered = true;
          $('#bindOverlay').classList.add('show');
          $('#disabledOverlay').classList.remove('show');
        } else if (msg.type === 'URGENT') {
          if (msg.urgent) showUrgent(msg.urgent); else hideUrgent();
        } else if (msg.type === 'SNAPSHOT_REQUEST') {
          captureSnapshot();
        } else if (msg.type === 'CONTROL') {
          applyControl(msg.action, msg.value);
        } else if (msg.type === 'SYNC_PLAY') {
          syncPlay(msg);
        } else if (msg.type === 'RELOAD') {
          location.reload();
        }
      } catch (err) {}
    };
    es.onerror = () => { /* 轮询兜底 */ };
  }
  /* ---------- 远程画面快照：采集各窗口当前画面与同源媒体缩略图 ---------- */
  function snapThumb(el, maxW) {
    if (!el) return null;
    try {
      let w, h;
      if (el.tagName === 'VIDEO') { w = el.videoWidth; h = el.videoHeight; }
      else if (el.tagName === 'IMG') { w = el.naturalWidth; h = el.naturalHeight; }
      else if (el.tagName === 'CANVAS') { w = el.width; h = el.height; }
      if (!w || !h) return null;
      const scale = Math.min(1, (maxW || 260) / w);
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
      c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.55); // 跨域媒体会抛 SecurityError，外层 catch 回退占位
    } catch (e) { return null; }
  }
  function captureSnapshot() {
    if (!code) return;
    const pl = currentPl;
    const bg = { uri: pl?.bg?.asset?.uri || '', thumb: snapThumb(stageBg.querySelector('img, video'), 320) };
    const wins = players.map(p => {
      const root = p.container;
      const media = root.querySelector('.media.show') || root.querySelector('.media');
      // 只取 .media 直接子元素里的真实媒体，排除 .artbg 模糊底（指向节目背景）
      const visual = (media ? media.querySelector(':scope > img, :scope > video, :scope > canvas') : null)
        || root.querySelector('.fallback-video');
      const item = p.queue[p.index];
      const a = item && item.asset;
      const ch = media && media.querySelector('.ch.on .ch-name');
      const prog = root.querySelector('.wprog b');
      return {
        x: p.winGeom?.x ?? 0, y: p.winGeom?.y ?? 0, w: p.winGeom?.w ?? 100, h: p.winGeom?.h ?? 100,
        border: p.winGeom?.border || null,
        assetName: a?.name || '', assetType: a?.type || '', uri: a?.uri || '',
        channel: ch ? ch.textContent : '',
        progress: prog ? (parseFloat(prog.style.width) || 0) : 0,
        thumb: snapThumb(visual, 260)
      };
    });
    post('/api/device/snapshot', {
      code,
      playlist: pl ? { id: pl.id, name: pl.name, version: pl.version, screen: pl.screen, layout: pl.layout?.mode || 'single' } : null,
      screen: state?.screen || null, bg, windows: wins
    }).catch(() => {});
  }

  /* ---------- 紧急插播：全屏覆盖播放图片/视频/节目，倒计时后恢复 ---------- */
  function stopUrgentPlayers() {
    urgentPlayers.forEach(p => p.cleanup()); urgentPlayers = [];
    if (urgentBgPlayer.hls) { try { urgentBgPlayer.hls.destroy(); } catch (e) {} urgentBgPlayer.hls = null; }
    urgentBgPlayer.onStreamFail = null;
    $('#urgentBg').innerHTML = '';
    $('#urgentCanvas').innerHTML = '';
  }
  function renderUrgentPlaylist(pl) {
    stopUrgentPlayers();
    const ubg = $('#urgentBg'), canvas = $('#urgentCanvas');
    const bg = pl && pl.bg, ba = bg && bg.asset;
    if (ba && ba.uri && ['IMAGE', 'VIDEO_FILE', 'VIDEO_LINK', 'LIVE_SOURCE'].includes(ba.type)) {
      const blur = Number(bg.blur) || 0, dim = Number(bg.dim) || 0;
      const objFit = bg.fit === 'stretch' ? 'fill' : (bg.fit || 'cover');
      const layer = document.createElement('div');
      layer.style.cssText = 'position:absolute;inset:0;overflow:hidden' + (blur > 0 ? ';filter:blur(' + blur + 'px);transform:scale(1.08)' : '');
      if (ba.type === 'IMAGE') {
        const img = document.createElement('img'); img.src = ba.uri;
        img.style.cssText = 'width:100%;height:100%;object-fit:' + objFit + ';display:block'; layer.appendChild(img);
      } else {
        let url = ba.uri;
        if (ba.type === 'LIVE_SOURCE') {
          const chs = ba.channels || [];
          const i = Math.min(Math.max(0, Number(ba.liveCfg?.defaultIndex) || 0), Math.max(0, chs.length - 1));
          url = chs[i] ? chs[i].url : '';
        }
        if (url) {
          const v = document.createElement('video');
          v.autoplay = true; v.muted = true; v.loop = true; v.playsInline = true;
          v.style.cssText = 'width:100%;height:100%;object-fit:' + objFit + ';display:block';
          layer.appendChild(v); attachStreamTo(v, url, urgentBgPlayer);
        }
      }
      ubg.appendChild(layer);
      if (dim > 0) {
        const shade = document.createElement('div');
        shade.style.cssText = 'position:absolute;inset:0;background:rgba(0,0,0,' + (dim / 100) + ');pointer-events:none';
        ubg.appendChild(shade);
      }
    }
    const mkPlayer = (container, items, geom) => {
      const p = new WindowPlayer(container, { showName: true, showProgress: true, noLog: true, winGeom: geom });
      p.setQueue(items); urgentPlayers.push(p);
    };
    const wins = (pl && pl.layout?.mode === 'multi' && (pl.layout.windows || []).length) ? pl.layout.windows : null;
    if (wins) {
      fitUrgentStage(parseFloat(stage.style.left) || 0, parseFloat(stage.style.top) || 0,
        parseFloat(stage.style.width) || window.innerWidth, parseFloat(stage.style.height) || window.innerHeight);
      wins.forEach(w => {
        const win = document.createElement('div'); win.className = 'win';
        win.style.left = w.x + '%'; win.style.top = w.y + '%';
        win.style.width = w.w + '%'; win.style.height = w.h + '%';
        canvas.appendChild(win);
        const b = w.border;
        if (b && b.on) {
          const frame = document.createElement('div'); frame.className = 'win-frame';
          frame.style.left = w.x + '%'; frame.style.top = w.y + '%';
          frame.style.width = w.w + '%'; frame.style.height = w.h + '%';
          const bw = Math.min(20, Math.max(1, Number(b.width) || 4));
          frame.style.borderWidth = bw + 'px'; frame.style.borderStyle = 'solid';
          frame.style.borderColor = b.type === 'gradient' ? 'transparent' : (b.color || '#3b82f6');
          if (b.type === 'gradient') frame.style.borderImage = 'linear-gradient(' + (Number(b.angle) || 135) + 'deg,' + (b.color || '#3b82f6') + ',' + (b.color2 || '#8b5cf6') + ') 1';
          canvas.appendChild(frame);
        }
        mkPlayer(win, w.items || [], { x: w.x, y: w.y, w: w.w, h: w.h, border: b });
      });
    } else {
      canvas.style.left = '0'; canvas.style.top = '0';
      canvas.style.width = '100%'; canvas.style.height = '100%';
      mkPlayer(canvas, (pl && pl.items) || [], { x: 0, y: 0, w: 100, h: 100, border: null });
    }
  }
  function showUrgent(u) {
    const until = (u && u.until) || Date.now() + 15000;
    const key = until + '|' + (u?.kind || 'text') + '|' + (u?.assetId || u?.playlistId || u?.text || '');
    const isText = !u || u.kind === 'text' || (!u.asset && !u.playlist);
    if (key !== activeUrgentKey) {
      activeUrgentKey = key;
      if (isText) {
        stopUrgentPlayers();
        $('#urgentStage').classList.remove('show');
        $('#urgentText').textContent = (u && u.text) || '紧急通知';
        $('#urgentOverlay').classList.add('show');
      } else {
        $('#urgentOverlay').classList.remove('show');
        let pl = null;
        if (u.kind === 'asset' && u.asset) {
          const a = u.asset;
          pl = { name: '插播：' + a.name, layout: { mode: 'single' }, items: [{
            assetId: a.id, duration: a.duration || 0, fit: 'cover', ratio: 'auto', mute: true, bgBlur: true, asset: a
          }] };
        } else if (u.kind === 'playlist' && u.playlist) pl = u.playlist;
        renderUrgentPlaylist(pl);
        $('#urgentStage').classList.add('show');
        wake();
      }
    }
    clearInterval(urgentTimer);
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      $('#urgentCount').textContent = '剩余 ' + left + ' 秒 · 结束后自动恢复原节目';
      $('#urgentCd').textContent = String(left);
      if (left <= 0) { hideUrgent(); if (state) state.urgent = null; }
    };
    tick(); urgentTimer = setInterval(tick, 1000);
  }
  function hideUrgent() {
    clearInterval(urgentTimer);
    activeUrgentKey = null;
    $('#urgentOverlay').classList.remove('show');
    $('#urgentStage').classList.remove('show');
    stopUrgentPlayers();
  }
  function drawQR(el) {
    let html = '';
    for (let y = 0; y < 15; y++) for (let x = 0; x < 15; x++) {
      const finder = (x < 5 && y < 5) || (x > 9 && y < 5) || (x < 5 && y > 9);
      const on = finder
        ? (x === 0 || x === 4 || y === 0 || y === 4 || (x === 2 && y === 2) || (x > 9 && y > 9 && (x === 10 || x === 14 || y === 10 || y === 14)))
        : ((x * 7 + y * 11 + x * y) % 5 < 2);
      html += '<span class="' + (on ? 'on' : '') + '"></span>';
    }
    el.innerHTML = html;
  }
  boot();
})();
