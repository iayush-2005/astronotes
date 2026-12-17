import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeZip, crc32 } from './zip';

test('CRC-32 matches the standard check value', () => {
  expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
});

test('a zip of notes opens in a standard zip tool with every name and text intact', () => {
  const files = [
    { path: 'Mars.md', text: '# Mars\nRed and dusty.' },
    { path: 'Planets/Venus.md', text: 'Hot. Mangalyaan मंगलयान 🚀' },
    { path: 'Empty.md', text: '' },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'zip-')), file = join(dir, 'notes.zip');
  writeFileSync(file, makeZip(files));
  // Python's zipfile checks headers, sizes and every CRC (testzip) before we compare contents.
  const out = execFileSync('python3', ['-I', '-c', `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps([[i.filename, z.read(i).decode('utf-8')] for i in z.infolist()]))`, file], { encoding: 'utf8' });
  expect(JSON.parse(out)).toEqual(files.map(f => [f.path, f.text]));
});
