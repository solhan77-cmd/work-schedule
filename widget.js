// 물류센터 출근표 위젯 (Scriptable 앱용)
// 처음 한 번은 Scriptable 앱에서 실행해 로그인하세요. 비밀번호는 저장하지 않습니다.
const API_KEY = "AIzaSyAMqd8TRbR8ASNvrBhf6qexXyTEFQEOZeE";
const DB = "https://jeongral3-13b02-default-rtdb.asia-southeast1.firebasedatabase.app";
const SITE = "https://solhan77-cmd.github.io/work-schedule/";
const AUTH = "https://identitytoolkit.googleapis.com", TOKEN = "https://securetoken.googleapis.com", DB_QUERY = "";
const KEY = "work-schedule-login";

const C = {
  bg: Color.dynamic(new Color("#FFF6F1"), new Color("#1E2430")), ink: Color.dynamic(new Color("#18212F"), new Color("#F3F5F9")),
  sub: Color.dynamic(new Color("#6A7488"), new Color("#A3AEC2")), ok: Color.dynamic(new Color("#17784A"), new Color("#5BD69A")),
  warn: Color.dynamic(new Color("#A85B00"), new Color("#FFB454")), bad: Color.dynamic(new Color("#C62F2F"), new Color("#FF8078")),
};

/* ---------- 서버 ---------- */
async function call(url, method, headers, body) {
  const r = new Request(url); r.method = method; r.timeoutInterval = 15;
  if (headers) r.headers = headers;
  if (body) r.body = body;
  const j = await r.loadJSON();
  if (j && j.error) throw new Error(j.error.message || String(j.error));
  return j;
}
const saved = () => { try { return Keychain.contains(KEY) ? JSON.parse(Keychain.get(KEY)) : null; } catch (e) { return null; } };
async function login(email, password) {
  const r = await call(AUTH + "/v1/accounts:signInWithPassword?key=" + API_KEY, "POST", { "Content-Type": "application/json" }, JSON.stringify({ email, password, returnSecureToken: true }));
  Keychain.set(KEY, JSON.stringify({ uid: r.localId, refresh: r.refreshToken }));
}
async function load() {
  const m = saved(); if (!m) throw new Error("LOGIN");
  const t = await call(TOKEN + "/v1/token?key=" + API_KEY, "POST", { "Content-Type": "application/x-www-form-urlencoded" }, "grant_type=refresh_token&refresh_token=" + encodeURIComponent(m.refresh));
  const doc = await call(DB + "/users/" + encodeURIComponent(m.uid) + ".json?auth=" + encodeURIComponent(t.id_token) + DB_QUERY, "GET");
  if (!doc || !doc.data) throw new Error("EMPTY");
  return JSON.parse(doc.data);
}

/* ---------- 계산 (이름은 남기지 않고 숫자만) ---------- */
const day = (n) => new Date(Date.now() + 9 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);   // 한국 날짜
const dow = (k) => new Date(k + "T00:00:00Z").getUTCDay();
const label = (k) => Number(k.slice(5, 7)) + "/" + Number(k.slice(8)) + " (" + "일월화수목금토"[dow(k)] + ")";
function isOff(p, k) {
  if ((p.offDates || []).includes(k)) return true;
  let hit = null; for (const r of p.offRules || []) if (r.from <= k && (!hit || r.from >= hit.from)) hit = r;
  return Boolean(hit) && hit.days.includes(dow(k)) && !(p.workDates || []).includes(k);
}
function summary(st) {
  const roster = (k) => ((st.days[k] || {}).roster || []).map((e) => (typeof e === "number" ? st.dict[e] : e));
  const info = (k) => {
    const d = st.days[k], r = roster(k), n = (a) => r.filter((e) => e.att === a).length, work = r.length - n("absent");
    return { date: k, exists: Boolean(d), total: r.length, work, late: n("late"), absent: n("absent"), checked: r.some((e) => e.att), short: d && d.need != null ? Math.max(0, d.need - work) : 0 };
  };
  const today = day(0), id = st.settings.adminId, p = st.people.find((x) => x.id === id && x.active); let me = null;
  if (p) {
    const e = roster(today).find((x) => x.id === id);
    const next = Object.keys(st.days).sort().find((k) => k > today && roster(k).some((x) => x.id === id));
    me = { now: e ? ({ absent: "결근", late: "지각", ok: "출근" }[e.att] || "출근 예정") : isOff(p, today) ? "휴무" : "근무 없음", next: next ? label(next) : "" };
  }
  const ends = st.people.filter((x) => x.active && x.contractEnd).map((x) => x.contractEnd), count = (f) => ends.filter(f).length, lead = Math.max(1, ...alertRule(st).days);
  return { today: info(today), tomorrow: info(day(1)), me, contract: { today: count((k) => k === today), tomorrow: count((k) => k === day(1)), lead, soon: count((k) => k > day(1) && k <= day(lead)), over: count((k) => k < today) }, at: Date.now() };
}

/* ---------- 계약 만료 아이폰 알림: 프로그램에서 고른 날과 시각 ---------- */
const SHOW_NAMES = true;                                                  // 알림에 이름을 넣지 않으려면 false
const ALARM = "work-schedule-contract-";
async function clearAlarms() { const old = (await Notification.allPending()).map((n) => n.identifier).filter((x) => String(x).startsWith(ALARM)); if (old.length) await Notification.removePending(old); }
const alertRule = (st) => { const a = st.settings.contractAlert || {}; return { days: Array.isArray(a.days) ? a.days : [1, 0], time: /^\d\d:\d\d$/.test(a.time) ? a.time : "09:00" }; };
const ahead = (n) => (n === 0 ? "오늘" : n === 1 ? "내일" : n + "일 뒤");
async function setAlarms(st) {
  await clearAlarms();
  const rule = alertRule(st), by = {}, add = (at, kind, name) => { const when = new Date(at + "T" + rule.time + ":00+09:00"); if (when > new Date() && at <= day(45)) { const k = at + kind; (by[k] = by[k] || { when, kind, names: [] }).names.push(name); } };
  for (const p of st.people) if (p.active && p.contractEnd) for (const n of rule.days) add(new Date(Date.parse(p.contractEnd) - n * 86400e3).toISOString().slice(0, 10), ahead(n), p.name);
  for (const k of Object.keys(by).sort().slice(0, 40)) {
    const a = by[k], n = new Notification(); n.identifier = ALARM + k; n.title = "근로계약 " + a.kind + " 만료 " + a.names.length + "명";
    n.body = SHOW_NAMES ? a.names.join(", ") : "출결관리에서 확인하세요."; n.openURL = SITE; n.setTriggerDate(a.when); await n.schedule();
  }
  return Object.keys(by).length;
}
const contractLine = (s) => { const c = s.contract; return c ? [c.today && "오늘 " + c.today, c.tomorrow && "내일 " + c.tomorrow, c.soon && c.lead + "일 안 " + c.soon, c.over && "지남 " + c.over].filter(Boolean).join(" · ") : ""; };

/* ---------- 인터넷이 안 되면 마지막 숫자를 보여 준다 ---------- */
const fm = FileManager.local(), FILE = fm.joinPath(fm.documentsDirectory(), "work-schedule-widget.json");
async function getData() {
  try { const st = await load(), s = summary(st); try { await setAlarms(st); } catch (e) { console.log("알림 예약 실패: " + e); } fm.writeString(FILE, JSON.stringify(s)); return s; } catch (e) {
    const m = String(e.message || e);
    if (/^LOGIN|TOKEN_EXPIRED|USER_|INVALID_REFRESH|INVALID_GRANT/.test(m)) return { error: "Scriptable 앱에서 이 스크립트를 눌러 로그인하세요" };
    if (m === "EMPTY") return { error: "아직 연동된 근무표가 없습니다" };
    try { const s = JSON.parse(fm.readString(FILE)); if (s.today.date === day(0)) return { ...s, old: true }; } catch (x) { /* 저장된 숫자 없음 */ }
    return { error: "근무표를 불러오지 못했습니다" };
  }
}

/* ---------- 화면 ---------- */
function text(box, t, size, color, bold) {
  const x = box.addText(String(t)); x.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  if (color) x.textColor = color;
  x.lineLimit = 1; x.minimumScaleFactor = 0.6; return x;
}
const headline = (d) => (!d.exists || !d.total ? "배정 없음" : d.checked ? "출근 " + d.work + "명" : "배정 " + d.total + "명");
const detail = (d) => (!d.total ? "" : d.checked ? "지각 " + d.late + " · 결근 " + d.absent : "출근 체크 전");
const shortText = (d) => (d.exists ? (d.short ? "부족 " + d.short + "명" : "부족 없음") : "");
const hhmm = (t) => new Date(t + 9 * 3600e3).toISOString().slice(11, 16);
function build(s, family) {
  const w = new ListWidget(); w.url = SITE; w.refreshAfterDate = new Date(Date.now() + 15 * 60e3);
  const lock = String(family || "").startsWith("accessory");
  if (!lock) { w.backgroundColor = C.bg; w.setPadding(14, 15, 12, 15); }
  if (s.error) { const x = text(w, lock ? "출근표 확인 필요" : s.error, lock ? 12 : 14, lock ? null : C.ink, true); x.lineLimit = 4; return w; }
  const t = s.today, n = s.tomorrow;
  if (family === "accessoryInline") { text(w, headline(t) + (t.short ? " · 부족 " + t.short : ""), 12); return w; }
  if (family === "accessoryCircular") { w.addAccessoryWidgetBackground = true; const a = text(w, t.checked ? "출근" : "배정", 11); a.centerAlignText(); const b = text(w, t.checked ? t.work : t.total, 20, null, true); b.centerAlignText(); return w; }
  if (lock) { text(w, label(t.date) + " " + headline(t), 14, null, true); text(w, [detail(t), t.short ? "부족 " + t.short : ""].filter(Boolean).join(" · ") || " ", 12); if (contractLine(s)) text(w, "계약 만료 " + contractLine(s), 12); else if (s.me) text(w, "나: " + s.me.now, 12); return w; }

  const stamp = (s.old ? "연결 안 됨 · " : "") + hhmm(s.at) + " 기준";
  if (family !== "medium" && family !== "large") {
    text(w, label(t.date), 13, C.sub, true); w.addSpacer(3);
    text(w, headline(t), 25, C.ink, true);
    text(w, detail(t) || " ", 13, t.checked ? (t.absent ? C.bad : t.late ? C.warn : C.ok) : C.warn);
    text(w, shortText(t) || " ", 13, t.short ? C.bad : C.sub, t.short > 0);
    w.addSpacer(); if (contractLine(s)) text(w, "계약 만료 " + contractLine(s), 12, C.bad, true); else if (s.me) text(w, "나: " + s.me.now, 13, C.ink, true); text(w, stamp, 10, C.sub); return w;
  }
  const row = w.addStack(); row.layoutHorizontally(); row.spacing = 14;
  const col = (title, d) => {
    const c = row.addStack(); c.layoutVertically(); c.spacing = 2;
    text(c, title + " " + label(d.date), 13, C.sub, true); text(c, headline(d), 24, C.ink, true);
    text(c, (d.date === t.date && detail(d)) || " ", 13, d.checked ? (d.absent ? C.bad : d.late ? C.warn : C.ok) : C.warn);
    text(c, shortText(d) || " ", 13, d.short ? C.bad : C.sub, d.short > 0);
  };
  col("오늘", t); row.addSpacer(); col("내일", n); row.addSpacer();
  w.addSpacer(); if (contractLine(s)) text(w, "계약 만료 " + contractLine(s) + "명", 13, C.bad, true);
  const f = w.addStack(); f.layoutHorizontally(); f.bottomAlignContent();
  if (s.me) text(f, "나: " + s.me.now + (s.me.next ? " · 다음 근무 " + s.me.next : ""), 13, C.ink, true);
  f.addSpacer(); text(f, stamp, 10, C.sub);
  return w;
}

/* ---------- 앱에서 직접 실행했을 때 ---------- */
async function say(title, message) { const a = new Alert(); a.title = title; a.message = message; a.addAction("확인"); await a.presentAlert(); }
async function askLogin() {
  for (;;) {
    const a = new Alert(); a.title = "출근표 로그인"; a.message = "근무관리 연동에 쓰는 이메일과 비밀번호를 넣으세요.";
    a.addTextField("이메일", ""); a.addSecureTextField("비밀번호", ""); a.addAction("로그인"); a.addCancelAction("취소");
    if ((await a.presentAlert()) === -1) return false;
    try { await login(a.textFieldValue(0).trim(), a.textFieldValue(1)); return true; } catch (e) {
      const m = String(e.message || e);
      await say("로그인하지 못했습니다", /INVALID|EMAIL|MISSING/.test(m) ? "이메일이나 비밀번호가 맞지 않습니다." : /TOO_MANY/.test(m) ? "여러 번 틀려 잠시 막혔습니다. 몇 분 뒤에 다시 해 보세요." : "인터넷 연결을 확인하세요.");
    }
  }
}
async function menu() {
  if (!saved() && !(await askLogin())) return;
  const a = new Alert(); a.title = "출근표 위젯"; a.message = "로그인되어 있습니다. 홈 화면에 Scriptable 위젯을 추가하고 이 스크립트를 고르세요.";
  a.addAction("작은 위젯 미리보기"); a.addAction("중간 위젯 미리보기"); a.addAction("다시 로그인"); a.addAction("계약 만료 알림 켜기"); a.addDestructiveAction("로그아웃"); a.addCancelAction("닫기");
  const i = await a.presentAlert();
  if (i === 0) await build(await getData(), "small").presentSmall();
  if (i === 1) await build(await getData(), "medium").presentMedium();
  if (i === 2 && (await askLogin())) await say("로그인했습니다", "위젯은 잠시 뒤 새로 고쳐집니다.");
  if (i === 3) { try { const n = await setAlarms(await load()); await say("알림을 예약했습니다", (n ? "앞으로 45일 안에 " + n + "번 울립니다. " : "45일 안에 만료되는 계약이 없습니다. ") + "알릴 날과 시각은 프로그램의 계약일 관리에서 바꿉니다. 위젯이 새로 고쳐질 때마다 자동으로 맞춥니다."); } catch (e) { await say("알림을 예약하지 못했습니다", "아이폰 설정 > 알림 > Scriptable에서 알림을 허용했는지, 인터넷이 되는지 확인하세요."); } }
  if (i === 4) { try { await clearAlarms(); } catch (e) { /* 예약된 알림 없음 */ } if (Keychain.contains(KEY)) Keychain.remove(KEY); if (fm.fileExists(FILE)) fm.remove(FILE); await say("로그아웃했습니다", "이 폰에 저장된 위젯 로그인 정보를 지웠습니다."); }
}
if (config.runsInWidget) Script.setWidget(build(await getData(), config.widgetFamily)); else await menu();
Script.complete();
