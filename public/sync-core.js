/* AstroNotes sync core: pure merge logic, no network, no DOM.
 * Used by index.html in the browser and by qa/sync_core.test.js in Node.
 *
 * Model
 *   note   = { id, title, body, updated, folder? }   updated = ms timestamp of the last edit;
 *            folder = 'A/B' (v2 milestone 9), left out for the top level
 *   base   = { [id]: updated }              what each note looked like at the last successful sync
 *   tombs  = { [id]: deletedAt }            deletions, so they spread to other devices
 *
 * Rules, per note id
 *   - only one side changed since base  -> take that side
 *   - both changed and differ           -> newer edit stays, older one is kept as a "(conflict copy)"
 *   - a deletion beats edits made before it; an edit made after a deletion brings the note back
 *   - tombstones older than 90 days are dropped
 */
(function (root) {
  'use strict';
  const DAY = 864e5;

  function cleanNote(n) {
    if (!n || typeof n !== 'object') return null;
    if (typeof n.id !== 'string' || !n.id || n.id.length > 100) return null;
    if (typeof n.title !== 'string' || typeof n.body !== 'string') return null;
    const updated = Number(n.updated);
    if (!Number.isFinite(updated) || updated <= 0) return null;
    const c = { id: n.id, title: n.title.slice(0, 300), body: n.body, updated };
    // The app cleans folder paths fully before using them (src/lib/organize.ts normFolder).
    if (typeof n.folder === 'string' && n.folder.trim()) c.folder = n.folder.slice(0, 400);
    return c;
  }

  /** Validate untrusted data downloaded from Drive (or anywhere else). */
  function cleanRemote(data) {
    const out = { notes: [], tombs: {} };
    if (!data || typeof data !== 'object') return out;
    const seen = new Set();
    for (const n of Array.isArray(data.notes) ? data.notes : []) {
      const c = cleanNote(n);
      if (c && !seen.has(c.id)) { seen.add(c.id); out.notes.push(c); }
    }
    if (data.tombs && typeof data.tombs === 'object') {
      for (const [id, t] of Object.entries(data.tombs)) {
        const v = Number(t);
        if (typeof id === 'string' && id.length <= 100 && Number.isFinite(v) && v > 0) out.tombs[id] = v;
      }
    }
    return out;
  }

  const same = (a, b) => a.title === b.title && a.body === b.body && a.updated === b.updated && (a.folder || '') === (b.folder || '');

  function merge({ local = [], remote = [], base = {}, localTombs = {}, remoteTombs = {}, now = Date.now(), keepTombDays = 90 }) {
    const L = new Map(local.map(n => [n.id, n]));
    const R = new Map(remote.map(n => [n.id, n]));
    const tombs = { ...remoteTombs };
    for (const [id, t] of Object.entries(localTombs)) tombs[id] = Math.max(tombs[id] || 0, t);

    const out = [], conflicts = [];
    const ids = new Set([...L.keys(), ...R.keys()]);
    for (const id of ids) {
      const l = L.get(id), r = R.get(id), b = base[id];
      let pick;
      if (l && r) {
        if (same(l, r)) pick = l;
        else {
          const lChanged = l.updated !== b, rChanged = r.updated !== b;
          const differ = l.title !== r.title || l.body !== r.body;
          if (lChanged && rChanged && differ) {
            const [winner, loser] = l.updated >= r.updated ? [l, r] : [r, l];
            pick = winner;
            const copyId = `${id}-c${loser.updated}`;
            if (!L.has(copyId) && !R.has(copyId) && !(tombs[copyId] >= loser.updated)) {
              const copy = { id: copyId, title: `${loser.title} (conflict copy)`, body: loser.body, updated: loser.updated };
              if (loser.folder) copy.folder = loser.folder;
              out.push(copy); conflicts.push({ id, title: winner.title, copyId });
            }
          } else if (lChanged && !rChanged) pick = l;
          else if (rChanged && !lChanged) pick = r;
          else pick = l.updated >= r.updated ? l : r;   // same content, different stamps, or no base
        }
      } else pick = l || r;

      const t = tombs[id] || 0;
      if (t >= pick.updated) continue;                  // deleted after its last edit
      if (t) delete tombs[id];                          // edited after deletion: it comes back
      out.push(pick);
    }
    for (const [id, t] of Object.entries(tombs)) if (now - t > keepTombDays * DAY) delete tombs[id];

    const newBase = {};
    for (const n of out) newBase[n.id] = n.updated;
    out.sort((a, b) => b.updated - a.updated);
    return { notes: out, tombs, base: newBase, conflicts };
  }

  /** True when two note lists hold exactly the same notes. */
  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    const m = new Map(a.map(n => [n.id, n]));
    return b.every(n => m.has(n.id) && same(m.get(n.id), n));
  }

  const api = { merge, cleanRemote, cleanNote, sameSet };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AstroSync = api;
})(typeof self !== 'undefined' ? self : this);
