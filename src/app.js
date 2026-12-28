/* Genealogy Editor: user interface. Depends on src/logic.js (GenLogic) and src/i18n.js (GenI18N). */
'use strict';
const { Ctx, RuleError, esc, clone, emptyState, parseDate, fullName, shortName, partnersOf, unionsOf, parentLinks, childrenOfUnion,
  assertInvariants, addPerson, deletePerson, removeUnion, ops, validate, LW, layout, toGedcom, fromGedcom, sanitizeState, sampleState } = GenLogic;
const { LANGS, I18N, detectLang, makeT } = GenI18N;

const $ = (q, r = document) => r.querySelector(q);
const FONT = "'IBM Plex Sans','Segoe UI',system-ui,Arial,sans-serif";
const inClaude = !!(window.claude && window.claude.use);
const isMobile = () => matchMedia('(max-width:900px)').matches;
const isCoarse = () => matchMedia('(pointer:coarse)').matches;
let t = makeT('en');

const app = { state: emptyState(), hist: [], future: [], sel: null, tab: 'person', strict: true, view: { x: 0, y: 0, k: 1 }, layout: null, issues: [],
  touched: false, lastFormId: null, localUpdated: 0, lang: 'en' };

/* ===================== LANGUAGE ===================== */
function applyStatic() {
  document.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = t(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-ph]').forEach(e => { e.placeholder = t(e.dataset.i18nPh); });
  document.querySelectorAll('[data-i18n-title]').forEach(e => { e.title = t(e.dataset.i18nTitle); });
  document.querySelectorAll('[data-i18n-aria]').forEach(e => e.setAttribute('aria-label', t(e.dataset.i18nAria)));
}
function setLang(l) {
  if (!LANGS[l]) l = 'en';
  app.lang = l; t = makeT(l);
  Ctx.tr = (k, p) => t(k, p); Ctx.noName = t('noName'); Ctx.order = l === 'ru' ? 'lf' : 'fl';
  document.documentElement.lang = l; document.title = t('app.title');
  try { localStorage.setItem('genealogy:lang', l); } catch (e) {}
  if (Object.values(I18N).some(d => d.defaultTitle === app.state.title)) app.state.title = t('defaultTitle');
  $('#lang').value = l;
  applyStatic();
  renderAll(true);
}
const dateErr = r => t('d.' + r.error);
const issueMsg = i => t('v.' + i.code, i.params);
const lifeLine = p => {
  const b = (p.birth || '').trim(), d = (p.death || '').trim();
  if (!b && !d) return p.deceased ? t('life.unknown') : '';
  return (b || '?') + ' – ' + (d || (p.deceased ? '?' : ''));
};
const otherName = (s, u, from) => { const o = u.a === from ? u.b : u.a; return o && s.persons[o] ? shortName(s.persons[o]) : t('noSecond'); };

function toast(msg, isErr) {
  const el = $('#toast'); el.textContent = msg; el.className = isErr ? 'err' : ''; el.style.display = 'block';
  clearTimeout(toast.h); toast.h = setTimeout(() => { el.style.display = 'none'; }, isErr ? 6500 : 2600);
}

/* ===================== STATE CHANGES ===================== */
function tryApply(fn) { const d = clone(app.state); fn(d); assertInvariants(d); return d; }
function commit(fn, opts) {
  opts = opts || {};
  let d;
  try { d = tryApply(fn); } catch (e) { if (e instanceof RuleError) return { ok: false, error: e.message }; throw e; }
  if (app.strict) {
    const before = new Set(validate(app.state).filter(i => i.sev === 'error').map(i => i.key));
    const added = validate(d).filter(i => i.sev === 'error' && !before.has(i.key));
    if (added.length) return { ok: false, error: t('strict.reject', { list: added.map(issueMsg).join(' ') }) };
  }
  app.hist.push(JSON.stringify(app.state)); if (app.hist.length > 120) app.hist.shift();
  app.future = []; app.state = d; app.touched = true;
  afterChange(!opts.keepForm);
  return { ok: true };
}
function undo() { if (!app.hist.length) return; app.future.push(JSON.stringify(app.state)); app.state = JSON.parse(app.hist.pop()); afterChange(true); }
function redo() { if (!app.future.length) return; app.hist.push(JSON.stringify(app.state)); app.state = JSON.parse(app.future.pop()); afterChange(true); }
function afterChange(forceForm) {
  if (app.sel && !app.state.persons[app.sel]) app.sel = null;
  renderAll(forceForm); persistSoon();
}
function replaceState(s, msg) {
  app.hist.push(JSON.stringify(app.state)); app.future = []; app.state = s; app.sel = null; app.touched = true;
  afterChange(true); fitView(); if (msg) toast(msg);
}

/* ===================== STORAGE ===================== */
let saveTimer = null, dbDoc = null;
function persistSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 700); }
function persistNow() {
  const json = JSON.stringify(app.state), updated = Date.now(); app.localUpdated = updated;
  try { localStorage.setItem('genealogy:v1', JSON.stringify({ json, updated })); } catch (e) {}
  if (dbDoc) { try { Promise.resolve(dbDoc.set({ json, updated })).catch(() => {}); } catch (e) {} }
}
function loadStored() {
  try {
    const r = JSON.parse(localStorage.getItem('genealogy:v1') || 'null');
    if (r && r.json) { app.state = sanitizeState(JSON.parse(r.json)); app.localUpdated = r.updated || 0; return true; }
  } catch (e) {}
  return false;
}
async function connectDb() { // only inside Claude artifacts; a no-op elsewhere
  try {
    if (!inClaude) return;
    const db = await claude.use('db'); if (!db) return;
    const ref = db.doc('tree/main'), snap = await ref.get();
    dbDoc = ref;
    if (snap.exists && !(snap.metadata && snap.metadata.fromCache)) {
      const data = snap.data();
      if (data && data.json && (data.updated || 0) > app.localUpdated && !app.touched) {
        app.state = sanitizeState(JSON.parse(data.json)); app.localUpdated = data.updated; renderAll(true); fitView();
      }
    }
  } catch (e) {}
}

/* ===================== CANVAS ===================== */
const svg = $('#svg'), world = $('#world');
const cssv = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
function colors() {
  return { panel: cssv('--panel'), ink: cssv('--ink'), muted: cssv('--muted'), accent: cssv('--accent'), edge: cssv('--edge'), warn: cssv('--warn'), err: cssv('--err'),
    male: cssv('--male'), maleB: cssv('--male-b'), female: cssv('--female'), femaleB: cssv('--female-b'), unk: cssv('--unk'), unkB: cssv('--unk-b'), canvas: cssv('--canvas') };
}
const trunc = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
function worldMarkup(s, L, o) {
  const col = o.col, W = LW.W, H = LW.H;
  let edges = '', marks = '', nodes = '';
  const ulist = Object.values(s.unions).filter(u => L.unions[u.id]).sort((a, b) => L.unions[a.id].px - L.unions[b.id].px);
  const cnt = {};
  for (const u of ulist) {
    const g = L.unions[u.id], A = L.nodes[u.a], B = u.b ? L.nodes[u.b] : null;
    const divorced = u.status === 'divorced';
    const ec = divorced ? col.warn : col.edge, dash = divorced ? '2 4' : (u.type === 'partnership' ? '7 4' : '');
    const da = dash ? `stroke-dasharray="${dash}"` : '';
    if (B) {
      if (g.adj) edges += `<line x1="${g.x1}" y1="${g.py}" x2="${g.x2}" y2="${g.py}" stroke="${ec}" stroke-width="2.2" ${da}/>`;
      else edges += `<path d="M${A.cx} ${A.y + H} V${g.py} H${B.cx} V${B.y + H}" fill="none" stroke="${ec}" stroke-width="2.2" ${da}/>`;
    }
    cnt[A.y] = (cnt[A.y] || 0) + 1;
    const busY = A.y + H + 34 + ((cnt[A.y] - 1) % 4) * 8;
    const ul = L.links.filter(x => x.union === u.id);
    for (const l of ul) {
      const C = L.nodes[l.child]; if (!C) continue;
      const d2 = l.type === 'adopted' ? '7 4' : l.type === 'foster' ? '2 4' : '';
      edges += `<path d="M${g.px} ${g.py} V${busY} H${C.cx} V${C.y}" fill="none" stroke="${col.edge}" stroke-width="1.8" ${d2 ? `stroke-dasharray="${d2}"` : ''} stroke-linejoin="round"/>`;
    }
    if (o.interactive) marks += `<circle data-uid="${u.id}" cx="${g.px}" cy="${g.py}" r="${B || ul.length ? o.mr : 4.5}" fill="${col.panel}" stroke="${ec}" stroke-width="2" style="cursor:pointer"><title>${esc(t('union.editTip'))}</title></circle>`;
    else if (B || ul.length) marks += `<circle cx="${g.px}" cy="${g.py}" r="5" fill="${col.panel}" stroke="${ec}" stroke-width="2"/>`;
  }
  for (const p of Object.values(s.persons)) {
    const n = L.nodes[p.id]; if (!n) continue;
    const sel = o.sel === p.id;
    const fill = p.gender === 'm' ? col.male : p.gender === 'f' ? col.female : col.unk;
    const stroke = p.gender === 'm' ? col.maleB : p.gender === 'f' ? col.femaleB : col.unkB;
    const ini = ((p.first[0] || '') + (p.last[0] || '')).toUpperCase() || '?';
    const sev = o.sev && o.sev[p.id];
    nodes += `<g class="node" data-pid="${p.id}" transform="translate(${n.x} ${n.y})" style="cursor:pointer"><title>${esc(fullName(p))}</title>
      <rect width="${W}" height="${H}" rx="11" fill="${fill}" stroke="${sel ? col.accent : stroke}" stroke-width="${sel ? 3.5 : 1.5}"/>
      <circle cx="25" cy="${H / 2}" r="15.5" fill="${col.panel}" stroke="${stroke}" stroke-width="1.3"/>
      <text x="25" y="${H / 2 + 4.3}" text-anchor="middle" font-size="12" font-weight="600" fill="${col.ink}" font-family="${FONT}">${esc(ini)}</text>
      <text x="49" y="${H / 2 - 4}" font-size="13" font-weight="600" fill="${col.ink}" font-family="${FONT}">${esc(trunc(shortName(p), 19))}</text>
      <text x="49" y="${H / 2 + 14}" font-size="11.5" fill="${col.muted}" font-family="${FONT}">${esc(trunc(lifeLine(p), 22))}</text>
      ${sev ? `<circle cx="${W - 9}" cy="9" r="5.5" fill="${sev === 'error' ? col.err : col.warn}" stroke="${col.panel}" stroke-width="1.5"/>` : ''}
    </g>`;
    if (sel && o.interactive) {
      const R = o.br;
      const btn = (x, y, act, label) => `<g data-act="${act}" data-pid="${p.id}" style="cursor:pointer"><circle cx="${x}" cy="${y}" r="${R}" fill="${col.accent}" stroke="${col.panel}" stroke-width="2"/><path d="M${x - 5} ${y}h10M${x} ${y - 5}v10" stroke="${col.panel}" stroke-width="2" stroke-linecap="round"/><title>${esc(label)}</title></g>`;
      let q = btn(n.x + W / 2, n.y - R - 3, 'add-parent', t('add.parent')) + btn(n.x + W / 2, n.y + H + R + 3, 'add-child', t('add.child'));
      if (n.i === n.n - 1) q += btn(n.x + W + R + 3, n.y + H / 2, 'add-partner', t('add.partner'));
      else if (n.i === 0) q += btn(n.x - R - 3, n.y + H / 2, 'add-partner', t('add.partner'));
      nodes += q;
    }
  }
  return edges + marks + nodes;
}
function severityMap(issues) {
  const m = {};
  for (const i of issues) { if (i.sev === 'info') continue; for (const p of i.persons) { if (m[p] === 'error') continue; m[p] = i.sev; } }
  return m;
}
function renderWorld() {
  const L = app.layout = layout(app.state), coarse = isCoarse();
  world.innerHTML = worldMarkup(app.state, L, { col: colors(), sel: app.sel, sev: severityMap(app.issues), interactive: true, br: coarse ? 15 : 11, mr: coarse ? 9 : 6 });
  $('#empty').style.display = Object.keys(app.state.persons).length ? 'none' : 'flex';
}
function applyView() { world.setAttribute('transform', `translate(${app.view.x} ${app.view.y}) scale(${app.view.k})`); }
function fitView() {
  const L = app.layout || layout(app.state), r = svg.getBoundingClientRect(); if (!r.width) return;
  const b = L.bbox;
  if (!Object.keys(app.state.persons).length) { app.view = { x: r.width / 2, y: r.height / 3, k: 1 }; applyView(); return; }
  const k = Math.min(1, (r.width - 40) / Math.max(b.w, 1), (r.height - 90) / Math.max(b.h, 1));
  app.view.k = k; app.view.x = (r.width - b.w * k) / 2 - b.x * k; app.view.y = Math.max(30, (r.height - b.h * k) / 2); applyView();
}
function zoomAt(mx, my, f) {
  const k = Math.max(.15, Math.min(2.5, app.view.k * f)), r = k / app.view.k;
  app.view.x = mx - (mx - app.view.x) * r; app.view.y = my - (my - app.view.y) * r; app.view.k = k; applyView();
}
function centerOn(pid) {
  const n = app.layout && app.layout.nodes[pid]; if (!n) return;
  const r = svg.getBoundingClientRect();
  let h = r.height;
  if (isMobile() && document.body.classList.contains('panel-open')) h = Math.max(140, r.height - innerHeight * (document.body.classList.contains('sheet-full') ? .9 : .54));
  app.view.x = r.width / 2 - n.cx * app.view.k; app.view.y = h / 2 - n.cy * app.view.k; applyView();
}
svg.addEventListener('wheel', e => { e.preventDefault(); const r = svg.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
const ptrs = new Map(); let pan = null, moved = false, pinch = 0;
svg.addEventListener('pointerdown', e => {
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = false;
  if (ptrs.size === 1) pan = { x: e.clientX, y: e.clientY, vx: app.view.x, vy: app.view.y };
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
});
svg.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch) { const r = svg.getBoundingClientRect(); zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, d / pinch); }
    pinch = d; moved = true; return;
  }
  if (pan) {
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (Math.abs(dx) + Math.abs(dy) > (isCoarse() ? 8 : 4)) { moved = true; svg.classList.add('panning'); }
    if (moved) { app.view.x = pan.vx + dx; app.view.y = pan.vy + dy; applyView(); }
  }
});
const endPtr = e => { ptrs.delete(e.pointerId); if (!ptrs.size) { pan = null; pinch = 0; svg.classList.remove('panning'); } else if (ptrs.size === 1) { const p = [...ptrs.values()][0]; pan = { x: p.x, y: p.y, vx: app.view.x, vy: app.view.y }; pinch = 0; } };
svg.addEventListener('pointerup', endPtr); svg.addEventListener('pointercancel', endPtr);
svg.addEventListener('click', e => {
  if (moved) { moved = false; return; }
  const act = e.target.closest('[data-act]');
  if (act) { openAdd(act.dataset.act.replace('add-', ''), act.dataset.pid); return; }
  const um = e.target.closest('[data-uid]'); if (um) { openUnion(um.dataset.uid); return; }
  const nd = e.target.closest('[data-pid]');
  if (nd) select(nd.dataset.pid, isMobile()); else select(null, false);
});

function select(pid, center) {
  app.sel = pid; app.tab = 'person';
  document.body.classList.toggle('panel-open', !!pid);
  renderWorld(); renderPanel(true); showTab();
  if (pid && center) { if (isMobile() && app.view.k < 0.7) app.view.k = 0.7; centerOn(pid); }
}

/* ===================== SIDE PANEL ===================== */
function showTab() {
  document.querySelectorAll('.tabs [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === app.tab));
  $('#tabPerson').style.display = app.tab === 'person' ? '' : 'none';
  $('#tabIssues').style.display = app.tab === 'issues' ? '' : 'none';
}
document.querySelectorAll('.tabs [data-tab]').forEach(b => { b.onclick = () => { app.tab = b.dataset.tab; showTab(); }; });
$('#panelClose').onclick = () => document.body.classList.remove('panel-open');
$('#sheetExpand').onclick = () => document.body.classList.toggle('sheet-full');
const fld = (name, label, val, ph) => `<label class="fld"><span>${esc(label)}</span><input id="f-${name}" data-f="${name}" value="${esc(val)}" placeholder="${esc(ph || '')}" autocomplete="off"><em class="err" id="e-${name}"></em></label>`;
function renderPanel(force) {
  const s = app.state, p = app.sel && s.persons[app.sel];
  if (!p) {
    app.lastFormId = null;
    $('#pHead').innerHTML = ''; $('#pRel').innerHTML = ''; $('#pIssues').innerHTML = '';
    $('#pForm').innerHTML = `<p class="hint">${esc(t('panel.hint'))}</p><button class="btn primary" data-act="add-root">${esc(t('panel.addFirst'))}</button>
      <h3>${esc(t('panel.howTitle'))}</h3><p class="hint">${esc(t('panel.howText'))}</p>`;
    return;
  }
  $('#pHead').innerHTML = `<div class="phead"><h2>${esc(fullName(p))}</h2></div>
    <div class="quick"><button class="btn" data-act="add-parent">${esc(t('quick.parent'))}</button><button class="btn" data-act="add-partner">${esc(t('quick.partner'))}</button><button class="btn" data-act="add-child">${esc(t('quick.child'))}</button><button class="btn" data-act="add-sibling">${esc(t('quick.sibling'))}</button></div>`;
  if (force || app.lastFormId !== p.id) {
    app.lastFormId = p.id;
    const dec = p.deceased || p.death;
    $('#pForm').innerHTML = `<div class="grid2">${fld('last', t('f.last'), p.last)}${fld('first', t('f.first'), p.first)}${fld('patronymic', t('f.patronymic'), p.patronymic)}${fld('maiden', t('f.maiden'), p.maiden)}</div>
      <div class="lbl2">${esc(t('f.gender'))}</div><div class="seg" id="gseg" role="group" aria-label="${esc(t('f.gender'))}">${['m', 'f', 'u'].map(g => `<button type="button" data-gender="${g}" class="${p.gender === g ? 'on' : ''}">${esc(t('g.' + g))}</button>`).join('')}</div>
      <div class="grid2">${fld('birth', t('f.birth'), p.birth, t('ph.birth'))}${fld('birthPlace', t('f.birthPlace'), p.birthPlace)}</div>
      <label class="chk" style="margin-bottom:8px"><input type="checkbox" id="f-deceased" data-f="deceased" ${dec ? 'checked' : ''}> ${esc(t('f.deceased'))}</label>
      <div class="grid2" id="deathRow" style="${dec ? '' : 'display:none'}">${fld('death', t('f.death'), p.death, t('ph.death'))}${fld('deathPlace', t('f.deathPlace'), p.deathPlace)}</div>
      ${fld('occupation', t('f.occupation'), p.occupation)}
      <label class="fld"><span>${esc(t('f.notes'))}</span><textarea id="f-notes" data-f="notes" rows="3">${esc(p.notes)}</textarea></label>`;
  }
  let h = `<h3>${esc(t('sec.parents'))}</h3>`;
  const pl = parentLinks(s, p.id);
  if (!pl.length) h += `<p class="hint">${esc(t('rel.none'))}</p>`;
  for (const l of pl) {
    const u = s.unions[l.union], names = partnersOf(u).map(x => `<a data-sel="${x}">${esc(shortName(s.persons[x]))}</a>`).join(' · ');
    h += `<div class="rel"><span class="name">${names}</span><select data-ltype data-child="${l.child}" data-union="${l.union}" aria-label="${esc(t('rel.typeAria'))}">${['bio', 'adopted', 'foster'].map(k => `<option value="${k}" ${l.type === k ? 'selected' : ''}>${esc(t('rel.' + k))}</option>`).join('')}</select><button class="btn small danger" data-act="unlink" data-child="${l.child}" data-union="${l.union}" title="${esc(t('rel.unlinkTip'))}" aria-label="${esc(t('rel.unlinkTip'))}">×</button></div>`;
  }
  h += `<h3>${esc(t('sec.unions'))}</h3>`;
  const us = unionsOf(s, p.id);
  if (!us.length) h += `<p class="hint">${esc(t('rel.noUnions'))}</p>`;
  for (const u of us) {
    const other = u.a === p.id ? u.b : u.a;
    const lab = other ? `<a data-sel="${other}">${esc(fullName(s.persons[other]))}</a>` : `<span class="muted">${esc(t('noSecond'))}</span>`;
    const meta = [u.b ? t(u.type === 'partnership' ? 'meta.partnership' : 'meta.marriage') : '', u.start ? t('meta.since', { d: u.start }) : '',
      u.status === 'divorced' ? (u.end ? t('meta.divorcedAt', { d: u.end }) : t('meta.divorced')) : u.status === 'widowed' ? t('meta.widowed') : ''].filter(Boolean).join(', ');
    h += `<div class="ucard"><div class="uh"><span class="name">${lab}<br><small class="muted">${esc(meta)}</small></span><button class="btn small" data-act="edit-union" data-union="${u.id}">${esc(t('btn.edit'))}</button><button class="btn small danger" data-act="del-union" data-union="${u.id}" title="${esc(t('btn.delUnionTip'))}" aria-label="${esc(t('btn.delUnionTip'))}">×</button></div>`;
    for (const l of childrenOfUnion(s, u.id)) {
      const c = s.persons[l.child];
      h += `<div class="rel"><span class="name"><a data-sel="${c.id}">${esc(fullName(c))}</a> <small>${esc(lifeLine(c))}${l.type !== 'bio' ? ' · ' + esc(t(l.type === 'adopted' ? 'tag.adopted' : 'tag.foster')) : ''}</small></span><button class="btn small danger" data-act="unlink" data-child="${l.child}" data-union="${u.id}" title="${esc(t('rel.unlinkTip'))}" aria-label="${esc(t('rel.unlinkTip'))}">×</button></div>`;
    }
    h += `<button class="btn small" data-act="add-child-to" data-union="${u.id}">${esc(t('btn.addChildHere'))}</button></div>`;
  }
  const sibs = new Set();
  for (const l of pl) for (const k of childrenOfUnion(s, l.union)) if (k.child !== p.id) sibs.add(k.child);
  if (sibs.size) {
    h += `<h3>${esc(t('sec.siblings'))}</h3>`;
    for (const id of sibs) { const c = s.persons[id]; h += `<div class="rel"><span class="name"><a data-sel="${id}">${esc(fullName(c))}</a> <small>${esc(lifeLine(c))}</small></span></div>`; }
  }
  h += `<h3>${esc(t('sec.delete'))}</h3><button class="btn danger" data-act="del-person">${esc(t('btn.deletePerson'))}</button>`;
  $('#pRel').innerHTML = h;
  const mine = app.issues.filter(i => i.persons.includes(p.id));
  $('#pIssues').innerHTML = mine.length ? `<h3>${esc(t('sec.myIssues'))}</h3>` + mine.map(issueHTML).join('') : '';
}
const issueHTML = i => `<div class="issue ${i.sev}" data-issue="${esc(i.key)}" tabindex="0" role="button"><div><b>${esc(t('sev.' + i.sev))}</b><span>${esc(issueMsg(i))}</span></div></div>`;
function renderIssues() {
  const is = app.issues, e = is.filter(i => i.sev === 'error').length, w = is.filter(i => i.sev === 'warn').length, n = Object.keys(app.state.persons).length;
  const bd = $('#issueBadge'); bd.textContent = e + w; bd.className = 'badge' + (e ? '' : w ? ' warn' : ' ok');
  let h = `<p class="hint">${esc(n ? t('issues.hint') : t('issues.empty'))}</p>`;
  if (n && !e && !w) h += `<p class="okline">${esc(t('issues.ok'))}</p>`;
  for (const sev of ['error', 'warn', 'info']) for (const i of is.filter(x => x.sev === sev)) h += issueHTML(i);
  $('#tabIssues').innerHTML = h;
}
function renderAll(forceForm) {
  Ctx.noName = t('noName');
  app.issues = validate(app.state);
  renderWorld(); renderPanel(forceForm); renderIssues();
  $('#btnUndo').disabled = !app.hist.length; $('#btnRedo').disabled = !app.future.length;
  const ti = $('#titleInput'); if (document.activeElement !== ti) ti.value = app.state.title;
}
document.addEventListener('click', e => {
  const iss = e.target.closest('[data-issue]');
  if (iss) {
    const i = app.issues.find(x => x.key === iss.dataset.issue);
    if (i) { if (i.union && !i.persons.length) openUnion(i.union); else if (i.persons[0]) select(i.persons[0], true); }
    return;
  }
  const sl = e.target.closest('[data-sel]'); if (sl) select(sl.dataset.sel, true);
});
$('#panel').addEventListener('click', e => {
  const g = e.target.closest('[data-gender]');
  if (g && app.sel) {
    const r = commit(d => { d.persons[app.sel].gender = g.dataset.gender; }, { keepForm: true });
    if (!r.ok) toast(r.error, true); else document.querySelectorAll('#gseg button').forEach(b => b.classList.toggle('on', b === g));
    return;
  }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, pid = app.sel;
  if (a === 'add-root') openAdd('root', null);
  else if (['add-parent', 'add-partner', 'add-child', 'add-sibling'].includes(a)) openAdd(a.replace('add-', ''), pid);
  else if (a === 'add-child-to') openAdd('child', pid, { union: b.dataset.union });
  else if (a === 'edit-union') openUnion(b.dataset.union);
  else if (a === 'del-union') delUnion(b.dataset.union);
  else if (a === 'unlink') unlink(b.dataset.child, b.dataset.union);
  else if (a === 'del-person') delPerson(pid);
});
$('#panel').addEventListener('change', e => {
  const lt = e.target.closest('[data-ltype]');
  if (lt) {
    const r = commit(d => { const l = d.links.find(x => x.child === lt.dataset.child && x.union === lt.dataset.union); l.type = lt.value; }, { keepForm: true });
    if (!r.ok) { toast(r.error, true); renderPanel(false); }
    return;
  }
  const f = e.target.dataset && e.target.dataset.f; if (!f || !app.sel) return;
  const pid = app.sel, el = e.target, v = el.type === 'checkbox' ? el.checked : el.value.trim(), err = $('#e-' + f);
  if (f === 'birth' || f === 'death') { const r = parseDate(v); if (r && r.error) { el.classList.add('bad'); err.textContent = dateErr(r); return; } }
  el.classList.remove('bad'); if (err) err.textContent = '';
  const res = commit(d => {
    const p = d.persons[pid]; p[f] = v;
    if (f === 'death' && v) p.deceased = true;
    if (f === 'deceased' && !v) { p.death = ''; p.deathPlace = ''; }
  }, { keepForm: true });
  if (!res.ok) {
    toast(res.error, true);
    if (err) err.textContent = t('toast.rejected');
    const old = app.state.persons[pid];
    if (el.type === 'checkbox') el.checked = !!old[f]; else el.value = old[f];
    return;
  }
  const p = app.state.persons[pid];
  $('#f-deceased').checked = !!(p.deceased || p.death); $('#deathRow').style.display = (p.deceased || p.death) ? '' : 'none';
  if (f === 'deceased' && !v) { $('#f-death').value = ''; $('#f-deathPlace').value = ''; }
});

/* ===================== DIALOGS ===================== */
function closeModal() { $('#modalRoot').innerHTML = ''; document.removeEventListener('keydown', modalKey); }
function modalKey(e) { if (e.key === 'Escape') closeModal(); }
function openModal(html) {
  $('#modalRoot').innerHTML = `<div class="overlay" id="ovl"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  $('#ovl').addEventListener('mousedown', e => { if (e.target.id === 'ovl') closeModal(); });
  document.addEventListener('keydown', modalKey);
  if (!isCoarse()) { const f = $('#modalRoot input:not([type=radio]):not([type=hidden]),#modalRoot select,#modalRoot button.primary'); if (f) f.focus(); }
  return $('#modalRoot .modal');
}
function confirmBox(title, msg, okLabel, danger) {
  return new Promise(res => {
    const m = openModal(`<h2>${esc(title)}</h2><p class="note ink">${msg}</p><div class="actions"><button class="btn" id="cNo">${esc(t('btn.cancel'))}</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cYes">${esc(okLabel)}</button></div>`);
    m.querySelector('#cNo').onclick = () => { closeModal(); res(false); };
    m.querySelector('#cYes').onclick = () => { closeModal(); res(true); };
  });
}
const optList = (arr, sel) => arr.map(([v, tx]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(tx)}</option>`).join('');
const personOpt = p => [p.id, fullName(p) + (p.birth ? ' (' + p.birth + ')' : '')];
function newPersonFields(def) {
  return `<div class="grid2">${fld('n-last', t('f.last'), def.last || '')}${fld('n-first', t('f.first'), def.first || '')}${fld('n-patronymic', t('f.patronymic'), def.patronymic || '')}
    <label class="fld"><span>${esc(t('f.gender'))}</span><select id="f-n-gender">${optList([['m', t('g.m')], ['f', t('g.f')], ['u', t('g.u')]], def.gender || 'u')}</select></label>
    ${fld('n-birth', t('f.birth'), '', t('ph.birth'))}${fld('n-death', t('nf.death'), '', t('ph.death'))}</div>`;
}
function readNew(m) {
  const v = id => m.querySelector('#f-n-' + id).value.trim();
  const data = { first: v('first'), last: v('last'), patronymic: v('patronymic'), gender: v('gender'), birth: v('birth'), death: v('death') };
  data.deceased = !!data.death;
  for (const f of ['birth', 'death']) { const r = parseDate(data[f]); if (r && r.error) throw new Error(t(f === 'birth' ? 'd.birthPrefix' : 'd.deathPrefix', { e: dateErr(r) })); }
  return data;
}
const opposite = g => g === 'm' ? 'f' : g === 'f' ? 'm' : 'u';
function openAdd(kind, pid, pre) {
  pre = pre || {};
  const s = app.state, me = pid ? s.persons[pid] : null;
  if (kind === 'sibling' && !parentLinks(s, pid).length) { toast(t('toast.sibNeedsParents'), true); return; }
  const bioLink = pid && s.links.find(l => l.child === pid && l.type === 'bio');
  const bioFull = bioLink && s.unions[bioLink.union].b;
  const def = { gender: 'u' };
  if (me) {
    if (kind === 'partner') def.gender = opposite(me.gender);
    if (kind === 'child' || kind === 'sibling' || kind === 'parent') def.last = me.last;
    if (kind === 'parent' && bioLink && !bioFull) { const o = s.persons[s.unions[bioLink.union].a]; def.gender = opposite(o.gender); }
  }
  let extra = '';
  const myUnions = me ? unionsOf(s, pid) : [];
  const kinds = [['bio', t('kind.bio')], ['adopted', t('kind.adopted')], ['foster', t('kind.foster')]];
  if (kind === 'parent') extra = `<label class="fld"><span>${esc(t('parent.role'))}</span><select id="xType">${optList([['bio', t('role.bio')], ['adopted', t('role.adopted')], ['foster', t('role.foster')]], bioFull ? 'adopted' : 'bio')}</select></label><p class="note" id="xNote"></p>`;
  if (kind === 'child') {
    const unionOpts = [...myUnions.map(u => [u.id, u.b ? t('child.with', { name: otherName(s, u, pid) }) : t('child.noSecond')]), ...(myUnions.some(u => !u.b) ? [] : [['new', t('child.noSecond')]])];
    extra = `<label class="fld"><span>${esc(t('child.kind'))}</span><select id="xType">${optList(kinds, 'bio')}</select></label>
      <label class="fld"><span>${esc(t('child.union'))}</span><select id="xUnion">${optList(unionOpts, pre.union || (myUnions.length ? myUnions[myUnions.length - 1].id : 'new'))}</select></label>`;
  }
  if (kind === 'sibling') {
    const us = [...new Set(parentLinks(s, pid).map(l => l.union))];
    extra = `<label class="fld"><span>${esc(t('sib.link'))}</span><select id="xType">${optList(kinds, 'bio')}</select></label>
      <label class="fld"><span>${esc(t('sib.parents'))}</span><select id="xUnion">${optList(us.map(u => [u, partnersOf(s.unions[u]).map(x => shortName(s.persons[x])).join(' · ')]), us[0])}</select></label>`;
  }
  if (kind === 'partner') {
    const solos = myUnions.filter(u => !u.b && u.a === pid), withKids = solos.find(u => childrenOfUnion(s, u.id).length);
    extra = `${solos.length ? `<label class="fld"><span>${esc(t('partner.union'))}</span><select id="xUnion">${optList([...solos.map(u => [u.id, t('partner.solo', { n: childrenOfUnion(s, u.id).length })]), ['new', t('partner.new')]], withKids ? withKids.id : 'new')}</select></label>` : ''}
      <div class="grid2"><label class="fld"><span>${esc(t('partner.type'))}</span><select id="xUType">${optList([['marriage', t('utype.marriage')], ['partnership', t('utype.partnership')]], 'marriage')}</select></label>${fld('x-start', t('partner.start'), '', t('ph.start'))}</div>
      <label class="fld"><span>${esc(t('partner.state'))}</span><select id="xStatus">${optList([['active', t('ustatus.active')], ['divorced', t('ustatus.divorced')], ['widowed', t('ustatus.widowed')]], 'active')}</select></label>`;
  }
  const m = openModal(`<h2>${esc(t('add.' + kind))}${me ? ` <small>${esc(t('add.for', { name: shortName(me) }))}</small>` : ''}</h2>
    <div class="seg" id="modeSeg"><button type="button" class="on" data-mode="new">${esc(t('add.modeNew'))}</button><button type="button" data-mode="ex">${esc(t('add.modeEx'))}</button></div>
    <div id="newBox">${newPersonFields(def)}</div>
    <div id="exBox" style="display:none"><label class="fld"><span>${esc(t('add.pick'))}</span><select id="exSel"></select></label>
      <label class="fld" id="exUnionWrap" style="display:none"><span>${esc(t('add.hisFamily'))}</span><select id="exUnion"></select></label></div>
    ${extra}<div id="mErr"></div>
    <div class="actions"><button class="btn" id="mCancel">${esc(t('btn.cancel'))}</button><button class="btn primary" id="mOk">${esc(t('btn.add'))}</button></div>`);
  let mode = 'new';
  const val = id => { const e = m.querySelector(id); return e ? e.value : undefined; };
  const params = () => ({ type: val('#xType') || 'bio', union: val('#xUnion'), utype: val('#xUType'), start: (m.querySelector('#f-x-start') || {}).value, status: val('#xStatus') });
  const applyKind = (d, otherId, o) => { if (kind !== 'root') ops[kind](d, pid, otherId, o); };
  function candidates() {
    const o = params();
    return Object.values(s.persons).filter(p => {
      if (kind === 'root' || p.id === pid) return false;
      try { tryApply(d => applyKind(d, p.id, Object.assign({}, o, (kind === 'parent' && o.type !== 'bio') ? { union: 'new' } : {}))); return true; } catch (e) { return false; }
    }).sort((a, b) => fullName(a).localeCompare(fullName(b), app.lang));
  }
  function refresh() {
    if (kind === 'parent') {
      const note = m.querySelector('#xNote'), sel = m.querySelector('#xType');
      if (bioFull) { [...sel.options].forEach(o => { if (o.value === 'bio') o.disabled = true; }); if (sel.value === 'bio') sel.value = 'adopted'; note.textContent = t('parent.bioFull'); }
      else if (bioLink) note.textContent = t('parent.bioOne');
    }
    if (mode !== 'ex') return;
    const c = candidates(), sel = m.querySelector('#exSel');
    sel.innerHTML = c.length ? optList(c.map(personOpt), sel.value) : `<option value="">${esc(t('add.noneFit'))}</option>`;
    m.querySelector('#mOk').disabled = !c.length;
    const wrap = m.querySelector('#exUnionWrap');
    if (kind === 'parent' && sel.value && !(params().type === 'bio' && bioLink)) {
      const us = unionsOf(s, sel.value); wrap.style.display = us.length ? '' : 'none';
      m.querySelector('#exUnion').innerHTML = optList([['new', t('child.noSecond')], ...us.map(u => [u.id, u.b ? t('child.with', { name: otherName(s, u, sel.value) }) : t('child.noSecond')])], 'new');
    } else wrap.style.display = 'none';
  }
  m.querySelectorAll('[data-mode]').forEach(b => { b.onclick = () => {
    mode = b.dataset.mode; m.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
    m.querySelector('#newBox').style.display = mode === 'new' ? '' : 'none'; m.querySelector('#exBox').style.display = mode === 'ex' ? '' : 'none';
    m.querySelector('#mOk').disabled = false; refresh();
  }; });
  if (kind === 'root' || Object.keys(s.persons).length < 2) m.querySelector('#modeSeg').style.display = 'none';
  m.addEventListener('change', e => { if (['exSel', 'xType', 'xUnion', 'xUType'].includes(e.target.id)) refresh(); });
  refresh();
  m.querySelector('#mCancel').onclick = closeModal;
  m.querySelector('#mOk').onclick = () => {
    const errBox = m.querySelector('#mErr'); errBox.innerHTML = '';
    let newData = null;
    try { if (mode === 'new') newData = readNew(m); } catch (e) { errBox.innerHTML = `<div class="errbox">${esc(e.message)}</div>`; return; }
    if (mode === 'ex' && !val('#exSel')) return;
    const o = params(); let createdId = null;
    if (kind === 'parent' && mode === 'ex' && !(o.type === 'bio' && bioLink)) o.union = val('#exUnion') || 'new';
    if (kind === 'parent' && mode === 'new') o.union = 'new';
    const res = commit(d => {
      const other = mode === 'new' ? addPerson(d, newData) : val('#exSel'); createdId = other;
      if (kind !== 'root') ops[kind](d, pid, other, o);
    });
    if (!res.ok) { errBox.innerHTML = `<div class="errbox">${esc(res.error)}</div>`; return; }
    closeModal(); select(createdId, true); toast(t(mode === 'new' ? 'toast.added' : 'toast.linked'));
  };
}
function openUnion(uidd) {
  const s = app.state, u = s.unions[uidd]; if (!u) return;
  const A = s.persons[u.a], B = u.b && s.persons[u.b];
  const m = openModal(`<h2>${esc(t('union.title'))}</h2><p class="note">${esc(fullName(A))}${B ? ' · ' + esc(fullName(B)) : ' ' + esc(t('union.noSecondInTitle'))}</p>
    ${B ? `<div class="grid2"><label class="fld"><span>${esc(t('partner.type'))}</span><select id="uType">${optList([['marriage', t('utype.marriage')], ['partnership', t('utype.partnership')]], u.type)}</select></label>
    <label class="fld"><span>${esc(t('partner.state'))}</span><select id="uStatus">${optList([['active', t('ustatus.active')], ['divorced', t('ustatus.divorced')], ['widowed', t('ustatus.widowed')]], u.status)}</select></label>
    ${fld('u-start', t('partner.start'), u.start, t('ph.start'))}${fld('u-end', t('union.end'), u.end, '2012')}</div>${fld('u-startPlace', t('union.place'), u.startPlace)}` : `<p class="note">${esc(t('union.soloNote'))}</p>`}
    <div id="mErr"></div><div class="actions"><button class="btn danger" id="uDel">${esc(t('union.delete'))}</button><span class="spacer"></span><button class="btn" id="mCancel">${esc(t('btn.close'))}</button>${B ? `<button class="btn primary" id="mOk">${esc(t('btn.save'))}</button>` : ''}</div>`);
  m.querySelector('#mCancel').onclick = closeModal;
  m.querySelector('#uDel').onclick = () => { closeModal(); delUnion(uidd); };
  const ok = m.querySelector('#mOk'); if (!ok) return;
  ok.onclick = () => {
    const g = id => m.querySelector(id).value.trim(), errBox = m.querySelector('#mErr');
    for (const [id, key] of [['#f-u-start', 'd.startPrefix'], ['#f-u-end', 'd.endPrefix']]) {
      const r = parseDate(g(id)); if (r && r.error) { errBox.innerHTML = `<div class="errbox">${esc(t(key, { e: dateErr(r) }))}</div>`; return; }
    }
    const res = commit(d => {
      const x = d.unions[uidd]; x.type = g('#uType'); x.status = g('#uStatus'); x.start = g('#f-u-start'); x.end = g('#f-u-end'); x.startPlace = g('#f-u-startPlace');
      if (x.end && x.status === 'active') x.status = 'divorced';
    });
    if (!res.ok) { errBox.innerHTML = `<div class="errbox">${esc(res.error)}</div>`; return; }
    closeModal(); toast(t('toast.unionUpdated'));
  };
}
async function delUnion(uidd) {
  const s = app.state, u = s.unions[uidd]; if (!u) return;
  const kids = childrenOfUnion(s, uidd).length;
  const names = fullName(s.persons[u.a]) + (u.b ? ' · ' + fullName(s.persons[u.b]) : '');
  const msg = esc(t('del.union.text', { names })) + (kids ? ' ' + esc(t('del.union.kids', { n: kids })) : '');
  if (!(await confirmBox(t('del.union.title'), msg, t('btn.delete'), true))) return;
  const r = commit(d => removeUnion(d, uidd)); if (!r.ok) toast(r.error, true); else toast(t('toast.unionDeleted'));
}
async function unlink(child, union) {
  const s = app.state; if (!s.unions[union]) return;
  if (!(await confirmBox(t('unlink.title'), esc(t('unlink.text', { name: fullName(s.persons[child]) })), t('btn.remove'), true))) return;
  const r = commit(d => {
    d.links = d.links.filter(l => !(l.child === child && l.union === union));
    const x = d.unions[union]; if (x && !x.b && !d.links.some(l => l.union === union)) delete d.unions[union];
  });
  if (!r.ok) toast(r.error, true);
}
async function delPerson(pid) {
  const s = app.state, p = s.persons[pid]; if (!p) return;
  const us = unionsOf(s, pid), kids = us.reduce((a, u) => a + childrenOfUnion(s, u.id).length, 0), parents = parentLinks(s, pid).length;
  const msg = [esc(t('del.person.text', { name: fullName(p), u: us.length, p: parents })), esc(t(kids ? 'del.person.kids' : 'del.person.nokids')), esc(t('del.person.undo'))].join(' ');
  if (!(await confirmBox(t('del.person.title'), msg, t('btn.delete'), true))) return;
  const r = commit(d => deletePerson(d, pid)); if (!r.ok) toast(r.error, true); else toast(t('toast.personDeleted'));
}

/* ===================== HEADER, FILES ===================== */
$('#btnAdd').onclick = () => openAdd('root', null);
$('#emAdd').onclick = () => openAdd('root', null);
$('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
$('#zIn').onclick = () => { const r = svg.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, 1.25); };
$('#zOut').onclick = () => { const r = svg.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, .8); };
$('#zFit').onclick = fitView;
$('#btnIssues').onclick = () => { app.tab = 'issues'; showTab(); document.body.classList.add('panel-open'); };
$('#strict').onchange = e => { app.strict = e.target.checked; try { localStorage.setItem('genealogy:strict', app.strict ? '1' : '0'); } catch (_) {} };
$('#titleInput').onchange = e => { app.state.title = e.target.value.trim() || t('defaultTitle'); app.touched = true; persistSoon(); };
function fillLang() {
  const short = isMobile();
  $('#lang').innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${esc(short ? k.toUpperCase() : v)}</option>`).join('');
  $('#lang').value = app.lang;
}
function layoutHeader() { // on phones the strict-mode switch moves into the File menu to leave room for the search box
  const lab = $('#strictLabel'), drop = $('#fileMenu .drop'), tb = $('.toolbar');
  if (isMobile()) { if (lab.parentNode !== drop) drop.appendChild(lab); }
  else if (lab.parentNode !== tb) tb.insertBefore(lab, $('#btnIssues'));
  fillLang();
}
matchMedia('(max-width:900px)').addEventListener('change', layoutHeader);
$('#lang').onchange = e => setLang(e.target.value);
$('#search').oninput = e => {
  const q = e.target.value.trim().toLowerCase(), box = $('#results');
  if (!q) { box.style.display = 'none'; return; }
  const hits = Object.values(app.state.persons).filter(p => (fullName(p) + ' ' + p.maiden).toLowerCase().includes(q)).slice(0, 12);
  box.innerHTML = hits.length ? hits.map(p => `<button data-go="${p.id}">${esc(fullName(p))} <small>${esc(lifeLine(p))}</small></button>`).join('') : `<button disabled>${esc(t('noResults'))}</button>`;
  box.style.display = 'block';
};
$('#results').onclick = e => { const b = e.target.closest('[data-go]'); if (b) { select(b.dataset.go, true); $('#results').style.display = 'none'; $('#search').value = ''; } };
document.addEventListener('click', e => {
  if (!e.target.closest('#searchWrap')) $('#results').style.display = 'none';
  if (!e.target.closest('#fileMenu')) $('#fileMenu').classList.remove('open');
});
$('#btnFile').onclick = () => $('#fileMenu').classList.toggle('open');

const MIME = { json: 'application/json', svg: 'image/svg+xml', png: 'image/png', ged: 'text/plain', txt: 'text/plain' };
function downloadBlob(filename, data) {
  const ext = filename.split('.').pop();
  const blob = data instanceof Blob ? data : new Blob([data], { type: (MIME[ext] || 'text/plain') + ';charset=utf-8' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(t('toast.saved', { f: filename }));
}
async function saveFile(filename, data) {
  if (!inClaude) { downloadBlob(filename, data); return; }
  try {
    const dl = await claude.use('downloads');
    if (!dl) { exportFallback(filename, data); return; }
    const r = await dl.save({ filename, data });
    if (r.status === 'saved') toast(t('toast.saved', { f: filename }));
  } catch (e) {
    if (e && e.code === 'declined') return;
    if (e && e.code === 'host_unavailable') { toast(t('toast.noFileHost'), true); return; }
    exportFallback(filename, data);
  }
}
function exportFallback(filename, data) {
  if (typeof data !== 'string') { toast(t('toast.noFileSave'), true); return; }
  const m = openModal(`<h2>${esc(filename)}</h2><p class="note">${esc(t('fb.note'))}</p><textarea id="fbText" rows="10" readonly></textarea><div class="actions"><button class="btn" id="fbClose">${esc(t('btn.close'))}</button><button class="btn primary" id="fbCopy">${esc(t('btn.copy'))}</button></div>`);
  m.querySelector('#fbText').value = data; m.querySelector('#fbClose').onclick = closeModal;
  m.querySelector('#fbCopy').onclick = async () => { try { await navigator.clipboard.writeText(data); toast(t('toast.copied')); } catch (e) { m.querySelector('#fbText').select(); toast(t('toast.ctrlC')); } };
}
function exportSVGString() {
  const L = layout(app.state), col = colors(), pad = 40, b = L.bbox;
  const w = Math.max(b.w, 200) + pad * 2, h = b.h + pad * 2;
  const inner = worldMarkup(app.state, L, { col, sel: null, sev: null, interactive: false });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(w)}" height="${Math.ceil(h)}" viewBox="0 0 ${Math.ceil(w)} ${Math.ceil(h)}"><rect width="100%" height="100%" fill="${col.canvas}"/><g transform="translate(${pad - b.x} ${pad})">${inner}</g></svg>`;
}
function exportPNG() {
  const img = new Image();
  img.onload = () => {
    const sc = 2, c = document.createElement('canvas'); c.width = img.width * sc; c.height = img.height * sc;
    const ctx = c.getContext('2d'); ctx.scale(sc, sc); ctx.drawImage(img, 0, 0);
    c.toBlob(b => { if (b) saveFile('family-tree.png', b); else toast(t('toast.pngFail'), true); }, 'image/png');
  };
  img.onerror = () => toast(t('toast.pngFail'), true);
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(exportSVGString());
}
$('#fileMenu .drop').onclick = async e => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  $('#fileMenu').classList.remove('open');
  const m = b.dataset.m, st = app.state, has = Object.keys(st.persons).length;
  if (m === 'new') { if (has && !(await confirmBox(t('newtree.title'), esc(t('newtree.text')), t('newtree.ok'), true))) return; replaceState(emptyState(t('defaultTitle')), t('toast.newTree')); }
  else if (m === 'sample') { if (has && !(await confirmBox(t('sampleq.title'), esc(t('sampleq.text')), t('sampleq.ok'), false))) return; replaceState(sampleState(app.lang, t('sample.title')), t('toast.sampleLoaded')); }
  else if (m === 'open') $('#fileIn').click();
  else if (m === 'json') saveFile('family-tree.json', JSON.stringify(st, null, 1));
  else if (m === 'ged') saveFile(inClaude ? 'family-tree-gedcom.txt' : 'family-tree.ged', toGedcom(st));
  else if (m === 'svg') saveFile('family-tree.svg', exportSVGString());
  else if (m === 'png') exportPNG();
};
$('#emSample').onclick = () => replaceState(sampleState(app.lang, t('sample.title')), t('toast.sampleLoaded'));
$('#emOpen').onclick = () => $('#fileIn').click();
$('#fileIn').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const txt = String(rd.result);
      const s = txt.trim().startsWith('{') ? sanitizeState(JSON.parse(txt)) : (() => { const g = fromGedcom(txt, t('import.title')); assertInvariants(g); return g; })();
      if (!Object.keys(s.persons).length) throw new Error(t('toast.noPeople'));
      replaceState(s, t('toast.fileOpened', { n: Object.keys(s.persons).length }));
    } catch (err) {
      toast(t('toast.openFail', { e: (err instanceof RuleError || err.message === t('toast.noPeople')) ? err.message : t('toast.badFormat') }), true);
    }
    e.target.value = '';
  };
  rd.readAsText(f);
};
document.addEventListener('keydown', e => {
  const tag = (e.target.tagName || '').toLowerCase(), typing = ['input', 'textarea', 'select'].includes(tag);
  if ((e.ctrlKey || e.metaKey) && !typing) {
    if (e.key === 'z' || e.key === 'я') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (e.key === 'y' || e.key === 'н') { e.preventDefault(); redo(); }
  }
  if (!typing && e.key === 'Delete' && app.sel && !$('#modalRoot').firstChild) delPerson(app.sel);
});
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', () => renderWorld());
new MutationObserver(() => renderWorld()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/* ===================== START ===================== */
try { app.strict = localStorage.getItem('genealogy:strict') !== '0'; } catch (e) {}
$('#strict').checked = app.strict;
let startLang = null;
try { startLang = localStorage.getItem('genealogy:lang'); } catch (e) {}
{ // set language before the first render so stored data is shown with the right names
  const l = LANGS[startLang] ? startLang : detectLang();
  app.lang = l; t = makeT(l); Ctx.tr = (k, p) => t(k, p); Ctx.noName = t('noName'); Ctx.order = l === 'ru' ? 'lf' : 'fl';
  document.documentElement.lang = l; document.title = t('app.title');
}
layoutHeader();
if (!loadStored()) app.state = emptyState(t('defaultTitle'));
applyStatic(); renderAll(true); showTab();
requestAnimationFrame(fitView);
window.addEventListener('resize', () => { if (!app.touched && !app.sel) fitView(); });
connectDb();
if (!inClaude && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => {});
