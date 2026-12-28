/*
 * Genealogy Editor: core logic (no DOM).
 * Data model, rules, auto-layout, GEDCOM. Works in the browser (global GenLogic) and in Node (require).
 * All user-facing text is produced by the UI from error/issue codes: see src/i18n.js.
 */
(function (root) {
'use strict';

const DAY = 86400000;

/** Context set by the UI: how to print names and how to translate rule errors. */
const Ctx = { noName: '?', order: 'lf', tr: null };

class RuleError extends Error {
  constructor(code, params) {
    super(Ctx.tr ? Ctx.tr('r.' + code, params || {}) : code);
    this.code = code;
    this.params = params || {};
  }
}

const uid = () => 'i' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = o => JSON.parse(JSON.stringify(o));
const emptyState = title => ({ title: title || 'Family tree', persons: {}, unions: {}, links: [] });

/* ===================== DATES ===================== */
const dateCache = new Map();
/**
 * Accepts: 1950, 05.1950, 12.05.1950, 12/05/1950, 1950-05-12, with an optional "~" / "ca." / "ок." / "aprox." prefix.
 * Returns null for empty input, {error:'format'|'year'|'month'|'day'} for bad input,
 * otherwise {y,m,d,approx,lo,hi,full}: lo/hi are the earliest and latest possible day number.
 */
function parseDate(str) {
  str = (str || '').trim();
  if (!str) return null;
  if (dateCache.has(str)) return dateCache.get(str);
  const r = _parseDate(str);
  dateCache.set(str, r);
  return r;
}
function _parseDate(str) {
  str = str.replace(/\//g, '.');
  let approx = false, m;
  const m0 = str.match(/^(~|ок\.?|около|ca\.?|circa|abt\.?|about|aprox\.?)\s*(.+)$/i);
  if (m0) { approx = true; str = m0[2].trim(); }
  let y, mo, d;
  if ((m = str.match(/^(\d{1,2})\.(\d{1,2})\.(\d{3,4})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = str.match(/^(\d{1,2})\.(\d{3,4})$/))) { mo = +m[1]; y = +m[2]; }
  else if ((m = str.match(/^(\d{3,4})-(\d{1,2})-(\d{1,2})$/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = str.match(/^(\d{3,4})-(\d{1,2})$/))) { y = +m[1]; mo = +m[2]; }
  else if ((m = str.match(/^(\d{3,4})$/))) { y = +m[1]; }
  else return { error: 'format' };
  if (y < 100 || y > 2200) return { error: 'year' };
  if (mo !== undefined && (mo < 1 || mo > 12)) return { error: 'month' };
  if (d !== undefined) {
    const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    if (d < 1 || d > dim) return { error: 'day' };
  }
  const td = (yy, mm, dd) => Math.floor(Date.UTC(yy, mm - 1, dd) / DAY);
  let lo, hi;
  if (d !== undefined) { lo = hi = td(y, mo, d); }
  else if (mo !== undefined) { lo = td(y, mo, 1); hi = td(y, mo + 1, 1) - 1; }
  else { lo = td(y, 1, 1); hi = td(y, 12, 31); }
  if (approx) { lo -= 730; hi += 730; }
  return { y, m: mo, d, approx, lo, hi, full: d !== undefined && !approx };
}
const D = s => { const r = parseDate(s); return r && !r.error ? r : null; };

/* ===================== NAMES ===================== */
const fullName = p => (Ctx.order === 'lf' ? [p.last, p.first, p.patronymic] : [p.first, p.patronymic, p.last]).filter(Boolean).join(' ') || Ctx.noName;
const shortName = p => [p.first, p.last].filter(Boolean).join(' ') || Ctx.noName;

/* ===================== LINK HELPERS ===================== */
const partnersOf = u => [u.a, u.b].filter(Boolean);
function unionsOf(s, pid) { return Object.values(s.unions).filter(u => u.a === pid || u.b === pid); }
function findUnion(s, a, b) { return Object.values(s.unions).find(u => (u.a === a && u.b === b) || (u.a === b && u.b === a)); }
function parentLinks(s, pid) { return s.links.filter(l => l.child === pid); }
function parentIds(s, pid, types) {
  const out = [];
  for (const l of s.links) {
    if (l.child !== pid) continue;
    if (types && !types.includes(l.type)) continue;
    const u = s.unions[l.union];
    if (u) out.push(...partnersOf(u));
  }
  return out;
}
function childrenOfUnion(s, unionId) { return s.links.filter(l => l.union === unionId); }
/** The union of `pid` with an unknown partner (created if missing). Children of a single known parent hang on it. */
function soloUnion(d, pid) {
  let u = Object.values(d.unions).find(x => x.a === pid && !x.b);
  if (!u) { u = { id: uid(), a: pid, b: null, type: 'marriage', status: 'active', start: '', startPlace: '', end: '', notes: '' }; d.unions[u.id] = u; }
  return u;
}

/* ===================== HARD RULES (structure) ===================== */
/** Throws RuleError when the tree is structurally impossible. Called after every mutation. */
function assertInvariants(d) {
  const P = d.persons, nm = id => (P[id] ? fullName(P[id]) : '?');
  const seenPair = new Set();
  for (const u of Object.values(d.unions)) {
    if (!P[u.a] || (u.b && !P[u.b])) throw new RuleError('noPerson');
    if (u.b) {
      if (u.a === u.b) throw new RuleError('selfUnion');
      const k = [u.a, u.b].sort().join('|');
      if (seenPair.has(k)) throw new RuleError('pairExists', { a: nm(u.a), b: nm(u.b) });
      seenPair.add(k);
    }
  }
  const bio = {}, seenL = new Set(), par = new Map();
  for (const l of d.links) {
    const u = d.unions[l.union];
    if (!u || !P[l.child]) throw new RuleError('noPerson');
    if (u.a === l.child || u.b === l.child) throw new RuleError('childOwnFamily', { a: nm(l.child) });
    const k = l.child + '|' + l.union;
    if (seenL.has(k)) throw new RuleError('alreadyChild', { a: nm(l.child) });
    seenL.add(k);
    if (l.type === 'bio') {
      if (bio[l.child]) throw new RuleError('bioExists', { a: nm(l.child) });
      bio[l.child] = 1;
    }
    if (!par.has(l.child)) par.set(l.child, []);
    par.get(l.child).push(...partnersOf(u));
  }
  // nobody may be their own ancestor
  const state = {};
  const visit = id => {
    if (state[id] === 2) return;
    if (state[id] === 1) throw new RuleError('cycle');
    state[id] = 1;
    for (const p of par.get(id) || []) visit(p);
    state[id] = 2;
  };
  for (const id of Object.keys(P)) visit(id);
  const memo = new Map();
  const anc = id => {
    if (memo.has(id)) return memo.get(id);
    const set = new Set();
    for (const p of par.get(id) || []) { set.add(p); for (const x of anc(p)) set.add(x); }
    memo.set(id, set);
    return set;
  };
  const bioPar = id => new Set(parentIds(d, id, ['bio']));
  for (const u of Object.values(d.unions)) {
    if (!u.b) continue;
    if (anc(u.a).has(u.b) || anc(u.b).has(u.a)) throw new RuleError('direct', { a: nm(u.a), b: nm(u.b) });
    const A = bioPar(u.a), B = bioPar(u.b);
    for (const x of A) if (B.has(x)) throw new RuleError('sharedParent', { a: nm(u.a), b: nm(u.b) });
  }
}

/* ===================== MUTATIONS (work on a draft copy) ===================== */
function addPerson(d, data) {
  const id = uid();
  d.persons[id] = Object.assign({ first: '', patronymic: '', last: '', maiden: '', gender: 'u', birth: '', birthPlace: '', deceased: false, death: '', deathPlace: '', occupation: '', notes: '' }, data || {}, { id });
  return id;
}
function addUnion(d, a, b, data) {
  const id = uid();
  d.unions[id] = Object.assign({ type: 'marriage', status: 'active', start: '', startPlace: '', end: '', notes: '' }, data || {}, { id, a, b });
  return id;
}
function removeUnion(d, unionId) {
  delete d.unions[unionId];
  d.links = d.links.filter(l => l.union !== unionId);
}
function deletePerson(d, pid) {
  for (const u of Object.values(d.unions)) {
    if (u.a !== pid && u.b !== pid) continue;
    const other = u.a === pid ? u.b : u.a;
    const kids = childrenOfUnion(d, u.id);
    if (other && kids.length) {
      const solo = Object.values(d.unions).find(x => x.a === other && !x.b && x.id !== u.id);
      if (solo) { for (const l of kids) l.union = solo.id; delete d.unions[u.id]; }
      else { u.a = other; u.b = null; }
    } else removeUnion(d, u.id);
  }
  d.links = d.links.filter(l => l.child !== pid);
  delete d.persons[pid];
}
const ops = {
  parent(d, pid, parentId, o) {
    if (parentId === pid) throw new RuleError('selfParent');
    if (o.type === 'bio') {
      const bl = d.links.find(l => l.child === pid && l.type === 'bio');
      if (bl) {
        const U = d.unions[bl.union];
        if (U.b) throw new RuleError('bioBoth');
        if (U.a === parentId) throw new RuleError('alreadyParent');
        const pair = findUnion(d, U.a, parentId);
        if (pair) {
          d.links = d.links.filter(l => l !== bl);
          d.links.push({ child: pid, union: pair.id, type: 'bio' });
          if (!d.links.some(l => l.union === U.id)) delete d.unions[U.id];
        } else U.b = parentId;
        return;
      }
    }
    let unionId = o.union;
    if (!unionId || unionId === 'new') unionId = soloUnion(d, parentId).id;
    d.links.push({ child: pid, union: unionId, type: o.type });
  },
  child(d, pid, childId, o) {
    if (childId === pid) throw new RuleError('selfChild');
    let unionId = o.union;
    if (!unionId || unionId === 'new') unionId = soloUnion(d, pid).id;
    d.links.push({ child: childId, union: unionId, type: o.type });
  },
  sibling(d, pid, sibId, o) {
    if (sibId === pid) throw new RuleError('selfSibling');
    if (!o.union) throw new RuleError('needParents');
    d.links.push({ child: sibId, union: o.union, type: o.type });
  },
  partner(d, pid, partnerId, o) {
    if (partnerId === pid) throw new RuleError('selfUnion');
    const data = { type: o.utype || 'marriage', start: o.start || '', status: o.status || 'active' };
    if (o.union && o.union !== 'new') {
      const U = d.unions[o.union];
      if (!U || U.a !== pid || U.b) throw new RuleError('unionBusy');
      U.b = partnerId;
      Object.assign(U, data);
    } else addUnion(d, pid, partnerId, data);
  }
};

/* ===================== SOFT RULES (data checks) ===================== */
/** Returns [{sev:'error'|'warn'|'info', code, params, persons, union, key}]. Text comes from i18n key "v.<code>". */
function validate(s) {
  const issues = [], P = s.persons, today = Math.floor(Date.now() / DAY);
  const add = (sev, code, params, persons, union) => issues.push({ sev, code, params: params || {}, persons: persons || [], union: union || null, key: code + ':' + (persons || []).join(',') + ':' + (union || '') });
  const nm = p => fullName(p);
  for (const p of Object.values(P)) {
    const b = D(p.birth), de = D(p.death);
    if (b && de && de.hi < b.lo) add('error', 'death-before-birth', { n: nm(p) }, [p.id]);
    if (b && de && (de.lo - b.hi) / 365.25 > 120) add('warn', 'age-over-120', { n: nm(p) }, [p.id]);
    if (b && !de && !p.deceased && (today - b.hi) / 365.25 > 110) add('warn', 'age-living', { n: nm(p) }, [p.id]);
    if (b && b.lo > today) add('warn', 'future-birth', { n: nm(p) }, [p.id]);
    if (de && de.lo > today) add('warn', 'future-death', { n: nm(p) }, [p.id]);
  }
  const byUnionBio = {};
  for (const l of s.links) {
    const u = s.unions[l.union], c = P[l.child];
    if (!u || !c) continue;
    const cb = D(c.birth);
    if (l.type === 'bio') (byUnionBio[u.id] = byUnionBio[u.id] || []).push(c);
    for (const pid of partnersOf(u)) {
      const par = P[pid], pb = D(par.birth), pd = D(par.death);
      if (!cb) continue;
      const pr = { c: nm(c), p: nm(par) };
      if (l.type === 'bio') {
        if (pb) {
          if (cb.hi < pb.lo) add('error', 'child-before-parent', pr, [c.id, par.id]);
          else {
            const amax = (cb.hi - pb.lo) / 365.25, amin = (cb.lo - pb.hi) / 365.25;
            if (amax < 12) add('error', 'parent-too-young', pr, [par.id, c.id]);
            else if (amax < 16) add('warn', 'parent-young', pr, [par.id, c.id]);
            if (par.gender === 'f') {
              if (amin > 60) add('error', 'mother-too-old', pr, [par.id, c.id]);
              else if (amin > 55) add('warn', 'mother-old', pr, [par.id, c.id]);
            } else if (par.gender === 'm' && amin > 75) add('warn', 'father-old', pr, [par.id, c.id]);
          }
        }
        if (pd) {
          const lim = par.gender === 'f' ? 0 : 300;
          if (cb.lo > pd.hi + lim) add('error', 'child-after-death-' + (par.gender === 'f' ? 'f' : par.gender === 'm' ? 'm' : 'u'), pr, [par.id, c.id]);
        }
      } else if (pb) {
        if (cb.hi < pb.lo) add('warn', 'adopt-before-parent', pr, [c.id, par.id]);
        else if ((cb.hi - pb.lo) / 365.25 < 16) add('warn', 'adopt-gap', pr, [par.id, c.id]);
      }
    }
  }
  for (const [uidd, kids] of Object.entries(byUnionBio)) {
    const u = s.unions[uidd];
    if (u.b) {
      const A = P[u.a], B = P[u.b];
      if (A.gender !== 'u' && A.gender === B.gender) add('warn', 'same-gender-bio', { a: nm(A), b: nm(B) }, [A.id, B.id], uidd);
    }
    const dated = kids.map(k => ({ k, d: D(k.birth) })).filter(x => x.d && x.d.full).sort((x, y) => x.d.lo - y.d.lo);
    for (let i = 1; i < dated.length; i++) {
      const diff = dated[i].d.lo - dated[i - 1].d.lo;
      if (diff > 0 && diff < 240) add('warn', 'birth-gap', { a: nm(dated[i - 1].k), b: nm(dated[i].k) }, [dated[i - 1].k.id, dated[i].k.id], uidd);
    }
  }
  for (const u of Object.values(s.unions)) {
    if (!u.b) continue;
    const A = P[u.a], B = P[u.b], st = D(u.start), en = D(u.end);
    if (st && en && en.hi < st.lo) add('error', 'union-end-before-start', { a: nm(A), b: nm(B) }, [A.id, B.id], u.id);
    for (const q of [A, B]) {
      const qb = D(q.birth), qd = D(q.death);
      if (st && qb) {
        if (st.hi < qb.lo) add('error', 'union-before-birth', { n: nm(q) }, [q.id], u.id);
        else {
          const amax = (st.hi - qb.lo) / 365.25;
          if (amax < 12) add('error', 'union-age', { n: nm(q) }, [q.id], u.id);
          else if (amax < 16) add('warn', 'union-age-16', { n: nm(q) }, [q.id], u.id);
        }
      }
      if (st && qd && st.lo > qd.hi) add('error', 'union-after-death', { a: nm(A), b: nm(B), n: nm(q) }, [q.id], u.id);
    }
  }
  for (const p of Object.values(P)) {
    const us = unionsOf(s, p.id).filter(u => u.b && u.type === 'marriage' && D(u.start)).sort((x, y) => D(x.start).lo - D(y.start).lo);
    for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) {
      const u1 = us[i], u2 = us[j], st2 = D(u2.start), en1 = D(u1.end);
      const o1 = P[u1.a === p.id ? u1.b : u1.a], od = D(o1.death), pd = D(p.death);
      let bad;
      if (en1) bad = en1.lo > st2.hi;
      else if ((od && od.hi < st2.lo) || (pd && pd.hi < st2.lo)) bad = false;
      else if (u1.status !== 'active') bad = false;
      else bad = true;
      if (bad) add('warn', 'overlapping-marriages', { n: nm(p), o: nm(o1) }, [p.id], u2.id);
    }
  }
  const seen = {};
  for (const p of Object.values(P)) {
    if (!p.birth || (!p.first && !p.last)) continue;
    const k = [p.first, p.last, p.patronymic, p.birth].join('|').toLowerCase();
    (seen[k] = seen[k] || []).push(p.id);
  }
  for (const ids of Object.values(seen)) if (ids.length > 1) add('warn', 'duplicate', { n: nm(P[ids[0]]), b: P[ids[0]].birth, k: ids.length }, ids);
  const ids = Object.keys(P);
  if (ids.length > 1) {
    const par = {}; ids.forEach(i => par[i] = i);
    const find = x => par[x] === x ? x : (par[x] = find(par[x]));
    for (const u of Object.values(s.unions)) if (u.b) par[find(u.a)] = find(u.b);
    for (const l of s.links) { const u = s.unions[l.union]; if (u) par[find(l.child)] = find(u.a); }
    const roots = new Set(ids.map(find));
    if (roots.size > 1) add('info', 'components', { k: roots.size }, []);
  }
  return issues;
}

/* ===================== AUTO LAYOUT ===================== */
const LW = { W: 188, H: 62, PG: 34, CG: 44, GY: 110 };
/**
 * Layered layout: generations are rows, couples are clusters kept side by side,
 * order is refined with barycentre sweeps and x is solved by isotonic regression (no overlaps).
 */
function layout(s) {
  const ids = Object.keys(s.persons), U = Object.values(s.unions).filter(u => s.persons[u.a] && (!u.b || s.persons[u.b]));
  const parentL = new Map(ids.map(i => [i, []])), kids = new Map(U.map(u => [u.id, []])), pUnions = new Map(ids.map(i => [i, []]));
  const links = s.links.filter(l => parentL.has(l.child) && kids.has(l.union));
  links.forEach(l => { parentL.get(l.child).push(l); kids.get(l.union).push(l.child); });
  U.forEach(u => { pUnions.get(u.a).push(u); if (u.b) pUnions.get(u.b).push(u); });
  const uf = {}; ids.forEach(i => uf[i] = i);
  const find = x => uf[x] === x ? x : (uf[x] = find(uf[x]));
  U.forEach(u => { if (u.b) uf[find(u.a)] = find(u.b); });
  const groups = new Map();
  ids.forEach(i => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  const clusters = [], clusterOf = {};
  const bkey = id => { const b = D(s.persons[id].birth); return b ? b.lo : Infinity; };
  for (const members of groups.values()) {
    const adj = new Map(members.map(m => [m, []]));
    U.forEach(u => { if (u.b && adj.has(u.a)) { adj.get(u.a).push(u); adj.get(u.b).push(u); } });
    const start = members.find(m => adj.get(m).length === 1) || members[0];
    const order = [], seen = new Set();
    const walk = m => {
      if (seen.has(m)) return;
      seen.add(m); order.push(m);
      const nb = adj.get(m).slice().sort((x, y) => (D(x.start) ? D(x.start).lo : 0) - (D(y.start) ? D(y.start).lo : 0));
      for (const u of nb) walk(u.a === m ? u.b : u.a);
    };
    walk(start); members.forEach(walk);
    const c = { id: 'c' + clusters.length, members: order, w: order.length * LW.W + (order.length - 1) * LW.PG, gen: 0, x: 0, ord: 0 };
    clusters.push(c); order.forEach(m => clusterOf[m] = c);
  }
  // generations
  const gen = {}; ids.forEach(i => gen[i] = 0);
  let changed = true, it = 0;
  while (changed && it++ < 300) {
    changed = false;
    for (const l of links) {
      const u = s.unions[l.union], pg = Math.max(...partnersOf(u).map(p => gen[p]));
      if (gen[l.child] < pg + 1) { gen[l.child] = pg + 1; changed = true; }
    }
    for (const u of U) if (u.b) {
      const m = Math.max(gen[u.a], gen[u.b]);
      if (gen[u.a] !== m || gen[u.b] !== m) { gen[u.a] = gen[u.b] = m; changed = true; }
    }
  }
  for (let pass = 0; pass < 30; pass++) { // move parentless couples next to their children
    let moved = false;
    for (const c of clusters) {
      if (c.members.some(m => parentL.get(m).length)) continue;
      let min = Infinity;
      for (const m of c.members) for (const u of pUnions.get(m)) for (const k of kids.get(u.id)) min = Math.min(min, gen[k]);
      if (min < Infinity && min - 1 > gen[c.members[0]]) { c.members.forEach(m => gen[m] = min - 1); moved = true; }
    }
    if (!moved) break;
  }
  const minG = Math.min(0, ...Object.values(gen)); ids.forEach(i => gen[i] -= minG);
  clusters.forEach(c => c.gen = gen[c.members[0]]);
  const maxG = clusters.reduce((a, c) => Math.max(a, c.gen), 0);
  // initial order: depth-first through descendants, siblings by birth
  let counter = 0; const vis = new Set();
  const visit = c => {
    if (vis.has(c)) return;
    vis.add(c); c.ord = counter++;
    for (const m of c.members) for (const u of pUnions.get(m)) {
      for (const k of kids.get(u.id).slice().sort((a, b) => bkey(a) - bkey(b))) visit(clusterOf[k]);
    }
  };
  clusters.filter(c => !c.members.some(m => parentL.get(m).length)).forEach(visit);
  clusters.forEach(visit);
  const layers = Array.from({ length: maxG + 1 }, () => []);
  clusters.forEach(c => layers[c.gen].push(c));
  layers.forEach(L => L.sort((a, b) => a.ord - b.ord));
  layers.forEach(L => { let x = 0; L.forEach(c => { c.x = x + c.w / 2; x += c.w + LW.CG; }); });
  const idx = (c, m) => c.members.indexOf(m);
  const offIn = (c, i) => -c.w / 2 + i * (LW.W + LW.PG) + LW.W / 2;
  const memberX = m => { const c = clusterOf[m]; return c.x + offIn(c, idx(c, m)); };
  const unionX = u => u.b ? (memberX(u.a) + memberX(u.b)) / 2 : memberX(u.a);
  const place = (L, desired) => {
    const n = L.length; if (!n) return;
    const off = [0]; for (let i = 1; i < n; i++) off[i] = off[i - 1] + (L[i - 1].w + L[i].w) / 2 + LW.CG;
    const bl = [];
    for (let i = 0; i < n; i++) {
      bl.push({ s: (desired[i] == null ? L[i].x : desired[i]) - off[i], n: 1 });
      while (bl.length > 1) {
        const b = bl[bl.length - 1], a = bl[bl.length - 2];
        if (a.s / a.n > b.s / b.n) { bl.pop(); bl.pop(); bl.push({ s: a.s + b.s, n: a.n + b.n }); } else break;
      }
    }
    let i = 0; for (const b of bl) for (let k = 0; k < b.n; k++, i++) L[i].x = b.s / b.n + off[i];
  };
  const downDesired = c => {
    const arr = [];
    c.members.forEach((m, i) => {
      const xs = parentL.get(m).map(l => unionX(s.unions[l.union]));
      if (xs.length) arr.push(xs.reduce((a, b) => a + b, 0) / xs.length - offIn(c, i));
    });
    return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  };
  const upDesired = c => {
    const arr = [];
    for (const m of c.members) for (const u of pUnions.get(m)) {
      if (u.a !== m) continue;
      const ks = kids.get(u.id); if (!ks.length) continue;
      const mean = ks.reduce((a, k) => a + memberX(k), 0) / ks.length;
      const ux = u.b ? (offIn(c, idx(c, u.a)) + offIn(c, idx(c, u.b))) / 2 : offIn(c, idx(c, u.a));
      arr.push(mean - ux);
    }
    return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  };
  const pass = (Li, fn, sort) => {
    const L = layers[Li], des = L.map(fn);
    if (sort) {
      const keyed = L.map((c, i) => ({ c, k: des[i] == null ? c.x : des[i] }));
      keyed.sort((a, b) => a.k - b.k || a.c.ord - b.c.ord);
      keyed.forEach((o, i) => L[i] = o.c);
      place(L, keyed.map(o => o.k));
    } else place(L, des);
  };
  for (let i = 0; i < 16; i++) {
    const sort = i < 5;
    for (let g = 1; g <= maxG; g++) pass(g, downDesired, sort);
    for (let g = maxG - 1; g >= 0; g--) pass(g, upDesired, sort);
  }
  for (let g = 1; g <= maxG; g++) pass(g, downDesired, false);
  const nodes = {}, rowY = g => g * (LW.H + LW.GY);
  for (const c of clusters) c.members.forEach((m, i) => {
    const x = c.x - c.w / 2 + i * (LW.W + LW.PG), y = rowY(c.gen);
    nodes[m] = { x, y, cx: x + LW.W / 2, cy: y + LW.H / 2, gen: c.gen, cluster: c.id, i, n: c.members.length };
  });
  const un = {};
  for (const u of U) {
    const A = nodes[u.a];
    if (!u.b) { un[u.id] = { px: A.cx, py: A.y + LW.H, adj: true, solo: true }; continue; }
    const B = nodes[u.b], left = A.x < B.x ? A : B, right = A.x < B.x ? B : A;
    const adj = A.cluster === B.cluster && Math.abs(A.i - B.i) === 1;
    if (adj) un[u.id] = { px: (left.x + LW.W + right.x) / 2, py: A.cy, adj: true, x1: left.x + LW.W, x2: right.x };
    else un[u.id] = { px: (A.cx + B.cx) / 2, py: A.y + LW.H + 12, adj: false };
  }
  let minX = Infinity, maxX = -Infinity, maxY = 0;
  for (const n of Object.values(nodes)) { minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + LW.W); maxY = Math.max(maxY, n.y + LW.H); }
  if (!ids.length) { minX = 0; maxX = 0; }
  return { nodes, unions: un, bbox: { x: minX, y: 0, w: maxX - minX, h: maxY }, links };
}

/* ===================== GEDCOM ===================== */
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
function toGedDate(str) {
  const r = D(str); if (!r) return '';
  const t = r.d ? r.d + ' ' + MON[r.m - 1] + ' ' + r.y : r.m ? MON[r.m - 1] + ' ' + r.y : '' + r.y;
  return (r.approx ? 'ABT ' : '') + t;
}
function fromGedDate(v) {
  if (!v) return '';
  let t = v.trim().toUpperCase(), approx = false, m, out = '';
  const m0 = t.match(/^(ABT|CAL|EST|BEF|AFT|ABOUT|CIRCA)\s+(.*)$/);
  if (m0) { approx = true; t = m0[2]; }
  const pad = n => String(n).padStart(2, '0');
  if ((m = t.match(/^(\d{1,2})\s+([A-Z]{3})\s+(\d{3,4})$/))) { const i = MON.indexOf(m[2]); if (i >= 0) out = pad(m[1]) + '.' + pad(i + 1) + '.' + m[3]; }
  else if ((m = t.match(/^([A-Z]{3})\s+(\d{3,4})$/))) { const i = MON.indexOf(m[1]); if (i >= 0) out = pad(i + 1) + '.' + m[2]; }
  else if ((m = t.match(/^(\d{3,4})$/))) out = m[1];
  if (!out) return '';
  return (approx ? '~' : '') + out;
}
function toGedcom(s) {
  const L = ['0 HEAD', '1 SOUR GenealogyEditor', '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8'];
  const pid = {}, fid = {}; let i = 0, f = 0;
  Object.keys(s.persons).forEach(k => pid[k] = '@I' + (++i) + '@');
  Object.keys(s.unions).forEach(k => fid[k] = '@F' + (++f) + '@');
  const line = t => String(t).replace(/[\r\n]+/g, ' ');
  for (const p of Object.values(s.persons)) {
    L.push('0 ' + pid[p.id] + ' INDI');
    L.push('1 NAME ' + line([p.first, p.patronymic].filter(Boolean).join(' ')) + ' /' + line(p.last) + '/');
    if (p.first || p.patronymic) L.push('2 GIVN ' + line([p.first, p.patronymic].filter(Boolean).join(' ')));
    if (p.last) L.push('2 SURN ' + line(p.last));
    if (p.maiden) { L.push('1 NAME ' + line(p.first) + ' /' + line(p.maiden) + '/'); L.push('2 TYPE birth'); }
    if (p.gender === 'm') L.push('1 SEX M'); else if (p.gender === 'f') L.push('1 SEX F');
    if (p.birth || p.birthPlace) { L.push('1 BIRT'); if (toGedDate(p.birth)) L.push('2 DATE ' + toGedDate(p.birth)); if (p.birthPlace) L.push('2 PLAC ' + line(p.birthPlace)); }
    if (p.death || p.deathPlace || p.deceased) { L.push('1 DEAT' + ((p.death || p.deathPlace) ? '' : ' Y')); if (toGedDate(p.death)) L.push('2 DATE ' + toGedDate(p.death)); if (p.deathPlace) L.push('2 PLAC ' + line(p.deathPlace)); }
    if (p.occupation) L.push('1 OCCU ' + line(p.occupation));
    if (p.notes) L.push('1 NOTE ' + line(p.notes));
    for (const u of unionsOf(s, p.id)) L.push('1 FAMS ' + fid[u.id]);
    for (const l of s.links) if (l.child === p.id && fid[l.union]) { L.push('1 FAMC ' + fid[l.union]); L.push('2 PEDI ' + (l.type === 'adopted' ? 'adopted' : l.type === 'foster' ? 'foster' : 'birth')); }
  }
  for (const u of Object.values(s.unions)) {
    L.push('0 ' + fid[u.id] + ' FAM');
    const A = s.persons[u.a], B = u.b ? s.persons[u.b] : null;
    let h = u.a, w = u.b;
    if (A.gender === 'f' || (B && B.gender === 'm')) { h = u.b; w = u.a; }
    if (h) L.push('1 HUSB ' + pid[h]);
    if (w) L.push('1 WIFE ' + pid[w]);
    for (const l of s.links) if (l.union === u.id) L.push('1 CHIL ' + pid[l.child]);
    if (u.b && u.type === 'marriage') { L.push('1 MARR'); if (toGedDate(u.start)) L.push('2 DATE ' + toGedDate(u.start)); if (u.startPlace) L.push('2 PLAC ' + line(u.startPlace)); }
    if (u.status === 'divorced') { L.push('1 DIV'); if (toGedDate(u.end)) L.push('2 DATE ' + toGedDate(u.end)); }
  }
  L.push('0 TRLR');
  return L.join('\n') + '\n';
}
function fromGedcom(text, title) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/), rootN = { children: [], level: -1 }, stack = [rootN];
  for (const raw of lines) {
    const m = raw.match(/^\s*(\d+)\s+(?:(@[^@]+@)\s+)?(\S+)(?:\s(.*))?$/);
    if (!m) continue;
    const node = { level: +m[1], xref: m[2] || null, tag: m[3].toUpperCase(), val: m[4] || '', children: [] };
    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
    stack[stack.length - 1].children.push(node); stack.push(node);
  }
  const sub = (n, tag) => n.children.find(c => c.tag === tag), subs = (n, tag) => n.children.filter(c => c.tag === tag);
  const s = emptyState(title);
  const pmap = {}, fmap = {};
  const indi = rootN.children.filter(n => n.tag === 'INDI'), fams = rootN.children.filter(n => n.tag === 'FAM');
  for (const n of indi) {
    const p = { first: '', patronymic: '', last: '', maiden: '', gender: 'u', birth: '', birthPlace: '', deceased: false, death: '', deathPlace: '', occupation: '', notes: '' };
    const names = subs(n, 'NAME'), nm = names[0];
    if (nm) {
      const sl = nm.val.match(/^(.*?)\s*\/(.*?)\/\s*(.*)$/);
      let given = sl ? sl[1] : nm.val, sur = sl ? sl[2] : '';
      const g = sub(nm, 'GIVN'), su = sub(nm, 'SURN');
      if (g) given = g.val; if (su) sur = su.val;
      const parts = given.trim().split(/\s+/).filter(Boolean);
      p.first = parts[0] || ''; p.patronymic = parts.slice(1).join(' '); p.last = sur.trim();
    }
    for (const x of names.slice(1)) { const sl = x.val.match(/\/(.*?)\//); if (sl && sl[1]) p.maiden = sl[1].trim(); break; }
    const sx = sub(n, 'SEX'); if (sx) { const v = sx.val.trim().toUpperCase(); p.gender = v === 'M' ? 'm' : v === 'F' ? 'f' : 'u'; }
    const b = sub(n, 'BIRT'); if (b) { const d = sub(b, 'DATE'), pl = sub(b, 'PLAC'); if (d) p.birth = fromGedDate(d.val); if (pl) p.birthPlace = pl.val; }
    const de = sub(n, 'DEAT'); if (de) { p.deceased = true; const d = sub(de, 'DATE'), pl = sub(de, 'PLAC'); if (d) p.death = fromGedDate(d.val); if (pl) p.deathPlace = pl.val; }
    const oc = sub(n, 'OCCU'); if (oc) p.occupation = oc.val;
    const nt = sub(n, 'NOTE'); if (nt) p.notes = [nt.val].concat(nt.children.filter(c => c.tag === 'CONT' || c.tag === 'CONC').map(c => c.val)).join(' ');
    pmap[n.xref] = addPerson(s, p);
  }
  const pedi = {};
  for (const n of indi) for (const fc of subs(n, 'FAMC')) { const pd = sub(fc, 'PEDI'); pedi[pmap[n.xref] + '|' + fc.val.trim()] = pd ? pd.val.trim().toLowerCase() : 'birth'; }
  for (const n of fams) {
    const h = sub(n, 'HUSB'), w = sub(n, 'WIFE');
    const a = h && pmap[h.val.trim()], b = w && pmap[w.val.trim()];
    const first = a || b; if (!first) continue;
    const data = { type: 'marriage', status: 'active', start: '', startPlace: '', end: '' };
    const mr = sub(n, 'MARR');
    if (mr) { const d = sub(mr, 'DATE'), pl = sub(mr, 'PLAC'); if (d) data.start = fromGedDate(d.val); if (pl) data.startPlace = pl.val; } else data.type = 'partnership';
    const dv = sub(n, 'DIV'); if (dv) { data.status = 'divorced'; const d = sub(dv, 'DATE'); if (d) data.end = fromGedDate(d.val); }
    const uidd = addUnion(s, first, a && b ? b : null, data); fmap[n.xref] = uidd;
    for (const c of subs(n, 'CHIL')) {
      const cid = pmap[c.val.trim()]; if (!cid) continue;
      const pt = pedi[cid + '|' + n.xref] || 'birth';
      s.links.push({ child: cid, union: uidd, type: pt === 'adopted' ? 'adopted' : pt === 'foster' ? 'foster' : 'bio' });
    }
  }
  return s;
}

/** Validates and normalizes data coming from a JSON file. Throws RuleError. */
function sanitizeState(o, title) {
  if (!o || typeof o !== 'object' || !o.persons || typeof o.persons !== 'object') throw new RuleError('fileNoPersons');
  const s = emptyState(String(o.title || title || 'Family tree'));
  const TXT = ['first', 'patronymic', 'last', 'maiden', 'birth', 'birthPlace', 'death', 'deathPlace', 'occupation', 'notes'];
  for (const [k, p] of Object.entries(o.persons)) {
    const q = Object.assign({ first: '', patronymic: '', last: '', maiden: '', gender: 'u', birth: '', birthPlace: '', deceased: false, death: '', deathPlace: '', occupation: '', notes: '' }, p, { id: k });
    for (const f of TXT) q[f] = String(q[f] == null ? '' : q[f]);
    if (!['m', 'f', 'u'].includes(q.gender)) q.gender = 'u';
    q.deceased = !!q.deceased;
    for (const f of ['birth', 'death']) { const r = parseDate(q[f]); if (r && r.error) q[f] = ''; }
    s.persons[k] = q;
  }
  for (const [k, u] of Object.entries(o.unions || {})) {
    const q = Object.assign({ type: 'marriage', status: 'active', start: '', startPlace: '', end: '', notes: '' }, u, { id: k, b: u.b || null });
    if (!['marriage', 'partnership'].includes(q.type)) q.type = 'marriage';
    if (!['active', 'divorced', 'widowed'].includes(q.status)) q.status = 'active';
    for (const f of ['start', 'end']) { const r = parseDate(q[f]); if (r && r.error) q[f] = ''; }
    s.unions[k] = q;
  }
  s.links = (o.links || []).map(l => ({ child: l.child, union: l.union, type: ['bio', 'adopted', 'foster'].includes(l.type) ? l.type : 'bio' }));
  assertInvariants(s);
  return s;
}

/* ===================== SAMPLE TREE (fictional) ===================== */
// rows: [first, patronymic, last, maiden, birthPlace, occupation]
const SAMPLE_NAMES = {
  ru: [['Пётр', 'Иванович', 'Орлов', '', 'Тверь'], ['Анна', 'Фёдоровна', 'Орлова', 'Белова', 'Тверь'], ['Николай', 'Андреевич', 'Соколов', '', 'Псков'], ['Мария', 'Павловна', 'Соколова', '', 'Псков'],
    ['Сергей', 'Петрович', 'Орлов', '', 'Калинин', 'инженер-конструктор'], ['Ирина', 'Николаевна', 'Орлова', 'Соколова', 'Псков', 'учитель'], ['Ольга', 'Петровна', 'Громова', 'Орлова', 'Калинин'], ['Виктор', 'Семёнович', 'Громов', '', 'Москва'],
    ['Алексей', 'Сергеевич', 'Орлов', '', 'Санкт-Петербург', 'программист'], ['Дарья', 'Сергеевна', 'Орлова', '', 'Санкт-Петербург'], ['Наталья', 'Игоревна', 'Орлова', 'Ермакова', 'Казань'], ['Екатерина', 'Андреевна', 'Орлова', 'Лебедева', 'Москва'],
    ['Максим', 'Викторович', 'Громов', '', 'Москва'], ['Павел', 'Викторович', 'Громов', '', 'Москва'], ['Иван', 'Алексеевич', 'Орлов', '', 'Санкт-Петербург'], ['Михаил', 'Алексеевич', 'Орлов', '', 'Санкт-Петербург'], ['Анна', 'Алексеевна', 'Орлова', '', 'Санкт-Петербург']],
  en: [['Peter', '', 'Whitfield', '', 'Boston'], ['Anna', '', 'Whitfield', 'Brooks', 'Boston'], ['Nicholas', '', 'Carter', '', 'Providence'], ['Maria', '', 'Carter', '', 'Providence'],
    ['Steven', '', 'Whitfield', '', 'Cambridge', 'design engineer'], ['Irene', '', 'Whitfield', 'Carter', 'Providence', 'teacher'], ['Olivia', '', 'Grant', 'Whitfield', 'Cambridge'], ['Victor', '', 'Grant', '', 'New York'],
    ['Alan', '', 'Whitfield', '', 'Chicago', 'software developer'], ['Daisy', '', 'Whitfield', '', 'Chicago'], ['Natalie', '', 'Whitfield', 'Hayes', 'Denver'], ['Katherine', '', 'Whitfield', 'Lawson', 'New York'],
    ['Max', '', 'Grant', '', 'New York'], ['Paul', '', 'Grant', '', 'New York'], ['Ian', '', 'Whitfield', '', 'Chicago'], ['Michael', '', 'Whitfield', '', 'Chicago'], ['Anna', '', 'Whitfield', '', 'Chicago']],
  es: [['Pedro', '', 'García', '', 'Toledo'], ['Ana', '', 'García', 'Blanco', 'Toledo'], ['Nicolás', '', 'Soto', '', 'Burgos'], ['María', '', 'Soto', '', 'Burgos'],
    ['Sergio', '', 'García', '', 'Madrid', 'ingeniero de diseño'], ['Irene', '', 'García', 'Soto', 'Burgos', 'maestra'], ['Olga', '', 'Ramos', 'García', 'Madrid'], ['Víctor', '', 'Ramos', '', 'Sevilla'],
    ['Alejandro', '', 'García', '', 'Valencia', 'programador'], ['Daniela', '', 'García', '', 'Valencia'], ['Natalia', '', 'García', 'Ibáñez', 'Zaragoza'], ['Catalina', '', 'García', 'Lozano', 'Sevilla'],
    ['Máximo', '', 'Ramos', '', 'Sevilla'], ['Pablo', '', 'Ramos', '', 'Sevilla'], ['Iván', '', 'García', '', 'Valencia'], ['Miguel', '', 'García', '', 'Valencia'], ['Ana', '', 'García', '', 'Valencia']]
};
function sampleState(lang, title) {
  const names = SAMPLE_NAMES[lang] || SAMPLE_NAMES.en;
  const s = emptyState(title || 'Sample');
  const spec = [['m', '1921', '1989'], ['f', '1925', '2003'], ['m', '1919', '1995'], ['f', '1923', '2010'], ['m', '12.05.1948', ''], ['f', '03.1950', ''], ['f', '1952', ''], ['m', '1950', ''],
    ['m', '14.08.1975', ''], ['f', '1980', ''], ['f', '1974', ''], ['f', '1978', ''], ['m', '1978', ''], ['m', '1985', ''], ['m', '1999', ''], ['m', '2008', ''], ['f', '2011', '']];
  const id = names.map((n, i) => addPerson(s, { first: n[0], patronymic: n[1], last: n[2], maiden: n[3], birthPlace: n[4], occupation: n[5] || '', gender: spec[i][0], birth: spec[i][1], death: spec[i][2], deceased: !!spec[i][2] }));
  const [petr, anna, nik, mar, serg, ira, olga, vik, alex, dar, nat, kat, maks, pav, ivan, mih, an] = id;
  const U = (a, b, start, extra) => addUnion(s, a, b, Object.assign({ start }, extra || {}));
  const u1 = U(petr, anna, '1946'), u2 = U(nik, mar, '1945'), u3 = U(serg, ira, '1973'), u4 = U(olga, vik, '1977');
  const u5 = U(alex, nat, '1997', { status: 'divorced', end: '2003' }), u6 = U(alex, kat, '2006');
  const L = (c, u, t) => s.links.push({ child: c, union: u, type: t || 'bio' });
  L(serg, u1); L(olga, u1); L(ira, u2); L(alex, u3); L(dar, u3); L(maks, u4); L(pav, u4, 'adopted'); L(ivan, u5); L(mih, u6); L(an, u6);
  return s;
}

const api = { Ctx, RuleError, uid, esc, clone, emptyState, parseDate, D, fullName, shortName, partnersOf, unionsOf, findUnion, parentLinks, parentIds, childrenOfUnion, soloUnion,
  assertInvariants, addPerson, addUnion, removeUnion, deletePerson, ops, validate, LW, layout, toGedcom, fromGedcom, sanitizeState, sampleState };
if (typeof module === 'object' && module.exports) module.exports = api; else root.GenLogic = api;
})(typeof self !== 'undefined' ? self : globalThis);
