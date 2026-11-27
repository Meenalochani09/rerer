/* ResQLink live layer
   - event-sourced shared data (Supabase REST when configured, otherwise this-browser demo mode)
   - citizen report page, officer approval with nearest-volunteer assignment, volunteer field app
   - escalation timers, roles, Leaflet map, NGO commitments, honest SitRep numbers, offline shell */
(function () {
  const W = window;
  const CFGU = W.RESQ_CONFIG || {};
  const CFG = Object.assign({ SUPABASE_URL: '', SUPABASE_KEY: '', ESCALATE_MIN: 3, ACCEPT_MIN: 3 }, CFGU);
  CFG.PINS = Object.assign({ officer: '1234', volunteer: '1234', ngo: '1234' }, CFGU.PINS || {});
  const REMOTE = !!(CFG.SUPABASE_URL && CFG.SUPABASE_KEY);
  const CID = 'c' + Math.random().toString(36).slice(2, 9);
  const EVK = 'resq_events_v1', OBK = 'resq_evt_outbox', MYK = 'resq_my_cases';
  const J = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const hhmm = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ACTIVE = ['Assigned', 'Accepted', 'Reached'];
  const UNASSIGNED = ['New', 'Suggested', 'Rejected', 'Cannot Reach'];

  /* ================= ROLE ================= */
  let ROLE = { role: 'none', name: '' };
  const ROUTES = {
    officer: ['dashboard', 'case', 'ngo', 'checkin', 'silent', 'report', 'volunteer', 'audit', 'why'],
    volunteer: ['volunteer'], ngo: ['ngo'], citizen: ['citizen'], none: []
  };
  const HOME = { officer: 'dashboard', volunteer: 'volunteer', ngo: 'ngo', citizen: 'citizen', none: 'dashboard' };
  W.isLoggedOut = () => ROLE.role === 'none';
  W.navAllowed = r => (ROUTES[ROLE.role] || []).includes(r);

  /* ================= EVENT STORE ================= */
  let EVENTS = [], RTS = 0, OB = J.get(OBK, []), READY = false;
  const SEEN = new Set(), PEND = {}, OFFV = {}, CLEV = [];
  const findCase = id => C.find(c => c.id === id);

  function hydrate(p) {
    const c = Object.assign({ tags: [], why: [], pos: [], neg: [], dup: null, w: 0, stage: 3, st: 'New', n: 1, tr: 60, cf: 70, ta: '', en: '', km: '', resp: '' }, p);
    c.cf = c.cf || Math.round(30 + c.tr * .65);
    return c;
  }
  function applyEvent(e, quiet) {
    if (!e || !e.id || SEEN.has(e.id)) return false;
    SEEN.add(e.id); EVENTS.push(e);
    switch (e.type) {
      case 'new': {
        if (!findCase(e.caseId)) {
          const c = hydrate(e.patch); c._ts = e.ts; C.push(c);
          (PEND[e.caseId] || []).sort((a, b) => a.ts - b.ts).forEach(p => { if ((c._ts || 0) <= p.ts) { Object.assign(c, p.patch); c._ts = p.ts; } });
          delete PEND[e.caseId];
          if (!quiet && e.cid !== CID && ROLE.role === 'officer') { toast('🚨 New report ' + c.id + ' · ' + c.loc + ', ' + c.district); beep(); }
        }
        break;
      }
      case 'patch': {
        const c = findCase(e.caseId);
        if (c) {
          if ((c._ts || 0) <= e.ts) {
            const pv = c.vol, ps = c.st;
            Object.assign(c, e.patch); c._ts = e.ts;
            if (!quiet && e.cid !== CID) onChange(c, pv, ps);
          }
        } else (PEND[e.caseId] = PEND[e.caseId] || []).push(e);
        break;
      }
      case 'claim': case 'claimstage': CLEV.push(e); rebuildNgo(); break;
      case 'vol': OFFV[e.volId] = !!e.off; break;
      case 'aud': if (e.cid !== CID && e.row) AUD.unshift(e.row); break;
    }
    return true;
  }
  function onChange(c, pv, ps) {
    if (ROLE.role === 'volunteer' && c.vol === ROLE.volId && pv !== c.vol) { toast('🚨 New task assigned: ' + c.id + ' · ' + c.loc); beep(); try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {} }
    if (ROLE.role === 'officer') {
      if (c.st === 'Cannot Reach' && ps !== 'Cannot Reach') { toast('⛔ ' + c.id + ': volunteer cannot reach — reassign'); beep(); }
      else if (c.st === 'Resolved' && ps !== 'Resolved') toast('✔ ' + c.id + ' resolved by field volunteer');
      else if (c.st === 'Accepted' && ps !== 'Accepted') toast('✔ ' + c.id + ' accepted by ' + c.resp);
    }
  }
  function saveCache() { J.set(EVK, EVENTS.slice(-4000)); }
  function emit(e) {
    e.id = 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    e.ts = Date.now(); e.cid = CID; e.by = ROLE.name || ROLE.role;
    applyEvent(e); saveCache(); pushRemote(e); uiChanged();
    return e;
  }
  W.resqEmit = emit;

  /* ---- remote (Supabase REST) ---- */
  const hdr = () => ({ apikey: CFG.SUPABASE_KEY, Authorization: 'Bearer ' + CFG.SUPABASE_KEY, 'Content-Type': 'application/json' });
  async function sbPost(e) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(CFG.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/events', { method: 'POST', headers: Object.assign(hdr(), { Prefer: 'return=minimal' }), body: JSON.stringify({ id: e.id, ts: e.ts, data: e }), signal: ctl.signal });
      if (!r.ok && r.status !== 409) throw new Error('HTTP ' + r.status);
    } finally { clearTimeout(t); }
  }
  async function pushRemote(e) {
    if (!REMOTE) return;
    try { await sbPost(e); setNet(true); } catch (err) { OB.push(e); J.set(OBK, OB); setNet(false); }
  }
  async function flushOB() {
    if (!REMOTE || !OB.length) return;
    while (OB.length) { try { await sbPost(OB[0]); OB.shift(); J.set(OBK, OB); } catch (e) { setNet(false); return; } }
    setNet(true);
  }
  let pulling = false;
  async function pull() {
    if (!REMOTE || pulling) return; pulling = true;
    try {
      const r = await fetch(CFG.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/events?select=data,ts&ts=gte.' + RTS + '&order=ts.asc&limit=1000', { headers: hdr() });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const rows = await r.json(); let n = 0;
      rows.forEach(x => { RTS = Math.max(RTS, x.ts); if (applyEvent(x.data, !READY)) n++; });
      if (n) { saveCache(); uiChanged(); }
      setNet(true);
    } catch (e) { setNet(false); } finally { pulling = false; }
  }
  let NETOK = true;
  function setNet(ok) {
    if (ok !== undefined) NETOK = ok; ok = NETOK;
    const el = document.getElementById('net'); if (!el) return;
    if (!REMOTE) { el.className = 'tg Suggested'; el.textContent = '● Demo mode · this browser only'; el.title = 'Add Supabase keys in config.js to share data between devices'; return; }
    el.className = 'tg ' + (ok ? 'Assigned' : 'Suggested');
    el.textContent = ok ? '● Live · shared cloud' + (OB.length ? ' (' + OB.length + ' queued)' : '') : '● Offline · ' + OB.length + ' change(s) saved on device';
    el.title = ok ? 'Synced with the shared database' : 'Changes are kept on this device and will sync automatically';
  }
  addEventListener('storage', ev => {
    if (ev.key !== EVK || !ev.newValue) return;
    try { let n = 0; JSON.parse(ev.newValue).sort((a, b) => a.ts - b.ts).forEach(e => { if (applyEvent(e)) n++; }); if (n) uiChanged(); } catch (e) {}
  });
  addEventListener('online', () => { flushOB(); pull(); });
  let AC = null;
  function beep() { try { AC = AC || new (W.AudioContext || W.webkitAudioContext)(); const o = AC.createOscillator(), g = AC.createGain(); o.connect(g); g.connect(AC.destination); o.frequency.value = 880; g.gain.value = .05; o.start(); o.stop(AC.currentTime + .15); } catch (e) {} }

  /* ---- UI refresh (never while someone is typing) ---- */
  const AUTO = ['dashboard', 'case', 'volunteer', 'report', 'audit', 'ngo', 'checkin'];
  let ut = 0;
  function uiChanged() {
    clearTimeout(ut);
    ut = setTimeout(() => {
      updateTrackers(); setNet();
      const a = document.activeElement;
      const typing = a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && document.getElementById('app').contains(a);
      if (!AUTO.includes(S.cur) || typing || document.getElementById('modal')) return;
      render();
    }, 250);
  }

  /* ================= VOLUNTEERS & ASSIGNMENT ================= */
  const FIRST = ['Karthik', 'Priya', 'Ravi', 'Meena', 'Suresh', 'Anitha', 'Murugan', 'Lakshmi', 'Vijay', 'Divya', 'Selvam', 'Kavya', 'Arun', 'Nithya', 'Prakash'];
  const SKS = [['rescue', 'shelter'], ['medical', 'shelter'], ['food', 'water'], ['water', 'rescue'], ['rescue', 'medical']];
  const NEEDSK = { rescue: ['rescue'], medical: ['medical'], shelter: ['shelter', 'rescue'], food: ['food', 'water'], water: ['water', 'food'] };
  const VOLS = [];
  (function () {
    const sd = i => { const x = Math.sin(i * 9973) * 10000; return x - Math.floor(x); };
    let i = 0;
    Object.entries(DISTRICT_GEO).forEach(([d, g]) => {
      const n = d === 'Chennai' ? 8 : 3;
      for (let k = 0; k < n; k++, i++) VOLS.push({ id: 'V-' + String(100 + i), name: FIRST[i % FIRST.length] + ' ' + String.fromCharCode(65 + (i * 7) % 26), district: d, lat: g[0] + (sd(i) - .5) * .2, lon: g[1] + (sd(i + 500) - .5) * .2, skills: SKS[i % SKS.length] });
    });
  })();
  const volById = id => VOLS.find(v => v.id === id);

  /* sample vulnerable-household registry for every other district (Chennai's 8 are defined in index.html) */
  (function () {
    const WHOK = ['bed', 'dia', 'pre', 'eld'], STS = ['Safe', 'Waiting', 'No reply', 'Needs help', 'Waiting', 'No reply'];
    let n = 500;
    Object.entries(DISTRICT_GEO).forEach(([d, g], di) => {
      if (d === 'Chennai') return;
      const vs = VOLS.filter(v => v.district === d);
      for (let j = 0; j < 4; j++, n++) {
        const st = STS[(di + j * 2) % STS.length], who = [WHOK[(di + j) % 4]].concat((di + j) % 3 === 0 ? [WHOK[(di + j + 1) % 4]] : []);
        const v = vs.length ? vs[j % vs.length] : null;
        H.push({ id: 'H-' + n, w: g[2][j % g[2].length], who, v: v ? v.name.split(' ')[0] : 'Volunteer', st, t: st === 'No reply' ? 30 + ((di * 3 + j) % 3) * 5 : st === 'Safe' ? 6 + (di + j) % 9 : 10 + (di * 2 + j * 3) % 18, km: +(0.6 + ((di * 5 + j * 3) % 20) / 10).toFixed(1), done: false, d });
      }
    });
    const sv = J.get('resq_households', null);
    if (sv) sv.forEach(x => { const h = H.find(y => y.id === x.id); if (h) Object.assign(h, x); });
  })();

  /* silent-blackout zones: Chennai's two original wards plus two sample zones per other district */
  const ZONES = [
    { id: 'Z-14', district: 'Chennai', name: 'Ward 14 · Pallikaranai', lat: 12.9373, lon: 80.2150, hh: 14, why: 'Zero incoming signals in 30 min. Power grid and cellular towers likely down.', cmp: [['Ward 13 · Velachery', 92], ['Ward 15 · Perungudi', 81], ['Ward 186 · Ennore', 76]] },
    { id: 'Z-187', district: 'Chennai', name: 'Ward 187 · Manali', lat: 13.1667, lon: 80.2667, hh: 9, why: '9 pre-registered vulnerable residents unresponsive · suspected communication blackout.', cmp: [['Ward 13 · Velachery', 92], ['Ward 15 · Perungudi', 81], ['Ward 186 · Ennore', 76]] }
  ];
  (function () {
    const WHYS = ['Zero incoming signals in 30 min. Power and cellular towers likely down.', 'Registered households unresponsive to the safety SMS · suspected communication blackout.', 'Road cut off and mobile network not reachable since the last check-in round.'];
    Object.entries(DISTRICT_GEO).forEach(([d, g], di) => {
      if (d === 'Chennai') return;
      const pl = g[2];
      for (let j = 0; j < 2; j++) {
        const place = pl[(j + 1) % pl.length], hh = 6 + ((di * 5 + j * 3) % 13);
        let h = 0; (d + place).split('').forEach(ch => h = (h * 31 + ch.charCodeAt(0)) >>> 0);
        const cmp = pl.filter(x => x !== place).slice(0, 3).map((x, k) => [x, 70 + ((di * 7 + k * 9 + j * 4) % 25)]);
        ZONES.push({ id: 'Z-' + di + '-' + j, district: d, name: place + ' (' + d + ')', lat: g[0] + (((h % 1000) / 1000) - .5) * .12, lon: g[1] + ((((h >> 10) % 1000) / 1000) - .5) * .12, hh, why: WHYS[(di + j) % WHYS.length], cmp });
      }
    });
  })();
  W.zsel2 = id => { S.zs = id; render(); };
  R.silent = function () {
    const sd = S.sd || (S.district && S.district !== 'ALL' ? S.district : 'Chennai');
    const list = ZONES.filter(z => sd === 'ALL' || z.district === sd);
    const z = list.find(x => x.id === S.zs) || list[0];
    const dsel = '<select style="width:auto;min-width:200px" aria-label="District" onchange="S.sd=this.value;S.zs=null;render()"><option value="ALL"' + (sd === 'ALL' ? ' selected' : '') + '>All Tamil Nadu</option>' + TN_DISTRICTS.map(d => '<option' + (sd === d ? ' selected' : '') + '>' + d + '</option>').join('') + '</select>';
    let mapHtml;
    if (W.L) { MAPD['lm-sil'] = { zones: list, sel: z && z.id }; mapHtml = lmDiv('lm-sil', 420); }
    else {
      const la = list.map(x => x.lat), lo = list.map(x => x.lon), pad = .08, a0 = Math.min(...la) - pad, a1 = Math.max(...la) + pad, o0 = Math.min(...lo) - pad, o1 = Math.max(...lo) + pad;
      mapHtml = '<svg class="map" viewBox="0 0 600 420" role="img" aria-label="Silent blackout zones"><rect width="600" height="420" fill="#081d33" rx="12"/>' + list.map(x => { const px = 40 + (x.lon - o0) / (o1 - o0) * 520, py = 380 - (x.lat - a0) / (a1 - a0) * 340; return '<g class="mk" onclick="zsel2(\'' + x.id + '\')"><circle cx="' + px + '" cy="' + py + '" r="' + (z && x.id === z.id ? 22 : 16) + '" fill="#a855f755" stroke="#a855f7" stroke-width="2"/><text x="' + (px + 20) + '" y="' + (py + 4) + '" fill="#e9d5ff" font-size="11" font-weight="700">' + esc(x.name.split(' (')[0]) + '</text></g>'; }).join('') + '</svg><div class="mu" style="font-size:11px">Offline fallback plot. The street map loads when internet is available.</div>';
    }
    return '<div class="row" style="margin-bottom:12px"><h2 style="margin:0">Silent Blackout Zones</h2><span class="sp"></span><label class="mu" style="font-size:13px">District</label>' + dsel + '</div>' +
      '<div class="g21"><div class="card">' + mapHtml + '<div class="mu" style="font-size:11px;margin-top:6px">' + list.length + ' sample zone(s) shown. Zone positions are approximate, not surveyed.</div></div><div><span class="note">◪ Missing Signal Detector: Highlights possible power/cellular grid collapse</span><div style="height:10px"></div>' +
      list.map(x => '<div class="card" style="border-color:' + (z && x.id === z.id ? 'var(--purple)' : 'var(--card-border)') + ';cursor:pointer" onclick="zsel2(\'' + x.id + '\')"><b style="color:#d8b4fe">◪ ' + esc(x.name) + '</b><br>' + x.hh + ' pre-registered vulnerable homes, 0 responses in 30 min. ' + esc(x.why) + '</div>').join('') +
      (z ? '<div class="card"><h3>Official Precautionary Suggestion</h3><b>Deploy satellite radio unit or scout volunteer</b> to ' + esc(z.name) + '. <span class="tg Suggested">Suggested</span><div class="row" style="margin-top:10px"><button class="btn p sm" onclick="toast(\'Radio patrol authorized: ' + esc(z.name.split(' (')[0]).replace(/\'/g, '') + '\');aud(\'Scout check authorised\',\'' + esc(z.name).replace(/\'/g, '') + '\')">Approve Scout Check</button><button class="btn r sm" onclick="toast(\'Suggestion dismissed\')">Dismiss</button></div></div>' +
        '<div class="card"><h3>Active Neighboring Area Comparison</h3>' + z.cmp.map(w => '<div class="bar"><span style="width:150px">' + esc(w[0]) + '</span><i style="width:' + w[1] + 'px;background:var(--low)"></i><span>' + w[1] + '% active response</span></div>').join('') + '</div>' : '<div class="card mu">No silent zones in this district.</div>') + '</div></div>';
  };
  const hav = (a, b, c, d) => { const r = x => x * Math.PI / 180, dl = r(c - a), dn = r(d - b), h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dn / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
  const skillOk = (v, need) => (NEEDSK[need] || ['rescue']).some(s => v.skills.includes(s));
  const busySet = () => new Set(C.filter(c => c.vol && ACTIVE.includes(c.st)).map(c => c.vol));
  function suggest(c, busy, excl) {
    let best = null;
    for (const v of VOLS) {
      if (busy.has(v.id) || OFFV[v.id] || (excl && excl.includes(v.id))) continue;
      const d = hav(c.lat, c.lon, v.lat, v.lon), m = skillOk(v, c.t), key = (m ? 0 : 40) + d;
      if (!best || key < best.key) best = { v, d, key, match: m };
    }
    return best;
  }
  function nearest(c, n) {
    const busy = busySet(), ex = c.excl || [];
    return VOLS.filter(v => !busy.has(v.id) && !OFFV[v.id] && !ex.includes(v.id)).map(v => ({ v, d: hav(c.lat, c.lon, v.lat, v.lon), m: skillOk(v, c.t) })).sort((a, b) => (a.m ? 0 : 40) + a.d - ((b.m ? 0 : 40) + b.d)).slice(0, n);
  }
  const vLabel = v => v.name + ' · ' + v.skills[0];
  function escOf(c) {
    if (!c.live) return c.st === 'Cannot Reach' ? 'blocked' : '';
    const now = Date.now();
    if (c.st === 'Cannot Reach') return 'blocked';
    if ((c.st === 'New' || c.st === 'Suggested') && now - c.createdAt >= CFG.ESCALATE_MIN * 60000) return 'unreviewed';
    if (c.st === 'Assigned' && c.assignedAt && now - c.assignedAt >= CFG.ACCEPT_MIN * 60000) return 'noaccept';
    return '';
  }
  const ESCTXT = { unreviewed: 'no officer decision yet', noaccept: 'volunteer has not accepted', blocked: 'volunteer cannot reach — reassign' };
  W.caseOrder = (a, b) => {
    const rk = c => c.st === 'Resolved' ? 3 : escOf(c) ? 0 : (c.live && UNASSIGNED.includes(c.st)) ? 1 : 2;
    return rk(a) - rk(b) || b.s - a.s;
  };
  function refreshSuggestions() {
    const busy = busySet();
    C.forEach(c => {
      if (UNASSIGNED.includes(c.st)) {
        const s = suggest(c, busy, c.excl || []);
        if (s) { c._sv = s.v.id; c.resp = vLabel(s.v); c.km = s.d.toFixed(1); } else { c._sv = null; c.resp = 'No free volunteer nearby'; c.km = '–'; }
      } else if (c.vol && volById(c.vol)) {
        const v = volById(c.vol); c.resp = vLabel(v); c.km = hav(c.lat, c.lon, v.lat, v.lon).toFixed(1);
      }
      if (c.live) {
        c.w = Math.max(0, Math.round((Date.now() - c.createdAt) / 60000));
        c.tags = (c.tags || []).filter(t => !/^Escalated/.test(t));
        const e = escOf(c); if (e && c.st !== 'Resolved') c.tags.push('Escalated · ' + ESCTXT[e]);
      }
    });
    S.open = C.filter(c => c.st !== 'Resolved').length;
    S.await = C.filter(c => c.st === 'New' || c.st === 'Suggested').length;
  }

  /* ================= OFFICER ACTIONS ================= */
  W.aud = function (a, d, w) {
    const row = [hhmm(), w || (ROLE.role === 'volunteer' ? 'Volunteer ' + ROLE.name : ROLE.role === 'ngo' ? ROLE.name : 'Officer Dispatcher'), a, d];
    AUD.unshift(row);
    if (READY) emit({ type: 'aud', row });
  };
  function assignTo(c, v, d, verb) {
    emit({ type: 'patch', caseId: c.id, patch: { st: 'Assigned', stage: 5, vol: v.id, resp: vLabel(v), km: d.toFixed(1), assignedAt: Date.now() } });
    aud(verb || 'Approved Dispatch', c.id + ' → ' + vLabel(v) + ' (' + d.toFixed(1) + ' km)');
    toast('✔ ' + c.id + ' dispatched: ' + vLabel(v) + ' · ' + d.toFixed(1) + ' km');
  }
  function advanceQueue() {
    const f = S.filter || 'All', q = C.slice().sort(W.caseOrder).filter(c => (S.district === 'ALL' || c.district === S.district) && (f === 'All' || (f !== 'Silent Zones' && T[c.t][1] === f)) && !W.isDone(c));
    S.picked = false; if (q.length) S.sel = C.indexOf(q[0]);
  }
  W.isDone = W.isDone || (c => ['Assigned', 'Accepted', 'Reached', 'Resolved'].includes(c.st));
  W.act = function (a) {
    const c = cur(); if (!c) return;
    if (a === 'ok') {
      if (ACTIVE.includes(c.st)) return toast('Already assigned to ' + c.resp);
      if (c.st === 'Resolved') return toast('Case already resolved');
      const s = suggest(c, busySet(), c.excl || []);
      if (!s) return toast('⚠ No free volunteer available — case stays in queue');
      assignTo(c, s.v, s.d); S.lastOk = { id: c.id, vol: vLabel(s.v), km: s.d.toFixed(1), at: Date.now() }; setTimeout(render, 9200); advanceQueue();
    } else if (a === 'no') {
      emit({ type: 'patch', caseId: c.id, patch: { st: 'Rejected' } }); aud('Rejected AI suggestion', c.id); toast('Suggestion rejected; case kept in queue');
    } else if (a === 'edit') openAlloc(c.id);
    else if (a === 'done') { emit({ type: 'patch', caseId: c.id, patch: { st: 'Resolved', stage: 6, resolvedAt: Date.now() } }); aud('Case Resolved', c.id); toast(c.id + ' confirmed resolved'); advanceQueue(); }
    render();
  };
  function openAlloc(id) {
    const c = findCase(id); if (!c) return; closeModal();
    const list = nearest(c, 8), d = document.createElement('div'); d.className = 'modal-bg'; d.id = 'modal';
    d.onclick = e => { if (e.target === d) closeModal(); };
    d.innerHTML = '<div class="modal"><h2>✎ Choose volunteer</h2><div class="mu" style="font-size:12px">Nearest free volunteers for <b>' + esc(c.id) + '</b> (' + esc(c.loc) + ')</div><div style="margin-top:10px">' +
      (list.length ? list.map(x => '<div class="volrow" onclick="pickVol(\'' + c.id + '\',\'' + x.v.id + '\')"><b>' + esc(x.v.name) + '</b> <span class="mu">· ' + esc(x.v.district) + '</span><div class="mu" style="font-size:12px">' + x.v.skills.join(', ') + ' · ' + x.d.toFixed(1) + ' km ' + (x.m ? '<span style="color:var(--low)">✔ skill match</span>' : '<span style="color:var(--high)">no skill match</span>') + '</div></div>').join('') : '<div class="mu">No free volunteers.</div>') +
      '</div><div class="row" style="margin-top:12px"><button class="btn" onclick="closeModal()">Cancel</button></div></div>';
    document.body.appendChild(d);
  }
  W.pickVol = function (cid, vid) { const c = findCase(cid), v = volById(vid); closeModal(); if (!c || !v) return; const dd = hav(c.lat, c.lon, v.lat, v.lon); assignTo(c, v, dd, 'Edited responder'); S.lastOk = { id: c.id, vol: vLabel(v), km: dd.toFixed(1), at: Date.now() }; setTimeout(render, 9200); advanceQueue(); render(); };
  W.vAct = function (cid, st) {
    const c = findCase(cid); if (!c) return;
    let patch, msg;
    if (st === 'acc') { patch = { st: 'Accepted', acceptedAt: Date.now() }; msg = 'Task accepted'; }
    else if (st === 'rch') { patch = { st: 'Reached', reachedAt: Date.now() }; msg = 'Marked reached'; }
    else if (st === 'done') { patch = { st: 'Resolved', stage: 6, resolvedAt: Date.now() }; msg = 'Resolved — well done'; }
    else { patch = { st: 'Cannot Reach', stage: 4, excl: (c.excl || []).concat(c.vol ? [c.vol] : []), vol: null }; msg = 'Control room alerted: route blocked'; }
    emit({ type: 'patch', caseId: cid, patch });
    aud('Field responder: ' + patch.st, cid, 'Volunteer ' + (ROLE.name || ''));
    toast('✔ ' + msg); render();
  };
  W.tsetCase = (id, st) => W.vAct(id, st);
  W.broadcastSyncEvent = function () {}; W.pushSync = async () => true; W.flushOutbox = async () => {}; W.fileReport = async () => {};

  /* ================= CREATE / DEDUPE CASES ================= */
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9஀-௿]/g, '');
  W.findDup = function (o) {
    const l = norm(o.loc); if (!l || l.includes('pending')) return null;
    return C.find(c => c.st !== 'Resolved' && c.district === o.district && norm(c.loc) === l && c.t === o.need) || null;
  };
  function newId() { let id; do { id = 'RQ-' + (Math.floor(Math.random() * 9e5) + 1e5); } while (findCase(id)); return id; }
  W.createLiveCase = function (o) {
    const d = o.district || 'Chennai', need = o.need || 'rescue', dup = W.findDup({ district: d, loc: o.loc, need });
    const text = (o.text || '').trim();
    if (dup) {
      const n = (dup.dup ? dup.dup.length : 0) + 1;
      emit({ type: 'patch', caseId: dup.id, patch: { dup: (dup.dup || []).concat([[hhmm(), o.source || 'Report', text.slice(0, 80) || 'Same place, same need']]), tr: Math.min(99, (dup.tr || 60) + 5), s: Math.min(99, dup.s + 2), tags: (dup.tags || []).filter(t => !/^Merged/.test(t)).concat(['Merged x' + (n + 1)]) } });
      aud('Merged duplicate report', dup.id + ' ← ' + (o.source || 'report'), 'ResQLink AI');
      return { id: dup.id, merged: true };
    }
    const geo = DISTRICT_GEO[d] || [13.0827, 80.2707];
    let h = 0; String(o.loc || '').split('').forEach(ch => h = (h * 31 + ch.charCodeAt(0)) >>> 0);
    const hasGeo = o.lat != null && o.lon != null && !isNaN(o.lat);
    const lat = hasGeo ? +o.lat : geo[0] + (((h % 1000) / 1000) - .5) * .08, lon = hasGeo ? +o.lon : geo[1] + ((((h >> 10) % 1000) / 1000) - .5) * .08;
    const base = { rescue: 45, medical: 42, shelter: 30, food: 25, water: 27 }[need] || 30, nn = Math.max(1, +o.n || 1), vul = (o.vul || []).length;
    const score = o.score != null ? o.score : Math.min(99, base + (o.life ? 25 : 0) + (vul ? 20 : 0) + (o.lowBattery ? 15 : 0) + Math.min(nn, 10));
    const tr = o.tr != null ? o.tr : Math.min(95, 55 + (o.phone ? 10 : 0) + (hasGeo ? 15 : 0) + (text.length > 25 ? 5 : 0));
    const id = newId();
    const why = [['Need type: ' + T[need][1], base]].concat(o.life ? [['Immediate life threat', 25]] : [], vul ? [['Vulnerable person present', 20]] : [], o.lowBattery ? [['Last-gasp signal (low battery)', 15]] : [], [['People affected', Math.min(nn, 10)]]);
    const c = {
      id, district: d, s: score, t: need, loc: o.loc || 'Location pending verification', lat, lon, n: nn, tr, cf: o.cf || Math.round(30 + tr * .65),
      sum: (text || T[need][1] + ' needed · ' + nn + ' people · ' + o.loc).slice(0, 110), ta: text || '(no message)', en: text || '(no message)',
      tags: ['LIVE REPORT'].concat(vul ? ['Vulnerable'] : []), st: 'New', stage: 3, w: 0, resp: '', km: '', why,
      pos: [hasGeo ? 'GPS location shared by sender (+15)' : 'Locality given by sender', o.phone ? 'Callback number provided (+10)' : 'No callback number'],
      neg: ['Single report — not yet corroborated'].concat(hasGeo ? [] : ['Pin is a district-level approximation: verify location']),
      demoSource: o.source || 'Citizen report', live: true, createdAt: Date.now(), phone: o.phone || '', reporter: o.name || ''
    };
    emit({ type: 'new', caseId: id, patch: c });
    aud('Citizen report ingested', id + ' · ' + c.loc + ', ' + d + ' · score ' + score, 'ResQLink AI');
    return { id, merged: false };
  };

  /* ================= CITIZEN PAGE ================= */
  const CZ = { need: 'rescue', geo: null };
  const NEEDS = [['rescue', '🆘', 'Rescue', 'மீட்பு'], ['medical', '⚕️', 'Medical', 'மருத்துவம்'], ['shelter', '🏠', 'Shelter', 'தங்குமிடம்'], ['food', '🍚', 'Food', 'உணவு'], ['water', '💧', 'Water', 'குடிநீர்']];
  const STEPS = ['Received', 'Volunteer assigned', 'On the way', 'Volunteer at location', 'Resolved'];
  function stepOf(c) {
    if (!c) return -1;
    if (c.st === 'Resolved') return 4; if (c.st === 'Reached') return 3; if (c.st === 'Accepted') return 2; if (c.st === 'Assigned') return 1; return 0;
  }
  function trackerCard(id) {
    const c = findCase(id);
    if (!c) return '<div class="card trk"><b>' + esc(id) + '</b><div class="mu">Saved on this device — syncing to the control room…</div></div>';
    const st = stepOf(c); let msg;
    if (c.st === 'Resolved') msg = '✔ This request has been marked resolved.';
    else if (c.st === 'Cannot Reach') msg = 'Re-routing — we are finding another volunteer.';
    else if (c.st === 'Rejected') msg = 'Under further verification by the control room.';
    else if (c.st === 'Reached') msg = 'Volunteer ' + esc((volById(c.vol) || {}).name || '') + ' is at your location.';
    else if (c.st === 'Accepted') msg = 'Volunteer ' + esc((volById(c.vol) || {}).name || '') + ' is on the way · about ' + Math.max(3, Math.round(parseFloat(c.km) * 4 || 10)) + ' min.';
    else if (c.st === 'Assigned') msg = 'A volunteer has been assigned and has been notified.';
    else msg = 'Report received. A control-room officer is reviewing it' + (escOf(c) === 'unreviewed' ? ' — escalated for faster review.' : '.');
    return '<div class="card trk"><div class="row"><b style="font-size:16px">' + esc(c.id) + '</b><span class="tg ' + esc(c.st.split(' ')[0]) + '">' + esc(c.st) + '</span><span class="sp"></span><span class="mu" style="font-size:12px">' + esc(c.loc) + ', ' + esc(c.district) + '</span></div>' +
      '<div class="tsteps">' + STEPS.map((s, i) => '<div class="' + (i <= st ? 'on' : '') + '"><i></i>' + s + '</div>').join('') + '</div><div style="margin-top:6px">' + msg + '</div></div>';
  }
  function updateTrackers() { const el = document.getElementById('trk'); if (el) el.innerHTML = J.get(MYK, []).map(trackerCard).join('') || '<div class="mu">Reports you submit on this device will appear here with live status.</div>'; }
  R.citizen = function () {
    return '<div class="czwrap czwide"><div class="czhero"><div class="badge-tn">Tamil Nadu Emergency Help · தமிழ்நாடு அவசர உதவி</div><h1>Request emergency help</h1><p>Tell us where you are and what you need. A control-room officer verifies it and sends the nearest volunteer. <b>If life is in immediate danger, call 112 now.</b></p></div><div class="czcols"><div>' +
      '<div class="card czform"><h3>What do you need? · என்ன உதவி தேவை?</h3><div class="needgrid" id="needgrid">' + NEEDS.map(n => '<button type="button" class="needbtn ' + (CZ.need === n[0] ? 'on' : '') + '" onclick="czNeed(\'' + n[0] + '\')"><span>' + n[1] + '</span>' + n[2] + '<small class="ta">' + n[3] + '</small></button>').join('') + '</div>' +
      '<div class="g2f"><div><label for="czD">District · மாவட்டம்</label><select id="czD">' + TN_DISTRICTS.map(d => '<option' + (d === 'Chennai' ? ' selected' : '') + '>' + d + '</option>').join('') + '</select></div>' +
      '<div><label for="czL">Locality / landmark · இடம்</label><input id="czL" placeholder="e.g. Velachery, near bus stand"></div></div>' +
      '<div class="g2f"><div><label for="czN">How many people? · எத்தனை பேர்</label><input id="czN" type="number" min="1" max="500" value="1"></div><div><label for="czP">Phone (optional) · தொலைபேசி</label><input id="czP" inputmode="tel" placeholder="10-digit mobile"></div></div>' +
      '<label>Anyone at higher risk?</label><div class="chkrow"><label><input type="checkbox" id="czV1"> Pregnant</label><label><input type="checkbox" id="czV2"> Elderly / bedridden</label><label><input type="checkbox" id="czV3"> Dialysis / oxygen</label><label><input type="checkbox" id="czV4"> Infant</label><label><input type="checkbox" id="czLife"> <b>Water rising / immediate danger</b></label></div>' +
      '<label for="czM">Message (Tamil or English) · செய்தி</label><textarea id="czM" rows="3" placeholder="Describe the situation…"></textarea>' +
      '<div class="row" style="margin-top:10px"><button type="button" class="btn" onclick="czGeo()" id="czGeoBtn">📍 Share my GPS location</button><span class="mu" id="czGeoSt" style="font-size:12px"></span></div>' +
      '<div id="czErr" class="loginErr"></div><button class="btn p big" style="margin-top:8px" onclick="czSubmit()">Send request ➔</button>' +
      '<div class="mu" style="font-size:11px;margin-top:8px">Prototype: do not use for real emergencies. Call 112 (national emergency) or 1070 / 1077 (state / district control room).</div></div>' +
      '<h3 style="margin-top:16px">Your requests · உங்கள் கோரிக்கைகள்</h3><div id="trk">' + (J.get(MYK, []).map(trackerCard).join('') || '<div class="mu">Reports you submit on this device will appear here with live status.</div>') + '</div></div><div><h3 style="margin:0 0 8px">Or send a message · SMS / WhatsApp / Voice</h3>' + R.sim() + '</div></div></div>';
  };
  W.czNeed = k => { CZ.need = k; document.querySelectorAll('.needbtn').forEach((b, i) => b.classList.toggle('on', NEEDS[i][0] === k)); };
  W.czGeo = function () {
    const st = document.getElementById('czGeoSt');
    if (!navigator.geolocation) { st.textContent = 'GPS not available on this device.'; return; }
    st.textContent = 'Locating…';
    navigator.geolocation.getCurrentPosition(p => { CZ.geo = [p.coords.latitude, p.coords.longitude]; st.textContent = '✔ Location captured (' + p.coords.latitude.toFixed(4) + ', ' + p.coords.longitude.toFixed(4) + ')'; }, () => { st.textContent = 'Could not get location — please type the locality.'; }, { timeout: 8000 });
  };
  W.czSubmit = function () {
    const g = id => document.getElementById(id), err = m => g('czErr').textContent = m;
    const loc = g('czL').value.trim(), phone = g('czP').value.replace(/\D/g, ''), n = Math.floor(+g('czN').value);
    if (!loc) return err('Please enter your locality or landmark.');
    if (phone && phone.length !== 10) return err('Phone number must be 10 digits (or leave it empty).');
    if (!n || n < 1) return err('Enter how many people need help.');
    err('');
    const vul = ['czV1', 'czV2', 'czV3', 'czV4'].filter(i => g(i).checked).map(i => g(i).parentNode.textContent.trim());
    const r = W.createLiveCase({ district: g('czD').value, loc, need: CZ.need, n, vul, life: g('czLife').checked, text: g('czM').value, phone, lat: CZ.geo && CZ.geo[0], lon: CZ.geo && CZ.geo[1], source: 'Citizen web form' });
    const my = J.get(MYK, []).filter(x => x !== r.id); my.unshift(r.id); J.set(MYK, my.slice(0, 10));
    toast(r.merged ? '✔ Added to an existing nearby report: ' + r.id : '✔ Request sent. Your ID: ' + r.id);
    render();
  };

  /* ================= VOLUNTEER FIELD APP ================= */
  function viewVol() {
    if (ROLE.volId) return ROLE.volId;
    if (S.viewVol) return S.viewVol;
    const t = C.find(c => c.vol && ACTIVE.includes(c.st));
    return t ? t.vol : VOLS[0].id;
  }
  const vbtn = (cid, st, label, col, dis) => '<button ' + (dis ? 'disabled ' : '') + 'onclick="vAct(\'' + cid + '\',\'' + st + '\')" class="vb" style="' + col + '">' + label + '</button>';
  R.volunteer = function () {
    const vid = viewVol(), v = volById(vid) || VOLS[0];
    const mine = C.filter(c => c.vol === v.id && ACTIVE.includes(c.st)).sort((a, b) => b.s - a.s);
    const off = !!OFFV[v.id], act1 = mine[0], more = mine.slice(1);
    const sel = ROLE.role === 'officer' ? '<div class="row noprint" style="justify-content:center;margin-bottom:10px"><span class="mu" style="font-size:12px">Officer preview, view as:</span><select style="width:auto" onchange="S.viewVol=this.value;render()">' + VOLS.map(x => '<option value="' + x.id + '"' + (x.id === v.id ? ' selected' : '') + '>' + esc(x.name) + ' · ' + esc(x.district) + (C.some(c => c.vol === x.id && ACTIVE.includes(c.st)) ? ' ●' : '') + '</option>').join('') + '</select></div>' : '';
    const initials = (v.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    const done = C.filter(c => c.vol === v.id && c.st === 'Resolved').length;
    const near = C.filter(c => UNASSIGNED.includes(c.st) && c.lat != null).map(c => ({ c, km: hav(c.lat, c.lon, v.lat, v.lon) })).filter(x => x.km < 30).sort((a, b) => a.km - b.km);
    const prio = s => s >= 80 ? 'Critical' : s >= 60 ? 'High' : s >= 40 ? 'Medium' : 'Low';

    const side = '<aside class="vx-side"><div class="vx-who"><div class="vx-av">' + esc(initials) + '</div><div><div class="vx-name">' + esc(v.name) + '</div><div class="mu" style="font-size:13px">' + esc(v.district) + ' · ' + esc(v.id) + '</div></div></div>' +
      '<button type="button" role="switch" aria-checked="' + (!off) + '" class="vx-duty ' + (off ? 'off' : 'on') + '" onclick="toggleDuty(\'' + v.id + '\')"><span class="vx-knob"></span><span class="vx-dtx"><b>' + (off ? 'Off duty' : 'On duty') + '</b><small>' + (off ? 'Tap to start receiving tasks' : 'Tap to stop receiving tasks') + '</small></span></button>' +
      '<dl class="vx-facts"><div><dt>Active tasks</dt><dd>' + mine.length + '</dd></div><div><dt>Resolved by you</dt><dd>' + done + '</dd></div><div><dt>Open within 30 km</dt><dd>' + near.length + '</dd></div></dl>' +
      '<div class="vx-skills">' + (v.skills || []).map(k => '<span>' + esc(k) + '</span>').join('') + '</div></aside>';

    let main;
    if (act1) {
      const c = act1, st = c.st, col = hex(c.s), stepI = { Assigned: 0, Accepted: 1, Reached: 2 }[st] || 0;
      const banner = (c.why || []).some(w => /pregnan|infant/i.test(w[0])) ? 'Pregnant woman or infant on site' : (c.why || []).some(w => /dialysis|oxygen|bedridden/i.test(w[0])) ? 'Medical-critical patient on site' : c.s >= 80 ? 'Immediate threat to life' : '';
      const msg = c.live ? (c.ta && c.ta !== '(no message)' ? c.ta : '') : (c.sum || '');
      const steps = ['Assigned', 'Accepted', 'Reached', 'Resolved'];
      main = '<section class="vx-task" style="--pc:' + col + '"><div class="vx-meta"><span class="vx-tid">' + esc(c.id) + '</span><span class="vx-prio">' + prio(c.s) + ' priority · ' + c.s + '</span><span class="sp"></span><span class="vx-dist">' + esc(c.km) + ' km · about ' + Math.max(1, Math.round(c.km * 5)) + ' min</span></div>' +
        '<h2 class="vx-loc">' + esc(c.loc) + '</h2><div class="vx-sub">' + esc(c.district) + ' · ' + T[c.t][0] + ' ' + T[c.t][1] + ' · ' + c.n + ' ' + (c.n === 1 ? 'person' : 'people') + '</div>' +
        (banner ? '<div class="vx-warn">⚠ ' + banner + '</div>' : '') + (msg ? '<p class="vx-msg">' + esc(msg) + '</p>' : '') +
        '<ol class="vx-steps">' + steps.map((s, i) => '<li class="' + (i < stepI ? 'done' : i === stepI ? 'now' : '') + '"><i>' + (i < stepI ? '✔' : '') + '</i>' + s + '</li>').join('') + '</ol>' +
        (W.L && c.lat != null ? W.map({ route: c }) : '') +
        '<div class="vx-go"><a class="vx-nav" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + c.lat + ',' + c.lon + '">➤ Navigate</a>' + (c.phone ? '<a class="vx-call" href="tel:' + esc(c.phone) + '">📞 Call citizen</a>' : '') + '</div>' +
        '<div class="vx-acts">' + vbtn(c.id, 'acc', '✔ Accept', 'background:#134e4a;border-color:#14b8a6;color:#5eead4', st !== 'Assigned') + vbtn(c.id, 'rch', '📍 Reached', 'background:#312e81;border-color:#6366f1;color:#c7d2fe', st === 'Assigned' || st === 'Reached') + vbtn(c.id, 'done', '✔ Resolved', 'background:#064e3b;border-color:#059669;color:#6ee7b7', st === 'Assigned') + vbtn(c.id, 'cant', '⛔ Cannot reach', 'background:#881337;border-color:#e11d48;color:#fecdd3', false) + '</div></section>' +
        (more.length ? '<div class="vx-card"><b>Also assigned to you</b>' + more.map(m => '<div class="vx-row"><span class="vx-dot" style="background:' + hex(m.s) + '"></span><span><b>' + esc(m.id) + '</b> · ' + esc(m.loc) + '</span><span class="sp"></span><span class="mu">' + esc(m.st) + '</span></div>').join('') + '</div>' : '');
    } else {
      /* radar: volunteer at centre, open requests plotted by true bearing and distance */
      const cx = 150, cy = 150, RR = 132, k = RR / 30, coslat = Math.cos(v.lat * Math.PI / 180);
      const dots = near.slice(0, 14).map(x => {
        const dx = (x.c.lon - v.lon) * 111 * coslat, dy = (x.c.lat - v.lat) * 111;
        return '<circle cx="' + (cx + dx * k).toFixed(1) + '" cy="' + (cy - dy * k).toFixed(1) + '" r="' + (x.c.s >= 60 ? 6 : 4.5) + '" fill="' + hex(x.c.s) + '" stroke="#06101f" stroke-width="1.5"><title>' + esc(x.c.loc) + ' · ' + x.km.toFixed(1) + ' km</title></circle>';
      }).join('');
      const radar = '<svg class="vx-radar' + (off ? ' off' : '') + '" viewBox="0 0 300 300" role="img" aria-label="' + near.length + ' open requests within 30 km">' +
        [10, 20, 30].map(r => '<circle cx="150" cy="150" r="' + r * k + '" fill="none" stroke="#2a3f68" stroke-width="1"/><text x="' + (cx + 4) + '" y="' + (cy - r * k + 12) + '" fill="#64748b" font-size="9">' + r + ' km</text>').join('') +
        '<path d="M150 18V282M18 150H282" stroke="#1d2c4a" stroke-width="1"/><text x="146" y="12" fill="#64748b" font-size="10">N</text>' +
        '<g class="vx-sweep"><path d="M150 150 L150 18 A132 132 0 0 1 243 57 Z" fill="url(#sw)"/></g><defs><linearGradient id="sw" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#06b6d4" stop-opacity="0"/><stop offset="1" stop-color="#06b6d4" stop-opacity=".45"/></linearGradient></defs>' +
        dots + '<circle cx="150" cy="150" r="7" fill="#2dd4bf" stroke="#06101f" stroke-width="2"/></svg>';
      const list = near.slice(0, 5).map(x => '<div class="vx-row"><span class="vx-dot" style="background:' + hex(x.c.s) + '"></span><span>' + T[x.c.t][0] + ' <b>' + esc(x.c.loc) + '</b><span class="mu"> · ' + esc(x.c.district) + '</span></span><span class="sp"></span><span class="mu">' + x.km.toFixed(1) + ' km</span></div>').join('');
      main = '<section class="vx-wait"><div class="vx-wh"><h2>' + (off ? 'You are off duty' : 'Standing by') + '</h2><p class="mu">' + (off ? 'The control room will not assign you tasks until you go on duty.' : 'The control room sends the nearest volunteer whose skills match. A new task will appear here with an alert.') + '</p></div>' + radar +
        '<div class="vx-card"><b>' + (near.length ? 'Closest open requests' : 'Nothing open near you') + '</b>' + (list || '<div class="mu" style="margin-top:6px">No unassigned requests within 30 km right now.</div>') + '<div class="mu" style="font-size:12px;margin-top:8px">The control room decides who is sent, so you do not need to pick one.</div></div></section>';
    }
    return sel + '<div class="vx' + (act1 ? ' has-task' : '') + '">' + side + '<div class="vx-main">' + main + '</div></div>';
  };
  W.toggleDuty = function (id) { const off = !OFFV[id]; emit({ type: 'vol', volId: id, off }); aud(off ? 'Volunteer off duty' : 'Volunteer on duty', id, 'Volunteer'); render(); };

  /* ================= NGO (shared via events) ================= */
  function rebuildNgo() {
    STOCK = JSON.parse(JSON.stringify(STOCK_DEFAULT)); CLAIMS = [];
    CLEV.slice().sort((a, b) => a.ts - b.ts).forEach(e => {
      if (e.type === 'claim') { const c = Object.assign({}, e.claim); CLAIMS.unshift(c); if (STOCK[c.idx]) STOCK[c.idx].committed += c.qty; }
      else { const c = CLAIMS.find(x => x.id === e.id); if (c) c.stage = e.stage; }
    });
  }
  W.confirmClaim = function (idx) {
    const s = STOCK[idx], left = s.needed - s.committed, g = id => document.getElementById(id), err = m => g('cErr').textContent = m;
    const org = g('cOrg').value.trim(), qty = Math.floor(+g('cQty').value);
    if (!org) return err('Please enter your organisation name.'); if (!qty || qty < 1) return err('Enter a quantity of at least 1.'); if (qty > left) return err('Only ' + left + ' ' + s.unit + ' still needed.');
    LS.set('resq_org', org);
    const c = { id: 'CLM-' + String(Date.now()).slice(-6), idx, org, item: s.item, ward: s.ward, qty, unit: s.unit, hub: s.hub, stage: 0, time: new Date().toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) };
    emit({ type: 'claim', claim: c });
    aud('NGO Stock Claimed', qty + ' ' + s.unit + ' of ' + s.item + ' committed for ' + s.ward + ' · ' + c.id, org);
    closeModal(); toast('✔ ' + qty + ' ' + s.unit + ' committed to ' + s.ward + '. Receipt ' + c.id + ' generated'); render();
  };
  W.advanceClaim = function (k) { const c = CLAIMS[k]; if (!c || c.stage >= 2) return; emit({ type: 'claimstage', id: c.id, stage: c.stage + 1 }); aud('Supply drop ' + CSTAGES[c.stage + 1], c.id + ' · ' + c.item + ' → ' + c.ward, c.org); toast(c.id + ': ' + CSTAGES[c.stage + 1]); render(); };
  W.resetDemo = function () {
    if (REMOTE) return toast('Shared data lives in your Supabase project — clear the "events" table there to reset.');
    if (!confirm('Reset ALL demo data in this browser (cases, claims, dispatches)?')) return;
    ['resq_events_v1', 'resq_stock', 'resq_claims', 'resq_households', MYK, OBK].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} }); location.reload();
  };

  /* ================= SITREP (computed) ================= */
  W.repStats = function () {
    const open = C.filter(c => c.st !== 'Resolved'), byD = {};
    open.forEach(c => byD[c.district] = (byD[c.district] || 0) + 1);
    const Wd = Object.entries(byD).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const cols = { rescue: 'var(--crit)', medical: 'var(--high)', shelter: 'var(--med)', food: 'var(--low)', water: 'var(--blue)' };
    const N = Object.keys(cols).map(k => { const n = open.filter(c => c.t === k).length; return [T[k][1], open.length ? Math.round(n / open.length * 1000) / 10 : 0, cols[k], n]; });
    return { W: Wd.length ? Wd : [['—', 0]], N, total: C.length, live: C.filter(c => c.live).length, merged: C.reduce((a, c) => a + (c.dup ? c.dup.length : 0), 0), resolved: C.length - open.length, open: open.length };
  };

  /* ================= MAP (Leaflet with schematic fallback) ================= */
  const hex = s => s >= 80 ? '#f43f5e' : s >= 60 ? '#fb923c' : s >= 40 ? '#facc15' : '#10b981';
  const MAPD = {}, LM = {}, _svgSW = W.statewideMap, _svgMap = W.map;
  const lmDiv = (id, h) => '<div id="' + id + '" class="lmap" data-lmap="' + id + '" style="height:' + h + 'px"></div>';
  W.statewideMap = function (cases) {
    if (!W.L) return _svgSW(cases);
    MAPD['lm-dash'] = { cases };
    return '<div class="card"><div class="row"><b>Tamil Nadu live incident map</b><span class="sp"></span><span class="mu" style="font-size:11px">OpenStreetMap · ' + cases.length + ' incidents · 🚐 volunteers</span></div>' + lmDiv('lm-dash', 470) + '<div class="mu" style="font-size:11px;margin-top:6px">Synthetic scenarios use district-centre coordinates. Pulsing markers are live citizen reports.</div></div>';
  };
  W.map = function (o) {
    o = o || {};
    if (!W.L || !o.route) return _svgMap(o);
    MAPD['lm-case'] = { c: o.route };
    return lmDiv('lm-case', 300) + '<div class="mu" style="font-size:11px;margin-top:6px">Straight-line distance to the volunteer, not a road route.</div>';
  };
  const vIcon = () => L.divIcon({ html: '🚐', className: 'vemoji', iconSize: [24, 24] });
  function initMaps() {
    if (!W.L) return;
    document.querySelectorAll('[data-lmap]').forEach(el => {
      const id = el.dataset.lmap, d = MAPD[id]; if (!d) return;
      if (LM[id]) { try { LM[id].remove(); } catch (e) {} }
      let map; try { map = L.map(el, { preferCanvas: true }); } catch (e) { return; }
      LM[id] = map;
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap contributors' }).addTo(map);
      if (id === 'lm-dash') {
        const pts = [], selc = cur();
        d.cases.forEach(c => {
          const idx = C.indexOf(c), sel = idx === S.sel, col = hex(c.s); pts.push([c.lat, c.lon]);
          const m = c.live && c.st !== 'Resolved'
            ? L.marker([c.lat, c.lon], { icon: L.divIcon({ html: '<div class="pulse" style="--c:' + col + '"></div>', className: '', iconSize: [18, 18] }) })
            : L.circleMarker([c.lat, c.lon], { radius: sel ? 11 : 6, color: sel ? '#fff' : '#08111f', weight: sel ? 3 : 1.5, fillColor: col, fillOpacity: .92 });
          m.addTo(map); m.bindTooltip(c.id + ' · ' + c.loc + ', ' + c.district + ' · P' + c.s + ' · ' + c.st); m.on('click', () => W.pick(idx));
        });
        if (selc) {
          L.circleMarker([selc.lat, selc.lon], { radius: 14, color: '#fff', weight: 3, fill: false }).addTo(map);
          const v = volById(selc.vol || selc._sv);
          if (v) { L.marker([v.lat, v.lon], { icon: vIcon() }).addTo(map).bindTooltip(vLabel(v)); L.polyline([[selc.lat, selc.lon], [v.lat, v.lon]], { color: '#06b6d4', weight: 3, dashArray: '6 6' }).addTo(map); }
        }
        const near = S.district !== 'ALL' ? VOLS.filter(v => v.district === S.district && !OFFV[v.id]) : [];
        near.forEach(v => L.marker([v.lat, v.lon], { icon: vIcon(), opacity: busySet().has(v.id) ? .45 : 1 }).addTo(map).bindTooltip(vLabel(v) + (busySet().has(v.id) ? ' (busy)' : ' (free)')));
        if (S.district !== S._lastD) { S.mapView = null; S._lastD = S.district; }
        if (S.mapView) map.setView(S.mapView.c, S.mapView.z);
        else if (S.district !== 'ALL' && pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 11 });
        else map.fitBounds([[8.0, 76.2], [13.6, 80.4]]);
        if (S._lastSel !== S.sel && selc) { map.panTo([selc.lat, selc.lon]); S._lastSel = S.sel; }
        map.on('moveend', () => { const c = map.getCenter(); S.mapView = { c: [c.lat, c.lng], z: map.getZoom() }; });
      } else if (id === 'lm-sil') {
        const zs = d.zones, pts = [];
        zs.forEach(x => { pts.push([x.lat, x.lon]); const on = x.id === d.sel; const c = L.circle([x.lat, x.lon], { radius: 3500, color: '#a855f7', weight: on ? 4 : 2, fillColor: '#a855f7', fillOpacity: on ? .45 : .25 }).addTo(map); c.bindTooltip('◪ ' + x.name + ' · ' + x.hh + ' homes'); c.on('click', () => W.zsel2(x.id)); });
        pts.length > 1 ? map.fitBounds(pts, { padding: [40, 40], maxZoom: 11 }) : map.setView(pts[0] || [11.1, 78.6], pts.length ? 11 : 7);
      } else if (id === 'lm-case') {
        const c = d.c, col = hex(c.s), pts = [[c.lat, c.lon]];
        L.circleMarker([c.lat, c.lon], { radius: 10, color: '#fff', weight: 2, fillColor: col, fillOpacity: .95 }).addTo(map).bindTooltip(c.id + ' · ' + c.loc);
        const v = volById(c.vol || c._sv);
        if (v) { pts.push([v.lat, v.lon]); L.marker([v.lat, v.lon], { icon: vIcon() }).addTo(map).bindTooltip(vLabel(v) + ' · ' + c.km + ' km'); L.polyline(pts, { color: '#06b6d4', weight: 3, dashArray: '6 6' }).addTo(map); }
        pts.length > 1 ? map.fitBounds(pts, { padding: [40, 40] }) : map.setView(pts[0], 13);
      }
      setTimeout(() => { try { map.invalidateSize(); } catch (e) {} }, 60);
    });
  }
  addEventListener('leaflet-ready', () => { try { render(); } catch (e) {} });

  /* ================= ALERT BAR & RENDER HOOKS ================= */
  const _dash = R.dashboard;
  R.dashboard = function () {
    let bar = '';
    if (ROLE.role === 'officer') {
      const esc2 = C.filter(c => c.st !== 'Resolved' && escOf(c)), fresh = C.filter(c => c.live && c.st === 'New').length;
      if (esc2.length) bar = '<div class="alertbar" onclick="pick(C.findIndex(c=>c.id===\'' + esc2[0].id + '\'))"><b>⏰ ' + esc2.length + ' live case(s) need attention</b> — ' + esc2.slice(0, 3).map(c => esc(c.id) + ' (' + ESCTXT[escOf(c)] + ')').join(' · ') + '</div>';
      else if (fresh) bar = '<div class="alertbar info"><b>🔴 ' + fresh + ' new citizen report(s)</b> awaiting your decision</div>';
    }
    let inbox = '';
    if (ROLE.role === 'officer') {
      const live = C.filter(c => c.live && UNASSIGNED.includes(c.st)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const rows = live.slice(0, 8).map(c => {
        const idx = C.indexOf(c), src = /simulator|sms|voice/i.test(c.demoSource || '') ? '💬 SMS / Voice message' : '📝 Web form';
        return '<div class=\"volrow\" onclick=\"pick(' + idx + ')\"><div class=\"row\"><b>' + esc(c.id) + '</b><span class=\"tg ' + esc(c.st.split(' ')[0]) + '\">' + esc(c.st) + '</span><span class=\"tg New\">' + src + '</span><span class=\"sp\"></span><span class=\"mu\" style=\"font-size:12px\">' + Math.max(0, Math.round((Date.now() - (c.createdAt || Date.now())) / 60000)) + ' min ago</span></div>' +
          '<div style=\"margin-top:4px\">' + (T[c.t] ? T[c.t][0] + ' <b>' + T[c.t][1] + '</b>' : '') + ' · 📍 ' + esc(c.loc) + ', ' + esc(c.district) + ' · 👥 ' + c.n + ' · Priority ' + c.s + (c.phone ? ' · 📞 ' + esc(c.phone) : '') + '</div>' +
          '<div class=\"mu\" style=\"font-size:12px;margin-top:2px\">' + esc((c.ta || '').slice(0, 140)) + '</div></div>';
      }).join('');
      inbox = '<div class=\"card\" style=\"margin-bottom:12px;border-color:var(--teal)\"><div class=\"row\"><b>🔴 Live citizen requests awaiting a decision (' + live.length + ')</b><span class=\"sp\"></span><span class=\"mu\" style=\"font-size:12px\">From the Request Help form and SMS / WhatsApp / Voice · all districts · click to open</span></div><div style=\"margin-top:8px\">' + (rows || '<div class=\"mu\">No live requests yet. New citizen requests appear here instantly.</div>') + '</div></div>';
    }
    let ok = '';
    if (ROLE.role === 'officer' && S.lastOk && Date.now() - S.lastOk.at < 9000) ok = '<div class="alertbar info" style="animation:none;border-color:var(--low);background:var(--low-bg);color:#bbf7d0;cursor:default"><b>✔ ' + esc(S.lastOk.id) + ' approved and assigned to ' + esc(S.lastOk.vol) + '</b> · ' + esc(S.lastOk.km) + ' km away · volunteer alerted. Next case is ready below.</div>';
    return ok + bar + inbox + _dash.call(R);
  };
  W.roleGuard = function () {
    if (!W.navAllowed(S.cur)) { S.cur = HOME[ROLE.role] || 'dashboard'; try { history.replaceState(null, '', '#' + S.cur); } catch (e) {} }
    refreshSuggestions();
  };
  W.afterRender = function () {
    initMaps(); updateTrackers(); setNet();
    const rb = document.getElementById('roleb');
    if (rb) rb.textContent = ({ officer: '🛡 Officer', volunteer: '🚐 Volunteer', ngo: '📦 NGO', citizen: '🆘 Citizen' }[ROLE.role] || '') + (ROLE.name && ROLE.role !== 'citizen' ? ' · ' + ROLE.name : '');
    const off = ROLE.role === 'officer';
    ['hbNgo', 'hbRep'].forEach(i => { const e = document.getElementById(i); if (e) e.style.display = off ? '' : 'none'; });
    const so = document.getElementById('signOutBtn'); if (so) { so.style.display = ROLE.role === 'none' ? 'none' : ''; so.textContent = ROLE.role === 'citizen' ? '← Back to sign in' : '⏻ Sign out'; }
    const nv = document.getElementById('nav'); if (nv) nv.style.display = (ROUTES[ROLE.role] || []).length < 2 ? 'none' : '';
    document.title = (S.await ? '(' + S.await + ') ' : '') + 'ResQLink · Tamil Nadu Emergency Response';
  };

  /* ================= LOGIN ================= */
  let LTAB = 'officer';
  function drawLogin() {
    const tabs = document.getElementById('roleTabs'), f = document.getElementById('loginFields'); if (!tabs) return;
    tabs.innerHTML = [['officer', '🛡 Officer'], ['volunteer', '🚐 Volunteer'], ['ngo', '📦 NGO']].map(t => '<button type="button" class="' + (LTAB === t[0] ? 'on' : '') + '" onclick="loginTab(\'' + t[0] + '\')">' + t[1] + '</button>').join('');
    const pin = '<label class="lbl">Demo PIN</label><input type="password" id="lgPin" placeholder="Demo PIN: ' + esc(CFG.PINS[LTAB]) + '" autocomplete="off" onkeydown="if(event.key===\'Enter\')doLogin()">';
    f.innerHTML = LTAB === 'officer' ? '<label class="lbl">Officer / dispatcher badge</label><input id="lgName" value="TN-STATE-CMD-01">' + pin
      : LTAB === 'volunteer' ? '<label class="lbl">Volunteer</label><select id="lgName">' + Object.keys(DISTRICT_GEO).map(d => '<optgroup label="' + d + '">' + VOLS.filter(v => v.district === d).map(v => '<option value="' + v.id + '">' + esc(v.name) + ' (' + v.id + ')</option>').join('') + '</optgroup>').join('') + '</select>' + pin
        : '<label class="lbl">Organisation</label><input id="lgName" placeholder="e.g. Red Cross Chennai" value="' + esc(LS.get('resq_org', '') || '') + '">' + pin;
    document.getElementById('loginErr').textContent = '';
  }
  W.loginTab = t => { LTAB = t; drawLogin(); };
  function setRole(r) {
    ROLE = r; try { sessionStorage.setItem('resq_role', JSON.stringify(r)); } catch (e) {}
    document.getElementById('loginOverlay').style.display = 'none';
  }
  W.doLogin = function () {
    const nm = document.getElementById('lgName').value.trim(), pin = document.getElementById('lgPin').value, err = document.getElementById('loginErr');
    if (!nm) return err.textContent = 'Please fill in the first field.';
    if (pin !== CFG.PINS[LTAB]) return err.textContent = 'Incorrect PIN.';
    if (LTAB === 'volunteer') { const v = volById(nm); setRole({ role: 'volunteer', name: v.name, volId: v.id }); }
    else setRole({ role: LTAB, name: nm });
    toast('Signed in as ' + ROLE.role);
    location.hash = HOME[ROLE.role]; render();
  };
  W.login = () => { LTAB = 'officer'; drawLogin(); };
  W.logout = function () {
    try { sessionStorage.removeItem('resq_role'); sessionStorage.removeItem('resq_auth'); } catch (e) {}
    ROLE = { role: 'none', name: '' }; try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {} document.getElementById('loginOverlay').style.display = 'grid'; LTAB = 'officer'; drawLogin(); render();
  };
  W.enterCitizen = function () { setRole({ role: 'citizen', name: '' }); location.hash = 'citizen'; render(); };

  /* ================= INIT ================= */
  try { OUTBOXCLEAN(); } catch (e) {}
  function OUTBOXCLEAN() { if (typeof OUTBOX !== 'undefined') OUTBOX.length = 0; LS.del && LS.del('resq_outbox'); const b = document.getElementById('syncb'); if (b) b.remove(); }
  J.get(EVK, []).sort((a, b) => a.ts - b.ts).forEach(e => applyEvent(e, true));
  drawLogin();
  let saved = null; try { saved = JSON.parse(sessionStorage.getItem('resq_role') || 'null'); } catch (e) {}
  if (saved && saved.role) { ROLE = saved; document.getElementById('loginOverlay').style.display = 'none'; }
  else if (/^#citizen/.test(location.hash)) { ROLE = { role: 'citizen', name: '' }; document.getElementById('loginOverlay').style.display = 'none'; }
  else document.getElementById('loginOverlay').style.display = 'grid';
  W.addEventListener('hashchange', () => { if (/^#citizen/.test(location.hash) && ROLE.role === 'none') { setRole({ role: 'citizen', name: '' }); render(); } });
  READY = true;
  let sig = '';
  setInterval(() => {
    const s = C.filter(c => c.st !== 'Resolved' && escOf(c)).map(c => c.id + escOf(c)).join(',');
    if (s !== sig) { sig = s; uiChanged(); }
  }, 5000);
  if (REMOTE) { pull(); setInterval(pull, 3000); setInterval(flushOB, 10000); }
  setNet();
  render();
  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
