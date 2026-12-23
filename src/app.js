// AstroNotes app shell. Pure logic lives in typed modules under ./lib; this file wires the UI.
// It moves to TypeScript piece by piece in later milestones.
import { esc, unesc, store, uid, ago, loadScript } from './lib/util';
import { PL, EARTH, VALID, jsEngine, loadRustEngine, jdNow, jdDate, fmtDate } from './lib/engine';
import { INK, MUTE, ACC, ICE, niceTicks, plot } from './lib/chart';
import { createMarkdown, stripCode, tagsOf, linksOf } from './lib/markdown';
import { rank, searchNotes, parseQuery } from './lib/search';
import { createPalette, highlightIn } from './palette/palette';
import { fileNameFor, uniquePath } from './lib/vault-sync';
import { makeZip } from './lib/zip';
import { Index as SortIndex, suggest, addTags, INBOX } from './lib/autosort';
import { normFolder, folderOfPath, folderTree, allFolders, renameFolder, sortNotes, SORTS, dailyTitle, fillTemplate, DAILY, TEMPLATES, DAILY_DEFAULT, unlinkedMentions, linkFirstMention } from './lib/organize';

/* ---------- helpers ---------- */
// In the pane layout, a pane hidden behind another tab is taken out of the page, yet the app keeps
// updating it (the ISS feed every 5 s, the note list after a sync...). So look in the app's own
// sections too: updating one while it is hidden is harmless, and it shows the latest when brought back.
const detachedRoots = [];
const $ = s => document.querySelector(s) || findDetached(s), $$ = s => [...document.querySelectorAll(s)];
function findDetached(s) {
  for (const r of detachedRoots) {
    if (r.isConnected) continue;
    if (r.matches(s)) return r;
    const hit = r.querySelector(s); if (hit) return hit;
  }
  return null;
}
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let toastTimer;
function toast(msg, action, fn) {
  $('#toastmsg').textContent = msg;
  const b = $('#toastbtn');
  b.hidden = !action; b.textContent = action || ''; b.onclick = () => { $('#toast').hidden = true; fn && fn(); };
  $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, action ? 7000 : 3500);
}
/* ---------- orbit engine (JavaScript twin of the Rust crate) ---------- */
const rad = d => d * Math.PI / 180;
let engine = jsEngine;
const paths = PL.map(p => engine.orbit_path(p.i, 180));
// Use the Rust → WebAssembly engine when its build (pkg/) is present; the JS twin otherwise.
loadRustEngine().then(r => { if (r) engine = r; setEngineBadge(); if (r) refreshInfo(true); });
function setEngineBadge() {
  const b = $('#engine');
  b.classList.toggle('rust', engine.kind === 'rust');
  b.lastChild.textContent = engine.kind === 'rust' ? 'Engine: Rust, compiled to WebAssembly' : 'Engine: JavaScript (Rust build not found)';
}

const sim = { jd: jdNow(), speed: 30, dir: 1, playing: !reduced };

/* stars, drawn the same every time */
const STARS = (() => { let s = 7; const r = () => (s = (s * 16807) % 2147483647) / 2147483647; return Array.from({ length: 260 }, () => ({ x: r(), y: r(), a: 0.15 + r() * 0.55, z: r() < 0.1 ? 1.6 : 1 })); })();

class Orrery {
  constructor(cv, opt = {}) { this.cv = cv; this.mini = !!opt.mini; this.mode = opt.mode || 'compressed'; this.hits = []; }
  scale(R) {
    if (this.mode === 'inner') return r => R * r / 1.72;
    if (this.mode === 'outer') return r => R * r / 31;
    return r => R * Math.sqrt(r / 30.6);
  }
  draw(jd, sel) {
    const cv = this.cv, w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    const d = devicePixelRatio || 1;
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); }
    const c = cv.getContext('2d');
    c.setTransform(d, 0, 0, d, 0, 0);
    c.fillStyle = '#06080c'; c.fillRect(0, 0, w, h);
    for (const s of STARS) { c.fillStyle = `rgba(255,255,255,${s.a})`; c.fillRect(s.x * w, s.y * h, s.z, s.z); }
    const cx = w / 2, cy = h / 2 + (this.mini ? 0 : 14), R = Math.min(w, h) / 2 - (this.mini ? 16 : 40);
    const sc = this.scale(R), lim = R * 1.5;
    const proj = (x, y) => { const r = Math.hypot(x, y), a = Math.atan2(y, x), s = sc(r); return [cx + s * Math.cos(a), cy - s * Math.sin(a), s]; };
    // Sun
    const g = c.createRadialGradient(cx, cy, 0, cx, cy, this.mini ? 22 : 40);
    g.addColorStop(0, 'rgba(255,197,107,.55)'); g.addColorStop(1, 'rgba(255,197,107,0)');
    c.fillStyle = g; c.beginPath(); c.arc(cx, cy, this.mini ? 22 : 40, 0, 7); c.fill();
    c.fillStyle = '#ffc56b'; c.beginPath(); c.arc(cx, cy, this.mini ? 5 : 8, 0, 7); c.fill();
    // orbits
    c.lineWidth = 1;
    PL.forEach((p, i) => {
      if (sc(p.a) > lim) return;
      const pts = paths[i];
      c.strokeStyle = i === sel ? p.c + 'aa' : 'rgba(150,170,210,.2)';
      c.beginPath();
      for (let k = 0; k < pts.length; k += 2) { const [x, y] = proj(pts[k], pts[k + 1]); k ? c.lineTo(x, y) : c.moveTo(x, y); }
      c.stroke();
    });
    // planets
    const pos = engine.positions(jd), at = [];
    PL.forEach((p, i) => { at[i] = proj(pos[2 * i], pos[2 * i + 1]); });
    if (!this.mini && sel !== EARTH && at[sel][2] <= lim) {
      c.setLineDash([4, 5]); c.strokeStyle = 'rgba(124,200,255,.55)';
      c.beginPath(); c.moveTo(at[EARTH][0], at[EARTH][1]); c.lineTo(at[sel][0], at[sel][1]); c.stroke(); c.setLineDash([]);
    }
    this.hits = [];
    c.font = (this.mini ? 11 : 13) + 'px "IBM Plex Sans", sans-serif'; c.textBaseline = 'middle';
    PL.forEach((p, i) => {
      const [x, y, s] = at[i];
      if (s > lim) return;
      const r = this.mini ? p.r * 0.8 : p.r;
      if (p.n === 'Saturn') { c.strokeStyle = p.c + 'bb'; c.beginPath(); c.ellipse(x, y, r * 2.1, r * 0.7, -0.4, 0, 7); c.stroke(); }
      c.fillStyle = p.c; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      if (i === sel && !this.mini) { c.strokeStyle = INK; c.lineWidth = 1.5; c.beginPath(); c.arc(x, y, r + 6, 0, 7); c.stroke(); c.lineWidth = 1; }
      this.hits.push({ i, x, y });
      if (this.mini && i < 2) return;
      c.fillStyle = i === sel ? INK : MUTE;
      c.textAlign = x > w - 70 ? 'right' : 'left';
      c.fillText(p.n, x + (x > w - 70 ? -(r + 6) : r + 6), y - r - 6);
    });
  }
  hit(x, y) { let best = null, bd = 18; for (const h of this.hits) { const d = Math.hypot(h.x - x, h.y - y); if (d < bd) { bd = d; best = h.i; } } return best; }
}

/* ---------- tiny chart library ---------- */
const charts = new Map();
// Skip canvases that are briefly out of the page (a pane being dragged); they redraw when back.
const chartRO = new ResizeObserver(es => es.forEach(e => { const f = charts.get(e.target); f && e.target.isConnected && f(); }));
function chart(cv, fn) { charts.set(cv, fn); chartRO.observe(cv); fn(); }
function drawKepler(cv) {
  plot(cv, {
    xlog: 1, ylog: 1, xd: [0.25, 60], yd: [0.15, 400], padL: 52,
    xt: [0.3, 1, 3, 10, 30].map(v => ({ v, l: v + ' AU' })), yt: [0.2, 1, 10, 100].map(v => ({ v, l: v + ' yr' })),
    series: [{ type: 'line', pts: [[0.25, 0.125], [60, 464.8]], color: MUTE, dash: [5, 5], w: 1.25 }, { type: 'dots', pts: PL.map(p => [p.a, p.T]), color: ACC, labels: PL.map(p => p.n) }],
    yl: 'Orbital period vs distance (log–log)'
  });
}

/* ---------- markdown renderer (small, safe: escapes everything first) ---------- */
let notes = [];
const findNote = t => notes.find(n => n.title.toLowerCase() === t.trim().toLowerCase());
const { md } = createMarkdown({ noteExists: t => !!findNote(t), katex: () => window.katex });

/* ---------- notes data ---------- */
const KEY = 'astronotes.v1';
function samples() {
  const t = Date.now(), h = 36e5;
  const S = [
['Start here', `Welcome to **AstroNotes**, a notebook for astronomy that runs entirely in your browser. The model below is live: it shows where the planets are today.

{{orbit}}

## How notes work
- Link notes with double brackets: [[Kepler's laws]], [[Orbital elements]], [[Planets]].
- A link to a note that does not exist yet is orange. Click it to create the note: [[Moon phases]].
- Tag with a hash, like #howto. Tags appear in the sidebar.
- Put a tool on its own line to embed it: \`{{orbit}}\` or \`{{chart:kepler}}\`.
- Write math between dollar signs: $F = G\\frac{m_1 m_2}{r^2}$

## Your data
Notes are saved in this browser only. Use **Download backup** or **Copy JSON** in the sidebar, and **Import** to load a backup or Obsidian \`.md\` files.

- [x] Open AstroNotes
- [ ] Write your first note
- [ ] Deploy to GitHub Pages`],
["Kepler's laws", `Three rules Johannes Kepler found between 1609 and 1619 from Tycho Brahe's observations of Mars.

1. **Ellipses.** Each planet moves on an ellipse with the Sun at one focus.
2. **Equal areas.** The Sun–planet line sweeps equal areas in equal times, so planets move fastest at perihelion.
3. **Harmonic law.** The square of the period is proportional to the cube of the semi-major axis.

$$T^2 = a^3$$

with $T$ in years and $a$ in astronomical units (AU). On log–log axes every planet lands on one straight line of slope 1.5:

{{chart:kepler}}

Newton later showed all three follow from gravity: $T^2 = \\frac{4\\pi^2}{G(M+m)}a^3$

See also [[Orbital elements]] and [[Planets]]. #physics #orbits`],
['Orbital elements', `Six numbers pin down an orbit and where the body is on it.

| Symbol | Name | What it sets |
|---|---|---|
| $a$ | Semi-major axis | Size of the ellipse |
| $e$ | Eccentricity | Shape: 0 is a circle, near 1 is long and thin |
| $i$ | Inclination | Tilt against the reference plane |
| $\\Omega$ | Longitude of ascending node | Where the orbit crosses the plane going north |
| $\\omega$ | Argument of perihelion | Where the closest point sits |
| $M$ | Mean anomaly | Where the body is right now |

The orbit model solves **Kepler's equation** for every planet, every frame:

$$M = E - e\\sin E$$

\`\`\`js
// Newton's method: a few steps are plenty for planets
let E = M + e * Math.sin(M);
for (let k = 0; k < 8; k++) E -= (E - e*Math.sin(E) - M) / (1 - e*Math.cos(E));
\`\`\`

The same function exists in Rust in \`engine/src/lib.rs\`. Related: [[Kepler's laws]]. #orbits #math`],
['Planets', `Mean distance from the Sun and orbital period, rounded, from JPL's approximate orbital elements.

| Planet | a (AU) | Period (years) | Eccentricity |
|---|---|---|---|
| Mercury | 0.39 | 0.24 | 0.206 |
| Venus | 0.72 | 0.62 | 0.007 |
| Earth | 1.00 | 1.00 | 0.017 |
| Mars | 1.52 | 1.88 | 0.093 |
| Jupiter | 5.20 | 11.86 | 0.048 |
| Saturn | 9.54 | 29.46 | 0.054 |
| Uranus | 19.19 | 84.0 | 0.047 |
| Neptune | 30.07 | 164.8 | 0.009 |

Mars has the most eccentric orbit after Mercury, so its distance from Earth swings widely between close approaches. Open [Orbits](#orbits) and select Mars to see the next one. #solar-system`],
['ISS', `The International Space Station orbits about 400–420 km up and circles Earth roughly every 93 minutes, at about 27,600 km/h. Its orbit is tilted 51.6° to the equator, so the ground track never passes beyond 51.6° north or south.

Watch it in [Live data](#live). The data comes from the free, keyless \`wheretheiss.at\` API:

\`\`\`js
const res = await fetch('https://api.wheretheiss.at/v1/satellites/25544');
const iss = await res.json(); // latitude, longitude, altitude, velocity
\`\`\`

> Ideas: log every pass over my city; chart altitude over a month to spot reboosts.

#spaceflight #api`],
['Observing log template', `A template: Ctrl+P → “New note from template” makes a fresh copy with today's date filled in.

**Date:** {{date}}
**Place:**
**Sky:** clear / hazy / cloudy, Bortle class
**Equipment:**

## Seen
- [ ] Moon phase
- [ ] Planets up tonight
- [ ] One deep-sky object

## Notes
The Geminid meteor shower peaks around 13–14 December each year. Best after midnight; look anywhere in the sky. #observing`]
  ];
  return S.map(([title, body], k) => ({ id: uid(), title, body, updated: t - k * h * 5, sample: true }));
}
let returning = false;   // notes saved by an earlier visit (for the one-time 2.0 message)
{
  const saved = store.get(KEY, null);
  returning = !!saved;
  notes = saved && Array.isArray(saved.notes) ? saved.notes.filter(n => n && typeof n.title === 'string' && typeof n.body === 'string') : samples();
  notes.forEach(n => { const f = normFolder(n.folder); if (f) n.folder = f; else delete n.folder; });
}
function save() {
  const ok = store.set(KEY, { version: 1, notes });
  if (ok) scheduleSync();
  if (vault && !vaultApplying) vault.soon();         // and into the notes folder, if one is open
  aiSoon();                                          // and into AI search, if it is on
  $('#storagewarn').hidden = ok;
  if (!ok) toast('Not saved: browser storage is off here, so changes vanish when you close the tab. Use Download backup.');
  return ok;
}

let tombs = store.get('astronotes.tombs', {});
const saveTombs = () => store.set('astronotes.tombs', tombs);

/* ---------- notes UI ---------- */
const ui = store.get('astronotes.ui', {});
let sel = ui.sel && notes.some(n => n.id === ui.sel) ? ui.sel : (notes[0] || {}).id;
let editing = null, q = '', tagF = null, lastDeleted = null, minis = [], previewTimer = 0;
/* Organising (v2 milestone 9). Pins, empty folders, sort order and closed folders are kept on this
   device; a note's folder travels with it (Drive sync, the notes folder, backups, .zip). */
let pins = new Set(store.get('astronotes.pins', []));
let extraFolders = store.get('astronotes.folders', []).map(normFolder).filter(Boolean);
let sortBy = SORTS.some(x => x.key === store.get('astronotes.sort', '')) ? store.get('astronotes.sort', '') : 'recent';
let closedFolders = new Set(store.get('astronotes.closed', []));
const savePins = () => store.set('astronotes.pins', [...pins].filter(id => notes.some(n => n.id === id)));
const saveFolders = () => store.set('astronotes.folders', extraFolders);
const isTemplate = n => normFolder(n.folder).toLowerCase() === TEMPLATES.toLowerCase() || /\btemplate$/i.test(n.title.trim());
const templates = () => sortNotes(notes.filter(isTemplate), 'title');
const foldersNow = () => allFolders(notes, extraFolders);
/* Auto-sort (v2 milestone 10): new notes start in the Inbox; the app suggests a folder and tags, and
   files a note by itself when the match is clear (Undo in the message; can be turned off). */
let autoFile = store.get('astronotes.autofile', true) !== false;
let dismissed = new Set(store.get('astronotes.sugdismissed', []));
const sortIndex = new SortIndex();
const keptInInbox = new Set();   // notes whose automatic filing was undone: never refiled by themselves
const inInbox = n => normFolder(n.folder).toLowerCase() === INBOX.toLowerCase();
const suggestFor = n => suggest(sortIndex.update(notes), notes, n.id);

/* The note editor. Editing starts in a plain text box (#body), which always works; the CodeMirror
   editor with live preview (src/editor) replaces it as soon as its code has loaded. If that code
   can't be fetched (offline, blocked), the text box simply stays. */
let bodyEd = null;                                        // the CodeMirror editor, while one is open
let editorMod = null;
const loadEditor = () => editorMod ??= import('./editor/index').catch(err => { editorMod = null; throw err; });
const bodyText = () => bodyEd ? bodyEd.getValue() : ($('#body') ? $('#body').value : '');
const allTags = () => [...new Set(notes.flatMap(n => tagsOf(n.body)))].sort();
let showPreview = store.get('astronotes.preview', false);  // side-by-side rendered preview, off by default

function visible() {
  const ql = q.toLowerCase();
  return sortNotes(notes.filter(n => (!ql || (n.title + '\n' + n.body).toLowerCase().includes(ql)) && (!tagF || tagsOf(n.body).includes(tagF))), sortBy);
}
const preview = n => stripCode(n.body).replace(/[#*>`\[\]{}$|-]/g, ' ').replace(/\s+/g, ' ').slice(0, 70);
function noteItem(n, showFolder) {
  const f = showFolder && n.folder ? `${n.folder} · ` : '';
  return `<li><button data-id="${esc(n.id)}" aria-current="${n.id === sel}"><b>${pins.has(n.id) ? '<span class="pin" aria-label="Pinned"></span>' : ''}${esc(n.title)}</b><small>${esc(f + ago(n.updated))} · ${esc(preview(n))}</small></button></li>`;
}
function folderItem(node) {
  const open = !closedFolders.has(node.path.toLowerCase());
  const inner = node.folders.map(folderItem).join('') + node.notes.map(n => noteItem(n, false)).join('');
  const inbox = node.path.toLowerCase() === INBOX.toLowerCase();
  return `<li class="folder${inbox ? ' inbox' : ''}"><div class="frow"><button class="fold" data-folder="${esc(node.path)}" aria-expanded="${open}" title="${esc(node.path)}"><span class="caret" aria-hidden="true"></span><span class="fname">${esc(node.name)}</span><span class="fcount">${node.count}</span></button>${inbox && node.count ? `<button class="btn sm sortinbox" data-act="sortinbox" title="File the Inbox notes that clearly match a folder">Sort</button>` : ''}</div>${open && inner ? `<ul>${inner}</ul>` : ''}</li>`;
}
/** The list: a flat, filtered list while searching or filtering by tag; otherwise Pinned, then folders, then the rest. */
function listHTML() {
  if (q || tagF) { const v = visible(); return v.length ? v.map(n => noteItem(n, true)).join('') : `<li class="hint" style="padding:8px 12px">No notes match.</li>`; }
  if (!notes.length && !extraFolders.length) return `<li class="hint" style="padding:8px 12px">No notes yet.</li>`;
  const pinned = sortNotes(notes.filter(n => pins.has(n.id)), sortBy), t = folderTree(notes, extraFolders, sortBy);
  t.folders.sort((a, b) => (b.path.toLowerCase() === INBOX.toLowerCase()) - (a.path.toLowerCase() === INBOX.toLowerCase()));   // Inbox first
  return (pinned.length ? `<li class="group" aria-hidden="true">Pinned</li>${pinned.map(n => noteItem(n, true)).join('')}<li class="group" aria-hidden="true">All notes</li>` : '')
    + t.folders.map(folderItem).join('') + t.notes.map(n => noteItem(n, false)).join('');
}
function renderSide() {
  const counts = {};
  notes.forEach(n => tagsOf(n.body).forEach(t => counts[t] = (counts[t] || 0) + 1));
  const tags = Object.keys(counts).sort();
  $('#tags').innerHTML = tags.length ? `<button class="chip" data-tag="" aria-pressed="${!tagF}">All</button>` + tags.map(t => `<button class="chip" data-tag="${esc(t)}" aria-pressed="${tagF === t}">#${esc(t)} ${counts[t]}</button>`).join('') : '';
  $('#list').innerHTML = listHTML();
  $('#sort').value = sortBy;
  $('#samplehint').hidden = !notes.some(n => n.sample);
  if (graphView) graphView.refresh();        // notes or the open note changed: update the graph
}
function select(id) {
  if (editing && id !== sel) leaveEdit();   // switching notes keeps the edit (saved), as in Obsidian
  sel = id; editing = null; store.set('astronotes.ui', { sel });
  renderSide(); renderPane();
}
function renderPane() {
  minis = [];
  if (bodyEd) { bodyEd.destroy(); bodyEd = null; }
  const n = notes.find(x => x.id === sel), pane = $('#pane');
  if (editing) return renderEditor(pane);
  if (!n) { pane.innerHTML = `<div class="empty"><h2 style="color:var(--ink)">No note selected</h2><p>Pick a note on the left or start a new one.</p><button class="btn primary" data-act="new" aria-keyshortcuts="N">New note <kbd aria-hidden="true">N</kbd></button></div>`; return; }
  const out = linksOf(n.body).length, back = notes.filter(x => x.id !== n.id && linksOf(x.body).includes(n.title.toLowerCase()));
  const mentions = unlinkedMentions(notes, n), pinned = pins.has(n.id), here = n.folder || '';
  const folderOpts = [`<option value="">No folder</option>`, ...foldersNow().map(f => `<option value="${esc(f)}"${f.toLowerCase() === here.toLowerCase() ? ' selected' : ''}>${esc(f.replace(/\//g, ' / '))}</option>`), `<option value=":new">New folder…</option>`].join('');
  pane.innerHTML = `<article class="note">
    <div class="note-head"><h1>${esc(n.title)}</h1><button class="btn alt" data-act="edit" aria-keyshortcuts="E">Edit <kbd aria-hidden="true">E</kbd></button><button class="btn ghost" data-act="pin" aria-pressed="${pinned}" aria-keyshortcuts="P">${pinned ? 'Unpin' : 'Pin'} <kbd aria-hidden="true">P</kbd></button><button class="btn ghost danger" data-act="del">Delete</button></div>
    <div class="meta"><label class="movesel" title="Move to a folder"><span class="sr">Folder</span><select data-act="move">${folderOpts}</select></label> · Edited ${esc(ago(n.updated))} · ${out} link${out === 1 ? '' : 's'} out · ${back.length} backlink${back.length === 1 ? '' : 's'}</div>
    ${suggestHTML(n)}
    ${isTemplate(n) ? `<p class="notice tpl">This is a template. <button class="btn sm" data-act="usetpl">New note from it</button></p>` : ''}
    <div class="md">${md(n.body)}</div>
    <section class="backlinks"><h2>Linked from</h2>${back.length ? `<ul>${back.map(b => `<li><a href="#" class="wl" data-note="${esc(b.title)}">${esc(b.title)}</a></li>`).join('')}</ul>` : '<p class="hint">No other note links here yet.</p>'}</section>
    ${relatedHTML(n)}
    ${mentions.length ? `<section class="backlinks mentions"><h2>Mentioned in, not linked</h2><ul>${mentions.map(m => `<li><a href="#" class="wl" data-note="${esc(m.note.title)}">${esc(m.note.title)}</a> <button class="btn sm" data-act="linkmention" data-id="${esc(m.note.id)}" title="Turn the first mention into a link">Link</button><small>${esc(m.snippet)}</small></li>`).join('')}</ul></section>` : ''}
  </article>`;
  mountEmbeds(pane);
}
function mountEmbeds(root) {
  root.querySelectorAll('figure.embed').forEach(f => {
    const cv = f.querySelector('canvas'), cap = f.querySelector('figcaption');
    if (f.dataset.kind === 'orbit') {
      minis.push(new Orrery(cv, { mini: true })); miniAt = -1e9;
      cap.innerHTML = `<span>Where the planets are today</span><a href="#orbits">Open full model</a>`;
    } else {
      cv.style.height = '280px'; cv.style.background = 'var(--panel)';
      chart(cv, () => drawKepler(cv));
      cap.innerHTML = `<span>Dots: the eight planets. Dashed line: T = a<sup>1.5</sup>.</span>`;
    }
  });
}
function renderEditor(pane) {
  const n = notes.find(x => x.id === sel);
  const draft = editing.draft || { title: n.title, body: n.body };
  pane.innerHTML = `<div class="note" style="max-width:none">
    <div class="note-head"><input class="title-in" id="title" value="${esc(draft.title)}" aria-label="Title" style="flex:1 1 300px"><button class="btn primary" data-act="save" aria-keyshortcuts="Control+S">Save <kbd aria-hidden="true">Ctrl S</kbd></button><button class="btn" data-act="cancel">Cancel</button><button class="btn" data-act="preview" aria-pressed="${showPreview}" title="Show the rendered note beside the editor">Preview</button></div>
    <p class="hint" style="margin-top:8px">Ctrl+S saves · Esc cancels · Ctrl+B bold · Ctrl+I italic · Ctrl+K link · type [[ to link a note, # for a tag · $math$ · {{orbit}} · {{chart:kepler}}</p>
    <div class="editor${showPreview ? ' with-preview' : ''}"><div class="bodyhost"><textarea id="body" spellcheck="true" aria-label="Note text in Markdown">${esc(draft.body)}</textarea></div><div class="preview md" id="preview" aria-label="Preview"${showPreview ? '' : ' hidden'}></div></div>
  </div>`;
  const remember = () => { editing.draft = { title: $('#title').value, body: bodyText() }; store.set('astronotes.draft', { id: sel, ...editing.draft }); };
  const upd = () => {
    if (!editing || !$('#title')) return;            // editor already closed (saved or cancelled)
    remember();
    if (showPreview) renderPreview();
  };
  const changed = () => { clearTimeout(previewTimer); previewTimer = setTimeout(upd, 150); };
  clearTimeout(previewTimer);
  $('#body').addEventListener('input', changed);
  $('#title').addEventListener('input', remember);
  $('#title').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); (bodyEd || $('#body')).focus(); } });
  if (showPreview) renderPreview(draft.body);
  $('#body').focus();
  // Swap in the CodeMirror editor, keeping whatever was typed and where the cursor was.
  loadEditor().then(m => {
    const ta = $('#body'), host = pane.querySelector('.bodyhost');
    if (!editing || !ta || ta.tagName !== 'TEXTAREA' || !host || !host.isConnected) return;
    const focused = document.activeElement === ta, doc = ta.value, selection = { anchor: ta.selectionStart, head: ta.selectionEnd };
    ta.remove();
    bodyEd = m.createNoteEditor(host, {
      doc, selection, onChange: changed,
      noteTitles: () => notes.filter(n => n.id !== sel).map(n => n.title).sort((a, b) => a.localeCompare(b)),
      tags: allTags,
      noteExists: t => !!findNote(t),
    });
    if (focused) bodyEd.focus();
  }).catch(() => { /* keep the plain text box */ });
}
function renderPreview(body = bodyText()) {
  const p = $('#preview'); if (!p) return;
  minis = []; p.innerHTML = md(body); mountEmbeds(p);
}
function togglePreview(btn) {
  showPreview = !showPreview; store.set('astronotes.preview', showPreview);
  btn.setAttribute('aria-pressed', String(showPreview));
  $('#pane .editor').classList.toggle('with-preview', showPreview);
  $('#preview').hidden = !showPreview;
  if (showPreview) renderPreview();
}
function uniqueTitle(t, skipId) { let name = t.trim() || 'Untitled note', k = 2; while (notes.some(n => n.id !== skipId && n.title.toLowerCase() === name.toLowerCase())) name = `${t.trim() || 'Untitled note'} (${k++})`; return name; }
function saveEdit() {
  if (!editing) return;
  let n = notes.find(x => x.id === sel);
  if (!n) { n = { id: sel, title: '', body: '', updated: 0 }; notes.push(n); }   // deleted on another device while being edited
  const title = uniqueTitle($('#title').value, n.id), body = bodyText(), old = n.title;
  let relinked = 0;
  if (old.toLowerCase() !== title.toLowerCase()) {
    const re = new RegExp('\\[\\[' + old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\|[^\\]]+)?\\]\\]', 'gi');
    notes.forEach(o => { if (o.id !== n.id && re.test(o.body)) { o.body = o.body.replace(re, (m, a) => `[[${title}${a || ''}]]`); relinked++; } });
  }
  Object.assign(n, { title, body, updated: Date.now() }); delete n.sample;
  clearTimeout(previewTimer); editing = null; store.del('astronotes.draft'); const ok = save(); renderSide(); renderPane();
  if (ok) toast(relinked ? `Saved. Updated links in ${relinked} other note${relinked > 1 ? 's' : ''}.` : 'Saved.');
  if (ok && autoFile && inInbox(n) && !dismissed.has(n.id) && !keptInInbox.has(n.id)) {
    const s = suggestFor(n);
    if (s.sure && s.folder) {
      moveNote(n.id, s.folder, true);
      toast(`Saved and filed in ${s.folder.replace(/\//g, ' / ')}.`, 'Undo', () => { keptInInbox.add(n.id); moveNote(n.id, INBOX, true); });
    }
  }
}
/** Leave the editor without losing work: save if anything changed; drop a new note left empty. */
function leaveEdit() {
  const n = notes.find(x => x.id === sel);
  const title = $('#title') ? $('#title').value : n?.title, body = bodyText();
  if (!n || (editing.fresh && !body.trim())) return cancelEdit();
  if (title.trim() !== n.title || body !== n.body) saveEdit(); else cancelEdit();
}
function cancelEdit() {
  const n = notes.find(x => x.id === sel);
  if (n && editing.fresh && !n.body.trim()) { tombs[n.id] = Date.now(); saveTombs(); notes = notes.filter(x => x !== n); sel = (visible()[0] || {}).id; save(); }
  clearTimeout(previewTimer); editing = null; store.del('astronotes.draft'); renderSide(); renderPane();
}
function newNote(title = '') {
  const n = { id: uid(), title: uniqueTitle(title || 'Untitled note'), body: '', updated: Date.now(), folder: INBOX };
  notes.push(n); save(); q = ''; $('#q').value = ''; tagF = null;
  closedFolders.delete(INBOX.toLowerCase());
  sel = n.id; editing = { fresh: true }; renderSide(); renderPane();
  if (!title) $('#title').select();
}
/* ---------- AI search on the device (v2 milestone 11) ---------- */
// Off until asked for: turning it on downloads a small language model once (from Hugging Face; the
// engine comes from this site). Notes are read on the device; nothing typed is sent anywhere.
let ai = null, aiStatus = null, aiTimer = 0;
const aiOn = () => store.get('astronotes.ai', 'off') === 'on';
function aiSoon() { if (!ai) return; clearTimeout(aiTimer); aiTimer = setTimeout(() => ai && ai.sync(notes), 1200); }
async function startAi() {
  if (ai) return;
  aiStatus = { state: 'loading', loaded: 0, total: 0, done: 0, todo: 0 }; renderAiBox();
  try {
    const { AiSearch } = await import('./ai/ai');
    ai = new AiSearch(st => { const was = aiStatus?.state; aiStatus = st; renderAiBox(); if (st.state === 'ready' && was !== 'ready' && !editing) renderPane(); },
      new URL('./', location.href).href);
    ai.sync(notes);
  } catch (e) { aiStatus = { state: 'error', error: 'AI search could not load: ' + (e?.message || e) }; renderAiBox(); }
}
function enableAi() {
  if (!confirm('Turn on AI search?\n\nIt finds notes by meaning (search “red planet”, get Mars). It downloads a small language model (about 23 MB, from Hugging Face) and its engine (about 26 MB, from this site) once; after that it works offline.\n\nYour notes are read on this device and never sent anywhere.')) return;
  store.set('astronotes.ai', 'on'); startAi(); toast('AI search is getting ready. The first time takes a minute or two.');
}
function disableAi(forget = false) {
  store.set('astronotes.ai', 'off'); ai?.stop(); ai = null; aiStatus = null; renderAiBox(); if (!editing) renderPane();
  if (forget) import('./ai/ai').then(m => m.forgetAi()).then(() => toast('AI search is off, and the model and its data are removed from this browser.'));
  else toast('AI search is off. The model stays downloaded, so turning it back on is quick.');
}
function renderAiBox() {
  const box = $('#aibox'); if (!box) return;
  const st = aiStatus, mb = x => (x / 1048576).toFixed(0);
  let title, detail, btns;
  const off = `<button class="btn sm ghost" data-ai="off">Turn off</button>`;
  if (!st) { title = 'AI search: off'; detail = 'Find notes by meaning, not only by their words. Runs on this device; downloads a small model once.'; btns = `<button class="btn sm" data-ai="on">Turn on…</button>`; }
  else if (st.state === 'error') { title = 'AI search: could not start'; detail = esc(st.error || 'Unknown error.'); btns = `<button class="btn sm" data-ai="retry">Try again</button>${off}`; }
  else if (st.state === 'loading') { title = 'AI search: getting ready'; detail = st.total ? `Downloading the model: ${mb(st.loaded)} of ${mb(st.total)} MB…` : 'Starting…'; btns = off; }
  else if (st.state === 'indexing' && st.todo) { title = 'AI search: reading your notes'; detail = `${st.done} of ${st.todo} passages…`; btns = off; }
  else { title = 'AI search: on'; detail = `${ai?.count ?? 0} notes understood. Ctrl+Shift+F also searches by meaning.`; btns = `${off}<button class="btn sm ghost" data-ai="forget">Turn off and remove</button>`; }
  box.innerHTML = `<div class="st ${st?.state === 'ready' ? 'ok' : st?.state === 'error' ? 'warn' : st ? 'busy' : ''}"><i aria-hidden="true"></i><b>${title}</b></div><small>${detail}</small><div class="acts">${btns}</div>`;
}
$('#aibox')?.addEventListener('click', e => {
  const b = e.target.closest('[data-ai]'); if (!b) return;
  ({ on: enableAi, off: () => disableAi(false), forget: () => disableAi(true), retry: () => { ai?.stop(); ai = null; startAi(); } })[b.dataset.ai]?.();
});
/** "By meaning" results for the search palette, below the word matches. */
async function meaningResults(q, shown) {
  const words = parseQuery(q).terms;
  if (!ai) return aiOn() || shown.length ? [] : [{ group: 'AI search', label: 'Turn on AI search to find notes by meaning…', hint: 'on this device', run: enableAi }];
  if (aiStatus?.state === 'error') return [];
  if (aiStatus?.state !== 'ready') return [{ group: 'By meaning', label: 'AI search is still getting ready…', hint: aiStatus?.todo ? `${aiStatus.done}/${aiStatus.todo}` : '', run: () => {} }];
  const hits = searchNotes(notes.map(x => ({ ...x, tags: tagsOf(x.body) })), q);
  const keyword = new Map(hits.map(h => [h.id, Math.min(1, h.count / 3)])), already = new Set(hits.map(h => h.id));
  const found = await ai.search(q, keyword);
  return found.filter(h => !already.has(h.id)).slice(0, 8).map(h => {
    const n = notes.find(x => x.id === h.id); if (!n) return null;
    const body = h.passage.slice(h.passage.indexOf('\n') + 1).replace(/\s+/g, ' ').trim();
    return { group: 'By meaning', label: n.title, hint: 'related', snippets: body ? [{ text: body.slice(0, 140), ranges: [], lead: false, tail: body.length > 140 }] : [], run: () => openNote(n.id, words) };
  }).filter(Boolean);
}
function relatedHTML(n) {
  if (!ai || aiStatus?.state !== 'ready') return '';
  const linked = new Set([...linksOf(n.body), ...notes.filter(x => linksOf(x.body).includes(n.title.toLowerCase())).map(x => x.title.toLowerCase())]);
  const rel = ai.related(n.id).map(r => notes.find(x => x.id === r.id)).filter(x => x && !linked.has(x.title.toLowerCase())).slice(0, 5);
  return rel.length ? `<section class="backlinks related"><h2>Related by meaning</h2><ul>${rel.map(x => `<li><a href="#" class="wl" data-note="${esc(x.title)}">${esc(x.title)}</a></li>`).join('')}</ul></section>` : '';
}
/* ---------- organising: folders, pins, daily notes, templates ---------- */
function setSort(k) { sortBy = k; store.set('astronotes.sort', k); renderSide(); }
function togglePin(id = sel) {
  if (!notes.some(n => n.id === id)) return;
  pins.has(id) ? pins.delete(id) : pins.add(id); savePins(); renderSide(); if (!editing) renderPane();
  toast(pins.has(id) ? 'Pinned to the top of the list.' : 'Unpinned.');
}
function moveNote(id, folder, quiet = false) {
  const n = notes.find(x => x.id === id); if (!n) return;
  const f = normFolder(folder);
  if (f.toLowerCase() === normFolder(n.folder).toLowerCase()) return;
  if (f) n.folder = f; else delete n.folder;
  n.updated = Date.now(); delete n.sample;                 // a move travels through sync like an edit
  closedFolders.delete(f.toLowerCase()); store.set('astronotes.closed', [...closedFolders]);
  save(); renderSide(); if (!editing) renderPane();
  if (!quiet) toast(f ? `Moved to ${f.replace(/\//g, ' / ')}.` : 'Moved out of its folder.');
}
/** Files every Inbox note whose folder is a clear match; the rest stay for a person to decide. */
function sortInbox() {
  const box = notes.filter(inInbox), moves = [];
  for (const n of box) { const s = suggestFor(n); if (s.sure && s.folder) moves.push([n.id, s.folder]); }
  if (!box.length) return toast('The Inbox is empty.');
  if (!moves.length) return toast(`No clear match for the ${box.length} note${box.length === 1 ? '' : 's'} in the Inbox yet. Open one to see suggestions.`);
  moves.forEach(([id, f]) => moveNote(id, f, true));
  toast(`Filed ${moves.length} of ${box.length} Inbox note${box.length === 1 ? '' : 's'}.`, 'Undo', () => moves.forEach(([id]) => moveNote(id, INBOX, true)));
}
function setAutoFile(on) { autoFile = on; store.set('astronotes.autofile', on); if (!editing) renderPane(); toast(on ? 'New notes are filed automatically when the match is clear.' : 'Automatic filing is off; suggestions still show.'); }
/** The suggestion card under an Inbox note's title (and tag ideas under any note). */
function suggestHTML(n) {
  if (dismissed.has(n.id) || isTemplate(n)) return '';
  const s = suggestFor(n), box = inInbox(n);
  if (!box && !s.tags.length) return '';
  const fname = f => esc(f.replace(/\//g, ' / '));
  const why = [s.because.length ? `similar to ${s.because.map(t => `“${esc(t)}”`).join(' and ')}` : '', s.linked.length ? `linked with ${s.linked.map(t => `“${esc(t)}”`).join(', ')}` : ''].filter(Boolean).join('; ');
  const folderRow = !box ? '' : s.folder
    ? `<div class="sugrow"><span class="suglabel">Folder</span><button class="btn sm primary" data-act="sugmove" data-folder="${esc(s.folder)}">Move to ${fname(s.folder)}</button>${s.others.map(o => `<button class="btn sm" data-act="sugmove" data-folder="${esc(o.folder)}">${fname(o.folder)}</button>`).join('')}${why ? `<small>Because it is ${why}.</small>` : ''}</div>`
    : `<div class="sugrow"><span class="suglabel">Folder</span><small>${foldersNow().some(f => f.toLowerCase() !== INBOX.toLowerCase()) ? 'No clear match yet. Keep writing, or choose one from the folder menu above.' : 'Make a folder or two (folder menu above) and new notes will be matched to them.'}</small></div>`;
  const tagRow = s.tags.length ? `<div class="sugrow"><span class="suglabel">Tags</span>${s.tags.map(t => `<button class="chip" data-act="sugtag" data-tag="${esc(t)}">+ #${esc(t)}</button>`).join('')}</div>` : '';
  return `<section class="suggest" aria-label="Suggestions">${folderRow}${tagRow}
    <div class="sugfoot">${box ? `<label><input type="checkbox" data-act="autofile"${autoFile ? ' checked' : ''}> File new notes by themselves when the match is clear</label>` : ''}<button class="btn sm ghost" data-act="sugdismiss">Hide for this note</button></div></section>`;
}
function askFolderName(msg, value = '') {
  const r = prompt(msg, value);
  if (r === null) return null;
  const f = normFolder(r);
  if (!f) { toast('That folder name is empty or not allowed.'); return null; }
  return f;
}
function newFolder(moveId) {
  const f = askFolderName('Name of the new folder (use / for a folder inside another):');
  if (!f) { if (moveId) renderPane(); return; }
  if (!foldersNow().some(x => x.toLowerCase() === f.toLowerCase())) { extraFolders.push(f); saveFolders(); }
  if (moveId) moveNote(moveId, f); else { renderSide(); toast(`Folder “${f}” made. Move notes into it from a note's folder menu.`); }
}
function renameFolderAction(from) {
  const to = askFolderName(`Rename the folder “${from}” to:`, from);
  if (!to || to === from) return;
  let moved = 0;
  notes.forEach(n => { const f = renameFolder(n.folder || '', from, to); if (f !== (n.folder || '')) { if (f) n.folder = f; else delete n.folder; n.updated = Date.now(); moved++; } });
  extraFolders = extraFolders.map(f => renameFolder(f, from, to)); saveFolders();
  save(); renderSide(); if (!editing) renderPane();
  toast(`Renamed to “${to}”${moved ? `, ${moved} note${moved === 1 ? '' : 's'} moved` : ''}.`);
}
function deleteFolderAction(path) {
  const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const inside = notes.filter(n => { const f = (n.folder || '').toLowerCase(), p = path.toLowerCase(); return f === p || f.startsWith(p + '/'); });
  if (inside.length && !confirm(`Delete the folder “${path}”? Its ${inside.length} note${inside.length === 1 ? '' : 's'} move${inside.length === 1 ? 's' : ''} ${parent ? `to “${parent}”` : 'out of it'}; no note is deleted.`)) return;
  inside.forEach(n => { const f = renameFolder(n.folder, path, parent); if (f) n.folder = f; else delete n.folder; n.updated = Date.now(); });
  extraFolders = extraFolders.filter(f => f.toLowerCase() !== path.toLowerCase() && !f.toLowerCase().startsWith(path.toLowerCase() + '/')); saveFolders();
  save(); renderSide(); if (!editing) renderPane();
  toast(`Folder “${path}” removed.`);
}
/** Today's daily note (titled 2026-12-17, in the Daily folder), made from the "Daily" template if there is one. */
function openDaily() {
  const now = new Date(), title = dailyTitle(now), have = findNote(title);
  goView('notes');
  if (have) { select(have.id); return; }
  const tpl = templates().find(t => /^daily/i.test(t.title));
  const n = { id: uid(), title, body: fillTemplate(tpl ? tpl.body : DAILY_DEFAULT, { title, now }), updated: Date.now(), folder: DAILY };
  notes.push(n); save(); q = ''; $('#q').value = ''; tagF = null;
  sel = n.id; editing = {}; renderSide(); renderPane();
}
function newFromTemplate(t) {
  const now = new Date(), base = t.title.replace(/\s*template$/i, '').trim() || 'Untitled note';
  const title = uniqueTitle(`${base} ${dailyTitle(now)}`);
  const folder = normFolder(t.folder).toLowerCase() === TEMPLATES.toLowerCase() ? '' : normFolder(t.folder);
  const n = { id: uid(), title, body: fillTemplate(t.body, { title, now }), updated: Date.now(), ...(folder ? { folder } : {}) };
  goView('notes'); notes.push(n); save(); q = ''; $('#q').value = ''; tagF = null;
  sel = n.id; editing = {}; renderSide(); renderPane();
  toast(`New note from “${t.title}”.`);
}
function linkMention(fromId) {
  const target = notes.find(x => x.id === sel), from = notes.find(x => x.id === fromId);
  if (!target || !from) return;
  const body = linkFirstMention(from.body, target.title);
  if (body === from.body) return;
  from.body = body; from.updated = Date.now(); delete from.sample;
  save(); renderSide(); renderPane();
  toast(`Linked from “${from.title}”.`);
}
function openTitle(t) {
  const n = findNote(t);
  if (n) select(n.id); else { newNote(t); toast(`Created “${t}”. Write it, then Save.`); }
}
let delArmed = 0;
function delNote(btn) {
  if (Date.now() - delArmed > 3000) { delArmed = Date.now(); btn.textContent = 'Confirm delete'; setTimeout(() => { if (btn.isConnected) btn.textContent = 'Delete'; }, 3000); return; }
  const k = notes.findIndex(x => x.id === sel); if (k < 0) return;
  lastDeleted = { note: notes[k], index: k };
  tombs[notes[k].id] = Date.now(); saveTombs();
  notes.splice(k, 1); save(); sel = (visible()[0] || {}).id; renderSide(); renderPane();
  toast(`Deleted “${lastDeleted.note.title}”.`, 'Undo', () => { const n = lastDeleted.note; delete tombs[n.id]; saveTombs(); n.updated = Date.now(); notes.splice(lastDeleted.index, 0, n); save(); select(n.id); });
}

$('#list').addEventListener('click', e => {
  if (e.target.closest('[data-act=sortinbox]')) return sortInbox();
  const f = e.target.closest('button[data-folder]');
  if (f) { const k = f.dataset.folder.toLowerCase(); closedFolders.has(k) ? closedFolders.delete(k) : closedFolders.add(k); store.set('astronotes.closed', [...closedFolders]); renderSide(); $(`#list button[data-folder="${CSS.escape(f.dataset.folder)}"]`)?.focus(); return; }
  const b = e.target.closest('button[data-id]'); if (b) select(b.dataset.id);
});
$('#sort').addEventListener('change', e => setSort(e.target.value));
$('#today').addEventListener('click', openDaily);
$('#newfolder').addEventListener('click', () => newFolder());
$('#tags').addEventListener('click', e => { const b = e.target.closest('[data-tag]'); if (!b) return; tagF = b.dataset.tag || null; renderSide(); });
$('#q').addEventListener('input', e => { q = e.target.value; renderSide(); });
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { const f = visible()[0]; if (f) select(f.id); } });
$('#new').addEventListener('click', () => newNote());
$('#pane').addEventListener('click', e => {
  const a = e.target.closest('a.wl, a.tag, [data-act]'); if (!a) return;
  if (a.matches('a.wl')) { e.preventDefault(); if (editing) return; openTitle(unesc(a.dataset.note)); }
  else if (a.matches('a.tag')) { e.preventDefault(); tagF = a.dataset.tag; renderSide(); }
  else if (a.dataset.act !== 'move') ({ edit: () => { editing = {}; renderPane(); }, save: saveEdit, cancel: cancelEdit, new: () => newNote(), del: () => delNote(a), preview: () => togglePreview(a),
    pin: () => togglePin(), usetpl: () => { const t = notes.find(x => x.id === sel); if (t) newFromTemplate(t); }, linkmention: () => linkMention(a.dataset.id),
    sugmove: () => moveNote(sel, a.dataset.folder),
    sugtag: () => { const n = notes.find(x => x.id === sel); if (!n) return; n.body = addTags(n.body, [a.dataset.tag]); n.updated = Date.now(); delete n.sample; save(); renderSide(); renderPane(); toast(`Added #${a.dataset.tag}.`); },
    sugdismiss: () => { dismissed.add(sel); store.set('astronotes.sugdismissed', [...dismissed].slice(-500)); renderPane(); },
    autofile: () => {} })[a.dataset.act]?.();
});
$('#pane').addEventListener('change', e => {
  if (e.target.matches('input[data-act=autofile]')) return setAutoFile(e.target.checked);
  const s = e.target.closest('select[data-act=move]'); if (!s) return;
  if (s.value === ':new') newFolder(sel); else moveNote(sel, s.value);
});
$('#pane').addEventListener('change', e => {
  const cb = e.target.closest('input[data-line]'); if (!cb || editing) return;
  const n = notes.find(x => x.id === sel), L = n.body.split('\n'), i = +cb.dataset.line;
  L[i] = L[i].replace(/\[( |x|X)\]/, cb.checked ? '[x]' : '[ ]');
  n.body = L.join('\n'); n.updated = Date.now(); save(); renderSide();
});
document.addEventListener('keydown', e => {
  if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEdit(); }
  else if (editing && e.key === 'Escape' && !e.defaultPrevented) cancelEdit();   // Esc that closed a suggestion list doesn't also cancel
  else if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName) && !document.activeElement.isContentEditable && (dock || shown.has('notes'))) { e.preventDefault(); if (dock) dock.openPane('files'); $('#q').focus(); }
  // Single-key shortcuts, shown as chips on their buttons: N new note, E edit the open note.
  else if (!editing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.activeElement.isContentEditable && !document.querySelector('dialog[open]')) {
    const k = e.key.toLowerCase();
    if (k === 'n') { e.preventDefault(); newNote(); }
    else if (k === 'd') { e.preventDefault(); openDaily(); }
    else if (k === 'p' && sel && notes.some(x => x.id === sel)) { e.preventDefault(); togglePin(); }
    else if (k === 'e' && sel && notes.some(x => x.id === sel)) { e.preventDefault(); if (dock) dock.openPane('note'); else goView('notes'); editing = {}; renderPane(); }
  }
});

// Another tab saved: reload the notes so this tab never writes back a stale copy.
addEventListener('storage', e => {
  if (e.key !== KEY || !e.newValue) return;
  try { tombs = store.get('astronotes.tombs', {}); const d = JSON.parse(e.newValue); if (Array.isArray(d.notes)) { notes = d.notes; if (!notes.some(n => n.id === sel)) { sel = (notes[0] || {}).id; editing = null; } renderSide(); if (!editing) renderPane(); } } catch (err) {}
});

/* backup */
const backupJSON = () => JSON.stringify({ app: 'AstroNotes', version: 1, exported: new Date().toISOString(), notes }, null, 2);
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}
$('#dl').addEventListener('click', () => {
  download(new Blob([backupJSON()], { type: 'application/json' }), 'astronotes-backup.json');
  toast('Download started. If nothing happens, this preview blocks downloads: use Copy JSON.');
});
// Every note as a .md file (the same names a notes folder would use), in one .zip. Works everywhere.
$('#zip').addEventListener('click', () => {
  const vstate = store.get(VSTATE, {}), taken = new Set();
  const files = notes.map(n => {
    const known = vstate[n.id] && vstate[n.id].path, dir = n.folder ? n.folder + '/' : '';
    const path = known && !taken.has(known.toLowerCase()) && folderOfPath(known).toLowerCase() === (n.folder || '').toLowerCase() ? known : uniquePath(dir, fileNameFor(n.title), taken);
    taken.add(path.toLowerCase());
    return { path, text: n.body, date: new Date(n.updated) };
  });
  download(new Blob([makeZip(files)], { type: 'application/zip' }), 'astronotes-notes.zip');
  toast(`Download started: ${files.length} note${files.length === 1 ? '' : 's'} as .md files in a .zip.`);
});
$('#copy').addEventListener('click', () => navigator.clipboard.writeText(backupJSON()).then(() => toast('All notes copied as JSON.'), () => toast('Copy was blocked. Try Download backup.')));
async function importFiles(list) {
  let added = 0, updated = 0;
  for (const f of list) {
    const text = await f.text();
    if (/\.json$/i.test(f.name)) {
      let data; try { data = JSON.parse(text); } catch (err) { toast(`${f.name} is not valid JSON.`); continue; }
      for (const n of (data.notes || [])) {
        if (!n || typeof n.title !== 'string' || typeof n.body !== 'string') continue;
        const cur = notes.find(x => x.id === n.id);
        const folder = normFolder(n.folder);
        if (cur) { if ((n.updated || 0) > cur.updated) { Object.assign(cur, { title: n.title, body: n.body, updated: +n.updated }); if (folder) cur.folder = folder; else delete cur.folder; updated++; } }
        else { notes.push({ id: String(n.id || uid()), title: uniqueTitle(n.title), body: n.body, updated: +n.updated || Date.now(), ...(folder ? { folder } : {}) }); added++; }
      }
    } else {
      // From "Import folder", keep the subfolder the file was in (the chosen folder itself is left out).
      const rel = (f.webkitRelativePath || '').split('/').slice(1).join('/'), folder = rel ? folderOfPath(rel) : '';
      notes.push({ id: uid(), title: uniqueTitle(f.name.replace(/\.(md|txt)$/i, '')), body: text, updated: f.lastModified || Date.now(), ...(folder ? { folder } : {}) }); added++;
    }
  }
  save(); renderSide(); renderPane();
  toast(`Imported ${added} new note${added === 1 ? '' : 's'}${updated ? `, updated ${updated}` : ''}.`);
}
$('#imp').addEventListener('change', async e => { await importFiles([...e.target.files]); e.target.value = ''; });
// A whole folder (an Obsidian vault, say): every .md file, skipping hidden folders like .obsidian and .trash.
$('#impdir').addEventListener('change', async e => {
  const md = [...e.target.files].filter(f => /\.md$/i.test(f.name) && !(f.webkitRelativePath || f.name).split('/').some(p => p.startsWith('.')) && f.size <= 2_000_000);
  e.target.value = '';
  if (!md.length) return toast('No .md files found in that folder.');
  await importFiles(md);
});

/* ---------- Google Drive sync ---------- */
// Notes live in a hidden per-app folder in the user's own Drive (scope drive.appdata).
// The access token stays in memory only; Google requires a click to get a new one.
const CFG = window.ASTRONOTES_CONFIG || {};
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DRIVE = 'https://www.googleapis.com/drive/v3', UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SYNC_FILE = 'astronotes.json';
let sync = Object.assign({ enabled: false, base: {}, fileId: null, last: 0 }, store.get('astronotes.sync', {}));
let token = null, tokenExp = 0, tokenClient = null, syncing = false, again = false, syncTimer = 0, retryTimer = 0, expiryTimer = 0;
let syncView = { state: 'unconfigured', detail: '' };
const saveSync = () => store.set('astronotes.sync', sync);

function renderSync(state, detail = '') {
  syncView = { state, detail };
  const box = $('#syncbox'), at = sync.last ? new Date(sync.last).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  const views = {
    unconfigured: ['', 'Cloud sync is off', `<small>Add a Google Client ID in <code>config.js</code> to sync notes to Google Drive.</small>`],
    unavailable: ['warn', 'Google sign-in could not load', `<small>${esc(detail || 'Blocked or offline.')}</small><div class="acts"><button class="btn sm" data-sync="load">Try again</button></div>`],
    signedout: ['', 'Not syncing', `<div class="acts"><button class="btn sm gbtn" data-sync="signin">Sign in with Google</button></div><small>Keeps notes in a private folder in your Google Drive.</small>`],
    reconnect: ['warn', 'Sync paused', `<div class="acts"><button class="btn sm gbtn" data-sync="signin">Reconnect</button><button class="btn sm ghost" data-sync="signout">Sign out</button></div><small>Google asks for a click about once an hour. Notes still save on this device.</small>`],
    syncing: ['busy', 'Syncing…', ''],
    synced: ['ok', `Synced${at ? ' at ' + at : ''}`, `<div class="acts"><button class="btn sm" data-sync="now">Sync now</button><button class="btn sm ghost" data-sync="signout">Sign out</button></div>`],
    offline: ['warn', 'Offline', `<small>Changes are saved here and will sync when you are back online.</small><div class="acts"><button class="btn sm" data-sync="now">Retry</button></div>`],
    error: ['warn', 'Sync problem', `<small>${esc(detail)}</small><div class="acts"><button class="btn sm" data-sync="now">Retry</button><button class="btn sm ghost" data-sync="signout">Sign out</button></div>`]
  };
  const [cls, title, extra] = views[state];
  box.innerHTML = `<div class="st ${cls}"><i></i><b>${title}</b></div>${extra}`;
}

function initGoogle() {
  if (!CFG.googleClientId) return renderSync('unconfigured');
  renderSync('syncing', '');
  loadScript('https://accounts.google.com/gsi/client').then(() => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CFG.googleClientId, scope: SCOPE, callback: onToken,
      error_callback: e => renderSync(token ? 'synced' : sync.enabled ? 'reconnect' : 'signedout', '') || (e && e.type === 'popup_failed_to_open' && toast('Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'))
    });
    renderSync(sync.enabled ? 'reconnect' : 'signedout');
  }).catch(() => renderSync('unavailable', 'This page cannot reach accounts.google.com. Notes still work on this device.'));
}
function signIn() {
  if (!tokenClient) return initGoogle();
  tokenClient.requestAccessToken({ prompt: sync.enabled ? '' : 'consent' });   // must run inside the click
}
function onToken(resp) {
  if (!resp || resp.error) return renderSync(sync.enabled ? 'reconnect' : 'signedout');
  if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE)) { renderSync('error', 'Google Drive permission was not granted, so notes cannot sync.'); return; }
  token = resp.access_token; tokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
  clearTimeout(expiryTimer); expiryTimer = setTimeout(() => { token = null; renderSync('reconnect'); }, Math.max(0, tokenExp - Date.now() - 60e3));
  const first = !sync.enabled; sync.enabled = true; saveSync();
  syncNow().then(() => first && toast('Sync is on. Notes now back up to your Google Drive.'));
}
function signOut() {
  const t = token; token = null; clearTimeout(expiryTimer);
  try { if (t && window.google) google.accounts.oauth2.revoke(t, () => {}); } catch (e) {}
  sync = { enabled: false, base: {}, fileId: null, last: 0 }; saveSync();
  renderSync(tokenClient ? 'signedout' : 'unconfigured');
  toast('Signed out. Your notes stay on this device.');
}

async function drive(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, ...(opt.headers || {}) } });
  if (r.status === 401 || r.status === 403) { const e = new Error('auth'); e.auth = r.status; throw e; }
  if (r.status === 404) { const e = new Error('missing'); e.missing = true; throw e; }
  if (!r.ok) throw new Error(`Google Drive answered ${r.status}`);
  return r;
}
async function findFile() {
  const q = encodeURIComponent(`name='${SYNC_FILE}' and trashed=false`);
  const j = await (await drive(`${DRIVE}/files?spaces=appDataFolder&q=${q}&fields=files(id)&pageSize=1`)).json();
  return (j.files && j.files[0] && j.files[0].id) || null;
}
async function upload(data, id) {
  const body = JSON.stringify(data);
  if (id) { await drive(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }); return id; }
  const b = 'astronotes' + uid() + uid(), meta = { name: SYNC_FILE, parents: ['appDataFolder'], mimeType: 'application/json' };
  const multipart = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
  return (await (await drive(`${UPLOAD}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body: multipart })).json()).id;
}

function scheduleSync(delay = 2000) {
  if (!token) return;
  clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, delay);
}
async function syncNow() {
  if (!token) { if (sync.enabled && CFG.googleClientId) renderSync(tokenClient ? 'reconnect' : syncView.state); return; }
  if (syncing) { again = true; return; }
  if (!navigator.onLine) return renderSync('offline');
  syncing = true; clearTimeout(retryTimer); renderSync('syncing');
  try {
    let remoteRaw = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { if (!sync.fileId) sync.fileId = await findFile(); remoteRaw = sync.fileId ? await (await drive(`${DRIVE}/files/${encodeURIComponent(sync.fileId)}?alt=media`)).json() : null; break; }
      catch (e) { if (e.missing && attempt === 0) { sync.fileId = null; continue; } throw e; }
    }
    const remote = AstroSync.cleanRemote(remoteRaw);
    let local = notes.map(n => ({ id: n.id, title: n.title, body: n.body, updated: n.updated, sample: n.sample, ...(n.folder ? { folder: n.folder } : {}) }));
    const firstHere = !Object.keys(sync.base).length;
    if (firstHere && remote.notes.length && local.every(n => n.sample)) local = [];   // a new device: don't copy the samples up
    const res = AstroSync.merge({ local, remote: remote.notes, base: sync.base, localTombs: tombs, remoteTombs: remote.tombs });
    const localChanged = !AstroSync.sameSet(notes, res.notes);
    if (localChanged) {
      notes = res.notes.map(n => { const old = local.find(o => o.id === n.id); return old && old.sample && old.updated === n.updated ? { ...n, sample: true } : n; });
      store.set(KEY, { version: 1, notes });
    }
    tombs = res.tombs; saveTombs();
    const remoteChanged = !sync.fileId || !AstroSync.sameSet(remote.notes, res.notes) || JSON.stringify(remote.tombs) !== JSON.stringify(res.tombs);
    if (remoteChanged) sync.fileId = await upload({ app: 'AstroNotes', version: 1, savedAt: Date.now(), notes: res.notes.map(({ id, title, body, updated, folder }) => ({ id, title, body, updated, ...(folder ? { folder } : {}) })), tombs: res.tombs }, sync.fileId);
    sync.base = res.base; sync.last = Date.now(); saveSync();
    if (localChanged) {
      if (!notes.some(n => n.id === sel) && !editing) sel = (visible()[0] || notes[0] || {}).id;
      renderSide(); if (!editing) renderPane();
    }
    if (res.conflicts.length) toast(`${res.conflicts.length} note${res.conflicts.length > 1 ? 's were' : ' was'} edited on two devices. Both versions are kept: look for “(conflict copy)”.`);
    renderSync('synced');
  } catch (e) {
    if (e.auth) { token = null; renderSync('reconnect'); }
    else if (!navigator.onLine || e instanceof TypeError) { renderSync('offline'); retryTimer = setTimeout(syncNow, 30000); }
    else { renderSync('error', e.message || 'Unknown error'); retryTimer = setTimeout(syncNow, 60000); }
  } finally {
    syncing = false;
    if (again) { again = false; scheduleSync(500); }
  }
}
$('#syncbox').addEventListener('click', e => {
  const b = e.target.closest('[data-sync]'); if (!b) return;
  ({ signin: signIn, signout: signOut, now: syncNow, load: initGoogle })[b.dataset.sync]();
});
addEventListener('online', () => syncNow());
addEventListener('offline', () => token && renderSync('offline'));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(300); });
setInterval(() => { if (token && document.visibilityState === 'visible') syncNow(); }, 60000);

/* ---------- orbits view ---------- */
let psel = 3, scaleMode = 'compressed';
const main = new Orrery($('#orrery'));
$('#pick').innerHTML = PL.map(p => `<button class="chip" data-i="${p.i}" aria-pressed="${p.i === psel}"><span style="color:${p.c}">●</span> ${p.n}</button>`).join('');
function pickPlanet(i) { psel = i; $$('#pick .chip').forEach(b => b.setAttribute('aria-pressed', +b.dataset.i === i)); refreshInfo(true); }
$('#pick').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) pickPlanet(+b.dataset.i); });
$('#orrery').addEventListener('click', e => { const r = e.target.getBoundingClientRect(), i = main.hit(e.clientX - r.left, e.clientY - r.top); if (i !== null) pickPlanet(i); });
$('#orrery').addEventListener('mousemove', e => { const r = e.target.getBoundingClientRect(); e.target.style.cursor = main.hit(e.clientX - r.left, e.clientY - r.top) !== null ? 'pointer' : 'crosshair'; });
function segs(id, fn) { $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $$(id + ' button').forEach(x => x.setAttribute('aria-pressed', x === b)); fn(b.dataset.v); }); }
segs('#speed', v => sim.speed = +v);
segs('#scale', v => {
  scaleMode = main.mode = v;
  $('#scalenote').textContent = { compressed: 'Distances on a square-root scale so all eight planets fit.', inner: 'True scale, inner planets only: 1 AU is the Earth–Sun distance.', outer: 'True scale to Neptune: the inner planets crowd around the Sun.' }[v];
});
const setPlay = p => { sim.playing = p; $('#play').textContent = p ? 'Pause' : 'Play'; };
setPlay(sim.playing);
$('#play').addEventListener('click', () => setPlay(!sim.playing));
$('#today').addEventListener('click', () => { sim.jd = jdNow(); refreshInfo(true); });
$('#back').addEventListener('click', e => { sim.dir *= -1; e.target.textContent = sim.dir < 0 ? 'Forward' : 'Reverse'; });

let infoJd = 0, infoAt = 0, chartJd = 0;
function refreshInfo(force) {
  const p = PL[psel], jd = sim.jd;
  const pos = engine.positions3(jd), q3 = 3 * psel, r = Math.hypot(pos[q3], pos[q3 + 1], pos[q3 + 2]);
  const dE = psel === EARTH ? null : Math.hypot(pos[q3] - pos[6], pos[q3 + 1] - pos[7], pos[q3 + 2] - pos[8]);
  const yrs = p.T < 2 ? `${(p.T * 365.25).toFixed(0)} d` : `${p.T.toFixed(1)} yr`;
  $('#info').innerHTML = `<h2><span class="pdot" style="background:${p.c}" aria-hidden="true"></span>${p.n}</h2><div class="facts" style="margin-top:10px">
    <div class="fact"><span>From the Sun</span><b>${r.toFixed(3)} AU</b></div>
    <div class="fact"><span>${dE === null ? 'Light from the Sun' : 'From Earth'}</span><b>${dE === null ? (r * 499.005 / 60).toFixed(1) + ' min' : dE.toFixed(3) + ' AU'}</b></div>
    <div class="fact"><span>${dE === null ? 'In km' : 'Light travel time'}</span><b>${dE === null ? (r * 149.598).toFixed(1) + 'M' : (dE * 499.005 / 60).toFixed(1) + ' min'}</b></div>
    <div class="fact"><span>One orbit</span><b>${yrs}</b></div></div>
    <p class="approach" id="approach"></p>`;
  if (force || Math.abs(jd - chartJd) > 20) {
    chartJd = jd;
    const ca = engine.closest_approach(psel, jd, 800);
    $('#approach').innerHTML = psel === EARTH ? `Next perihelion (closest to the Sun): <b>${fmtDate(ca[0])}</b>, ${ca[1].toFixed(4)} AU.` : `Next closest to Earth: <b>${fmtDate(ca[0])}</b>, ${ca[1].toFixed(3)} AU (${(ca[1] * 149.598).toFixed(0)} million km).`;
    infoApproach = $('#approach').innerHTML;
    $('#charttitle').textContent = psel === EARTH ? 'Earth–Sun distance, next 26 months' : `${p.n}–Earth distance, next 26 months`;
    const s = engine.distance_series(psel, jd, 800, 3), pts = []; for (let k = 0; k < s.length; k += 2) pts.push([s[k], s[k + 1]]);
    let lo = Math.min(...pts.map(v => v[1])), hi = Math.max(...pts.map(v => v[1])); const pad = (hi - lo) * 0.15 || 0.01; lo = Math.max(0, lo - pad); hi += pad;
    const nt = niceTicks(lo, hi, 4), dec = Math.max(0, -Math.floor(Math.log10(nt.step)));
    const xt = []; { const d0 = jdDate(jd); for (let m = 1; m <= 27; m++) { const d = new Date(d0.getFullYear(), d0.getMonth() + m, 1); if (d.getMonth() % 6 === 0) xt.push({ v: d.getTime() / 864e5 + 2440587.5, l: d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) }); } }
    const min = pts.reduce((a, b) => b[1] < a[1] ? b : a);
    const cv = $('#distchart');
    chart(cv, () => plot(cv, { xd: [jd, jd + 800], yd: [lo, hi], padL: 50, xt, yt: nt.ticks.map(v => ({ v, l: v.toFixed(dec) })), series: [{ type: 'line', pts, color: p.c, w: 2 }], marks: [{ x: min[0], y: min[1], color: ACC, l: 'closest' }], yl: 'AU' }));
  } else $('#approach').innerHTML = infoApproach;
}
let infoApproach = '';

/* ---------- live ISS ---------- */
const API = 'https://api.wheretheiss.at/v1/satellites/25544';
const iss = { mode: null, hist: [], fails: 0, started: false, at: 0 };
async function getJSON(url) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 6000);
  try { const r = await fetch(url, { signal: ctrl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
const toPt = d => ({ t: d.timestamp * 1000, lat: d.latitude, lon: d.longitude, alt: d.altitude, v: d.velocity });
function simISS(ms) {
  const P = 92.68 * 60, inc = rad(51.64), t = ms / 1000, u = 2 * Math.PI * (t % P) / P;
  const lat = Math.asin(Math.sin(inc) * Math.sin(u)) * 180 / Math.PI;
  let lon = Math.atan2(Math.cos(inc) * Math.sin(u), Math.cos(u)) * 180 / Math.PI - (360 / 86164.1) * t + 40;
  lon = ((lon + 180) % 360 + 360) % 360 - 180;
  return { t: ms, lat, lon, alt: 420, v: 2 * Math.PI * 6791 / P * 3600 };
}
function trim() { const cut = Date.now() - 90 * 60e3; iss.hist = iss.hist.filter(p => p.t >= cut).sort((a, b) => a.t - b.t); }
async function startISS() {
  if (iss.started) return; iss.started = true;
  try {
    const cur = toPt(await getJSON(API));
    iss.mode = 'live'; iss.hist.push(cur);
    try { const ts = Array.from({ length: 10 }, (_, k) => Math.floor(Date.now() / 1000) - (10 - k) * 540); (await getJSON(`${API}/positions?timestamps=${ts.join(',')}&units=kilometers`)).forEach(d => iss.hist.push(toPt(d))); } catch (e) {}
    setInterval(async () => {
      try { iss.hist.push(toPt(await getJSON(API))); iss.fails = 0; } catch (e) { iss.fails++; }
      updateISS();
    }, 5000);
  } catch (e) {
    iss.mode = 'sim';
    for (let ms = Date.now() - 90 * 60e3; ms <= Date.now(); ms += 30e3) iss.hist.push(simISS(ms));
    iss.simTimer = setInterval(() => { iss.hist.push(simISS(Date.now())); updateISS(); }, 2000);
    iss.retry = setInterval(async () => {
      try { const cur = toPt(await getJSON(API)); clearInterval(iss.simTimer); clearInterval(iss.retry); iss.hist = [cur]; iss.started = false; startISS(); } catch (e) {}
    }, 60000);
  }
  updateISS();
}
function updateISS() {
  trim(); const cur = iss.hist[iss.hist.length - 1]; if (!cur) return;
  const live = iss.mode === 'live';
  $('#pill').className = 'pill ' + (live ? 'live' : 'sim');
  $('#pilltext').textContent = live ? (iss.fails >= 3 ? 'Live · connection lost, retrying' : 'Live · wheretheiss.at') : 'Simulated orbit';
  $('#simnote').hidden = live;
  $('#s-lat').textContent = `${Math.abs(cur.lat).toFixed(2)}° ${cur.lat >= 0 ? 'N' : 'S'}`;
  $('#s-lon').textContent = `${Math.abs(cur.lon).toFixed(2)}° ${cur.lon >= 0 ? 'E' : 'W'}`;
  $('#s-alt').textContent = `${cur.alt.toFixed(0)} km`;
  $('#s-v').textContent = `${Math.round(cur.v).toLocaleString('en-IN')} km/h`;
  $('#updated').textContent = `Last update ${new Date(cur.t).toLocaleTimeString('en-GB')}.`;
  chart($('#map'), drawMap);
  chart($('#latchart'), drawLat);
}
function drawMap() {
  const cv = $('#map'); if (!cv) return; const w = cv.clientWidth, h = cv.clientHeight; if (!w) return;
  const d = devicePixelRatio || 1; cv.width = w * d; cv.height = h * d;
  const c = cv.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0);
  const X = lon => (lon + 180) / 360 * w, Y = lat => (90 - lat) / 180 * h;
  c.fillStyle = '#071019'; c.fillRect(0, 0, w, h);
  c.font = '11px "IBM Plex Sans", sans-serif'; c.fillStyle = MUTE;
  for (let lon = -150; lon <= 150; lon += 30) { c.strokeStyle = lon === 0 ? 'rgba(124,200,255,.3)' : 'rgba(124,200,255,.1)'; c.beginPath(); c.moveTo(X(lon), 0); c.lineTo(X(lon), h); c.stroke(); }
  for (let lat = -60; lat <= 60; lat += 30) { c.strokeStyle = lat === 0 ? 'rgba(124,200,255,.35)' : 'rgba(124,200,255,.1)'; c.beginPath(); c.moveTo(0, Y(lat)); c.lineTo(w, Y(lat)); c.stroke(); c.fillText(`${Math.abs(lat)}°${lat > 0 ? 'N' : lat < 0 ? 'S' : ''}`, 4, Y(lat) - 3); }
  c.setLineDash([3, 4]); c.strokeStyle = 'rgba(255,106,61,.35)';
  for (const lat of [51.6, -51.6]) { c.beginPath(); c.moveTo(0, Y(lat)); c.lineTo(w, Y(lat)); c.stroke(); }
  c.setLineDash([]);
  const line = (pts, style, lw) => { c.strokeStyle = style; c.lineWidth = lw; c.beginPath(); pts.forEach((p, k) => { if (k && Math.abs(p[0] - pts[k - 1][0]) > 180) c.moveTo(X(p[0]), Y(p[1])); else k ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1])); }); c.stroke(); };
  line(iss.hist.map(p => [p.lon, p.lat]), 'rgba(255,106,61,.85)', 2);
  const cur = iss.hist[iss.hist.length - 1];
  const rho = Math.acos(6371 / (6371 + cur.alt)), la = rad(cur.lat), ring = [];
  for (let k = 0; k <= 72; k++) {
    const th = 2 * Math.PI * k / 72, lat2 = Math.asin(Math.sin(la) * Math.cos(rho) + Math.cos(la) * Math.sin(rho) * Math.cos(th));
    const lon2 = rad(cur.lon) + Math.atan2(Math.sin(th) * Math.sin(rho) * Math.cos(la), Math.cos(rho) - Math.sin(la) * Math.sin(lat2));
    ring.push([((lon2 * 180 / Math.PI + 540) % 360) - 180, lat2 * 180 / Math.PI]);
  }
  line(ring, 'rgba(124,200,255,.6)', 1.25);
  c.fillStyle = ACC; c.beginPath(); c.arc(X(cur.lon), Y(cur.lat), 6, 0, 7); c.fill();
  c.strokeStyle = INK; c.lineWidth = 1.5; c.beginPath(); c.arc(X(cur.lon), Y(cur.lat), 10, 0, 7); c.stroke();
}
function drawLat() {
  const cv = $('#latchart'), now = Date.now(), t0 = now - 90 * 60e3;
  const xt = []; for (let m = Math.ceil(t0 / 9e5) * 9e5; m <= now; m += 9e5) xt.push({ v: m, l: new Date(m).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) });
  const cur = iss.hist[iss.hist.length - 1];
  plot(cv, { xd: [t0, now], yd: [-62, 62], padL: 40, xt: xt.filter((_, k) => k % 2 === 0), yt: [-60, -30, 0, 30, 60].map(v => ({ v, l: v + '°' })),
    refs: [{ y: 51.6, l: '+51.6°' }, { y: -51.6, l: '−51.6°' }], series: [{ type: 'line', pts: iss.hist.map(p => [p.t, p.lat]), color: ICE, w: 2 }],
    marks: [{ x: cur.t, y: cur.lat, color: ACC }] });
}
$('#copycode').addEventListener('click', () => navigator.clipboard.writeText($('#code').textContent).then(() => toast('Code copied.'), () => toast('Copy was blocked here.')));

/* ---------- views & animation loop ---------- */
// Narrow screens show one section at a time, chosen by the address (#notes, #orbits, #live).
// Wide screens put the sections in panes (src/layout/dock.ts); then several can be visible at once,
// and the address only says which pane to bring forward.
const VIEWS = ['notes', 'orbits', 'live', 'graph', 'nasa'];
const shown = new Set();     // sections currently on screen; only these animate or poll
let dock = null;             // the pane controller, once the pane layout is up
function setShown(v, on) {
  if (on === shown.has(v)) return;
  if (v === 'graph') showGraph(on);
  if (on && (v === 'nasa' || v === 'sky' || v === 'asteroids')) showNasa(v);
  if (!on) { shown.delete(v); return; }
  shown.add(v);
  if (v === 'orbits') refreshInfo(true);
  if (v === 'live') { startISS(); if (iss.hist.length) updateISS(); }
}
function markCurrent(v) {
  $$('nav.tabs a').forEach(a => a.dataset.view === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
}
function route() {
  const h = location.hash.slice(1);
  if (dock) { if (VIEWS.includes(h)) dock.open(h); return; }
  const view = VIEWS.includes(h) ? h : 'notes';
  VIEWS.forEach(v => { $('#v-' + v).hidden = v !== view; setShown(v, v === view); });
  markCurrent(view);
}
addEventListener('hashchange', route);
// In panes, a header link also works when the address already names that section.
$$('nav.tabs a').forEach(a => a.addEventListener('click', e => {
  if (!dock) return;
  e.preventDefault();
  dock.open(a.dataset.view);
  history.replaceState(null, '', '#' + a.dataset.view);
}));

/** Used by main.ts to hand the sections over to the pane layout. */
const paneEls = { files: $('aside.side'), note: $('#pane'), orbits: $('#v-orbits'), live: $('#v-live'), graph: $('#v-graph'), sky: $('#nasa-sky'), asteroids: $('#nasa-neo') };
export const appLayout = {
  elements: () => paneEls,
  parking: () => $('main'),
  /** The pane layout failed part-way: put every section back and use the single view. */
  fallback() {
    dock = null;
    $('#v-notes').append(paneEls.files, paneEls.note);
    $('main').append(paneEls.orbits, paneEls.live, paneEls.graph);
    $('#v-nasa').append(paneEls.sky, paneEls.asteroids);
    $('#resetlayout').hidden = true;
    shown.clear();
    route();
  },
  setShown,
  markCurrent: v => markCurrent(v === 'sky' || v === 'asteroids' ? 'nasa' : v || ''),
  /** Before the panes are built: every section is shown by its pane, not by the address. */
  prepareDock() {
    detachedRoots.push(...Object.values(paneEls));
    shown.clear();
    VIEWS.forEach(v => $('#v-' + v).hidden = false);
  },
  attachDock(d) {
    dock = d;
    const reset = $('#resetlayout');
    reset.hidden = false;
    reset.addEventListener('click', () => { d.reset(); toast('Layout reset to the default.'); });
    const h = location.hash.slice(1);
    if (VIEWS.includes(h)) d.open(h);
  },
};
let last = performance.now(), miniAt = -1e9;
function loop(t) {
  const dt = Math.min(0.1, (t - last) / 1000); last = t;
  if (shown.has('orbits')) {
    if (sim.playing) sim.jd += sim.dir * sim.speed * dt;
    main.draw(sim.jd, psel);
    $('#date').textContent = fmtDate(sim.jd);
    const out = sim.jd < VALID[0] || sim.jd > VALID[1];
    $('#clocksub').textContent = out ? 'Outside 1800–2050: positions are less accurate here' : Math.abs(sim.jd - jdNow()) < 0.5 ? 'Today' : `Simulated date · ${sim.playing ? (sim.dir < 0 ? 'running backwards' : 'running') : 'paused'}`;
    $('#clocksub').style.color = out ? 'var(--accent-ink)' : '';
    if (t - infoAt > 400) { infoAt = t; refreshInfo(false); }
  }
  if (shown.has('notes') && t - miniAt > 1000) { miniAt = t; for (const m of minis) m.draw(jdNow(), EARTH); }
  requestAnimationFrame(loop);
}

/* ---------- notes folder: each note as a .md file (Chrome, Edge, Opera, Chrome on Android) ---------- */
const VSTATE = 'astronotes.vault.state';
const canFolder = typeof window.showDirectoryPicker === 'function' && window.self === window.top;
let vault = null, vaultMod = null, vaultApplying = false, vaultView = { state: 'off' };
const loadVault = () => vaultMod ??= import('./vault/vault').catch(err => { vaultMod = null; throw err; });
const vaultHooks = () => ({
  getNotes: () => notes.map(n => ({ ...n })),
  setNotes(next, info) {
    const cur = notes.find(n => n.id === sel), incoming = next.find(n => n.id === sel);
    // The note being edited was changed in the folder: keep that version as a copy, so saving the
    // edit can't silently replace it.
    if (editing && cur && incoming && incoming.body !== cur.body) {
      next.push({ id: uid(), title: uniqueTitle(cur.title + ' (conflict copy)'), body: incoming.body, updated: incoming.updated });
      Object.assign(incoming, { body: cur.body, updated: cur.updated });
      toast(`“${cur.title}” changed in the folder while you were editing. That version is kept as “${cur.title} (conflict copy)”.`);
    }
    if (info.removed.length) { info.removed.forEach(id => { tombs[id] = Date.now(); }); saveTombs(); }
    notes = next;
    vaultApplying = true; save(); vaultApplying = false;
    if (!notes.some(n => n.id === sel)) { sel = (notes[0] || {}).id; editing = null; }
    renderSide(); if (!editing) renderPane();
    const parts = [];
    if (info.added) parts.push(`${info.added} new`);
    if (info.updated) parts.push(`${info.updated} changed`);
    if (info.removed.length) parts.push(`${info.removed.length} removed`);
    if (info.first) toast(`Using the folder “${vault.folder}”: ${notes.length} note${notes.length === 1 ? '' : 's'}, each saved as a .md file.`);
    else if (parts.length) toast(`From the folder: ${parts.join(', ')}.`);
    for (const c of info.conflicts) toast(`“${c.title}” changed both here and in the folder. Both kept: the other version is “${c.copy}”.`);
  },
  onStatus(s) { vaultView = s; renderVault(); },
  newId: uid,
  loadState: () => store.get(VSTATE, {}),
  saveState: s => s ? store.set(VSTATE, s) : store.del(VSTATE),
});
function renderVault() {
  const box = $('#vaultbox'), s = vaultView, name = esc(s.folder || '');
  const brave = !canFolder && !!navigator.brave;
  box.hidden = !canFolder && !brave;
  let html;
  if (brave) html = `<div class="st"><i></i><b>Notes folder</b></div><small>To keep notes as .md files in a folder, open <code>brave://flags</code>, turn on “File System Access API” and restart Brave.</small>`;
  else {
    const at = s.at ? new Date(s.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
    const views = {
      off: ['', 'Notes folder: off', `<small>Notes are kept in this browser. Open a folder to also keep each note as a .md file you can edit in Zed, Obsidian or any editor.</small><div class="acts"><button class="btn sm" data-vault="open">Open a folder…</button></div>`],
      working: ['busy', `Folder: ${name}`, `<small>Saving…</small>`],
      ready: ['ok', `Folder: ${name}`, `<small>Saved${at ? ' at ' + at : ''}${s.detail ? ' · ' + esc(s.detail) : ''}</small><div class="acts"><button class="btn sm ghost" data-vault="close">Close folder</button></div>`],
      'needs-permission': ['warn', `Folder: ${name}`, `<small>The browser needs your permission again to use this folder.</small><div class="acts"><button class="btn sm" data-vault="reconnect">Reconnect</button><button class="btn sm ghost" data-vault="close">Close folder</button></div>`],
      error: ['warn', `Folder: ${name}`, `<small>Couldn't save to the folder: ${esc(s.detail || 'unknown problem')}. Notes are still saved in this browser.</small><div class="acts"><button class="btn sm" data-vault="retry">Try again</button><button class="btn sm ghost" data-vault="close">Close folder</button></div>`],
    };
    const [cls, title, extra] = views[s.state];
    html = `<div class="st ${cls}"><i></i><b>${title}</b></div>${extra}`;
  }
  if (box.innerHTML !== html) box.innerHTML = html;        // unchanged: don't make screen readers repeat it
  $('#storehint').textContent = s.state === 'off' ? 'Saved in this browser only. Back up before clearing site data.' : `Saved in this browser and as .md files in “${s.folder}”.`;
}
async function vaultAction(act) {
  try {
    const m = await loadVault();
    if (!vault) vault = new m.Vault(vaultHooks());
    if (act === 'open') await vault.open();
    else if (act === 'reconnect') await vault.reconnect();
    else if (act === 'retry' || act === 'check') await vault.sync();
    else if (act === 'close') { await vault.close(); toast('Folder closed. Your notes stay in this browser, and the files stay in the folder.'); }
  } catch (err) {
    if (err && err.name === 'AbortError') return;          // the folder picker was cancelled
    toast(`Could not use that folder: ${err && err.message ? err.message : err}`);
  }
}
$('#vaultbox').addEventListener('click', e => { const b = e.target.closest('[data-vault]'); if (b) vaultAction(b.dataset.vault); });

/* ---------- NASA: Sky today and Asteroids (loaded the first time they are shown) ---------- */
let nasaView = null, nasaMod = null;
const loadNasa = () => nasaMod ??= import('./nasa/nasa').catch(err => { nasaMod = null; throw err; });
function showNasa(v) {
  loadNasa().then(m => {
    if (!nasaView) nasaView = new m.NasaView(paneEls.sky, paneEls.asteroids, {
      api: () => (window.ASTRONOTES_CONFIG || {}).nasaApi || '',
      createNote(title, body) {
        const n = { id: uid(), title: uniqueTitle(title), body, updated: Date.now() };
        notes.unshift(n); save(); renderSide(); openNote(n.id);
        toast(`Saved to notes as “${n.title}”.`);
      },
    });
    if (v !== 'asteroids') nasaView.showSky();
    if (v !== 'sky') nasaView.showNeo();
  }).catch(() => toast('The NASA panes could not load. Check your connection and try again.'));
}

/* ---------- graph view (loaded the first time it is shown) ---------- */
let graphView = null, graphMod = null;
const loadGraph = () => graphMod ??= import('./graph/graph').catch(err => { graphMod = null; throw err; });
function showGraph(on) {
  if (!on) { if (graphView) graphView.setVisible(false); return; }
  loadGraph().then(m => {
    if (!graphView) graphView = new m.GraphView($('#v-graph .graph-host'), {
      notes: () => notes,
      current: () => sel || null,
      openNote: id => openNote(id),
      openMissing: title => { goView('notes'); openTitle(title); },
      openTag: tag => palette.open('search', '#' + tag),
      settings: { load: () => store.get('astronotes.graph', {}), save: s => store.set('astronotes.graph', s) },
    });
    graphView.setVisible(shown.has('graph'));
  }).catch(() => { $('#v-graph .graph-host').innerHTML = '<p class="empty">The graph could not load. Check your connection and open it again.</p>'; });
}

/* ---------- palette: quick switcher, command palette, full-text search ---------- */
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const keyName = k => MAC ? k.replace('Ctrl+Shift+', '⇧⌘').replace('Ctrl+', '⌘') : k;
function goView(v) {
  if (dock) { dock.open(v); history.replaceState(null, '', '#' + v); }
  else if (location.hash !== '#' + v) location.hash = '#' + v;
}
/** Open a note from the palette; with search words, mark them in the note and scroll to the first. */
function openNote(id, words = []) {
  goView('notes');
  select(id);
  if (words.length) highlightIn($('#pane .md') || $('#pane'), words);
}
function createNote(title) { goView('notes'); newNote(title.trim()); }
const byRecent = () => [...notes].sort((a, b) => b.updated - a.updated);
function commands() {
  const n = notes.find(x => x.id === sel);
  const list = [
    { label: 'Open a note…', key: 'Ctrl+O', run: () => palette.open('notes') },
    { label: 'Search inside notes…', key: 'Ctrl+Shift+F', run: () => palette.open('search') },
    { label: 'New note', key: 'N', run: () => createNote('') },
    { label: 'Edit this note', key: 'E', when: () => !editing && n, run: () => { goView('notes'); editing = {}; renderPane(); } },
    { label: "Open today's daily note", key: 'D', run: openDaily },
    { label: n && pins.has(n.id) ? 'Unpin this note' : 'Pin this note to the top', key: 'P', when: () => n, run: () => togglePin() },
    ...templates().map(t => ({ label: `New note from template: ${t.title}`, run: () => newFromTemplate(t) })),
    ...(n ? [...(n.folder ? [{ label: 'Move this note out of its folder', run: () => moveNote(n.id, '') }] : []),
      ...foldersNow().filter(f => f.toLowerCase() !== (n.folder || '').toLowerCase()).map(f => ({ label: `Move this note to: ${f}`, run: () => moveNote(n.id, f) })),
      { label: 'Move this note to a new folder…', run: () => newFolder(n.id) }] : []),
    { label: 'New folder…', run: () => newFolder() },
    ...(ai ? [{ label: 'AI search: turn off', run: () => disableAi(false) }, { label: 'AI search: turn off and remove the model', run: () => disableAi(true) }]
      : [{ label: 'AI search: turn on (find notes by meaning)…', run: enableAi }]),
    { label: 'Sort the Inbox: file notes that clearly match a folder', run: sortInbox },
    { label: autoFile ? 'Auto-filing: turn off' : 'Auto-filing: turn on', run: () => setAutoFile(!autoFile) },
    ...foldersNow().flatMap(f => [{ label: `Rename folder: ${f}…`, run: () => renameFolderAction(f) }, { label: `Delete folder: ${f}…`, run: () => deleteFolderAction(f) }]),
    ...SORTS.filter(x => x.key !== sortBy).map(x => ({ label: `Sort notes: ${x.label}`, run: () => setSort(x.key) })),
    { label: 'Save note', key: 'Ctrl+S', when: () => editing, run: saveEdit },
    { label: 'Cancel editing', key: 'Esc', when: () => editing, run: cancelEdit },
    { label: 'Show or hide the preview beside the editor', when: () => editing, run: () => togglePreview($('[data-act=preview]')) },
    { label: 'Filter the note list', key: '/', run: () => { goView('notes'); if (dock) dock.openPane('files'); $('#q').focus(); } },
    { label: 'Go to Notes', run: () => goView('notes') },
    { label: 'Go to Orbits', run: () => goView('orbits') },
    { label: 'Go to Live data (ISS)', run: () => goView('live') },
    { label: 'Open the graph of linked notes', key: 'Ctrl+G', run: () => goView('graph') },
    { label: 'NASA: picture of the day', run: () => { goView('nasa'); if (dock) dock.openPane('sky'); } },
    { label: 'NASA: asteroids passing Earth this week', run: () => { goView('nasa'); if (dock) dock.openPane('asteroids'); } },
    { label: 'Graph: show only the links around this note', when: () => n, run: () => { goView('graph'); loadGraph().then(() => graphView && graphView.setOption('local', true)).catch(() => {}); } },
    { label: 'Graph: show every note', run: () => { goView('graph'); loadGraph().then(() => graphView && graphView.setOption('local', false)).catch(() => {}); } },
    { label: 'Orbits: play or pause', run: () => { goView('orbits'); setPlay(!sim.playing); } },
    { label: 'Orbits: jump to today', run: () => { goView('orbits'); sim.jd = jdNow(); refreshInfo(true); } },
    ...PL.map(p => ({ label: `Orbits: select ${p.n}`, run: () => { goView('orbits'); pickPlanet(p.i); } })),
    { label: 'Reset the pane layout', when: () => dock, run: () => $('#resetlayout').click() },
    { label: 'Theme: dark', run: () => $('[data-theme-set=dark]').click() },
    { label: 'Theme: light', run: () => $('[data-theme-set=light]').click() },
    { label: 'Theme: match the system', run: () => $('[data-theme-set=system]').click() },
    { label: 'Open a notes folder (each note as a .md file)…', when: () => canFolder && vaultView.state === 'off', run: () => vaultAction('open') },
    { label: 'Reconnect the notes folder', when: () => vaultView.state === 'needs-permission', run: () => vaultAction('reconnect') },
    { label: 'Check the notes folder for changes', when: () => vaultView.state === 'ready' || vaultView.state === 'error', run: () => vaultAction('check') },
    { label: 'Close the notes folder', when: () => vaultView.state !== 'off', run: () => vaultAction('close') },
    { label: 'Download all notes as .md files (.zip)', run: () => $('#zip').click() },
    { label: 'Import a folder of .md files…', run: () => $('#impdir').click() },
    { label: 'Download a backup of all notes', run: () => $('#dl').click() },
    { label: 'Copy all notes as JSON', run: () => $('#copy').click() },
    { label: 'Import notes (JSON or Markdown files)…', run: () => $('#imp').click() },
    { label: 'Sync with Google Drive now', when: () => token, run: syncNow },
    { label: 'Sign in to Google Drive sync', when: () => !token && ['signedout', 'reconnect'].includes(syncView.state), run: signIn },
  ];
  return list.filter(c => !c.when || c.when());
}
const palette = createPalette({
  notes: {
    label: 'Notes', placeholder: 'Find a note by name',
    empty: q => q.trim() ? 'No note with that name.' : 'No notes yet.',
    items: q => {
      const out = rank(byRecent(), q, x => x.title).map(({ item, ranges }) => ({ label: item.title, ranges, hint: ago(item.updated), run: () => openNote(item.id) }));
      const t = q.trim();
      if (t && !findNote(t)) out.push({ label: `Create “${t}”`, hint: 'Shift+Enter', create: true, run: () => createNote(t) });
      return out;
    },
  },
  commands: {
    label: 'Commands', placeholder: 'Type a command',
    empty: () => 'No matching command.',
    items: q => rank(commands(), q, c => c.label).map(({ item, ranges }) => ({ label: item.label, ranges, hint: item.key ? keyName(item.key) : '', run: item.run })),
  },
  search: {
    label: 'Search text', placeholder: 'Search inside notes',
    empty: q => q.trim() ? 'No note contains all of that.' : 'Type words to find, "a phrase", or a #tag.',
    more: (q, shown) => meaningResults(q, shown),
    items: q => {
      const words = parseQuery(q).terms;
      return searchNotes(notes.map(x => ({ ...x, tags: tagsOf(x.body) })), q).map(h => ({
        label: h.title, ranges: h.titleRanges, snippets: h.snippets, hint: `${h.count} match${h.count === 1 ? '' : 'es'}`,
        run: () => openNote(h.id, words),
      }));
    },
  },
});
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'g' && !e.shiftKey) { e.preventDefault(); palette.close(); goView('graph'); return; }
  const mode = k === 'o' && !e.shiftKey ? 'notes' : k === 'p' ? 'commands' : k === 'f' && e.shiftKey ? 'search' : null;
  if (!mode) return;
  e.preventDefault();
  if (palette.isOpen && palette.mode === mode) palette.close(); else palette.open(mode);
});
$('#palbtn').addEventListener('click', () => palette.open('notes'));
// Charts on panels take their colours from the theme: redraw them when it changes.
document.addEventListener('astronotes:theme', () => dispatchEvent(new Event('resize')));
$('#palbtn kbd').textContent = keyName('Ctrl+O').replace('+', ' ');

/* ---------- start ---------- */
{
  const draft = store.get('astronotes.draft', null);
  renderSide();
  if (draft && notes.some(n => n.id === draft.id)) { sel = draft.id; editing = { draft: { title: draft.title, body: draft.body } }; renderSide(); renderPane(); toast('Restored your unsaved edit.'); }
  else renderPane();
  route();
  initGoogle();
  renderVault();
  // Reopen the notes folder used last time (the browser may ask for permission again: Reconnect).
  if (canFolder) loadVault().then(m => { if (!vault) vault = new m.Vault(vaultHooks()); return vault.restore(); }).catch(() => {});
  // Wide screens: fetch the editor code once the page is idle, so Edit opens it instantly.
  // Phones fetch it the first time a note is edited.
  if (matchMedia('(min-width: 900px)').matches) { const pre = () => loadEditor().catch(() => {}); window.requestIdleCallback ? requestIdleCallback(pre, { timeout: 4000 }) : setTimeout(pre, 1500); }
  setEngineBadge();
  requestAnimationFrame(loop);
  // KaTeX 0.19.1 from jsDelivr (a byte-for-byte mirror of npm), pinned with Subresource Integrity hashes
  const KX = 'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/';
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = KX + 'katex.min.css'; css.integrity = 'sha384-WwGtaC6ywCHxA5cstpj/3+xIZvTez8dq2IcBQaXRkenHZ7FVVq1ZROtURwfbtTlG'; css.crossOrigin = 'anonymous'; document.head.appendChild(css);
  loadScript(KX + 'katex.min.js', 'sha384-a1WQdjRj162i159OYq041X6I4K8NenkrI09LlPmiHg0YOb7CR+wJOraXwK9abpnE').then(() => { if (!editing) renderPane(); else if (showPreview) renderPreview(); }).catch(() => {});
}

// AI search turns itself back on at the next visit (the model is already in the browser), once the page is idle.
renderAiBox();
if (aiOn()) setTimeout(startAi, 1500);

// Once, for people who used AstroNotes before 2.0: what changed. New visitors only get the version noted.
const WHATS_NEW = 'https://github.com/iayush-2005/astronotes/blob/main/docs/whats-new-2.0.md';
if (store.get('astronotes.seen', '') !== '2.0') {
  if (returning) setTimeout(() => toast('AstroNotes 2.0: folders, auto-sort and AI search.', "What's new", () => window.open(WHATS_NEW, '_blank', 'noopener')), 1200);
  store.set('astronotes.seen', '2.0');
}
