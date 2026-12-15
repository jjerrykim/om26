import { firebaseConfig } from "./firebase-config.js";
import { STAGES } from "./guide.js";
import { CASE } from "./case.js";
import { PROMO, DIRECT, INDIRECT, walk, isCount } from "./trees.js";

const FB = "https://www.gstatic.com/firebasejs/10.14.1";

/* 공통 함수 */
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, "0");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nl = s => esc(s).replace(/\n/g, "<br>");
// 받침에 따라 조사 선택 (을/를, 으로/로). 으로는 ㄹ 받침이면 로
function josa(word, withFinal, noFinal) {
  const m = String(word).match(/[가-힣a-zA-Z0-9](?=[^가-힣a-zA-Z0-9]*$)/);
  if (!m) return noFinal;
  const ch = m[0];
  let fin = 0, rieul = false;
  if (/[가-힣]/.test(ch)) { fin = (ch.charCodeAt(0) - 0xac00) % 28; rieul = fin === 8; }
  else if (/[0-9]/.test(ch)) { fin = "013678".includes(ch) ? 1 : 0; rieul = "178".includes(ch); }
  else { const c = ch.toLowerCase(); fin = "lmnr".includes(c) ? 1 : 0; rieul = c === "l" || c === "r"; }
  if (!fin) return noFinal;
  return withFinal === "으로" && rieul ? noFinal : withFinal;
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
function safeUrl(v) {
  v = String(v || "").trim();
  if (!v) return "";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = "https://" + v;
  try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? u.href : ""; } catch { return ""; }
}
function hasValue(v) {
  if (v == null) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (typeof v === "number") return true;
  if (Array.isArray(v)) return v.some(hasValue);
  if (typeof v === "object") return Object.values(v).some(hasValue);
  return false;
}
function flash(el, ok, msg) {
  if (!el) return;
  el.innerHTML = msg;
  el.className = "note mono" + (ok ? " ok" : "");
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.textContent = ""; }, 5000);
}
const ICON = {
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  left: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  ur: "M9 6l6 6-6 6",
  ext: "M14 5h5v5M19 5l-8 8M18 14v5H5V6h5",
  check: "M5 12.5l4.5 4.5L19 7.5",
  copy: "M9 9h10v10H9zM5 15V5h10",
  down2: "M12 4v11M7 10l5 5 5-5M5 20h14",
  plus: "M12 5v14M5 12h14",
  print: "M7 9V4h10v5M7 17H5V10h14v7h-2M7 14h10v6H7z"
};
const icon = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

/* 데이터 접근 */
const JOURNEY_ROWS = ["인지", "비교탐색", "경험", "구매", "공유", "사후관리"];
const taskKey = (stage, task) => `${stage.id}_${task.id}`;
const resultOf = (s, stage, task) => { const k = taskKey(stage, task), r = s?.results?.[k] || null; return r && NORM[k] ? NORM[k](r) : r; };
// 강의안이 바뀌기 전에 저장한 결과를 지금 형식으로 맞춤
const NORM = {
  execution_measure: r => {
    const map = { "실시간 보고서에 내 접속이 보임": ["실시간 개요에 내 접속이 보임"], "cta_click · sign_up 이벤트가 보임": ["cta_click 이벤트가 보임", "sign_up 이벤트가 보임"] };
    return { ...r, utm: Array.isArray(r.utm) ? r.utm : r.utm ? [r.utm] : r.utm, done: Array.isArray(r.done) ? [...new Set(r.done.flatMap(x => map[x] || [x]))] : r.done };
  },
  execution_meta: r => (r.copies || !(r.copy || r.title)) ? r : { ...r, copies: [{ copy: r.copy || "", title: r.title || "" }] }
};
const taskDone = (s, stage, task) => hasValue(resultOf(s, stage, task));
const stageOf = id => STAGES.find(s => s.id === id);
const allTasks = () => STAGES.flatMap(st => st.tasks.map(t => ({ stage: st, task: t })));
function stageProgress(s, st) {
  const done = st.tasks.filter(t => taskDone(s, st, t)).length;
  return { done, total: st.tasks.length };
}
function businessText(s) {
  const r = resultOf(s, STAGES[0], STAGES[0].tasks[0]);
  if (!hasValue(r)) return "";
  return STAGES[0].tasks[0].fields.filter(f => r[f.k]).map(f => `${f.label.slice(2)} : ${r[f.k]}`).join("\n");
}

/* 상태 */
const app = { fb: null, user: null, authReady: false, students: new Map(), loaded: false, error: "", notes: new Map(), notesLoaded: false };
const configured = Boolean(firebaseConfig?.apiKey && firebaseConfig?.projectId && !/^YOUR/i.test(firebaseConfig.apiKey));
const me = () => (app.user ? app.students.get(app.user.uid) : null);
// 교수자 계정: 전체보기에서 연습 파일 일괄 내려받기
const ADMIN_EMAILS = ["kimky@kmu.ac.kr", "jjerry.kim@gmail.com"];
const isAdmin = () => ADMIN_EMAILS.includes(String(app.user?.email || "").toLowerCase());
// 교수자 기록은 순위 · 평균 · 진도 트랙에서 제외 (이름 기준, 교수자 본인 로그인 시 uid 기준)
const STAFF_NAMES = ["김경율"];
const isStaff = (uid, s) => (uid === app.user?.uid && isAdmin()) || STAFF_NAMES.includes(String(s?.name || "").trim());
const rankedStudents = () => sortedStudents().filter(([uid, s]) => !isStaff(uid, s));

/* Firebase */
let unsubscribe = null, unsubNotes = null;
async function initFirebase() {
  const [appMod, authMod, fsMod] = await Promise.all([
    import(`${FB}/firebase-app.js`),
    import(`${FB}/firebase-auth.js`),
    import(`${FB}/firebase-firestore.js`)
  ]);
  const fbApp = appMod.initializeApp(firebaseConfig);
  app.fb = { auth: authMod.getAuth(fbApp), db: fsMod.getFirestore(fbApp), authMod, fsMod };
  authMod.onAuthStateChanged(app.fb.auth, user => {
    app.user = user;
    app.authReady = true;
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
    if (unsubNotes) { unsubNotes(); unsubNotes = null; }
    app.students.clear();
    app.notes.clear();
    app.loaded = false;
    app.notesLoaded = false;
    if (user) { listen(); listenNotes(); }
    mounted = "";
    route();
  });
}
function listen() {
  const { db, fsMod } = app.fb;
  unsubscribe = fsMod.onSnapshot(fsMod.collection(db, "students"), snap => {
    app.students.clear();
    snap.forEach(d => app.students.set(d.id, d.data()));
    app.loaded = true;
    app.error = "";
    paint();
  }, err => {
    app.error = err.code === "permission-denied" ? "열람 권한이 없습니다." : "자료를 불러오지 못했습니다.";
    app.loaded = true;
    paint();
  });
}
// 수업노트 : 교수자가 쓰고 모두 실시간으로 읽음
function listenNotes() {
  const { db, fsMod } = app.fb;
  unsubNotes = fsMod.onSnapshot(fsMod.collection(db, "notes"), snap => {
    app.notes.clear();
    snap.forEach(d => app.notes.set(d.id, d.data()));
    app.notesLoaded = true;
    if (mounted.startsWith("note:")) paintNote(mounted.slice(5));
  }, () => {
    app.notesLoaded = true;
    if (mounted.startsWith("note:")) paintNote(mounted.slice(5), "노트를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.");
  });
}
async function login() {
  if (!app.fb) return;
  const { auth, authMod } = app.fb;
  try {
    await authMod.signInWithPopup(auth, new authMod.GoogleAuthProvider());
  } catch (e) {
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
      await authMod.signInWithRedirect(auth, new authMod.GoogleAuthProvider());
    } else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
      alert("로그인하지 못했습니다. 카카오톡 등 앱 안의 브라우저라면 Chrome이나 Safari로 열어 주세요.");
    }
  }
}
const logout = () => app.fb.authMod.signOut(app.fb.auth);
async function saveMine(patch) {
  const { db, fsMod } = app.fb;
  await fsMod.setDoc(fsMod.doc(db, "students", app.user.uid), { ...patch, updatedAt: fsMod.serverTimestamp() }, { merge: true });
}

/* 라우팅 */
let mounted = "";
function currentRoute() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (parts[0] === "stage" && stageOf(parts[1])) {
    const st = stageOf(parts[1]);
    const n = parseInt(parts[2], 10);
    if (n >= 1 && n <= st.tasks.length) return { name: "task", stage: st, index: n - 1 };
    return { name: "stage", stage: st };
  }
  if (parts[0] === "s" && parts[1]) return { name: "student", uid: parts[1] };
  if (parts[0] === "class") return { name: "class" };
  if (parts[0] === "note") return { name: "note", id: parts[1] || "" };
  if (parts[0] === "final") return { name: "final" };
  if (parts[0] === "profile") return { name: "profile" };
  if (parts[0] === "import") return { name: "import" };
  if (parts[0] === "case") return { name: "case" };
  if (parts[0] === "file" && parts[1] && parts[2]) return { name: "file", uid: parts[1], fid: parts[2] };
  return { name: "home" };
}
function routeKey(r) {
  if (!configured) return "setup";
  if (!app.authReady) return "wait";
  if (r.name === "stage") return "stage:" + r.stage.id;
  if (r.name === "task") return `task:${r.stage.id}:${r.index}`;
  if (r.name === "case") return "dash:case";
  if (!app.user) return "gate";
  if (r.name === "student") return r.uid === app.user.uid ? "dash:" + r.uid : "dash:" + r.uid;
  if (r.name === "class") return "class";
  if (r.name === "note") return "note:" + r.id;
  if (r.name === "final") return "final";
  if (r.name === "profile") return "profile";
  if (r.name === "import") return "import";
  if (r.name === "file") return `file:${r.uid}:${r.fid}`;
  return "dash:" + app.user.uid;
}
function route() {
  const r = currentRoute();
  renderNav(r);
  const key = routeKey(r);
  if (key !== mounted) {
    mounted = key;
    $("view").classList.remove("anim");
    dashObserver?.disconnect();
    if (key === "setup") mountSetup();
    else if (key === "wait") $("view").innerHTML = `<p class="empty mono">불러오는 중</p>`;
    else if (key === "gate") mountGate();
    else if (key === "class") mountClass();
    else if (key === "profile") mountProfile();
    else if (key.startsWith("note:")) mountNote(key.slice(5));
    else if (key === "final") mountFinal();
    else if (key.startsWith("file:")) { const [, u, f] = key.split(":"); mountFile(u, f); }
    else if (key === "import") mountImport();
    else if (key.startsWith("dash:")) mountDashboard(key.slice(5));
    else if (key.startsWith("stage:")) mountStage(r.stage);
    else if (key.startsWith("task:")) mountTask(r.stage, r.index);
    window.scrollTo({ top: 0 });
  }
  paint();
}
function paint() {
  if (mounted === "class") paintClass();
  else if (mounted === "profile") paintProfile();
  else if (mounted.startsWith("note:")) paintNote(mounted.slice(5));
  else if (mounted === "final") paintFinal();
  else if (mounted.startsWith("file:")) { const [, u, f] = mounted.split(":"); paintFile(u, f); }
  else if (mounted.startsWith("dash:")) paintDashboard(mounted.slice(5));
  else if (mounted.startsWith("stage:")) paintStage(stageOf(mounted.slice(6)));
  else if (mounted.startsWith("task:")) { const [, sid, i] = mounted.split(":"); paintTask(stageOf(sid), +i); }
}
window.addEventListener("hashchange", route);

/* 상단 메뉴 */
function renderNav(r) {
  if (!configured) { $("nav").innerHTML = ""; return; }
  const caseLink = `<a class="link" href="#/case" ${r.name === "case" ? 'aria-current="page"' : ""}>케이스예시</a>`;
  if (!app.user) {
    $("nav").innerHTML = app.authReady ? `${caseLink}<button class="link mono" type="button" data-act="login">로그인</button>` : "";
    return;
  }
  const dash = r.name === "home" || (r.name === "student" && r.uid === app.user.uid);
  $("nav").innerHTML = `
    <a class="link" href="#/" ${dash ? 'aria-current="page"' : ""}>대시보드</a>
    <a class="link" href="#/class" ${r.name === "class" || (r.name === "student" && !dash) ? 'aria-current="page"' : ""}>전체보기</a>
    <a class="link" href="#/note" ${r.name === "note" ? 'aria-current="page"' : ""}>수업노트</a>
    <a class="link hide-sm" href="#/final" ${r.name === "final" ? 'aria-current="page"' : ""}>기말레포트</a>
    <a class="link" href="#/profile" ${r.name === "profile" ? 'aria-current="page"' : ""}>내정보</a>
    ${caseLink}
    <button class="link mono hide-sm" type="button" data-act="logout">로그아웃</button>`;
}
document.addEventListener("click", e => {
  const act = e.target.closest("[data-act]");
  if (!act) return;
  const a = act.dataset.act;
  if (a === "login") login();
  else if (a === "logout") logout();
  else if (a === "copy") copyPrompt(act);
});

/* 공통 조각 */
function introHtml(title, sub, side = "", back = "") {
  return `<header class="intro"><div>${back}<h1>${title}<span class="sub">${sub}</span></h1></div>${side}</header>`;
}
function flowLinks(render) {
  return `<nav aria-label="과정 흐름"><ol class="flow">${STAGES.map((s, i) => `
    <li><a class="cell" href="#/stage/${s.id}">
      <span class="idx mono"><span>${pad(i + 1)}</span><span class="arrow">${icon("right")}</span></span>
      <span class="name">${esc(s.name)}</span>
      ${render ? render(s, i) : `<span class="mono muted">${s.tasks.length ? `과제 ${s.tasks.length}개` : "준비 중"}</span>`}
    </a></li>`).join("")}</ol></nav>`;
}
function bar(done, total, avg) {
  const pct = total ? Math.round(done / total * 100) : 0;
  const a = avg == null ? 0 : Math.round(avg * 100);
  const tick = avg == null ? "" : `<i class="avgtick ${a < 15 ? "at-l" : a > 85 ? "at-r" : ""}" style="left:${a}%" title="반 평균 ${a}%"><em class="mono">평균 ${a}%</em></i>`;
  return `<span class="rate"><span class="track"><span style="width:${pct}%"></span>${tick}</span></span>`;
}
/* 반 전체 비교 */
const doneCount = s => allTasks().filter(x => taskDone(s, x.stage, x.task)).length;
function classStats() {
  const list = rankedStudents().map(([, s]) => s);
  const n = list.length;
  const avgDone = n ? list.reduce((a, s) => a + doneCount(s), 0) / n : 0;
  const stageAvg = Object.fromEntries(STAGES.map(st => [st.id, n && st.tasks.length ? list.reduce((a, s) => a + stageProgress(s, st).done, 0) / (n * st.tasks.length) : 0]));
  return { n, avgDone, stageAvg };
}
// 트랙 위치: 끝내지 못한 첫 단계 + 그 단계 진행률, 단계마다 같은 폭
function trackPos(s) {
  for (let i = 0; i < STAGES.length; i++) { const p = stageProgress(s, STAGES[i]); if (p.done < p.total) return (i + p.done / p.total) / STAGES.length; }
  return 1;
}
const shortName = n => { const t = String(n || "").trim(); return /^[가-힣]{3,4}$/.test(t) ? t.slice(1) : t.slice(0, 3); };
const stampsHtml = s => `<span class="stamps">${STAGES.map((st, i) => st.tasks.length && stageProgress(s, st).done === st.tasks.length ? `<i title="${esc(st.name)} 완주">${pad(i + 1)}</i>` : "").join("")}</span>`;
const backLink = (href, text) => `<a class="back mono" href="${href}">${icon("left")}${esc(text)}</a>`;

/* 설정 전, 로그인 전 */
function mountSetup() {
  $("view").innerHTML = `
    ${introHtml("온라인마케팅실전", "학습 포트폴리오")}
    ${flowLinks()}
    <section class="notice"><h2>Firebase 설정이 필요합니다</h2><p>firebase-config.js 파일에 Firebase 프로젝트 설정값을 입력하세요.</p></section>`;
}
function mountGate() {
  $("view").innerHTML = `
    ${introHtml("온라인마케팅실전", "학습 포트폴리오", `<p class="lead">다섯 단계의 과정을 순서대로 따라 하며 결과물을 저장하면, 내 대시보드에 전략 기획서가 정리됩니다.</p>`)}
    ${flowLinks()}
    <section class="notice">
      <h2>로그인하고 시작하세요</h2>
      <div class="lines">
        <p>구글 계정으로 로그인하면 과제 결과를 저장하고 다른 수강생의 대시보드를 볼 수 있습니다.</p>
        <p>카카오톡 등 앱 안의 브라우저에서는 로그인이 막힐 수 있으니 Chrome이나 Safari로 열어 주세요.</p>
      </div>
      <button class="btn" type="button" data-act="login">구글 계정으로 로그인</button>
    </section>`;
}

/* 핵심 */
function pointsHtml(points) {
  if (!points?.length) return "";
  return `<ol class="points">${points.map(p => `<li>${esc(p)}</li>`).join("")}</ol>`;
}

/* 대시보드 */
let dashAnim = false, dashObserver = null;
const dashTab = {};
function mountDashboard(uid) {
  dashAnim = true;
  const mine = uid === app.user?.uid;
  const side = `<div class="side"><dl class="facts" id="facts"></dl>
    <div class="printbar"><button class="btn ghost sm" type="button" data-print="stage">${icon("print")}이 단계 인쇄</button><button class="btn ghost sm" type="button" data-print="all">${icon("print")}전체 인쇄</button></div></div>`;
  $("view").innerHTML = `
    <header class="intro">
      <div>${mine || uid === "case" ? "" : backLink("#/class", "전체보기")}<h1 id="headline"></h1></div>
      ${side}
    </header>
    <div class="stats" id="stats"></div>
    ${mine ? `<a class="finalcta" id="finalcta" href="#/final"></a>` : ""}
    <p class="vsavg" id="vsavg" hidden></p>
    <div id="oneline"></div>
    <nav class="dash-tabs" aria-label="과정 단계"><ol class="flow" id="flow" role="tablist"></ol></nav>
    <main id="board"></main>`;
  $("view").querySelector(".printbar").addEventListener("click", e => { const b = e.target.closest("[data-print]"); if (b) printDash(uid, b.dataset.print); });
}
function paintDashboard(uid) {
  const mine = uid === app.user?.uid;
  const s = uid === "case" ? CASE : app.students.get(uid);
  if (!s && !mine) { $("headline").innerHTML = app.loaded ? "학생을 찾을 수 없습니다" : "불러오는 중"; return; }
  const data = s || {};
  $("headline").innerHTML = `${esc(data.name || "이름")}<span class="sub">${uid === "case" ? "케이스 예시" : "학습 대시보드"}</span>`;
  document.title = data.name ? `${data.name} | 온라인마케팅실전` : "온라인마케팅실전 학습 포트폴리오";

  $("facts").innerHTML = (data.facts || factsOf(data)).map(([k, v]) => `<dt class="mono">${k}</dt><dd>${esc(v || "-")}</dd>`).join("");
  if (mine && app.loaded && !data.name) { location.replace("#/profile"); return; }

  const tasks = allTasks();
  const next = tasks.find(x => !taskDone(data, x.stage, x.task));
  const cs0 = uid !== "case" && app.loaded && data.name && !isStaff(uid, data) ? classStats() : null;
  const cs = cs0 && cs0.n > 1 ? cs0 : null;
  if (!stageOf(dashTab[uid])) dashTab[uid] = STAGES[0].id;
  $("flow").innerHTML = STAGES.map((st, i) => {
    const p = stageProgress(data, st);
    const label = st.tasks.length ? `${p.done} / ${p.total}` : "준비 중";
    const on = dashTab[uid] === st.id;
    return `<li><button type="button" class="cell" role="tab" aria-selected="${on}" aria-controls="board" data-tab="${st.id}">
      <span class="idx mono"><span>${pad(i + 1)}</span></span>
      <span class="name">${esc(st.name)}</span>
      <span class="rate">${bar(p.done, p.total, cs ? cs.stageAvg[st.id] : null)}<span class="label mono"><span>${label}</span><span>${st.tasks.length ? Math.round(p.done / p.total * 100) + "%" : ""}</span></span></span>
    </button></li>`;
  }).join("");
  $("flow").querySelectorAll("[data-tab]").forEach(b => b.addEventListener("click", () => {
    dashTab[uid] = b.dataset.tab;
    $("flow").querySelectorAll("[data-tab]").forEach(x => x.setAttribute("aria-selected", String(x === b)));
    paintBoard(uid, data, mine);
    if ($("view").classList.contains("anim")) revealBoard();
    else if (!reduceMotion()) $("board").firstElementChild?.classList.add("tabin");
  }));

  const done = tasks.filter(x => taskDone(data, x.stage, x.task)).length;
  const nextHtml = next
    ? (mine ? `<a class="next" href="#/stage/${next.stage.id}/${next.stage.tasks.indexOf(next.task) + 1}">${esc(next.task.title)} ${icon("right")}</a>` : `<b class="next">${esc(next.task.title)}</b>`)
    : `<b>완료</b>`;
  if (cs && $("vsavg")) {
    const d = Math.round(done - cs.avgDone);
    const rank = 1 + rankedStudents().filter(([, x]) => doneCount(x) > done).length;
    const tie = rankedStudents().filter(([, x]) => doneCount(x) === done).length > 1;
    const top = Math.max(1, Math.round(rank / cs.n * 100));
    const who = mine ? "" : `${esc(data.name || "")}님은 `;
    $("vsavg").innerHTML = `<span class="vs-rank">${tie ? `<span class="mono tie">공동</span>` : ""}<b>${rank}</b>위<span class="mono"> / ${cs.n}명 · 상위 ${top}%</span></span><span class="vs-main">${who}${d > 0 ? `반 평균보다 과제 <b>${d}개</b> 앞서 있어요` : d < 0 ? `반 평균보다 과제 <b>${-d}개</b> 뒤에 있어요` : "반 평균과 같은 속도예요"}</span><span class="mono muted">반 평균 ${cs.avgDone.toFixed(1)}개 · 단계 막대의 세로선이 반 평균</span>`;
    $("vsavg").className = `vsavg ${d > 0 ? "up" : d < 0 ? "down" : ""}`;
    $("vsavg").hidden = false;
  }
  $("stats").innerHTML = `
    <div><b>${done}<span class="mono"> / ${tasks.length}</span></b><span class="mono">완료한 과제</span></div>
    <div>${nextHtml}<span class="mono">${next ? "다음 할 일" : "전체 과제"}</span></div>`;

  $("oneline").innerHTML = onelineHtml(data, uid);
  if ($("finalcta")) {
    const at = tsMs(data.final?.at);
    $("finalcta").innerHTML = `<span class="mono">기말레포트</span><b>${at ? `제출함 · ${noteStamp(at)}` : done === tasks.length ? "모든 과제 완료 · 제출하기" : `과제 ${done} / ${tasks.length} · 다 채우면 PDF로 제출`}</b>${icon("right")}`;
    $("finalcta").classList.toggle("ready", !at && done === tasks.length);
  }
  paintBoard(uid, data, mine);
  animateDashboard(Boolean(s));
}

function stageHtml(data, st, mine, print) {
  const i = STAGES.indexOf(st);
  const shown = st.tasks.filter(t => taskDone(data, st, t) || hasFiles(data, st, t));
  const left = st.tasks.filter(t => !shown.includes(t));
  return `
    <section class="dash-stage" id="${print ? "p" : ""}dash-${st.id}" ${print ? "" : 'role="tabpanel"'}>
      <div class="dash-head">
        <span class="stage-num">${pad(i + 1)}</span>
        <div><h2>${esc(st.name)}</h2><p>${esc(st.desc)}</p></div>
        ${mine && !print ? `<a class="more mono" href="#/stage/${st.id}">열기 ${icon("right")}</a>` : ""}
      </div>
      ${shown.map(t => dashTask(data, st, t, st.tasks.indexOf(t), mine && !print)).join("")}
      ${print ? (left.length ? `<p class="p-left">작성하지 않은 과제 : ${left.map(t => esc(t.title)).join(", ")}</p>` : "") : todoHtml(data, st, mine)}
      ${st.tasks.length ? "" : `<p class="empty mono">준비 중</p>`}
    </section>`;
}
function onelineHtml(data, uid) {
  const sm = resultOf(data, stageOf("strategy"), stageOf("strategy").tasks.find(x => x.id === "summary"));
  return hasValue(sm) ? `<section class="oneline"><span class="ol-label mono">한 문장 전략</span><p>${uid === "case" ? esc(data.name) + josa(data.name, "은", "는") : "나는"} <b>${esc(sm.target || "[타깃]")}</b>에게 <b>${esc(sm.value || "[가치]")}</b>${josa(sm.value || "가치", "을", "를")} <b>${esc(sm.channel || "[채널]")}</b>${josa(sm.channel || "채널", "으로", "로")} 전달해 <b class="st">${esc(sm.stage || "[단계]")}</b> 단계를 공략한다</p></section>` : "";
}
const noteStamp = ms => { const d = new Date(ms); return `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function paintBoard(uid, data, mine) {
  $("board").innerHTML = stageHtml(data, stageOf(dashTab[uid]), mine, false) + sourcesHtml(data);
  foldTrees($("board"));
  hydrateThumbs($("board"));
}
/* 인쇄 · PDF : 맨 위에 개인 정보, 이어서 현재 단계 또는 전체 단계 */
async function printDash(uid, mode) {
  const data = (uid === "case" ? CASE : app.students.get(uid)) || {};
  const stages = mode === "all" || mode === "final" ? STAGES : [stageOf(dashTab[uid]) || STAGES[0]];
  const facts = data.facts || factsOf(data);
  const d = new Date();
  const day = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
  let root = $("print-root");
  if (!root) { root = document.createElement("div"); root.id = "print-root"; document.body.appendChild(root); }
  const one = onelineHtml(data, uid);
  root.innerHTML = `
    <header class="ph">
      <p class="ph-course">온라인마케팅실전 2026 · ${mode === "final" ? "기말레포트" : "학습 포트폴리오"}</p>
      <h1>${esc(data.name || "")}</h1>
      <dl>${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v || "-")}</dd></div>`).join("")}<div><dt>완료한 과제</dt><dd>${doneCount(data)} / ${allTasks().length}</dd></div><div><dt>범위</dt><dd>${stages.length > 1 ? "전체 단계" : esc(stages[0].name)}</dd></div><div><dt>${mode === "final" ? "제출일" : "출력일"}</dt><dd>${day}</dd></div></dl>
      ${one}
    </header>
    <main id="pboard">${stages.map(st => stageHtml(data, st, false, true)).join("")}</main>`;
  // 이미지가 다 불러와진 뒤 인쇄 (최대 10초)
  hydrateThumbs($("pboard"));
  const imgs = [...$("pboard").querySelectorAll("img[data-thumb]")];
  if (imgs.length) await Promise.race([
    Promise.all(imgs.map(img => { const [u, f] = img.dataset.thumb.split("/"); return loadFile(u, f).then(c => { if (c && /^data:image\//.test(c.content)) { img.src = c.content; return img.decode().catch(() => {}); } }); })),
    new Promise(r => setTimeout(r, 10000))
  ]);
  document.body.classList.add("printing");
  const done = () => { document.body.classList.remove("printing"); root.innerHTML = ""; window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  window.print();
}
function sourcesHtml(data) {
  if (!data.sources?.length) return "";
  return `<section class="sources"><p>${esc(data.note || "")}</p><ul>${data.sources.map(([k, u]) => `<li><a href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer">${esc(k)} ${icon("ur")}</a></li>`).join("")}</ul></section>`;
}

/* 대시보드 애니메이션: 데이터가 들어온 첫 화면에서만 재생 */
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
function animateDashboard(hasData) {
  const view = $("view");
  if (!dashAnim || !hasData || reduceMotion()) { view.classList.remove("anim"); dashObserver?.disconnect(); return; }
  dashAnim = false;
  view.classList.add("anim");
  view.querySelectorAll("#stats b").forEach(b => countUp(b));
  revealBoard();
}
function revealBoard() {
  const view = $("view");
  if (!view.classList.contains("anim")) return;
  const items = view.querySelectorAll(".dash-stage:not(.in), .dcard:not(.in), .todo:not(.in), .oneline:not(.in)");
  dashObserver?.disconnect();
  if (!("IntersectionObserver" in window)) { items.forEach(el => el.classList.add("in")); return; }
  dashObserver = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) { en.target.classList.add("in"); dashObserver.unobserve(en.target); }
  }), { rootMargin: "0px 0px -8% 0px" });
  items.forEach(el => dashObserver.observe(el));
}
function countUp(el) {
  const node = [...el.childNodes].find(n => n.nodeType === 3 && /\d/.test(n.textContent));
  if (!node) return;
  const to = parseInt(node.textContent, 10);
  if (!(to > 0)) return;
  node.textContent = "0";
  setTimeout(() => {
    const t0 = performance.now(), dur = 1000;
    const step = now => {
      const k = Math.min(1, (now - t0) / dur);
      node.textContent = String(Math.round(to * (1 - Math.pow(1 - k, 2))));
      if (k < 1 && node.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }, 550);
}
function todoHtml(data, st, mine) {
  const left = st.tasks.filter(t => !taskDone(data, st, t) && !hasFiles(data, st, t));
  if (!left.length) return "";
  return `<div class="todo"><span class="mono muted">${left.length === st.tasks.length ? "아직 작성한 과제 없음" : "남은 과제"}</span>${left.map(t => mine
    ? `<a href="#/stage/${st.id}/${st.tasks.indexOf(t) + 1}">${esc(t.title)}${icon("right")}</a>`
    : `<span>${esc(t.title)}</span>`).join("")}</div>`;
}
function dashTask(data, st, t, j, mine) {
  const r = resultOf(data, st, t);
  const head = `<div class="dcard-head"><h3><span class="tnum">${pad(j + 1)}</span>${esc(t.id === "summary" ? "기획서 점검" : t.title)}</h3>${mine ? `<a class="more mono" href="#/stage/${st.id}/${j + 1}">${hasValue(r) ? "수정" : "작성하기"} ${icon("right")}</a>` : ""}</div>`;
  const fl = t.files ? filesHtml(uidOf(data), data, taskKey(st, t), false) : "";
  const files = fl ? `<div class="dfiles"><span class="mono muted">${t.files === "image" ? "이미지" : "연습 파일"}</span>${fl}</div>` : "";
  if (!hasValue(r)) return `<div class="dcard${files ? "" : " is-empty"}">${head}${files || `<p class="empty-line mono">아직 작성하지 않았습니다</p>`}</div>`;
  return `<div class="dcard">${head}${renderResult(data, st, t, r)}${files}</div>`;
}
const lines = v => esc(v || "").split("\n").filter(Boolean).map(l => `<li>${l}</li>`).join("");
const cell = v => v ? nl(v) : `<span class="muted">-</span>`;
function renderResult(data, st, t, r) {
  const items = v => String(v || "").split("\n").map(x => x.trim()).filter(Boolean);
  const ul = v => { const a = items(v); return a.length ? `<ul>${a.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="muted">-</p>`; };
  switch (t.id) {
    case "business":
      return `<div class="canvas">${t.fields.map((f, i) => `
        <div class="ctile${i < 4 ? "" : " lean"}">
          <span class="clabel"><b>${esc(f.label.slice(0, 1))}</b>${esc(f.label.slice(2))}</span>
          <p>${cell(r[f.k])}</p>
        </div>`).join("")}
        <span class="ctag mono">비즈니스 모델 캔버스</span><span class="ctag mono lean">린 캔버스</span>
      </div>`;
    case "c3pest":
      return `<div class="c3">${[["Customer", "고객", r.customer], ["Company", "자사", r.company], ["Competitor", "경쟁사", r.competitor]].map(([en, ko, v]) => `
        <div class="c3col"><h4>${en}<span>${ko}</span></h4>${ul(v)}</div>`).join("")}</div>
        ${r.pest ? `<div class="pest"><span class="mono muted">PEST 선별</span>${items(r.pest).map(x => { const [k, ...rest] = x.split(":"); return rest.length ? `<p><b>${esc(k.trim())}</b>${esc(rest.join(":").trim())}</p>` : `<p>${esc(x)}</p>`; }).join("")}</div>` : ""}`;
    case "swot":
      return `<div class="swot-m">
          <span class="ax top1 mono">긍정</span><span class="ax top2 mono">부정</span>
          <span class="ax side1 mono">내부</span><span class="ax side2 mono">외부</span>
          ${[["S", "강점", r.s, "pos"], ["W", "약점", r.w, "neg"], ["O", "기회", r.o, "pos"], ["T", "위협", r.t, "neg"]].map(([k, ko, v, c]) => `
          <div class="q ${c} q${k}"><span class="qk">${k}</span><h4>${ko}</h4>${ul(v)}</div>`).join("")}
        </div>
        <div class="cross">${[["SO", "강점 × 기회", r.so], ["ST", "강점 × 위협", r.st], ["WO", "약점 × 기회", r.wo], ["WT", "약점 × 위협", r.wt]].map(([k, sub, v]) => `
          <div class="xcard"><span class="xk">${k}</span><span class="mono muted">${sub}</span><p>${cell(v)}</p></div>`).join("")}</div>`;
    case "journey": {
      const f = t.fields[0];
      return `<ol class="journey">${f.rows.map((row, i) => {
        const v = (r.rows || [])[i] || {};
        const on = r.home === row;
        return `<li class="${on ? "on" : ""}">
          <span class="jn mono">${pad(i + 1)}</span>
          <h4>${esc(row)}${on ? `<span class="tag mono">홈페이지</span>` : ""}</h4>
          <p class="jact">${cell(v.act)}</p>
          ${v.ch ? `<div class="chips">${String(v.ch).split(",").map(c => c.trim()).filter(Boolean).map(c => `<span>${esc(c)}</span>`).join("")}</div>` : ""}
          ${v.worry ? `<p class="jworry">"${esc(v.worry)}"</p>` : ""}
          ${v.give ? `<p class="jgive">${esc(v.give)}</p>` : ""}
        </li>`;
      }).join("")}</ol>
        ${r.home ? `<p class="dnote"><span class="mono muted">홈페이지가 담당할 단계 · ${esc(r.home)}</span>${cell(r.homeWhy)}</p>` : ""}`;
    }
    case "rivals": {
      const list = (r.list || []).filter(hasValue);
      return `<div class="rivals">${list.map((c, i) => `
        <div class="rcard"><span class="mono muted">경쟁사 ${i + 1}</span><h4>${esc(c.name || "-")}</h4>
          <p class="rprice${/\d/.test(c.price || "") ? "" : " txt"}">${esc(c.price || "-")}</p>
          <p class="rp"><b>+</b>${cell(c.plus)}</p><p class="rm"><b>−</b>${cell(c.minus)}</p></div>`).join("")}</div>
        ${r.diff ? `<div class="diff"><span class="mono">우리가 다르게 할 지점</span>${ul(r.diff)}</div>` : ""}`;
    }
    case "bench": {
      const list = (r.list || []).filter(hasValue);
      return `<div class="rivals">${list.map((c, i) => { const u = safeUrl(c.url); return `
        <div class="rcard"><span class="mono muted">홈페이지 ${i + 1}</span>
          ${u ? `<a class="more mono" href="${esc(u)}" target="_blank" rel="noopener noreferrer">열기 ${icon("ur")}</a>` : ""}
          <p class="hero-q">${cell(c.hero)}</p>
          <p class="rp"><b>신뢰</b>${cell(c.trust)}</p></div>`; }).join("")}</div>
        ${r.pages ? `<div class="pages"><span class="mono muted">내 홈페이지에 꼭 들어갈 페이지</span><div class="chips big">${String(r.pages).split("/").map(x => x.trim()).filter(Boolean).map(x => `<span>${esc(x)}</span>`).join("")}</div></div>` : ""}`;
    }
    case "stp": {
      const segs = r.segs || [];
      const rank = i => r.first === `세그먼트 ${i + 1}` ? 1 : r.second === `세그먼트 ${i + 1}` ? 2 : 0;
      return `${r.position ? `<p class="position">${esc(r.position)}</p>` : ""}
        <div class="stp">
          <div class="segs2">${segs.map((sg, i) => hasValue(sg) ? `<div class="seg r${rank(i)}"><span class="mono">${rank(i) ? `${rank(i)}순위` : `세그먼트 ${i + 1}`}</span><h4>${esc(sg.name || "-")}</h4><p>${esc(sg.desc || "")}</p></div>` : "").join("")}</div>
          ${mapSvg(r)}
        </div>`;
    }
    case "plan": {
      const goals = (r.goals || []).filter(hasValue);
      const weak = (r.weak || []).filter(hasValue);
      return `${goals.length ? `<div class="kpis">${goals.map(g => `
          <div class="kpi"><span class="mono muted">${esc(g.channel || "채널")}</span><h4>${esc(g.metric || "지표")}</h4>
            <div class="kv"><span class="kvc"><small>현재</small><span class="now">${esc(g.now || "측정 필요")}</span></span>${icon("right")}<span class="kvc"><small>목표</small><b>${esc(g.target || "-")}</b></span></div></div>`).join("")}</div>` : ""}
        ${weak.length ? `<div class="grid2 weak">${weak.map(w => `<div class="pane"><span class="mono muted">약한 단계</span><h4>${esc(w.stage || "-")}</h4><p><span class="pill">0원</span>${cell(w.free)}</p><p><span class="pill paid">30만원</span>${cell(w.paid)}</p></div>`).join("")}</div>` : ""}`;
    }
    case "summary":
      return checklistHtml(data);
    case "stack": {
      const rows = [["프론트엔드", "Frontend", r.front], ["백엔드 · DB", "Backend", r.db], ["예약 · 결제", "Booking", r.booking], ["배포", "Deploy", r.deploy], ["도메인", "Domain", r.domain]];
      return `<div class="stack">${rows.map(([k, en, v]) => `
        <div class="layer"><span class="mono muted">${en}</span><h4>${k}</h4><p>${cell(v)}</p></div>`).join("")}</div>
        ${r.backend || r.why ? `<div class="grid2">${r.backend ? `<p class="dnote"><span class="mono muted">홈페이지 기능</span>${cell(r.backend)}</p>` : ""}${r.why ? `<p class="dnote"><span class="mono muted">고른 이유</span>${cell(r.why)}</p>` : ""}</div>` : ""}`;
    }
    case "landing": {
      const it = resultOf(data, st, st.tasks.find(x => x.id === "iterate")) || {};
      const hex = v => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || "").trim()) ? String(v).trim() : "";
      const color = hex(it.color) || hex(r.color) || "var(--signal)";
      const plan = (r.plan || []).filter(hasValue);
      const secs = plan.length ? plan.map(x => x.sec || "섹션") : String(r.sections || "").split("/").map(x => x.trim()).filter(Boolean);
      const link = safeUrl(r.ctaLink);
      return `<div class="land">
        <div class="wire" style="--brand:${esc(color)}">
          <div class="wbar"><span class="wlogo"></span><span class="wmenu"><i></i><i></i><i></i></span></div>
          <div class="whero"><h4>${cell(r.hero)}</h4>${r.sub ? `<p>${esc(r.sub)}</p>` : ""}${r.cta ? `<span class="wcta">${esc(r.cta)}</span>` : ""}</div>
          ${secs.length ? `<div class="wsecs">${secs.map(x => `<span>${esc(x)}</span>`).join("")}</div>` : ""}
        </div>
        <div class="land-meta">
          ${r.stage ? `<p class="dnote"><span class="mono muted">담당 고객여정 단계</span>${esc(r.stage)}</p>` : ""}
          ${r.cta ? `<p class="dnote"><span class="mono muted">주 CTA</span>${esc(r.cta)}${link ? ` <a class="more mono" href="${esc(link)}" target="_blank" rel="noopener noreferrer">연결 확인 ${icon("ur")}</a>` : ""}</p>` : ""}
        </div>
      </div>
      ${plan.length ? `<div class="tbl-wrap"><table class="tbl ptbl"><thead><tr><th>순서</th><th>섹션</th><th>해소하는 불안</th><th>근거</th></tr></thead><tbody>${plan.map((x, i) => `<tr><td class="mono">${pad(i + 1)}</td><th>${esc(x.sec || "-")}</th><td>${esc(x.worry || "-")}</td><td class="${x.basis ? "" : "muted"}">${esc(x.basis || "근거 없음")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
    }
    case "iterate": {
      const log = (r.log || []).filter(hasValue);
      const u = safeUrl(r.preview);
      const hex = v => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || "").trim()) ? String(v).trim() : "";
      const sw = [["주 색상", r.color], ["강조색", r.accent]].filter(([, v]) => v);
      return `${sw.length || r.mood || r.font ? `<div class="design">
          ${sw.map(([k, v]) => `<div class="sw"><i style="background:${esc(hex(v) || "transparent")}"></i><span class="mono muted">${k}</span><b>${esc(v)}</b></div>`).join("")}
          ${r.mood ? `<div class="sw"><span class="mono muted">분위기</span><b>${esc(r.mood)}</b></div>` : ""}
          ${r.font ? `<div class="sw"><span class="mono muted">글꼴</span><b>${esc(r.font)}</b></div>` : ""}
        </div>` : ""}
        ${log.length ? `<ol class="iter">${log.map((l, i) => `<li><span class="tnum">${i + 1}</span><div><p class="ask">${cell(l.ask)}</p>${l.result ? `<p class="res">${esc(l.result)}</p>` : ""}</div></li>`).join("")}</ol>` : ""}
        ${u ? `<a class="more mono" href="${esc(u)}" target="_blank" rel="noopener noreferrer">공유 링크 열기 ${icon("ur")}</a>` : ""}`;
    }
    case "setup": {
      const u = safeUrl(r.url);
      return `<div class="live">${u ? `<a class="liveurl" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https?:\/\//, "").replace(/\/$/, ""))} ${icon("ur")}</a>` : `<p class="muted">배포 주소 없음</p>`}
        <div class="livemeta">${r.tool ? `<span class="pill">${esc(r.tool)}</span>` : ""}<span class="pill">Firebase Hosting</span></div></div>`;
    }
    case "member": {
      const f = t.fields.find(x => x.k === "done");
      return `<ol class="flowline">${[["가입", "회원 생성"], ["로그인", "상태 유지"], ["데이터 요청", "누가 요청하는지"], ["보안 규칙", "본인 글만"], ["마이페이지", "내 문의 내역"]].map(([k, v]) => `<li><b>${k}</b><span>${v}</span></li>`).join("")}</ol>
        ${checksHtml(f.options, r.done)}
        ${r.error ? `<p class="dnote"><span class="mono muted">막힌 오류와 해결</span>${cell(r.error)}</p>` : ""}`;
    }
    case "inquiry": {
      const f = t.fields.find(x => x.k === "done");
      return `<ol class="flowline">${[["내 홈페이지", "문의폼 입력"], ["publishable 키", "공개용 키만"], ["Supabase API", "RLS 규칙 확인"], ["inquiries 표", "한 줄 저장"], ["대시보드", "Table Editor"]].map(([k, v]) => `<li><b>${k}</b><span>${v}</span></li>`).join("")}</ol>
        ${checksHtml(f.options, r.done)}
        ${r.error ? `<p class="dnote"><span class="mono muted">막힌 오류와 해결</span>${cell(r.error)}</p>` : ""}`;
    }
    case "review": {
      const f = t.fields.find(x => x.k === "safe");
      const pos = resultOf(data, stageOf("strategy"), stageOf("strategy").tasks.find(x => x.id === "stp"))?.position;
      return `${checksHtml(f.options, r.safe)}
        ${r.five ? `<div class="grid2"><p class="dnote"><span class="mono muted">5초 한 문장 (AI가 본 첫 화면)</span>${cell(r.five)}</p><p class="dnote"><span class="mono muted">내 포지셔닝 문장</span>${cell(pos)}</p></div>` : ""}
        ${r.hesitate ? `<div class="diff light"><span class="mono">망설이는 지점</span>${ul(r.hesitate)}</div>` : ""}
        ${r.only ? `<p class="dnote"><span class="mono muted">이 페이지에서만 볼 수 있는 내용</span>${cell(r.only)}</p>` : ""}`;
    }
    case "deploy": {
      const u = safeUrl(r.url);
      return `<div class="live">${u ? `<a class="liveurl" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https?:\/\//, "").replace(/\/$/, ""))} ${icon("ur")}</a>` : `<p class="muted">공개 주소 없음</p>`}
        <div class="livemeta">${r.domain ? `<span class="pill paid">${esc(r.domain)}</span>` : ""}${r.platform ? `<span class="pill">${esc(r.platform)}</span>` : ""}${r.mobile ? `<span class="pill${r.mobile === "확인함" ? " paid" : ""}">스마트폰 ${esc(r.mobile)}</span>` : ""}</div>
        ${r.next ? `<p class="dnote"><span class="mono muted">다음에 고칠 것</span>${cell(r.next)}</p>` : ""}</div>`;
    }
    case "channels": {
      const picks = new Set(r.picks || []);
      const { grid, others, plats } = channelPicks(r);
      const COLS = CH_COLS, has = (ci, plat) => chColNodes()[ci]?.c?.some(x => x.t === plat);
      const nPaid = plats.reduce((a, p) => a + [...grid.get(p)].filter(ci => COLS[ci][2] === "paid").length, 0);
      const nOrg = plats.reduce((a, p) => a + [...grid.get(p)].filter(ci => COLS[ci][2] === "org").length, 0);
      return `${plats.length ? `<div class="tbl-wrap"><table class="tbl chmx">
          <thead><tr><th></th><th colspan="2" class="grp paid">유료 · 페이드<small>${nPaid}개</small></th><th colspan="2" class="grp org">무료 · 오가닉<small>${nOrg}개</small></th></tr>
          <tr><th>플랫폼</th>${COLS.map(([, l, k]) => `<th class="${k}">${l}</th>`).join("")}</tr></thead>
          <tbody>${plats.map(p => `<tr><th>${esc(p)}</th>${COLS.map(([, , k], ci) => `<td class="${k}">${grid.get(p).has(ci) ? `<i class="mk" aria-label="선택"></i>` : has(ci, p) ? "" : `<span class="na" title="해당 없음">·</span>`}</td>`).join("")}</tr>`).join("")}</tbody>
        </table></div>` : ""}
        ${others.length ? `<div class="chother">${others.map(x => `<span><small>${esc(x.path)}</small>${esc(x.t)}</span>`).join("")}</div>` : ""}
        ${!plats.length && !others.length ? `<p class="muted">고른 채널 없음</p>` : ""}
        ${r.why ? `<p class="dnote"><span class="mono muted">고른 이유</span>${cell(r.why)}</p>` : ""}
        <details class="treefold"><summary>${icon("down")}전체 촉진 지도 보기</summary>${treeHtml(PROMO, { mode: "view", picks: [...picks] })}</details>`;
    }
    case "measure": {
      const f = t.fields.find(x => x.k === "done");
      const gid = String(r.gid || "").trim(), ok = /^G-[A-Z0-9]+$/i.test(gid);
      const links = (r.utm || []).filter(x => x?.url && safeUrl(x.url));
      return `<div class="meas">
          <div class="gidbox"><span class="mono muted">GA4 측정 ID</span><b class="${ok ? "" : "muted"}">${esc(gid || "미입력")}</b>${gid && !ok ? `<small class="warn">G-로 시작하는지 확인</small>` : ""}</div>
          <div>${checksHtml(f.options, r.done)}</div>
        </div>
        ${links.length ? `<div class="utmv">${links.map((x, i) => `<span class="mono muted">UTM 링크 ${i + 1} · ${esc(x.ch || "")}</span><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.url)}</a>`).join("")}</div>` : ""}`;
    }
    case "meta": {
      const link = safeUrl(r.landing) ? r.landing : "";
      const stp = resultOf(data, stageOf("strategy"), stageOf("strategy").tasks.find(x => x.id === "stp")) || {};
      const ti = parseInt(String(stp.first || "").replace(/\D/g, ""), 10) - 1, seg = stp.segs?.[ti];
      const bench = (r.bench || []).filter(b => b && (b.hook || b.flow || b.cta)), copies = (r.copies || []).filter(hasValue);
      const tgt = [["연령", r.age], ["지역", r.area], ["관심사", r.interest]].filter(([, v]) => v);
      return `<div class="metaad">
        ${metaMockHtml(data, uidOf(data), r)}
        <div class="mmeta">
          <p class="dnote"><span class="mono muted">캠페인 목표</span>${esc(r.goal || "트래픽")}</p>
          <p class="dnote"><span class="mono muted">타겟${seg?.name ? ` · STP 1순위 ${esc(seg.name)}` : ""}</span>${tgt.length ? tgt.map(([k, v]) => `<span><b class="tk">${k}</b>${esc(v)}</span>`).join("") : `<span class="muted">-</span>`}</p>
          <p class="dnote"><span class="mono muted">집행 여부</span>${r.run ? `<span><span class="pill${r.run === "초안 저장" ? "" : " paid"}">${esc(r.run)}</span></span>` : `<span class="muted">-</span>`}</p>
          ${link ? `<p class="dnote"><span class="mono muted">랜딩 URL</span><a class="ulink" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(link)}</a></p>` : ""}
        </div>
      </div>
      ${copies.length > 1 ? `<div class="copies">${copies.map((c, i) => `<div class="pane"><span class="mono muted">카피 ${i + 1}안</span><h4>${esc(c.title || "-")}</h4><p>${cell(c.copy)}</p></div>`).join("")}</div>` : ""}
      ${bench.length ? `<div class="tbl-wrap"><table class="tbl bench"><thead><tr><th>벤치마킹</th><th>훅 (첫 문장)</th><th>장별 구성</th><th>CTA</th></tr></thead><tbody>${bench.map(b => `<tr><th>${esc(b.src || "-")}</th><td>${esc(b.hook || "-")}</td><td>${esc(b.flow || "-")}</td><td>${esc(b.cta || "-")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
    }
    case "ga4": {
      const num = v => (v === "" || v == null ? null : Number(v));
      const flow = list => list.filter(([, v]) => v != null);
      const adFlow = flow([["광고 노출", num(r.imp), "광고 관리자"], ["광고 클릭", num(r.clk), "광고 관리자"], ["광고로 들어온 세션", num(r.adSessions), "GA4 Paid Social"]]);
      const siteFlow = flow([["전체 세션", num(r.sessions), "GA4"], ["cta_click", num(r.cta), "GA4 이벤트"], ["sign_up", num(r.signup), "GA4 이벤트"]]);
      const funnel = (title, steps) => { if (steps.length < 2) return ""; const max = Math.max(1, ...steps.map(([, v]) => v)); return `<div class="adsub"><h4>${title}</h4><ol class="funnel">${steps.map(([k, v, src], i) => `<li><span class="fl-k"><b>${k}</b><small class="mono">${src}</small></span><span class="fl-bar"><i style="width:${Math.max(1.5, v / max * 100).toFixed(1)}%"></i></span><span class="fl-v mono">${cnt(v)}${i ? `<small>${pct(v, steps[i - 1][1])}</small>` : ""}</span></li>`).join("")}</ol></div>`; };
      const tiles = [["활성 사용자", num(r.users) != null ? cnt(r.users) : "-"], ["세션", num(r.sessions) != null ? cnt(r.sessions) : "-"], ["참여율", num(r.engage) != null ? `${r.engage}%` : "-"], ["평균 참여 시간", r.time || "-"], ["클릭률", num(r.imp) && num(r.clk) != null ? pct(r.clk, r.imp) : "-"], ["클릭당 비용", num(r.cost) && num(r.clk) ? won(r.cost / r.clk) : "-"]];
      const ch = (r.ch || []).filter(c => c && c.name && (c.sessions !== "" || c.engage !== ""));
      return `<div class="adrep">
        ${r.period ? `<p class="adper mono">${esc(r.period)}</p>` : ""}
        <div class="adk">${tiles.map(([k, v]) => `<div><span class="mono">${k}</span><b>${esc(v)}</b></div>`).join("")}</div>
        ${funnel("광고 흐름", adFlow)}
        ${funnel("사이트 흐름", siteFlow)}
        ${adFlow.length > 1 || siteFlow.length > 1 ? `<p class="adleg mono">오른쪽 작은 숫자는 바로 윗단계 대비 비율</p>` : ""}
        ${ch.length ? `<div class="adsub"><h4>채널별 (트래픽 획득)</h4><div class="tbl-wrap"><table class="tbl adtbl chtbl"><thead><tr><th>채널</th><th>세션</th><th>참여율</th></tr></thead><tbody>${ch.map(c => `<tr><th>${esc(c.name)}</th><td>${c.sessions === "" ? "-" : cnt(c.sessions)}</td><td>${c.engage === "" ? "-" : esc(c.engage) + "%"}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
        ${r.insight ? `<p class="dnote"><span class="mono muted">한 줄 해석</span>${cell(r.insight)}</p>` : ""}
      </div>`;
    }
    case "report":
      return `${r.ad ? adReportHtml(r.ad) : `<p class="muted">보고서 파일 없음</p>`}
        ${r.insight || r.next ? `<div class="grid2">${r.insight ? `<p class="dnote"><span class="mono muted">한 줄 해석</span>${cell(r.insight)}</p>` : ""}${r.next ? `<p class="dnote"><span class="mono muted">다음 주에 바꿀 것</span>${cell(r.next)}</p>` : ""}</div>` : ""}`;
    case "direct":
    case "indirect": {
      const root = TREES[t.id];
      const d = diagnose(root, r.counts);
      const acts = d ? actionsOf(d.node) : [];
      const path = d ? (() => { const a = []; for (let p = d.node; p && p.depth > 0; p = p.parent) if (p.kind !== "via") a.unshift(p.t); return a.join(" > "); })() : "";
      return `${d ? `<div class="diag">
          <div class="dg-main"><span class="mono muted">이탈이 가장 큰 가지</span><h4>${esc(path)}</h4><b class="dg-rate">${(d.rate * 100).toFixed(1)}%</b></div>
          ${acts.length ? `<div class="dg-acts"><span class="mono muted">개선 행동</span><ul>${acts.map(a => `<li>${esc(a)}</li>`).join("")}</ul></div>` : ""}
        </div>` : `<p class="dnote"><span class="mono muted">진단</span>갈림길 숫자를 두 단계 이상 입력하면 이탈이 가장 큰 가지가 표시됩니다</p>`}
        ${treeHtml(root, { mode: "view", counts: r.counts, hot: d?.node })}
        ${r.period || r.next ? `<div class="grid2">${r.period ? `<p class="dnote"><span class="mono muted">기간</span>${cell(r.period)}</p>` : ""}${r.next ? `<p class="dnote"><span class="mono muted">다음 달에 할 일</span>${cell(r.next)}</p>` : ""}</div>` : ""}`;
    }
    default:
      return `<dl class="dl7">${t.fields.map(f => `<div><dt>${esc(f.label)}</dt><dd>${cell(typeof r[f.k] === "string" ? r[f.k] : "")}</dd></div>`).join("")}</dl>`;
  }
}
// 채널 설계 : 플랫폼 × 수단 표 (검색광고 · 이미지광고 = 페이드, SEO · 인기도 순 = 오가닉)
const CH_COLS = [["검색광고 SA", "검색광고", "paid"], ["이미지광고 DA", "이미지광고", "paid"], ["SEO", "SEO", "org"], ["인기도 순", "인기도 노출", "org"]];
const CH_ORDER = ["네이버", "구글", "인스타그램", "페이스북", "유튜브", "커머스 플랫폼"];
const chRank = p => { const i = CH_ORDER.indexOf(p); return i < 0 ? 99 : i; };
let chNodes = null;
const chColNodes = () => chNodes ||= CH_COLS.map(([t]) => { let f = null; walk(PROMO, n => { if (!f && n.t === t && n.c) f = n; }); return f; });
function channelPicks(r) {
  const picks = new Set(r?.picks || []), cols = chColNodes();
  const grid = new Map(), others = [];
  walk(PROMO, n => {
    if (!picks.has(n.id)) return;
    const ci = cols.findIndex(c => c && n.parent === c);
    if (ci >= 0) { if (!grid.has(n.t)) grid.set(n.t, new Set()); grid.get(n.t).add(ci); return; }
    const path = []; for (let p = n.parent; p && p.depth > 0; p = p.parent) path.unshift(p.t);
    others.push({ path: path.filter(x => x !== "온라인").join(" · "), t: n.t });
  });
  return { grid, others, plats: [...grid.keys()].sort((a, b) => chRank(a) - chRank(b)) };
}
function checksHtml(options, done) {
  const on = new Set(done || []);
  const n = options.filter(o => on.has(o)).length;
  return `<div class="checkbar"><span class="mono">${n} / ${options.length} 확인</span>${bar(n, options.length)}</div><ul class="checks">${options.map(o => `<li class="${on.has(o) ? "ok" : ""}"><span class="box">${on.has(o) ? icon("check") : ""}</span>${esc(o)}</li>`).join("")}</ul>`;
}
function checklistHtml(data) {
  const st = stageOf("strategy");
  const items = [
    ["3C · PEST 분석", ["c3pest"]],
    ["SWOT과 교차전략 4개", ["swot"]],
    ["고객여정 6단계 표", ["journey"]],
    ["경쟁사 비교표와 홈페이지 벤치마킹", ["rivals", "bench"]],
    ["STP와 포지셔닝 문장", ["stp"]],
    ["4P · 4C 실행안과 3개월 숫자 목표", ["plan"]]
  ];
  const okN = items.filter(([, ids]) => ids.every(id => taskDone(data, st, st.tasks.find(t => t.id === id)))).length;
  return `<div class="checkbar"><span class="mono">${okN} / ${items.length} 완료</span>${bar(okN, items.length)}</div><ul class="checks">${items.map(([label, ids]) => {
    const ok = ids.every(id => taskDone(data, st, st.tasks.find(t => t.id === id)));
    return `<li class="${ok ? "ok" : ""}"><span class="box">${ok ? icon("check") : ""}</span>${esc(label)}</li>`;
  }).join("")}</ul>`;
}
// 축 입력 "낮음 ↔ 높음" : ↔ 외에 <->, vs, ~, /, 쉼표도 허용. 하나만 적으면 높은 쪽 끝에 표시
function splitAxis(v) {
  const parts = String(v || "").split(/\s*(?:↔|<->|<>|←→|⟷|\bvs\.?\b|VS|~|\/|,)\s*/).map(x => x.trim()).filter(Boolean);
  if (parts.length >= 2) return [parts[0], parts[parts.length - 1]];
  return ["", parts[0] || ""];
}
function mapSvg(r) {
  const pts = (r.map || []).map((p, i) => ({ name: p?.name || ["나", "경쟁사 1", "경쟁사 2", "경쟁사 3"][i], x: Number(p?.x), y: Number(p?.y), me: i === 0 }))
    .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== 0 || p.y !== 0 || p.me));
  const [xl, xr] = splitAxis(r.axisX), [yb, yt] = splitAxis(r.axisY);
  const S = 360, P = 44, C = S / 2, LH = 15;
  const pos = v => C + Math.max(-5, Math.min(5, v)) / 5 * (C - P);
  const cut = (t, n) => t.length > n ? t.slice(0, n - 1) + "…" : t;
  const tw = t => [...t].reduce((a, ch) => a + (/[가-힣]/.test(ch) ? 12 : 7), 0);
  // 축 이름 : 맵 바깥 위 · 아래 여백에 두어 점 이름과 겹치지 않게, 길면 두 줄로
  const wrap = (t, n) => { if (!t) return []; if (t.length <= n) return [t]; const sp = t.lastIndexOf(" ", n); const at = sp > n / 2 ? sp : n; return [t.slice(0, at).trim(), cut(t.slice(at).trim(), n)]; };
  const lyt = wrap(yt && "↑ " + yt, 30), lyb = wrap(yb && "↓ " + yb, 30), lxl = wrap(xl && "← " + xl, 15), lxr = wrap(xr && xr + " →", 15);
  const top = lyt.length * 13 + 10, xRow = Math.max(lxl.length, lxr.length);
  const bot = 10 + lyb.length * 13 + (lyb.length && xRow ? 6 : 0) + xRow * 13 + 4;
  const textAt = (ls, x, y, anchor) => ls.length ? `<text x="${x}" y="${y}" class="pm-lab" text-anchor="${anchor}">${ls.map((l, i) => `<tspan x="${x}" dy="${i ? 13 : 0}">${esc(l)}</tspan>`).join("")}</text>` : "";
  const by = S + 10 + 10, xy = by + lyb.length * 13 + (lyb.length ? 6 : 0);
  // 점 이름 : 후보 위치(바깥쪽, 안쪽, 아래, 위) 중 다른 점 · 이름과 겹치지 않는 첫 자리
  const dots = pts.map(p => ({ p, cx: pos(p.x), cy: pos(-p.y) }));
  const boxes = dots.map(d => ({ x1: d.cx - 8, x2: d.cx + 8, y1: d.cy - 8, y2: d.cy + 8 }));
  const hit = b => boxes.some(o => b.x1 < o.x2 && b.x2 > o.x1 && b.y1 < o.y2 && b.y2 > o.y1) || b.x1 < 2 || b.x2 > S - 2 || b.y1 < 2 || b.y2 > S - 2;
  const labels = dots.map(d => {
    const name = cut(d.p.name, 14), w = tw(name);
    const outer = d.cx > C ? "L" : "R";
    const cand = [outer, outer === "L" ? "R" : "L", "B", "T"];
    const boxOf = (k, dy = 0) => k === "L" ? { x1: d.cx - 11 - w, x2: d.cx - 9, y1: d.cy - 8 + dy, y2: d.cy + 6 + dy, ax: "end", tx: d.cx - 11, ty: d.cy + 4 + dy }
      : k === "R" ? { x1: d.cx + 9, x2: d.cx + 11 + w, y1: d.cy - 8 + dy, y2: d.cy + 6 + dy, ax: "start", tx: d.cx + 11, ty: d.cy + 4 + dy }
      : k === "B" ? { x1: d.cx - w / 2, x2: d.cx + w / 2, y1: d.cy + 9 + dy, y2: d.cy + 23 + dy, ax: "middle", tx: d.cx, ty: d.cy + 20 + dy }
      : { x1: d.cx - w / 2, x2: d.cx + w / 2, y1: d.cy - 23 - dy, y2: d.cy - 9 - dy, ax: "middle", tx: d.cx, ty: d.cy - 12 - dy };
    let pick = null;
    for (let dy = 0; dy <= LH * 3 && !pick; dy += LH) for (const k of cand) { const b = boxOf(k, dy); if (!hit(b)) { pick = b; break; } }
    if (!pick) pick = boxOf(outer);
    // 가운데 정렬 이름이 맵 밖으로 나가지 않게
    if (pick.ax === "middle") { const sh = Math.max(0, 4 - pick.x1) - Math.max(0, pick.x2 - (S - 4)); pick.tx += sh; pick.x1 += sh; pick.x2 += sh; }
    boxes.push(pick);
    return { d, name, ...pick };
  });
  return `<figure class="pmap">
    <svg viewBox="0 ${-top} ${S} ${S + top + bot}" role="img" aria-label="포지셔닝 맵">
      ${textAt(lyt, C, -top + 13, "middle")}
      ${textAt(lyb, C, by, "middle")}
      ${textAt(lxl, 2, xy, "start")}
      ${textAt(lxr, S - 2, xy, "end")}
      <rect x="0.5" y="0.5" width="${S - 1}" height="${S - 1}" class="pm-frame"/>
      <rect x="${C}" y="24" width="${C - 24}" height="${C - 24}" class="pm-best"/>
      <line x1="10" y1="${C}" x2="${S - 10}" y2="${C}" class="pm-axis"/>
      <line x1="${C}" y1="24" x2="${C}" y2="${S - 24}" class="pm-axis"/>
      ${labels.map(l => `<g class="${l.d.p.me ? "pm-me" : "pm-pt"}"><title>${esc(l.d.p.name)}</title><circle cx="${l.d.cx}" cy="${l.d.cy}" r="${l.d.p.me ? 7 : 5}"/><text x="${l.tx}" y="${l.ty}" text-anchor="${l.ax}">${esc(l.name)}</text></g>`).join("")}
    </svg>
    ${pts.length ? "" : `<figcaption class="mono muted">좌표를 입력하면 맵이 그려집니다</figcaption>`}
  </figure>`;
}

/* 단계 페이지 */
function mountStage(st) {
  const i = STAGES.indexOf(st);
  $("view").innerHTML = `
    <header class="intro stage-intro">
      <div>${backLink("#/", app.user ? "대시보드" : "처음으로")}
        <p class="eyebrow mono">${pad(i + 1)}${st.chapter ? ` · ${esc(st.chapter)}` : ""}</p>
        <h1>${esc(st.name)}</h1>
      </div>
      <p class="lead">${esc(st.desc)}</p>
    </header>
    ${stageTabs(st)}
    <main class="stage-page">
      ${st.points.length ? `<section class="sec">${pointsHtml(st.points)}</section>` : ""}
      ${(st.overview || []).length ? `<section class="sec"><h2 class="sec-h">한눈에 보기</h2>${st.overview.map(id => `<div class="tree-block"><h3>${esc(TREES[id].t)}${TREES[id].en ? ` (${esc(TREES[id].en)})` : ""}</h3>${treeHtml(TREES[id], { mode: "view" })}</div>`).join("")}</section>` : ""}
      ${st.tasks.length ? `
        <section class="sec">
          <h2 class="sec-h">과제<span>순서대로 진행하세요</span></h2>
          <ol class="tasklist" id="tasklist"></ol>
        </section>` : `
        <section class="notice"><h2>준비 중</h2><p>이 단계의 과제는 수업 진행에 맞춰 열립니다.</p></section>`}
    </main>`;
  foldTrees($("view"));
}
function stageTabs(st) {
  return `<nav class="tabs" aria-label="단계">${STAGES.map((s, i) => `<a href="#/stage/${s.id}" ${s === st ? 'aria-current="page"' : ""}><span class="mono">${pad(i + 1)}</span>${esc(s.name)}</a>`).join("")}</nav>`;
}
function paintStage(st) {
  const data = me() || {};
  const tl = $("tasklist");
  if (tl) tl.innerHTML = st.tasks.map((t, j) => {
    const ok = taskDone(data, st, t);
    return `<li><a href="#/stage/${st.id}/${j + 1}" class="${ok ? "ok" : ""}">
      <span class="tn mono">${pad(j + 1)}</span>
      <span class="tb"><strong>${esc(t.title)}${t.card ? `<span class="mono muted">카드 ${esc(t.card)}</span>` : ""}</strong><span>${esc(t.desc)}</span></span>
      <span class="ts mono">${ok ? `${icon("check")} 저장됨` : "미작성"}</span>
    </a></li>`;
  }).join("");
}

/* 트리 (촉진 지도, 전환 경로) */
const TREES = { promo: PROMO, direct: DIRECT, indirect: INDIRECT };
const fmt = n => Number(n).toLocaleString("ko-KR");
const numOf = (counts, n) => { const v = counts?.[n.id]; return v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v); };
function baseOf(counts, n) {
  for (let p = n.parent; p; p = p.parent) { if (isCount(p)) { const v = numOf(counts, p); if (v) return v; } }
  return null;
}
// 이탈 비율이 가장 큰 가지
function diagnose(root, counts) {
  let best = null;
  walk(root, n => {
    if (n.kind !== "drop") return;
    const v = numOf(counts, n), b = baseOf(counts, n);
    if (v == null || !b) return;
    const rate = v / b;
    if (!best || rate > best.rate) best = { node: n, rate };
  });
  return best;
}
function actionsOf(n) {
  const out = [];
  walk(n, x => { if (x.kind === "act" && x !== n) out.push(x.kind === "act" && x.parent?.kind === "act" ? `${x.parent.t} · ${x.t}` : x.t); });
  return out.filter((a, i, arr) => !arr.some((b, j) => j !== i && b.startsWith(a + " · ")));
}
function treeHtml(root, o = {}) {
  const on = new Set(), hot = new Set();
  if (o.picks) { const ids = new Set(o.picks); walk(root, n => { if (ids.has(n.id)) for (let p = n; p; p = p.parent) on.add(p.id); }); }
  if (o.hot) { for (let p = o.hot; p; p = p.parent) hot.add(p.id); walk(o.hot, n => hot.add(n.id)); }
  const label = n => `<span class="tl">${esc(n.t)}${n.en ? `<small>(${esc(n.en)})</small>` : ""}</span>`;
  const node = n => {
    const kids = n.c || [];
    let box;
    if (o.mode === "pick" && !kids.length && n.depth > 0) box = `<label class="tn pick"><input type="checkbox" name="${o.k}" value="${n.id}">${label(n)}</label>`;
    else if (o.mode === "count" && isCount(n)) box = `<label class="tn cnt">${label(n)}<input type="number" name="${o.k}.${n.id}" min="0" step="1" inputmode="numeric" placeholder="숫자" aria-label="${esc(n.t)} 수"></label>`;
    else if (o.mode === "view" && o.counts && isCount(n) && numOf(o.counts, n) != null) {
      const v = numOf(o.counts, n), b = baseOf(o.counts, n);
      box = `<span class="tn">${label(n)}<b class="tv">${fmt(v)}${b ? `<em>${(v / b * 100).toFixed(1)}%</em>` : ""}</b></span>`;
    } else box = `<span class="tn">${label(n)}</span>`;
    const cls = [`d${Math.min(n.depth, 2)}`, n.kind ? `k-${n.kind}` : "", on.has(n.id) ? "on" : "", hot.has(n.id) ? "hot" : "", kids.length ? "has" : ""].filter(Boolean).join(" ");
    const tg = kids.length && n.depth > 0 ? `<button type="button" class="tg" aria-label="하위 항목 펼치기"></button>` : "";
    return `<li class="${cls}"><div class="tnw">${box}${tg}${n.depth === 0 && n.note ? `<p class="tnote">${esc(n.note)}</p>` : ""}</div>${kids.length ? `<ul>${kids.map(node).join("")}</ul>` : ""}</li>`;
  };
  const dim = o.picks ? " dim" : "";
  return `<div class="tree-wrap"><ul class="tree${dim}${o.mode === "pick" || o.mode === "count" ? " form" : ""}">${node(root)}</ul></div>`;
}
// 모바일: 1단계 아래는 접어 두고 눌러 펼침 (선택 · 강조된 가지는 펼침)
function foldTrees(scope) {
  scope.querySelectorAll(".tree li.has:not(.d0)").forEach(li => {
    if (!li.classList.contains("on") && !li.classList.contains("hot")) li.classList.add("shut");
    li.querySelector(":scope > .tnw > .tg")?.setAttribute("aria-expanded", String(!li.classList.contains("shut")));
  });
}
document.addEventListener("click", e => {
  const tg = e.target.closest(".tree .tg");
  if (!tg) return;
  const li = tg.closest("li");
  li.classList.toggle("shut");
  tg.setAttribute("aria-expanded", String(!li.classList.contains("shut")));
});

/* 과제 페이지 */
function mountTask(st, index) {
  const t = st.tasks[index];
  const si = STAGES.indexOf(st);
  const prev = st.tasks[index - 1], next = st.tasks[index + 1];
  $("view").innerHTML = `
    <header class="intro task-intro">
      <div>${backLink(`#/stage/${st.id}`, st.name)}
        <p class="eyebrow mono">${pad(si + 1)} · 과제 ${index + 1} / ${st.tasks.length}${t.card ? ` · 프롬프트 카드 ${esc(t.card)}` : ""}</p>
        <h1>${esc(t.title)}</h1>
      </div>
      <p class="lead">${esc(t.desc)}</p>
    </header>
    <nav class="tabs" id="task-tabs" aria-label="과제"></nav>
    <main class="task-page">
      <section class="sec"><h2 class="sec-h">핵심</h2>${pointsHtml(t.points)}</section>
      <section class="sec">
        <h2 class="sec-h">따라하기</h2>
        <ol class="follow">${t.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>
      </section>
      ${t.guide ? guideHtml(t.guide) : ""}
      ${promptsOf(t).length ? `<section class="sec">
        <h2 class="sec-h">프롬프트<span id="prompt-hint"></span></h2>
        ${promptsOf(t).map((p, i) => `${p.title ? `<h3 class="ptitle">${esc(p.title)}</h3>` : ""}<div class="prompt">
          <button class="btn ghost sm copy" type="button" data-act="copy">${icon("copy")}복사하기</button>
          <pre class="prompt-body" data-i="${i}"></pre>
        </div>`).join("")}
      </section>` : ""}
      ${t.files ? `<section class="sec">
        ${t.files === "image" ? `<h2 class="sec-h">이미지<span>캡처나 휴대폰 사진을 그대로 올리면 자동으로 줄여서 저장합니다</span></h2>` : `<h2 class="sec-h">연습 파일<span>만든 index.html 등을 올리면 대시보드에서 누구나 열어 볼 수 있습니다</span></h2>`}
        ${app.user ? `<div class="files" id="files"></div>
        <form class="upform" id="upform">
          ${t.files === "image"
            ? `<label class="upbox"><input type="file" name="up" multiple accept="image/*"><span><b>이미지 선택</b>JPG · PNG, 여러 장 한 번에 가능</span></label>`
            : `<label class="upbox"><input type="file" name="up" multiple accept=".html,.htm,.css,.js,.txt,.md,.json,text/html,text/css,text/javascript,text/plain"><span><b>파일 선택</b>HTML · CSS · JS · TXT, 파일당 700KB 이하</span></label>`}
          <p class="note mono" id="upnote" role="status"></p>
        </form>` : `<p class="muted">파일을 올리려면 로그인하세요.</p>`}
      </section>` : ""}
      <section class="sec result">
        <h2 class="sec-h">결과 저장<span>확인한 내용만 적으면 대시보드에 반영됩니다</span></h2>
        ${app.user ? `<form class="rform" id="rform" autocomplete="off">
          <p class="autonote wide" hidden>${icon("check")}앞 과제 결과로 미리 채웠습니다. 확인하고 고쳐서 저장하세요</p>
          ${t.fields.map(f => fieldHtml(f)).join("")}
          <div class="actions"><button class="btn" type="submit">저장하기</button><p class="note mono" id="rnote" role="status"></p></div>
        </form>` : `<div class="notice"><p>결과를 저장하려면 로그인하세요.</p><button class="btn" type="button" data-act="login">구글 계정으로 로그인</button></div>`}
      </section>
      <nav class="pager">
        ${prev ? `<a href="#/stage/${st.id}/${index}">${icon("left")}<span><span class="mono muted">이전</span>${esc(prev.title)}</span></a>` : `<a href="#/stage/${st.id}">${icon("left")}<span><span class="mono muted">과제 목록</span>${esc(st.name)}</span></a>`}
        ${next ? `<a class="nx" href="#/stage/${st.id}/${index + 2}"><span><span class="mono muted">다음</span>${esc(next.title)}</span>${icon("right")}</a>` : `<a class="nx" href="#/"><span><span class="mono muted">완료</span>대시보드</span>${icon("right")}</a>`}
      </nav>
    </main>`;
  foldTrees($("view"));
  $("upform")?.addEventListener("change", e => onUpload(e, st, t));
  $("files")?.addEventListener("click", e => { const b = e.target.closest("[data-del]"); if (b) onDeleteFile(b.dataset.del); });
  const f = $("rform");
  if (f) {
    f.addEventListener("change", e => { const k = e.target.dataset?.adfile; if (k) onAdFile(e.target, f, k); });
    f.addEventListener("input", e => { const m = String(e.target.name || "").match(/^(\w+)\.\d+\.(ch|campaign)$/); if (m && f.querySelector(`[data-utm-note="${m[1]}"]`)) updateUtm(f, m[1]); });
    f.addEventListener("click", e => { const b = e.target.closest("[data-utm-copy]"); if (b) copyText(f.querySelector(`[data-utm-out="${b.dataset.utmCopy}"]`).textContent, b); });
    f.addEventListener("input", () => { f.dataset.dirty = "1"; });
    f.addEventListener("submit", e => onResultSubmit(e, st, t));
  }
}
function paintTask(st, index) {
  const t = st.tasks[index];
  const data = me() || {};
  $("task-tabs").innerHTML = st.tasks.map((x, j) => `<a href="#/stage/${st.id}/${j + 1}" ${j === index ? 'aria-current="page"' : ""} class="${taskDone(data, st, x) ? "ok" : ""}"><span class="mono">${pad(j + 1)}</span>${esc(x.title)}${taskDone(data, st, x) ? icon("check") : ""}</a>`).join("");
  const hints = [];
  promptsOf(t).forEach((p, i) => {
    const out = fillPrompt(p, data);
    const pre = document.querySelector(`.prompt-body[data-i="${i}"]`);
    if (pre) pre.textContent = out.body;
    if (out.hint) hints.push(out.hint);
  });
  if ($("prompt-hint")) $("prompt-hint").textContent = hints.find(h => /비어/.test(h)) || hints[0] || "";
  if ($("files")) { $("files").innerHTML = filesHtml(app.user.uid, data, taskKey(st, t), true) || `<p class="empty-line mono">아직 올린 ${t.files === "image" ? "이미지가" : "파일이"} 없습니다</p>`; hydrateThumbs($("files")); }
  const f = $("rform");
  if (f && !f.dataset.dirty && !f.contains(document.activeElement)) fillForm(f, t, resultOf(data, st, t) || {});
}
const promptsOf = t => t.prompts || (t.prompt ? [t.prompt] : []);
// 프롬프트의 {{키}} 자리를 앞 과제 결과로 채움
function fillPrompt(p, data) {
  let body = p.body, hint = "";
  if (body.includes("{{business}}")) {
    const b = businessText(data);
    body = body.replace("{{business}}", b || p.fallback);
    hint = b ? "내 비즈니스 정리가 자동으로 들어갔습니다" : "1단계를 저장하면 [ ] 자리가 자동으로 채워집니다";
  }
  const strat = stageOf("strategy"), vibe = stageOf("vibecoding");
  const res = id => resultOf(data, strat, strat.tasks.find(x => x.id === id)) || {};
  const vres = id => resultOf(data, vibe, vibe.tasks.find(x => x.id === id)) || {};
  const biz = resultOf(data, stageOf("product"), stageOf("product").tasks[0]) || {};
  const fills = {
    summary: (() => { const m = res("summary"); return hasValue(m) ? `나는 ${m.target}에게 ${m.value}${josa(m.value || "", "을", "를")} ${m.channel}${josa(m.channel || "", "으로", "로")} 전달해 ${m.stage} 단계를 공략한다` : ""; })(),
    position: res("stp").position || "",
    target: (() => { const q = res("stp"); const i = parseInt(String(q.first || "").replace(/\D/g, ""), 10) - 1; return q.segs?.[i]?.name || ""; })(),
    home: (() => { const j = res("journey"); return j.home ? `${j.home}${j.homeWhy ? ` (${j.homeWhy})` : ""}` : ""; })(),
    pages: res("bench").pages || "",
    journey: (() => { const j = res("journey"); const rows = strat.tasks.find(x => x.id === "journey").fields[0].rows; return (j.rows || []).some(hasValue) ? rows.map((n, i) => { const v = j.rows[i] || {}; return `${n} : ${[v.act, v.ch, v.worry, v.give].map(x => x || "-").join(" / ")}`; }).join("\n") : ""; })(),
    rivals: (() => { const r = res("rivals"); const l = (r.list || []).filter(hasValue); return l.length ? l.map(c => `${c.name || "-"} / ${c.price || "-"} / 강점 ${c.plus || "-"} / 약점 ${c.minus || "-"}`).join("\n") + (r.diff ? `\n다르게 할 지점 : ${String(r.diff).replace(/\n/g, ", ")}` : "") : ""; })(),
    rivalnames: (() => { const n = (res("rivals").list || []).map(c => c?.name).filter(Boolean); return n.length ? n.join(" · ") : ""; })(),
    ctalink: safeUrl(vres("landing").ctaLink) || "",
    service: biz.q1 || "",
    color: vres("iterate").color || "",
    font: vres("iterate").font || "",
    gid: (() => { const ex = stageOf("execution"); const v = String(resultOf(data, ex, ex.tasks.find(x => x.id === "measure"))?.gid || "").trim(); return /^G-[A-Z0-9]+$/i.test(v) ? v.toUpperCase() : ""; })(),
    worry: (() => { const j = res("journey"), rows = j.rows || []; return rows[JOURNEY_ROWS.indexOf(j.home)]?.worry || rows.map(x => x?.worry).find(Boolean) || ""; })(),
    cta: (() => { const l = vres("landing"), u = siteBase(data); return [l.cta, u].filter(Boolean).join(" · "); })(),
    projectid: (() => { const m = String(vres("setup").url || "").match(/^https?:\/\/([a-z0-9-]+)\.(web\.app|firebaseapp\.com)/i); return m ? m[1] : ""; })()
  };
  const FILL = /\{\{(summary|position|target|home|pages|journey|rivals|rivalnames|ctalink|service|color|font|projectid|gid|worry|cta)\}\}/g;
  const blank = { ctalink: "[실제 링크]", target: "[1순위 타깃]", rivalnames: "[경쟁사 상호 3곳]", color: "[#색상코드]", font: "Pretendard", projectid: "[프로젝트 ID]", service: "[서비스 한 줄]", gid: "G-XXXXXXXXXX", worry: "[타겟의 고민]", cta: "[사이트 CTA]" };
  let missing = 0;
  const used = FILL.test(p.body);
  body = body.replace(FILL, (_, k) => fills[k] || (k === "font" || k === "projectid" || k === "gid" ? blank[k] : (missing++, blank[k] || "[2단계에서 작성]")));
  if (used) hint = missing ? `앞 과제 결과 중 ${missing}곳이 비어 있습니다. 해당 과제를 먼저 저장하거나 직접 채우세요` : "앞 과제 결과가 자동으로 들어갔습니다";
  if (p.body.includes("{{gid}}")) hint = fills.gid ? "저장한 측정 ID가 들어갔습니다" : "아래 결과 저장에 측정 ID를 저장하면 자동으로 들어갑니다";
  if (body.includes("{{urls}}")) {
    const r = res("bench");
    const urls = (r?.list || []).map(x => safeUrl(x?.url)).filter(Boolean);
    body = body.replace("{{urls}}", urls.length ? urls.join("\n") : p.fallback);
    hint = urls.length ? "저장한 주소가 들어갔습니다" : "아래에 주소를 저장하면 자동으로 채워집니다";
  }
  return { body, hint };
}
async function copyPrompt(btn) {
  const text = btn.closest(".prompt")?.querySelector("pre")?.textContent || "";
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch {}
    ta.remove();
  }
  const old = btn.innerHTML;
  btn.innerHTML = `${icon("check")}복사됨`;
  setTimeout(() => { btn.innerHTML = old; }, 1800);
}

// 메타 광고 미리보기 카드 (인스타그램 피드 모양)
const metaPick = r => (r?.copies || []).find(c => c && (c.copy || c.title)) || { copy: r?.copy || "", title: r?.title || "" };
function metaMockHtml(data, uid, r0) {
  const r = metaPick(r0);
  const st = stageOf("execution"), t = st.tasks.find(x => x.id === "meta");
  const base = siteBase(data), host = base ? base.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : "";
  const brand = host ? host.split(".")[0] : (data.name || "내 브랜드");
  const img = uid ? filesOf(data, taskKey(st, t)).find(([, f]) => isImg(f)) : null;
  return `<div class="mock">
    <div class="mhead"><i class="mav">${esc(brand.slice(0, 1).toUpperCase())}</i><div><b>${esc(brand)}</b><small>광고</small></div></div>
    ${r.copy ? `<p class="mcopy">${nl(r.copy)}</p>` : ""}
    <div class="mimg">${img ? `<img data-thumb="${esc(uid)}/${esc(img[0])}" alt="광고 이미지">` : `<span class="mono">이미지를 올리면 여기에 보입니다</span>`}</div>
    <div class="mfoot"><div><small>${esc(host || "내사이트.web.app")}</small><b>${esc(r.title || "제목")}</b></div><span class="mcta">더 알아보기</span></div>
  </div>`;
}
/* UTM 링크 : 채널 이름 규칙 (7주차 자료 기준) */
const UTM_CH = [["메타 광고 (인스타그램)", "instagram", "paid_social"], ["인스타 프로필 링크", "instagram", "social"], ["카톡방 공유", "kakao", "social"], ["네이버 블로그 글", "naver_blog", "referral"], ["이메일 · 뉴스레터", "newsletter", "email"]];
const utmSlug = v => String(v || "").trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 40);
function siteBase(data) {
  const v = stageOf("vibecoding");
  const get = id => resultOf(data, v, v.tasks.find(x => x.id === id)) || {};
  return safeUrl(get("deploy").url) || safeUrl(get("setup").url) || "";
}
function utmUrl(base, ch, campaign) {
  const c = UTM_CH.find(x => x[0] === ch) || UTM_CH[0];
  const b = base || "https://내사이트.web.app/";
  return `${b}${b.includes("?") ? "&" : "?"}utm_source=${c[1]}&utm_medium=${c[2]}&utm_campaign=${utmSlug(campaign) || "open_event"}`;
}
function updateUtm(form, k) {
  const el = name => form.elements.namedItem(name);
  const base = siteBase(me());
  const note = form.querySelector(`[data-utm-note="${k}"]`);
  form.querySelectorAll(`[data-utm-out^="${k}."]`).forEach(out => { const p = out.dataset.utmOut; out.textContent = utmUrl(base, el(`${p}.ch`)?.value, el(`${p}.campaign`)?.value); });
  if (note) { note.className = "note mono" + (base ? " ok" : ""); note.textContent = base ? "바이브코딩에서 저장한 내 사이트 주소가 들어갔습니다" : "바이브코딩 · 공개하기에 사이트 주소를 저장하면 자동으로 들어갑니다"; }
}
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); } catch {} ta.remove(); }
  const old = btn.innerHTML; btn.innerHTML = `${icon("check")}복사됨`; setTimeout(() => { btn.innerHTML = old; }, 1800);
}

/* 검색광고 보고서 (네이버 다차원 보고서 CSV) */
function guideHtml(g) {
  return `<section class="sec">
    <h2 class="sec-h">${esc(g.title)}</h2>
    <ol class="gsteps">${g.steps.map(([h, b], i) => `<li><span class="gnum mono">${i + 1}</span><div><b>${esc(h)}</b><p>${esc(b)}</p></div></li>`).join("")}</ol>
    ${g.cols ? `<div class="tbl-wrap"><table class="tbl gcols"><thead><tr><th>넣을 항목</th><th>쓰이는 곳</th><th></th></tr></thead><tbody>${g.cols.map(([a, b, c]) => `<tr><th>${esc(a)}</th><td>${esc(b)}</td><td><span class="pill${c === "필수" ? " paid" : ""}">${esc(c)}</span></td></tr>`).join("")}</tbody></table></div>` : ""}
    ${g.note ? `<p class="dnote gnote">${esc(g.note)}</p>` : ""}
  </section>`;
}
function parseCsv(text) {
  const rows = [];
  let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
function parseAdReport(text, fileName) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  const hi = rows.findIndex(r => r.includes("노출수") && r.includes("클릭수"));
  if (hi < 0) return { error: "노출수 · 클릭수 열을 찾지 못했습니다. 네이버 검색광고 보고서 CSV인지 확인하세요" };
  const h = rows[hi].map(x => x.trim());
  const col = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
  const C = { day: col("일별"), camp: col("캠페인"), ctype: col("캠페인유형"), kw: col("키워드"), dev: col("PC/모바일 매체"), imp: col("노출수"), clk: col("클릭수"), cost: col("총비용"), conv: col("총 전환수", "전환수"), sales: col("총 전환매출액(원)", "전환매출액(원)") };
  if (C.cost < 0) return { error: "총비용 열이 없습니다. 보고서에 총비용 항목을 넣고 다시 내려받으세요" };
  const num = v => { const n = Number(String(v ?? "").replace(/[,\s원%]/g, "")); return Number.isFinite(n) ? n : 0; };
  const zero = () => ({ imp: 0, clk: 0, cost: 0, conv: 0, sales: 0 });
  const add = (o, r) => { o.imp += num(r[C.imp]); o.clk += num(r[C.clk]); o.cost += num(r[C.cost]); if (C.conv >= 0) o.conv += num(r[C.conv]); if (C.sales >= 0) o.sales += num(r[C.sales]); return o; };
  const totals = zero(), days = new Map(), camps = new Map(), devs = new Map(), kws = new Map();
  let n = 0;
  for (const r of rows.slice(hi + 1)) {
    if (r.length < h.length - 2 || !String(r[C.imp] ?? "").trim()) continue;
    if (C.day >= 0 && /합계|총계/.test(r[C.day])) continue;
    n++;
    add(totals, r);
    const bump = (m, key, extra) => { if (!key || key === "-") return; if (!m.has(key)) m.set(key, { ...zero(), ...extra }); add(m.get(key), r); };
    if (C.day >= 0) bump(days, r[C.day].trim());
    if (C.camp >= 0) bump(camps, r[C.camp].trim(), { type: C.ctype >= 0 ? r[C.ctype].trim() : "" });
    if (C.dev >= 0) bump(devs, r[C.dev].trim());
    if (C.kw >= 0) bump(kws, r[C.kw].trim());
  }
  if (!n) return { error: "보고서에 성과 행이 없습니다. 기간을 확인하고 다시 내려받으세요" };
  const title = rows.slice(0, hi).flat().join(" ");
  const pm = title.match(/(\d{4}\.\s?\d{1,2}\.\s?\d{1,2}\.?)\s*~\s*(\d{4}\.\s?\d{1,2}\.\s?\d{1,2}\.?)/);
  const dk = [...days.keys()].sort();
  const period = pm ? `${pm[1]} ~ ${pm[2]}` : dk.length ? `${dk[0]} ~ ${dk[dk.length - 1]}` : "";
  const list = (m, k) => [...m.entries()].map(([name, v]) => ({ [k]: name, ...v }));
  return {
    file: String(fileName || "").slice(0, 80), period, rows: n,
    totals,
    days: list(days, "d").sort((a, b) => a.d.localeCompare(b.d)).slice(-92),
    camps: list(camps, "name").sort((a, b) => b.cost - a.cost || b.imp - a.imp).slice(0, 20),
    devs: list(devs, "name").sort((a, b) => b.imp - a.imp),
    kws: list(kws, "kw").sort((a, b) => b.clk - a.clk || b.imp - a.imp).slice(0, 15),
    kwN: kws.size
  };
}
async function onAdFile(input, form, k) {
  const file = input.files?.[0];
  const note = form.querySelector(`[data-adnote="${k}"]`), pv = form.querySelector(`[data-adpv="${k}"]`);
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { flash(note, false, "5MB 이하 파일만 올릴 수 있습니다. 기간을 줄여 다시 내려받으세요"); input.value = ""; return; }
  const buf = await file.arrayBuffer();
  let text = new TextDecoder("utf-8").decode(buf);
  if (!text.includes("노출수")) { try { text = new TextDecoder("euc-kr").decode(buf); } catch {} }
  const r = parseAdReport(text, file.name);
  input.value = "";
  if (r.error) { flash(note, false, r.error); return; }
  form.elements.namedItem(k).value = JSON.stringify(r);
  form.dataset.dirty = "1";
  pv.innerHTML = adReportHtml(r);
  flash(note, true, `${r.rows}행을 읽었습니다. 아래 저장하기를 눌러야 대시보드에 반영됩니다`);
}
const won = v => `${Math.round(v).toLocaleString("ko-KR")}원`;
const cnt = v => Math.round(v).toLocaleString("ko-KR");
const pct = (a, b) => (b ? (a / b * 100).toFixed(2) + "%" : "-");
function adReportHtml(a) {
  const t = a.totals || {};
  const tiles = [["노출수", cnt(t.imp)], ["클릭수", cnt(t.clk)], ["클릭률", pct(t.clk, t.imp)], ["평균 클릭비용", t.clk ? won(t.cost / t.clk) : "-"], ["총비용", won(t.cost)], ["전환수", t.conv ? `${cnt(t.conv)} · ${pct(t.conv, t.clk)}` : "0"]];
  const days = a.days || [], maxImp = Math.max(1, ...days.map(d => d.imp)), maxClk = Math.max(1, ...days.map(d => d.clk));
  const devs = (a.devs || []).filter(d => d.imp), devSum = devs.reduce((s, d) => s + d.imp, 0) || 1, devClk = devs.reduce((s, d) => s + d.clk, 0) || 1;
  const row = (name, v, extra = "") => `<tr><th>${esc(name)}${extra}</th><td>${cnt(v.imp)}</td><td>${cnt(v.clk)}</td><td>${pct(v.clk, v.imp)}</td><td>${v.clk ? won(v.cost / v.clk) : "-"}</td><td>${won(v.cost)}</td></tr>`;
  const head = first => `<thead><tr><th>${first}</th><th>노출</th><th>클릭</th><th>클릭률</th><th>평균 CPC</th><th>비용</th></tr></thead>`;
  return `<div class="adrep">
    <p class="adper mono">${esc(a.period || "")}${a.period ? " · " : ""}네이버 검색광고</p>
    <div class="adk">${tiles.map(([k, v]) => `<div><span class="mono">${k}</span><b>${v}</b></div>`).join("")}</div>
    ${days.length > 1 ? `<div class="adsub"><h4>일별 추이</h4><div class="addays">${days.map(d => `<div class="dd" title="${esc(d.d)} 노출 ${cnt(d.imp)} · 클릭 ${cnt(d.clk)} · ${won(d.cost)}"><span class="bars"><i class="bi" style="height:${(d.imp / maxImp * 100).toFixed(1)}%"></i><i class="bc" style="height:${(d.clk / maxClk * 100).toFixed(1)}%"></i></span><small class="mono">${esc(d.d.replace(/^\d{4}\.\s?/, "").replace(/\.$/, ""))}</small><em class="mono">${cnt(d.clk)}</em></div>`).join("")}</div><p class="adleg mono"><span class="li"></span>노출 <span class="lc"></span>클릭 (막대 아래 숫자)</p></div>` : ""}
    ${devs.length ? `<div class="adsub"><h4>기기별 비중</h4>${devs.map(d => `<div class="addev"><span>${esc(d.name)}</span><span class="track"><span style="width:${(d.imp / devSum * 100).toFixed(1)}%"></span></span><span class="mono">노출 ${Math.round(d.imp / devSum * 100)}% · 클릭 ${Math.round(d.clk / devClk * 100)}%</span></div>`).join("")}</div>` : ""}
    ${(a.camps || []).length ? `<div class="adsub"><h4>캠페인별</h4><div class="tbl-wrap"><table class="tbl adtbl">${head("캠페인")}<tbody>${a.camps.map(c => row(c.name, c, c.type ? ` <small class="muted">${esc(c.type)}</small>` : "")).join("")}</tbody></table></div></div>` : ""}
    ${(a.kws || []).length ? `<div class="adsub"><h4>키워드 상위 ${a.kws.length}개<small class="muted"> / 전체 ${cnt(a.kwN || a.kws.length)}개, 클릭순</small></h4><div class="tbl-wrap"><table class="tbl adtbl">${head("키워드")}<tbody>${a.kws.map(k => row(k.kw, k)).join("")}</tbody></table></div></div>` : ""}
  </div>`;
}

/* 결과 입력 폼 */
function inputHtml(f, name) {
  const ph = f.ph ? ` placeholder="${esc(f.ph)}"` : "";
  if (f.type === "textarea") return `<textarea name="${name}" rows="4"${ph} maxlength="1500"></textarea>`;
  if (f.type === "select") return `<select name="${name}"><option value="">선택</option>${f.options.map(o => `<option>${esc(o)}</option>`).join("")}</select>`;
  if (f.type === "number") return `<input name="${name}" type="number" inputmode="decimal" step="0.5" min="${f.min}" max="${f.max}"${ph}>`;
  if (f.type === "count") return `<input name="${name}" type="text" inputmode="decimal" maxlength="20"${ph}>`;
  if (f.type === "url") return `<input name="${name}" type="text" inputmode="url" maxlength="500"${ph}>`;
  return `<input name="${name}" type="text" maxlength="300"${ph}>`;
}
function fieldHtml(f) {
  if (f.type === "checks") {
    return `<fieldset class="fchecks"><legend class="mono">${esc(f.label)}</legend><div class="chkl">${f.options.map(o => `<label class="chk"><input type="checkbox" name="${f.k}" value="${esc(o)}"><span>${esc(o)}</span></label>`).join("")}</div></fieldset>`;
  }
  if (f.type === "utm") {
    const n = f.count || 1;
    return `<fieldset class="futm wide"><legend class="mono">${esc(f.label)}</legend>
      ${Array.from({ length: n }, (_, i) => `<div class="utm-item">
        <div class="utm-row">
          <label class="field"><span class="mono">${n > 1 ? `링크 ${i + 1} · ` : ""}채널</span><select name="${f.k}.${i}.ch">${UTM_CH.map(([l]) => `<option>${esc(l)}</option>`).join("")}</select></label>
          <label class="field"><span class="mono">캠페인 이름 (영어 소문자, _ 사용)</span><input name="${f.k}.${i}.campaign" type="text" maxlength="40" placeholder="open_event"></label>
        </div>
        <div class="utm-out"><code data-utm-out="${f.k}.${i}"></code><button class="btn ghost sm" type="button" data-utm-copy="${f.k}.${i}">${icon("copy")}복사</button></div>
      </div>`).join("")}
      <p class="note mono" data-utm-note="${f.k}"></p>
    </fieldset>`;
  }
  if (f.type === "adreport") {
    return `<fieldset class="fad wide"><legend class="mono">${esc(f.label)}</legend>
      <label class="upbox"><input type="file" data-adfile="${f.k}" accept=".csv,text/csv"><span><b>보고서 파일 선택</b>네이버 검색광고 다차원 보고서 CSV</span></label>
      <input type="hidden" name="${f.k}">
      <p class="note mono" data-adnote="${f.k}" role="status"></p>
      <div class="adpv" data-adpv="${f.k}"></div>
    </fieldset>`;
  }
  if (f.type === "tree-pick" || f.type === "tree-count") {
    return `<fieldset class="ftree"><legend class="mono">${esc(f.label)}</legend>${treeHtml(TREES[f.tree], { mode: f.type === "tree-pick" ? "pick" : "count", k: f.k })}</fieldset>`;
  }
  if (f.type === "grid") {
    return `<fieldset class="fgrid"><legend class="mono">${esc(f.label)}</legend>
      <div class="gtable" style="--cols:${f.cols.length}">
        <div class="ghead"><span></span>${f.cols.map(c => `<span class="mono">${esc(c.label)}</span>`).join("")}</div>
        ${f.rows.map((row, i) => `<div class="grow"><span class="grow-h">${esc(row)}</span>${f.cols.map(c => `<label><span class="mono">${esc(c.label)}</span><textarea name="${f.k}.${i}.${c.k}" rows="2" maxlength="300"></textarea></label>`).join("")}</div>`).join("")}
      </div></fieldset>`;
  }
  if (f.type === "group") {
    return `<fieldset class="fgroup"><legend class="mono">${esc(f.label)}</legend>
      <div class="gcards n${f.count}">${Array.from({ length: f.count }, (_, i) => `<div class="gcard"><span class="gtitle mono">${esc(f.names?.[i] || `${f.label} ${i + 1}`)}</span>${f.fields.map(x => `<label class="field"><span class="mono">${esc(x.label)}</span>${inputHtml(x, `${f.k}.${i}.${x.k}`)}</label>`).join("")}</div>`).join("")}</div>
    </fieldset>`;
  }
  return `<label class="field ${f.type === "textarea" ? "wide" : ""}"><span class="mono">${esc(f.label)}</span>${inputHtml(f, f.k)}</label>`;
}
function collectForm(form, t) {
  const el = name => form.elements.namedItem(name);
  const val = (name, type) => {
    const v = (el(name)?.value ?? "").trim();
    if (type === "number") return v === "" ? "" : Math.max(-5, Math.min(5, Number(v)));
    // 숫자 칸 : 쉼표, %, 9.2천 · 1.5만 같은 GA4 표기도 받음
    if (type === "count") { const m = v.replace(/[,%\s]/g, "").match(/^(\d+(?:\.\d+)?)(천|만)?$/); return m ? Math.round(Number(m[1]) * (m[2] === "천" ? 1000 : m[2] === "만" ? 10000 : 1) * 100) / 100 : ""; }
    return v;
  };
  const out = {};
  for (const f of t.fields) {
    if (f.type === "checks") out[f.k] = [...form.querySelectorAll(`input[name="${f.k}"]:checked`)].map(x => x.value);
    else if (f.type === "tree-pick") out[f.k] = [...form.querySelectorAll(`input[name="${f.k}"]:checked`)].map(x => x.value);
    else if (f.type === "utm") out[f.k] = Array.from({ length: f.count || 1 }, (_, i) => { const ch = val(`${f.k}.${i}.ch`), campaign = utmSlug(val(`${f.k}.${i}.campaign`)); return { ch, campaign, url: utmUrl(siteBase(me()), ch, campaign) }; });
    else if (f.type === "adreport") { try { out[f.k] = JSON.parse(el(f.k)?.value || "null"); } catch { out[f.k] = null; } }
    else if (f.type === "tree-count") { out[f.k] = {}; walk(TREES[f.tree], n => { if (!isCount(n)) return; const v = val(`${f.k}.${n.id}`); out[f.k][n.id] = v === "" ? "" : Math.max(0, Math.round(Number(v)) || 0); }); }
    else if (f.type === "grid") out[f.k] = f.rows.map((_, i) => Object.fromEntries(f.cols.map(c => [c.k, val(`${f.k}.${i}.${c.k}`)])));
    else if (f.type === "group") out[f.k] = Array.from({ length: f.count }, (_, i) => Object.fromEntries(f.fields.map(x => [x.k, val(`${f.k}.${i}.${x.k}`, x.type)])));
    else out[f.k] = val(f.k, f.type);
  }
  return out;
}
function fillForm(form, t, r) {
  const set = (name, v) => { const e = form.elements.namedItem(name); if (e) e.value = v ?? ""; };
  const st = STAGES.find(x => x.tasks.includes(t));
  const auto = derive(st, t);
  const note = form.querySelector(".autonote");
  if (note) note.hidden = !(auto && !hasValue(r) && hasValue(auto));
  for (const f of t.fields) {
    if (f.type === "checks") { const on = new Set(r[f.k] || []); form.querySelectorAll(`input[name="${f.k}"]`).forEach(x => { x.checked = on.has(x.value); }); }
    else if (f.type === "tree-pick") { const ids = new Set(r[f.k] || []); form.querySelectorAll(`input[name="${f.k}"]`).forEach(x => { x.checked = ids.has(x.value); }); }
    else if (f.type === "utm") { for (let i = 0; i < (f.count || 1); i++) { set(`${f.k}.${i}.ch`, r[f.k]?.[i]?.ch || UTM_CH[i % UTM_CH.length][0]); set(`${f.k}.${i}.campaign`, r[f.k]?.[i]?.campaign || ""); } updateUtm(form, f.k); }
    else if (f.type === "adreport") { set(f.k, r[f.k] ? JSON.stringify(r[f.k]) : ""); const pv = form.querySelector(`[data-adpv="${f.k}"]`); if (pv) pv.innerHTML = r[f.k] ? adReportHtml(r[f.k]) : ""; }
    else if (f.type === "tree-count") walk(TREES[f.tree], n => { if (isCount(n)) set(`${f.k}.${n.id}`, r[f.k]?.[n.id] ?? auto?.[f.k]?.[n.id]); });
    else if (f.type === "grid") f.rows.forEach((_, i) => f.cols.forEach(c => set(`${f.k}.${i}.${c.k}`, r[f.k]?.[i]?.[c.k] ?? auto?.[f.k]?.[i]?.[c.k])));
    else if (f.type === "group") Array.from({ length: f.count }).forEach((_, i) => f.fields.forEach(x => set(`${f.k}.${i}.${x.k}`, r[f.k]?.[i]?.[x.k] ?? auto?.[f.k]?.[i]?.[x.k] ?? (x.k === "name" && f.names ? (i === 0 ? (me()?.name || "나") : defaultRival(i)) : ""))));
    else set(f.k, r[f.k] ?? auto?.[f.k]);
  }
}
/* 앞 과제 결과 자동 반영
   과제를 아직 저장하지 않았으면 입력칸을 앞 과제 결과로 미리 채운다. 저장한 값은 덮어쓰지 않는다.
   새 과제를 추가할 때는 DERIVE에 "단계_과제" 키로 규칙을 추가한다. 반환값은 저장 형식과 같은 객체. */
const firstLine = v => String(v || "").split("\n").map(x => x.trim()).find(Boolean) || "";
const linesOf = v => String(v || "").split("\n").map(x => x.trim()).filter(Boolean);
function ctx() {
  const data = me() || {};
  const get = key => { const [sid, tid] = key.split("_"); const st = stageOf(sid); return resultOf(data, st, st?.tasks.find(x => x.id === tid)) || {}; };
  const stp = get("strategy_stp");
  const ti = parseInt(String(stp.first || "").replace(/\D/g, ""), 10) - 1;
  return { get, biz: get("product_business"), target: stp.segs?.[ti]?.name || "" };
}
const DERIVE = {
  strategy_c3pest: ({ biz }) => ({ customer: biz.q2 || "", company: [biz.q1, biz.q7].filter(Boolean).join("\n") }),
  strategy_swot: ({ get, biz }) => { const c = get("strategy_c3pest"); return { s: c.company || biz.q7 || "", w: biz.q6 || "", o: c.pest || "", t: c.competitor || "" }; },
  strategy_journey: ({ biz }) => ({ rows: [{ ch: biz.q3 || "" }] }),
  strategy_rivals: ({ get, biz }) => ({ list: linesOf(get("strategy_c3pest").competitor).slice(0, 3).map(l => ({ name: l.split(/[:(]/)[0].trim() })), diff: biz.q7 || "" }),
  strategy_stp: ({ biz }) => ({ position: biz.q7 || "" }),
  strategy_summary: ({ get, biz, target }) => {
    const j = get("strategy_journey"), rows = j.rows || [];
    const ch = rows[JOURNEY_ROWS.indexOf(j.home)]?.ch || biz.q3 || "";
    return { target, value: firstLine(get("strategy_rivals").diff) || get("strategy_stp").position || "", channel: String(ch).split(/[,/]/)[0].trim(), stage: j.home || "" };
  },
  vibecoding_landing: () => landingDefaults(),
  vibecoding_deploy: ({ get }) => ({ url: get("vibecoding_setup").url || get("vibecoding_iterate").preview || "" }),
  analysis_direct: ({ get }) => {
    const g = get("analysis_ga4");
    if (g.imp !== "" && g.imp != null && g.clk !== "" && g.clk != null) return { counts: { n: g.imp, n_0: g.clk, n_1: Math.max(0, g.imp - g.clk) }, period: g.period || "" };
    const ad = get("execution_report").ad, t = ad?.totals;
    return t ? { counts: { n: t.imp, n_0: t.clk, n_1: Math.max(0, t.imp - t.clk) }, period: ad.period || "" } : {};
  },
  execution_meta: ({ get }) => {
    const links = get("execution_measure").utm, list = Array.isArray(links) ? links : links ? [links] : [];
    const meta = list.find(x => x?.ch === UTM_CH[0][0] && safeUrl(x.url));
    return { bench: [{ src: "메타 광고 라이브러리" }, { src: "인스타그램" }, { src: "인스타그램" }], goal: "트래픽", landing: meta?.url || utmUrl(siteBase(me()), UTM_CH[0][0], list[0]?.campaign) };
  },
  execution_channels: ({ get }) => { const m = get("strategy_summary"); return { why: m.channel ? `전략 한 문장의 채널 ${m.channel} · ${m.stage || ""} 단계 공략`.trim() : "" }; }
};
function derive(st, t) {
  const fn = st && DERIVE[taskKey(st, t)];
  if (!fn) return null;
  try { return fn(ctx()); } catch { return null; }
}
function landingDefaults() {
  const data = me() || {};
  const st = stageOf("strategy");
  const res = id => resultOf(data, st, st.tasks.find(x => x.id === id)) || {};
  const first = firstLine;
  const jr = res("journey"), rows = jr.rows || [];
  const worry = name => rows[JOURNEY_ROWS.indexOf(name)]?.worry || "";
  const findWorry = (re, fb) => rows.map(x => x?.worry).find(w => w && re.test(w)) || worry(fb);
  const stp = res("stp"), c3 = res("c3pest"), rv = res("rivals"), bench = res("bench"), plan = res("plan");
  const biz = resultOf(data, stageOf("product"), stageOf("product").tasks[0]) || {};
  const ti = parseInt(String(stp.first || "").replace(/\D/g, ""), 10) - 1;
  const target = stp.segs?.[ti]?.name || "";
  const trust = (bench.list || []).map(x => x?.trust).filter(Boolean).join(", ");
  const hasPlan = hasValue(plan);
  const sec = (name, w, basis) => ({ sec: name, worry: w, basis });
  return {
    stage: jr.home || "",
    hero: stp.position || "",
    sub: target ? `${target}${josa(target, "을", "를")} 위한 ${first(biz.q1)}`.trim() : "",
    plan: [
      sec("첫 화면", worry(jr.home || "인지") || worry("인지"), stp.position ? `STP 포지셔닝 : ${stp.position}` : ""),
      sec("문제 공감", worry("인지"), c3.customer ? `3C Customer : ${first(c3.customer)}` : ""),
      sec("서비스", worry("경험"), biz.q1 ? `비즈니스 정리 ① : ${biz.q1}` : ""),
      sec("차별점", worry("비교탐색"), rv.diff ? `경쟁사 비교 : ${first(rv.diff)}` : ""),
      sec("신뢰", findWorry(/믿|신뢰|진짜|후기|실제/, "인지"), trust ? `벤치마킹 신뢰 요소 : ${trust}` : ""),
      sec("이용 방법 · 가격", findWorry(/가격|비싸|비용|얼마|요금|부스비/, "구매"), hasPlan ? "4P Price · 4C Cost" : ""),
      sec("FAQ", rows.map(x => x?.worry).filter(Boolean).slice(0, 3).join(" / "), rows.some(x => x?.worry) ? "고객여정 표의 불안" : ""),
      sec("CTA · 연락처", worry("구매"), hasPlan ? "4C Convenience" : "")
    ]
  };
}
function defaultRival(i) {
  const st = stageOf("strategy");
  const r = resultOf(me(), st, st.tasks.find(x => x.id === "rivals"));
  return r?.list?.[i - 1]?.name || "";
}
function urlFieldsInvalid(form, t) {
  const names = [];
  for (const f of t.fields) {
    if (f.type === "url") names.push(f.k);
    if (f.type === "group") f.fields.filter(x => x.type === "url").forEach(x => { for (let i = 0; i < f.count; i++) names.push(`${f.k}.${i}.${x.k}`); });
  }
  return names.find(n => { const v = form.elements.namedItem(n)?.value.trim(); return v && !safeUrl(v); });
}
async function withBusy(form, fn) {
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  try { await fn(); } finally { btn.disabled = false; }
}
function onResultSubmit(e, st, t) {
  e.preventDefault();
  const f = e.target;
  const note = $("rnote");
  if (!me()?.name) { flash(note, false, `먼저 <a href="#/profile">내정보</a>에서 이름을 저장하세요`); return; }
  const bad = urlFieldsInvalid(f, t);
  if (bad) { flash(note, false, "링크 주소를 확인하세요"); f.elements.namedItem(bad).focus(); return; }
  const data = collectForm(f, t);
  for (const fl of t.fields) {
    if (fl.type === "url") data[fl.k] = safeUrl(data[fl.k]);
    if (fl.type === "group") fl.fields.filter(x => x.type === "url").forEach(x => data[fl.k].forEach(g => { g[x.k] = safeUrl(g[x.k]); }));
  }
  withBusy(f, async () => {
    try {
      await saveMine({ results: { [taskKey(st, t)]: data } });
      delete f.dataset.dirty;
      flash(note, true, `저장되었습니다 · <a href="#/">대시보드에서 보기</a>`);
    } catch (err) {
      flash(note, false, err?.code === "permission-denied" ? "저장 권한이 없습니다. 교수자에게 문의하세요" : "저장하지 못했습니다");
    }
  });
}

/* 내정보 */
/* 기말레포트 제출 : 전체 결과물을 PDF로 받고 제출 시각을 남김 */
function mountFinal() {
  $("view").innerHTML = `
    <header class="class-head"><div><h1>기말레포트 제출</h1><p class="mono muted">다섯 단계 결과물 전체를 PDF 한 파일로 받아 제출합니다</p></div></header>
    <main class="final-page">
      <section class="sec"><h2 class="sec-h">제출 준비</h2><div id="final-check"></div></section>
      <section class="sec final-go">
        <h2 class="sec-h">PDF 받기</h2>
        <ol class="final-how">
          <li>아래 버튼을 누르면 인쇄 창이 열립니다. PC의 크롬에서 하는 것을 권합니다</li>
          <li>대상(프린터)을 <b>PDF로 저장</b>으로 고르고 저장합니다</li>
          <li>저장한 PDF 파일을 안내받은 곳에 제출합니다</li>
        </ol>
        <div class="final-act"><button class="btn" type="button" id="final-print">${icon("print")}기말레포트 PDF 받기</button><p class="note mono" id="final-note" role="status"></p></div>
      </section>
    </main>`;
  $("final-print").addEventListener("click", onFinalPrint);
}
function paintFinal() {
  const el = $("final-check");
  if (!el) return;
  const data = me() || {};
  if (!app.loaded) { el.innerHTML = `<p class="empty mono">불러오는 중</p>`; return; }
  const total = allTasks().length, done = doneCount(data);
  const prof = [["이름", data.name], ["학과", data.dept], ["학번", data.sid]];
  const profOk = prof.every(([, v]) => v);
  const at = tsMs(data.final?.at);
  el.innerHTML = `
    <div class="fchk ${profOk ? "ok" : ""}"><span class="fbox">${profOk ? icon("check") : ""}</span><div><b>내정보</b><span>${prof.map(([k, v]) => `${k} ${v ? esc(v) : "<em>비어 있음</em>"}`).join(" · ")}${data.school ? ` · ${esc(data.school)}` : ""}</span></div>${profOk ? "" : `<a class="more mono" href="#/profile">입력하기 ${icon("right")}</a>`}</div>
    ${STAGES.map((st, i) => {
      const p = stageProgress(data, st), left = st.tasks.filter(t => !taskDone(data, st, t) && !hasFiles(data, st, t));
      const ok = !left.length;
      return `<div class="fchk ${ok ? "ok" : ""}"><span class="fbox">${ok ? icon("check") : ""}</span><div><b><span class="mono">${pad(i + 1)}</span> ${esc(st.name)}</b>${bar(p.done, p.total)}${ok ? "" : `<span class="fleft">${left.map(t => `<a href="#/stage/${st.id}/${st.tasks.indexOf(t) + 1}">${esc(t.title)}</a>`).join("")}</span>`}</div><span class="mono fcount">${p.done} / ${p.total}</span></div>`;
    }).join("")}
    <p class="fsum mono">${done === total ? "모든 과제를 마쳤습니다" : `과제 ${total - done}개가 남았습니다. 남은 과제는 빈칸으로 출력됩니다`}${at ? ` · 마지막 제출 ${noteStamp(at)} (${data.final.done} / ${data.final.total})` : ""}</p>`;
}
async function onFinalPrint() {
  const data = me() || {}, note = $("final-note");
  if (!data.name) { flash(note, false, `먼저 <a href="#/profile">내정보</a>에서 이름을 저장하세요`); return; }
  const btn = $("final-print"); btn.disabled = true;
  flash(note, true, "준비 중입니다. 이미지가 많으면 몇 초 걸립니다");
  let saved = true;
  try { await saveMine({ final: { at: app.fb.fsMod.serverTimestamp(), done: doneCount(data), total: allTasks().length } }); }
  catch { saved = false; }
  try { await printDash(app.user.uid, "final"); } finally { btn.disabled = false; }
  flash(note, saved, saved ? "제출 기록을 남겼습니다. 저장한 PDF 파일을 제출하세요" : "제출 기록은 남기지 못했습니다. 저장한 PDF 파일은 그대로 제출하면 됩니다");
}

/* 수업노트 */
const sortedNotes = () => [...app.notes.entries()].sort((a, b) => String(b[1].date || "").localeCompare(String(a[1].date || "")) || (tsMs(b[1].updatedAt) - tsMs(a[1].updatedAt)));
const tsMs = t => (t?.toMillis ? t.toMillis() : 0);
const noteDate = d => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${+m[2]}월 ${+m[3]}일` : ""; };
function sinceText(t) {
  const ms = tsMs(t);
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "방금 수정";
  if (s < 3600) return `${Math.floor(s / 60)}분 전 수정`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad(d.getHours())}:${pad(d.getMinutes())} 수정`;
}
// 링크는 누를 수 있게, # 제목, - 목록, ``` 코드 블록(복사 버튼) 지원
function linkify(t) {
  return esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,)\]'"]/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
}
function noteBodyHtml(body) {
  const out = [], lines = String(body || "").split("\n");
  let list = null, code = null, para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(linkify).join("<br>")}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<ul>${list.map(l => `<li>${linkify(l)}</li>`).join("")}</ul>`); list = null; } };
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line.trim())) { out.push(`<div class="prompt"><button class="btn ghost sm copy" type="button" data-act="copy">${icon("copy")}복사하기</button><pre>${esc(code.join("\n"))}</pre></div>`); code = null; }
      else code.push(line);
      continue;
    }
    if (/^```/.test(line.trim())) { flushPara(); flushList(); code = []; continue; }
    const h = line.match(/^#{1,3}\s+(.+)/), li = line.match(/^\s*[-*•]\s+(.+)/);
    if (h) { flushPara(); flushList(); out.push(`<h3>${linkify(h[1])}</h3>`); }
    else if (li) { flushPara(); (list ||= []).push(li[1]); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line); }
  }
  if (code) out.push(`<div class="prompt"><button class="btn ghost sm copy" type="button" data-act="copy">${icon("copy")}복사하기</button><pre>${esc(code.join("\n"))}</pre></div>`);
  flushPara(); flushList();
  return out.join("");
}
let noteTick = null;
function mountNote(id) {
  clearInterval(noteTick);
  $("view").innerHTML = `
    <header class="class-head">
      <div><h1>수업노트</h1><p class="mono muted">수업 중 기록이 실시간으로 올라옵니다. 새로고침하지 않아도 됩니다</p></div>
      ${isAdmin() ? `<button class="btn" type="button" id="note-new">${icon("plus")}새 노트</button>` : ""}
    </header>
    <main class="note-page">
      <nav class="note-list" id="note-list" aria-label="노트 목록"></nav>
      <article class="note-doc" id="note-doc"></article>
    </main>`;
  $("note-new")?.addEventListener("click", newNote);
  $("note-list").addEventListener("click", e => { const b = e.target.closest("[data-delnote]"); if (b) deleteNote(b.dataset.delnote); });
  noteTick = setInterval(() => { if (!mounted.startsWith("note:")) { clearInterval(noteTick); return; } const w = $("note-when"), n = app.notes.get(w?.dataset.id); if (w && n) w.textContent = sinceText(n.updatedAt); }, 20000);
}
function paintNote(id, err = "") {
  const list = $("note-list"), docEl = $("note-doc");
  if (!list || !docEl) return;
  const notes = sortedNotes();
  const cur = id && app.notes.has(id) ? id : notes[0]?.[0] || "";
  list.innerHTML = notes.map(([nid, n]) => `<div class="ni"><a href="#/note/${encodeURIComponent(nid)}" ${nid === cur ? 'aria-current="page"' : ""}><span class="mono">${esc(noteDate(n.date))}</span><b>${esc(n.title || "제목 없음")}</b></a>${isAdmin() ? `<button class="ni-del" type="button" data-delnote="${esc(nid)}" title="이 노트 삭제" aria-label="${esc(n.title || "제목 없음")} 삭제"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ""}</div>`).join("");
  list.hidden = notes.length < 2 && !isAdmin();
  if (err || !app.notesLoaded || !cur) {
    docEl.dataset.id = "";
    docEl.innerHTML = `<p class="empty mono">${esc(err || (!app.notesLoaded ? "불러오는 중" : isAdmin() ? "새 노트를 만들어 기록을 시작하세요" : "아직 올라온 노트가 없습니다"))}</p>`;
    return;
  }
  const n = app.notes.get(cur);
  if (isAdmin()) return paintNoteEditor(cur, n);
  const nearEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 120;
  const html = `<header class="note-meta"><span class="mono">${esc(noteDate(n.date))}</span><span class="when mono" id="note-when" data-id="${esc(cur)}">${esc(sinceText(n.updatedAt))}</span></header>
    <h2>${esc(n.title || "제목 없음")}</h2>
    <div class="note-body">${noteBodyHtml(n.body) || `<p class="muted">아직 내용이 없습니다</p>`}</div>`;
  if (docEl.dataset.id === cur && docEl._html === html) return;
  const grew = docEl.dataset.id === cur;
  docEl.dataset.id = cur; docEl._html = html; docEl.innerHTML = html;
  if (grew && nearEnd) window.scrollTo({ top: document.documentElement.scrollHeight });
}
function paintNoteEditor(cur, n) {
  const docEl = $("note-doc");
  const f = docEl.querySelector("form");
  if (!f || docEl.dataset.id !== cur) {
    docEl.dataset.id = cur; docEl._html = "";
    docEl.innerHTML = `<form class="note-edit" id="note-form" autocomplete="off">
      <div class="note-row">
        <label class="field"><span class="mono">날짜</span><input type="date" name="date"></label>
        <label class="field"><span class="mono">제목</span><input name="title" maxlength="100" placeholder="예: 5주차 바이브코딩"></label>
        <button class="btn ghost sm note-del" type="button" id="note-del">이 노트 삭제</button>
      </div>
      <label class="field"><span class="mono">내용</span><textarea name="body" placeholder="쓰는 대로 학생 화면에 바로 보입니다&#10;# 제목&#10;- 목록&#10;\`\`\` 사이에 넣은 글은 복사 버튼이 붙습니다"></textarea></label>
      <div class="note-actions"><p class="note mono" id="note-save" role="status"></p></div>
      <section class="note-preview"><h3 class="mono">학생에게 보이는 모습</h3><div class="note-body" id="note-pv"></div></section>
    </form>`;
    const fm = $("note-form");
    fm._v = 0;
    fm.addEventListener("input", () => { fm.dataset.dirty = "1"; fm._v++; $("note-pv").innerHTML = noteBodyHtml(fm.elements.body.value); autoGrow(fm.elements.body); clearTimeout($("note-save")._t); $("note-save").textContent = "저장 중"; $("note-save").className = "note mono"; clearTimeout(fm._timer); fm._timer = setTimeout(() => saveNote(cur, fm), 600); });
    fm.addEventListener("submit", e => e.preventDefault());
    $("note-del").addEventListener("click", () => deleteNote(cur));
  }
  const fm = $("note-form");
  if (fm.dataset.dirty) return;
  fm.elements.date.value = n.date || "";
  fm.elements.title.value = n.title || "";
  fm.elements.body.value = n.body || "";
  $("note-pv").innerHTML = noteBodyHtml(n.body);
  autoGrow(fm.elements.body);
  const w = sinceText(n.updatedAt);
  if (w) { $("note-save").textContent = w.replace("수정", "저장됨"); $("note-save").className = "note mono ok"; }
}
function autoGrow(ta) { ta.style.height = "auto"; ta.style.height = Math.max(320, ta.scrollHeight + 2) + "px"; }
async function saveNote(id, fm) {
  const v = fm._v, { db, fsMod } = app.fb;
  const data = { date: fm.elements.date.value || today(), title: fm.elements.title.value.trim().slice(0, 100), body: fm.elements.body.value.slice(0, 200000), updatedAt: fsMod.serverTimestamp() };
  try {
    await fsMod.setDoc(fsMod.doc(db, "notes", id), data);
    if (fm.isConnected && fm._v === v) { delete fm.dataset.dirty; const d = new Date(); flash(fm.querySelector("#note-save"), true, `저장됨 ${pad(d.getHours())}:${pad(d.getMinutes())}`); }
  } catch (e) {
    if (fm.isConnected) flash(fm.querySelector("#note-save"), false, e.code === "permission-denied" ? "저장 권한이 없습니다. Firestore 규칙을 게시했는지 확인하세요" : "저장하지 못했습니다. 인터넷 연결을 확인하세요");
  }
}
async function newNote() {
  const { db, fsMod } = app.fb;
  const ref = fsMod.doc(fsMod.collection(db, "notes"));
  const d = new Date();
  try {
    await fsMod.setDoc(ref, { date: today(), title: `${d.getMonth() + 1}월 ${d.getDate()}일 수업`, body: "", updatedAt: fsMod.serverTimestamp() });
    location.hash = `#/note/${encodeURIComponent(ref.id)}`;
  } catch (e) {
    alert(e.code === "permission-denied" ? "노트를 만들 권한이 없습니다. Firestore 규칙을 게시했는지 확인하세요." : "노트를 만들지 못했습니다.");
  }
}
async function deleteNote(id) {
  const n = app.notes.get(id);
  if (!confirm(`"${n?.title || "제목 없음"}" 노트를 삭제할까요? 되돌릴 수 없습니다.`)) return;
  const { db, fsMod } = app.fb;
  const open = $("note-doc")?.dataset.id === id;
  if (open) clearTimeout($("note-form")?._timer);
  try { await fsMod.deleteDoc(fsMod.doc(db, "notes", id)); if (open) location.hash = "#/note"; }
  catch { alert("삭제하지 못했습니다."); }
}
// 대시보드 정보 : 학교 · 성별은 입력한 경우에만
const factsOf = d => [...(d.school ? [["학교", d.school]] : []), ["학과", d.dept], ["학번", d.sid], ...(d.gender ? [["성별", d.gender]] : [])];
// 학과 입력 추천 목록 (직접 입력도 가능)
const DEPTS = ["광고홍보학과", "경영학과", "벤처창업학과", "마케팅학과", "경영정보학과", "회계학과", "세무학과", "경제학과", "금융학과", "국제통상학과", "무역학과", "관광경영학과", "호텔경영학과", "외식경영학과", "항공서비스학과", "미디어영상학과", "언론영상학과", "신문방송학과", "커뮤니케이션학과", "디지털미디어학과", "문헌정보학과", "사회학과", "심리학과", "행정학과", "정치외교학과", "법학과", "경찰행정학과", "소비자학과", "식품영양학과", "패션마케팅학과", "패션디자인학과", "시각디자인학과", "산업디자인학과", "실내디자인학과", "영상애니메이션학과", "게임학과", "컴퓨터공학과", "소프트웨어학과", "정보통신공학과", "데이터사이언스학과", "통계학과", "산업공학과", "국어국문학과", "영어영문학과", "중국어문학과", "일본어문학과", "교육학과", "체육학과", "스포츠마케팅학과", "음악학과", "미술학과", "간호학과"];
function mountProfile() {
  $("view").innerHTML = `
    <header class="class-head"><div><h1>내정보</h1><p class="mono muted">대시보드와 전체보기에 표시되는 정보입니다.</p></div></header>
    <main class="task-page"><section class="sec">
      <form class="rform" id="profile" autocomplete="off">
        <label class="field"><span class="mono">이름</span><input name="name" maxlength="20" placeholder="이름" required></label>
        <label class="field"><span class="mono">학교 <small class="opt">선택</small></span><input name="school" maxlength="40" placeholder="예: 계명대학교"></label>
        <label class="field"><span class="mono">성별 <small class="opt">선택</small></span><select name="gender"><option value="">선택 안 함</option><option>여성</option><option>남성</option></select></label>
        <label class="field"><span class="mono">학과</span><input name="dept" maxlength="40" placeholder="입력하거나 목록에서 고르세요" list="dept-list"></label>
        <datalist id="dept-list">${DEPTS.map(d => `<option value="${esc(d)}">`).join("")}</datalist>
        <label class="field"><span class="mono">학번</span><input name="sid" maxlength="20" inputmode="numeric" placeholder="학번"></label>
        <label class="field"><span class="mono">로그인 계정</span><input value="${esc(app.user?.email || "")}" disabled></label>
        <div class="actions"><button class="btn" type="submit">저장하기</button><p class="note mono" id="profile-note" role="status"></p><button class="btn ghost logout" type="button" data-act="logout">로그아웃</button></div>
      </form>
    </section>
    ${isAdmin() ? `<section class="sec">
      <h2 class="sec-h">예시 데이터<span>교수자 계정에만 보입니다 · 내 대시보드에 저장되고 같은 과제는 덮어씁니다</span></h2>
      <div class="seed"><button class="btn ghost" type="button" id="seed-fleamoa">${icon("plus")}플리모아 예시 넣기</button><p class="note mono" id="seed-note" role="status"></p></div>
    </section>` : ""}
    </main>`;
  $("seed-fleamoa")?.addEventListener("click", () => seedExample("examples/fleamoa.json", "플리모아"));
  const f = $("profile");
  f.addEventListener("input", () => { f.dataset.dirty = "1"; });
  f.addEventListener("submit", onProfileSubmit);
}
function paintProfile() {
  const f = $("profile");
  const data = me() || {};
  if (!f || f.dataset.dirty || f.contains(document.activeElement)) return;
  f.elements.name.value = data.name || "";
  f.elements.school.value = data.school || "";
  f.elements.gender.value = data.gender || "";
  f.elements.dept.value = data.dept || "";
  f.elements.sid.value = data.sid || "";
  if (app.loaded && !data.name) flash($("profile-note"), false, "처음 오셨네요. 이름을 입력하고 저장하세요");
}
async function seedExample(url, label) {
  const note = $("seed-note"), btn = $("seed-fleamoa");
  if (!me()?.name) { flash(note, false, "먼저 위에서 이름을 저장하세요"); return; }
  try {
    const res = await fetch(`${url}?v=${Date.now()}`, { cache: "no-store" });
    const r = parseImport(await res.text());
    if (r.error) { flash(note, false, r.error); return; }
    const filled = Object.keys(r.results).filter(k => hasValue(me()?.results?.[k])).length;
    if (filled && !confirm(`이미 작성한 과제 ${filled}개가 ${label} 예시로 바뀝니다. 계속할까요?`)) return;
    btn.disabled = true;
    await saveMine({ results: r.results });
    flash(note, true, `${label} 예시 과제 ${r.n}개를 넣었습니다 · <a href="#/">대시보드에서 보기</a>`);
  } catch (err) {
    flash(note, false, err?.code === "permission-denied" ? "저장 권한이 없습니다" : "넣지 못했습니다");
  } finally { btn.disabled = false; }
}
function onProfileSubmit(e) {
  e.preventDefault();
  const f = e.target;
  const note = $("profile-note");
  const patch = { name: f.elements.name.value.trim(), dept: f.elements.dept.value.trim(), sid: f.elements.sid.value.trim() };
  // 선택 항목은 입력했거나 전에 저장한 적이 있을 때만 보냄
  for (const k of ["school", "gender"]) { const v = f.elements[k].value.trim(); if (v || k in (me() || {})) patch[k] = v; }
  if (!patch.name) { flash(note, false, "이름을 입력하세요"); return; }
  withBusy(f, async () => {
    try {
      await saveMine(patch);
      delete f.dataset.dirty;
      flash(note, true, `저장되었습니다 · <a href="#/">대시보드로 이동</a>`);
    } catch { flash(note, false, "저장하지 못했습니다"); }
  });
}

/* 결과 불러오기 */
function mountImport() {
  $("view").innerHTML = `
    <header class="class-head"><div><h1>결과 불러오기</h1><p class="mono muted">JSON 파일을 선택하거나 내용을 붙여 넣으면 내 대시보드에 저장합니다. 같은 과제는 덮어씁니다.</p></div></header>
    <main class="task-page"><section class="sec">
      <form class="rform" id="iform">
        <label class="field wide"><span class="mono">파일 선택</span><input name="file" type="file" accept=".json,application/json"></label>
        <label class="field wide"><span class="mono">또는 붙여 넣기</span><textarea name="json" rows="10" placeholder='{ "results": { ... } }'></textarea></label>
        <p class="note mono wide" id="icheck"></p>
        <div class="actions"><button class="btn" type="submit">저장하기</button><p class="note mono" id="inote" role="status"></p></div>
      </form>
    </section></main>`;
  const f = $("iform");
  f.addEventListener("submit", onImport);
  f.elements.json.addEventListener("input", checkImport);
  f.elements.file.addEventListener("change", async () => {
    const file = f.elements.file.files[0];
    if (!file) return;
    f.elements.json.value = await file.text();
    checkImport();
  });
}
function parseImport(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { error: "JSON 형식이 올바르지 않습니다. 내용이 끝까지 들어갔는지 확인하세요" }; }
  const keys = new Set(allTasks().map(x => taskKey(x.stage, x.task)));
  const src = data?.results;
  if (!src || typeof src !== "object") return { error: "results 항목이 없습니다" };
  const results = Object.fromEntries(Object.entries(src).filter(([k, v]) => keys.has(k) && v && typeof v === "object"));
  const n = Object.keys(results).length;
  return n ? { results, n } : { error: "불러올 과제가 없습니다" };
}
function checkImport() {
  const f = $("iform"), el = $("icheck");
  const text = f.elements.json.value.trim();
  if (!text) { el.textContent = ""; return; }
  const r = parseImport(text);
  el.className = "note mono wide" + (r.error ? "" : " ok");
  el.textContent = r.error ? `${text.length.toLocaleString()}자 · ${r.error}` : `${text.length.toLocaleString()}자 · 과제 ${r.n}개 인식됨`;
}
function onImport(e) {
  e.preventDefault();
  const f = e.target, note = $("inote");
  if (!me()?.name) { flash(note, false, `먼저 <a href="#/profile">내정보</a>에서 이름을 저장하세요`); return; }
  const r = parseImport(f.elements.json.value.trim());
  if (r.error) { flash(note, false, r.error); return; }
  withBusy(f, async () => {
    try { await saveMine({ results: r.results }); flash(note, true, `과제 ${r.n}개를 저장했습니다 · <a href="#/">대시보드에서 보기</a>`); }
    catch { flash(note, false, "저장하지 못했습니다"); }
  });
}

/* 수강생 전체 */
function mountClass() {
  $("view").innerHTML = `
    <header class="class-head">
      <div><h1>전체보기</h1><p class="mono muted" id="class-sum"></p></div>
      <div class="class-tools">
        ${isAdmin() ? `<div class="bulk"><button class="dlbtn" type="button" id="bulk" aria-live="polite" title="전체 학생의 연습 파일을 ZIP 하나로 받기">${icon("down2")}<span class="t">연습 파일</span><span class="n">0</span></button></div>` : ""}
        <label class="field"><span class="mono">검색</span><input id="q" type="search" placeholder="이름, 학교, 학과, 학번"></label>
      </div>
    </header>
    <section class="race" id="race" aria-label="진도 트랙"></section>
    <main><ol class="roster" id="roster"></ol></main>
    <section class="sec adcmp" id="chcmp" aria-label="채널 설계 비교"></section>
    <section class="sec adcmp" id="metacmp" aria-label="메타 광고 비교"></section>
    <section class="sec adcmp" id="adcmp" aria-label="검색광고 성과 비교"></section>`;
  raceAnim = true;
  $("metacmp").addEventListener("click", e => { const b = e.target.closest("[data-metarun]"); if (b) { metaRun = b.dataset.metarun; paintMetaCompare(); } });
  $("adcmp").addEventListener("click", e => { const b = e.target.closest("[data-adsort]"); if (b) { adSort = b.dataset.adsort; paintAdCompare(); } });
  $("q").addEventListener("input", paintRoster);
  $("roster").addEventListener("click", e => {
    const site = e.target.closest("[data-site]");
    if (site) { e.preventDefault(); window.open(site.dataset.site, "_blank", "noopener"); return; }
    const b = e.target.closest("[data-delstudent]"); if (b) deleteStudent(b.dataset.delstudent);
  });
  $("roster").addEventListener("keydown", e => { const site = e.target.closest?.("[data-site]"); if (site && e.key === "Enter") { e.preventDefault(); window.open(site.dataset.site, "_blank", "noopener"); } });
  $("bulk")?.addEventListener("click", downloadAllFiles);
}
function sortedStudents() {
  return [...app.students.entries()].filter(([, s]) => s.name)
    .sort(([, a], [, b]) => String(a.sid || "").localeCompare(String(b.sid || "")) || String(a.name).localeCompare(String(b.name), "ko"));
}
let raceAnim = false;
function paintRace() {
  const el = $("race");
  if (!el || !app.loaded) return;
  const list = rankedStudents();
  if (!list.length) { el.innerHTML = ""; return; }
  const pts = list.map(([uid, s]) => ({ uid, s, me: uid === app.user?.uid, x: trackPos(s) })).sort((a, b) => a.x - b.x || (a.me ? 1 : -1));
  // 겹치지 않게 줄 배치: 앞 점과 가까우면 위 줄로
  const fieldW = Math.max(200, el.clientWidth - (innerWidth <= 640 ? 36 : 56) - 28);
  const gap = (innerWidth <= 640 ? 34 : 50) / fieldW;
  const lastX = [];
  pts.forEach(p => { let r = lastX.findIndex(x => p.x - x >= gap); if (r < 0) r = lastX.length; lastX[r] = p.x; p.r = r; });
  const maxR = Math.max(0, ...pts.map(p => p.r));
  const avgX = pts.reduce((a, p) => a + p.x, 0) / pts.length;
  const animate = raceAnim && !reduceMotion();
  raceAnim = false;
  el.innerHTML = `
    <div class="race-lanes">${STAGES.map((st, i) => `<span><b class="mono">${pad(i + 1)}</b><em>${esc(st.name)}</em></span>`).join("")}<span class="goal"><b class="mono">완주</b></span></div>
    <div class="race-field" style="--rows:${maxR + 1}">
      <i class="race-avg" style="--ax:${avgX.toFixed(3)}"><span class="mono">반 평균</span></i>
      ${pts.map(p => `<a class="dot${p.me ? " me" : ""}${p.x >= 1 ? " done" : ""}" href="#/s/${encodeURIComponent(p.uid)}" title="${esc(p.s.name)} · ${doneCount(p.s)}개 완료" style="--x:${animate ? 0 : p.x};--r:${p.r}" data-x="${p.x}">${esc(p.me ? "나" : shortName(p.s.name))}</a>`).join("")}
    </div>`;
  if (animate) requestAnimationFrame(() => requestAnimationFrame(() => el.querySelectorAll(".dot").forEach((d, i) => { d.style.transitionDelay = `${Math.min(i * 40, 600)}ms`; d.style.setProperty("--x", d.dataset.x); })));
}
function paintClass() {
  const list = rankedStudents();
  const tasks = allTasks();
  const done = list.reduce((a, [, s]) => a + tasks.filter(x => taskDone(s, x.stage, x.task)).length, 0);
  const pct = list.length && tasks.length ? Math.round(done / (list.length * tasks.length) * 100) : 0;
  const sub = list.filter(([, s]) => tsMs(s.final?.at)).length;
  $("class-sum").textContent = `${list.length}명 · 평균 완료율 ${pct}% · 기말레포트 제출 ${sub}명`;
  paintRace();
  if ($("bulk") && !$("bulk").disabled && !$("bulk").dataset.msg) {
    const n = sortedStudents().reduce((a, [, s]) => a + Object.keys(s.files || {}).length, 0);
    setBulk(`연습 파일`, n);
    $("bulk").disabled = !n;
    $("bulk").dataset.n = n;
  }
  paintRoster();
  paintChannelCompare();
  paintMetaCompare();
  paintAdCompare();
}
// 메타 광고 비교 : 학생별 광고 미리보기 카드, 집행 방법으로 거르기 (우수작 투표용)
let metaRun = "";
function paintMetaCompare() {
  const el = $("metacmp");
  if (!el || !app.loaded) return;
  const st = stageOf("execution"), t = st?.tasks.find(x => x.id === "meta");
  if (!t) { el.innerHTML = ""; return; }
  const all = sortedStudents().map(([uid, s]) => ({ uid, s, r: resultOf(s, st, t) })).filter(x => x.r && (metaPick(x.r).copy || metaPick(x.r).title));
  const head = `<h2 class="sec-h">메타 광고 비교<span>광고 운영 · 메타 광고 기획서를 저장한 학생</span></h2>`;
  if (!all.length) { el.innerHTML = `${head}<p class="empty mono">아직 메타 광고 기획서를 저장한 학생이 없습니다</p>`; return; }
  const runs = t.fields.find(f => f.k === "run").options;
  const n = k => all.filter(x => !k || x.r.run === k).length;
  const list = all.filter(x => !metaRun || x.r.run === metaRun);
  el.innerHTML = `${head}
    <div class="adsort" role="group" aria-label="집행 방법">${[["", "전체"], ...runs.map(k => [k, k])].map(([k, l]) => `<button type="button" data-metarun="${esc(k)}" aria-pressed="${k === metaRun}">${esc(l)} ${n(k)}</button>`).join("")}</div>
    ${list.length ? `<ul class="metagal">${list.map(x => `<li class="${x.uid === app.user?.uid ? "me" : ""}">
      <a class="mg-who" href="#/s/${encodeURIComponent(x.uid)}"><b>${esc(x.s.name)}</b>${x.r.run ? `<span class="pill${x.r.run === "초안 저장" ? "" : " paid"}">${esc(x.r.run)}</span>` : ""}</a>
      ${metaMockHtml(x.s, x.uid, x.r)}
    </li>`).join("")}</ul>` : `<p class="empty mono">이 집행 방법을 고른 학생이 없습니다</p>`}`;
  hydrateThumbs(el);
}
// 채널 설계 비교 : 학생별로 수단마다 고른 플랫폼, 위에는 많이 고른 조합
function paintChannelCompare() {
  const el = $("chcmp");
  if (!el || !app.loaded) return;
  const st = stageOf("execution"), t = st?.tasks.find(x => x.id === "channels");
  if (!t) { el.innerHTML = ""; return; }
  const rows = sortedStudents().map(([uid, s]) => ({ uid, s, r: resultOf(s, st, t) })).filter(x => x.r?.picks?.length).map(x => ({ ...x, staff: isStaff(x.uid, x.s), ...channelPicks(x.r) }));
  const head = `<h2 class="sec-h">채널 설계 비교<span>광고 운영 · 채널 설계를 저장한 학생</span></h2>`;
  if (!rows.length) { el.innerHTML = `${head}<p class="empty mono">아직 채널 설계를 저장한 학생이 없습니다</p>`; return; }
  const cls = rows.filter(x => !x.staff);
  const tally = new Map();
  for (const x of cls) {
    x.grid.forEach((set, plat) => set.forEach(ci => { const k = `${plat} ${CH_COLS[ci][1]}`; tally.set(k, { k, ci, n: (tally.get(k)?.n || 0) + 1 }); }));
    x.others.forEach(o => { const k = `${o.path ? o.path + " · " : ""}${o.t}`; tally.set(k, { k, ci: -1, n: (tally.get(k)?.n || 0) + 1 }); });
  }
  const top = [...tally.values()].sort((a, b) => b.n - a.n).slice(0, 8);
  const colCount = CH_COLS.map((_, ci) => cls.filter(x => [...x.grid.values()].some(set => set.has(ci))).length);
  const kind = ci => ci < 0 ? "etc" : CH_COLS[ci][2];
  el.innerHTML = `${head}
    ${top.length ? `<div class="chtop"><span class="mono muted">많이 고른 조합</span><ol>${top.map(x => `<li class="${kind(x.ci)}"><b>${esc(x.k)}</b><span class="mono">${x.n}명</span></li>`).join("")}</ol></div>` : ""}
    <div class="tbl-wrap"><table class="tbl chcmp-t">
      <thead><tr><th>이름</th>${CH_COLS.map(([, l, k], ci) => `<th class="${k}">${l}<small>${colCount[ci]}명</small></th>`).join("")}<th>그 밖의 수단</th></tr></thead>
      <tbody>${rows.map(x => `<tr class="${x.uid === app.user?.uid ? "me" : ""}">
        <th><a href="#/s/${encodeURIComponent(x.uid)}">${esc(x.s.name)}</a>${x.staff ? ` <small class="muted">교수자</small>` : ""}</th>
        ${CH_COLS.map(([, , k], ci) => { const ps = x.plats.filter(p => x.grid.get(p).has(ci)); return `<td class="${k}">${ps.map(p => `<span class="pt">${esc(p)}</span>`).join("")}</td>`; }).join("")}
        <td class="etc">${x.others.map(o => `<span class="pt">${esc(o.t === "오가닉" && o.path === "홍보" ? "홍보" : o.t)}</span>`).join("")}</td>
      </tr>`).join("")}</tbody>
    </table></div>`;
}
// 검색광고 성과 비교 : 보고서를 올린 학생만, 정렬 기준 선택
let adSort = "ctr";
const AD_SORTS = [["ctr", "클릭률", (a, b) => b.ctr - a.ctr], ["clk", "클릭수", (a, b) => b.clk - a.clk], ["cpc", "평균 CPC 낮은 순", (a, b) => (a.cpc || Infinity) - (b.cpc || Infinity)], ["cost", "총비용", (a, b) => b.cost - a.cost]];
function paintAdCompare() {
  const el = $("adcmp");
  if (!el || !app.loaded) return;
  const st = stageOf("execution"), t = st?.tasks.find(x => x.id === "report");
  if (!t) { el.innerHTML = ""; return; }
  const rows = sortedStudents().map(([uid, s]) => ({ uid, s, a: resultOf(s, st, t)?.ad })).filter(x => x.a?.totals)
    .map(x => { const v = x.a.totals; return { ...x, staff: isStaff(x.uid, x.s), imp: v.imp, clk: v.clk, cost: v.cost, conv: v.conv || 0, ctr: v.imp ? v.clk / v.imp : 0, cpc: v.clk ? v.cost / v.clk : 0 }; });
  const head = `<h2 class="sec-h">검색광고 성과 비교<span>광고 운영 · 검색광고 성과 올리기에 보고서를 올린 학생</span></h2>`;
  if (!rows.length) { el.innerHTML = `${head}<p class="empty mono">아직 보고서를 올린 학생이 없습니다</p>`; return; }
  const sorter = AD_SORTS.find(x => x[0] === adSort) || AD_SORTS[0];
  rows.sort(sorter[2]);
  const cls = rows.filter(r => !r.staff), sum = k => cls.reduce((a, r) => a + r[k], 0);
  const cImp = sum("imp"), cClk = sum("clk"), cCost = sum("cost");
  const maxCtr = Math.max(...rows.map(r => r.ctr), 1e-9);
  const avgCtr = cImp ? cClk / cImp : 0;
  let rank = 0;
  el.innerHTML = `${head}
    <div class="adk adcls">
      <div><span class="mono">올린 학생</span><b>${cls.length}명</b></div>
      <div><span class="mono">반 전체 클릭률</span><b>${pct(cClk, cImp)}</b></div>
      <div><span class="mono">반 평균 클릭비용</span><b>${cClk ? won(cCost / cClk) : "-"}</b></div>
      <div><span class="mono">반 전체 노출</span><b>${cnt(cImp)}</b></div>
      <div><span class="mono">반 전체 클릭</span><b>${cnt(cClk)}</b></div>
      <div><span class="mono">반 전체 비용</span><b>${won(cCost)}</b></div>
    </div>
    <div class="adsort" role="group" aria-label="정렬">${AD_SORTS.map(([k, label]) => `<button type="button" data-adsort="${k}" aria-pressed="${k === sorter[0]}">${label}</button>`).join("")}</div>
    <div class="tbl-wrap"><table class="tbl adtbl adcmp-t">
      <thead><tr><th>순위</th><th>이름</th><th>기간</th><th>노출</th><th>클릭</th><th class="ctrh">클릭률</th><th>평균 CPC</th><th>비용</th><th>전환</th></tr></thead>
      <tbody>${rows.map(r => `<tr class="${r.uid === app.user?.uid ? "me" : ""}">
        <td class="mono">${r.staff ? "-" : ++rank}</td>
        <th><a href="#/s/${encodeURIComponent(r.uid)}">${esc(r.s.name)}</a>${r.staff ? ` <small class="muted">교수자</small>` : ""}</th>
        <td class="mono per">${esc(r.a.period || "")}</td>
        <td>${cnt(r.imp)}</td><td>${cnt(r.clk)}</td>
        <td class="ctr"><div class="cwrap"><span class="cbar"><i style="width:${(r.ctr / maxCtr * 100).toFixed(1)}%"></i>${avgCtr ? `<u style="left:${Math.min(100, avgCtr / maxCtr * 100).toFixed(1)}%" title="반 전체 클릭률 ${pct(cClk, cImp)}"></u>` : ""}</span><b>${pct(r.clk, r.imp)}</b></div></td>
        <td>${r.clk ? won(r.cpc) : "-"}</td><td>${won(r.cost)}</td><td>${cnt(r.conv)}</td>
      </tr>`).join("")}</tbody>
    </table></div>
    <p class="adleg mono"><span class="lc"></span>클릭률 막대 <span class="lavg"></span>반 전체 클릭률 · 이름을 누르면 학생 대시보드</p>`;
}
function paintRoster() {
  const el = $("roster");
  if (!el) return;
  if (!app.loaded) { el.innerHTML = `<li class="empty mono">불러오는 중</li>`; return; }
  if (app.error) { el.innerHTML = `<li class="empty mono">${esc(app.error)}</li>`; return; }
  const q = $("q").value.trim().toLowerCase();
  const tasks = allTasks();
  const list = sortedStudents().filter(([, s]) => !q || [s.name, s.school, s.dept, s.sid].some(v => String(v || "").toLowerCase().includes(q)));
  if (!list.length) { el.innerHTML = `<li class="empty mono">${q ? "검색 결과 없음" : "아직 등록한 학생이 없습니다"}</li>`; return; }
  el.innerHTML = list.map(([uid, s]) => {
    const d = tasks.filter(x => taskDone(s, x.stage, x.task)).length;
    // 설치와 첫 배포에서 올린 사이트 주소 (행 링크 안이라 span으로 두고 클릭 시 새 탭)
    const site = safeUrl(s.results?.vibecoding_setup?.url);
    return `<li><a class="r" href="#/s/${encodeURIComponent(uid)}">
      <span class="who"><span class="nm${uid === app.user.uid ? " me" : ""}">${esc(s.name)}</span>${stampsHtml(s)}<span class="meta">${esc([s.school, s.dept, s.sid].filter(Boolean).join(" · "))}</span>${tsMs(s.final?.at) ? `<span class="pill paid" title="기말레포트 제출 ${noteStamp(tsMs(s.final.at))}">제출</span>` : ""}</span>
      <span class="site">${site ? `<span class="sitelink" role="link" tabindex="0" data-site="${esc(site)}" title="${esc(site)}">${icon("ext")}<span>${esc(site.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</span></span>` : ""}</span>
      ${bar(d, tasks.length)}
      <span class="cnt mono">${d} / ${tasks.length}</span>
      <span class="go">${icon("right")}</span>
    </a>${isAdmin() ? `<button class="btn ghost sm del" type="button" data-delstudent="${esc(uid)}">삭제</button>` : ""}</li>`;
  }).join("");
}
// 교수자: 학생 문서와 연습 파일 삭제
async function deleteStudent(uid) {
  const s = app.students.get(uid);
  if (!s || !isAdmin()) return;
  const info = [s.name, s.dept, s.sid].filter(Boolean).join(" · ");
  if (!confirm(`${info}\n과제 ${doneCount(s)}개 · 연습 파일 ${Object.keys(s.files || {}).length}개\n\n이 학생의 기록을 삭제할까요? 되돌릴 수 없습니다.`)) return;
  const { db, fsMod } = app.fb;
  try {
    for (const fid of Object.keys(s.files || {})) await fsMod.deleteDoc(fsMod.doc(db, "students", uid, "files", fid));
    await fsMod.deleteDoc(fsMod.doc(db, "students", uid));
  } catch (err) {
    alert(err?.code === "permission-denied" ? "삭제 권한이 없습니다. Firebase 콘솔에 새 보안 규칙을 게시했는지 확인하세요." : "삭제하지 못했습니다.");
  }
}

/* 시작 */
route();
if (configured) {
  initFirebase().catch(() => {
    $("view").innerHTML = `<section class="notice"><h2>연결하지 못했습니다</h2><p>네트워크 상태나 firebase-config.js 설정값을 확인하세요.</p></section>`;
    mounted = "error";
  });
}

/* 연습 파일: 목록은 students/{uid}.files, 내용은 students/{uid}/files/{fid} */
const FILE_MAX = 700 * 1024;
const uidOf = data => [...app.students].find(([, v]) => v === data)?.[0] || "";
const filesOf = (data, key) => Object.entries(data?.files || {}).filter(([, f]) => f && f.task === key).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
const hasFiles = (data, st, t) => Boolean(t.files) && filesOf(data, taskKey(st, t)).length > 0;
const kb = n => n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`;
const isImg = f => /\.(jpe?g|png|webp|gif)$/i.test(f?.name || "");
function filesHtml(uid, data, key, own) {
  const all = filesOf(data, key);
  if (!all.length || !uid) return "";
  const imgs = all.filter(([, f]) => isImg(f)), list = all.filter(([, f]) => !isImg(f));
  const thumbs = imgs.length ? `<ul class="fthumbs">${imgs.map(([id, f]) => `<li><a href="#/file/${encodeURIComponent(uid)}/${encodeURIComponent(id)}" title="${esc(f.name)}"><img data-thumb="${esc(uid)}/${esc(id)}" alt="${esc(f.name)}"></a>${own ? `<button type="button" class="tdel" data-del="${esc(id)}" aria-label="${esc(f.name)} 삭제"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ""}</li>`).join("")}</ul>` : "";
  if (!list.length) return thumbs;
  return thumbs + `<ul class="flist">${list.map(([id, f]) => `<li>
    <a href="#/file/${encodeURIComponent(uid)}/${encodeURIComponent(id)}"><b>${esc(f.name)}</b><span class="mono muted">${kb(f.size || 0)}</span>${icon("right")}</a>
    ${own ? `<button type="button" class="btn ghost sm" data-del="${esc(id)}">삭제</button>` : ""}
  </li>`).join("")}</ul>`;
}
function onUpload(e, st, t) {
  const input = e.target.closest("input[type=file]");
  if (!input || !input.files.length) return;
  const note = $("upnote");
  if (!me()?.name) { flash(note, false, `먼저 <a href="#/profile">내정보</a>에서 이름을 저장하세요`); input.value = ""; return; }
  const picked = [...input.files];
  const bad = picked.find(f => f.size > FILE_MAX && !f.type.startsWith("image/"));
  if (bad) { flash(note, false, `${esc(bad.name)} : 700KB를 넘습니다. 이미지는 파일 안에 넣지 말고 자리만 잡아 주세요`); input.value = ""; return; }
  if (Object.keys(me().files || {}).length + picked.length > 40) { flash(note, false, "파일은 모두 40개까지 올릴 수 있습니다"); input.value = ""; return; }
  const { db, fsMod } = app.fb;
  const uid = app.user.uid;
  flash(note, true, "올리는 중");
  (async () => {
    try {
      for (const file of picked) {
        const img = file.type.startsWith("image/");
        if (img) flash(note, true, `${esc(file.name)} 줄이는 중`);
        const text = img ? await shrinkImage(file) : await file.text();
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const name = (img ? file.name.replace(/\.[^.]*$/, "") + ".jpg" : file.name).slice(0, 100);
        const size = img ? Math.round((text.length - text.indexOf(",") - 1) * 0.75) : file.size;
        await fsMod.setDoc(fsMod.doc(db, "students", uid, "files", id), { name, content: text, updatedAt: fsMod.serverTimestamp() });
        fileCache.set(`${uid}/${id}`, { name, content: text });
        await saveMine({ files: { [id]: { name, task: taskKey(st, t), size, at: Date.now() } } });
      }
      flash(note, true, `${picked.length}개 올렸습니다 · ${t.files === "image" ? "누르면 크게 볼 수 있습니다" : "이름을 누르면 열립니다"}`);
    } catch (err) {
      flash(note, false, err?.code === "permission-denied" ? "올릴 권한이 없습니다. 교수자에게 보안 규칙 게시를 요청하세요" : err?.message === "image" ? "이미지를 읽지 못했습니다. JPG나 PNG로 다시 올려 주세요" : "올리지 못했습니다");
    } finally { input.value = ""; }
  })();
}
// 이미지는 JPG로 줄여 data URL 문자열로 저장 (보안 규칙 한도 720,000자 안쪽)
async function shrinkImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("image"); }
  let w = bmp.width, h = bmp.height;
  const k = Math.min(1, 1600 / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
  const cv = document.createElement("canvas");
  for (let i = 0; i < 8; i++) {
    cv.width = w; cv.height = h;
    const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
    for (const q of [0.85, 0.75, 0.65]) { const u = cv.toDataURL("image/jpeg", q); if (u.length <= 690000) { bmp.close?.(); return u; } }
    w = Math.round(w * 0.8); h = Math.round(h * 0.8);
  }
  bmp.close?.();
  throw new Error("image");
}
const thumbJobs = new Map();
function loadFile(uid, fid) {
  const key = `${uid}/${fid}`;
  if (fileCache.has(key)) return Promise.resolve(fileCache.get(key));
  if (!thumbJobs.has(key)) {
    const { db, fsMod } = app.fb;
    thumbJobs.set(key, fsMod.getDoc(fsMod.doc(db, "students", uid, "files", fid)).then(d => { if (!d.exists()) return null; fileCache.set(key, d.data()); return d.data(); }).catch(() => null).finally(() => thumbJobs.delete(key)));
  }
  return thumbJobs.get(key);
}
function hydrateThumbs(scope) {
  if (!scope || !app.fb) return;
  scope.querySelectorAll("img[data-thumb]:not([src])").forEach(img => {
    const [uid, fid] = img.dataset.thumb.split("/");
    const hit = fileCache.get(`${uid}/${fid}`);
    if (hit && /^data:image\//.test(hit.content)) { img.src = hit.content; return; }
    loadFile(uid, fid).then(c => { if (c && /^data:image\//.test(c.content)) img.src = c.content; else img.closest("li, .mimg")?.classList.add("broken"); });
  });
}
async function onDeleteFile(id) {
  const f = me()?.files?.[id];
  if (!f || !confirm(`${f.name} 파일을 삭제할까요?`)) return;
  const { db, fsMod } = app.fb;
  try {
    await fsMod.deleteDoc(fsMod.doc(db, "students", app.user.uid, "files", id));
    await saveMine({ files: { [id]: fsMod.deleteField() } });
  } catch { flash($("upnote"), false, "삭제하지 못했습니다"); }
}
const fileCache = new Map();
function mountFile(uid, fid) {
  $("view").innerHTML = `
    <header class="fhead">
      <div><a class="back mono" id="fback" href="#/">${icon("left")}대시보드</a><h1 id="fname">불러오는 중</h1><p class="muted" id="fmeta"></p></div>
      <div class="fact">
        <div class="seg2" role="group" aria-label="화면 크기"><button type="button" class="on" data-w="pc">PC</button><button type="button" data-w="m">스마트폰</button></div>
        <button type="button" class="btn ghost sm" id="fdown">내려받기</button>
      </div>
    </header>
    <div class="fstage" id="fstage"></div>`;
  $("view").querySelector(".seg2").addEventListener("click", e => {
    const b = e.target.closest("[data-w]"); if (!b) return;
    $("view").querySelectorAll(".seg2 button").forEach(x => x.classList.toggle("on", x === b));
    $("fstage").classList.toggle("mobile", b.dataset.w === "m");
  });
  $("fdown").addEventListener("click", () => {
    const c = fileCache.get(`${uid}/${fid}`); if (!c) return;
    const a = document.createElement("a");
    a.href = /^data:image\//.test(c.content) ? c.content : URL.createObjectURL(new Blob([c.content], { type: "text/plain;charset=utf-8" }));
    a.download = c.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  const key = `${uid}/${fid}`;
  if (fileCache.has(key)) { showFile(key); return; }
  const { db, fsMod } = app.fb;
  fsMod.getDoc(fsMod.doc(db, "students", uid, "files", fid)).then(d => {
    if (!d.exists()) { $("fname").textContent = "파일을 찾을 수 없습니다"; return; }
    fileCache.set(key, d.data());
    if (mounted === `file:${uid}:${fid}`) showFile(key);
  }).catch(() => { $("fname").textContent = "파일을 불러오지 못했습니다"; });
}
function showFile(key) {
  const c = fileCache.get(key);
  $("fname").textContent = c.name;
  const stage = $("fstage");
  if (/^data:image\//.test(c.content || "")) {
    const im = document.createElement("img");
    im.className = "fimg"; im.alt = c.name; im.src = c.content;
    stage.replaceChildren(im);
  } else if (/\.html?$/i.test(c.name)) {
    const fr = document.createElement("iframe");
    fr.title = c.name;
    fr.setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-popups");
    fr.setAttribute("referrerpolicy", "no-referrer");
    fr.srcdoc = c.content;
    stage.replaceChildren(fr);
  } else {
    const pre = document.createElement("pre");
    pre.className = "fcode"; pre.textContent = c.content;
    stage.replaceChildren(pre);
  }
}
function paintFile(uid, fid) {
  const s = app.students.get(uid);
  const f = s?.files?.[fid];
  const mine = uid === app.user?.uid;
  const back = $("fback");
  if (back) { back.href = mine ? "#/" : `#/s/${encodeURIComponent(uid)}`; back.lastChild.textContent = mine ? "대시보드" : `${s?.name || ""} 대시보드`; }
  if (f && $("fmeta")) {
    const t = allTasks().find(x => taskKey(x.stage, x.task) === f.task);
    $("fmeta").textContent = [s?.name, t?.task.title, kb(f.size || 0)].filter(Boolean).join(" · ");
  }
}

/* 연습 파일 일괄 내려받기 (ZIP, 압축 없이 저장) */
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function makeZip(entries) {
  const enc = new TextEncoder(), parts = [], dir = [];
  const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name), data = e.bytes || enc.encode(e.text), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]].forEach(([o, v, n]) => n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
    parts.push(h, name, data);
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]].forEach(([o, v, n]) => n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
    dir.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const size = dir.reduce((a, x) => a + (x.byteLength ?? x.length), 0);
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, entries.length, 2], [10, entries.length, 2], [12, size, 4], [16, offset, 4], [20, 0, 2]].forEach(([o, v, n]) => n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true));
  return new Blob([...parts, ...dir, end], { type: "application/zip" });
}
const safeName = v => String(v || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 60) || "이름없음";
function setBulk(text, n) {
  const b = $("bulk"); if (!b) return;
  b.querySelector(".t").textContent = text;
  const c = b.querySelector(".n"); c.textContent = n ?? ""; c.hidden = n == null || n === "";
}
async function downloadAllFiles() {
  const btn = $("bulk");
  const say = msg => { btn.dataset.msg = "1"; setBulk(msg); clearTimeout(btn._t); btn._t = setTimeout(() => { delete btn.dataset.msg; paintClass(); }, 3000); };
  const jobs = [];
  for (const [uid, s] of sortedStudents()) for (const [fid, f] of Object.entries(s.files || {})) jobs.push({ uid, fid, f, s });
  if (!jobs.length) { say("올라온 연습 파일이 없습니다"); return; }
  btn.disabled = true;
  const { db, fsMod } = app.fb;
  const entries = [], used = new Set();
  let fail = 0;
  try {
    for (let i = 0; i < jobs.length; i++) {
      const { uid, fid, f, s } = jobs[i];
      setBulk("받는 중", `${i + 1}/${jobs.length}`);
      try {
        const d = await fsMod.getDoc(fsMod.doc(db, "students", uid, "files", fid));
        if (!d.exists()) { fail++; continue; }
        const t = allTasks().find(x => taskKey(x.stage, x.task) === f.task);
        let path = `${safeName([s.sid, s.name].filter(Boolean).join("_"))}/${safeName(t?.task.title || "기타")}/${safeName(f.name)}`;
        for (let k = 2; used.has(path); k++) path = path.replace(/(\.[^./]*)?$/, m => `_${k}${m}`);
        used.add(path);
        const ct = d.data().content || "";
        const m = ct.match(/^data:[^;]+;base64,(.*)$/s);
        entries.push(m ? { name: path, bytes: Uint8Array.from(atob(m[1]), ch => ch.charCodeAt(0)) } : { name: path, text: ct });
      } catch { fail++; }
    }
    if (!entries.length) { say("파일을 받지 못했습니다"); return; }
    const a = document.createElement("a");
    const day = new Date().toISOString().slice(0, 10);
    a.href = URL.createObjectURL(makeZip(entries));
    a.download = `om26_files_${day}.zip`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    say(`${entries.length}개 받음${fail ? ` · ${fail}개 실패` : ""}`);
  } catch { say("파일을 받지 못했습니다"); } finally {
    btn.disabled = false;
  }
}
