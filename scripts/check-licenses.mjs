// Fails if any package shipped to users (npm "dependencies", direct or indirect) is not under a
// permissive licence. Dev tools (Vite, TypeScript, Vitest) are not shipped, so they are listed only.
// Run: npm run licenses
import { execSync } from 'node:child_process';

const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'Zlib', 'BlueOak-1.0.0', 'Python-2.0', 'CC-BY-4.0']);
const ok = lic => typeof lic === 'string' && lic.replace(/[()]/g, '').split(/\s+(?:OR|AND)\s+/).every(p => ALLOWED.has(p.trim()));

const query = sel => JSON.parse(execSync(`npm query "${sel}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
const shipped = query('.prod').filter(p => p.name !== 'astronotes');
const bad = shipped.filter(p => !ok(typeof p.license === 'object' ? p.license?.type : p.license));

console.log(`Shipped packages: ${shipped.length}`);
for (const p of shipped) console.log(`  ${ok(p.license) ? 'ok ' : 'BAD'} ${p.name}@${p.version}  ${p.license ?? 'no licence field'}`);
const copyleft = query('.dev').filter(p => /GPL|AGPL|LGPL|SSPL|EUPL/i.test(String(p.license ?? '')));
if (copyleft.length) console.log(`Note: ${copyleft.length} dev-only tools are copyleft (not shipped): ${copyleft.map(p => p.name).join(', ')}`);
if (bad.length) { console.error(`\n${bad.length} shipped package(s) are not permissively licensed. Remove them or get approval.`); process.exit(1); }
console.log('Licence check passed.');
