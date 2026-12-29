// デモプレイ（…/honsen/?demo=1）をブラウザで操作して確認する。実行: node test/demo-ui-test.js（Playwright が必要）
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('assert');
const { chromium } = require('playwright');
const { loadGas } = require('./gas-mock');
const out = process.argv[2] || path.join(__dirname, 'shots', 'demo');
fs.mkdirSync(out, { recursive: true });
const g = loadGas({ now: Date.parse('2026-12-20T10:00:00+09:00') }); // タイトル戦の開始前でも練習できる
g.setup();
['鴨王', '青木', '石田', 'クラッシュマスダ'].forEach((n, i) => g.__sheets.players.appendRow([i === 0 ? 'A' : 'P0' + i, n, '', i === 0 ? 1800 : '', true, '']));
const st = g.__sheets.settings, setKey = (k, v) => { st.data[st.data.findIndex(r => r[0] === k)][1] = v; };
setKey('honsen_seeds', 'P01,P02,A,P03'); setKey('admin_key', 'k');
g.api('honsenAdmin', { admin_key: 'k', op: 'cards' });
const snap = () => JSON.stringify(Object.keys(g.__sheets).filter(k => !/^demo_/.test(k)).map(k => [k, g.__sheets[k].data]));
const before = snap();
const html = fs.readFileSync(path.join(__dirname, '..', 'honsen.html'), 'utf8').replace("var API_URL = '';", "var API_URL = '/api';");
(async () => {
  const bad = [];
  const server = http.createServer((q, r) => { let b = ''; q.on('data', c => b += c); q.on('end', () => {
    if (q.url === '/api') { const x = JSON.parse(b); if (/demo=1/.test(q.headers.referer || '') && !x.payload.demo) bad.push(x.action); r.end(JSON.stringify(g.api(x.action, x.payload))); return; }
    r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.setHeader('Referrer-Policy', 'unsafe-url');
    r.end(q.url.startsWith('/honsen/watch/') ? html.replace(/^var VIEW_ONLY = false;/m, 'var VIEW_ONLY = true;') : html);
  }); });
  await new Promise(r => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port, browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['camera', 'microphone'] });
  await ctx.route(/youtube\.com/, r => r.fulfill({ contentType: 'text/html', body: 'yt' }));
  const errors = [], open = async u => { const p = await ctx.newPage(); p.on('pageerror', e => errors.push(u + ': ' + e.message)); await p.goto(base + u); return p; };
  const shot = (p, n) => p.screenshot({ path: path.join(out, n + '.png') });
  const v = await open('/honsen/watch/?demo=1');
  await v.waitForSelector('text=デモはまだ始まっていません');
  const p = await open('/honsen/?demo=1');
  await p.waitForSelector('[data-demogo]');
  assert.strictEqual(await p.$$eval('#tabs button', b => b.filter(x => x.offsetParent).map(x => x.textContent).join()), 'タイトル戦,履歴');
  assert(!(await p.isVisible('#adminBtn')));
  await p.selectOption('[data-demosel="0"]', 'P03'); await p.selectOption('[data-demosel="1"]', 'P01');
  await shot(p, '1_setup');
  await p.click('[data-demogo]'); await p.waitForSelector('.tscore');
  assert.match(await p.textContent('.tscore'), /クラッシュマスダ.*0 - 0.*青木/);
  await p.waitForTimeout(2600); await shot(p, '2_title');
  for (let n = 1; n <= 5; n++) {
    if (await p.$('.champ')) break;
    await p.click('[data-start="T' + n + '"]');
    if (n === 1) await p.click('[data-sfirst="1"]');
    await p.click('#startBtn'); await p.waitForSelector('#okThrow');
    if (n === 1) {
      await p.click('[data-pt="7"]'); await p.click('#okThrow'); await p.waitForTimeout(2600); await shot(p, '3_score');
      await p.waitForFunction(() => !syncing && LC[scoringId].ver <= LC[scoringId].sentVer, null, { timeout: 15000 });
      await v.click('#reloadBtn'); await v.click('.game[data-watch]'); await v.waitForSelector('.board');
      assert.strictEqual(await v.textContent('.board .t1 .big'), '7');
      const o = await open('/honsen/watch/?demo=1&overlay=auto'); await o.waitForSelector('.ovrow'); await o.close();
    }
    for (let i = 0; i < 6 && !(await p.$('#confirmEnd')); i++) {
      if (await p.$('#legStart')) { if (await p.isDisabled('#legStart')) await p.click('[data-dfirst="1"]'); await p.click('#legStart'); }
      await p.click('[data-demofill]');
    }
    await p.click('#confirmEnd'); await p.waitForFunction(() => !scoringId, null, { timeout: 15000 });
    await p.click('nav [data-tab=title]'); await p.waitForSelector('.tscore');
    g.__advance(2000);
  }
  await p.waitForSelector('.champ');
  await p.click('nav [data-tab=log]'); await p.click('.match.tap[data-sct]'); await p.waitForSelector('.sct');
  await p.click('nav [data-tab=title]'); await p.click('[data-demonew]'); await p.click('[data-demogo]');
  await p.waitForFunction(() => S.matches.length === 0 && !document.querySelector('.champ'));
  // 映像配信: 中継サービスの準備がなくても、撮る端末から見る端末へ映像が届く
  await p.locator('[data-democam]').scrollIntoViewIfNeeded(); await shot(p, '4_video_guide');
  await p.click('[data-democam]'); await p.waitForSelector('#lvGo'); await p.click('#lvGo');
  await p.waitForFunction(() => CAST.state === 'on');
  await v.click('#watchBack').catch(() => {}); await v.click('#reloadBtn'); await v.click('.game[data-watch]');
  const playing = q => q.waitForFunction(() => { const e = document.getElementById('lvVideo'); return e && e.videoWidth > 0 && e.currentTime > .5 && document.getElementById('lvNote').hidden; }, null, { timeout: 40000 });
  await playing(v);
  await p.waitForFunction(() => /見ている端末: 1台/.test(document.getElementById('lvWho').textContent), null, { timeout: 10000 });
  await p.evaluate(() => scrollTo(0, 0)); await v.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(2600);
  await shot(p, '5_cast'); await shot(v, '6_view');
  await p.click('[data-lv=flip]'); await p.waitForTimeout(1000); // カメラを切り替えても映像が続く
  const t0 = await v.evaluate(() => document.getElementById('lvVideo').currentTime);
  await v.waitForFunction(t => document.getElementById('lvVideo').currentTime > t + 1, t0, { timeout: 10000 });
  // 撮る側との接続が切れたら、見る側が自動でつなぎ直す
  await v.evaluate(() => { const pc = LV.pc, f = pc.onconnectionstatechange; pc.close(); Object.defineProperty(pc, 'connectionState', { value: 'failed' }); f(); });
  await v.waitForFunction(() => LV.pc && LV.pc.connectionState === 'connected', null, { timeout: 40000 }); await playing(v);
  await p.click('#lvEnd'); await p.click('#lvEnd');
  await v.waitForFunction(() => document.getElementById('liveBox').hidden, null, { timeout: 15000 });
  // 本番の画面はデモの影響を受けない
  const real = await open('/honsen/'); await real.waitForSelector('.lgtable');
  assert.strictEqual(await real.evaluate(() => S.matches.length + '/' + S.title + '/' + document.title), '0/null/鴨王戦 本戦');
  await real.click('#adminBtn'); await real.fill('#adminKey', 'k'); await real.click('#adminLogin');
  await real.waitForSelector('[data-vcopy="' + base + '/honsen/?demo=1"]');
  assert.strictEqual(snap(), before, '本番のシートが変わった');
  assert.deepStrictEqual(bad, []); assert.deepStrictEqual(errors, []);
  console.log('デモプレイの画面テスト: OK（スクリーンショット: ' + out + '）');
  await browser.close(); server.close();
})().catch(e => { console.error('NG', e); process.exit(1); });
