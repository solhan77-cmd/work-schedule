// 기상청 단기예보를 지역별로 받아 한 파일로 만든다. 인증키는 저장소 비밀값(KMA_KEY)에만 있고 출력하지 않는다.
import fs from 'node:fs';

const file = process.argv[2] || 'weather.json';
const URL_BASE = process.env.KMA_URL || 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst';
const MID_BASE = process.env.KMA_MID_URL || 'https://apis.data.go.kr/1360000/MidFcstInfoService';
const NOW = process.env.KMA_NOW ? Date.parse(process.env.KMA_NOW) : Date.now();
const places = JSON.parse(fs.readFileSync(new URL('./places.json', import.meta.url), 'utf8'));   // [[이름, nx, ny, 중기육상 구역, 중기기온 구역], …]

let key = (process.env.KMA_KEY || '').replace(/\s/g, '');
if (!key) { console.log('KMA_KEY가 아직 없습니다. 저장소 Settings → Secrets and variables → Actions에서 넣어 주세요.'); process.exit(0); }
if (key.includes('%')) try { key = decodeURIComponent(key); } catch { /* 그대로 씀 */ }

const day = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const plain = (d) => d.replace(/-/g, ''), dash = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
function latestBase(now) { const t = new Date(now + 9 * 3600000 - 130 * 60000); return [plain(t.toISOString().slice(0, 10)), String(Math.floor(t.getUTCHours() / 3) * 3 + 2).padStart(2, '0') + '00']; }

let old = null; try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 처음 */ }
/** 중기예보(4일 뒤부터): 06시·18시 발표. 30분 여유를 둔다 */
function latestMid(now) { const t = new Date(now + 9 * 3600000 - 390 * 60000); return plain(t.toISOString().slice(0, 10)) + (t.getUTCHours() < 12 ? '0600' : '1800'); }
const base = latestBase(NOW), midId = latestMid(NOW), id = base.join(''), today = day(NOW), names = places.map(([n]) => n);
const shortDone = old && old.v === 2 && names.every((n) => old.places[n] && old.places[n].base === id), midDone = old && old.mid && old.mid.base === midId && names.every((n) => old.mid.places[n]);
if (shortDone && midDone) { console.log(`이미 최신입니다 (${id})`); process.exit(0); }

const UNTIL = Date.now() + (+process.env.KMA_LIMIT || 7 * 60000);      // 서버가 느린 날에는 여기까지만 받고 저장한다. 나머지는 다음 실행 때 받는다
class KeyError extends Error {}
async function get([date, time], nx, ny, max) {
  const list = [];
  for (let page = 1; page <= 3; page++) {
    const rows = Math.min(max, 1000), b = await call(`${URL_BASE}?serviceKey=${encodeURIComponent(key)}&dataType=JSON&numOfRows=${rows}&pageNo=${page}&base_date=${date}&base_time=${time}&nx=${nx}&ny=${ny}`);
    list.push(...b.items.item); if (list.length >= max || b.items.item.length < rows || list.length >= +b.totalCount) break;
  }
  return list;
}
async function call(url) {
  let why = '';
  for (let n = 0; n < 3; n++) {
    if (Date.now() > UNTIL) throw new Error(why || '시간이 모자라 다음에 받음');
    if (n) await new Promise((r) => setTimeout(r, process.env.KMA_URL ? 10 : 2000 * n));
    let text = '', status = 0;
    try { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); status = r.status; text = await r.text(); } catch { why = '연결 실패'; continue; }
    let j = null; try { j = JSON.parse(text).response; } catch { /* 오류를 XML로 보낼 때가 있다 */ }
    if (j && j.header && j.header.resultCode === '00') return j.body;
    if (/NOT_REGISTERED|SERVICE_ACCESS_DENIED|DEADLINE_HAS_EXPIRED|UNREGISTERED_IP/.test(text) || status === 401 || status === 403) throw new KeyError('기상청이 인증키를 받아 주지 않습니다. 키를 확인하세요. 새로 받은 키는 한두 시간 걸릴 수 있습니다.');
    why = `HTTP ${status} ${(j && j.header && j.header.resultCode) || ''}`;
  }
  throw new Error(why);
}
const extremes = (items, into) => { for (const i of items) { const k = i.category === 'TMN' ? 'min' : i.category === 'TMX' ? 'max' : ''; if (k) (into[dash(i.fcstDate)] ||= {})[k] = +i.fcstValue; } return into; };

const grids = new Map(); for (const [n, x, y] of places) { const g = `${x},${y}`; if (!grids.has(g)) grids.set(g, { x, y, names: [] }); grids.get(g).names.push(n); }
const out = { v: 2, base: id, places: shortDone ? old.places : {}, mid: (old && old.mid) || null }, queue = shortDone ? [] : [...grids.values()]; let failed = 0, stop = null;
async function work() {
  for (let g; !stop && (g = queue.shift());) {
    const before = old && old.places[g.names[0]];
    try {
      const items = await get(base, g.x, g.y, 3000), hours = {}, ext = {};
      for (const [d, v] of Object.entries((before && before.ext) || {})) if (d >= today) ext[d] = { ...v };
      for (const i of items) { const h = hours[i.fcstDate + i.fcstTime.slice(0, 2)] ||= [null, 0, 0, 1], at = { TMP: 0, POP: 1, PTY: 2, SKY: 3 }[i.category]; if (at !== undefined) h[at] = +i.fcstValue; }
      extremes(items, ext);
      if (!ext[today] || ext[today].min == null || ext[today].max == null) {        // 오늘 최저·최고는 새벽 2시 발표에만 다 들어 있다
        const early = NOW + 9 * 3600000 - Date.parse(today + 'T00:00:00Z') < 130 * 60000, first = early ? [plain(day(NOW - 86400000)), '2300'] : [plain(today), '0200'];
        if (first.join('') !== id) try { extremes(await get(first, g.x, g.y, 400), ext); } catch (e) { if (e instanceof KeyError) throw e; }
      }
      const list = Object.entries(hours).filter(([, v]) => v[0] !== null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [`${dash(k.slice(0, 8))}T${k.slice(8)}`, ...v]);
      for (const n of g.names) out.places[n] = { base: id, hours: list, ext };
    } catch (e) {
      if (e instanceof KeyError) { stop = e; return; }
      failed++; for (const n of g.names) if (old && old.places[n]) out.places[n] = old.places[n];      // 못 받은 곳은 지난 예보를 남긴다
      console.log(`${g.names.join(', ')}: ${e.message}`);
    }
  }
}
await Promise.all([1, 2, 3, 4].map(work));
if (stop) { console.log(stop.message); process.exit(1); }
/* 중기예보. 활용신청을 따로 해야 하므로 거절되면 조용히 넘어간다 */
const sky = (t) => [/비.*눈|눈.*비/.test(t) ? 2 : /소나기/.test(t) ? 4 : /눈/.test(t) ? 3 : /비/.test(t) ? 1 : 0, /맑음/.test(t) ? 1 : /구름/.test(t) ? 3 : 4];
async function readMid() {
  const from = Date.parse(dash(midId.slice(0, 8)) + 'T00:00:00Z'), ask = async (op, reg) => (await call(`${MID_BASE}/${op}?serviceKey=${encodeURIComponent(key)}&dataType=JSON&numOfRows=10&pageNo=1&regId=${reg}&tmFc=${midId}`)).items.item[0];
  const lands = {}, temps = {}, todo = [...new Set(places.map((p) => p[3]))]; lands[todo[0]] = await ask('getMidLandFcst', todo[0]);       // 첫 곳에서 거절되면 여기서 끝난다
  const jobs = [...todo.slice(1).map((c) => async () => { lands[c] = await ask('getMidLandFcst', c); }), ...[...new Set(places.map((p) => p[4]))].map((c) => async () => { temps[c] = await ask('getMidTa', c); })]; let bad = 0;
  await Promise.all([1, 2, 3, 4].map(async () => { for (let f; (f = jobs.shift());) try { await f(); } catch { bad++; } }));
  const res = {};
  for (const [n, , , a, b] of places) {
    const l = lands[a], t = temps[b], days = {}; if (!l) continue;
    for (let i = 3; i <= 7; i++) {
      if (!l[`wf${i}Am`] || !l[`wf${i}Pm`]) continue; const min = t ? t[`taMin${i}`] : null, max = t ? t[`taMax${i}`] : null, ok = Number.isFinite(min) && Number.isFinite(max) && !(min === 0 && max === 0) && min <= max;   // 구역이 틀리면 0으로만 온다
      days[new Date(from + i * 86400000).toISOString().slice(0, 10)] = { am: [...sky(l[`wf${i}Am`]), +l[`rnSt${i}Am`]], pm: [...sky(l[`wf${i}Pm`]), +l[`rnSt${i}Pm`]], min: ok ? min : null, max: ok ? max : null };
    }
    res[n] = days;
  }
  out.mid = { base: midId, places: res }; console.log(`중기예보 ${midId} 발표: ${Object.keys(res).length}곳 받음${bad ? `, ${bad}건 실패` : ''}`); return true;
}
let midNew = false; if (!midDone) try { midNew = await readMid(); } catch (e) { console.log(e instanceof KeyError ? '중기예보는 아직 활용신청이 되지 않아 건너뜁니다' : `중기예보를 받지 못했습니다: ${e.message}`); }
if (shortDone && !midNew) { console.log('바뀐 것이 없습니다'); process.exit(0); }
if (failed === grids.size) { console.log('한 곳도 받지 못했습니다'); process.exit(1); }
fs.writeFileSync(file, JSON.stringify(out)); fs.writeFileSync(file.replace(/[^/]*$/, 'changed'), '1');
console.log(`${id} 발표: ${Object.keys(out.places).length}곳 받음${failed ? `, ${failed}곳 실패` : ''}`);
