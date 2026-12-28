const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/logic.js');

const find = (s, first) => Object.values(s.persons).find(p => p.first === first).id;
const sample = () => G.sampleState('ru', 'Sample');

test('parseDate: formats, ranges and errors', () => {
  assert.equal(G.parseDate(''), null);
  assert.equal(G.parseDate('1950').y, 1950);
  assert.equal(G.parseDate('05.1950').m, 5);
  assert.equal(G.parseDate('12/05/1950').d, 12);
  assert.equal(G.parseDate('1950-05-12').d, 12);
  assert.equal(G.parseDate('~1950').approx, true);
  assert.equal(G.parseDate('aprox. 1950').approx, true);
  assert.equal(G.parseDate('31.02.1950').error, 'day');
  assert.equal(G.parseDate('13.1950').error, 'month');
  assert.equal(G.parseDate('abc').error, 'format');
  assert.equal(G.parseDate('50').error, 'format');
  const y = G.parseDate('1950'), d = G.parseDate('12.05.1950');
  assert.ok(y.lo < d.lo && d.hi < y.hi, 'a year range contains its days');
});

test('sample tree is structurally valid and has no issues', () => {
  for (const lang of ['ru', 'en', 'es']) {
    const s = G.sampleState(lang, 'x');
    G.assertInvariants(s);
    assert.equal(G.validate(s).filter(i => i.sev !== 'info').length, 0, lang);
    assert.equal(Object.keys(s.persons).length, 17);
  }
});

test('hard rules block impossible structures', () => {
  const s = sample();
  const bad = (name, fn, code) => {
    const d = G.clone(s);
    fn(d);
    assert.throws(() => G.assertInvariants(d), e => e instanceof G.RuleError && e.code === code, name);
  };
  bad('parent and child as a couple', d => G.addUnion(d, find(s, 'Сергей'), find(s, 'Алексей'), {}), 'direct');
  bad('siblings as a couple', d => G.addUnion(d, find(s, 'Сергей'), find(s, 'Ольга'), {}), 'sharedParent');
  bad('grandparent and grandchild', d => G.addUnion(d, find(s, 'Пётр'), find(s, 'Иван'), {}), 'direct');
  bad('own ancestor', d => G.ops.parent(d, find(s, 'Пётр'), find(s, 'Алексей'), { type: 'adopted' }), 'cycle');
  bad('second birth family', d => { d.links.push({ child: find(s, 'Алексей'), union: Object.keys(d.unions)[0], type: 'bio' }); }, 'bioExists');
  assert.throws(() => G.ops.parent(G.clone(s), find(s, 'Алексей'), find(s, 'Пётр'), { type: 'bio' }), e => e.code === 'bioBoth');
});

test('soft rules flag impossible dates', () => {
  const codes = fn => { const d = sample(); fn(d); return G.validate(d).map(i => i.code); };
  assert.ok(codes(d => { d.persons[find(d, 'Мария')].death = '1940'; }).includes('child-after-death-f'));
  assert.ok(codes(d => { d.persons[find(d, 'Сергей')].death = '1940'; }).includes('death-before-birth'));
  assert.ok(codes(d => { d.persons[find(d, 'Алексей')].birth = '1960'; d.persons[find(d, 'Сергей')].birth = '1955'; }).includes('parent-too-young'));
  assert.ok(codes(d => { d.persons[find(d, 'Алексей')].birth = '1930'; }).includes('child-before-parent'));
  assert.ok(codes(d => { const u = Object.values(d.unions).find(x => x.start === '2006'); u.start = '1990'; }).includes('overlapping-marriages'));
});

test('deleting a person keeps the children attached to the other parent', () => {
  const s = sample(), d = G.clone(s);
  G.deletePerson(d, find(s, 'Алексей'));
  G.assertInvariants(d);
  assert.equal(Object.keys(d.persons).length, 16);
  const kat = find(s, 'Екатерина');
  const solo = Object.values(d.unions).find(u => u.a === kat && !u.b);
  assert.equal(G.childrenOfUnion(d, solo.id).length, 2);
});

test('layout: no overlaps, children below parents, partners adjacent', () => {
  const s = sample(), L = G.layout(s), rows = {};
  for (const [id, n] of Object.entries(L.nodes)) (rows[n.y] = rows[n.y] || []).push(n);
  for (const row of Object.values(rows)) {
    row.sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) assert.ok(row[i].x >= row[i - 1].x + G.LW.W, 'nodes overlap');
  }
  for (const l of s.links) {
    const u = s.unions[l.union];
    for (const p of G.partnersOf(u)) assert.ok(L.nodes[l.child].y > L.nodes[p].y);
  }
  for (const u of Object.values(s.unions)) if (u.b) assert.equal(L.nodes[u.a].y, L.nodes[u.b].y);
});

test('layout handles a big tree quickly', () => {
  const s = G.emptyState('big');
  let prev = [];
  for (let g = 0; g < 7; g++) {
    const cur = [];
    for (let k = 0; k < 14; k++) cur.push(G.addPerson(s, { first: 'P' + g + '_' + k, birth: String(1800 + g * 25) }));
    if (prev.length) for (let k = 0; k < 7; k++) {
      const u = G.addUnion(s, prev[k], prev[k + 7], {});
      s.links.push({ child: cur[2 * k], union: u, type: 'bio' }, { child: cur[2 * k + 1], union: u, type: 'bio' });
    }
    prev = cur;
  }
  G.assertInvariants(s);
  const t0 = Date.now();
  G.layout(s);
  assert.ok(Date.now() - t0 < 2000);
});

test('GEDCOM and JSON round trips keep people, unions and adoption', () => {
  const s = sample();
  const r = G.fromGedcom(G.toGedcom(s), 'x');
  G.assertInvariants(r);
  assert.equal(Object.keys(r.persons).length, 17);
  assert.equal(Object.keys(r.unions).length, 6);
  assert.equal(r.links.filter(l => l.type === 'adopted').length, 1);
  const j = G.sanitizeState(JSON.parse(JSON.stringify(s)));
  assert.equal(Object.keys(j.persons).length, 17);
  assert.throws(() => G.sanitizeState({}), e => e.code === 'fileNoPersons');
});

test('names follow the order set by the UI', () => {
  const p = { first: 'Anna', patronymic: '', last: 'Smith' };
  G.Ctx.order = 'fl'; assert.equal(G.fullName(p), 'Anna Smith');
  G.Ctx.order = 'lf'; assert.equal(G.fullName(p), 'Smith Anna');
  assert.equal(G.fullName({ first: '', last: '', patronymic: '' }), G.Ctx.noName);
});
