// ライブ配信（YouTube の埋め込み・ボタン、配信用スコア画面、アプリからの直接配信）をブラウザで確認する
// 実行: node test/live-ui-test.js（Playwright が必要）
// 中継サービス（Cloudflare Realtime）の代わりに、別のページで動く小さな中継を使い、本物の受付（cloudflare/live-worker.js）を通して映像が届くかまで見る
const fs = require('fs'), path = require('path'), http = require('http'), assert = require('assert');
const { chromium } = require('playwright');
const { loadGas } = require('./gas-mock');
const out = process.argv[2] || path.join(__dirname, 'shots', 'live');
fs.mkdirSync(out, { recursive: true });
const g = loadGas({ now: Date.parse('2026-12-11T10:00:00+09:00') });
g.setup();
['鴨王', '青木', '石田', '上野', 'クラッシュマスダ'].forEach((n, i) => g.__sheets.players.appendRow([i === 0 ? 'A' : 'P0' + i, n, '', i === 0 ? 1800 : '', true, '']));
const st = g.__sheets.settings, setKey = (k, v) => { st.data[st.data.findIndex(r => r[0] === k)][1] = v; };
setKey('honsen_seeds', 'P01,P02,A,P03,P04'); setKey('admin_key', 'k');
g.api('honsenAdmin', { admin_key: 'k', op: 'cards' });
const html = fs.readFileSync(path.join(__dirname, '..', 'honsen.html'), 'utf8').replace("var API_URL = '';", "var API_URL = '/api';");
const N = p => ({ kind: 'normal', points: p });

(async () => {
  const workerFile = path.join(require('os').tmpdir(), 'live-worker-' + process.pid + '.mjs');
  fs.copyFileSync(path.join(__dirname, '..', 'cloudflare', 'live-worker.js'), workerFile);
  const worker = (await import('file://' + workerFile)).default;
  fs.unlinkSync(workerFile);
  let base, sfuPage, sfuDown = false;
  const watchCalls = [];
  // 受付が中継サービスを呼ぶところだけ差し替える
  const realFetch = global.fetch;
  global.fetch = async (url, o) => {
    assert(url.startsWith('https://rtc.live.cloudflare.com/v1/apps/app1/'), url);
    assert.strictEqual(o.headers.Authorization, 'Bearer sec1');
    if (sfuDown) return new Response('{"errorCode":"down"}', { status: 503 });
    const r = await sfuPage.evaluate(([u, m, b]) => window.sfu(u, m, b), [url.split('/apps/app1')[1], o.method, o.body ? JSON.parse(o.body) : null]);
    return new Response(JSON.stringify(r), { status: 200 });
  };
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', async () => {
      if (req.url === '/api') {
        const b = JSON.parse(body);
        if (/\/watch\//.test(req.headers.referer || '')) watchCalls.push(b.action);
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(g.api(b.action, b.payload))); return;
      }
      if (req.url.startsWith('/w/')) {
        const r = await worker.fetch(new Request('https://w.test' + req.url.slice(2), { method: req.method, headers: { Origin: base }, body }), { APP_ID: 'app1', APP_SECRET: 'sec1', ALLOW_ORIGIN: base });
        res.statusCode = r.status; res.setHeader('Content-Type', 'application/json'); res.end(await r.text()); return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.url === '/sfu') { res.end('<!DOCTYPE html><title>sfu</title>'); return; }
      res.end(req.url.startsWith('/honsen/watch/') ? html.replace(/^var VIEW_ONLY = false;/m, 'var VIEW_ONLY = true;') : html);
    });
  });
  await new Promise(r => server.listen(0, r));
  base = 'http://localhost:' + server.address().port;
  // 受付は鍵なし・別の画面からは使えない
  const wk = (p, h, env, b) => worker.fetch(new Request('https://w.test' + p, { method: 'POST', headers: h, body: JSON.stringify(b || {}) }), env);
  assert.strictEqual((await wk('/check', { Origin: 'https://evil.test' }, { APP_ID: 'app1', APP_SECRET: 'sec1' })).status, 403);
  assert.strictEqual((await wk('/check', { Origin: base }, { ALLOW_ORIGIN: base })).status, 500);
  assert.strictEqual((await wk('/view', { Origin: base }, { ALLOW_ORIGIN: base, APP_ID: 'app1', APP_SECRET: 'sec1' }, { session: '../x', tracks: ['video'] })).status, 400);

  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['camera', 'microphone'] });
  await ctx.route(/youtube\.com/, r => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<body style="margin:0;background:#234;color:#fff;font:20px sans-serif;display:grid;place-items:center;height:100vh">YouTube の映像（テスト用）</body>' }));
  const errors = [];
  const open = async u => { const p = await ctx.newPage(); p.on('pageerror', e => errors.push(u + ': ' + e.message)); await p.goto(base + u); return p; };
  sfuPage = await open('/sfu');
  await sfuPage.evaluate(() => {
    const S = {}; let n = 0;
    const gathered = pc => new Promise(r => { if (pc.iceGatheringState === 'complete') r(); pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); });
    window.sfu = async (url, method, b) => {
      if (url === '/sessions/new') { const id = 'session-' + (++n) + '-xxxx'; S[id] = { pc: new RTCPeerConnection({ bundlePolicy: 'max-bundle' }), tracks: {} }; return { sessionId: id }; }
      const m = /^\/sessions\/([^/]+)\/(.*)$/.exec(url), s = S[m[1]];
      if (m[2] === 'tracks/new' && b.sessionDescription) {
        await s.pc.setRemoteDescription(b.sessionDescription);
        s.pc.getTransceivers().forEach(t => { const x = b.tracks.find(y => y.mid === t.mid); s.tracks[x.trackName] = t.receiver.track; });
        await s.pc.setLocalDescription(await s.pc.createAnswer()); await gathered(s.pc);
        return { sessionDescription: { type: 'answer', sdp: s.pc.localDescription.sdp }, tracks: b.tracks };
      }
      if (m[2] === 'tracks/new') {
        b.tracks.forEach(t => s.pc.addTrack(S[t.sessionId].tracks[t.trackName]));
        await s.pc.setLocalDescription(await s.pc.createOffer()); await gathered(s.pc);
        return { requiresImmediateRenegotiation: true, sessionDescription: { type: 'offer', sdp: s.pc.localDescription.sdp }, tracks: b.tracks };
      }
      if (m[2] === 'renegotiate' && method === 'PUT') { await s.pc.setRemoteDescription(b.sessionDescription); return {}; }
      throw new Error('未対応: ' + url);
    };
    window.sfuKill = () => Object.values(S).forEach(s => s.pc.close());
  });
  const start = (card, dev) => { const r = g.api('honsenStart', { card_id: card, first_team: 1, device: dev }); if (!r.ok) throw new Error(r.error); g.__advance(1000); return r.data.started; };
  const sync = (id, throws, rev, dev) => { const r = g.api('honsenSync', { match_id: id, throws, leg3_first: null, leg_orders: [], base_rev: rev, device: dev }); if (!r.ok) throw new Error(r.error); };
  const m1 = start('L1', 'd1');
  sync(m1, [N(12), N(5), N(12)], 0, 'd1');

  // ① YouTube をアプリの中に出す
  const p = await open('/honsen/');
  await p.click('nav button[data-tab=play]');
  await p.click('.match [data-watch], .match.tap[data-watch]');
  // はじめはオフ。運営メニューでオンにすると使える
  await p.waitForSelector('.board');
  assert.strictEqual(await p.$('#videoOps'), null);
  await p.click('#adminBtn'); await p.fill('#adminKey', 'k'); await p.click('#adminLogin');
  await p.waitForSelector('[data-liveon="1"]'); assert.strictEqual(await p.$('#liveUrl'), null);
  await p.click('[data-liveon="1"]'); await p.waitForSelector('#liveUrl');
  await p.click('nav button[data-tab=play]'); await p.click('.match.tap[data-watch]');
  await p.click('[data-vopen]');
  await p.click('[data-vkind=embed]');
  await p.fill('#vUrl', 'https://example.com/x');
  await p.evaluate(() => pollWatch()); await p.waitForTimeout(500); // 入力中に観戦画面が更新されても消えない
  assert.strictEqual(await p.inputValue('#vUrl'), 'https://example.com/x');
  await p.click('[data-vsave]');
  await p.waitForSelector('.toast.err');
  await p.fill('#vUrl', 'https://youtube.com/live/dQw4w9WgXcQ?feature=share');
  await p.click('[data-vsave]');
  await p.waitForSelector('#liveBox iframe');
  assert.match(await p.getAttribute('#liveBox iframe', 'src'), /^https:\/\/www\.youtube\.com\/embed\/dQw4w9WgXcQ\?/);
  assert.strictEqual(await p.getAttribute('#liveBox iframe', 'referrerpolicy'), 'strict-origin-when-cross-origin');
  await p.evaluate(() => { document.querySelector('#liveBox iframe').dataset.same = '1'; });
  sync(m1, [N(12), N(5), N(12), N(7)], 1, 'd1');
  await p.evaluate(() => pollWatch());
  await p.waitForFunction(() => document.querySelector('.board .t2 .big').textContent === '12');
  assert.strictEqual(await p.getAttribute('#liveBox iframe', 'data-same'), '1', '点数の更新で映像が作り直された');
  await p.waitForTimeout(2700);
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ path: path.join(out, '1_youtube.png') });
  await p.click('#watchBack');
  assert.strictEqual(await p.$('#liveBox iframe'), null);
  assert(await p.$('.badge.live'), '一覧に「ライブ」の印がない');

  // ② ボタンで YouTube を開く ＋ 配信用スコア画面
  await p.click('.match.tap[data-watch]');
  await p.click('[data-vopen]'); await p.click('[data-vkind=link]');
  const ov = await p.getAttribute('[data-vcopy]', 'data-vcopy');
  assert.strictEqual(ov, base + '/honsen/watch/?overlay=' + m1);
  await p.fill('#vUrl', 'https://youtu.be/dQw4w9WgXcQ');
  await p.locator('#videoOps').scrollIntoViewIfNeeded();
  await p.screenshot({ path: path.join(out, '2_choose.png') });
  await p.click('[data-vsave]');
  await p.waitForSelector('#liveBox a:has-text("ライブを見る")');
  assert.strictEqual(await p.$('#liveBox iframe'), null);
  const o = await open('/honsen/watch/?overlay=auto');
  await o.setViewportSize({ width: 1280, height: 720 });
  await o.waitForSelector('.ovrow');
  assert.match(await o.textContent('#ov'), /青木.*24.*石田.*12.*次: 青木.*あと26点/s);
  assert(!(await o.isVisible('header')) && !(await o.isVisible('#main')));
  assert.strictEqual(await o.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgba(0, 0, 0, 0)');
  sync(m1, [N(12), N(5), N(12), N(7), { kind: 'miss' }], 2, 'd1');
  await o.waitForFunction(() => /次: 石田/.test(document.getElementById('ov').textContent), null, { timeout: 8000 });
  await o.screenshot({ path: path.join(out, '3_overlay.png'), clip: { x: 0, y: 0, width: 1280, height: 250 } });
  await o.close();

  // ③ アプリから直接配信する。受付の URL がないうちは、端末どうしを直接つなぐ
  await p.click('[data-vopen]'); await p.click('[data-vkind=app]');
  assert.match(await p.textContent('#videoOps'), /3台まで/);
  await p.click('[data-vcam]'); await p.waitForSelector('#lvGo'); await p.click('#lvGo');
  await p.waitForFunction(() => CAST.state === 'on' && /^p2p-/.test(CAST.session));
  const views = [];
  for (let i = 0; i < 4; i++) { const q = await open('/honsen/watch/'); await q.evaluate(id => openWatch(id), m1); views.push(q); }
  await p.waitForFunction(() => /見ている端末: 3台/.test(document.getElementById('lvWho').textContent), null, { timeout: 45000 });
  await p.waitForTimeout(3000);
  assert.strictEqual((await Promise.all(views.map(q => q.evaluate(() => document.getElementById('lvVideo').videoWidth > 0)))).filter(Boolean).length, 3); // 4台目は待つ
  for (const q of views) await q.close();
  await p.click('#lvEnd'); await p.click('#lvEnd'); await p.waitForFunction(id => !CAST && !(watchData || findM(id)).video, m1);
  await p.evaluate(() => pollWatch()); await p.click('[data-vopen]'); await p.click('[data-vkind=app]');
  setKey('live_worker_url', base + '/w');
  await p.click('#reloadBtn');
  await p.waitForSelector('[data-vcam]');
  await p.click('[data-vcam]');
  await p.waitForSelector('#lvGo');
  await p.waitForFunction(() => document.getElementById('lvVideo').videoWidth > 0);
  sfuDown = true; await p.click('#lvGo');
  await p.waitForSelector('.toast.err'); await p.waitForSelector('#lvGo:not([hidden])'); // 失敗したらもう一度押せる
  sfuDown = false; await p.click('#lvGo');
  await p.waitForSelector('#lvOn:not([hidden])', { timeout: 20000 });
  await p.waitForTimeout(2700); await p.screenshot({ path: path.join(out, '4_cast.png') });
  const v = await open('/honsen/watch/');
  await v.click('nav button[data-tab=play]'); await v.click('.match.tap[data-watch]');
  const playing = () => v.waitForFunction(() => { const e = document.getElementById('lvVideo'); return e && e.videoWidth > 0 && e.currentTime > 0.5 && document.getElementById('lvNote').hidden; }, null, { timeout: 30000 });
  await playing();
  assert.strictEqual(await v.evaluate(() => document.getElementById('lvVideo').srcObject.getTracks().length), 2);
  assert(!(await v.$('#videoOps')), '観戦用ページに映像を付ける欄がある');
  await v.click('#lvSound'); assert.strictEqual(await v.evaluate(() => document.getElementById('lvVideo').muted), false);
  await v.screenshot({ path: path.join(out, '5_view.png') });
  // カメラの切り替え
  await p.click('[data-lv=flip]'); await p.waitForFunction(() => CAST.facing === 'user');
  // 中継が切れたら、配信する側も見る側も自動でつなぎ直す
  const s0 = await p.evaluate(() => CAST.session);
  await sfuPage.evaluate(() => window.sfuKill());
  await p.waitForFunction(s => CAST.session !== s && CAST.state === 'on', s0, { timeout: 60000 });
  await v.evaluate(() => pollWatch());
  await v.waitForFunction(s => LV.key.indexOf(s) < 0, s0, { timeout: 15000 });
  await playing();
  // 続けて配信: 試合が終わり、次の試合に同じ配信を付ける
  sync(m1, [N(12), N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(2), N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(2)].slice(0, 9).concat([N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(2)]), 3, 'd1');
  const m2 = start('L2', 'd1');
  await p.evaluate(() => { closeWatch(); return load(); });
  await p.click('.match.tap[data-watch="' + m2 + '"]');
  await p.click('[data-vcast]');
  await p.waitForFunction(id => findM(id).video, m2);
  await v.evaluate(() => { pollWatch(); return load(); });
  await v.waitForSelector('button[data-watch="' + m2 + '"]'); await v.click('button[data-watch="' + m2 + '"]');
  await playing();
  await p.click('#lvEnd'); await p.click('#lvEnd');
  await p.waitForFunction(id => !CAST && !findM(id).video, m2);
  assert.strictEqual(await p.isVisible('#liveBox'), false);

  // 運営: 受付の URL の確認
  await p.click('#adminBtn'); await p.waitForSelector('#liveUrl');
  await p.locator('#liveUrlSave').scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(out, '6_admin.png') });

  // 終わった試合に録画を付けると、スコア表と一緒に見られる
  g.api('honsenVideo', { match_id: m1, op: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', device: 'x' });
  await v.click('#reloadBtn'); await v.click('nav button[data-tab=log]'); await v.click('.match.tap[data-sct="' + m1 + '"]');
  await v.waitForSelector('#liveBox iframe'); await v.waitForSelector('.sct');
  assert(!/autoplay=1/.test(await v.getAttribute('#liveBox iframe', 'src')));
  assert(watchCalls.every(a => ['honsen', 'honsenWatch', 'honsenThrows', 'honsenPeer'].includes(a)), '観戦用ページが書き込みの API を呼んだ');
  // オフにすると、映像も印も見る側から消える
  await p.click('[data-liveon="0"]'); await p.waitForSelector('[data-liveon="1"]');
  await p.locator('[data-liveon]').scrollIntoViewIfNeeded(); await p.screenshot({ path: path.join(out, '7_admin_off.png') });
  await v.click('#reloadBtn'); await v.waitForFunction(() => document.getElementById('liveBox').hidden);
  assert.strictEqual(await v.$('.badge.live'), null);
  if (errors.length) throw new Error('画面のエラー: ' + errors.join(' / '));
  global.fetch = realFetch;
  console.log('ライブ配信の画面テスト: OK（スクリーンショット: ' + out + '）');
  await browser.close(); server.close();
})().catch(e => { console.error('NG', e); process.exit(1); });
