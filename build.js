// Builds dist/genealogy-editor.html: the whole app (CSS, JS, translations) in one self-contained file.
const fs = require('fs'), path = require('path');
const read = p => fs.readFileSync(path.join(__dirname, p), 'utf8');
let html = read('index.html');
html = html.replace(/<link rel="manifest"[^>]*>\n?/, '').replace(/<link rel="apple-touch-icon"[^>]*>\n?/, '').replace(/<link rel="icon"[^>]*>\n?/, '');
html = html.replace('<link rel="stylesheet" href="src/style.css">', () => '<style>\n' + read('src/style.css') + '\n</style>');
for (const f of ['logic', 'i18n', 'app']) {
  html = html.replace(`<script src="src/${f}.js"></script>`, () => '<script>\n' + read(`src/${f}.js`).replace(/<\/script>/gi, '<\\/script>') + '\n</script>');
}
html = html.replace('<meta name="theme-color"', '<meta name="claude:search" content="Family tree editor: add people, parents, partners and children on a chart, edit dates and places, delete links. It enforces genealogical rules (parent ages, marriage dates, no unions between close relatives, no cycles). Undo, search, JSON, GEDCOM, SVG and PNG export. Russian, English, Spanish. Works on phones.">\n<meta name="theme-color"');
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist/genealogy-editor.html'), html);
console.log('dist/genealogy-editor.html', Math.round(html.length / 1024) + ' KB');
