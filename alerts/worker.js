// 출결관리 알림 보내기 (Cloudflare Workers)
// 1분마다 확인해서 정해 둔 시각이 되면 필요한 알림만 보낸다.
// 앱이 올려 둔 숫자 요약만 읽는다. 직원 이름과 근무 기록은 볼 수 없다.
// 필요한 것: 비밀값 ALERT_KEY(앱의 "열쇠 복사"), 예약 실행 * * * * *
const DB = 'https://jeongral3-13b02-default-rtdb.asia-southeast1.firebasedatabase.app';
const WEATHER = 'https://raw.githubusercontent.com/solhan77-cmd/work-schedule/weather/weather.json';
const SITE = 'https://solhan77-cmd.github.io/work-schedule/';
const HOSTS = /^https:\/\/([a-z0-9-]+\.)*(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
const DAY = 86400000, MIN = 60000, enc = new TextEncoder();

export default {
  async scheduled(c, env) { await run(env, c.scheduledTime, /^\*\/(\d+) /.test(c.cron) ? +/^\*\/(\d+)/.exec(c.cron)[1] : 1); },
  /** 주소를 브라우저로 열면 연결됐는지 알려 준다 (숫자나 이름은 보여 주지 않는다) */
  async fetch(req, env) {
    if (new URL(req.url).pathname !== '/') return new Response('', { status: 404 });
    let t; try { const d = await load(env, 1); t = d.subs.length ? '연결 완료. 예약 실행(Cron)까지 넣었으면 알림이 옵니다.' : '열쇠는 맞지만 알림을 켠 기기가 없습니다. 앱에서 알림을 켜 주세요.'; } catch (e) { t = e.message; }
    return new Response(t, { headers: { 'content-type': 'text/plain;charset=utf-8', 'cache-control': 'no-store' } });
  },
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, tries) {
  for (let i = 1; ; i++) {
    let r = null; try { r = await fetch(url, { signal: AbortSignal.timeout(10000) }); } catch { /* 다시 */ }
    if (r && r.ok) return r; if (i >= tries || (r && r.status < 500 && r.status !== 429)) throw new Error('HTTP ' + (r ? r.status : 0)); await wait(3000);
  }
}
async function load(env, tries) {
  const key = String(env.ALERT_KEY || '').trim();
  if (!key) throw new Error('ALERT_KEY가 없습니다. 설정의 변수 및 비밀(Variables and Secrets)에 넣고 배포(Deploy)해 주세요.');
  if (!/^[\w-]{40,64}$/.test(key)) throw new Error('ALERT_KEY 모양이 다릅니다. 앱에서 다시 복사해 주세요.');
  let box; try { box = await (await get(`${env.TEST_DB || DB}/alerts/${key}.json`, tries)).json(); } catch (e) { throw new Error(/40[13]/.test(e.message) ? 'Firebase 규칙을 확인해 주세요.' : '알림 자료를 읽지 못했습니다. 잠시 뒤 다시 확인해 주세요.'); }
  if (!box) throw new Error('열쇠에 맞는 알림 자료가 없습니다. 앱에서 열쇠를 다시 복사해 주세요.');
  const d = JSON.parse(box.data); if (d.v !== 1 || !Array.isArray(d.subs)) throw new Error('이 코드를 새것으로 바꿔 주세요.'); return d;
}

/** at: 예약된 시각, step: 몇 분마다 실행하는지. 실행 때마다 겹치지 않는 구간만 맡아서 두 번 보내지 않는다 */
async function run(env, at, step) {
  let d; try { d = await load(env, 3); } catch (e) { console.log(e.message); return; }
  if (!d.subs.length) return;
  const kst = (ms) => new Date(ms + 9 * 3600000).toISOString(), day = (n) => kst(at + n * DAY).slice(0, 10), clock = Math.floor((at + 9 * 3600000) / MIN) % 1440;
  const due = (t) => { if (!/^\d\d:\d\d$/.test(t || '')) return false; const gap = (clock - (+t.slice(0, 2) * 60 + +t.slice(3)) + 1440) % 1440; return gap < step; };
  const nums = (k) => (Array.isArray(d.days[k]) ? d.days[k] : [0, 0, 0]);
  const lag = at - MIN / 2 - d.test, jobs = [
    ['test', d.test > 0 && lag >= 0 && lag < step * MIN, () => ({ title: '🔔 알림이 연결됐어요', body: '이제 정한 시각에 알려 드릴게요.', go: 'dashboard' })],
    ['chk', due(d.on.chk), () => { const [n, left] = nums(day(0)); return left > 0 && { title: '✅ 출근 체크가 남았어요', body: left === n ? `오늘 ${n}명, 아직 체크 전이에요.` : `오늘 ${n}명 중 ${left}명 남았어요.`, go: 'checkin' }; }],
    ['ct', due(d.on.ct), () => { const l = [...(d.ctDays || [])].sort((a, b) => a - b).map((n) => [n, d.ends[day(n)] || 0]).filter((x) => x[1]); return l.length > 0 && { title: '📄 근로계약 만료', body: l.map(([n, c]) => `${n === 0 ? '오늘' : n === 1 ? '내일' : `${n}일 뒤`} ${c}명`).join(', ') + ' 만료돼요.', go: 'people' }; }],
    ['short', due(d.on.short), () => { const [n, , s] = nums(day(1)); return s > 0 && { title: `🙋 내일 ${s}명 부족해요`, body: `지금 ${n}명 배정됐어요.`, go: 'calendar' }; }],
    ['wx', due(d.on.wx), () => weather(env, d.place, at, day(1))],
  ];
  for (const [id, now, make] of jobs) {
    if (!now) continue; let note; try { note = await make(); } catch (e) { console.log(`${id}: ${e.message}`); continue; }
    if (!note) { console.log(`${id}: 알릴 것 없음`); continue; }
    console.log(`${id}: ${(await Promise.all(d.subs.slice(0, 5).map((s) => push(env, s, d, { ...note, tag: id })))).join(', ')}`);
  }
}

/** 큰 예보 파일에서 고른 지역 한 곳만 잘라 읽는다 */
function pick(text, place) {
  const i = text.indexOf(`${JSON.stringify(place)}:{"base"`); if (i < 0) return null; const from = text.indexOf('{', i); let n = 0;
  for (let j = from; j < text.length; j++) { const c = text.charCodeAt(j); if (c === 123) n++; else if (c === 125 && --n === 0) return JSON.parse(text.slice(from, j + 1)); }
  return null;
}
const hour = (h) => (h === 0 ? '자정' : h < 12 ? `오전 ${h}시` : h === 12 ? '낮 12시' : `오후 ${h - 12}시`);
async function weather(env, place, at, next) {
  if (!place) return null; const p = pick(await (await get(env.TEST_WEATHER || WEATHER, 3)).text(), place); if (!p) return null;
  const b = p.base; if (at - Date.parse(`${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)}T${b.slice(8, 10)}:00:00+09:00`) > 18 * 3600000) throw new Error('예보가 오래됨');
  const hs = p.hours.filter((x) => x[0].startsWith(next)); if (!hs.length) throw new Error('내일 예보 없음');
  const wet = hs.filter((x) => x[3]), e = (p.ext && p.ext[next]) || {}, ts = hs.map((x) => x[1]), lo = Math.round(e.min ?? Math.min(...ts)), hi = Math.round(e.max ?? Math.max(...ts));
  const kinds = new Set(wet.map((x) => (x[3] === 4 ? 1 : x[3]))), kind = kinds.size > 1 || kinds.has(2) ? '비나 눈' : kinds.has(3) ? '눈' : '비';
  if (wet.length) return { title: `${kind === '비' ? '☔' : '☃️'} 내일 ${hour(+wet[0][0].slice(11))}쯤 ${kind} 예보`, body: `최저 ${lo}° / 최고 ${hi}°. ${kind !== '비' || lo <= 0 ? '길이 미끄러울 수 있어요. 조금 일찍 출발하세요.' : '우산 챙기세요.'}`, go: 'dashboard' };
  if (lo <= -10) return { title: `🥶 내일 아침 ${lo}°`, body: '많이 추워요. 따뜻하게 입고 나오세요.', go: 'dashboard' };
  if (hi >= 33) return { title: `🥵 내일 최고 ${hi}°`, body: '많이 더워요. 물을 넉넉히 준비하세요.', go: 'dashboard' };
  return null;
}

/* ---------- 웹 푸시: 내용 암호화(RFC 8291)와 보내는 쪽 서명(RFC 8292) ---------- */
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const raw = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const join = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const hkdf = async (ikm, salt, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
async function encrypt(text, sub) {
  const P = { name: 'ECDH', namedCurve: 'P-256' }, me = await crypto.subtle.generateKey(P, true, ['deriveBits']), mine = new Uint8Array(await crypto.subtle.exportKey('raw', me.publicKey)), theirs = raw(sub.p), salt = crypto.getRandomValues(new Uint8Array(16));
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, P, false, []) }, me.privateKey, 256));
  const ikm = await hkdf(secret, raw(sub.a), join(enc.encode('WebPush: info\0'), theirs, mine), 32), key = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16), iv = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']), join(enc.encode(text), [2])));
  return join(salt, [0, 0, 16, 0], [mine.length], mine, body);
}
async function vapid(url, d) {
  const p = raw(d.pub), k = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: b64(p.slice(1, 33)), y: b64(p.slice(33)), d: d.priv }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64(enc.encode('{"typ":"JWT","alg":"ES256"}')) + '.' + b64(enc.encode(JSON.stringify({ aud: new URL(url).origin, exp: Math.floor(Date.now() / 1000) + 6 * 3600, sub: SITE })));
  return `vapid t=${head}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(head)))}, k=${d.pub}`;
}
async function push(env, sub, d, note) {
  if (!HOSTS.test(sub.e) && !(env.TEST_PUSH && sub.e.startsWith(env.TEST_PUSH))) return 'bad';
  for (let i = 1; ; i++) {
    let s = 0; try { const r = await fetch(sub.e, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { TTL: '10800', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: await vapid(sub.e, d) }, body: await encrypt(JSON.stringify(note), sub) }); s = r.status; if (r.ok) return 'ok'; } catch { /* 다시 */ }
    if (i >= 3 || (s >= 400 && s < 500 && s !== 429)) return s === 404 || s === 410 ? 'gone' : String(s || '연결 실패'); await wait(3000);
  }
}
