/**
 * 鴨王戦 ライブ配信の受付（Cloudflare Worker）。ライブ配信 設計書 第5章
 *
 * アプリから直接配信するとき、画面（honsen.html）と Cloudflare Realtime（映像の中継）の間に入る。
 * 中継サービスの鍵を画面に出さないためのもので、できることは「配信を始める」「映像を見る」の2つだけ。
 *
 * 使い方: Cloudflare の Worker にこのファイルの中身を貼り付け、次の2つを「変数とシークレット」に入れる。
 *   APP_ID      … Realtime の Serverless SFU で作ったアプリの App ID
 *   APP_SECRET  … 同じアプリの App Secret（種類は必ず「シークレット」にする）
 *   ALLOW_ORIGIN（省略可）… 使ってよい画面の場所。別の場所で公開するときだけ入れる
 */
const API = 'https://rtc.live.cloudflare.com/v1/apps/';
const DEFAULT_ORIGIN = 'https://yuichi2468.github.io';
const ID = /^[A-Za-z0-9_-]{8,128}$/;
const TRACK = /^[A-Za-z0-9_-]{1,64}$/;

function reply(status, body, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin'
    }
  });
}

async function sfu(env, method, path, body) {
  const res = await fetch(API + env.APP_ID + path, {
    method,
    headers: { 'Authorization': 'Bearer ' + env.APP_SECRET, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  const bad = data.errorCode || (data.tracks || []).map(t => t.errorCode).filter(Boolean)[0];
  if (!res.ok || bad) throw new Error('中継サービスのエラー（' + res.status + (bad ? ' ' + bad : '') + '）');
  return data;
}

const isSdp = s => typeof s === 'string' && s.startsWith('v=0') && s.length < 60000;

export default {
  async fetch(req, env) {
    const allow = env.ALLOW_ORIGIN || DEFAULT_ORIGIN;
    if (req.headers.get('Origin') !== allow) return reply(403, { error: 'この画面からは使えません' }, allow);
    if (req.method === 'OPTIONS') return reply(200, {}, allow);
    if (req.method !== 'POST') return reply(405, { error: '使えない操作です' }, allow);
    if (!env.APP_ID || !env.APP_SECRET) return reply(500, { error: 'APP_ID と APP_SECRET が入っていません' }, allow);
    const path = new URL(req.url).pathname;
    try {
      const p = await req.json();
      if (path === '/check') { // 鍵が正しいかの確認
        await sfu(env, 'POST', '/sessions/new');
        return reply(200, { ok: true }, allow);
      }
      if (path === '/publish') { // 配信する側: 映像と音声を送る
        const tracks = Array.isArray(p.tracks) ? p.tracks : [];
        if (!isSdp(p.sdp) || !tracks.length || tracks.length > 2 || !tracks.every(t => TRACK.test(t.name) && /^\d{1,3}$/.test(t.mid))) return reply(400, { error: '送られた内容が正しくありません' }, allow);
        const s = await sfu(env, 'POST', '/sessions/new');
        const r = await sfu(env, 'POST', '/sessions/' + s.sessionId + '/tracks/new', {
          sessionDescription: { type: 'offer', sdp: p.sdp },
          tracks: tracks.map(t => ({ location: 'local', mid: t.mid, trackName: t.name }))
        });
        return reply(200, { session: s.sessionId, sdp: r.sessionDescription.sdp }, allow);
      }
      if (path === '/view') { // 見る側: 配信中の映像と音声を受け取る
        const names = Array.isArray(p.tracks) ? p.tracks : [];
        if (!ID.test(p.session) || !names.length || names.length > 2 || !names.every(n => TRACK.test(n))) return reply(400, { error: '送られた内容が正しくありません' }, allow);
        const s = await sfu(env, 'POST', '/sessions/new');
        const r = await sfu(env, 'POST', '/sessions/' + s.sessionId + '/tracks/new', {
          tracks: names.map(n => ({ location: 'remote', sessionId: p.session, trackName: n }))
        });
        return reply(200, { session: s.sessionId, sdp: r.sessionDescription.sdp }, allow);
      }
      if (path === '/answer') { // 見る側の返事
        if (!ID.test(p.session) || !isSdp(p.sdp)) return reply(400, { error: '送られた内容が正しくありません' }, allow);
        await sfu(env, 'PUT', '/sessions/' + p.session + '/renegotiate', { sessionDescription: { type: 'answer', sdp: p.sdp } });
        return reply(200, { ok: true }, allow);
      }
      return reply(404, { error: '使えない操作です' }, allow);
    } catch (e) {
      return reply(502, { error: e instanceof SyntaxError ? '送られた内容が正しくありません' : String(e.message || e) }, allow);
    }
  }
};
