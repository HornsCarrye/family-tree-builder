const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { I18N, LANGS, makeT } = require('../src/i18n.js');

const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const placeholders = s => (s.match(/\{\w+\}/g) || []).sort().join(',');

test('every language has the same keys as Russian', () => {
  const base = Object.keys(I18N.ru);
  for (const lang of Object.keys(LANGS)) {
    assert.deepEqual(Object.keys(I18N[lang]).sort(), base.slice().sort(), lang);
  }
});

test('placeholders match across languages', () => {
  for (const key of Object.keys(I18N.ru)) for (const lang of Object.keys(LANGS)) {
    assert.equal(placeholders(I18N[lang][key]), placeholders(I18N.ru[key]), `${lang}:${key}`);
  }
});

test('no empty translations', () => {
  for (const lang of Object.keys(LANGS)) for (const [k, v] of Object.entries(I18N[lang])) assert.ok(v.trim(), `${lang}:${k}`);
});

test('every key used in the code exists', () => {
  const src = read('src/app.js') + read('index.html');
  const used = new Set();
  for (const m of src.matchAll(/\bt\('([\w.\-]+)'/g)) used.add(m[1]);
  for (const m of src.matchAll(/data-i18n(?:-\w+)?="([\w.\-]+)"/g)) used.add(m[1]);
  for (const k of used) if (!k.endsWith('.')) assert.ok(k in I18N.ru, 'missing key: ' + k);
});

test('dynamic keys exist (rule errors, validation issues, enums)', () => {
  const logic = read('src/logic.js');
  const keys = new Set();
  for (const m of logic.matchAll(/new RuleError\('(\w+)'/g)) keys.add('r.' + m[1]);
  for (const m of logic.matchAll(/add\('(?:error|warn|info)', '([\w-]+)'/g)) if (!m[1].endsWith('-')) keys.add('v.' + m[1]);
  for (const g of ['f', 'm', 'u']) keys.add('v.child-after-death-' + g);
  for (const e of ['format', 'year', 'month', 'day']) keys.add('d.' + e);
  for (const k of ['m', 'f', 'u']) keys.add('g.' + k);
  for (const k of ['bio', 'adopted', 'foster']) keys.add('rel.' + k);
  for (const k of ['error', 'warn', 'info']) keys.add('sev.' + k);
  for (const k of ['root', 'parent', 'partner', 'child', 'sibling']) keys.add('add.' + k);
  assert.ok(keys.size > 30);
  for (const k of keys) assert.ok(k in I18N.ru, 'missing key: ' + k);
});

test('t() substitutes parameters and falls back to English', () => {
  assert.equal(makeT('en')('add.for', { name: 'Ann' }), 'for: Ann');
  assert.equal(makeT('es')('add.for', { name: 'Ana' }), 'para: Ana');
  assert.equal(makeT('xx')('undo'), 'Undo');
});
