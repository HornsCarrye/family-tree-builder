# Family Tree Editor

A browser-based family tree editor that **enforces genealogical rules** while you build the tree.
No server, no accounts, no dependencies. Works on phones and offline.

**Languages:** Русский · English · Español &nbsp;|&nbsp; **Русская версия:** [README.ru.md](README.ru.md)

## Features

- Interactive chart with automatic layout by generation; pan, zoom, pinch-to-zoom on touch screens.
- Add, edit and delete people, parents, partners (marriage or partnership), children and siblings, including birth, adopted and foster relationships.
- Single parents, several unions per person, divorces, and people who are already in the tree can be linked instead of duplicated.
- **Hard rules** (always enforced): nobody can be their own ancestor; no unions between parent and child, grandparent and grandchild, or full and half siblings; one set of birth parents per person; no duplicate unions.
- **Date checks** (shown in the *Checks* tab and as dots on cards): death before birth, parents under 12 or 16, mothers over 55 or 60, children born after the mother died (or 9+ months after the father), unions before birth or after death, overlapping marriages, children born less than 8 months apart, possible duplicates.
- **Strict mode** rejects any change that would introduce a date error. Turn it off to enter uncertain data and fix it later.
- Partial and approximate dates: `1950`, `05.1950`, `12.05.1950`, `12/05/1950`, `1950-05-12`, `~1950`.
- Undo and redo, search, auto-save in the browser.
- Import and export: JSON (full fidelity), **GEDCOM 5.5.1**, SVG and PNG images.
- Phone-friendly: bottom sheet editor, large touch targets, installable as an app (PWA) and usable offline.
- Interface in Russian, English and Spanish, including all rule messages.

## Run it

The app is plain static files. Pick one:

```bash
# 1. Just open index.html in a browser (double-click). Everything works from file://
# 2. Or serve the folder locally
npm start            # runs "npx serve ." and prints a URL, open it on your phone too
```

### Publish on GitHub Pages

1. Create a repository and push this folder to the `main` branch.
2. In the repository open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Push again (or run the workflow manually). The workflow in `.github/workflows/pages.yml` runs the tests and deploys the site to `https://<user>.github.io/<repo>/`.
4. Open that address on your phone and use *Add to Home Screen* to install it.

### Single-file build

```bash
npm run build        # writes dist/genealogy-editor.html (CSS, JS and translations inlined)
```

## Tests

Node 20 or newer, no packages to install:

```bash
npm test
```

Tests cover date parsing, the hard and soft rules, layout, GEDCOM and JSON round trips, and check that every translation key exists in every language.

## Project layout

```
index.html              page shell
src/logic.js            data model, rules, layout, GEDCOM (no DOM, usable from Node)
src/i18n.js             translations (ru, en, es)
src/app.js              user interface
src/style.css           styles, light and dark themes, phone layout
sw.js, manifest.webmanifest, icons/    offline mode and installable app
build.js                single-file build
tests/                  node:test suites
```

## Data format

The JSON file is the editor's own format:

```jsonc
{
  "title": "My tree",
  "persons": { "p1": { "id": "p1", "first": "Anna", "last": "Smith", "patronymic": "", "maiden": "",
                       "gender": "f", "birth": "12.05.1950", "birthPlace": "", "deceased": false,
                       "death": "", "deathPlace": "", "occupation": "", "notes": "" } },
  "unions":  { "u1": { "id": "u1", "a": "p1", "b": "p2", "type": "marriage", "status": "active",
                       "start": "1975", "startPlace": "", "end": "", "notes": "" } },
  "links":   [ { "child": "p3", "union": "u1", "type": "bio" } ]
}
```

- `gender`: `m`, `f` or `u`. `unions[].b` may be `null` (other parent unknown). `unions[].type`: `marriage` or `partnership`. `status`: `active`, `divorced`, `widowed`.
- `links[].type`: `bio`, `adopted`, `foster`. A person can have at most one `bio` link.

## Adding a language

1. In `src/i18n.js` add the code to `LANGS` and copy the `en` block under the new code.
2. Translate the values and keep placeholders such as `{name}` unchanged.
3. If names are written surname first in that language, add it to the `Ctx.order` check in `setLang` (`src/app.js`).
4. Run `npm test`: it fails if a key is missing or a placeholder differs.

## Privacy

Your tree stays in your browser (`localStorage`). Nothing is uploaded. Use *File → Save as JSON* for backups. The only external request is the optional Google Fonts stylesheet; remove the three `fonts.*` lines in `index.html` to avoid it.

## Notes and limits

- Rules follow common genealogical practice and Russian family law for prohibited unions (direct-line relatives and full or half siblings). Other jurisdictions differ; cousins and uncle–niece unions are allowed.
- Photos, sources and citations are not supported yet.

## License

MIT, see [LICENSE](LICENSE).
