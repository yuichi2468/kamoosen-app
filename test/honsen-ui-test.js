// 本戦（順位戦・タイトル戦）の画面の動作確認: モックの Apps Script を HTTP で立て、ブラウザで操作する（順位戦 設計書）
// 実行: node test/honsen-ui-test.js [スクリーンショット保存先]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { loadGas } = require('./gas-mock');

const out = process.argv[2] || path.join(__dirname, 'shots', 'honsen');
fs.mkdirSync(out, { recursive: true });
const g = loadGas({ now: Date.parse('2026-12-11T10:00:00+09:00') });
g.setup();
const names = ['鴨王', '青木', '石田', '上野', '江藤', '大西', 'クラッシュマスダ', '木村', '工藤', '小林'];
names.forEach((n, i) => g.__sheets.players.appendRow([i === 0 ? 'A' : 'P' + String(i).padStart(2, '0'), n, '', i === 0 ? 1800 : '', true, '']));
const st = g.__sheets.settings, setKey = (k, v) => { st.data[st.data.findIndex(r => r[0] === k)][1] = v; };
setKey('honsen_seeds', 'P01,P02,A,P03,P04,P05,P06,P07,P08');
setKey('admin_key', 'k');

const html = fs.readFileSync(path.join(__dirname, '..', 'honsen.html'), 'utf8');
const viewCalls = [];
const server = http.createServer((req, res) => {
  if (req.method === 'POST') {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const b = JSON.parse(body);
      if (/\/watch\//.test(req.headers.referer || '')) viewCalls.push(b.action);
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(g.api(b.action, b.payload)));
    }); return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  let h = html.replace("var API_URL = '';", "var API_URL = '/api';");
  if (req.url.indexOf('/honsen/watch/') === 0) h = h.replace(/^var VIEW_ONLY = false;/m, 'var VIEW_ONLY = true;');
  res.end(h);
});
const N = p => ({ kind: 'normal', points: p });
const legW = wf => wf ? [N(12), N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(2)] : [N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(12), N(5), N(2)];

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const shot = n => page.screenshot({ path: path.join(out, n + '.png'), fullPage: true });
  await page.goto(base + '/honsen/');
  await page.waitForSelector('.lgtable');
  if (!(await page.textContent('#main')).includes('対戦表はまだできていません')) throw new Error('対戦表の前の案内がない');
  // 運営: 対戦表を作る
  await page.click('#adminBtn');
  await page.fill('#adminKey', 'k');
  await page.click('#adminLogin');
  await page.waitForSelector('[data-hop=cards]');
  await page.click('[data-hop=cards]'); await page.click('[data-hop=cards]');
  await page.waitForSelector('[data-hop=forfeit]');
  await shot('6_admin');
  // ほかの試合を API で入れておく（星取表の表示用）
  const playApi = (card, first, throws, leg3) => { let r = g.api('honsenStart', { card_id: card, first_team: first, device: 'x' }); if (!r.ok) throw new Error(r.error); r = g.api('honsenSync', { match_id: r.data.started, throws, leg3_first: leg3, leg_orders: [], base_rev: 0, device: 'x' }); if (!r.ok) throw new Error(r.error); };
  playApi('L2', 1, [].concat(legW(true), legW(false)));               // 青木 vs 鴨王: 青木 2-0
  playApi('L9', 2, [].concat(legW(true), legW(true), legW(false)), 2); // 石田 vs 鴨王: 1-1 から
  g.api('honsenAdmin', { admin_key: 'k', op: 'walkover', card_id: 'L10', winner: 'P02' });
  // 試合タブ: 青木 vs 石田（L1）を始める
  await page.click('nav button[data-tab=play]');
  await page.waitForSelector('.hoshi.play [data-start=L1]');
  await page.selectOption('#meSel', 'P02');
  await page.waitForSelector('.hoshi.play tr.hl');
  if ((await page.$$('.hoshi.play td[data-start=L1]')).length !== 2) throw new Error('対戦表の▶が両側に出ていない');
  if (!/^\d+\/36試合終了/.test((await page.textContent('#progress')).trim())) throw new Error('○/36 の表示がない');
  if (await page.$$eval('.hoshi.play th.colh', ths => ths.some(t => t.scrollHeight > t.clientHeight + 1))) throw new Error('列見出しの名前がはみ出している');
  await shot('2_play');
  await page.click('.hoshi.play td[data-start=L1] >> nth=0');
  await page.waitForSelector('.chooser');
  if (!(await page.textContent('.chooser')).includes('青木')) throw new Error('先攻・後攻を選ぶ人が予選順位の上の人になっていない');
  if (!(await page.isDisabled('#startBtn'))) throw new Error('先攻を選ぶ前に始められる');
  await page.click('[data-sfirst="1"]');
  await shot('3_start');
  await page.click('#startBtn');
  await page.waitForSelector('#okThrow');
  // 1セット目: 青木が 12×4+2 で上がる（石田は毎回5点）
  const thr = async p => { if (p) await page.click('[data-pt="' + p + '"]'); await page.click('#okThrow'); };
  for (const p of [12, 5, 12, 5, 12, 5, 12, 5, 2]) await thr(p);
  await page.waitForSelector('.sctabs, .nextbar');
  await shot('4_scoring');
  // 2セット目: 石田が先攻。石田が3連続ミス
  for (const p of [0, 10, 0, 10, 0]) await thr(p);
  await page.waitForSelector('#confirmEnd');
  await page.click('#confirmEnd');
  await page.waitForFunction(() => !scoringId, null, { timeout: 8000 }).catch(async e => { await shot('debug'); console.log('toast', await page.textContent('#toast'), await page.evaluate(() => JSON.stringify({ LC, syncing }))); throw e; });
  await page.click('nav button[data-tab=rank]');
  await page.waitForSelector('.hoshi');
  const top = await page.$$eval('.lgtable tbody tr', trs => trs.map(t => t.children[1].textContent));
  if (!top[0].includes('青木')) throw new Error('1位が青木になっていない: ' + top.join(','));
  await shot('1_rank');
  // 星取表から スコア表を開く
  await page.click('.hoshi td.w.tap');
  await page.waitForSelector('.sct', { timeout: 8000 }).catch(async e => { await shot('debug2'); console.log(await page.textContent('#main')); throw e; });
  await shot('5_scoretable');
  await page.click('[data-scback]');
  // 観戦用ページ: 始めるボタン・運営ボタンがなく、書き込みの API を呼ばない
  const v = await browser.newPage({ viewport: { width: 390, height: 844 } });
  v.on('pageerror', e => errors.push('watch: ' + e.message));
  await v.goto(base + '/honsen/watch/');
  await v.waitForSelector('.lgtable');
  await v.click('nav button[data-tab=play]');
  await v.waitForSelector('.hoshi.play');
  if (await v.$('[data-start]')) throw new Error('観戦用ページに「始める」がある');
  if (await v.isVisible('#adminBtn')) throw new Error('観戦用ページに運営ボタンがある');
  if (viewCalls.some(a => a !== 'honsen' && a !== 'honsenWatch' && a !== 'honsenThrows')) throw new Error('観戦用ページが書き込みの API を呼んだ: ' + viewCalls);
  // 日程タブ: 青木が 12/15 の 18・19時台を入れる。上野は API で 19・20時台（石田とはもう対戦済み） → 2人とも空いている 19時台が出る
  g.api('schedSet', { player_id: 'P03', items: [{ date: '2026-12-15', hour: 19 }, { date: '2026-12-15', hour: 20 }], honsen: true, device: 'x' });
  await page.click('nav button[data-tab=sched]');
  await page.waitForSelector('#schMe');
  await page.selectOption('#schMe', 'P01');
  await page.waitForSelector('#schGrid');
  await page.click('[data-sday="3"]'); // 12/14〜12/16
  await page.click('#schGrid td[data-sd="2026-12-15"][data-sh="18"]');
  await page.click('#schGrid td[data-sd="2026-12-15"][data-sh="19"]');
  await page.click('[data-sselgo]');
  await page.waitForSelector('[data-splace]');
  if (await page.$('[data-sformat]')) throw new Error('本戦の日程に希望形式が出ている');
  await page.click('[data-splace="高原"]');
  await page.click('[data-sgear="set"][data-son="1"]');
  await shot('9_sched_form');
  await page.click('[data-ssave]');
  await page.waitForFunction(() => !schForm && SCH.slots.some(x => x.p === 'P01'));
  { const sl = await page.evaluate(() => SCH.slots.filter(x => x.p === 'P01'));
    if (sl.length !== 2 || sl[0].place !== '高原' || sl[0].gear !== 'set') throw new Error('場所・セットが保存されていない: ' + JSON.stringify(sl)); }
  { const tx = await page.textContent('#main');
    if (!/対戦できる時間[\s\S]*上野[\s\S]*12\/15\(火\) 19時台/.test(tx)) throw new Error('2人とも空いている時間が出ていない: ' + tx.slice(0, 600)); }
  await shot('8_sched');
  if (await v.$('nav button[data-tab=sched]')) throw new Error('観戦用ページに日程タブがある');
  await page.click('nav button[data-tab=title]');
  if (!(await page.textContent('#main')).includes('運営が確定すると始められます')) throw new Error('確定前のタイトル戦タブの案内がない');
  // タイトル戦: 残りを不戦勝・没収にして確定
  const S = g.api('honsen', {}).data;
  S.cards.filter(c => c.status === 'open').forEach((c, i) => g.api('honsenAdmin', { admin_key: 'k', op: i % 2 ? 'forfeit' : 'walkover', card_id: c.card_id, winner: c.p1 }));
  let r = g.api('honsenAdmin', { admin_key: 'k', op: 'confirmLeague' }); if (!r.ok) throw new Error(r.error);
  g.__setNow(Date.parse('2026-12-24T10:00:00+09:00'));
  await page.click('#reloadBtn');
  await page.click('nav button[data-tab=title]');
  await page.waitForSelector('[data-start=T1]');
  await page.click('[data-start=T1]');
  await page.waitForSelector('.chooser');
  if (!(await page.textContent('.chooser')).includes('ドローショット')) throw new Error('1試合目がドローショットになっていない');
  await page.click('[data-sfirst="2"]');
  await page.click('#startBtn');
  await page.waitForSelector('#okThrow');
  await page.click('#closeScore');
  await page.click('nav button[data-tab=title]');
  await page.waitForSelector('.tscore');
  await shot('7_title');
  if (errors.length) throw new Error('画面のエラー: ' + errors.join(' / '));
  console.log('本戦の画面テスト: OK（スクリーンショット: ' + out + '）');
  await browser.close(); server.close();
})().catch(e => { console.error('NG', e); process.exit(1); });
