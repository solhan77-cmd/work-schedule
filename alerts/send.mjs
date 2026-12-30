// 정해 둔 시각이 지나면 필요한 알림만 보낸다. 앱이 올려 둔 숫자 요약만 읽으며 직원 이름과 근무 기록은 볼 수 없다.
// 알림 열쇠(ALERT_KEY)와 받는 기기 주소는 기록에 남기지 않는다. 메일이 쌓이지 않게 실패해도 정상으로 끝낸다.
import fs from 'node:fs';
import { push } from './push.mjs';

const DB = process.env.ALERT_DB || 'https://jeongral3-13b02-default-rtdb.asia-southeast1.firebasedatabase.app';
const WEATHER = process.env.ALERT_WEATHER || 'https://raw.githubusercontent.com/solhan77-cmd/work-schedule/weather/weather.json';
const SITE = 'https://solhan77-cmd.github.io/work-schedule/';
const file = process.argv[2] || 'sent.json', now = process.env.ALERT_NOW ? Date.parse(process.env.ALERT_NOW) : Date.now();
const kst = (ms) => new Date(ms + 9 * 3600000).toISOString(), today = kst(now).slice(0, 10), next = kst(now + 86400000).slice(0, 10), mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5), clock = mins(kst(now).slice(11, 16));
const say = (t) => console.log(t), done = (t) => { say(t); process.exit(0); };
const json = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };

const key = (process.env.ALERT_KEY || '').trim();
if (!key) done('ALERT_KEY가 아직 없습니다. 앱의 알림 설정에서 열쇠를 복사해 저장소 비밀값에 넣어 주세요.');
if (!/^[\w-]{40,64}$/.test(key)) done('::warning::ALERT_KEY 모양이 다릅니다. 앱에서 다시 복사해 주세요.');
let d; try { const box = await json(`${DB}/alerts/${key}.json${process.env.ALERT_DB_QUERY || ''}`); if (!box) done('앱에서 아직 알림 자료를 올리지 않았습니다.'); d = JSON.parse(box.data); } catch (e) { done(`::warning::알림 자료를 읽지 못했습니다 (${/HTTP 40[13]/.test(e.message) ? 'Firebase 규칙 확인' : '연결 실패'})`); }
if (d.v !== 1 || !Array.isArray(d.subs) || !d.subs.length) done('알림을 받을 기기가 없습니다.');

let sent = {}; try { sent = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 처음 */ }
/** 정한 시각부터 3시간 안에 한 번만 */
const due = (id, time) => /^\d\d:\d\d$/.test(time || '') && clock >= mins(time) && clock < mins(time) + 180 && sent[id] !== today;
const hour = (h) => (h === 0 ? '자정' : h < 12 ? `오전 ${h}시` : h === 12 ? '낮 12시' : `오후 ${h - 12}시`);
const day = (k) => (Array.isArray(d.days[k]) ? d.days[k] : [0, 0, 0]);
async function weather() {
  if (!d.place) return null; const p = (await json(WEATHER)).places[d.place]; if (!p) return null;
  const b = p.base, at = Date.parse(`${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)}T${b.slice(8, 10)}:00:00+09:00`); if (now - at > 12 * 3600000) throw new Error('예보가 오래됨');
  const hs = p.hours.filter((x) => x[0].startsWith(next)), wet = hs.filter((x) => x[3]), e = (p.ext && p.ext[next]) || {}, temps = hs.map((x) => x[1]), lo = e.min ?? Math.min(...temps), hi = e.max ?? Math.max(...temps); if (!hs.length) throw new Error('내일 예보 없음');
  const kinds = new Set(wet.map((x) => (x[3] === 4 ? 1 : x[3]))), kind = kinds.size > 1 || kinds.has(2) ? '비나 눈' : kinds.has(3) ? '눈' : '비', ice = wet.length > 0 && (kind !== '비' || lo <= 0);
  if (wet.length) return { title: `${kind === '비' ? '☔' : '☃️'} 내일 ${hour(+wet[0][0].slice(11))}쯤 ${kind} 예보`, body: `최저 ${Math.round(lo)}° / 최고 ${Math.round(hi)}°. ${ice ? '길이 미끄러울 수 있어요. 조금 일찍 출발하세요.' : '우산 챙기세요.'}` };
  if (lo <= -10) return { title: `🥶 내일 아침 ${Math.round(lo)}°`, body: '많이 추워요. 따뜻하게 입고 나오세요.' };
  if (hi >= 33) return { title: `🥵 내일 최고 ${Math.round(hi)}°`, body: '많이 더워요. 물을 넉넉히 준비하세요.' };
  return null;
}
const jobs = [
  ['test', () => d.test && now - d.test < 6 * 3600000 && sent.test !== d.test, () => ({ title: '🔔 알림이 연결됐어요', body: '이제 필요한 때에 알려 드릴게요.', go: 'dashboard' }), () => d.test],
  ['chk', () => due('chk', d.on.chk), () => { const [n, left] = day(today); return left > 0 ? { title: '✅ 출근 체크가 남았어요', body: left === n ? `오늘 ${n}명, 아직 체크 전이에요.` : `오늘 ${n}명 중 ${left}명 남았어요.`, go: 'checkin' } : null; }],
  ['ct', () => due('ct', d.on.ct), () => { const list = (d.ctDays || []).map((n) => [n, d.ends[kst(now + n * 86400000).slice(0, 10)] || 0]).filter((x) => x[1]).sort((a, b) => a[0] - b[0]); return list.length ? { title: '📄 근로계약 만료', body: list.map(([n, c]) => `${n === 0 ? '오늘' : n === 1 ? '내일' : `${n}일 뒤`} ${c}명`).join(', ') + ' 만료돼요.', go: 'people' } : null; }],
  ['short', () => due('short', d.on.short), () => { const [n, , s] = day(next); return s > 0 ? { title: `🙋 내일 ${s}명 부족해요`, body: `지금 ${n}명 배정됐어요.`, go: 'calendar' } : null; }],
  ['wx', () => due('wx', d.on.wx), async () => { const w = await weather(); return w && { ...w, go: 'dashboard' }; }],
];
let changed = false, count = 0;
for (const [id, when, make, mark = () => today] of jobs) {
  if (!when()) continue; let note; try { note = await make(); } catch (e) { say(`${id}: 다음에 다시 확인 (${e.message})`); continue; }
  if (note) {
    const r = await Promise.all(d.subs.slice(0, 5).map((s) => push(s, d.pub, d.priv, { ...note, tag: id }, SITE))); say(`${id}: ${r.join(', ')}`);
    if (!r.includes('ok') && r.some((x) => !['gone', 'bad'].includes(x))) continue;                 // 한 대도 못 받았으면 다음 실행 때 다시
    count++;
  } else say(`${id}: 알릴 것 없음`);
  sent[id] = mark(); changed = true;
}
if (changed) { fs.writeFileSync(file, JSON.stringify(sent)); if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=1\n'); }
say(`${kst(now).slice(11, 16)} 확인: ${count}개 보냄`);
