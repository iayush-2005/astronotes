// Fails if any package shipped to visitors is not under a permissive licence.
// "Shipped" means its code is in the built site: every package named in dist/'s source maps, plus the
// ONNX Runtime engine copied into dist/ort/ (scripts/copy-ort.mjs). Packages that npm installs as
// dependencies but the site never contains (for example sharp, an image library transformers.js
// lists for Node.js) are listed, not failed. Without a build, every production dependency counts.
// Run: npm run licenses   (after npm run build, for the exact list)
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'Zlib', 'BlueOak-1.0.0', 'Python-2.0', 'CC-BY-4.0']);
const lic = p => typeof p.license === 'object' ? p.license?.type : p.license;
const ok = l => typeof l === 'string' && l.replace(/[()]/g, '').split(/\s+(?:OR|AND)\s+/).every(x => ALLOWED.has(x.trim()));
const query = sel => JSON.parse(execSync(`npm query "${sel}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));

const prod = query('.prod').filter(p => p.name !== 'astronotes');
let shipped, how;
const maps = existsSync('dist') ? readdirSync('dist', { recursive: true }).filter(f => String(f).endsWith('.map')) : [];
if (maps.length) {
  const dirs = new Set();
  for (const f of maps) {
    for (const src of JSON.parse(readFileSync(join('dist', String(f)), 'utf8')).sources ?? []) {
      const m = String(src).match(/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/) ;
      const full = String(src).match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
      if (m && full) dirs.add(full[1].replace(/^(\.\.\/)+/, ''));
    }
  }
  if (existsSync('dist/ort')) dirs.add('node_modules/onnxruntime-web');
  // Packages that arrive pre-bundled with libraries inside them, which source maps do not name.
  const INLINED = { 'node_modules/@huggingface/transformers': ['node_modules/@huggingface/jinja', 'node_modules/@huggingface/tokenizers'] };
  for (const [host, inner] of Object.entries(INLINED)) if (dirs.has(host)) inner.forEach(d => dirs.add(d));
  shipped = [...dirs].map(d => {
    const pj = join(d.startsWith('node_modules') ? d : d.slice(d.indexOf('node_modules')), 'package.json');
    const p = JSON.parse(readFileSync(pj, 'utf8'));
    return { name: p.name, version: p.version, license: lic(p) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  how = `in the built site (dist/ source maps and dist/ort)`;
} else {
  shipped = prod.map(p => ({ name: p.name, version: p.version, license: lic(p) }));
  how = 'npm production dependencies (no build found; run npm run build for the exact list)';
}
const bad = shipped.filter(p => !ok(p.license));
console.log(`Shipped packages, ${how}: ${shipped.length}`);
for (const p of shipped) console.log(`  ${ok(p.license) ? 'ok ' : 'BAD'} ${p.name}@${p.version}  ${p.license ?? 'no licence field'}`);
const names = new Set(shipped.map(p => p.name));
const notIn = prod.filter(p => !names.has(p.name) && !ok(lic(p)));
if (maps.length && notIn.length) console.log(`Installed but not in the site (not shipped): ${notIn.map(p => `${p.name} (${lic(p)})`).join(', ')}`);
const copyleft = query('.dev').filter(p => /GPL|AGPL|LGPL|SSPL|EUPL/i.test(String(lic(p) ?? '')));
if (copyleft.length) console.log(`Note: ${copyleft.length} dev-only tools are copyleft (not shipped): ${copyleft.map(p => p.name).join(', ')}`);
if (bad.length) { console.error(`\n${bad.length} shipped package(s) are not permissively licensed. Remove them or get approval.`); process.exit(1); }
console.log('Licence check passed.');
