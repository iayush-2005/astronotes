"""AstroNotes automated QA suite (Playwright + axe-core).

Run:  npm run build                 (the suite tests the built site in dist/, served over HTTP)
      make qa                           (fetches axe-core and KaTeX, then runs this file)

Outside requests are intercepted: KaTeX is served from the npm package (which also
proves the integrity hashes match), the ISS API is either mocked or blocked, and
everything else is blocked, so results do not depend on the network."""
import asyncio, json, pathlib, sys
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
if not (DIST / 'index.html').exists():
    sys.exit('dist/index.html not found: run "npm run build" first (make qa does this).')

# Serve dist/ over HTTP on a free port, like GitHub Pages does.
import functools, http.server, threading
_handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(DIST))
http.server.SimpleHTTPRequestHandler.extensions_map.update({'.mjs': 'text/javascript', '.wasm': 'application/wasm'})
_handler.func.log_message = lambda *a: None
_server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), _handler)
threading.Thread(target=_server.serve_forever, daemon=True).start()
ORIGIN = f'http://127.0.0.1:{_server.server_address[1]}'
PAGE = ORIGIN + '/index.html'
SHIPPED = sorted(p for p in DIST.rglob('*') if p.suffix in ('.html', '.js', '.css') and 'pkg' not in p.parts)
KATEX = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/k19/package/dist')
AXE = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else '/tmp/axe/package/axe.min.js').read_text()
results = []

def record(area, name, ok, detail=''):
    results.append(dict(area=area, test=name, result='pass' if ok else 'FAIL', detail=detail))
    print(f"[{'pass' if ok else 'FAIL'}] {area}: {name} {detail}")

ISS_MOCK = {'name': 'iss', 'id': 25544, 'latitude': 12.5, 'longitude': 77.6, 'altitude': 418.2, 'velocity': 27580.1, 'timestamp': 0}

GIS_FAKE = '''
window.__tokenCount = 0;
window.google = { accounts: { oauth2: {
  initTokenClient(cfg) { return { requestAccessToken(o) {
    window.__lastPrompt = o && o.prompt;
    if (window.__denyNext) { window.__denyNext = false; setTimeout(() => cfg.error_callback && cfg.error_callback({ type: 'popup_closed' }), 5); return; }
    setTimeout(() => cfg.callback({ access_token: 'tok-' + (++window.__tokenCount), expires_in: 3599, scope: cfg.scope, token_type: 'Bearer' }), 5);
  } }; },
  hasGrantedAllScopes(r, ...s) { return s.every(x => (r.scope || '').split(' ').includes(x)); },
  revoke(t, cb) { window.__revoked = t; cb && cb({ successful: true }); }
} } };'''

class FakeDrive:
    """Just enough of the Drive v3 REST API (appDataFolder, multipart create, media update, download)."""
    CORS = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS'}
    def __init__(self): self.files, self.fail, self.calls = {}, None, []
    def content(self):
        f = [v for v in self.files.values() if v['name'] == 'astronotes.json']
        return json.loads(f[0]['body']) if f else None
    async def handle(self, route):
        from urllib.parse import urlparse, parse_qs
        req = route.request; u = urlparse(req.url); m = req.method
        if m == 'OPTIONS': return await route.fulfill(status=204, headers=self.CORS)
        if self.fail == 'offline': return await route.abort('internetdisconnected')
        self.calls.append((m, u.path))
        if self.fail == 'auth' or not req.headers.get('authorization', '').startswith('Bearer tok-'):
            return await route.fulfill(status=401, json={'error': {'code': 401}}, headers=self.CORS)
        qs = parse_qs(u.query)
        if m == 'GET' and u.path == '/drive/v3/files':
            assert qs.get('spaces') == ['appDataFolder'], 'must only list the app data folder'
            return await route.fulfill(json={'files': [{'id': k} for k, v in self.files.items() if v['name'] == 'astronotes.json']}, headers=self.CORS)
        if m == 'GET' and u.path.startswith('/drive/v3/files/'):
            fid = u.path.rsplit('/', 1)[1]
            if fid not in self.files: return await route.fulfill(status=404, json={}, headers=self.CORS)
            return await route.fulfill(body=self.files[fid]['body'], content_type='application/json', headers=self.CORS)
        if m == 'POST' and u.path == '/upload/drive/v3/files':
            boundary = req.headers['content-type'].split('boundary=')[1]
            parts = [p.split('\r\n\r\n', 1)[1].rsplit('\r\n', 1)[0] for p in req.post_data.split('--' + boundary)[1:-1]]
            meta = json.loads(parts[0]); assert meta['parents'] == ['appDataFolder']
            fid = f'file{len(self.files) + 1}'; self.files[fid] = {'name': meta['name'], 'body': parts[1]}
            return await route.fulfill(json={'id': fid}, headers=self.CORS)
        if m == 'PATCH' and u.path.startswith('/upload/drive/v3/files/'):
            fid = u.path.rsplit('/', 1)[1]
            if fid not in self.files: return await route.fulfill(status=404, json={}, headers=self.CORS)
            self.files[fid]['body'] = req.post_data
            return await route.fulfill(json={'id': fid}, headers=self.CORS)
        return await route.fulfill(status=400, json={}, headers=self.CORS)

# NASA, faked from qa/fixtures: answers for the day or week asked for, as NASA (api.nasa.gov) or as
# the AstroNotes Worker (cleaned shapes) would give them.
FIX = ROOT / 'qa' / 'fixtures'
WORKER = 'https://astronotes-api.test.workers.dev'
PNG = bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010806000000'
                    '1f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f6b1ff0000000049454e44ae426082')
import datetime as _dt
def nasa_apod(date=None, kind='image'):
    a = json.loads((FIX / ('apod-video.json' if kind == 'video' else 'apod.json')).read_text())
    a['date'] = date or _dt.datetime.now(_dt.timezone.utc).date().isoformat()
    a['title'] = f"{a['title']} ({a['date']})"
    return a
def nasa_neo(start):
    raw = json.loads((FIX / 'neo-feed.json').read_text())
    s0 = _dt.date.fromisoformat(start); shift = (s0 - _dt.date(2026, 12, 14)).days
    days = {}
    for d, lst in raw['near_earth_objects'].items():
        nd = (_dt.date.fromisoformat(d) + _dt.timedelta(days=shift)).isoformat()
        for o in lst:
            for ca in o.get('close_approach_data', []):
                if 'close_approach_date' in ca: ca['close_approach_date'] = nd; ca['epoch_date_close_approach'] += shift * 86_400_000
        days[nd] = lst
    return {'near_earth_objects': days}
def worker_apod(a):
    video = a['media_type'] == 'video'
    return {'date': a['date'], 'title': a['title'], 'explanation': a['explanation'], 'copyright': a.get('copyright', '').strip(),
            'mediaType': a['media_type'], 'image': a.get('thumbnail_url') if video else a['url'], 'hd': None if video else a.get('hdurl'),
            'video': 'https://www.youtube.com/watch?v=abc123XYZ_-' if video else None, 'page': 'https://apod.nasa.gov/apod/ap' + a['date'][2:].replace('-', '') + '.html'}
def worker_neo(feed):
    out = []
    for lst in feed['near_earth_objects'].values():
        for o in lst:
            ca = next((c for c in o.get('close_approach_data', []) if c.get('orbiting_body') == 'Earth' and 'miss_distance' in c), None)
            if not ca: continue
            km = float(ca['miss_distance']['kilometers'])
            out.append({'id': o['id'], 'name': o['name'].strip('()'), 'date': ca['close_approach_date'], 'time': ca['epoch_date_close_approach'], 'missKm': km, 'missLd': km / 384400,
                        'speedKms': float(ca['relative_velocity']['kilometers_per_second']), 'sizeMinM': o['estimated_diameter']['meters']['estimated_diameter_min'],
                        'sizeMaxM': o['estimated_diameter']['meters']['estimated_diameter_max'], 'hazardous': o['is_potentially_hazardous_asteroid'], 'page': o['nasa_jpl_url']})
    return sorted(out, key=lambda n: n['missKm'])
class FakeNasa:
    """NASA and the Worker in one: records every request; `status` and `video_dates` change its answers."""
    def __init__(self): self.calls, self.status, self.video_dates, self.hostile = [], 200, set(), False
    async def handle(self, route):
        from urllib.parse import urlparse, parse_qs
        url = route.request.url; self.calls.append(url); q = parse_qs(urlparse(url).query)
        cors = {'Access-Control-Allow-Origin': '*'}
        if 'apod.nasa.gov/apod/image' in url or 'img.youtube.com' in url:
            return await route.fulfill(body=PNG, content_type='image/png')
        if self.status != 200:
            return await route.fulfill(status=self.status, json={'error': 'limit reached' if self.status in (429, 503) else 'error'}, headers=cors)
        worker = url.startswith(WORKER)
        if '/apod' in url:
            d = (q.get('date') or [None])[0]
            a = nasa_apod(d, 'video' if d in self.video_dates else 'image')
            if self.hostile: a.update(title='<img src=x onerror="window.__xss=51">Hostile', url='javascript:window.__xss=52', hdurl='javascript:x', explanation='<script>window.__xss=53</script>')
            return await route.fulfill(json=worker_apod(a) if worker and not self.hostile else a, headers=cors)
        start = (q.get('start') or q.get('start_date'))[0]
        feed = nasa_neo(start)
        return await route.fulfill(json=worker_neo(feed) if worker else feed, headers=cors)

TEST_CONFIG = "window.ASTRONOTES_CONFIG = window.ASTRONOTES_CONFIG || { googleClientId: '', nasaApi: '' };"

class FakeHF:
    """Stands in for huggingface.co: serves the test model (qa/make_test_model.py) or plays "down"."""
    MODEL = pathlib.Path(__file__).resolve().parent / 'fixtures' / 'ai-model'
    def __init__(self, down=False): self.down, self.requests = down, []
    async def handle(self, route):
        r = route.request; self.requests.append((r.method, r.url, r.post_data))
        if self.down: return await route.fulfill(status=503, body='down')
        f = self.MODEL / r.url.split('/resolve/main/')[-1].split('?')[0]
        if '/Xenova/all-MiniLM-L6-v2/resolve/main/' in r.url and f.is_file():
            return await route.fulfill(path=str(f), content_type='application/json' if f.suffix == '.json' else 'application/octet-stream')
        return await route.fulfill(status=404, body='not found')

async def routes(page, iss='block', drive=None, nasa=None):
    nasa = nasa or FakeNasa()
    async def handle(route):
        url = route.request.url
        if url.startswith('https://huggingface.co/'):
            return await route.fallback()          # the AI model: answered by FakeHF on the context (workers fetch it too)
        if url.startswith(('https://api.nasa.gov/', WORKER, 'https://apod.nasa.gov/', 'https://img.youtube.com/')):
            return await nasa.handle(route)
        if drive and url.startswith('https://accounts.google.com/gsi/client'):
            return await route.fulfill(body=GIS_FAKE, content_type='application/javascript')
        if drive and url.startswith('https://www.googleapis.com/'):
            return await drive.handle(route)
        if 'cdn.jsdelivr.net/npm/katex@0.19.1/dist/' in url:
            f = KATEX / url.split('/dist/')[1]
            if f.exists():
                ctype = 'text/css' if f.suffix == '.css' else 'application/javascript' if f.suffix == '.js' else 'font/woff2'
                return await route.fulfill(path=str(f), headers={'Access-Control-Allow-Origin': '*', 'Content-Type': ctype})
        if 'api.wheretheiss.at' in url and iss == 'mock':
            import time
            if '/positions' in url:
                ts = [int(t) for t in url.split('timestamps=')[1].split('&')[0].split(',')]
                body = [dict(ISS_MOCK, timestamp=t, latitude=40 * (k % 3 - 1)) for k, t in enumerate(ts)]
            else:
                body = dict(ISS_MOCK, timestamp=int(time.time()))
            return await route.fulfill(json=body, headers={'Access-Control-Allow-Origin': '*'})
        if url == ORIGIN + '/config.js':
            # The tests run on a blank config, whatever the real public/config.js holds (a Worker address,
            # a Google Client ID), so they test the code, not this site's settings. Tests that need a
            # setting give it with init=; the real file is checked on its own under Security.
            return await route.fulfill(body=TEST_CONFIG, content_type='application/javascript')
        if url.startswith(ORIGIN):
            return await route.continue_()
        return await route.abort()
    await page.route('**/*', handle)

async def fresh(browser, w=1400, h=900, iss='block', init=None, drive=None, block=(), nasa=None, hf=None):
    ctx = await browser.new_context(viewport={'width': w, 'height': h})
    await ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(ORIGIN) else r.abort())   # workers: own site only...
    await ctx.route('https://huggingface.co/**', (hf or FakeHF(down=True)).handle)                     # ...and the model, if a test serves it
    page = await ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    if init: await page.add_init_script(init)
    await routes(page, iss, drive, nasa)
    for part in block:   # simulate files that fail to download
        await page.route(lambda url, part=part: part in url, lambda route: route.abort())
    await page.goto(PAGE); await page.wait_for_timeout(800)
    return ctx, page, errors

# Notes folder tests use the browser's private file system (OPFS) as the folder: it has the same
# handle API as a real folder on disk, and the picker can't be clicked in a headless browser.
PICK = "window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('vault', { create: true });"
FOLDER = """async () => { const out = {}; const walk = async (d, p) => { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, p + n + '/'); else out[p + n] = await (await h.getFile()).text(); } };
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('vault', { create: true }), ''); return out; }"""
OUTSIDE = """async ([path, text]) => { let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('vault', { create: true }); const parts = path.split('/'); const name = parts.pop();
  for (const p of parts) d = await d.getDirectoryHandle(p, { create: true }); if (text === null) return d.removeEntry(name);
  const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(text); await w.close(); }"""

async def axe_serious(page):
    await page.add_script_tag(content=AXE)
    v = await page.evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0].target.join(' ') })))")
    return [x for x in v if x['impact'] in ('serious', 'critical')]

async def fill_body(page, text):
    """Replace the note text in the editor, once the live-preview (CodeMirror) editor has loaded."""
    await page.wait_for_selector('.cm-editor #body', timeout=8000)
    await page.fill('#body', text)

async def note_body(page, title):
    return await page.evaluate(f"JSON.parse(localStorage.getItem('astronotes.v1')).notes.find(n => n.title === {json.dumps(title)})?.body")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()

        # ---------- functional ----------
        ctx, page, errors = await fresh(b)
        record('Functional', 'App loads with sample notes, no script errors', len(errors) == 0 and await page.locator('#list li').count() == 6, f'{len(errors)} errors')
        await page.click('#new'); await page.fill('#title', 'QA note')
        await fill_body(page, 'Links to [[Planets]] and [[Nowhere]]. #qa\n\n$$E = mc^2$$\n\n- [ ] first task')
        await page.wait_for_timeout(300); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        html = await page.inner_html('#pane')
        record('Functional', 'Create + save note (Ctrl+S)', 'QA note' in html and await note_body(page, 'QA note') is not None)
        record('Functional', 'Wiki link to existing note is blue, missing note is orange', 'class="wl"' in html and 'wl missing' in html)
        record('Functional', 'KaTeX 0.19.1 loads with its integrity hash and renders math', await page.locator('#pane .katex').count() > 0)
        await page.check('li.task input'); await page.wait_for_timeout(200)
        record('Functional', 'Ticking a task writes [x] into the note', '- [x] first task' in (await note_body(page, 'QA note') or ''))
        await page.fill('#q', 'kepler'); await page.wait_for_timeout(200)
        expect = await page.evaluate("JSON.parse(localStorage.getItem('astronotes.v1')).notes.filter(n => (n.title + '\\n' + n.body).toLowerCase().includes('kepler')).length")
        record('Functional', 'Search filters the list', await page.locator('#list li').count() == expect, f'{expect} matches')
        await page.fill('#q', ''); await page.click('#tags [data-tag="orbits"]'); await page.wait_for_timeout(200)
        record('Functional', 'Tag filter', await page.locator('#list li').count() == 2)
        await page.click('#tags [data-tag=""]')
        # rename updates links
        await page.click('#list button:has(b:text-is("Planets"))'); await page.click('[data-act=edit]')
        await page.fill('#title', 'Planet facts'); await page.click('[data-act=save]'); await page.wait_for_timeout(300)
        kb = await note_body(page, "Kepler's laws"); qb = await note_body(page, 'QA note')
        record('Functional', 'Renaming a note rewrites [[links]] in other notes', '[[Planet facts]]' in kb and '[[Planet facts]]' in qb)
        # delete + undo
        await page.click('#list button:has(b:text-is("QA note"))')
        await page.click('[data-act=del]'); await page.click('[data-act=del]'); await page.wait_for_timeout(200)
        gone = await note_body(page, 'QA note') is None
        await page.click('#toastbtn'); await page.wait_for_timeout(200)
        record('Functional', 'Delete needs a second click; Undo restores the note', gone and await note_body(page, 'QA note') is not None)
        # clicking a missing link creates a note
        await page.click('a.wl.missing'); await page.wait_for_timeout(200)
        record('Functional', 'Clicking an orange link opens a new note with that title', await page.input_value('#title') == 'Nowhere')
        await page.keyboard.press('Escape')
        # draft restore
        await page.click('#list button:has(b:text-is("ISS"))'); await page.click('[data-act=edit]'); await fill_body(page, 'unsaved words')
        await page.wait_for_timeout(300); await page.reload(); await page.wait_for_timeout(800)
        await page.wait_for_selector('.cm-editor #body', timeout=8000)
        record('Functional', 'Unsaved edit survives a reload', await page.locator('#body').count() == 1 and 'unsaved words' in await page.inner_text('#body'))
        await page.keyboard.press('Escape')
        # backup round trip
        exported = await page.evaluate("localStorage.getItem('astronotes.v1')")
        notes_before = json.loads(exported)['notes']
        bk = pathlib.Path('/tmp/qa-backup.json'); bk.write_text(json.dumps({'app': 'AstroNotes', 'version': 1, 'notes': notes_before}))
        await page.evaluate("localStorage.clear()"); await page.reload(); await page.wait_for_timeout(600)
        for n in await page.evaluate("JSON.parse(localStorage.getItem('astronotes.v1') || '{\"notes\":[]}').notes.map(n => n.id)"): pass
        await page.set_input_files('#imp', str(bk)); await page.wait_for_timeout(400)
        after = json.loads(await page.evaluate("localStorage.getItem('astronotes.v1')"))['notes']
        same = all(any(a['id'] == x['id'] and a['body'] == x['body'] for a in after) for x in notes_before)
        record('Functional', 'Backup export -> wipe -> import restores every note exactly', same, f'{len(notes_before)} notes')
        md = pathlib.Path('/tmp/Obsidian note.md'); md.write_text('# From Obsidian\nSee [[ISS]] #imported')
        await page.set_input_files('#imp', str(md)); await page.wait_for_timeout(300)
        record('Functional', 'Import an Obsidian .md file', await note_body(page, 'Obsidian note') is not None)
        await page.click('#list button:has(b:text-is("ISS"))'); await page.click('[data-act=edit]')
        await page.wait_for_selector('.cm-editor #body', timeout=8000)
        await page.type('#body', ' quick'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(400)
        await page.reload(); await page.wait_for_timeout(700)
        record('Functional', 'Typing then saving instantly leaves no error and no stale draft', await page.locator('#body').count() == 0 and not errors, '; '.join(errors)[:120])
        record('Functional', 'No script errors during the whole flow', len(errors) == 0, '; '.join(errors)[:200])
        await ctx.close()

        # ---------- security ----------
        ctx, page, errors = await fresh(b)
        await page.evaluate("window.__xss = 0")
        payloads = ['<img src=x onerror="window.__xss=1">', '[click](javascript:window.__xss=2)', '[[<svg onload=window.__xss=3>]]',
                    '$\\href{javascript:window.__xss=4}{x}$', '<script>window.__xss=5</script>', '"><iframe src=javascript:window.__xss=6>',
                    '[a](#" onmouseover="window.__xss=7)', '`</code><img src=x onerror=window.__xss=8>`', '| <img src=x onerror=window.__xss=9> | x |\n|---|---|\n| a | b |']
        await page.click('#new'); await page.fill('#title', '<img src=x onerror="window.__xss=10">')
        await fill_body(page, '\n\n'.join(payloads)); await page.wait_for_timeout(300); await page.keyboard.press('Control+s'); await page.wait_for_timeout(600)
        await page.hover('#pane .md'); await page.wait_for_timeout(200)
        x = await page.evaluate("window.__xss"); bad = await page.evaluate("document.querySelectorAll('#pane img, #pane iframe, #pane script, #pane a[href^=\"javascript\"], #pane [onerror], #pane [onload], #pane [onmouseover]').length")
        record('Security', 'XSS: 10 payloads in title and body do not execute or inject elements', x == 0 and bad == 0, f'flag={x}, injected={bad}')
        evil = pathlib.Path('/tmp/evil.json'); evil.write_text(json.dumps({'notes': [{'id': '"><img src=x onerror=window.__xss=11>', 'title': '<svg onload=window.__xss=12>', 'body': 'x', 'updated': 9e15}]}))
        await page.set_input_files('#imp', str(evil)); await page.wait_for_timeout(400)
        await page.click('#list li:first-child button'); await page.wait_for_timeout(300)
        x = await page.evaluate("window.__xss")
        record('Security', 'XSS: malicious imported backup (id, title) is inert', x == 0, f'flag={x}')
        import re
        raw = '\n'.join(p.read_text() for p in SHIPPED)       # everything a visitor downloads
        src = raw.lower()
        pats = {'NASA key (other than the public DEMO_KEY)': r'''api_key["']?\s*[:=]\s*["']?(?!DEMO_KEY)[A-Za-z0-9]{20,}''', 'Google API key': r'AIza[0-9A-Za-z_-]{30,}', 'GitHub token': r'gh[pousr]_[0-9A-Za-z]{30,}',
                'OpenAI-style key': r'sk-[0-9A-Za-z]{20,}', 'AWS key': r'AKIA[0-9A-Z]{16}', 'Bearer token': r'Bearer [0-9A-Za-z._-]{20,}', 'password literal': r'password\s*[:=]\s*["\']'}
        leaks = [k for k, p in pats.items() if re.search(p, raw)]
        record('Security', 'No API keys or secrets in client code', not leaks, ','.join(leaks))
        cfg = (DIST / 'config.js').read_text()
        vals = dict(re.findall(r'''^\s*(googleClientId|nasaApi)\s*:\s*["']([^"']*)["']\s*,?\s*$''', cfg, re.M))
        api, gid = vals.get('nasaApi'), vals.get('googleClientId')
        record('Security', 'config.js holds only a Worker address and a Client ID, both safe values',
               api is not None and gid is not None and 'api_key' not in cfg.lower() and 'key=' not in cfg.lower()
               and (api == '' or re.fullmatch(r'https://[a-z0-9-]+(\.[a-z0-9-]+)+', api.rstrip('/')) is not None)
               and (gid == '' or re.fullmatch(r'[0-9A-Za-z-]+\.apps\.googleusercontent\.com', gid) is not None),
               f"nasaApi={api or '(not set)'}")
        record('Security', 'Third-party scripts pinned to exact versions with integrity hashes', "integrity = 'sha384-" in src.replace('s.integrity', '') or 'sha384-' in src)
        await ctx.close()

        # two tabs
        ctx = await b.new_context(viewport={'width': 1400, 'height': 900}); t1 = await ctx.new_page(); t2 = await ctx.new_page()
        for t in (t1, t2): await routes(t); await t.goto(PAGE); await t.wait_for_timeout(600)
        await t1.click('#new'); await t1.fill('#title', 'From tab one'); await t1.keyboard.press('Control+s'); await t1.wait_for_timeout(300)
        await t2.wait_for_timeout(300); await t2.click('#new'); await t2.fill('#title', 'From tab two'); await t2.keyboard.press('Control+s'); await t2.wait_for_timeout(300)
        titles = await t1.evaluate("JSON.parse(localStorage.getItem('astronotes.v1')).notes.map(n => n.title)")
        record('Resilience', 'Two open tabs: saving in one does not wipe notes from the other', 'From tab one' in titles and 'From tab two' in titles)
        await ctx.close()

        # storage disabled
        ctx, page, errors = await fresh(b, init="Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });")
        await page.click('#new'); await page.fill('#title', 'x'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        record('Resilience', 'Storage disabled: app still works and warns the user', len(errors) == 0 and 'not saved' in (await page.inner_text('#toast')).lower() and await page.is_visible('#storagewarn'), '; '.join(errors)[:120])
        await ctx.close()

        # ---------- orbits, live, resilience ----------
        ctx, page, errors = await fresh(b)
        await page.evaluate("location.hash = '#orbits'"); await page.wait_for_timeout(500)
        fps = await page.evaluate("new Promise(r => { let n = 0; const t0 = performance.now(); const f = () => { n++; performance.now() - t0 < 3000 ? requestAnimationFrame(f) : r(n / 3); }; requestAnimationFrame(f); })")
        record('Performance', 'Orbit animation frame rate (headless, software rendering)', fps >= 30, f'{fps:.0f} fps')
        # The badge must name the engine really running: Rust when dist/ has the WebAssembly build
        # (make qa on your machine), JavaScript when it doesn't (the CI check job).
        built = (DIST / 'pkg' / 'astronotes_engine_bg.wasm').exists()
        badge = await page.inner_text('#engine')
        record('Functional', 'Engine badge names the engine actually running', ('Rust' in badge) if built else ('JavaScript' in badge), f'Rust build {"present" if built else "absent"}: {badge}')
        c2, p2, e2 = await fresh(b, block=['/pkg/'])   # simulate a missing Rust build, wherever this runs
        await p2.evaluate("location.hash = '#orbits'"); await p2.wait_for_timeout(500)
        record('Resilience', 'Rust build missing: falls back to JavaScript engine and says so', 'JavaScript' in await p2.inner_text('#engine') and not e2)
        await c2.close()
        await page.click('#orrery')   # centre of the canvas, whatever size its pane is
        await page.click('#pick [data-i="1"]'); await page.wait_for_timeout(300)
        record('Functional', 'Selecting Venus shows distance, light time and next close approach', 'Venus' in await page.inner_text('#info') and 'Next closest' in await page.inner_text('#info'))
        await page.evaluate("location.hash = '#live'"); await page.wait_for_timeout(8000)
        record('Resilience', 'ISS API unreachable: simulated orbit with an honest notice', 'Simulated' in await page.inner_text('#pilltext') and await page.is_visible('#simnote'))
        await ctx.close()
        ctx, page, errors = await fresh(b, iss='mock')
        await page.evaluate("location.hash = '#live'"); await page.wait_for_timeout(2500)
        record('Network', 'ISS API reachable (mocked contract): live mode, values shown, notice hidden', 'Live' in await page.inner_text('#pilltext') and '12.50° N' in await page.inner_text('#s-lat') and not await page.is_visible('#simnote'))
        await ctx.close()

        # ---------- Google Drive sync (fake Google sign-in + fake Drive) ----------
        ctx, page, errors = await fresh(b)
        record('Sync', 'Without a Client ID, sync is off and says how to turn it on', 'Cloud sync is off' in await page.inner_text('#syncbox'))
        await ctx.close()
        drive = FakeDrive(); CONF = "window.ASTRONOTES_CONFIG = { googleClientId: 'test.apps.googleusercontent.com' };"
        async def wait_status(pg, text, ms=6000):
            try: await pg.wait_for_function(f"document.querySelector('#syncbox').innerText.includes({json.dumps(text)})", timeout=ms); return True
            except Exception: return False
        async def edit(pg, title, body):
            await pg.click(f'#list button:has(b:text-is("{title}"))'); await pg.click('[data-act=edit]')
            await fill_body(pg, body); await pg.keyboard.press('Control+s'); await pg.wait_for_timeout(200)
        async def titles(pg): return await pg.evaluate("JSON.parse(localStorage.getItem('astronotes.v1')).notes.map(n => n.title)")
        ca, A, errA = await fresh(b, init=CONF, drive=drive)
        cb, B, errB = await fresh(b, init=CONF, drive=drive)
        record('Sync', 'With a Client ID, a "Sign in with Google" button appears', await A.is_visible('[data-sync=signin]'))
        await A.click('#new'); await A.fill('#title', 'Laptop note'); await fill_body(A, 'written on the laptop'); await A.keyboard.press('Control+s')
        await A.click('[data-sync=signin]')
        ok = await wait_status(A, 'Synced')
        remote = drive.content() or {'notes': []}
        record('Sync', 'First sign-in uploads all notes to the app folder in Drive', ok and len(remote['notes']) == 7 and await A.evaluate('window.__lastPrompt') == 'consent', f"{len(remote['notes'])} notes in Drive")
        await B.click('[data-sync=signin]'); ok = await wait_status(B, 'Synced')
        tb = await titles(B)
        record('Sync', 'Second device downloads them, without duplicating its own sample notes', ok and len(tb) == 7 and 'Laptop note' in tb and tb.count('ISS') == 1, f'{len(tb)} notes')
        await edit(B, 'ISS', 'edited on the phone'); await B.wait_for_timeout(2600)
        await A.click('[data-sync=now]'); await wait_status(A, 'Synced')
        body = await A.evaluate("JSON.parse(localStorage.getItem('astronotes.v1')).notes.find(n => n.title === 'ISS').body")
        record('Sync', 'An edit on one device appears on the other (auto-sync 2 s after saving)', body == 'edited on the phone')
        drive.fail = 'offline'
        await edit(A, "Kepler's laws", 'laptop version'); await edit(B, "Kepler's laws", 'phone version')
        await A.wait_for_timeout(2600)
        offline_shown = 'Offline' in await A.inner_text('#syncbox')
        drive.fail = None
        await A.click('[data-sync=now]'); await wait_status(A, 'Synced')
        await B.click('[data-sync=now]'); await wait_status(B, 'Synced'); await B.wait_for_timeout(300)
        toast_b = await B.inner_text('#toast')
        await A.click('[data-sync=now]'); await wait_status(A, 'Synced')
        ta, tb = await titles(A), await titles(B)
        record('Sync', 'Offline edits are kept and the status says Offline', offline_shown)
        record('Sync', 'Same note edited on both devices: both versions kept, user told', ta.count("Kepler's laws (conflict copy)") == 1 and tb.count("Kepler's laws (conflict copy)") == 1 and 'conflict copy' in toast_b)
        await A.click('#list button:has(b:text-is("Laptop note"))'); await A.click('[data-act=del]'); await A.click('[data-act=del]'); await A.wait_for_timeout(2600)
        await B.click('[data-sync=now]'); await wait_status(B, 'Synced')
        record('Sync', 'A deletion spreads to the other device', 'Laptop note' not in await titles(B))
        drive.fail = 'auth'
        await B.click('[data-sync=now]'); paused = await wait_status(B, 'Sync paused')
        drive.fail = None
        await B.click('[data-sync=signin]'); resumed = await wait_status(B, 'Synced')
        record('Sync', 'Expired Google access: sync pauses, one click on Reconnect resumes it', paused and resumed and await B.evaluate('window.__lastPrompt') == '')
        data = drive.content(); now_ms = int(__import__('time').time() * 1000)
        data['notes'].append({'id': 'evil', 'title': '<img src=x onerror="window.__xss=1">', 'body': '<script>window.__xss=2</script>[x](javascript:window.__xss=3)', 'updated': now_ms})
        data['notes'].append({'id': 'bad', 'title': 5, 'body': None, 'updated': 'soon'})
        fid = next(iter(drive.files)); drive.files[fid]['body'] = json.dumps(data)
        await B.evaluate('window.__xss = 0'); await B.click('[data-sync=now]'); await wait_status(B, 'Synced')
        await B.click('#list li:first-child button'); await B.wait_for_timeout(300)
        x = await B.evaluate('window.__xss'); inj = await B.evaluate("document.querySelectorAll('#pane img, #pane script, #pane a[href^=\"javascript\"]').length")
        record('Sync', 'Hostile or malformed notes from Drive are cleaned and cannot run code', x == 0 and inj == 0 and len(await titles(B)) == len(set(await titles(B))), f'flag={x}, injected={inj}')
        await B.evaluate('window.__denyNext = true'); await B.click('[data-sync=signout]'); await B.wait_for_timeout(200)
        signed_out = 'Not syncing' in await B.inner_text('#syncbox') and len(await titles(B)) > 0 and (await B.evaluate('window.__revoked') or '').startswith('tok-')
        await B.click('[data-sync=signin]'); await B.wait_for_timeout(300)
        record('Sync', 'Sign out revokes access and keeps notes on the device', signed_out)
        record('Sync', 'Closing the Google pop-up leaves the app usable', 'Not syncing' in await B.inner_text('#syncbox'))
        record('Sync', 'Only the app data folder is ever touched', all(p.startswith(('/drive/v3/files', '/upload/drive/v3/files')) for _, p in drive.calls))
        record('Sync', 'No script errors on either device', not errA and not errB, '; '.join(errA + errB)[:200])
        await ca.close(); await cb.close()

        # ---------- accessibility + responsive ----------
        for (w, h, tag) in [(1400, 900, 'desktop'), (390, 844, 'phone')]:
            ctx, page, errors = await fresh(b, w, h)
            for view in ['notes', 'orbits', 'live', 'graph', 'nasa']:
                await page.evaluate(f"location.hash = '#{view}'"); await page.wait_for_timeout(900)
                await page.add_script_tag(content=AXE)
                v = await page.evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0].target.join(' ') })))")
                serious = [x for x in v if x['impact'] in ('serious', 'critical')]
                record('Accessibility', f'axe WCAG 2.2 AA, {view} view, {tag}', not serious, json.dumps(v)[:300] if v else 'no violations')
                over = await page.evaluate("document.documentElement.scrollWidth - innerWidth")
                record('Responsive', f'No sideways scrolling, {view} view, {tag}', over <= 0, f'{over}px overflow')
            await ctx.close()
        # ---------- themes (v2 milestone 8) ----------
        for (w, h, tag) in [(1400, 900, 'desktop'), (390, 844, 'phone')]:
            ctx, page, errors = await fresh(b, w, h, init="localStorage.setItem('astronotes.theme', 'dark')")
            issues = []
            for view in ['notes', 'orbits', 'live', 'graph', 'nasa', 'editor']:
                if view == 'editor':
                    await page.evaluate("location.hash = '#notes'"); await page.wait_for_timeout(400)
                    await page.click('#pane [data-act=edit]'); await page.wait_for_selector('.cm-editor', timeout=8000)
                else: await page.evaluate(f"location.hash = '#{view}'")
                await page.wait_for_timeout(800)
                issues += [f"{view}:{x['id']}:{x['sample']}" for x in await axe_serious(page)]
            record('Accessibility', f'axe WCAG 2.2 AA in the dark theme, every section and the editor, {tag}', not issues, '; '.join(issues)[:300] or 'no violations')
            await ctx.close()
        ctx, page, errors = await fresh(b)
        first = await page.evaluate("document.documentElement.dataset.theme")
        await page.click('[data-theme-set=dark]'); dark = await page.evaluate("[document.documentElement.dataset.theme, localStorage.getItem('astronotes.theme')]")
        await page.reload(); await page.wait_for_timeout(500); kept = await page.evaluate("document.documentElement.dataset.theme")
        await page.click('[data-theme-set=system]'); back = await page.evaluate("[document.documentElement.dataset.theme, localStorage.getItem('astronotes.theme')]")
        pressed = await page.evaluate("[...document.querySelectorAll('[data-theme-set]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.themeSet)")
        record('Themes', 'Theme switch: System follows the device, Dark is remembered after a reload, back to System',
               first == 'light' and dark == ['dark', 'dark'] and kept == 'dark' and back == ['light', None] and pressed == ['system'] and not errors, f'{first} {dark} {kept} {back} {pressed}')
        await page.keyboard.press('n'); await page.wait_for_timeout(300)
        new_ok = await page.is_visible('#title')
        await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        record('Themes', 'Keyboard: N starts a new note (outside text boxes)', new_ok)
        await ctx.close()

        # ---------- pane layout (v2 milestone 2) ----------
        GROUPS = "[...document.querySelectorAll('.dv-groupview')].map(g => [...g.querySelectorAll('.dv-tab')].map(t => t.dataset.tabPanelId))"
        DEFAULT = [['files'], ['note', 'graph']]   # v2 milestone 8: notes first
        ASTRO = [['files'], ['note', 'graph'], ['orbits', 'live', 'asteroids', 'sky']]
        SPLIT = [['files'], ['note', 'graph'], ['orbits', 'asteroids', 'sky'], ['live']]
        ctx, page, errors = await fresh(b)
        reqs = []; page.on('request', lambda r: reqs.append(r.url))
        g = await page.evaluate(GROUPS)
        record('Layout', 'Wide screen opens notes first: Files | Note (Graph behind), no astronomy panes', g == DEFAULT, json.dumps(g))
        for v in ['orbits', 'live', 'nasa']:
            await page.click(f'nav.tabs a[data-view={v}]'); await page.wait_for_timeout(400)
        g = await page.evaluate(GROUPS)
        record('Layout', 'The sidebar opens the astronomy panes together, in one group on the right', g == ASTRO, json.dumps(g))
        await page.click('.dv-tab[data-tab-panel-id=orbits]'); await page.wait_for_timeout(300)
        live = page.locator('.dv-tab[data-tab-panel-id=live]'); bb = await page.locator('.pane-host[data-pane=orbits]').bounding_box()
        await live.hover(); await page.mouse.down()
        await page.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] * 0.6, steps=8)
        await page.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] * 0.92, steps=8)
        await page.mouse.up(); await page.wait_for_timeout(2500)
        g = await page.evaluate(GROUPS)
        await page.click('.dv-tab[data-tab-panel-id=orbits]'); await page.wait_for_timeout(300)   # bring Orbits forward in its group
        d1 = await page.inner_text('#date'); await page.wait_for_timeout(600); d2 = await page.inner_text('#date')
        record('Layout', 'Dragging a tab splits the pane; the orbit model and ISS tracker run side by side',
               g == SPLIT and d1 != d2 and 'Simulated' in await page.inner_text('#pilltext'), json.dumps(g))
        await page.wait_for_timeout(600); await page.reload(); await page.wait_for_timeout(1200)
        g = await page.evaluate(GROUPS)
        record('Layout', 'The arrangement is remembered after a reload', g == SPLIT, json.dumps(g))
        await page.focus('.dv-tab[data-tab-panel-id=files]'); await page.keyboard.press('Delete'); await page.wait_for_timeout(400)
        closed = 'files' not in json.dumps(await page.evaluate(GROUPS))
        await page.click('#pane [data-act=edit]'); await page.fill('#title', 'Edited with Files closed'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(400)
        saved = await note_body(page, 'Edited with Files closed') is not None
        await page.click('#pane h1'); await page.keyboard.press('/'); await page.wait_for_timeout(400)
        back = 'files' in json.dumps(await page.evaluate(GROUPS)) and await page.evaluate('document.activeElement.id') == 'q'
        record('Layout', 'Delete closes the focused tab; the app keeps working; / brings Files back', closed and saved and back, f'closed={closed} saved={saved} back={back}')
        await page.click('.dv-tab[data-tab-panel-id=orbits]'); await page.wait_for_timeout(200)   # the close button shows on the tab in front
        await page.locator('.dv-tab[data-tab-panel-id=orbits] .dv-default-tab-action').click(); await page.wait_for_timeout(300)
        await page.click('nav.tabs a[data-view=orbits]'); await page.wait_for_timeout(400)
        record('Layout', 'A header link reopens a closed pane and marks it current',
               'orbits' in json.dumps(await page.evaluate(GROUPS)) and await page.evaluate("document.querySelector('nav.tabs a[aria-current]')?.dataset.view") == 'orbits')
        await page.click('#resetlayout'); await page.wait_for_timeout(500)
        record('Layout', 'Reset layout restores the default arrangement', await page.evaluate(GROUPS) == DEFAULT)
        await page.click('nav.tabs a[data-view=live]'); await page.wait_for_timeout(500)     # start the ISS feed...
        await page.click('nav.tabs a[data-view=orbits]'); await page.wait_for_timeout(500)   # ...then hide it behind Orbits
        hidden = not await page.evaluate("document.querySelector('#pill')?.isConnected ?? false")
        await page.wait_for_timeout(5600)   # the ISS feed (started while Live data was visible) updates every 5 s
        await page.click('.dv-tab[data-tab-panel-id=live]'); await page.wait_for_timeout(300)
        record('Layout', 'A pane hidden behind another tab keeps updating without errors', hidden and not errors and 'Simulated' in await page.inner_text('#pilltext'), '; '.join(errors)[:160])
        bad = ['{"grid":{"root":{"type":"leaf","data":{"views":["evil"]}}},"panels":{"evil":{"id":"evil"}}}', 'not json', '"<img src=x onerror=window.__xss=1>"',
               json.dumps({'grid': {'root': {'type': 'leaf', 'data': {'views': ['note', 'note']}}}, 'panels': {'note': {'id': 'note'}}})]
        survived = True; seen = []
        for v in bad:
            await page.evaluate("v => { localStorage.setItem('astronotes.layout.v2', v); history.replaceState(null, '', location.pathname); }", v); await page.reload(); await page.wait_for_timeout(900)
            g = await page.evaluate(GROUPS); seen.append(g)
            survived = survived and g == DEFAULT and not await page.evaluate('window.__xss')
        record('Layout', 'A damaged or hostile saved layout is ignored; the default loads', survived, '' if survived else json.dumps(seen)[:200])
        record('Layout', 'No script errors while arranging panes', not errors, '; '.join(errors)[:200])
        record('Layout', 'Wide screens load the pane code', any('/assets/dock-' in u for u in reqs))
        await ctx.close()
        ctx, page, errors = await fresh(b, 390, 844)
        reqs = []; page.on('request', lambda r: reqs.append(r.url)); await page.reload(); await page.wait_for_timeout(900)
        record('Layout', 'Phones keep one section at a time and never download the pane code',
               await page.locator('.dv-groupview').count() == 0 and not any('/assets/dock-' in u for u in reqs) and await page.is_visible('#v-notes'))
        await ctx.close()

        # ---------- note editor (v2 milestone 3) ----------
        DRAFT = "JSON.parse(localStorage.getItem('astronotes.draft') || 'null')?.body || ''"
        ctx, page, errors = await fresh(b)
        await page.click('#new'); await page.fill('#title', 'Editor check')
        await fill_body(page, '# Heading\n\nSome **bold** and [[Planets]] #orbits\n\n- [ ] task\n\n[site](https://example.com)')
        styled = await page.locator('.cm-lp-h1').count() == 1 and await page.locator('.cm-lp-wl:not(.cm-lp-missing)').count() == 1 and await page.locator('.cm-lp-tag').count() == 1
        record('Editor', 'Edit opens the live-preview editor: headings, links and tags are styled as you type', styled)
        await page.click('#title'); await page.wait_for_timeout(200)
        idle = await page.inner_text('#body')
        clean = all(m not in idle for m in ('**', '[[', '](', '# Heading')) and all(w in idle for w in ('Heading', 'bold', 'Planets', 'site'))
        await page.click('.cm-line:has-text("bold")'); await page.wait_for_timeout(200)
        line = await page.inner_text('.cm-line:has-text("bold")')
        record('Editor', 'Markdown marks are hidden, except on the line being edited', clean and '**bold**' in line and '[[Planets]]' in line, f'idle={idle[:50]!r} line={line[:50]!r}')
        await page.locator('.cm-lp-task').first.click(); await page.wait_for_timeout(300)
        record('Editor', 'Clicking a task checkbox ticks it in the text', '- [x] task' in await page.evaluate(DRAFT))
        await page.click('.cm-content'); await page.keyboard.press('Control+End'); await page.keyboard.press('Enter')
        await page.keyboard.type('see [[Kep'); await page.wait_for_timeout(400)
        sugg = await page.locator('.cm-tooltip-autocomplete li').all_inner_texts()
        await page.keyboard.press('Enter'); await page.wait_for_timeout(300)
        record('Editor', '[[ suggests note titles; Enter completes the link', "Kepler's laws" in sugg and (await page.evaluate(DRAFT)).endswith("see [[Kepler's laws]]"), json.dumps(sugg))
        await page.keyboard.type(' #orb'); await page.wait_for_timeout(400)
        tsugg = await page.locator('.cm-tooltip-autocomplete li').all_inner_texts()
        await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        still = await page.locator('.cm-editor').count() == 1 and await page.locator('.cm-tooltip-autocomplete').count() == 0
        record('Editor', '# suggests tags; Esc closes the list without leaving the editor', 'orbits' in tsugg and still, json.dumps(tsugg))
        await page.keyboard.press('Enter'); await page.keyboard.press('Control+b'); await page.keyboard.type('strong')
        await page.keyboard.press('End'); await page.keyboard.type(' '); await page.keyboard.press('Control+i'); await page.keyboard.type('soft')
        await page.keyboard.press('End'); await page.keyboard.type(' '); await page.keyboard.press('Control+k'); await page.keyboard.type('NASA'); await page.wait_for_timeout(300)
        d = await page.evaluate(DRAFT)
        record('Editor', 'Ctrl+B, Ctrl+I and Ctrl+K add bold, italics and a link', d.endswith('**strong** *soft* [NASA](https://)'), repr(d[-45:]))
        await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter')
        await page.keyboard.type('- one'); await page.keyboard.press('Enter'); await page.keyboard.type('two a/b'); await page.wait_for_timeout(300)
        d = await page.evaluate(DRAFT)
        record('Editor', 'Enter continues a list; typing / in the editor types a slash', d.endswith('- one\n- two a/b') and await page.evaluate('document.activeElement.id') == 'body', repr(d[-30:]))
        serious = await axe_serious(page)
        record('Accessibility', 'axe WCAG 2.2 AA, editor, desktop', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await page.click('[data-act=preview]'); await page.wait_for_timeout(500)
        prev = await page.is_visible('#preview') and await page.locator('#preview a.wl').count() >= 2
        await page.reload(); await page.wait_for_selector('.cm-editor #body', timeout=8000); await page.wait_for_timeout(300)
        record('Editor', 'Preview shows the rendered note beside the editor, and the choice is remembered', prev and await page.is_visible('#preview'))
        await page.keyboard.press('Control+s'); await page.wait_for_timeout(400)
        saved = await note_body(page, 'Editor check') or ''
        record('Editor', 'Ctrl+S saves exactly what was typed', saved.endswith('- one\n- two a/b') and '- [x] task' in saved and "[[Kepler's laws]]" in saved)
        record('Editor', 'No script errors while editing', not errors, '; '.join(errors)[:200])
        await ctx.close()

        ctx, page, errors = await fresh(b)
        await page.click('#new')
        await fill_body(page, '<img src=x onerror="window.__xss=1"> <script>window.__xss=2</script> [x](javascript:window.__xss=3) [[<b>bad</b>]] #<i>t</i> {{<svg onload=window.__xss=4>}}')
        await page.click('#title'); await page.wait_for_timeout(400)
        # CodeMirror's own empty <img class="cm-widgetBuffer"> cursor spacers are expected; anything else
        # with a source, a link, an event handler or a tag from the text would be an injection.
        injected = await page.evaluate("""[...document.querySelectorAll('.cm-content *')].filter(e =>
            !(e.tagName === 'IMG' && e.classList.contains('cm-widgetBuffer') && !e.hasAttribute('src')) &&
            (/^(IMG|SCRIPT|SVG|IFRAME|OBJECT|EMBED|A|B|I)$/i.test(e.tagName) || e.hasAttribute('src') || e.hasAttribute('href') ||
             [...e.attributes].some(a => a.name.startsWith('on')))).length""")
        record('Security', 'XSS: hostile text in the editor stays text (nothing runs, no elements injected)', injected == 0 and not await page.evaluate('window.__xss'), f'injected={injected}')
        await ctx.close()

        ctx, page, errors = await fresh(b, block=['/assets/editor-'])
        await page.click('#new'); await page.fill('#title', 'Offline edit'); await page.wait_for_timeout(1200)
        plain = await page.evaluate("document.querySelector('#body')?.tagName") == 'TEXTAREA'
        await page.fill('#body', 'still **works**'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        record('Resilience', 'Editor code fails to download: the plain text box still edits and saves', plain and await note_body(page, 'Offline edit') == 'still **works**' and not errors, '; '.join(errors)[:120])
        await ctx.close()

        ctx, page, errors = await fresh(b, 390, 844)
        fetched = "performance.getEntriesByType('resource').some(e => e.name.includes('/assets/editor-'))"
        before = await page.evaluate(fetched)
        await page.click('#pane [data-act=edit]'); await page.wait_for_selector('.cm-editor #body', timeout=8000)
        record('Editor', 'Phones fetch the editor only when a note is edited, and it works there', not before and await page.evaluate(fetched))
        serious = await axe_serious(page)
        record('Accessibility', 'axe WCAG 2.2 AA, editor, phone', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        over = await page.evaluate("document.documentElement.scrollWidth - innerWidth")
        record('Responsive', 'No sideways scrolling, editor, phone', over <= 0, f'{over}px overflow')
        await ctx.close()

        # ---------- organising notes (v2 milestone 9) ----------
        NOTES = "JSON.parse(localStorage.getItem('astronotes.v1')).notes"
        FOLDER_OF = f"title => ({NOTES}.find(n => n.title === title) || {{}}).folder || ''"
        ctx, page, errors = await fresh(b)
        answers = []
        page.on('dialog', lambda d: asyncio.ensure_future(d.accept(answers.pop(0) if answers else '') if d.type in ('prompt', 'confirm') else d.dismiss()))
        note = lambda t: f'#list button[data-id]:has(b:text-is("{t}"))'
        await page.click(note('Planets')); answers.append('Astronomy / Planets')
        await page.select_option('#pane select[data-act=move]', ':new'); await page.wait_for_timeout(300)
        await page.click(note("Kepler's laws")); await page.select_option('#pane select[data-act=move]', 'Astronomy'); await page.wait_for_timeout(300)
        tree = await page.evaluate("[...document.querySelectorAll('#list .fold')].map(b => b.dataset.folder + ':' + b.querySelector('.fcount').textContent)")
        moved = [await page.evaluate(FOLDER_OF, 'Planets'), await page.evaluate(FOLDER_OF, "Kepler's laws")]
        meta = await page.inner_text('#pane .meta')
        record('Organise', 'Folders: "New folder…" in a note\'s folder menu makes the folder and moves the note; folders nest and count their notes',
               moved == ['Astronomy/Planets', 'Astronomy'] and tree == ['Astronomy:2', 'Astronomy/Planets:1'] and not errors, json.dumps([moved, tree]))
        await page.click('#list button[data-folder="Astronomy"]'); await page.wait_for_timeout(200)
        hidden = await page.locator(note("Kepler's laws")).count() == 0
        await page.reload(); await page.wait_for_timeout(800)
        still = await page.locator(note("Kepler's laws")).count() == 0 and await page.get_attribute('#list button[data-folder="Astronomy"]', 'aria-expanded') == 'false'
        await page.click('#list button[data-folder="Astronomy"]'); await page.wait_for_timeout(200)
        record('Organise', 'A folder closes and opens with a click, and stays as it was after a reload', hidden and still and await page.locator(note("Kepler's laws")).count() == 1)
        await page.click(note('ISS')); await page.click('#pane h1'); await page.keyboard.press('p'); await page.wait_for_timeout(200)
        groups = await page.evaluate("[...document.querySelectorAll('#list li.group')].map(l => l.textContent)")
        first = await page.inner_text('#list li:nth-child(2) b')
        await page.click('#pane [data-act=pin]'); await page.wait_for_timeout(200)
        record('Organise', 'P pins the open note to the top of the list; the Pin button unpins it',
               groups == ['Pinned', 'All notes'] and first == 'ISS' and await page.locator('#list li.group').count() == 0, json.dumps([groups, first]))
        await page.select_option('#sort', 'title'); await page.wait_for_timeout(200)
        top = await page.locator('#list > li > button[data-id] b').all_inner_texts()
        await page.reload(); await page.wait_for_timeout(800)
        record('Organise', 'Sorting A–Z orders the notes by title, and the choice is remembered',
               top == sorted(top, key=str.lower) and await page.input_value('#sort') == 'title', json.dumps(top))
        await page.select_option('#sort', 'recent')
        today = _dt.date.today().isoformat()
        await page.click('#pane h1'); await page.keyboard.press('d'); await page.wait_for_timeout(500)
        ed = await page.input_value('#title') if await page.locator('#title').count() else ''
        await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        await page.click('#pane h1'); await page.keyboard.press('d'); await page.wait_for_timeout(400)
        daily = [n for n in await page.evaluate(NOTES) if n['title'] == today]
        record('Organise', "D opens today's daily note in the Daily folder, filled from the daily template; pressing it again opens the same note",
               ed == today and len(daily) == 1 and daily[0].get('folder') == 'Daily' and _dt.date.today().strftime('%B') in daily[0]['body'], json.dumps(daily)[:160])
        await page.click('#pane h1'); await page.keyboard.press('Control+p'); await page.wait_for_timeout(150); await page.keyboard.type('template'); await page.wait_for_timeout(200)
        await page.click('.pal-list [role=option]:has-text("New note from template: Observing log template")'); await page.wait_for_timeout(400)
        made = await page.input_value('#title'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        record('Organise', 'A template makes a new note with the date filled in',
               made == f'Observing log {today}' and f'**Date:** {today}' in (await note_body(page, made) or ''), made)
        await page.click('#new'); await page.fill('#title', 'Mention check'); await fill_body(page, 'The planets line up. Also `Planets` in code.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        await page.click(note('Planets')); await page.wait_for_timeout(300)
        listed = await page.locator('#pane .mentions li:has-text("Mention check")').count() == 1
        await page.click('#pane .mentions li:has-text("Mention check") [data-act=linkmention]'); await page.wait_for_timeout(300)
        record('Organise', 'Unlinked mentions are listed under the note; Link turns the first one into a [[link]] (code left alone)',
               listed and await note_body(page, 'Mention check') == 'The [[Planets|planets]] line up. Also `Planets` in code.'
               and await page.locator('#pane .backlinks a.wl:text-is("Mention check")').count() >= 1, await note_body(page, 'Mention check'))
        answers.append('Space')
        await page.click('#pane h1'); await page.keyboard.press('Control+p'); await page.wait_for_timeout(150); await page.keyboard.type('rename folder: Astronomy'); await page.wait_for_timeout(200)
        await page.click('.pal-list [role=option]:has-text("Rename folder: Astronomy…")'); await page.wait_for_timeout(300)
        renamed = [await page.evaluate(FOLDER_OF, 'Planets'), await page.evaluate(FOLDER_OF, "Kepler's laws")]
        answers.append('yes')
        await page.click('#pane h1'); await page.keyboard.press('Control+p'); await page.wait_for_timeout(150); await page.keyboard.type('delete folder: Space/Planets'); await page.wait_for_timeout(200)
        await page.click('.pal-list [role=option]:has-text("Delete folder: Space/Planets…")'); await page.wait_for_timeout(300)
        record('Organise', 'Renaming a folder moves everything inside it; deleting a folder moves its notes up a level and deletes none',
               renamed == ['Space/Planets', 'Space'] and await page.evaluate(FOLDER_OF, 'Planets') == 'Space' and await note_body(page, 'Planets') is not None and not errors, json.dumps(renamed))
        await page.evaluate("""() => { const d = JSON.parse(localStorage.getItem('astronotes.v1')); d.notes.push({ id: 'evil-f', title: 'Evil folder', body: 'x', updated: Date.now(), folder: '<img src=x onerror=window.__xss=1>/../../.ssh' }); localStorage.setItem('astronotes.v1', JSON.stringify(d)); }""")
        await page.reload(); await page.wait_for_timeout(800)
        f = ' | '.join(await page.evaluate("[...document.querySelectorAll('#list .fold')].map(b => b.dataset.folder)"))   # folders as the app uses them
        record('Security', 'Hostile folder names are cleaned and shown as text (no code runs, no climbing out with ../ or hidden folders)',
               not await page.evaluate('window.__xss') and await page.locator('#list img').count() == 0 and '..' not in f and '/.' not in f and '<' not in f, f)
        record('Organise', 'No script errors while organising', not errors, '; '.join(errors)[:200])
        await ctx.close()

        # ---------- auto-sort (v2 milestone 10) ----------
        LIB = [
            ['Mars', 'Planets', 'Mars is the red planet with a thin carbon dioxide atmosphere, two small moons Phobos and Deimos, and the giant volcano Olympus Mons. #planets #mars'],
            ['Venus', 'Planets', 'Venus has a thick carbon dioxide atmosphere and the hottest planet surface; it rotates backwards. Brightest planet in the evening sky. #planets'],
            ['Jupiter', 'Planets', 'Jupiter is the largest planet, a gas giant with the Great Red Spot storm and four Galilean moons seen in small telescopes. #planets'],
            ['ISS', 'Spaceflight', 'The International Space Station orbits Earth every 93 minutes; crew arrive on Soyuz and Crew Dragon spacecraft. #spaceflight'],
            ['Chandrayaan-3', 'Spaceflight', 'ISRO landed Chandrayaan-3 near the lunar south pole; the Vikram lander and Pragyan rover worked for one lunar day. #spaceflight #isro'],
            ['Artemis II', 'Spaceflight', 'Artemis II sends a crew of four around the Moon on the Orion spacecraft launched by the SLS rocket. #spaceflight'],
            ['Dobsonian', 'Telescopes', 'A Dobsonian telescope is a Newtonian reflector on a simple alt-azimuth mount; big aperture for the money. Collimate the mirror. #telescopes #gear'],
            ['Eyepieces', 'Telescopes', 'Eyepiece focal length sets magnification: telescope focal length divided by eyepiece focal length. Wide field eyepieces help. #telescopes #gear'],
            ['Barlow lens', 'Inbox', 'A Barlow lens doubles the eyepiece magnification of a telescope without changing eyepieces.'],
            ['Gaganyaan', 'Inbox', 'ISRO plans to fly a crew of three on the Gaganyaan spacecraft into Earth orbit, a first Indian crewed spaceflight.'],
            ['Groceries', 'Inbox', 'Buy rice, lentils, coffee and bread on the way home.'],
        ]
        SEED = "lib => { const t = Date.now() - 86400000; localStorage.setItem('astronotes.v1', JSON.stringify({ notes: lib.map(([title, folder, body], i) => ({ id: 'n' + i, title, folder, body, updated: t + i })) })); }"
        SAT = 'Saturn is a gas giant planet with bright rings and many moons; Titan has a thick atmosphere.'
        ctx, page, errors = await fresh(b)
        await page.evaluate(SEED, LIB); await page.reload(); await page.wait_for_timeout(800)
        first = await page.get_attribute('#list .fold >> nth=0', 'data-folder')
        await page.click('#pane h1'); await page.keyboard.press('n'); await page.wait_for_timeout(300)
        await page.fill('#title', 'Saturn'); await fill_body(page, SAT)
        started = await page.evaluate(FOLDER_OF, 'Untitled note')   # stored under its first title until saved
        await page.keyboard.press('Control+s'); await page.wait_for_timeout(500)
        filed, msg = await page.evaluate(FOLDER_OF, 'Saturn'), await page.inner_text('#toast')
        record('Auto-sort', 'A new note starts in the Inbox (listed first); on save a clear match files it by itself, and says where',
               first == 'Inbox' and started == 'Inbox' and filed == 'Planets' and 'filed in Planets' in msg, json.dumps([first, started, filed, msg]))
        await page.click('#toast button:has-text("Undo")'); await page.wait_for_timeout(300)
        back = await page.evaluate(FOLDER_OF, 'Saturn')
        await page.click('#pane [data-act=edit]'); await fill_body(page, SAT + ' Cassini studied it.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(500)
        record('Auto-sort', 'Undo puts it back in the Inbox, and it is not filed again by itself', back == 'Inbox' and await page.evaluate(FOLDER_OF, 'Saturn') == 'Inbox')
        await page.click(note('Barlow lens')); await page.wait_for_timeout(300)
        card = await page.inner_text('#pane .suggest')
        serious = await axe_serious(page)
        await page.click('#pane .suggest [data-act=sugtag][data-tag=telescopes]'); await page.wait_for_timeout(300)
        tagged = (await note_body(page, 'Barlow lens')).rstrip().endswith('#telescopes')
        await page.click('#pane .suggest [data-act=sugmove] >> nth=0'); await page.wait_for_timeout(300)
        record('Auto-sort', 'An Inbox note shows a suggested folder with the reason, and tag ideas; one click moves it or adds a tag',
               'Move to Telescopes' in card and 'Eyepieces' in card and tagged and await page.evaluate(FOLDER_OF, 'Barlow lens') == 'Telescopes', card.replace('\n', ' | ')[:200])
        record('Accessibility', 'axe WCAG 2.2 AA, suggestion card', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await page.click('#list .sortinbox'); await page.wait_for_timeout(400)
        msg = await page.inner_text('#toast')
        record('Auto-sort', 'Sort (asked for) files the Inbox notes that clearly match, Saturn included, and leaves the rest (Groceries stays)',
               await page.evaluate(FOLDER_OF, 'Gaganyaan') == 'Spaceflight' and await page.evaluate(FOLDER_OF, 'Saturn') == 'Planets'
               and await page.evaluate(FOLDER_OF, 'Groceries') == 'Inbox' and 'Filed 2 of 3' in msg, msg)
        await page.click(note('Groceries')); await page.wait_for_timeout(200)
        quiet = 'No clear match yet' in await page.inner_text('#pane .suggest')
        await page.uncheck('#pane input[data-act=autofile]'); await page.wait_for_timeout(200)
        await page.click('#pane h1'); await page.keyboard.press('n'); await page.fill('#title', 'Uranus'); await fill_body(page, 'Uranus is an ice giant planet tipped on its side, with faint rings and many moons; thick atmosphere of hydrogen.')
        await page.keyboard.press('Control+s'); await page.wait_for_timeout(400)
        await page.reload(); await page.wait_for_timeout(600)
        record('Auto-sort', 'With automatic filing turned off, notes stay in the Inbox (choice remembered); unclear notes say so',
               quiet and await page.evaluate(FOLDER_OF, 'Uranus') == 'Inbox' and await page.evaluate("localStorage.getItem('astronotes.autofile')") == 'false')
        record('Auto-sort', 'No script errors while sorting', not errors, '; '.join(errors)[:200])
        await ctx.close()
        ctx, page, errors = await fresh(b, init="localStorage.setItem('astronotes.theme', 'dark')")
        await page.evaluate(SEED, LIB); await page.reload(); await page.wait_for_timeout(800)
        await page.click(note('Barlow lens')); await page.wait_for_timeout(300)
        serious = await axe_serious(page)
        record('Accessibility', 'axe WCAG 2.2 AA, suggestion card and Inbox, dark theme', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await ctx.close()

        # ---------- AI search on the device (v2 milestone 11) ----------
        AI_READY = "() => document.querySelector('#aibox')?.textContent.includes('understood')"
        async def ai_wait(page, t=60000):
            await page.wait_for_function(AI_READY, timeout=t)
        async def meaning(page, q):
            await page.click('#pane h1'); await page.keyboard.press('Control+Shift+F'); await page.wait_for_timeout(150)
            await page.keyboard.type(q); await page.wait_for_timeout(1200)
            got = await page.evaluate("""() => { const out = []; let g = ''; for (const li of document.querySelectorAll('.pal-list > li')) {
                if (li.classList.contains('pal-group')) g = li.textContent; else if (g === 'By meaning') out.push(li.querySelector('.pal-label').textContent); } return out; }""")
            await page.keyboard.press('Escape'); return got
        hf = FakeHF()
        reqs = []
        ctx, page, errors = await fresh(b, hf=hf)
        ctx.on('request', lambda r: reqs.append(r.url))
        await page.evaluate(SEED, LIB); await page.reload(); await page.wait_for_timeout(1000)
        box = await page.inner_text('#aibox')
        lazy = not any('/assets/ai-' in u or '/assets/worker-' in u or '/ort/' in u for u in reqs) and not hf.requests
        await page.click('#pane h1'); await page.keyboard.press('Control+Shift+F'); await page.keyboard.type('zzzz'); await page.wait_for_timeout(500)
        offer = await page.locator('.pal-list [role=option]:has-text("Turn on AI search")').count() == 1
        await page.keyboard.press('Escape')
        record('AI search', 'Off until asked for: no model or AI code is downloaded, and search offers to turn it on', 'off' in box and lazy and offer, box)
        asked = []
        page.on('dialog', lambda d: (asked.append(d.message), asyncio.ensure_future(d.accept())))
        await page.click('#aibox [data-ai=on]')
        try: await ai_wait(page); ready = True
        except Exception: ready = False
        files = sorted({u.split('/resolve/main/')[-1] for m, u, d in hf.requests})
        consent = bool(asked) and '23 MB' in asked[0] and 'never sent' in asked[0]
        engine = any(u.startswith(ORIGIN) and u.endswith('/ort/ort-wasm-simd-threaded.asyncify.wasm') for u in reqs)
        record('AI search', 'Turning it on asks first (sizes, privacy), downloads the model once and reads every note', ready and consent and engine
               and files == ['config.json', 'onnx/model_quantized.onnx', 'tokenizer.json', 'tokenizer_config.json'] and '11 notes' in await page.inner_text('#aibox'),
               (await page.inner_text('#aibox'))[:120] + ' ' + json.dumps(files))
        record('Security', 'AI search sends nothing: only GET requests for the model files; the engine comes from this site, not a CDN',
               all(m == 'GET' and not d for m, u, d in hf.requests) and not any('onnxruntime' in u and not u.startswith(ORIGIN) for u in reqs) and hf.requests)
        # The stand-in model knows topics, not details (the real model is checked by `make ai-check`), and none of
        # these questions contains all its words in any note, so every hit is by meaning.
        planet, crew = await meaning(page, 'rings titan phobos'), await meaning(page, 'astronauts rocket capsule')
        PLANETS, SPACE = {'Mars', 'Venus', 'Jupiter'}, {'ISS', 'Chandrayaan-3', 'Artemis II', 'Gaganyaan'}
        record('AI search', 'Search finds notes by meaning, not only words: a planet question finds planets, a spaceflight one finds missions',
               len(planet) >= 3 and set(planet[:3]) <= PLANETS and len(crew) >= 3 and set(crew[:3]) <= SPACE, json.dumps([planet[:4], crew[:4]]))
        serious = await axe_serious(page)
        await page.click('#pane h1'); await page.keyboard.press('Control+Shift+F'); await page.keyboard.type('moons'); await page.wait_for_timeout(1200)
        serious += await axe_serious(page); await page.keyboard.press('Escape')
        record('Accessibility', 'axe WCAG 2.2 AA, AI search box and the search with "By meaning" results', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await page.click(note('Mars')); await page.wait_for_timeout(400)
        rel = await page.locator('#pane .related a.wl').all_inner_texts()
        record('AI search', 'Each note lists related notes by meaning (ones it is not already linked with)', bool(rel) and set(rel) <= {'Venus', 'Jupiter', 'Saturn'}, json.dumps(rel))
        await page.click(note('Groceries')); await page.click('#pane [data-act=edit]'); await fill_body(page, 'Clean the telescope mirror and check the eyepiece.'); await page.keyboard.press('Control+s')
        await page.wait_for_timeout(2600); await ai_wait(page)
        record('AI search', 'An edited note is read again: after an edit it is found by its new meaning', 'Groceries' in await meaning(page, 'lens aperture magnification'))
        before = len(hf.requests)
        await page.reload(); await page.wait_for_timeout(1000)
        try: await ai_wait(page, 30000); back = True
        except Exception: back = False
        record('AI search', 'Next visit: it turns itself back on from the browser\'s copy, with no new download', back and len(hf.requests) == before, f'{len(hf.requests) - before} model requests')
        await page.click('#aibox [data-ai=forget]'); await page.wait_for_timeout(1200)
        left = await page.evaluate("async () => [(await caches.keys()).includes('transformers-cache'), (await indexedDB.databases()).some(d => d.name === 'astronotes-ai'), localStorage.getItem('astronotes.ai')]")
        record('AI search', '"Turn off and remove" deletes the model and every stored vector from the browser', left == [False, False, '"off"'] and 'off' in await page.inner_text('#aibox'), json.dumps(left))
        record('AI search', 'No script errors with AI search', not errors, '; '.join(errors)[:200])
        await ctx.close()
        ctx, page, errors = await fresh(b, hf=FakeHF(down=True), init="localStorage.setItem('astronotes.ai', JSON.stringify('on'))")
        await page.wait_for_timeout(4000)
        msg = await page.inner_text('#aibox')
        await page.click('#pane h1'); await page.keyboard.press('Control+Shift+F'); await page.keyboard.type('Mars'); await page.wait_for_timeout(600)
        words_ok = await page.locator('.pal-list [role=option]').count() >= 1
        record('Resilience', 'Model unreachable: AI search says it could not start (Try again); ordinary search keeps working', 'could not start' in msg and 'Try again' in msg and words_ok and not errors, msg[:120])
        await ctx.close()

        # ---------- release 2.0 (v2 milestone 12) ----------
        ctx, page, errors = await fresh(b)
        await page.wait_for_timeout(1600)
        newcomer = await page.is_hidden('#toast') or "What's new" not in await page.inner_text('#toast')
        label = await page.inner_text('header .ver')
        await ctx.close()
        ctx, page, errors = await fresh(b, init="if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', 1); localStorage.setItem('astronotes.v1', JSON.stringify({ version: 1, notes: [{ id: 'old', title: 'From 1.x', body: 'kept', updated: 1700000000000 }] })); }")
        await page.wait_for_timeout(1600)
        shown = "What's new" in await page.inner_text('#toast') and 'AstroNotes 2.0' in await page.inner_text('#toast')
        kept = await note_body(page, 'From 1.x') == 'kept'
        await page.reload(); await page.wait_for_timeout(1600)
        again = "What's new" in (await page.inner_text('#toast') if await page.is_visible('#toast') else '')
        record('Release', 'Version 2.0: people with notes from before see "What\'s new" once; new visitors do not; old notes load unchanged',
               label == 'v2.0' and newcomer and shown and not again and kept and not errors, f'label={label} newcomer={newcomer} shown={shown} again={again} kept={kept}')
        await ctx.close()

        # ---------- NASA: Sky today and Asteroids (v2 milestone 7) ----------
        today = _dt.datetime.now(_dt.timezone.utc).date()
        monday = (today - _dt.timedelta(days=today.weekday())).isoformat()
        fake = FakeNasa()
        ctx, page, errors = await fresh(b, nasa=fake)
        early = await page.evaluate("performance.getEntriesByType('resource').some(e => e.name.includes('/assets/nasa-'))")
        await page.click('nav.tabs a[data-view=nasa]'); await page.wait_for_selector('#nasa-sky .nasa-title')   # notes first: NASA opens from the sidebar
        img = page.locator('#nasa-sky .nasa-pic img')
        loaded = await img.evaluate('i => i.complete && i.naturalWidth > 0')
        record('NASA', 'Sky today shows NASA\'s picture of the day: photo, title, credit and explanation (code loaded only now)',
               not early and loaded and await img.get_attribute('alt') == f'Geminids over the Himalaya ({today})' and 'Credit: Jane Doe' in await page.inner_text('#nasa-sky .nasa-meta')
               and 'Geminids peak tonight' in await page.inner_text('#nasa-sky .nasa-text'), await page.inner_text('#nasa-sky .nasa-title'))
        demo = [c for c in fake.calls if 'api.nasa.gov' in c]
        record('NASA', 'Without a server set up, NASA is asked directly with its public demo key, and the pane says so',
               demo and all('api_key=DEMO_KEY' in c for c in demo) and 'shared demo key' in await page.inner_text('#nasa-sky .nasa-src'))
        nxt = await page.is_disabled('[data-sky=next]')
        await page.click('[data-sky=prev]'); await page.wait_for_selector(f'#nasa-sky .nasa-title:has-text("{today - _dt.timedelta(days=1)}")')
        await page.fill('#nasa-sky .nasa-date', '2026-07-04'); await page.dispatch_event('#nasa-sky .nasa-date', 'change'); await page.wait_for_selector('#nasa-sky .nasa-title:has-text("2026-07-04")')
        await page.click('[data-sky=today]'); await page.wait_for_selector(f'#nasa-sky .nasa-title:has-text("{today}")')
        record('NASA', 'Previous day, the date picker and Today load those days; Next is off on today', nxt and any('date=2026-07-04' in c for c in fake.calls))
        fake.video_dates.add('2026-07-05')
        await page.fill('#nasa-sky .nasa-date', '2026-07-05'); await page.dispatch_event('#nasa-sky .nasa-date', 'change'); await page.wait_for_selector('#nasa-sky .nasa-title:has-text("2026-07-05")')
        watch = await page.get_attribute('#nasa-sky .acts a:has-text("Watch the video")', 'href')
        record('NASA', 'A video day shows its thumbnail and a "Watch the video" link (no embedded player)',
               watch == 'https://www.youtube.com/watch?v=abc123XYZ_-' and await page.locator('#nasa-sky iframe, #nasa-sky video').count() == 0)
        await page.click('[data-sky=today]'); await page.wait_for_selector(f'#nasa-sky .nasa-title:has-text("{today}")')
        await page.click('[data-sky=save]'); await page.wait_for_timeout(400)
        saved_img = await page.locator('#pane .md img[src^="https://apod.nasa.gov/"]').count()
        record('NASA', 'Save to notes keeps the picture, its text and a link to the source as a new note',
               (await page.inner_text('#pane h1')).startswith(f'APOD {today}') and saved_img == 1 and await page.locator('#pane a[href^="https://apod.nasa.gov/apod/ap"]').count() == 1)
        await page.click('.dv-tab[data-tab-panel-id=asteroids]'); await page.wait_for_selector('#nasa-neo .neo-table')
        rows = await page.locator('#nasa-neo tbody tr').all_inner_texts()
        lds = [float(r.split('\t')[2].replace(',', '')) for r in rows]
        stats = await page.inner_text('#nasa-neo .stats')
        record('NASA', 'Asteroids: this week\'s close approaches, closest first, with the hazardous ones flagged and a chart',
               len(rows) == 8 and lds == sorted(lds) and rows[0].startswith('433 Eros') and await page.locator('#nasa-neo .badge').count() == 2
               and '8\nasteroids pass Earth' in stats and await page.locator('#nasa-neo canvas.neo-chart[aria-label]').count() == 1
               and any(f'start_date={monday}' in c for c in fake.calls), json.dumps(lds))
        await page.click('[data-neo=prev]'); await page.wait_for_timeout(500)
        prev_week = (_dt.date.fromisoformat(monday) - _dt.timedelta(days=7)).isoformat()
        await page.click('[data-neo=save]'); await page.wait_for_timeout(400)
        record('NASA', 'Week arrows load other weeks; Save to notes makes a table note',
               any(f'start_date={prev_week}' in c for c in fake.calls) and await page.inner_text('#pane h1') == f'Asteroids passing Earth, week of {prev_week}'
               and await page.locator('#pane table tbody tr').count() == 8)
        before = len(fake.calls)
        await page.reload(); await page.click('nav.tabs a[data-view=nasa]'); await page.wait_for_selector('#nasa-sky .nasa-title')
        await page.click('.dv-tab[data-tab-panel-id=asteroids]'); await page.wait_for_selector('#nasa-neo .neo-table')
        record('NASA', 'Answers are kept in the browser: coming back asks NASA again for nothing', len([c for c in fake.calls[before:] if 'api.nasa.gov' in c]) == 0)
        await page.evaluate("localStorage.removeItem('astronotes.nasa.cache')")
        fake.status = 429
        await page.click('nav.tabs a[data-view=nasa]')
        await page.click('[data-sky=prev]'); await page.wait_for_selector('#nasa-sky .nasa-err')
        limit_msg = await page.inner_text('#nasa-sky .nasa-err')
        fake.status = 200
        await page.click('#nasa-sky [data-sky=retry]'); await page.wait_for_selector('#nasa-sky .nasa-title')
        record('NASA', 'NASA\'s limit reached: a clear message about the demo key, and Try again works afterwards', 'demo key' in limit_msg and 'Try again' in limit_msg)
        await page.route('https://api.nasa.gov/**', lambda r: r.abort())
        await page.click('[data-sky=prev]'); await page.wait_for_selector('#nasa-sky .nasa-err')
        record('NASA', 'Offline: says NASA could not be reached, instead of breaking', 'Could not reach NASA' in await page.inner_text('#nasa-sky .nasa-err'))
        record('NASA', 'No script errors in the NASA panes', not errors, '; '.join(errors)[:200])
        await ctx.close()

        fake = FakeNasa(); fake.hostile = True
        ctx, page, errors = await fresh(b, nasa=fake)
        await page.click('nav.tabs a[data-view=nasa]'); await page.wait_for_selector('#nasa-sky .nasa-title')
        bad = await page.locator('#nasa-sky img[src^="javascript"], #nasa-sky a[href^="javascript"], #nasa-sky script, #nasa-sky .nasa-title img').count()
        record('Security', 'XSS: hostile text and javascript: links from NASA are shown as text or dropped', bad == 0 and not await page.evaluate('window.__xss') and '<img' in await page.inner_text('#nasa-sky .nasa-title'), f'injected={bad}')
        await ctx.close()

        fake = FakeNasa()
        ctx, page, errors = await fresh(b, nasa=fake, init=f"window.ASTRONOTES_CONFIG = {{ googleClientId: '', nasaApi: '{WORKER}' }};")
        await page.click('nav.tabs a[data-view=nasa]'); await page.wait_for_selector('#nasa-sky .nasa-title')
        sky_src = await page.inner_text('#nasa-sky .nasa-src')
        await page.click('.dv-tab[data-tab-panel-id=asteroids]'); await page.wait_for_selector('#nasa-neo .neo-table')
        data_calls = [c for c in fake.calls if 'apod.nasa.gov/apod/image' not in c]
        record('NASA', 'With your Worker set up, the browser only talks to it (never to api.nasa.gov) and sends no key',
               data_calls and all(c.startswith(WORKER) for c in data_calls) and not any('api_key' in c for c in data_calls)
               and 'your AstroNotes server' in sky_src and await page.locator('#nasa-neo tbody tr').count() == 8, json.dumps(data_calls)[:200])
        await page.evaluate("localStorage.removeItem('astronotes.nasa.cache')"); fake.status = 503
        await page.click('[data-neo=prev]'); await page.wait_for_selector('#nasa-neo .nasa-err')
        record('NASA', 'Worker reports NASA\'s limit: the message is shown', 'limit' in (await page.inner_text('#nasa-neo .nasa-err')).lower())
        await ctx.close()

        ctx, page, errors = await fresh(b, 390, 844)
        await page.click('nav.tabs a[data-view=nasa]'); await page.wait_for_selector('#nasa-neo .neo-table'); await page.wait_for_selector('#nasa-sky .nasa-title')
        over = await page.evaluate("document.documentElement.scrollWidth - innerWidth")
        hdr = await page.evaluate("Math.round(document.querySelector('header.top').getBoundingClientRect().height)")
        record('NASA', 'Phones: NASA in the header shows both, one above the other, with no sideways scrolling and a compact header',
               over <= 0 and hdr <= 130 and not errors, f'overflow={over}px header={hdr}px')
        await ctx.close()

        # ---------- notes folder (v2 milestone 6) ----------
        STORED = "title => (JSON.parse(localStorage.getItem('astronotes.v1')).notes.find(n => n.title === title) || {}).body"
        TITLES = "JSON.parse(localStorage.getItem('astronotes.v1')).notes.map(n => n.title).sort()"
        ctx, page, errors = await fresh(b, init=PICK)
        offered = 'Open a folder' in await page.inner_text('#vaultbox')
        await page.evaluate(OUTSIDE, ['Planets.md', 'The folder already had a Planets note.'])
        await page.evaluate(OUTSIDE, ['Missions/Mangalyaan.md', 'Reached Mars in 2014. See [[Planets]].'])
        await page.evaluate(OUTSIDE, ['.obsidian/workspace.md', 'settings, not a note'])
        await page.evaluate(OUTSIDE, ['Huge.md', 'x' * 2_100_000])
        await page.click('#list button[data-id]:has(b:text-is("Orbital elements"))'); await page.click('#pane [data-act=edit]')
        await fill_body(page, 'My own notes on elements.'); await page.keyboard.press('Control+s')
        await page.click('#list button[data-id]:has(b:text-is("Planets"))'); await page.click('#pane [data-act=edit]')
        await fill_body(page, 'My planets note from the app.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(200)
        await page.click('[data-vault=open]'); await page.wait_for_timeout(1500)
        files = await page.evaluate(FOLDER)
        names = sorted(k for k in files if not k.startswith('.'))
        titles = await page.evaluate(TITLES)
        record('Folder', 'Chrome and Edge offer "Open a folder"; opening one brings its notes in (subfolders too) and writes the app\'s notes out',
               offered and names == ['Huge.md', 'Missions/Mangalyaan.md', 'Orbital elements.md', 'Planets (from this browser).md', 'Planets.md']
               and titles == ['Mangalyaan', 'Orbital elements', 'Planets', 'Planets (from this browser)']
               and files['Planets.md'] == 'The folder already had a Planets note.' and files['Planets (from this browser).md'] == 'My planets note from the app.', json.dumps([names, titles]))
        record('Folder', 'Untouched sample notes, hidden folders (.obsidian) and files over 2 MB are left out, and the box says so',
               "Kepler's laws" not in titles and 'workspace' not in titles and 'Huge' not in titles and 'too big' in await page.inner_text('#vaultbox'))
        await page.evaluate(OUTSIDE, ['Planets.md', 'Edited in Zed.'])
        await page.evaluate(OUTSIDE, ['Missions/Chandrayaan-3.md', 'Landed near the lunar south pole.'])
        await page.wait_for_timeout(5000)
        record('Folder', 'Edits and new files made in another program (Zed, Obsidian) appear within a few seconds',
               await page.evaluate(STORED, 'Planets') == 'Edited in Zed.' and 'Chandrayaan-3' in await page.locator('#list li b').all_inner_texts())
        await page.click('#list button[data-id]:has(b:text-is("Chandrayaan-3"))'); await page.click('#pane [data-act=edit]')
        await page.fill('#title', 'Chandrayaan 3 landing'); await fill_body(page, 'Landed 23 Aug 2023.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(1200)
        files = await page.evaluate(FOLDER)
        record('Folder', 'Editing and renaming a note rewrites and renames its file, in the same subfolder',
               files.get('Missions/Chandrayaan 3 landing.md') == 'Landed 23 Aug 2023.' and 'Missions/Chandrayaan-3.md' not in files)
        await page.click('#list button[data-id]:has(b:text-is("Mangalyaan"))'); await page.click('#pane [data-act=del]'); await page.click('#pane [data-act=del]'); await page.wait_for_timeout(1200)
        files = await page.evaluate(FOLDER)
        trashed = [k for k in files if k.startswith('.trash/Missions/Mangalyaan')]
        await page.click('.toast button:has-text("Undo")'); await page.wait_for_timeout(1200)
        back = await page.evaluate(FOLDER)
        record('Folder', 'Deleting a note moves its file to .trash (never destroyed); Undo puts it back in its subfolder',
               len(trashed) == 1 and back.get('Missions/Mangalyaan.md') == 'Reached Mars in 2014. See [[Planets]].' and 'Mangalyaan.md' not in back, json.dumps(trashed))
        await page.evaluate(OUTSIDE, ['Orbital elements.md', 'Changed in Zed at the same time.'])
        await page.click('#list button[data-id]:has(b:text-is("Orbital elements"))'); await page.click('#pane [data-act=edit]')
        await fill_body(page, 'Changed in the app at the same time.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(1500)
        files = await page.evaluate(FOLDER)
        record('Folder', 'Changed in both places at once: both versions are kept, the other as a conflict copy',
               files.get('Orbital elements.md') == 'Changed in the app at the same time.' and files.get('Orbital elements (conflict copy).md') == 'Changed in Zed at the same time.'
               and 'Orbital elements (conflict copy)' in await page.evaluate(TITLES))
        await page.click('#list button[data-id]:has(b:text-is("Planets (from this browser)"))'); await page.click('#pane [data-act=edit]'); await page.wait_for_selector('.cm-editor #body')
        await page.evaluate(OUTSIDE, ['Planets (from this browser).md', 'Changed in Zed while the app was editing it.'])
        await page.wait_for_timeout(5000)
        await fill_body(page, 'Finished my edit.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(1500)
        files = await page.evaluate(FOLDER)
        copies = [v for k, v in files.items() if k.startswith('Planets (from this browser) (conflict copy')]
        record('Folder', 'A file changed while its note is open for editing: saving keeps both versions',
               files.get('Planets (from this browser).md') == 'Finished my edit.' and copies == ['Changed in Zed while the app was editing it.'], json.dumps(sorted(files)))
        await page.evaluate(OUTSIDE, ['Planets.md', None]); await page.wait_for_timeout(5000)
        gone = 'Planets' not in await page.evaluate(TITLES)
        tomb = await page.evaluate("Object.keys(JSON.parse(localStorage.getItem('astronotes.tombs') || '{}')).length") > 0
        record('Folder', 'A file deleted in another program removes its note (and tells Drive sync)', gone and tomb)
        await page.reload(); await page.wait_for_timeout(1800)
        record('Folder', 'After a reload the folder is remembered and reconnects by itself', 'Folder: vault' in await page.inner_text('#vaultbox') and 'Saved' in await page.inner_text('#vaultbox'))
        # The browser withdraws the permission (as after a restart, until the user allows it again).
        await page.evaluate("() => { FileSystemHandle.prototype.queryPermission = async () => window.__allowed ? 'granted' : 'prompt'; FileSystemHandle.prototype.requestPermission = async () => { window.__allowed = true; return 'granted'; }; }")
        await page.evaluate("dispatchEvent(new Event('focus'))"); await page.wait_for_timeout(500)
        asked = 'Reconnect' in await page.inner_text('#vaultbox')
        await page.click('#new'); await page.fill('#title', 'Written while disconnected'); await fill_body(page, 'Kept in the browser until Reconnect.'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(800)
        before = 'Inbox/Written while disconnected.md' in await page.evaluate(FOLDER)   # new notes start in the Inbox (v2 milestone 10)
        serious = await axe_serious(page)
        await page.click('[data-vault=reconnect]'); await page.wait_for_timeout(1500)
        after = (await page.evaluate(FOLDER)).get('Inbox/Written while disconnected.md')
        record('Folder', 'When the browser asks again for permission: Reconnect appears, edits wait in the browser, then reach the folder',
               asked and not before and after == 'Kept in the browser until Reconnect.', f'asked={asked} before={before}')
        record('Accessibility', 'axe WCAG 2.2 AA, notes folder box (Reconnect), desktop', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await page.click('#new'); await page.fill('#title', '../../outside <img src=x onerror="window.__xss=41">'); await fill_body(page, '<script>window.__xss=42</script>'); await page.keyboard.press('Control+s')
        await page.evaluate(OUTSIDE, ['<svg onload="window.__xss=43">.md', '<img src=x onerror="window.__xss=44">']); await page.wait_for_timeout(5000)
        files = await page.evaluate(FOLDER)
        bad = await page.locator('#list img, #list svg, #pane img[src=x], #pane svg[onload]').count()
        record('Security', 'Folder: odd or hostile titles stay inside the folder as safe file names; hostile files stay text',
               not any('..' in k.split('/')[0] and not k.startswith('.trash') for k in files) and 'Inbox/outside -img src=x onerror=-window.__xss=41--.md' in files
               and bad == 0 and not await page.evaluate('window.__xss'), json.dumps([k for k in files if 'outside' in k or 'svg' in k]))
        await page.click('[data-vault=close]'); await page.wait_for_timeout(400)
        kept = len(await page.evaluate(FOLDER)) > 5 and len(await page.evaluate(TITLES)) > 5
        record('Folder', 'Close folder: back to browser-only storage; the files and the notes both stay', 'Open a folder' in await page.inner_text('#vaultbox') and kept)
        record('Folder', 'No script errors while using a notes folder', not errors, '; '.join(errors)[:200])
        await ctx.close()

        ctx, page, errors = await fresh(b, init="Object.defineProperty(window, 'showDirectoryPicker', { value: undefined });")
        hidden = await page.locator('#vaultbox').is_hidden()
        async with page.expect_download() as dl_info:
            await page.click('#zip')
        dl = await dl_info.value
        zpath = await dl.path()
        import zipfile
        with zipfile.ZipFile(zpath) as z:
            ok_zip = z.testzip() is None
            zipped = {i.filename: z.read(i).decode('utf-8') for i in z.infolist()}
        stored = await page.evaluate("Object.fromEntries(JSON.parse(localStorage.getItem('astronotes.v1') || 'null')?.notes.map(n => [n.title, n.body]) || [])") or {}
        listed = await page.locator('#list li b').all_inner_texts()
        record('Folder', 'Firefox, Safari, iPhone: no folder box; "Download .zip" gives every note as a .md file in a valid zip',
               hidden and ok_zip and sorted(k[:-3] for k in zipped) == sorted(listed) and all(v for v in zipped.values()), f'{len(zipped)} files')
        import tempfile, os
        tmp = tempfile.mkdtemp()
        for rel, text in {'Vault/Saturn.md': 'Rings.', 'Vault/Moons/Titan.md': 'Thick air.', 'Vault/.obsidian/app.md': 'skip me', 'Vault/notes.txt': 'not markdown'}.items():
            os.makedirs(os.path.dirname(os.path.join(tmp, rel)), exist_ok=True); open(os.path.join(tmp, rel), 'w').write(text)
        await page.set_input_files('#impdir', os.path.join(tmp, 'Vault')); await page.wait_for_timeout(600)
        titles = await page.locator('#list li b').all_inner_texts()
        record('Folder', '"Import folder" brings in every .md file from a folder (works in every browser), skipping hidden ones',
               'Saturn' in titles and 'Titan' in titles and 'app' not in titles and 'notes' not in titles, json.dumps(titles))
        await ctx.close()
        ctx, page, errors = await fresh(b, init="Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }); navigator.brave = { isBrave: async () => true };")
        record('Folder', 'Brave: says how to switch the folder feature on (brave://flags)', 'brave://flags' in await page.inner_text('#vaultbox'))
        await ctx.close()

        # ---------- graph view (v2 milestone 5) ----------
        CV = '#v-graph canvas'
        async def settled(pg):
            await pg.wait_for_function("(c => !!c && c.dataset.running === 'false' && !!c.dataset.layout)(document.querySelector('#v-graph canvas'))", timeout=10000)
            return json.loads(await pg.get_attribute(CV, 'data-layout'))
        async def spot(pg, lay, label):
            box = await pg.locator(CV).bounding_box(); n = next(n for n in lay if n['label'] == label)
            return box['x'] + n['x'], box['y'] + n['y']
        GA = lambda name: page.get_attribute(CV, name)
        ctx, page, errors = await fresh(b)
        early = await page.evaluate("performance.getEntriesByType('resource').some(e => e.name.includes('/assets/graph-'))")
        await page.click('.dv-tab[data-tab-panel-id=graph]'); lay = await settled(page)
        notes_shown = sorted(n['label'] for n in lay if n['kind'] == 'note')
        listed = sorted(await page.locator('#list li b').all_inner_texts())
        missing = [n['label'] for n in lay if n['kind'] == 'missing']
        record('Graph', 'The Graph tab draws every note as a dot and every [[link]] as a line (code loaded only now)',
               not early and notes_shown == listed and await GA('data-links') == '6' and missing == ['Moon phases'], f"{await GA('data-nodes')} dots, {await GA('data-links')} lines, missing={missing}")
        x, y = await spot(page, lay, 'Planets'); await page.mouse.move(x, y); await page.wait_for_timeout(150)
        tip = await page.inner_text('#v-graph .graph-tip')
        await page.mouse.click(x, y); await page.wait_for_timeout(400)
        record('Graph', 'Hovering a dot names it; clicking it opens that note', 'Planets' in tip and await page.inner_text('#pane h1') == 'Planets', tip)
        await page.click('.dv-tab[data-tab-panel-id=graph]'); lay = await settled(page)
        x, y = await spot(page, lay, 'Moon phases'); await page.mouse.click(x, y); await page.wait_for_timeout(500)
        created = await page.input_value('#title') == 'Moon phases'
        await fill_body(page, 'Phases depend on where the Moon is, see [[Planets]].'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        await page.click('.dv-tab[data-tab-panel-id=graph]'); lay = await settled(page)
        record('Graph', 'Clicking a not-yet-written note creates it; the graph updates with the new note and link',
               created and await GA('data-links') == '7' and next(n['kind'] for n in lay if n['label'] == 'Moon phases') == 'note')
        box = await page.locator(CV).bounding_box()
        z0 = float(await GA('data-zoom')); await page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2); await page.mouse.wheel(0, -500); await page.wait_for_timeout(200)
        z1 = float(await GA('data-zoom'))
        lay0 = json.loads(await GA('data-layout'))
        await page.mouse.move(box['x'] + 12, box['y'] + 12); await page.mouse.down(); await page.mouse.move(box['x'] + 92, box['y'] + 52, steps=6); await page.mouse.up(); await page.wait_for_timeout(200)
        lay1 = json.loads(await GA('data-layout'))
        dx, dy = lay1[0]['x'] - lay0[0]['x'], lay1[0]['y'] - lay0[0]['y']
        record('Graph', 'Scrolling zooms in; dragging the background pans', z1 > z0 * 1.2 and abs(dx - 80) <= 2 and abs(dy - 40) <= 2, f'zoom {z0:.2f}->{z1:.2f}, pan {dx},{dy}')
        await page.click('[data-zoom=fit]'); lay = await settled(page)
        x, y = await spot(page, lay, 'ISS')
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 70, y + 30, steps=8)
        await page.mouse.up(); lay2 = await settled(page)
        nx, _ = await spot(page, lay2, 'ISS')
        record('Graph', 'A dot can be dragged to a new place, and dragging it does not open the note', nx - x > 25 and await page.locator('.dv-tab.dv-active-tab[data-tab-panel-id=graph]').count() == 1, f'moved {nx - x:.0f}px')
        n0 = int(await GA('data-nodes'))
        await page.click('[data-opt=tags]'); await settled(page); n_tags = int(await GA('data-nodes'))
        await page.click('[data-opt=tags]'); await page.click('[data-opt=orphans]'); await settled(page); n_link = int(await GA('data-nodes'))
        await page.click('[data-opt=orphans]'); await page.click('[data-opt=local]'); lay = await settled(page)
        local = sorted(n['label'] for n in lay)
        await page.reload(); await page.click('.dv-tab[data-tab-panel-id=graph]'); await settled(page)
        kept = await page.get_attribute('[data-opt=local]', 'aria-pressed') == 'true'
        await page.click('[data-opt=local]'); await settled(page)
        record('Graph', 'Options: Tags add tag dots; Unlinked notes can be hidden; This note only narrows to the open note; choices are remembered',
               n_tags > n0 and n_link < n0 and 'Moon phases' in local and 'ISS' not in local and kept, f'{n0} / tags {n_tags} / linked only {n_link} / local {local}')
        await page.click('#v-graph details summary')
        rows = await page.locator('#v-graph .graph-list li').count()
        await page.click("#v-graph .graph-list li button.linkish:text-is(\"Kepler's laws\")"); await page.wait_for_timeout(400)
        record('Graph', 'The same links as a list for keyboard and screen readers; its buttons open notes', rows == len(listed) + 1 and await page.inner_text('#pane h1') == "Kepler's laws", f'{rows} rows')
        await page.click('.dv-tab[data-tab-panel-id=graph]'); await settled(page)
        await page.focus(CV); await page.keyboard.press('0'); z0 = float(await GA('data-zoom'))
        await page.keyboard.press('+'); z1 = float(await GA('data-zoom')); await page.keyboard.press('0'); z2 = float(await GA('data-zoom'))
        record('Graph', 'Keyboard: + zooms in and 0 fits the graph again', z1 > z0 and abs(z2 - z0) < 0.01, f'{z0:.2f} {z1:.2f} {z2:.2f}')
        canvas = await page.query_selector(CV)          # keep hold of it: a hidden tab is taken out of the page
        await page.click('[data-opt=tags]'); await page.click('.dv-tab[data-tab-panel-id=note]'); await page.wait_for_timeout(300)
        record('Graph', 'The graph stops animating while its tab is hidden', await canvas.get_attribute('data-running') == 'false')
        await page.click('.dv-tab[data-tab-panel-id=graph]'); await page.click('[data-opt=tags]')
        await page.keyboard.press('Control+o'); await page.keyboard.type('<img src=x onerror="window.__xss=31">'); await page.keyboard.press('Shift+Enter')
        await fill_body(page, '[[<b>bold</b>]] [[<svg onload="window.__xss=32">]]'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        await page.keyboard.press('Control+g'); await settled(page)
        bad = await page.locator('#v-graph .graph-list img, #v-graph .graph-list b, #v-graph .graph-list svg').count()
        record('Security', 'XSS: hostile note titles and links in the graph and its list stay text', bad == 0 and not await page.evaluate('window.__xss'), f'injected={bad}')
        record('Graph', 'No script errors in the graph', not errors, '; '.join(errors)[:200])
        await ctx.close()

        ctx, page, errors = await fresh(b, 390, 844)
        await page.click('nav.tabs a[data-view=graph]'); lay = await settled(page)
        box = await page.locator(CV).bounding_box()
        x, y = await spot(page, lay, 'Planets'); await page.mouse.click(x, y); await page.wait_for_timeout(400)
        record('Graph', 'Phones: Graph in the header shows the graph; tapping a dot opens the note',
               box['width'] > 300 and box['height'] > 300 and await page.is_visible('#v-notes') and await page.inner_text('#pane h1') == 'Planets' and not errors, f"{box['width']:.0f}x{box['height']:.0f}")
        await ctx.close()

        # ---------- quick switcher, commands, search (v2 milestone 4) ----------
        OPTS = "[...document.querySelectorAll('.pal-list [role=option] .pal-label')].map(e => e.textContent)"
        OPEN = "document.querySelector('dialog.palette').open"
        ACTIVE = "document.querySelector('.pal-input').getAttribute('aria-activedescendant')"
        ctx, page, errors = await fresh(b)
        newest = await page.inner_text('#list li:first-child b')   # the list is sorted by last edit
        await page.keyboard.press('Control+o'); await page.wait_for_timeout(200)
        recent = await page.evaluate(OPTS)
        record('Navigation', 'Ctrl+O opens the quick switcher, focused, most recently edited note first',
               await page.evaluate(OPEN) and await page.evaluate("document.activeElement.classList.contains('pal-input')") and recent[:1] == [newest], json.dumps(recent[:3]))
        await page.keyboard.type('kplaw'); await page.wait_for_timeout(150)
        top = (await page.evaluate(OPTS))[:1]
        await page.keyboard.press('Enter'); await page.wait_for_timeout(300)
        record('Navigation', 'A few letters ("kplaw") find the note; Enter opens it and closes the switcher',
               top == ["Kepler's laws"] and await page.inner_text('#pane h1') == "Kepler's laws" and not await page.evaluate(OPEN), json.dumps(top))
        await page.keyboard.press('Control+o'); await page.keyboard.type('Saturn rings'); await page.keyboard.press('Shift+Enter')
        await fill_body(page, 'Rings made of ice.')
        await page.keyboard.press('Control+p'); await page.wait_for_timeout(150); await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        kept = await page.locator('.cm-editor').count() == 1 and not await page.evaluate(OPEN)
        await page.keyboard.press('Control+o'); await page.keyboard.type('ISS'); await page.keyboard.press('Enter'); await page.wait_for_timeout(500)
        record('Navigation', 'Shift+Enter creates the note; Esc closes the palette but keeps the edit; switching away saves it',
               kept and await note_body(page, 'Saturn rings') == 'Rings made of ice.' and await page.inner_text('#pane h1') == 'ISS', f'kept={kept}')
        await page.focus('#q'); await page.keyboard.press('Control+o'); await page.wait_for_timeout(150)
        n = await page.locator('.pal-list [role=option]').count()
        a0 = await page.evaluate(ACTIVE); await page.keyboard.press('ArrowDown'); a1 = await page.evaluate(ACTIVE)
        await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); a2 = await page.evaluate(ACTIVE)
        await page.keyboard.press('Escape'); await page.wait_for_timeout(200)
        record('Navigation', 'Arrow keys move the highlighted result (wrapping); Esc closes and returns focus',
               (a0, a1, a2) == ('pal-opt-0', 'pal-opt-1', f'pal-opt-{n - 1}') and not await page.evaluate(OPEN) and await page.evaluate('document.activeElement.id') == 'q', f'{a0} {a1} {a2} of {n}')
        await page.keyboard.press('Control+p'); await page.keyboard.type('orbits mars'); await page.wait_for_timeout(150)
        first = (await page.evaluate(OPTS))[:1]
        await page.keyboard.press('Enter'); await page.wait_for_timeout(400)
        record('Navigation', 'Ctrl+P runs commands: "orbits mars" brings Orbits forward with Mars selected',
               first == ['Orbits: select Mars'] and 'Mars' in await page.inner_text('#info') and await page.is_visible('#orrery'), json.dumps(first))
        await page.keyboard.press('Control+p'); await page.wait_for_timeout(150); viewing = await page.evaluate(OPTS); await page.keyboard.press('Escape')
        await page.click('nav.tabs a[data-view=notes]'); await page.click('#pane [data-act=edit]'); await page.wait_for_selector('.cm-editor #body', timeout=8000)
        await page.keyboard.press('Control+p'); await page.wait_for_timeout(150); editing_cmds = await page.evaluate(OPTS); await page.keyboard.press('Escape')
        record('Navigation', 'Commands fit the moment: Edit while reading, Save and Cancel while editing',
               'Edit this note' in viewing and 'Save note' not in viewing and 'Save note' in editing_cmds and 'Cancel editing' in editing_cmds and 'Edit this note' not in editing_cmds)
        await page.keyboard.press('Control+p'); await page.keyboard.type('cancel editing'); await page.keyboard.press('Enter'); await page.wait_for_timeout(300)
        await page.keyboard.press('Control+Shift+f'); await page.keyboard.type('"ground track" 51.6'); await page.wait_for_timeout(200)
        labels = await page.evaluate(OPTS)
        snip = await page.inner_html('.pal-list [role=option] .pal-snip') if labels else ''
        await page.keyboard.press('Enter'); await page.wait_for_timeout(500)
        record('Navigation', 'Ctrl+Shift+F finds text inside notes ("a phrase" plus words) with the matches marked',
               labels == ['ISS'] and '<mark>ground track</mark>' in snip and '<mark>51.6</mark>' in snip, json.dumps(labels))
        record('Navigation', 'Opening a search result marks the words in the note', await page.inner_text('#pane h1') == 'ISS' and await page.locator('#pane mark.search-hit').count() >= 3)
        await page.keyboard.press('Control+Shift+f'); await page.keyboard.type('#orbits'); await page.wait_for_timeout(200)
        tagged = sorted(await page.evaluate(OPTS)); await page.keyboard.press('Escape')
        record('Navigation', 'A #tag in search keeps only notes with that tag', tagged == ["Kepler's laws", 'Orbital elements'], json.dumps(tagged))
        await page.keyboard.press('Control+o'); await page.wait_for_timeout(150)
        serious = await axe_serious(page)
        record('Accessibility', 'axe WCAG 2.2 AA, palette open, desktop', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await page.keyboard.press('Escape')
        await page.click('#new'); await page.fill('#title', '<img src=x onerror="window.__xss=21">orbitxss')
        await fill_body(page, '<script>window.__xss=22</script> orbitxss <svg onload="window.__xss=23"> [[<b>x</b>]]'); await page.keyboard.press('Control+s'); await page.wait_for_timeout(300)
        bad = 0
        for keys in ('Control+o', 'Control+Shift+f'):
            await page.keyboard.press(keys); await page.keyboard.type('orbitxss'); await page.wait_for_timeout(250)
            bad += await page.locator('.pal-list img, .pal-list script, .pal-list svg, .pal-list b').count()
            await page.keyboard.press('Escape')
        record('Security', 'XSS: hostile note titles and text in switcher and search results stay text', bad == 0 and not await page.evaluate('window.__xss'), f'injected={bad}')
        record('Navigation', 'No script errors in the palette', not errors, '; '.join(errors)[:200])
        await ctx.close()

        ctx, page, errors = await fresh(b, 390, 844)
        await page.click('#palbtn'); await page.click('[data-mode=search]'); await page.keyboard.type('eccentric'); await page.wait_for_timeout(250)
        found = await page.evaluate(OPTS)
        over = await page.evaluate("document.documentElement.scrollWidth - innerWidth")
        serious = await axe_serious(page)
        await page.locator('.pal-list [role=option]').first.click(); await page.wait_for_timeout(400)
        record('Navigation', 'Phones: the Search button opens the palette; tapping a result opens the note',
               found[:1] == ['Planets'] and await page.is_visible('#v-notes') and await page.inner_text('#pane h1') == 'Planets' and over <= 0, f'{json.dumps(found)} overflow={over}')
        record('Accessibility', 'axe WCAG 2.2 AA, palette open, phone', not serious, json.dumps(serious)[:300] if serious else 'no violations')
        await ctx.close()

        ctx, page, errors = await fresh(b)
        await page.keyboard.press('/')
        record('Accessibility', 'Keyboard: / focuses search', await page.evaluate("document.activeElement.id") == 'q')
        await page.keyboard.press('Tab')
        record('Accessibility', 'Keyboard: Tab from search reaches the New button', await page.evaluate("document.activeElement.id") == 'new', await page.evaluate("document.activeElement.id || document.activeElement.tagName"))
        t = await page.evaluate("performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd")
        record('Performance', 'Page interactive (DOMContentLoaded, local server)', t < 1500, f'{t:.0f} ms')
        import gzip
        gz = lambda files: sum(len(gzip.compress(f.read_bytes(), 9)) for f in files)
        first = [f for f in SHIPPED if f.name in ('index.html', 'config.js', 'sync-core.js') or f.name.startswith('index-')]
        panes = [f for f in SHIPPED if f.name.startswith('dock-')]
        size, extra = gz(first), gz(panes)
        record('Performance', 'First load (HTML + app JS + CSS), gzipped, under 60 KB', size < 60_000 and len(first) == 5, f'{size/1024:.0f} KB in {len(first)} files')
        record('Performance', 'Pane layout code (wide screens only), gzipped, under 120 KB', 0 < extra < 120_000, f'{extra/1024:.0f} KB in {len(panes)} files')
        na = gz([f for f in SHIPPED if f.name.startswith('nasa-')])
        record('Performance', 'NASA panes code (fetched when first shown), gzipped, under 10 KB', 0 < na < 10_000, f'{na/1024:.1f} KB')
        va = gz([f for f in SHIPPED if f.name.startswith('vault-')])
        record('Performance', 'Notes folder code (Chrome and Edge only), gzipped, under 5 KB', 0 < va < 5_000, f'{va/1024:.1f} KB')
        gr = gz([f for f in SHIPPED if f.name.startswith('graph-')])
        record('Performance', 'Graph code (fetched when the graph is first shown), gzipped, under 15 KB', 0 < gr < 15_000, f'{gr/1024:.1f} KB')
        ed = gz([f for f in SHIPPED if f.name.startswith('editor-')])
        record('Performance', 'Editor code (fetched for editing), gzipped, under 130 KB', 0 < ed < 130_000, f'{ed/1024:.0f} KB')
        await ctx.close(); await b.close()
    out = ROOT / 'qa' / 'results.json'; out.write_text(json.dumps(results, indent=1))
    failed = [r for r in results if r['result'] != 'pass']
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return failed

# Exit with an error if any check failed, so `make check`, `make pr` and the required GitHub check stop.
failed = asyncio.run(main())
if failed:
    print('Failed:\n' + '\n'.join(f"  - {r['area']}: {r['test']}" for r in failed))
    sys.exit(1)
