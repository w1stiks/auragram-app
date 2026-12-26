(() => {
  'use strict';

  // ---- Auth & Referral ----
  const qs = new URLSearchParams(location.search);
  let UID = qs.get('uid') || sessionStorage.getItem('md_uid') || '';
  let SIG = qs.get('sig') || sessionStorage.getItem('md_sig') || '';
  const REF = qs.get('ref') || sessionStorage.getItem('md_ref') || '';
  if (UID && SIG) {
    sessionStorage.setItem('md_uid', UID);
    sessionStorage.setItem('md_sig', SIG);
  }
  if (REF) sessionStorage.setItem('md_ref', REF);

  const state = {
    user: null,
    stats: {},
    inventory: [],
    bonuses: {},
    freeCase: { available: true, nextFreeAt: 0 },
    referrals: { count: 0, earned: 0, link: '', list: [] },
    cases: [],
    freeCaseDef: null,
    gifts: [],
    live: [],
    leaderboard: { byWin: [], byBalance: [] },
    filter: 'all',
    topMode: 'win',
    snowOn: true,
    soundOn: localStorage.getItem('md_sound') !== '0',
    spinning: false,
    upgrader: {
      starsBet: 0,
      itemIds: [],
      targetDocId: null,
      fast: false,
      busy: false,
    },
  };

  // ---- Global crash / unhandled rejection guard ----
  window.addEventListener('unhandledrejection', (e) => {
    try { e.preventDefault(); } catch {}
  });

  // ---- Web Audio Synthesizer (strict singleton + node disconnect + throttle) ----
  let audioCtx = null;
  let lastToneAt = 0;
  function playTone(freq, dur = 0.08, type = 'sine', vol = 0.07) {
    if (!state.soundOn || document.hidden) return;
    const nowMs = Date.now();
    if (nowMs - lastToneAt < 45) return;
    lastToneAt = nowMs;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const t0 = audioCtx.currentTime;
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(vol, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.onended = () => {
        try { osc.disconnect(); } catch {}
        try { gain.disconnect(); } catch {}
      };
      osc.start(t0);
      osc.stop(t0 + dur + 0.01);
    } catch {}
  }
  function soundClick() { playTone(520, 0.03, 'triangle', 0.035); }
  function soundTick() { playTone(620 + Math.random() * 140, 0.03, 'triangle', 0.04); }
  function soundWin() {
    playTone(523, 0.11, 'sine', 0.075);
    setTimeout(() => playTone(659, 0.11, 'sine', 0.075), 95);
    setTimeout(() => playTone(784, 0.2, 'sine', 0.085), 190);
  }
  function soundLose() {
    playTone(260, 0.14, 'sawtooth', 0.045);
    setTimeout(() => playTone(190, 0.2, 'sawtooth', 0.045), 135);
  }

  // ---- Toast ----
  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('md-toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  // ---- Formatters ----
  function fmt(n) { return Number(n || 0).toLocaleString('ru-RU'); }
  function esc(s) { return String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function initials(name) { return (String(name || 'M').trim()[0] || 'M').toUpperCase(); }

  // ---- API helper ----
  function toBase64Url(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  const RENDER_API_BASE = 'https://auragram-backend.onrender.com/microdrop/api';
  let localApiBase = '';
  try {
    const cachedEp = JSON.parse(localStorage.getItem('auragram_endpoint_v1') || 'null');
    if (cachedEp && cachedEp.api) localApiBase = cachedEp.api.replace(/\/+$/, '');
  } catch {}
  const epReady = fetch('../endpoint.json?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && d.api) {
        localApiBase = d.api.replace(/\/+$/, '');
        try { localStorage.setItem('auragram_endpoint_v1', JSON.stringify(d)); } catch {}
      }
    })
    .catch(() => {});

  const FAST_LOCAL_ROUTES = new Set(['rating']);

  async function api(route, payload = null) {
    await epReady;
    const params = new URLSearchParams();
    if (UID) params.set('uid', UID);
    if (SIG) params.set('sig', SIG);
    if (payload) params.set('p', toBase64Url(payload));
    params.set('ts', String(Date.now()));
    const q = '?' + params.toString();

    if (localApiBase && FAST_LOCAL_ROUTES.has(route)) {
      try {
        const r = await fetch(localApiBase + '/' + route + q, { cache: 'no-store' });
        if (r.ok) {
          const data = await r.json();
          if (data && data.ok) return data;
        }
      } catch {}
    }

    const primaryBase = location.hostname.endsWith('github.io') ? RENDER_API_BASE : '/microdrop/api';
    const r = await fetch(primaryBase + '/' + route + q, { cache: 'no-store' });
    const data = await r.json();
    if (!data.ok && data.error) throw new Error(data.error);
    return data;
  }

  // ---- Pure-CSS Snow (14 GPU flakes, zero rAF, zero blur) ----
  const snowLayer = document.getElementById('md-snow-layer');
  if (snowLayer) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 10; i++) {
      const f = document.createElement('i');
      f.className = 'md-flake';
      const x = ((i * 7.3 + (i % 3) * 3.1) % 98).toFixed(1);
      const size = (2.5 + (i % 4) * 0.9).toFixed(1);
      const dur = (8.5 + (i % 5) * 2.1).toFixed(1);
      const delay = (-((i * 1.37) % 12)).toFixed(2);
      const dx = ((i % 2 === 0 ? 1 : -1) * (10 + (i % 4) * 6)).toFixed(0);
      const op = (0.28 + (i % 4) * 0.14).toFixed(2);
      f.style.cssText = `--x:${x}%;--s:${size}px;--d:${dur}s;--dl:${delay}s;--dx:${dx}px;--o:${op}`;
      frag.appendChild(f);
    }
    snowLayer.appendChild(frag);
  }

  // ---- Static WebP Previews + Lazy Single Live Lottie (LRU max 2 + GPU canvas release) ----
  const SWAN_DOC_ID = '5278638334338440172';
  const TGS_CACHE_MAX = 2;
  const tgsJsonStrCache = new Map();
  const tgsInFlight = new Map();
  let activeLottieInstance = null;
  let activeLottieContainer = null;
  let lottieLibsPromise = null;

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  function ensureLottieLibs() {
    if (window.lottie && window.pako) return Promise.resolve(true);
    if (!lottieLibsPromise) {
      lottieLibsPromise = Promise.all([
        window.pako ? Promise.resolve() : loadScriptOnce('./vendor/pako.min.js?v=4'),
        window.lottie ? Promise.resolve() : loadScriptOnce('./vendor/lottie.min.js?v=4'),
      ]).then(() => true).catch(() => { lottieLibsPromise = null; return false; });
    }
    return lottieLibsPromise;
  }

  function tgsUrl(docId) {
    const id = String(docId || '');
    if (id === 'baseball_cap') return './gifts/baseball_cap.tgs';
    if (id === SWAN_DOC_ID || id === 'dark_swan') return './gifts/dark_swan.tgs';
    return './gifts/gift_' + encodeURIComponent(id) + '.tgs';
  }
  function webpUrl(docId) {
    const id = String(docId || '');
    if (!id || id === '0') return './gifts_preview/gift_5915733223018594841.webp';
    if (id === 'baseball_cap') return './gifts_preview/baseball_cap.webp';
    if (id === SWAN_DOC_ID || id === 'dark_swan') return './gifts_preview/dark_swan.webp';
    return './gifts_preview/gift_' + encodeURIComponent(id) + '.webp';
  }

  function destroyActiveLottie() {
    if (activeLottieInstance) {
      try { activeLottieInstance.stop(); } catch {}
      try { activeLottieInstance.destroy(); } catch {}
      activeLottieInstance = null;
    }
    if (activeLottieContainer) {
      try {
        activeLottieContainer.querySelectorAll('canvas').forEach((c) => {
          c.width = 0;
          c.height = 0;
        });
      } catch {}
      activeLottieContainer.innerHTML = '';
      activeLottieContainer.dataset.tgsMounted = '0';
      activeLottieContainer = null;
    }
  }

  function cacheSetLru(key, val) {
    if (tgsJsonStrCache.has(key)) tgsJsonStrCache.delete(key);
    while (tgsJsonStrCache.size >= TGS_CACHE_MAX) {
      const oldest = tgsJsonStrCache.keys().next().value;
      tgsJsonStrCache.delete(oldest);
    }
    tgsJsonStrCache.set(key, val);
  }

  function fetchTgsJsonStr(docId) {
    const key = String(docId || '');
    if (!key) return Promise.resolve(null);
    if (tgsJsonStrCache.has(key)) {
      const v = tgsJsonStrCache.get(key);
      cacheSetLru(key, v);
      return Promise.resolve(v);
    }
    if (tgsInFlight.has(key)) return tgsInFlight.get(key);
    const p = fetch(tgsUrl(key), { cache: 'force-cache' })
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf) => {
        if (!buf) return null;
        const u8 = new Uint8Array(buf);
        let str = null;
        if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
          if (!window.pako) return null;
          str = window.pako.inflate(u8, { to: 'string' });
        } else {
          str = new TextDecoder('utf-8').decode(u8);
        }
        if (str) cacheSetLru(key, str);
        return str;
      })
      .catch(() => null)
      .finally(() => tgsInFlight.delete(key));
    tgsInFlight.set(key, p);
    return p;
  }

  function mountSingleLiveLottie(el) {
    if (!el || document.hidden) return;
    const docId = el.dataset.tgsDoc;
    if (!docId) return;
    destroyActiveLottie();
    el.dataset.tgsMounted = '1';
    activeLottieContainer = el;
    ensureLottieLibs().then((ok) => {
      if (!ok || !window.lottie || !document.body.contains(el) || activeLottieContainer !== el) return;
      return fetchTgsJsonStr(docId).then((jsonStr) => {
        if (!jsonStr || !document.body.contains(el) || activeLottieContainer !== el) return;
        try {
          const fallbackImg = el.parentElement?.querySelector('.tgs-fallback-img');
          const anim = window.lottie.loadAnimation({
            container: el,
            renderer: 'canvas',
            loop: true,
            autoplay: true,
            animationData: JSON.parse(jsonStr),
            rendererSettings: { preserveAspectRatio: 'xMidYMid meet', clearCanvas: true, dpr: 1 },
          });
          activeLottieInstance = anim;
          if (fallbackImg) fallbackImg.style.display = 'none';
          const wrap = el.closest('.tgs-wrap');
          if (wrap) wrap.classList.add('loaded');
        } catch (err) {
          console.error('[MicroDrop] live TGS mount error:', err);
        }
      });
    });
  }

  function hydrateTgs(root) {
    const scope = root || document;
    const liveEl = scope.querySelector('[data-tgs-live="1"]');
    if (liveEl) mountSingleLiveLottie(liveEl);
  }

  function renderGiftVisual(docId, _unusedEmoji, sizeCls = 'tgs-sz-md', extraCls = '', liveLottie = false) {
    const id = String(docId || '');
    if (!id) return `<div class="tgs-wrap ${sizeCls} ${extraCls}"><div class="tgs-skeleton"></div></div>`;
    const isSwan = id === SWAN_DOC_ID;
    const capOverlay = isSwan
      ? `<div class="nft-cap-overlay">
           <div class="nft-cap-sym c1"><img src="./gifts_preview/baseball_cap.webp" width="160" height="160" decoding="async" alt="" /></div>
           <div class="nft-cap-sym c2"><img src="./gifts_preview/baseball_cap.webp" width="160" height="160" decoding="async" alt="" /></div>
           <div class="nft-cap-sym c3"><img src="./gifts_preview/baseball_cap.webp" width="160" height="160" decoding="async" alt="" /></div>
         </div>
         <span class="nft-badge">NFT</span>`
      : '';
    if (liveLottie) {
      return `<div class="tgs-wrap ${sizeCls} ${isSwan ? 'nft-dark-swan' : ''} ${extraCls} loaded">
        ${capOverlay}
        <img class="gift-preview-img tgs-fallback-img" src="${webpUrl(id)}" width="160" height="160" decoding="async" alt="" />
        <div class="tgs-canvas" data-tgs-live="1" data-tgs-doc="${esc(id)}"></div>
      </div>`;
    }
    return `<div class="tgs-wrap ${sizeCls} ${isSwan ? 'nft-dark-swan' : ''} ${extraCls} loaded">
      ${capOverlay}
      <img class="gift-preview-img" src="${webpUrl(id)}" width="160" height="160" loading="lazy" decoding="async" alt="" />
    </div>`;
  }

  // ---- Modals & Bottom Sheet Picker ----
  const backdrop = document.getElementById('md-modal-backdrop');
  const modalTitle = document.getElementById('md-modal-title');
  const modalSub = document.getElementById('md-modal-sub');
  const modalBal = document.getElementById('md-modal-bal');
  const modalBalVal = document.getElementById('md-modal-bal-val');
  const modalBody = document.getElementById('md-modal-body');
  let activeRocketTimer = null;
  const modalTimeouts = new Set();
  const modalIntervals = new Set();

  function addModalTimeout(fn, ms) {
    const id = setTimeout(() => {
      modalTimeouts.delete(id);
      if (backdrop.classList.contains('open')) fn();
    }, ms);
    modalTimeouts.add(id);
    return id;
  }
  function addModalInterval(fn, ms) {
    const id = setInterval(() => {
      if (!backdrop.classList.contains('open')) {
        clearInterval(id);
        modalIntervals.delete(id);
        return;
      }
      fn();
    }, ms);
    modalIntervals.add(id);
    return id;
  }
  function clearModalTimers() {
    for (const id of modalTimeouts) clearTimeout(id);
    modalTimeouts.clear();
    for (const id of modalIntervals) clearInterval(id);
    modalIntervals.clear();
    if (activeRocketTimer) { clearInterval(activeRocketTimer); activeRocketTimer = null; }
  }
  function syncModalBodyClass() {
    const anyOpen = backdrop.classList.contains('open') || pickerBackdrop.classList.contains('open');
    document.body.classList.toggle('modal-open', anyOpen);
  }

  function openModal(title, html, opts = {}) {
    clearModalTimers();
    destroyActiveLottie();
    state.spinning = false;
    modalTitle.textContent = title;
    if (modalSub) {
      modalSub.textContent = opts.subtitle || '';
      modalSub.style.display = opts.subtitle ? 'block' : 'none';
    }
    if (modalBal) {
      modalBal.style.display = opts.showBalance ? 'inline-flex' : 'none';
      if (modalBalVal) modalBalVal.textContent = fmt(state.user ? state.user.balance : 0);
    }
    modalBody.innerHTML = html;
    backdrop.classList.add('open');
    syncModalBodyClass();
  }
  function closeModal() {
    if (state.spinning) return;
    clearModalTimers();
    destroyActiveLottie();
    backdrop.classList.remove('open');
    modalBody.innerHTML = '';
    syncModalBodyClass();
  }
  document.getElementById('md-modal-close').onclick = closeModal;
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });

  const pickerBackdrop = document.getElementById('md-picker-backdrop');
  const pickerTitle = document.getElementById('md-picker-title');
  const pickerBody = document.getElementById('md-picker-body');
  function openSheet(title, html) {
    pickerTitle.textContent = title;
    pickerBody.innerHTML = html;
    pickerBackdrop.classList.add('open');
    syncModalBodyClass();
  }
  function closeSheet() {
    pickerBackdrop.classList.remove('open');
    pickerBody.innerHTML = '';
    syncModalBodyClass();
  }

  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('page-hidden', document.hidden);
    if (document.hidden) destroyActiveLottie();
  });
  document.getElementById('md-picker-close').onclick = closeSheet;
  pickerBackdrop.addEventListener('click', (e) => { if (e.target === pickerBackdrop) closeSheet(); });

  // ---- Navigation ----
  function switchTab(name) {
    destroyActiveLottie();
    soundClick();
    document.querySelectorAll('.md-tab').forEach((el) => el.classList.toggle('active', el.id === 'tab-' + name));
    document.querySelectorAll('.md-nav-btn').forEach((el) => el.classList.toggle('active', el.dataset.tab === name));
    if (name === 'top') loadLeaderboard();
    if (name === 'profile' || name === 'bonuses') loadMe();
    if (name === 'games') renderUpgraderUI();
  }
  document.querySelectorAll('.md-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.getElementById('btn-header-profile').onclick = () => switchTab('profile');
  document.getElementById('btn-snow').onclick = () => {
    state.snowOn = !state.snowOn;
    if (snowLayer) snowLayer.classList.toggle('off', !state.snowOn);
    toast(state.snowOn ? '❄ Снег включён' : 'Снег выключен');
  };
  document.getElementById('btn-topup-header').onclick = () => openTopupInfo();
  document.getElementById('btn-prof-topup').onclick = () => openTopupInfo();
  document.getElementById('btn-prof-withdraw').onclick = () => openFullInventorySheet();
  document.getElementById('btn-inv-all').onclick = () => openFullInventorySheet();

  function openTopupInfo() {
    openModal('Пополнение звёзд', `
      <div class="md-card" style="text-align:center">
        <div style="font-size:38px;color:var(--star)">★</div>
        <h3 style="margin:6px 0">Баланс синхронизирован с AuraGram</h3>
        <p class="md-muted md-small">Текущий баланс: <strong style="color:var(--star)">★ ${fmt(state.user ? state.user.balance : 0)}</strong></p>
        <p class="md-muted md-small" style="margin-top:6px">Получай звёзды бесплатно через Фри кейс, ежедневные бонусы, промокоды и приглашение друзей!</p>
      </div>
    `);
  }

  // ---- Unified Bet Panel Helper for Mini-Games ----
  function betPanelHtml(idPrefix, defaultBet = 100) {
    return `
      <div class="md-bet-panel">
        <div class="md-bet-row">
          <button class="md-bet-btn" data-bact="half">½</button>
          <input type="number" class="md-bet-input" id="${idPrefix}-bet" value="${defaultBet}" min="10" max="50000" />
          <button class="md-bet-btn" data-bact="100">★ 100</button>
          <button class="md-bet-btn" data-bact="x2">×2</button>
          <button class="md-bet-btn" data-bact="max">Макс</button>
        </div>
      </div>
    `;
  }
  function wireBetPanel(container, idPrefix) {
    const inp = container.querySelector('#' + idPrefix + '-bet');
    container.querySelectorAll('.md-bet-btn').forEach((b) => {
      b.onclick = () => {
        soundClick();
        const bal = state.user ? Number(state.user.balance) : 1000;
        let cur = Math.max(10, parseInt(inp.value, 10) || 100);
        const act = b.dataset.bact;
        if (act === 'half') cur = Math.max(10, Math.floor(cur / 2));
        else if (act === '100') cur = 100;
        else if (act === 'x2') cur = Math.min(50000, Math.min(Math.max(10, bal), cur * 2));
        else if (act === 'max') cur = Math.min(50000, Math.max(10, bal));
        inp.value = String(cur);
      };
    });
    return () => Math.max(10, Math.min(50000, parseInt(inp.value, 10) || 100));
  }

  // ---- Render User / Profile / Bonuses / Free Case Timer ----
  let freeTimerIv = null;
  function updateFreeCaseBtn() {
    const btn = document.getElementById('btn-open-free-case');
    if (!btn) return;
    const nextAt = state.freeCase ? Number(state.freeCase.nextFreeAt || 0) : 0;
    const now = Math.floor(Date.now() / 1000);
    if (nextAt > now) {
      const rem = nextAt - now;
      const h = String(Math.floor(rem / 3600)).padStart(2, '0');
      const m = String(Math.floor((rem % 3600) / 60)).padStart(2, '0');
      const s = String(rem % 60).padStart(2, '0');
      btn.disabled = true;
      btn.textContent = `Через ${h}:${m}:${s}`;
    } else {
      btn.disabled = false;
      btn.textContent = 'Открыть бесплатно';
    }
  }
  if (!freeTimerIv) freeTimerIv = setInterval(updateFreeCaseBtn, 1000);

  function renderUser() {
    const u = state.user;
    if (!u) return;
    const bal = fmt(u.balance);
    document.getElementById('hdr-balance').textContent = bal;
    document.getElementById('hdr-avatar').textContent = initials(u.firstName);
    document.getElementById('prof-avatar').textContent = initials(u.firstName);
    document.getElementById('prof-name').textContent = (u.firstName + (u.lastName ? ' ' + u.lastName : '')).trim();
    document.getElementById('prof-username').textContent = u.username ? '@' + u.username : 'ID ' + u.id;
    document.getElementById('prof-balance').textContent = bal;

    // Best win & stats
    const st = state.stats || {};
    const opened = Number(st.cases_opened || 0);
    const prof = Number(st.profitable_cases || 0);
    document.getElementById('st-turnover').textContent = '★ ' + fmt(st.turnover || 0);
    document.getElementById('st-cases').textContent = fmt(opened);
    document.getElementById('st-profit').textContent = opened ? Math.round((prof / opened) * 100) + '%' : '0%';
    document.getElementById('st-fav').textContent = st.fav_case || '—';

    const bestPrice = Number(st.best_win_price || 0);
    document.getElementById('best-win-price').textContent = '★ ' + fmt(bestPrice);
    document.getElementById('best-win-mult').textContent = '×' + (Number(st.best_win_mult || 0).toFixed(2).replace(/\.00$/, ''));
    document.getElementById('best-win-sub').textContent = st.best_win_name ? `${st.best_win_name} (${st.best_win_source || 'кейс'})` : 'Открывай кейсы и играй!';
    const bestGift = state.gifts.find((g) => g.name === st.best_win_name);
    document.getElementById('best-win-icon').innerHTML = bestGift
      ? renderGiftVisual(bestGift.docId, '', 'tgs-sz-sm')
      : '<span style="font-size:22px;color:#ffd32a">★</span>';

    // Bonuses & Referrals
    const b = state.bonuses || {};
    const dailyBtn = document.getElementById('btn-claim-daily');
    dailyBtn.disabled = !!b.dailyClaimed;
    dailyBtn.textContent = b.dailyClaimed ? 'Получено' : 'Забрать';

    const advBtn = document.getElementById('btn-claim-advent');
    advBtn.disabled = !!b.adventClaimedToday;
    advBtn.textContent = b.adventClaimedToday ? 'Получено сегодня' : 'Забрать подарок дня';
    document.getElementById('advent-progress').textContent = `NFT, если до этого забрал 5 подарков. У тебя ${b.adventCount || 0}`;

    document.getElementById('nick-lvl-pill').textContent = `Уровень ${u.level || 0} · ★ ${b.nickReward || 5}`;
    const nickBtn = document.getElementById('btn-claim-nick');
    nickBtn.disabled = !!b.nickClaimed;
    nickBtn.textContent = b.nickClaimed ? 'Получено' : 'Проверить';

    const ref = state.referrals || {};
    document.getElementById('ref-count').textContent = fmt(ref.count || 0);
    document.getElementById('ref-earned').textContent = '★ ' + fmt(ref.earned || 0);
    if (ref.link) document.getElementById('ref-link-input').value = ref.link;
    const refList = document.getElementById('ref-list');
    if (ref.list && ref.list.length) {
      refList.innerHTML = ref.list.map((r) => `
        <div class="md-ref-item">
          <span>${esc(r.name)} ${r.username ? '<span class="md-muted">@' + esc(r.username) + '</span>' : ''}</span>
          <strong class="md-star-text">+${fmt(r.reward)} ★</strong>
        </div>
      `).join('');
    } else {
      refList.innerHTML = '<div class="md-muted md-small">Пока нет приглашённых друзей — поделись ссылкой!</div>';
    }

    updateFreeCaseBtn();
    renderInventoryPreview();
  }

  // ---- Inventory Preview & Full Inventory Sheet ----
  function renderInventoryPreview() {
    const grid = document.getElementById('inv-grid');
    document.getElementById('inv-count').textContent = String(state.inventory.length);
    if (!state.inventory.length) {
      grid.innerHTML = '<div class="md-card md-muted" style="grid-column:1/-1;text-align:center">Инвентарь пуст — открой кейс или Фри кейс!</div>';
      return;
    }
    grid.innerHTML = state.inventory.slice(0, 6).map((it) => `
      <div class="md-inv-item ${it.rarity}" data-view-item="${it.id}">
        <div style="display:flex;justify-content:center">${renderGiftVisual(it.gift_doc_id, '', 'tgs-sz-md')}</div>
        <div class="nm">${esc(it.gift_name)}</div>
        <div class="pr">★ ${fmt(it.price)}</div>
        <div class="md-inv-acts">
          <button class="act-w" data-withdraw="${it.id}">Вывести</button>
          <button class="act-s" data-sell="${it.id}">Продать</button>
        </div>
      </div>
    `).join('');
    wireInventoryButtons(grid);
  }

  function openSingleGiftModal(it) {
    openModal(it.gift_name, `
      <div class="md-card" style="text-align:center;border-color:var(--accent)">
        <div style="display:flex;justify-content:center;margin-bottom:8px">${renderGiftVisual(it.gift_doc_id, '', 'tgs-sz-xl', '', true)}</div>
        <h3 style="margin:4px 0">${esc(it.gift_name)}</h3>
        <div style="font-size:20px;font-weight:900;color:var(--star)">★ ${fmt(it.price)} ${Number(it.upgraded) ? '<span style="color:#a29bfe">· NFT</span>' : ''}</div>
        <div class="md-btn-row" style="margin-top:14px">
          <button class="md-btn md-btn-primary" id="single-withdraw">Вывести в AuraGram</button>
          <button class="md-btn md-btn-secondary" id="single-sell">Продать за ★ ${fmt(it.price)}</button>
        </div>
      </div>
    `);
    hydrateTgs(modalBody);
    document.getElementById('single-withdraw').onclick = async () => {
      try {
        await api('inventory/withdraw', { itemId: it.id });
        soundWin();
        toast('🎁 Выведено в профиль AuraGram!');
        closeModal();
        await loadMe();
      } catch (e) { toast(e.message); }
    };
    document.getElementById('single-sell').onclick = async () => {
      try {
        const res = await api('inventory/sell', { itemId: it.id });
        soundWin();
        toast('★ Продано за ' + fmt(res.soldPrice) + ' ★');
        closeModal();
        await loadMe();
      } catch (e) { toast(e.message); }
    };
  }

  function wireInventoryButtons(scope) {
    scope.querySelectorAll('[data-withdraw]').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        try {
          const res = await api('inventory/withdraw', { itemId: btn.dataset.withdraw });
          soundWin();
          toast('🎁 ' + res.giftName + ' выведен в профиль AuraGram!');
          await loadMe();
          if (pickerBackdrop.classList.contains('open')) openFullInventorySheet();
        } catch (err) { toast(err.message); }
      };
    });
    scope.querySelectorAll('[data-sell]').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        try {
          const res = await api('inventory/sell', { itemId: btn.dataset.sell });
          soundWin();
          toast('★ Продано за ' + fmt(res.soldPrice) + ' ★');
          await loadMe();
          if (pickerBackdrop.classList.contains('open')) openFullInventorySheet();
        } catch (err) { toast(err.message); }
      };
    });
    scope.querySelectorAll('[data-view-item]').forEach((card) => {
      card.onclick = () => {
        const it = state.inventory.find((x) => String(x.id) === String(card.dataset.viewItem));
        if (it) openSingleGiftModal(it);
      };
    });
  }

  function openFullInventorySheet() {
    const commonCount = state.inventory.filter((x) => Number(x.upgraded) === 0).length;
    const commonSum = state.inventory.filter((x) => Number(x.upgraded) === 0).reduce((s, x) => s + Number(x.price), 0);
    openSheet(`Инвентарь (${state.inventory.length})`, `
      <div class="md-btn-row" style="margin-bottom:10px">
        <button class="md-btn md-btn-primary md-btn-full" id="btn-sell-common" ${commonCount ? '' : 'disabled'}>
          Продать обычные (${commonCount} шт. · ★ ${fmt(commonSum)})
        </button>
      </div>
      <div class="md-inv-grid" id="sheet-inv-grid">
        ${state.inventory.length ? state.inventory.map((it) => `
          <div class="md-inv-item ${it.rarity}" data-view-item="${it.id}">
            <div style="display:flex;justify-content:center">${renderGiftVisual(it.gift_doc_id, '', 'tgs-sz-md')}</div>
            <div class="nm">${esc(it.gift_name)}</div>
            <div class="pr">★ ${fmt(it.price)}</div>
            <div class="md-inv-acts">
              <button class="act-w" data-withdraw="${it.id}">Вывести</button>
              <button class="act-s" data-sell="${it.id}">Продать</button>
            </div>
          </div>
        `).join('') : '<div class="md-muted" style="grid-column:1/-1;text-align:center;padding:24px">Инвентарь пуст</div>'}
      </div>
    `);
    wireInventoryButtons(pickerBody);
    const scBtn = document.getElementById('btn-sell-common');
    if (scBtn) {
      scBtn.onclick = async () => {
        try {
          const res = await api('inventory/sell_common', {});
          soundWin();
          toast(`★ Продано ${res.count} обычных подарков на ★ ${fmt(res.soldTotal)}!`);
          await loadMe();
          openFullInventorySheet();
        } catch (e) { toast(e.message); }
      };
    }
  }

  // ---- LIVE Feed (capped to 12 items, diff-guarded) ----
  let lastLiveSig = '';
  function renderLive() {
    const el = document.getElementById('live-track');
    if (!el) return;
    const top12 = (state.live || []).slice(0, 12);
    const sig = top12.map((x) => x.id || (x.gift_doc_id + ':' + x.price)).join('|');
    if (sig === lastLiveSig) return;
    lastLiveSig = sig;
    el.innerHTML = top12.map((item) => `
      <div class="md-live-item">
        ${renderGiftVisual(item.gift_doc_id, '', 'tgs-sz-xs')}
        <div>
          <div class="nm">${esc(item.username || item.first_name)}</div>
          <div class="pr">★ ${fmt(item.price)}</div>
        </div>
      </div>
    `).join('');
  }

  // ---- 11 Cases Grid + Free Case ----
  function renderCases() {
    const grid = document.getElementById('cases-grid');
    const list = state.cases.filter((c) => state.filter === 'all' || c.category === state.filter);
    grid.innerHTML = list.map((c) => {
      const subs = (c.subDocIds || []).slice(0, 4);
      return `
        <div class="md-case-card" data-case="${c.id}">
          <div class="md-case-art ${c.theme}">
            <div class="md-case-main">${renderGiftVisual(c.mainDocId, '', 'tgs-sz-lg')}</div>
            ${subs[0] ? `<div class="md-case-sub s1">${renderGiftVisual(subs[0], '', 'tgs-sz-sub')}</div>` : ''}
            ${subs[1] ? `<div class="md-case-sub s2">${renderGiftVisual(subs[1], '', 'tgs-sz-sub')}</div>` : ''}
            ${subs[2] ? `<div class="md-case-sub s3">${renderGiftVisual(subs[2], '', 'tgs-sz-sub')}</div>` : ''}
            ${subs[3] ? `<div class="md-case-sub s4">${renderGiftVisual(subs[3], '', 'tgs-sz-sub')}</div>` : ''}
          </div>
          <div class="md-case-meta">
            <span class="md-case-name">${esc(c.name)}</span>
            <span class="md-case-price">★ ${fmt(c.price)}</span>
          </div>
        </div>
      `;
    }).join('');
    grid.querySelectorAll('.md-case-card').forEach((card) => {
      card.onclick = () => {
        const c = state.cases.find((x) => x.id === card.dataset.case);
        if (c) openCaseModal(c, false);
      };
    });
  }

  document.querySelectorAll('.md-filter-pill').forEach((p) => {
    p.onclick = () => {
      soundClick();
      state.filter = p.dataset.filter;
      document.querySelectorAll('.md-filter-pill').forEach((x) => x.classList.toggle('active', x === p));
      renderCases();
    };
  });

  document.getElementById('btn-open-free-case').onclick = () => {
    if (state.freeCaseDef) openCaseModal(state.freeCaseDef, true);
  };

  function openCaseModal(c, isFree) {
    const previewStrip = [...c.drops, ...c.drops].slice(0, 18);
    openModal(isFree ? 'Фри кейс · Бесплатно' : `${c.name} · ★ ${fmt(c.price)}`, `
      <div class="md-roulette-wrap">
        <div class="md-roulette-pointer"></div>
        <div class="md-roulette-strip" id="roulette-strip">
          ${previewStrip.map((d) => `
            <div class="md-r-cell ${d.rarity}">${renderGiftVisual(d.docId, '', 'tgs-sz-md')}<span class="pr">★ ${fmt(d.price)}</span></div>
          `).join('')}
        </div>
      </div>
      <div id="case-result-box"></div>
      <button class="md-btn md-btn-primary md-btn-full" id="btn-spin-case" style="padding:13px;font-size:15px">
        ${isFree ? 'Открыть бесплатно' : 'Открыть за ★ ' + fmt(c.price)}
      </button>
      <h4 style="margin:14px 0 8px;font-size:13px;color:var(--muted)">Содержимое кейса</h4>
      <div class="md-drops-grid">
        ${c.drops.map((d) => `
          <div class="md-drop-cell ${d.rarity}">
            <div style="display:flex;justify-content:center">${renderGiftVisual(d.docId, '', 'tgs-sz-sm')}</div>
            <span class="nm">${esc(d.name)}</span>
            <span class="pr">★ ${fmt(d.price)} · ${d.chance}%</span>
          </div>
        `).join('')}
      </div>
    `);

    document.getElementById('btn-spin-case').onclick = async () => {
      if (state.spinning) return;
      const btn = document.getElementById('btn-spin-case');
      const resBox = document.getElementById('case-result-box');
      btn.disabled = true;
      destroyActiveLottie();
      resBox.innerHTML = '';
      try {
        const data = isFree ? await api('cases/free', {}) : await api('cases/open', { caseId: c.id });
        state.spinning = true;
        if (state.user) { state.user.balance = data.balance; }
        if (isFree && data.nextFreeAt) state.freeCase = { available: false, nextFreeAt: data.nextFreeAt };
        renderUser();

        const stripEl = document.getElementById('roulette-strip');
        stripEl.style.transition = 'none';
        stripEl.style.transform = 'translate3d(0px, 0, 0)';
        stripEl.innerHTML = data.strip.map((d) =>
          `<div class="md-r-cell ${d.rarity}">${renderGiftVisual(d.docId, '', 'tgs-sz-md')}<span class="pr">★ ${fmt(d.price)}</span></div>`
        ).join('');
        void stripEl.offsetWidth;
        const wrapW = stripEl.parentElement.clientWidth;
        const targetX = -(data.winnerIndex * 100 + 50 - wrapW / 2 + (Math.random() - 0.5) * 44);
        let ticks = 0;
        const tickIv = addModalInterval(() => { ticks++; soundTick(); if (ticks > 18) { clearInterval(tickIv); modalIntervals.delete(tickIv); } }, 175);
        stripEl.classList.add('is-spinning');
        stripEl.style.transition = 'transform 3.7s cubic-bezier(0.11, 0.85, 0.16, 1)';
        stripEl.style.transform = 'translate3d(' + targetX + 'px, 0, 0)';

        addModalTimeout(async () => {
          clearInterval(tickIv);
          modalIntervals.delete(tickIv);
          stripEl.classList.remove('is-spinning');
          state.spinning = false;
          btn.disabled = isFree;
          const it = data.item;
          if (it.price >= c.price) soundWin(); else playTone(440, 0.12, 'sine', 0.06);

          resBox.innerHTML = `
            <div class="md-card" style="text-align:center;border-color:var(--accent);background:rgba(108,92,231,0.14)">
              <div style="display:flex;justify-content:center;margin-bottom:6px">${renderGiftVisual(it.gift_doc_id, '', 'tgs-sz-xl', '', true)}</div>
              <h3 style="margin:6px 0 2px">${esc(it.gift_name)}</h3>
              <div style="font-size:18px;font-weight:900;color:var(--star)">★ ${fmt(it.price)} ${Number(it.upgraded) ? '<span style="color:#a29bfe">· NFT</span>' : ''}</div>
              <div class="md-btn-row" style="margin-top:10px">
                <button class="md-btn md-btn-primary" id="win-withdraw">В профиль AuraGram</button>
                <button class="md-btn md-btn-secondary" id="win-sell">Продать за ★ ${fmt(it.price)}</button>
              </div>
            </div>
          `;
          hydrateTgs(resBox);
          document.getElementById('win-withdraw').onclick = async () => {
            try { await api('inventory/withdraw', { itemId: it.id }); soundWin(); toast('🎁 Выведено в профиль AuraGram!'); resBox.innerHTML = ''; destroyActiveLottie(); await loadMe(); } catch (e) { toast(e.message); }
          };
          document.getElementById('win-sell').onclick = async () => {
            try { const s = await api('inventory/sell', { itemId: it.id }); soundWin(); toast('★ Продано за ' + fmt(s.soldPrice) + ' ★'); resBox.innerHTML = ''; destroyActiveLottie(); await loadMe(); } catch (e) { toast(e.message); }
          };
          loadMe();
          loadLive();
        }, 3800);
      } catch (e) {
        btn.disabled = false;
        state.spinning = false;
        toast(e.message);
      }
    };
  }

  // ---- UPGRADER 2.0 (Stars + up to 6 Gifts + SVG Chance Wheel) ----
  function getUpgraderStake() {
    const up = state.upgrader;
    const picked = state.inventory.filter((x) => up.itemIds.includes(String(x.id)));
    const itemsSum = picked.reduce((s, x) => s + Number(x.price), 0);
    return { picked, total: up.starsBet + itemsSum };
  }

  function renderUpgraderUI() {
    const up = state.upgrader;
    const { picked, total } = getUpgraderStake();
    const target = state.gifts.find((g) => g.docId === up.targetDocId) || null;

    // Stake slot
    const stakeVis = document.getElementById('up-stake-visual');
    if (picked.length > 0) {
      stakeVis.innerHTML = renderGiftVisual(picked[0].gift_doc_id, '', 'tgs-sz-md');
      document.getElementById('up-stake-name').textContent = picked.length > 1 ? `${picked.length} подарков` : picked[0].gift_name;
    } else if (up.starsBet > 0) {
      stakeVis.innerHTML = '<div class="md-up-plus" style="color:#ffd32a">★</div>';
      document.getElementById('up-stake-name').textContent = 'Звёзды';
    } else {
      stakeVis.innerHTML = '<span class="md-up-plus">+</span>';
      document.getElementById('up-stake-name').textContent = 'Звёзды / Подарки';
    }
    document.getElementById('up-stake-price').textContent = '★ ' + fmt(total);

    // Target slot
    const targetVis = document.getElementById('up-target-visual');
    if (target) {
      targetVis.innerHTML = renderGiftVisual(target.docId, '', 'tgs-sz-md');
      document.getElementById('up-target-name').textContent = target.name;
      document.getElementById('up-target-price').textContent = '★ ' + fmt(target.price);
    } else {
      targetVis.innerHTML = renderGiftVisual('5915733223018594841', '', 'tgs-sz-md');
      document.getElementById('up-target-name').textContent = 'Выбрать цель';
      document.getElementById('up-target-price').textContent = '★ 0';
    }

    let chance = 0;
    let mult = 0;
    if (total > 0 && target && target.price > total) {
      chance = Math.min(80, Math.max(5, Math.floor((total / target.price) * 92)));
      mult = +(target.price / total).toFixed(2);
    }
    document.getElementById('up-chance-val').textContent = chance + '%';
    document.getElementById('up-mult-val').textContent = '×' + mult;
    document.getElementById('up-center-lbl').textContent = chance ? (chance + '% шанс') : 'Выбери';
    const arcLen = 2 * Math.PI * 74; // ~465
    document.getElementById('up-arc').setAttribute('stroke-dasharray', `${((chance / 100) * arcLen).toFixed(1)} ${arcLen.toFixed(1)}`);
    document.getElementById('btn-up-go').disabled = !(chance > 0) || up.busy;
    document.getElementById('btn-up-fast').classList.toggle('active', up.fast);
  }

  document.getElementById('btn-up-fast').onclick = () => {
    state.upgrader.fast = !state.upgrader.fast;
    renderUpgraderUI();
  };
  document.getElementById('btn-open-upgrader').onclick = () => {
    document.getElementById('upgrader-inline-card').scrollIntoView({ behavior: 'smooth' });
  };

  // Bottom Sheet «Ставка» (stars + up to 6 gifts)
  document.getElementById('btn-up-stake').onclick = () => {
    const up = state.upgrader;
    let tmpStars = up.starsBet;
    let tmpIds = new Set(up.itemIds);
    const bal = state.user ? Number(state.user.balance) : 0;

    function drawStakeSheet() {
      const itemsSum = state.inventory.filter((x) => tmpIds.has(String(x.id))).reduce((s, x) => s + Number(x.price), 0);
      openSheet(`Ставка · ★ ${fmt(tmpStars + itemsSum)}`, `
        <div class="md-muted md-small" style="margin-bottom:6px">Ставка звёздами (баланс ★ ${fmt(bal)}):</div>
        <input type="number" id="sheet-stars-inp" class="md-input" style="width:100%;margin-bottom:8px" value="${tmpStars}" min="0" max="${bal}" />
        <div class="md-up-mults" style="margin-bottom:12px">
          <button class="md-mult-pill" data-sadd="100">+100</button>
          <button class="md-mult-pill" data-sadd="500">+500</button>
          <button class="md-mult-pill" data-sadd="1000">+1000</button>
          <button class="md-mult-pill" data-sadd="all">Всё</button>
          <button class="md-mult-pill" data-sadd="reset">Сброс</button>
        </div>
        <div class="md-muted md-small" style="margin-bottom:6px">Подарки из инвентаря (${tmpIds.size}/6):</div>
        <div class="md-picker-grid" style="padding:0;margin-bottom:12px">
          ${state.inventory.length ? state.inventory.map((it) => `
            <button class="md-picker-item ${it.rarity} ${tmpIds.has(String(it.id)) ? 'selected' : ''}" data-pick-inv="${it.id}">
              ${renderGiftVisual(it.gift_doc_id, '', 'tgs-sz-sm')}
              <span class="nm">${esc(it.gift_name)}</span>
              <span class="pr">★ ${fmt(it.price)}</span>
            </button>
          `).join('') : '<div class="md-muted md-small" style="grid-column:1/-1;text-align:center;padding:14px">Инвентарь пуст</div>'}
        </div>
        <button class="md-btn md-btn-primary md-btn-full" id="btn-stake-done">Готово (★ ${fmt(tmpStars + itemsSum)})</button>
      `);
      const sInp = document.getElementById('sheet-stars-inp');
      sInp.oninput = () => { tmpStars = Math.max(0, Math.min(bal, parseInt(sInp.value, 10) || 0)); };
      pickerBody.querySelectorAll('[data-sadd]').forEach((b) => {
        b.onclick = () => {
          const v = b.dataset.sadd;
          if (v === 'all') tmpStars = bal;
          else if (v === 'reset') { tmpStars = 0; tmpIds.clear(); }
          else tmpStars = Math.min(bal, tmpStars + Number(v));
          drawStakeSheet();
        };
      });
      pickerBody.querySelectorAll('[data-pick-inv]').forEach((b) => {
        b.onclick = () => {
          const id = String(b.dataset.pickInv);
          if (tmpIds.has(id)) tmpIds.delete(id);
          else if (tmpIds.size < 6) tmpIds.add(id);
          else toast('Максимум 6 подарков за раз');
          drawStakeSheet();
        };
      });
      document.getElementById('btn-stake-done').onclick = () => {
        up.starsBet = tmpStars;
        up.itemIds = Array.from(tmpIds);
        closeSheet();
        renderUpgraderUI();
      };
    }
    drawStakeSheet();
  };

  // Bottom Sheet «Хочу получить» (Все / Подарки / NFT, 3xN grid)
  document.getElementById('btn-up-target').onclick = () => {
    const { total } = getUpgraderStake();
    let tab = 'all';
    function drawTargetSheet() {
      const list = state.gifts.filter((g) => {
        if (total > 0 && g.price <= total) return false;
        if (tab === 'nft') return Number(g.upgraded) === 1;
        if (tab === 'gifts') return Number(g.upgraded) === 0;
        return true;
      });
      openSheet('Хочу получить', `
        <div class="md-picker-tabs">
          <button class="md-filter-pill ${tab === 'all' ? 'active' : ''}" data-ttab="all">Все</button>
          <button class="md-filter-pill ${tab === 'gifts' ? 'active' : ''}" data-ttab="gifts">Подарки</button>
          <button class="md-filter-pill ${tab === 'nft' ? 'active' : ''}" data-ttab="nft">NFT</button>
        </div>
        <div class="md-picker-grid" style="padding:0">
          ${list.map((g) => `
            <button class="md-picker-item ${g.rarity} ${state.upgrader.targetDocId === g.docId ? 'selected' : ''}" data-tdoc="${g.docId}">
              ${renderGiftVisual(g.docId, '', 'tgs-sz-sm')}
              <span class="nm">${esc(g.name)}</span>
              <span class="pr">★ ${fmt(g.price)}</span>
            </button>
          `).join('')}
        </div>
      `);
      pickerBody.querySelectorAll('[data-ttab]').forEach((b) => {
        b.onclick = () => { tab = b.dataset.ttab; drawTargetSheet(); };
      });
      pickerBody.querySelectorAll('[data-tdoc]').forEach((b) => {
        b.onclick = () => {
          state.upgrader.targetDocId = b.dataset.tdoc;
          closeSheet();
          renderUpgraderUI();
        };
      });
    }
    drawTargetSheet();
  };

  // Quick multiplier buttons (×1.5 | ×2 | ×3 | ×5 | ×10)
  document.querySelectorAll('#up-quick-mults .md-mult-pill').forEach((btn) => {
    btn.onclick = () => {
      soundClick();
      const m = Number(btn.dataset.mult);
      const { total } = getUpgraderStake();
      if (total <= 0) {
        state.upgrader.starsBet = Math.min(100, state.user ? Number(state.user.balance) : 100);
      }
      const stakeNow = getUpgraderStake().total;
      const desired = stakeNow * m;
      const candidates = state.gifts.filter((g) => g.price > stakeNow);
      if (!candidates.length) return toast('Нет подарков дороже ставки');
      candidates.sort((a, b) => Math.abs(a.price - desired) - Math.abs(b.price - desired));
      state.upgrader.targetDocId = candidates[0].docId;
      document.querySelectorAll('#up-quick-mults .md-mult-pill').forEach((x) => x.classList.toggle('active', x === btn));
      renderUpgraderUI();
    };
  });

  document.getElementById('btn-up-go').onclick = async () => {
    const up = state.upgrader;
    if (up.busy) return;
    up.busy = true;
    renderUpgraderUI();
    const resBox = document.getElementById('up-result-box');
    resBox.innerHTML = '';
    try {
      const res = await api('games/upgrade', {
        starsBet: up.starsBet,
        itemIds: up.itemIds,
        targetDocId: up.targetDocId,
      });
      const needle = document.getElementById('up-needle-g');
      const dur = up.fast ? 0.5 : 2.6;
      const finalDeg = (up.fast ? 360 : 1440) + res.targetAngle;
      needle.style.transition = 'none';
      needle.setAttribute('transform', 'rotate(0 90 90)');
      void needle.getBoundingClientRect();
      needle.style.transition = `transform ${dur}s cubic-bezier(0.12, 0.85, 0.18, 1)`;
      needle.style.transformOrigin = '90px 90px';
      needle.style.transform = `rotate(${finalDeg}deg)`;

      setTimeout(async () => {
        up.busy = false;
        up.itemIds = [];
        if (state.user) state.user.balance = res.balance;
        if (res.won && res.newItem) {
          soundWin();
          resBox.innerHTML = `
            <div class="md-card" style="text-align:center;border-color:#2ed573;background:rgba(46,213,115,0.14)">
              <div style="display:flex;justify-content:center">${renderGiftVisual(res.newItem.gift_doc_id, '', 'tgs-sz-lg', '', true)}</div>
              <strong style="color:#2ed573">АПГРЕЙД УСПЕШЕН! ×${res.mult}</strong>
              <div>${esc(res.newItem.gift_name)} · ★ ${fmt(res.newItem.price)}</div>
            </div>
          `;
          hydrateTgs(resBox);
        } else {
          soundLose();
          resBox.innerHTML = `<div class="md-card" style="text-align:center;border-color:#ff4757">Не повезло (выпало ${res.roll}% при шансе ${res.chance}%)</div>`;
        }
        await loadMe();
        renderUpgraderUI();
      }, dur * 1000 + 80);
    } catch (e) {
      up.busy = false;
      renderUpgraderUI();
      toast(e.message);
    }
  };

  // ---- 6 MINI-GAMES + CASE BATTLES ----
  document.querySelectorAll('[data-open-game]').forEach((el) => {
    el.onclick = () => {
      soundClick();
      const g = el.dataset.openGame;
      if (g === 'dice') openDiceGame();
      else if (g === 'durak') openDurakGame();
      else if (g === 'blackjack') openBlackjackGame();
      else if (g === 'mines') openMinesGame();
      else if (g === 'rocket') openRocketGame();
      else if (g === 'roulette') openRouletteGame();
      else if (g === 'battle') openBattleGame();
    };
  });
  document.getElementById('banner-battles').onclick = () => openBattleGame();

  // 1. DICE
  function openDiceGame() {
    let pick = 6;
    const _diceHtml = `
      <div class="dice-stage"><div class="dice-cube" id="dice-cube">6</div></div>
      <div class="md-muted md-small" style="text-align:center;margin-bottom:6px">Выбери число (выплата ×5,76):</div>
      <div class="dice-picks" id="dice-picks">
        ${[1,2,3,4,5,6].map((n) => `<button class="dice-pick ${n === 6 ? 'active' : ''}" data-dp="${n}">${n}</button>`).join('')}
      </div>
      ${betPanelHtml('dice', 50)}
      <button class="md-btn md-btn-primary md-btn-full" id="btn-dice-roll">Бросить кубик</button>
      <div id="dice-res" style="margin-top:10px"></div>
    `;
    openModal('Кубик', _diceHtml, { subtitle: 'Угадай число 1–6 · ×5,76', showBalance: true });
    const getBet = wireBetPanel(modalBody, 'dice');
    modalBody.querySelectorAll('.dice-pick').forEach((b) => {
      b.onclick = () => {
        soundClick();
        pick = Number(b.dataset.dp);
        modalBody.querySelectorAll('.dice-pick').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
    document.getElementById('btn-dice-roll').onclick = async () => {
      const btn = document.getElementById('btn-dice-roll');
      const cube = document.getElementById('dice-cube');
      btn.disabled = true;
      cube.classList.add('rolling');
      try {
        const res = await api('games/dice', { bet: getBet(), pick });
        setTimeout(() => {
          cube.classList.remove('rolling');
          cube.textContent = String(res.rolled);
          btn.disabled = false;
          if (res.won) soundWin(); else soundLose();
          document.getElementById('dice-res').innerHTML = res.won
            ? `<div class="md-card" style="text-align:center;border-color:#2ed573"><strong style="color:#2ed573">Выпало ${res.rolled}! +★ ${fmt(res.payout)}</strong></div>`
            : `<div class="md-card" style="text-align:center;border-color:#ff4757">Выпало ${res.rolled} (ставка была на ${res.pick})</div>`;
          loadMe();
        }, 550);
      } catch (e) { cube.classList.remove('rolling'); btn.disabled = false; toast(e.message); }
    };
  }

  // 2. DURAK (Podkidnoy / Perevodnoy, 36 cards, x1.9)
  function openDurakGame() {
    let mode = 'podkidnoy';
    openModal('Дурак', `
      <div class="md-picker-tabs">
        <button class="md-filter-pill active" data-dmode="podkidnoy">Подкидной</button>
        <button class="md-filter-pill" data-dmode="perevodnoy">Переводной</button>
      </div>
      <div class="md-card md-small md-muted" style="margin-bottom:8px">36 карт, быстрая партия против бота. Победа приносит ×1,9 от ставки!</div>
      ${betPanelHtml('durak', 100)}
      <button class="md-btn md-btn-primary md-btn-full" id="btn-durak-start">Играть с ботом</button>
      <div id="durak-table" style="margin-top:10px"></div>
    `);
    const getBet = wireBetPanel(modalBody, 'durak');
    modalBody.querySelectorAll('[data-dmode]').forEach((b) => {
      b.onclick = () => {
        mode = b.dataset.dmode;
        modalBody.querySelectorAll('[data-dmode]').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
    document.getElementById('btn-durak-start').onclick = async () => {
      const btn = document.getElementById('btn-durak-start');
      btn.disabled = true;
      try {
        const start = await api('games/durak/start', { bet: getBet(), mode });
        loadMe();
        const suits = ['♠', '♥', '♦', '♣'];
        const ranks = [6, 7, 8, 9, 10, 11, 12, 13, 14];
        const rName = (v) => v <= 10 ? String(v) : ({ 11: 'В', 12: 'Д', 13: 'К', 14: 'Т' }[v]);
        const deck = [];
        for (const s of suits) for (const r of ranks) deck.push({ s, r });
        for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
        const trump = deck[0].s;
        let hand = deck.splice(0, 6);
        let bot = deck.splice(0, 6);
        let round = 1;

        const renderTable = () => {
          const tbl = document.getElementById('durak-table');
          tbl.innerHTML = `
            <div class="bj-table">
              <div class="md-small">Режим: <strong>${mode === 'podkidnoy' ? 'Подкидной' : 'Переводной'}</strong> · Козырь: <strong style="color:#ffd32a">${trump}</strong> · Колода: ${deck.length}</div>
              <div class="md-small" style="margin-top:6px">Карт у бота: <strong>${bot.length}</strong> · Раунд ${round}</div>
              <div class="md-small" style="margin-top:8px">Твои карты (нажми, чтобы походить):</div>
              <div class="bj-hand">
                ${hand.map((c, idx) => `<button class="bj-card ${c.s === '♥' || c.s === '♦' ? 'red' : ''}" data-dc="${idx}"><span>${rName(c.r)}</span><span>${c.s}</span></button>`).join('')}
              </div>
            </div>
          `;
          tbl.querySelectorAll('[data-dc]').forEach((cb) => {
            cb.onclick = async () => {
              const card = hand.splice(Number(cb.dataset.dc), 1)[0];
              const beatIdx = bot.findIndex((bc) => (bc.s === card.s && bc.r > card.r) || (bc.s === trump && card.s !== trump));
              if (beatIdx >= 0) bot.splice(beatIdx, 1);
              else bot.push(card);
              while (hand.length < 6 && deck.length) hand.push(deck.pop());
              while (bot.length < 6 && deck.length) bot.push(deck.pop());
              round++;
              if (hand.length === 0 || bot.length === 0 || round > 6) {
                const result = hand.length < bot.length ? 'win' : (hand.length === bot.length ? 'draw' : 'lose');
                const fin = await api('games/durak/finish', { matchId: start.matchId, result });
                if (result === 'win') soundWin(); else soundLose();
                tbl.innerHTML = `<div class="md-card" style="text-align:center;border-color:${result === 'win' ? '#2ed573' : '#ff4757'}"><strong>${result === 'win' ? 'Победа! +★ ' + fmt(fin.payout) : result === 'draw' ? 'Ничья (возврат ★ ' + fmt(fin.payout) + ')' : 'Бот выиграл партию'}</strong></div>`;
                btn.disabled = false;
                loadMe();
              } else {
                renderTable();
              }
            };
          });
        };
        renderTable();
      } catch (e) { btn.disabled = false; toast(e.message); }
    };
  }

  // 3. BLACKJACK
  function openBlackjackGame() {
    let matchId = null;
    const _bjHtml = `
      <div class="bj-table" id="bj-area">
        <div class="md-small">Дилер: <strong id="bj-dscore">0</strong></div>
        <div class="bj-hand" id="bj-dealer"></div>
        <div class="md-small" style="margin-top:8px">Твоя рука: <strong id="bj-pscore">0</strong></div>
        <div class="bj-hand" id="bj-player"></div>
      </div>
      <div id="bj-controls">
        ${betPanelHtml('bj', 100)}
        <button class="md-btn md-btn-primary md-btn-full" id="btn-bj-deal">Раздать карты</button>
      </div>
      <div id="bj-actions" class="md-btn-row" style="display:none;margin-top:8px">
        <button class="md-btn md-btn-primary" data-bja="hit">Ещё</button>
        <button class="md-btn md-btn-secondary" data-bja="stand">Хватит</button>
        <button class="md-btn md-btn-secondary" data-bja="double">Удвоить</button>
      </div>
      <div id="bj-res" style="margin-top:10px"></div>
    `;
    openModal('Блэкджек', _bjHtml, { subtitle: 'Набери 21 против дилера', showBalance: true });
    const getBet = wireBetPanel(modalBody, 'bj');
    const cardHtml = (c) => c.r === '?' ? '<div class="bj-card hidden">?</div>' : `<div class="bj-card ${c.s === '♥' || c.s === '♦' ? 'red' : ''}"><span>${c.r}</span><span>${c.s}</span></div>`;

    function renderBJ(d) {
      document.getElementById('bj-dealer').innerHTML = d.dealer.map(cardHtml).join('');
      document.getElementById('bj-player').innerHTML = d.player.map(cardHtml).join('');
      document.getElementById('bj-dscore').textContent = String(d.dealerScore);
      document.getElementById('bj-pscore').textContent = String(d.playerScore);
      if (d.finished) {
        matchId = null;
        document.getElementById('bj-actions').style.display = 'none';
        document.getElementById('bj-controls').style.display = 'block';
        const win = d.outcome === 'win' || d.outcome === 'blackjack';
        if (win) soundWin(); else soundLose();
        const txt = d.outcome === 'blackjack' ? `БЛЭКДЖЕК! +★ ${fmt(d.payout)}`
          : d.outcome === 'win' ? `Победа! +★ ${fmt(d.payout)}`
          : d.outcome === 'push' ? `Ничья · возврат ★ ${fmt(d.payout)}`
          : d.outcome === 'bust' ? 'Перебор (>21)' : 'Дилер выиграл';
        document.getElementById('bj-res').innerHTML = `<div class="md-card" style="text-align:center;border-color:${win ? '#2ed573' : '#ff4757'}"><strong>${txt}</strong></div>`;
        loadMe();
      } else {
        matchId = d.matchId;
        document.getElementById('bj-controls').style.display = 'none';
        document.getElementById('bj-actions').style.display = 'flex';
        document.getElementById('bj-res').innerHTML = '';
      }
    }

    document.getElementById('btn-bj-deal').onclick = async () => {
      try { renderBJ(await api('games/blackjack/start', { bet: getBet() })); } catch (e) { toast(e.message); }
    };
    modalBody.querySelectorAll('[data-bja]').forEach((b) => {
      b.onclick = async () => {
        if (!matchId) return;
        try { renderBJ(await api('games/blackjack/action', { matchId, action: b.dataset.bja })); } catch (e) { toast(e.message); }
      };
    });
  }

  // 4. MINES 3x3
  function openMinesGame() {
    let minesCount = 3;
    let matchId = null;
    let mults = [1.44, 2.30, 4.03, 8.06, 20.16, 80.64];
    const _minesHtml = `
      <div class="mines-cfg" id="mines-cfg">
        ${[3,4,5,6].map((m) => `<button class="md-mult-pill ${m === 3 ? 'active' : ''}" data-mc="${m}">${m} мин</button>`).join('')}
      </div>
      <div class="mines-mult-strip" id="mines-mstrip"></div>
      <div class="mines-grid" id="mines-grid">
        ${Array.from({ length: 9 }, (_, i) => `<button class="mines-cell" data-mcell="${i}">?</button>`).join('')}
      </div>
      <div id="mines-start-box">
        ${betPanelHtml('mines', 100)}
        <button class="md-btn md-btn-primary md-btn-full" id="btn-mines-start">Начать игру</button>
      </div>
      <button class="md-btn md-btn-primary md-btn-full" id="btn-mines-cashout" style="display:none" disabled>Забрать (со 2-го кристалла)</button>
      <div id="mines-res" style="margin-top:8px"></div>
    `;
    openModal('Мины 3×3', _minesHtml, { subtitle: 'Поле 3×3 · до ×80,64', showBalance: true });
    const getBet = wireBetPanel(modalBody, 'mines');
    function drawMultStrip(step) {
      document.getElementById('mines-mstrip').innerHTML = mults.map((m, i) => `<span class="mines-m-pill ${i + 1 === step ? 'active' : ''}">${i + 1}: ×${m}</span>`).join('');
    }
    drawMultStrip(0);

    modalBody.querySelectorAll('[data-mc]').forEach((b) => {
      b.onclick = () => {
        if (matchId) return;
        minesCount = Number(b.dataset.mc);
        modalBody.querySelectorAll('[data-mc]').forEach((x) => x.classList.toggle('active', x === b));
      };
    });

    document.getElementById('btn-mines-start').onclick = async () => {
      try {
        const res = await api('games/mines/start', { bet: getBet(), minesCount });
        matchId = res.matchId;
        mults = res.multipliers;
        drawMultStrip(0);
        document.getElementById('mines-start-box').style.display = 'none';
        const co = document.getElementById('btn-mines-cashout');
        co.style.display = 'block';
        co.disabled = true;
        co.textContent = 'Открой минимум 2 кристалла';
        document.getElementById('mines-res').innerHTML = '';
        modalBody.querySelectorAll('.mines-cell').forEach((c) => { c.className = 'mines-cell'; c.textContent = '?'; c.disabled = false; });
        loadMe();
      } catch (e) { toast(e.message); }
    };

    modalBody.querySelectorAll('[data-mcell]').forEach((cellEl) => {
      cellEl.onclick = async () => {
        if (!matchId) return;
        const idx = Number(cellEl.dataset.mcell);
        try {
          const res = await api('games/mines/pick', { matchId, cell: idx });
          if (res.hitBomb) {
            soundLose();
            matchId = null;
            res.bombs.forEach((bi) => {
              const b = modalBody.querySelector(`[data-mcell="${bi}"]`);
              if (b) { b.classList.add('bomb'); b.textContent = '💣'; }
            });
            document.getElementById('btn-mines-cashout').style.display = 'none';
            document.getElementById('mines-start-box').style.display = 'block';
            document.getElementById('mines-res').innerHTML = '<div class="md-card" style="text-align:center;border-color:#ff4757">💣 Бомба! Ставка сгорела</div>';
            loadMe();
          } else {
            soundTick();
            cellEl.classList.add('gem');
            cellEl.textContent = '💎';
            cellEl.disabled = true;
            drawMultStrip(res.opened.length);
            if (res.autoCashout) {
              soundWin();
              matchId = null;
              document.getElementById('btn-mines-cashout').style.display = 'none';
              document.getElementById('mines-start-box').style.display = 'block';
              document.getElementById('mines-res').innerHTML = `<div class="md-card" style="text-align:center;border-color:#2ed573"><strong style="color:#2ed573">ВСЁ ПОЛЕ! ×${res.mult} · +★ ${fmt(res.payout)}</strong></div>`;
              loadMe();
            } else {
              const co = document.getElementById('btn-mines-cashout');
              co.disabled = !res.canCashout;
              co.textContent = res.canCashout ? `Забрать ★ ${fmt(res.potentialPayout)} (×${res.mult})` : `Открыт 1 кристалл (забор со 2-го)`;
            }
          }
        } catch (e) { toast(e.message); }
      };
    });

    document.getElementById('btn-mines-cashout').onclick = async () => {
      if (!matchId) return;
      try {
        const res = await api('games/mines/cashout', { matchId });
        matchId = null;
        soundWin();
        res.bombs.forEach((bi) => {
          const b = modalBody.querySelector(`[data-mcell="${bi}"]`);
          if (b && !b.classList.contains('gem')) { b.classList.add('bomb'); b.textContent = '💣'; }
        });
        document.getElementById('btn-mines-cashout').style.display = 'none';
        document.getElementById('mines-start-box').style.display = 'block';
        document.getElementById('mines-res').innerHTML = `<div class="md-card" style="text-align:center;border-color:#2ed573"><strong style="color:#2ed573">Забрано ×${res.mult} · +★ ${fmt(res.payout)}!</strong></div>`;
        loadMe();
      } catch (e) { toast(e.message); }
    };
  }

  // 5. ROCKET (Crash)
  function openRocketGame() {
    let matchId = null;
    let curMult = 1.0;
    let crashAt = 2.0;
    const _rocketHtml = `
      <div class="rocket-stage">
        <div class="rocket-ship" id="rocket-ship">🚀</div>
        <div class="rocket-mult" id="rocket-mult">×1.00</div>
      </div>
      <div id="rocket-start-box">
        ${betPanelHtml('rocket', 100)}
        <button class="md-btn md-btn-primary md-btn-full" id="btn-rocket-go">Запустить ракету</button>
      </div>
      <button class="md-btn md-btn-primary md-btn-full" id="btn-rocket-cash" style="display:none;background:#2ed573;color:#0a2415">Забрать</button>
      <div id="rocket-res" style="margin-top:8px"></div>
    `;
    openModal('Ракета', _rocketHtml, { subtitle: 'Crash · забери до взрыва', showBalance: true });
    const getBet = wireBetPanel(modalBody, 'rocket');

    document.getElementById('btn-rocket-go').onclick = async () => {
      if (matchId || activeRocketTimer) return;
      try {
        const res = await api('games/rocket/start', { bet: getBet() });
        matchId = res.matchId;
        crashAt = res.crashAt;
        curMult = 1.0;
        const multEl = document.getElementById('rocket-mult');
        const ship = document.getElementById('rocket-ship');
        const cashBtn = document.getElementById('btn-rocket-cash');
        multEl.classList.remove('crashed');
        document.getElementById('rocket-start-box').style.display = 'none';
        cashBtn.style.display = 'block';
        document.getElementById('rocket-res').innerHTML = '';
        loadMe();

        const started = Date.now();
        let rocketCrashing = false;
        activeRocketTimer = setInterval(async () => {
          if (rocketCrashing || !backdrop.classList.contains('open')) return;
          const dt = (Date.now() - started) / 1000;
          curMult = +(Math.exp(dt * 0.28)).toFixed(2);
          multEl.textContent = '×' + curMult.toFixed(2);
          ship.style.transform = `translate3d(0, ${-Math.min(36, dt * 8)}px, 0)`;
          cashBtn.textContent = `Забрать ★ ${fmt(Math.round(res.bet * curMult))} (×${curMult.toFixed(2)})`;
          if (curMult >= crashAt) {
            rocketCrashing = true;
            clearInterval(activeRocketTimer); activeRocketTimer = null;
            multEl.textContent = '💥 ×' + crashAt.toFixed(2);
            multEl.classList.add('crashed');
            soundLose();
            const mid = matchId; matchId = null;
            cashBtn.style.display = 'none';
            document.getElementById('rocket-start-box').style.display = 'block';
            await api('games/rocket/cashout', { matchId: mid, mult: crashAt, crashed: true }).catch(() => {});
            const rr = document.getElementById('rocket-res'); if (rr) rr.innerHTML = `<div class="md-card" style="text-align:center;border-color:#ff4757">Ракета взорвалась на ×${crashAt.toFixed(2)}</div>`;
            loadMe();
          }
        }, 65);
      } catch (e) { toast(e.message); }
    };

    document.getElementById('btn-rocket-cash').onclick = async () => {
      if (!matchId) return;
      if (activeRocketTimer) { clearInterval(activeRocketTimer); activeRocketTimer = null; }
      const mid = matchId; matchId = null;
      document.getElementById('btn-rocket-cash').style.display = 'none';
      document.getElementById('rocket-start-box').style.display = 'block';
      try {
        const res = await api('games/rocket/cashout', { matchId: mid, mult: curMult });
        if (res.crashed) {
          soundLose();
          document.getElementById('rocket-res').innerHTML = `<div class="md-card" style="text-align:center;border-color:#ff4757">Не успел! Взрыв на ×${res.crashAt}</div>`;
        } else {
          soundWin();
          document.getElementById('rocket-res').innerHTML = `<div class="md-card" style="text-align:center;border-color:#2ed573"><strong style="color:#2ed573">Забрано ×${res.mult}! +★ ${fmt(res.payout)}</strong></div>`;
        }
        loadMe();
      } catch (e) { toast(e.message); }
    };
  }

  // 6. ROULETTE (Authentic 37-sector European Roulette SVG wheel + rolling ball)
  function openRouletteGame() {
    let color = 'red';
    let wheelAngle = 0;
    let ballAngle = 0;
    let busy = false;
    const EURO_WHEEL = [
      0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10,
      5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26
    ];
    const RED_SET = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
    const cx = 140, cy = 140;
    const step = 360 / 37;

    // 8 metallic diamond deflectors around the wooden rim
    const deflectors = Array.from({ length: 8 }, (_, k) => {
      const deg = k * 45;
      return `<g transform="rotate(${deg} ${cx} ${cy})">
        <polygon points="140,12 145,16 140,20 135,16" fill="url(#rMetal)" stroke="#2a1609" stroke-width="0.6"/>
      </g>`;
    }).join('');

    // 37 sectors (outer number cell + inner pocket + crisp rotated white numeral)
    const sectors = EURO_WHEEL.map((num, idx) => {
      const midDeg = idx * step;
      const a0 = (midDeg - step / 2 - 90) * Math.PI / 180;
      const a1 = (midDeg + step / 2 - 90) * Math.PI / 180;
      const rOut = 112, rMid = 84, rIn = 66;
      const p = (r, a) => [(cx + r * Math.cos(a)).toFixed(2), (cy + r * Math.sin(a)).toFixed(2)];
      const [ox0, oy0] = p(rOut, a0), [ox1, oy1] = p(rOut, a1);
      const [mx0, my0] = p(rMid, a0), [mx1, my1] = p(rMid, a1);
      const [ix0, iy0] = p(rIn, a0),  [ix1, iy1] = p(rIn, a1);

      const isZero = num === 0;
      const isRed = RED_SET.has(num);
      const outerFill = isZero ? '#1e8449' : (isRed ? '#c0392b' : '#1e242b');
      const innerFill = isZero ? '#156135' : (isRed ? '#96291e' : '#14181e');

      return `
        <path d="M${mx0},${my0} L${ox0},${oy0} A${rOut},${rOut} 0 0,1 ${ox1},${oy1} L${mx1},${my1} A${rMid},${rMid} 0 0,0 ${mx0},${my0} Z" fill="${outerFill}" stroke="#cbb47e" stroke-width="0.8"/>
        <path d="M${ix0},${iy0} L${mx0},${my0} A${rMid},${rMid} 0 0,1 ${mx1},${my1} L${ix1},${iy1} A${rIn},${rIn} 0 0,0 ${ix0},${iy0} Z" fill="${innerFill}" stroke="#b89f69" stroke-width="0.7"/>
        <text x="${cx}" y="${cy - 95.5}" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="8.4" font-weight="800" font-family="-apple-system,BlinkMacSystemFont,sans-serif" transform="rotate(${midDeg.toFixed(2)} ${cx} ${cy})">${num}</text>
      `;
    }).join('');

    const roulHtml = `
      <div class="roul-euro-stage">
        <div class="roul-euro-wrap">
          <svg class="roul-euro-ptr" viewBox="0 0 24 22" width="22" height="20" aria-hidden="true">
            <path d="M12 20 L3 4 L21 4 Z" fill="#ffffff" stroke="#181526" stroke-width="2" stroke-linejoin="round"/>
          </svg>
          <svg viewBox="0 0 280 280" class="roul-euro-svg" id="roul-svg">
            <defs>
              <radialGradient id="rWood" cx="50%" cy="50%" r="50%">
                <stop offset="72%" stop-color="#3e200f"/>
                <stop offset="86%" stop-color="#5e3218"/>
                <stop offset="96%" stop-color="#2c1508"/>
                <stop offset="100%" stop-color="#190b04"/>
              </radialGradient>
              <radialGradient id="rCone" cx="45%" cy="40%" r="55%">
                <stop offset="0%" stop-color="#5c3118"/>
                <stop offset="65%" stop-color="#331a0c"/>
                <stop offset="100%" stop-color="#1f0e06"/>
              </radialGradient>
              <linearGradient id="rMetal" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#ffffff"/>
                <stop offset="45%" stop-color="#cfd6df"/>
                <stop offset="100%" stop-color="#7c8796"/>
              </linearGradient>
              <radialGradient id="rBall" cx="35%" cy="35%" r="65%">
                <stop offset="0%" stop-color="#ffffff"/>
                <stop offset="70%" stop-color="#e8ecf1"/>
                <stop offset="100%" stop-color="#9aa3b0"/>
              </radialGradient>
            </defs>

            <!-- Static wooden outer rim + deflectors -->
            <circle cx="140" cy="140" r="137" fill="url(#rWood)" stroke="#6d3d1f" stroke-width="2"/>
            <circle cx="140" cy="140" r="115" fill="none" stroke="#c8a962" stroke-width="1.6"/>
            ${deflectors}

            <!-- Rotating European rotor (37 numbers + pockets + cone + silver turret) -->
            <g id="roul-rotor" class="roul-rotor">
              ${sectors}
              <circle cx="140" cy="140" r="112" fill="none" stroke="#d8bd7c" stroke-width="1.4"/>
              <circle cx="140" cy="140" r="84" fill="none" stroke="#d8bd7c" stroke-width="1.1"/>
              <circle cx="140" cy="140" r="66" fill="url(#rCone)" stroke="#d4af37" stroke-width="2.4"/>
              <circle cx="140" cy="140" r="56" fill="none" stroke="rgba(212,175,55,0.35)" stroke-width="1"/>
              <!-- Silver 4-spoke metallic turret with 4 spheres -->
              <rect x="136.5" y="96" width="7" height="88" rx="3.5" fill="url(#rMetal)"/>
              <rect x="96" y="136.5" width="88" height="7" rx="3.5" fill="url(#rMetal)"/>
              <circle cx="140" cy="95" r="6.5" fill="url(#rMetal)" stroke="#5c6573" stroke-width="0.8"/>
              <circle cx="140" cy="185" r="6.5" fill="url(#rMetal)" stroke="#5c6573" stroke-width="0.8"/>
              <circle cx="95" cy="140" r="6.5" fill="url(#rMetal)" stroke="#5c6573" stroke-width="0.8"/>
              <circle cx="185" cy="140" r="6.5" fill="url(#rMetal)" stroke="#5c6573" stroke-width="0.8"/>
              <circle cx="140" cy="140" r="14" fill="url(#rMetal)" stroke="#5c6573" stroke-width="1.2"/>
              <circle cx="140" cy="140" r="6.5" fill="#d4af37" stroke="#fff3b0" stroke-width="0.8"/>
            </g>

            <!-- Orbiting ivory ball -->
            <g id="roul-ball-orbit" class="roul-ball-orbit">
              <circle id="roul-ball-dot" cx="140" cy="64" r="5.2" fill="url(#rBall)" stroke="rgba(0,0,0,0.45)" stroke-width="0.8" opacity="0"/>
            </g>
          </svg>
        </div>
        <div class="roul-status" id="roul-status">Выбери цвет и крути</div>
      </div>

      <div class="roul-color-grid">
        <button class="roul-cbtn-v2 red active" data-rc="red">
          <strong>Красное</strong>
          <span>×2</span>
        </button>
        <button class="roul-cbtn-v2 zero" data-rc="zero">
          <strong>Зеро</strong>
          <span>×24</span>
        </button>
        <button class="roul-cbtn-v2 black" data-rc="black">
          <strong>Чёрное</strong>
          <span>×2</span>
        </button>
      </div>

      ${betPanelHtml('roul', 100)}
      <div class="roul-bet-hint">Ставка от 1, без лимита</div>
      <button class="md-btn md-btn-primary md-btn-full roul-spin-btn" id="btn-roul-spin">Крутить</button>
      <div id="roul-res" style="margin-top:8px"></div>
    `;

    openModal('Рулетка', roulHtml, {
      subtitle: 'Красное и чёрное ×2, зеро ×24',
      showBalance: true,
    });

    const getBet = wireBetPanel(modalBody, 'roul');
    modalBody.querySelectorAll('[data-rc]').forEach((b) => {
      b.onclick = () => {
        if (busy) return;
        soundClick();
        color = b.dataset.rc;
        modalBody.querySelectorAll('[data-rc]').forEach((x) => x.classList.toggle('active', x === b));
      };
    });

    document.getElementById('btn-roul-spin').onclick = async () => {
      if (busy) return;
      const btn = document.getElementById('btn-roul-spin');
      const statusEl = document.getElementById('roul-status');
      const resEl = document.getElementById('roul-res');
      busy = true;
      btn.disabled = true;
      if (resEl) resEl.innerHTML = '';
      if (statusEl) statusEl.textContent = 'Шарик в игре...';
      try {
        const res = await api('games/roulette', { bet: getBet(), color });
        if (state.user && typeof res.balance === 'number') {
          // Wait until spin lands before showing win balance, or refresh after
        }
        const winIdx = Math.max(0, EURO_WHEEL.indexOf(Number(res.number)));
        const sectorAngle = winIdx * step;
        // Rotate rotor clockwise so winning sector lands directly under the 12 o'clock white pointer
        const curMod = ((wheelAngle % 360) + 360) % 360;
        const targetMod = (360 - sectorAngle) % 360;
        let delta = targetMod - curMod;
        if (delta < 0) delta += 360;
        wheelAngle += 1440 + delta;

        // Orbit ivory ball counter-clockwise and drop into the top winning pocket (y=75)
        ballAngle -= 1080;
        const rotor = document.getElementById('roul-rotor');
        const ballOrbit = document.getElementById('roul-ball-orbit');
        const ballDot = document.getElementById('roul-ball-dot');
        if (rotor) {
          rotor.style.transition = 'transform 3.6s cubic-bezier(0.12, 0.85, 0.16, 1)';
          rotor.style.transform = `rotate(${wheelAngle.toFixed(2)}deg)`;
        }
        if (ballDot) {
          ballDot.setAttribute('opacity', '1');
          ballDot.setAttribute('cy', '24');
          addModalTimeout(() => {
            if (ballDot) ballDot.setAttribute('cy', '75');
          }, 1900);
        }
        if (ballOrbit) {
          ballOrbit.style.transition = 'transform 3.55s cubic-bezier(0.14, 0.88, 0.2, 1)';
          ballOrbit.style.transform = `rotate(${ballAngle.toFixed(2)}deg)`;
        }

        addModalTimeout(() => {
          busy = false;
          const b2 = document.getElementById('btn-roul-spin');
          const st2 = document.getElementById('roul-status');
          const r2 = document.getElementById('roul-res');
          if (!st2) return;
          if (b2) b2.disabled = false;
          const colorName = res.landed === 'red' ? 'Красное' : res.landed === 'zero' ? 'Зеро' : 'Чёрное';
          st2.innerHTML = `Выпало: <span class="roul-pill ${res.landed}">${res.number} ${colorName}</span>`;
          if (res.won) soundWin(); else soundLose();
          if (r2) {
            r2.innerHTML = res.won
              ? `<div class="md-card" style="text-align:center;border-color:#2ed573;padding:10px"><strong style="color:#2ed573">+★ ${fmt(res.payout)} (×${res.mult})</strong></div>`
              : `<div class="md-card" style="text-align:center;border-color:#ff4757;padding:10px;color:#ff8a95">Не угадал — попробуй ещё!</div>`;
          }
          loadMe();
        }, 3650);
      } catch (e) {
        busy = false;
        btn.disabled = false;
        if (statusEl) statusEl.textContent = 'Выбери цвет и крути';
        toast(e.message);
      }
    };
  }

  // CASE BATTLES
  function openBattleGame() {
    openModal('⚔️ Кейс батлы', `
      <div class="md-card">
        <label class="md-small md-muted">Кейс для батла</label>
        <select id="battle-case-sel" class="md-input" style="width:100%;margin-top:6px">
          ${state.cases.map((c) => `<option value="${c.id}">${esc(c.name)} — ★ ${fmt(c.price)}</option>`).join('')}
        </select>
        <div class="md-btn-row" style="margin-top:10px">
          <button class="md-btn md-btn-secondary" data-br="1">1 раунд</button>
          <button class="md-btn md-btn-primary" data-br="2">2 раунда</button>
          <button class="md-btn md-btn-secondary" data-br="3">3 раунда</button>
        </div>
      </div>
      <div id="battle-res" style="margin-top:10px"></div>
    `);
    modalBody.querySelectorAll('[data-br]').forEach((b) => {
      b.onclick = async () => {
        const caseId = document.getElementById('battle-case-sel').value;
        const rounds = Number(b.dataset.br);
        try {
          const res = await api('games/battle', { caseId, rounds });
          if (res.outcome === 'win') soundWin(); else soundLose();
          document.getElementById('battle-res').innerHTML = `
            <div class="md-card" style="text-align:center;border-color:${res.outcome === 'win' ? '#2ed573' : '#ff4757'}">
              <strong>${res.outcome === 'win' ? 'Победа! Забираешь все подарки!' : res.outcome === 'draw' ? 'Ничья — возврат ставки' : 'Бот оказался удачливее'}</strong>
              <div class="md-muted md-small" style="margin-top:4px">Ты: ★ ${fmt(res.userTotal)} · Бот: ★ ${fmt(res.botTotal)}</div>
            </div>
          `;
          loadMe();
          loadLive();
        } catch (e) { toast(e.message); }
      };
    });
  }

  // ---- Leaderboard ----
  function renderLeaderboard() {
    const list = state.topMode === 'win' ? state.leaderboard.byWin : state.leaderboard.byBalance;
    const podium = document.getElementById('top-podium');
    const restEl = document.getElementById('top-list');
    const order = [list[1], list[0], list[2]];
    const places = [2, 1, 3];
    podium.innerHTML = order.map((p, idx) => {
      if (!p) return '<div></div>';
      const pl = places[idx];
      return `
        <div class="md-pod p${pl}">
          ${pl === 1 ? '<svg class="md-pod-crown" viewBox="0 0 28 22" fill="none"><path d="M2 18 L5 5 L11 11 L14 2 L17 11 L23 5 L26 18 Z" fill="#ffd32a" stroke="#fff3b0" stroke-width="1.4" stroke-linejoin="round"/></svg>' : ''}
          <div class="md-pod-av">${initials(p.name)}<span class="md-pod-rank">${pl}</span></div>
          <div class="md-pod-name">${esc(p.name)}</div>
          <div class="md-pod-score">★ ${fmt(p.score)}</div>
        </div>
      `;
    }).join('');
    restEl.innerHTML = list.slice(3).map((p, idx) => `
      <div class="md-top-row">
        <span class="rk">#${idx + 4}</span>
        <span class="av">${initials(p.name)}</span>
        <span class="nm">${esc(p.name)}</span>
        <span class="sc">★ ${fmt(p.score)}</span>
      </div>
    `).join('');
  }
  document.querySelectorAll('.md-seg-btn').forEach((b) => {
    b.onclick = () => {
      state.topMode = b.dataset.top;
      document.querySelectorAll('.md-seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      renderLeaderboard();
    };
  });

  // ---- Bonuses, Promo & Referrals Handlers ----
  document.getElementById('btn-apply-promo').onclick = async () => {
    const inp = document.getElementById('promo-input');
    const code = inp.value.trim();
    if (!code) return toast('Введите промокод');
    try {
      const res = await api('bonuses/promo', { code });
      soundWin();
      inp.value = '';
      toast(`🎁 Промокод ${res.code}: +★ ${fmt(res.reward)}!`);
      await loadMe();
    } catch (e) { toast(e.message); }
  };

  document.getElementById('btn-copy-ref').onclick = () => {
    const val = document.getElementById('ref-link-input').value;
    navigator.clipboard?.writeText(val).catch(() => {});
    toast('🔗 Реферальная ссылка скопирована!');
  };
  document.getElementById('btn-claim-daily').onclick = async () => {
    try { const res = await api('bonuses/daily', {}); soundWin(); toast('🎁 Ежедневный бонус: +' + res.reward + ' ★!'); await loadMe(); } catch (e) { toast(e.message); }
  };
  document.getElementById('btn-claim-advent').onclick = async () => {
    try { const res = await api('bonuses/advent', {}); soundWin(); toast('🎄 Адвент: +' + res.rewardStars + ' ★!'); await loadMe(); } catch (e) { toast(e.message); }
  };
  document.getElementById('btn-open-calendar').onclick = () => {
    const cnt = (state.bonuses && state.bonuses.adventCount) || 0;
    openModal('Новогодний адвент', `
      <div class="md-drops-grid">
        ${[1,2,3,4,5].map((d) => `
          <div class="md-drop-cell ${d <= cnt ? 'rare' : ''}">
            <div style="font-size:22px">${d === 5 ? '🦢' : '🎁'}</div>
            <span class="nm">День ${d}</span>
            <span class="pr">${d === 5 ? 'Dark Swan NFT' : '★ ' + (25 + (d - 1) * 10)}</span>
          </div>
        `).join('')}
      </div>
    `);
  };
  document.getElementById('btn-copy-tag').onclick = () => {
    navigator.clipboard?.writeText('@MICRODROP').catch(() => {});
    toast('Скопировано: @MICRODROP');
  };
  document.getElementById('btn-claim-nick').onclick = async () => {
    try { const res = await api('bonuses/nick', {}); soundWin(); toast('⭐ Награда за @MICRODROP: +' + res.reward + ' ★!'); await loadMe(); } catch (e) { toast(e.message); }
  };

  // Sound switch
  const soundEl = document.getElementById('toggle-sound');
  soundEl.checked = state.soundOn;
  soundEl.onchange = () => {
    state.soundOn = soundEl.checked;
    localStorage.setItem('md_sound', state.soundOn ? '1' : '0');
  };

  // ---- Data Loaders ----
  async function loadMe() {
    if (!UID || !SIG) return;
    try {
      const data = await api('me', REF ? { ref: REF } : null);
      state.user = data.user;
      state.stats = data.stats;
      state.inventory = data.inventory;
      state.bonuses = data.bonuses;
      state.freeCase = data.freeCase || { available: true, nextFreeAt: 0 };
      state.referrals = data.referrals || { count: 0, earned: 0, link: '', list: [] };
      renderUser();
    } catch (e) { toast(e.message); }
  }
  async function loadCases() {
    const data = await api('cases');
    state.cases = data.cases;
    state.freeCaseDef = data.freeCase;
    state.gifts = data.gifts;
    renderCases();
    renderUpgraderUI();
  }
  async function loadLive() {
    try {
      const data = await api('live');
      state.live = (data.live || []).slice(0, 12);
      renderLive();
    } catch {}
  }
  async function loadLeaderboard() {
    try {
      const data = await api('leaderboard');
      state.leaderboard = { byWin: data.byWin, byBalance: data.byBalance };
      renderLeaderboard();
    } catch {}
  }

  // ---- Init ----
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {});
  Promise.allSettled([loadCases(), loadLive(), loadMe(), loadLeaderboard()]);
  setInterval(() => {
    if (document.hidden || state.spinning || backdrop.classList.contains('open')) return;
    loadLive();
  }, 18000);
})();
