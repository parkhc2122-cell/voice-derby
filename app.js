"use strict";

const $ = id => document.getElementById(id);
const byTeam = [
  { name: "번개", color: "#d5f87a", wash: "#344337" },
  { name: "바람", color: "#8feae1", wash: "#27444b" },
  { name: "샛별", color: "#ffbd70", wash: "#553a32" },
  { name: "구름", color: "#eea4f6", wash: "#493454" },
];
const ROOM_PATTERN = /^[A-F0-9]{8}$/;
const PLAY_URL = "https://voice-derby-classroom.vercel.app/";
const apiUrl = new URL("/api/room", location.hostname.endsWith(".github.io") || location.protocol === "file:" ? PLAY_URL : location.origin);
const state = {
  view: "landing", room: null, hostKey: null, player: null, peerKey: null,
  watchTimer: null, startPending: false, ticking: false, sending: false,
  lastDemo: null, mic: null, micPending: null, power: 0,
  lastSample: performance.now(), lastPulse: 0, lastTick: 0, lastSentPower: 0, notices: "",
  previousLeader: -1, leadChangeAt: -Infinity, currentRound: null,
};
const COURSE_METERS = 1000;
const RACE_SECONDS = 150;
const DEFAULT_MIC_HINT = "출발 전에 마이크를 켜고 목소리 게이지를 확인하세요.";
const isActive = room => room.phase === "practice" || room.phase === "race";
const isWarmup = room => room.mode === "warmup";
const isTeam = room => room.mode === "team" || isWarmup(room);

function node(tag, className, text) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (text !== undefined) result.textContent = text;
  return result;
}

function showText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function colorize(container, team) {
  container.style.setProperty("--team", team.color);
  container.style.setProperty("--wash", team.wash);
}

function clamp(value) {
  return Math.min(1, Math.max(0, value));
}

function storage(action, key, value) {
  try {
    return action === "get" ? sessionStorage.getItem(key) : sessionStorage.setItem(key, value);
  } catch {
    return null;
  }
}

function keyFor(name) {
  const key = storage("get", name) || crypto.randomUUID();
  storage("set", name, key);
  return key;
}

function notice(message) {
  state.notices = message;
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function messageFor(error) {
  const errorText = String(error?.message ?? error);
  const messages = {
    ROOM_MISSING: "방을 찾을 수 없어요. 선생님 화면의 QR이나 방 코드를 다시 확인해 주세요.",
    NAME_IN_USE: "이미 쓰고 있는 닉네임이에요. 다른 닉네임을 입력해 주세요.",
    INVALID_NAME: "닉네임을 1~14자로 입력해 주세요.",
    INVALID_NAMES: "출전마 별명을 1~14자로 입력해 주세요.",
    INVALID_HOST: "이 방을 만든 브라우저에서 경기를 진행해 주세요.",
    ROOM_BUSY: "여러 요청이 동시에 들어왔어요. 다시 시도해 주세요.",
    NEED_TEAMS: "두 명 이상 참가하면 출발할 수 있어요.",
    WAIT_NEXT_RACE: "경주 중이에요. 선생님이 다음 경기를 열면 참가할 수 있어요.",
    ROOM_FULL: "이 방은 최대 48명까지 참가할 수 있어요.",
  };
  for (const [code, message] of Object.entries(messages)) {
    if (errorText.includes(code)) return message;
  }
  return "연결 상태를 확인하고 다시 시도해 주세요.";
}

function selectView(view) {
  state.view = view;
  $("landing").hidden = view !== "landing";
  $("host").hidden = view !== "host" && view !== "demo";
  $("student").hidden = view !== "student";
  $("home").hidden = view === "landing";
  $("invite").hidden = view === "demo";
  $("practice-input").hidden = view !== "demo";
  if (view === "demo") $("practice-input").append($("voice-controls"));
  notice("");
}

function roomUrl(code) {
  const url = new URL(location.hostname.endsWith(".github.io") || location.protocol === "file:" ? PLAY_URL : "./", location.href);
  url.searchParams.set("room", code);
  return url.href;
}

function showInvite(code) {
  const generator = window.qrcode(0, "M");
  generator.addData(roomUrl(code), "Byte");
  generator.make();
  const qr = node("img");
  qr.src = generator.createDataURL(5, 20);
  qr.alt = `방 ${code} 참가 QR 코드`;
  $("qr").replaceChildren(qr);
  $("invite-code").textContent = code;
}

function styleFor(index) {
  return byTeam[index % byTeam.length];
}

function pickedSkin() {
  return document.querySelector('input[name="horse-skin"]:checked').value;
}

function addSkinChoices() {
  for (const [key, skin] of Object.entries(DERBY_SKINS)) {
    const label = node("label");
    label.style.setProperty("--swatch", skin.silk);
    const input = node("input");
    input.type = "radio";
    input.name = "horse-skin";
    input.value = key;
    input.checked = key === "classic";
    label.append(input, node("span", "", skin.name));
    $("horse-swatches").append(label);
  }
}

function lengthLabel(meters) {
  return meters >= 1000 && meters % 1000 === 0 ? `${meters / 1000}km` : `${meters}m`;
}

function previewHorse() {
  const canvas = $("horse-preview");
  const skin = pickedSkin();
  canvas.setAttribute("aria-label", `${DERBY_SKINS[skin].label} 미리보기`);
  drawDerbyHorse(canvas.getContext("2d"), DERBY_SKINS[skin].silk, 0, false, skin);
}

const trackViews = [];
const studentHorse = { canvas: $("student-horse"), ctx: $("student-horse").getContext("2d"), phase: 0 };
const visible = new WeakSet();
const watcher = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) visible.add(entry.target);
    else visible.delete(entry.target);
  }
});

function addLane(index, horseName, teamMode) {
  const team = styleFor(index);
  const lane = node("div", "lane");
  colorize(lane, team);
  const runner = node("div", "runner");
  const name = node("strong", "", horseName);
  const horse = node("span", "horse-picture");
  horse.setAttribute("aria-hidden", "true");
  const canvas = node("canvas");
  canvas.width = 200;
  canvas.height = 116;
  horse.append(canvas);
  runner.append(name, horse);
  lane.append(node("span", "lane-badge", index + 1), runner);
  $("lanes").append(lane);
  const row = node("div", "team");
  colorize(row, team);
  const input = teamMode ? node("input") : null;
  const count = node("span");
  if (input) {
    input.value = horseName;
    input.maxLength = 14;
    input.setAttribute("aria-label", `${index + 1}팀 말 별명`);
    input.addEventListener("input", () => { name.textContent = input.value.trim() || horseName; });
    row.append(input);
  } else {
    row.append(node("strong", "", horseName));
  }
  row.append(count);
  if (state.view !== "demo") $("teams").append(row);
  const ctx = canvas.getContext("2d");
  drawDerbyHorse(ctx, team.color);
  watcher.observe(canvas);
  trackViews.push({ lane, runner, name, input, count, row, canvas, ctx, phase: 0 });
}

function syncLanes(room) {
  if (room.mode !== state.layout) {
    trackViews.forEach(view => watcher.unobserve(view.canvas));
    $("lanes").replaceChildren();
    $("teams").replaceChildren();
    trackViews.length = 0;
    state.layout = room.mode;
  }
  for (let index = trackViews.length; index < room.names.length; index++) {
    addLane(index, room.names[index], isTeam(room));
  }
  $("track-scroll").classList.toggle("many-lanes", room.names.length > 6);
}

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let lastDraw = 0;
function paint(now) {
  requestAnimationFrame(paint);
  if (now - lastDraw < 31) return;
  const dt = Math.min(.12, (now - lastDraw) / 1000);
  lastDraw = now;
  const r = state.room;
  if (!r) return;
  const racing = isActive(r) && Date.parse(r.starts_at) <= Date.now();
  const draw = (view, index, power, skin) => {
    const moving = racing && !reducedMotion.matches && power > .025 && r.finish[index] === null;
    if (!moving && !view.moving && view.colorIndex === index && view.skin === skin) return;
    view.moving = moving;
    view.colorIndex = index;
    view.skin = skin;
    view.phase += (7 + 12 * power) * dt;
    drawDerbyHorse(view.ctx, styleFor(index).color, view.phase, moving, skin);
  };
  if (state.view === "student" && state.player) {
    const index = state.player.team - 1;
    draw(studentHorse, index, state.power, state.player.skin);
  } else {
    trackViews.forEach((view, index) => { if (visible.has(view.canvas)) draw(view, index, r.power[index], r.skins?.[index]); });
  }
}
requestAnimationFrame(paint);

function order(room) {
  const sorted = room.finish.map((seconds, index) => ({
    seconds: isWarmup(room) ? null : seconds, index, distance: Math.floor(room.distance[index] * 10) / 10,
  })).filter(entry => room.counts[entry.index] > 0)
    .sort((a,b) => (a.seconds ?? Infinity) - (b.seconds ?? Infinity) || b.distance - a.distance || a.index - b.index);
  return sorted.map((entry, index) => {
    const rank = sorted.findIndex(other => entry.seconds === null
      ? other.seconds === null && entry.distance === other.distance
      : other.seconds !== null && entry.seconds.toFixed(2) === other.seconds.toFixed(2)) + 1;
    return { ...entry, rank: rank || index + 1 };
  });
}

function resultTime(entry, room) {
  if (isWarmup(room)) return `${entry.distance.toFixed(1)}m`;
  return entry.seconds === null ? `미완주 · ${entry.distance.toFixed(1)}m` : `${entry.seconds.toFixed(2)}초`;
}

function showResults(room, results) {
  const finishes = results.filter(entry => entry.rank <= 3 && (isWarmup(room) ? entry.distance > 0 : entry.seconds !== null));
  $("medals").replaceChildren(...finishes.map(entry => {
    const medal = node("li", `medal medal-${entry.rank}`);
    colorize(medal, styleFor(entry.index));
    const icon = node("span", "medal-icon", ["🥇", "🥈", "🥉"][entry.rank - 1]);
    icon.setAttribute("aria-hidden", "true");
    medal.append(icon, node("span", "medal-rank", `${entry.rank}위`),
      node("strong", "", room.names[entry.index]), node("span", "medal-time", resultTime(entry, room)));
    return medal;
  }));
  $("medals").hidden = finishes.length === 0;
  $("ranking-rows").replaceChildren(...results.map(entry => {
    const row = node("tr");
    colorize(row, styleFor(entry.index));
    row.append(node("td", "place", `${entry.rank}위`), node("th", "rank-name", room.names[entry.index]),
      node("td", "record", resultTime(entry, room)));
    row.children[1].scope = "row";
    return row;
  }));
}

function renderBroadcast(room, seconds, results, countdown) {
  const active = room.counts.map((count, index) => count > 0 ? index : -1).filter(index => index >= 0);
  const racers = active.sort((a,b) => (room.finish[a] ?? Infinity) - (room.finish[b] ?? Infinity) ||
    room.distance[b] - room.distance[a] || a - b);
  const first = racers[0];
  const started = room.phase !== "lobby" && countdown <= 0;
  const course = room.distance_m ?? COURSE_METERS;
  const left = started ? Math.ceil(course - (room.distance[first] ?? 0)) : course;
  const racing = isActive(room);
  const warmup = isWarmup(room);
  const practice = room.phase === "practice";
  const sprint = racing && started && (warmup ? !practice && seconds >= room.limit - 5 : left <= 100);
  const done = room.phase === "done";
  if (state.currentRound !== room.round || room.phase === "lobby") {
    state.currentRound = room.round;
    state.previousLeader = -1;
    state.leadChangeAt = -Infinity;
  }
  const changedLead = started && racing && state.previousLeader !== -1 && first !== state.previousLeader;
  if (changedLead) state.leadChangeAt = seconds;
  let headline = state.view === "demo" ? "마이크를 켜고, 출발하면 목소리로 달려 보세요." : "학생들이 마이크를 켜면 출발하세요.";
  if (countdown > 0) {
    headline = warmup ? practice ? "편하게 목소리를 낼 준비를 해요." : "연습 끝! 말이 출발선으로 돌아왔어요." : "출발 게이트가 열립니다.";
  } else if (done) {
    const winner = results[0];
    const tied = results[1]?.rank === 1 && results[1]?.seconds !== null;
    if (warmup) {
      headline = winner?.distance > 0 ? results[1]?.rank === 1 ? "목풀기 완료! 공동 우승" : `목풀기 완료! ${room.names[winner.index]} 팀 우승` : "목풀기 경기 종료";
    } else {
      headline = winner?.seconds != null ? tied ? "사진 판정 끝, 공동 우승!" : `${room.names[winner.index]} 우승!` : "시간 종료 · 완주한 말이 없어요.";
    }
  } else if (practice) {
    headline = "마이크 가까이에서 편하게 ‘아—’라고 해보세요.";
  } else if (warmup && racing) {
    headline = sprint ? "마지막 5초! 함께 구호를 말해요." : "우리 팀 구호를 함께 말해요!";
  } else if (racing && seconds < .7) {
    headline = "출발!";
  } else if (sprint) {
    headline = left === 0 ? "선두 결승 통과! 나머지 팀이 달리고 있어요." :
      seconds - state.leadChangeAt < 1.35 ? `막판 추월! ${room.names[first]} 선두` :
      racers.length > 1 && room.distance[first] - room.distance[racers[1]] < 7 ? "막판 접전! 결승까지 100m 안쪽" : "마지막 100m! 끝까지 응원하세요.";
  } else if (racing) {
    headline = seconds - state.leadChangeAt < 1.35 ? `${room.names[first]} 추월! 선두 교체` :
      room.power.some(power => power > 0) ? `${room.names[first]} 선두 질주 중` : "마이크에 목소리를 내면 말이 달려요.";
  }
  if (started) state.previousLeader = first;
  showText($("leader"), started && first !== undefined && left < course ? room.names[first] : "대기 중");
  showText($("leader-distance"), lengthLabel(left));
  showText($("race-clock"), `${Math.max(0, (room.limit ?? RACE_SECONDS) - seconds).toFixed(1)}초`);
  showText($("race-call"), headline);
  $("stadium").classList.toggle("final-stretch", sprint);
  $("stadium").classList.toggle("race-over", done);
  document.querySelector(".host-grid").classList.toggle("racing", racing || done);
  trackViews.forEach((view, index) => view.runner.classList.toggle("leading", started && first === index));
}

function render() {
  const r = state.room;
  if (!r) return;
  const demo = state.view === "demo";
  const countdown = isActive(r) ? Math.ceil((Date.parse(r.starts_at) - Date.now()) / 1000) : 0;
  if (state.view === "student") {
    renderStudent(r, countdown);
    return;
  }
  syncLanes(r);
  const team = isTeam(r);
  const warmup = isWarmup(r);
  $("board-mode").textContent = demo ? "마이크 연습" : warmup ? "목풀기 팀전 · 교사용 경기 화면" : team ? "팀전 · 교사용 경기 화면" : "개인전 · 교사용 경기 화면";
  const total = r.counts.reduce((sum, count) => sum + count, 0);
  const enough = demo ? !!state.mic : r.counts.filter(count => count > 0).length >= 2;
  const results = order(r);
  showText($("course-length"), warmup ? r.phase === "practice" ? "10초 연습" : r.phase === "lobby" ? "10초 연습 + 30초 팀전" : "30초 팀전" : `${lengthLabel(r.distance_m ?? COURSE_METERS)} 더비`);
  $("head-count").textContent = demo ? "목소리로 가속" : `${total}명 참가`;
  showText($("phase"), r.phase === "done" ? "경기 종료" : countdown > 0 ? "출발 준비" : r.phase === "practice" ? "연습 중" : r.phase === "race" ? "경주 중" : "참가 대기");
  const raceStart = Date.parse(r.starts_at);
  const endedAt = Date.parse(r.ended_at);
  const seconds = r.phase === "done" && Number.isFinite(endedAt) ? Math.max(0, (endedAt - raceStart) / 1000) :
    Number.isFinite(raceStart) ? Math.max(0,(Date.now() - raceStart) / 1000) : 0;
  const launching = isActive(r) && countdown <= 0 && seconds < .63;
  $("countdown").hidden = countdown <= 0 && !launching;
  $("countdown").classList.toggle("launch", launching);
  if (countdown > 0 || launching) showText($("countdown"), launching ? "GO!" : String(countdown));
  $("lanes").classList.toggle("running", isActive(r) && countdown <= 0);
  $("start").disabled = r.phase !== "lobby" || !enough || state.startPending;
  $("start").hidden = r.phase !== "lobby";
  showText($("start"), warmup ? "10초 연습 시작" : "출발!");
  $("reset").hidden = r.phase === "lobby";
  $("reset").textContent = r.phase === "done" ? "다음 경기" : "경기 중단";
  $("reset").disabled = state.startPending;
  $("roster-title").textContent = team ? "출전 팀" : "출전 명단";
  $("host-hint").textContent = enough ? "학생들이 준비되면 출발하세요." : team ? "2팀 이상 참가하면 출발할 수 있어요." : "2명 이상 참가하면 출발할 수 있어요.";
  renderBroadcast(r, seconds, results, countdown);
  trackViews.forEach((view, index) => {
    view.lane.classList.toggle("empty", r.counts[index] === 0);
    view.runner.classList.toggle("finished", r.finish[index] !== null || r.counts[index] === 0);
    view.runner.style.setProperty("--position", r.distance[index] / (r.distance_m ?? COURSE_METERS));
    view.runner.style.setProperty("--speed", r.power[index]);
    showText(view.name, r.phase === "lobby" && view.input ? view.input.value.trim() || r.names[index] : r.names[index]);
    if (view.input) view.input.disabled = r.phase !== "lobby";
    showText(view.count, team ? `${r.counts[index]}명` : `${index + 1}번`);
  });
  if (r.phase === "done" && $("podium").hidden) showResults(r, results);
  $("podium").hidden = r.phase !== "done";
  $("track").hidden = $("track-foot").hidden = $("broadcast").hidden = r.phase === "done";
  $("practice-input").hidden = !demo || r.phase === "done";
}

function renderStudent(r, countdown) {
  const player = state.player;
  const team = isTeam(r);
  const warmup = isWarmup(r);
  showText($("student-mode"), warmup ? "목풀기 팀전" : team ? "팀전" : "개인전");
  $("horse-pick-hint").hidden = !team;
  $("join").disabled = r.phase !== "lobby";
  $("join-notice").textContent = r.phase === "lobby" ?
    team ? "닉네임을 입력하면 팀이 자동으로 정해져요." : "닉네임을 입력하면 내 말이 출전해요." :
    "선생님이 다음 경기를 열면 참가할 수 있어요.";
  if (!player) return;
  const index = player.team - 1;
  const myDistance = Math.floor(r.distance[index]);
  $("student-title").textContent = team ? `${r.names[index]} 팀` : `${r.names[index]}의 말`;
  $("my-name").textContent = player.nickname;
  const course = r.distance_m ?? COURSE_METERS;
  $("my-progress-label").textContent = `${team ? "우리" : "내"} 말 ${myDistance}m / ${lengthLabel(course)}`;
  $("my-progress").max = course;
  $("my-progress").value = myDistance;
  let phase = "출발 대기";
  if (r.phase === "practice") phase = countdown > 0 ? `${countdown}초 후 연습` : "연습 · 편하게 ‘아—’";
  if (r.phase === "race") phase = countdown > 0 ? `${countdown}초 후 출발` : warmup ? "본경기 · 팀 구호 말하기" : "응원 시작!";
  if (r.phase === "done") {
    const result = order(r).find(entry => entry.index === index);
    phase = result ? `${result.rank}위 · ${resultTime(result, r)}` : "경기 종료";
  }
  showText($("my-phase"), phase);
  $("mic").disabled = r.phase === "done";
}

async function rpc(name, params) {
  return requestRoom(apiUrl, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op: name, ...params }),
  });
}

async function requestRoom(url, options) {
  const response = await fetch(url, { ...options, cache: "no-store", signal: AbortSignal.timeout(12000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function applyRoom(room) {
  if (!room || room.code !== state.room?.code || Number(room.revision) <= Number(state.room.revision)) return;
  room.finish = room.finish.map(value => value !== null && Number.isFinite(Number(value)) ? Number(value) : null);
  const wasActive = isActive(state.room);
  state.room = room;
  if (wasActive && !isActive(room)) stopMic();
  render();
}

async function fetchRoom(code) {
  const url = new URL(apiUrl);
  url.searchParams.set("code", code);
  return requestRoom(url);
}

function watchRoom(code) {
  const refresh = async () => {
    if (state.room?.code !== code) return;
    try {
      if ((state.view === "host" && isActive(state.room)) || (state.view === "student" && state.sending)) return;
      applyRoom(await fetchRoom(code));
      if (state.notices === "연결이 끊겼어요. 다시 연결하는 중입니다.") notice("");
    } catch (error) {
      notice(error.message === "ROOM_MISSING" ? messageFor(error) : "연결이 끊겼어요. 다시 연결하는 중입니다.");
    } finally {
      state.watchTimer = setTimeout(refresh, isActive(state.room) ? 900 : 1450);
    }
  };
  state.watchTimer = setTimeout(refresh, 400);
}

async function createRoom() {
  const button = $("create");
  button.disabled = true;
  button.textContent = "방 여는 중…";
  $("connection-note").hidden = true;
  try {
    state.hostKey = keyFor("voice-derby-host");
    const mode = document.querySelector('input[name="race-mode"]:checked').value;
    const roomKey = `voice-derby-room-${mode}`;
    state.room = await rpc("create", { p_secret: state.hostKey, p_code: storage("get", roomKey), p_mode: mode });
    storage("set", roomKey, state.room.code);
    selectView("host");
    showInvite(state.room.code);
    watchRoom(state.room.code);
    render();
  } catch (error) {
    $("connection-note").textContent = messageFor(error);
    $("connection-note").hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = "교사용 방 만들기";
  }
}

async function openStudent(code) {
  selectView("student");
  $("join").disabled = true;
  try {
    state.room = await fetchRoom(code);
    state.peerKey = keyFor(`voice-derby-student-${code}`);
    const savedName = storage("get", `voice-derby-name-${code}`);
    if (savedName) await joinStudent(savedName);
    watchRoom(code);
    render();
  } catch (error) {
    notice(messageFor(error));
  }
}

async function joinStudent(nickname) {
  if (!state.room || !state.peerKey) return;
  $("join").disabled = true;
  notice("");
  try {
    const players = await rpc("join", {
      p_code: state.room.code, p_secret: state.peerKey, p_nickname: nickname, p_skin: pickedSkin(),
    });
    state.player = players[0];
    storage("set", `voice-derby-name-${state.room.code}`, state.player.nickname);
    $("join-form").hidden = true;
    $("controller").hidden = false;
    render();
  } catch (error) {
    notice(messageFor(error));
  } finally {
    $("join").disabled = state.room.phase !== "lobby";
  }
}

async function hostAction(action) {
  if (state.startPending || (action === "start" && state.room.phase !== "lobby")) return;
  state.startPending = true;
  render();
  try {
    notice("");
    const params = { p_code: state.room.code, p_secret: state.hostKey, p_action: action };
    if (action === "start" && isTeam(state.room)) {
      params.p_names = trackViews.map((view, index) => view.input.value.trim() || byTeam[index].name);
    }
    applyRoom(await rpc("host", params));
  } catch (error) {
    notice(messageFor(error));
  } finally {
    state.startPending = false;
    render();
  }
}

function makeDemo() {
  selectView("demo");
  state.room = {
    code: "DEMO", mode: "solo", phase: "lobby", round: 0, starts_at: null, limit: RACE_SECONDS, distance_m: COURSE_METERS,
    names: ["내 말"], counts: [1], power: [0], distance: [0], finish: [null],
  };
  $("mic").disabled = false;
  render();
}

function runDemo(now, dt) {
  const r = state.room;
  if (r.phase !== "race" || Date.parse(r.starts_at) > now) return;
  const elapsed = Math.max(0, (now - Date.parse(r.starts_at)) / 1000);
  r.power[0] = state.power;
  const speed = 24 * r.power[0] ** .85;
  const remaining = r.distance_m - r.distance[0];
  if (speed * dt >= remaining) r.finish[0] = Math.max(0, elapsed - dt + remaining / speed);
  r.distance[0] = Math.min(r.distance_m, r.distance[0] + speed * dt);
  if (r.finish[0] !== null || elapsed >= r.limit) {
    r.phase = "done";
    r.power[0] = 0;
    r.ended_at = new Date(Date.parse(r.starts_at) + 1000 * (r.finish[0] ?? r.limit)).toISOString();
    stopMic();
  }
}

function halt(source) {
  source?.stream?.getTracks().forEach(track => track.stop());
  if (source?.context && source.context.state !== "closed") void source.context.close().catch(() => {});
}

function stopMic(message = DEFAULT_MIC_HINT) {
  halt(state.mic);
  halt(state.micPending);
  state.mic = null;
  state.micPending = null;
  state.power = 0;
  $("mic").textContent = "마이크 켜기";
  $("student-hint").textContent = message;
  $("volume").value = 0;
  showText($("volume-text"), "0%");
  if (state.view === "demo") render();
}

async function toggleMic() {
  if (state.mic || state.micPending) return stopMic();
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !Context) {
    return stopMic("이 브라우저에서 마이크를 열 수 없어요. Chrome 또는 Safari에서 다시 열어 주세요.");
  }
  const request = {};
  state.micPending = request;
  $("mic").textContent = "연결 취소";
  try {
    request.context = new Context();
    const resume = request.context.resume().catch(() => {});
    request.stream = await navigator.mediaDevices.getUserMedia({
      audio: { autoGainControl: false, noiseSuppression: true, echoCancellation: true },
    });
    await resume;
    if (state.micPending !== request) return halt(request);
    if (request.context.state !== "running") throw new Error("inactive microphone");
    const analyser = request.context.createAnalyser();
    analyser.fftSize = 2048;
    const source = request.context.createMediaStreamSource(request.stream);
    const high = request.context.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = 115;
    const low = request.context.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 3400;
    source.connect(high).connect(low).connect(analyser);
    state.mic = {
      ...request, analyser, source, high, low, samples: new Float32Array(analyser.fftSize),
      calibratedAt: performance.now() + 630, ambient: [], floor: .004,
    };
    for (const track of request.stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (state.mic?.stream === request.stream) stopMic("마이크 연결이 끊겼어요. 다시 켜 주세요.");
      });
    }
    state.micPending = null;
    $("mic").textContent = "마이크 끄기";
    $("student-hint").textContent = "주변 소리를 확인하는 중이에요. 잠깐 조용히 있어 주세요.";
    if (state.view === "demo") render();
  } catch {
    if (state.micPending === request) stopMic("브라우저의 마이크 권한을 허용한 뒤 다시 켜 주세요.");
  }
}

function sample() {
  const now = performance.now();
  const dt = Math.min(.3, (now - state.lastSample) / 1000);
  state.lastSample = now;
  if (state.view !== "demo" && (state.view !== "student" || !state.player)) return;
  let volume = 0;
  if (state.mic) {
    const mic = state.mic;
    const { analyser, samples } = mic;
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const value of samples) energy += value * value;
    const rms = Math.sqrt(energy / samples.length);
    if (now < mic.calibratedAt) {
      mic.ambient.push(rms);
    } else {
      if (mic.ambient.length) {
        mic.ambient.sort((a,b) => a - b);
        mic.floor = Math.max(.004, Math.min(.015, mic.ambient[Math.floor(mic.ambient.length / 3)] * 1.55));
        mic.ambient.length = 0;
        $("student-hint").textContent = "목소리를 내고 게이지가 올라가는지 확인하세요.";
      }
      const sensitivity = Number($("sensitivity").value);
      const gain = 8 * 2 ** (sensitivity / 27);
      volume = clamp((rms - mic.floor) * gain);
    }
  }
  state.power += (volume - state.power) * (1 - Math.exp(-dt * (volume > state.power ? 13 : 16)));
  if (state.power < .035) state.power = 0;
  $("volume").value = state.power;
  $("volume-text").textContent = `${Math.round(state.power * 100)}%`;
  const room = state.room;
  if (state.view === "demo" || !isActive(room) || Date.parse(room.starts_at) > Date.now() || state.sending) return;
  const power = state.power;
  const goesSilent = !power && state.lastSentPower > 0;
  if (now - state.lastPulse < (goesSilent ? 230 : 900)) return;
  if (!power && !state.lastSentPower) return;
  state.sending = true;
  state.lastPulse = now;
  void rpc("pulse", { p_code: room.code, p_secret: state.peerKey, p_round: room.round, p_power: power })
    .then(updated => { state.lastSentPower = power; applyRoom(updated); })
    .catch(() => {}).finally(() => { state.sending = false; });
}

setInterval(sample, 45);
setInterval(async () => {
  const r = state.room;
  if (!r) return;
  if (state.view === "demo" && r.phase === "race") {
    const now = Date.now();
    const dt = Math.min(.35, Math.max(0, (now - (state.lastDemo ?? now)) / 1000));
    state.lastDemo = now;
    runDemo(now, dt);
    render();
    return;
  }
  if (isActive(r)) render();
  if (state.view !== "host" || !isActive(r) || state.ticking || state.startPending ||
      performance.now() - state.lastTick < 850) return;
  state.ticking = true;
  state.lastTick = performance.now();
  try {
    applyRoom(await rpc("host", { p_code: r.code, p_secret: state.hostKey, p_action: "tick" }));
    if (state.notices === "연결이 끊겼어요. 다시 연결하는 중입니다.") notice("");
  } catch {
    notice("연결이 끊겼어요. 다시 연결하는 중입니다.");
  } finally {
    state.ticking = false;
  }
}, 250);

$("create").addEventListener("click", createRoom);
$("demo").addEventListener("click", makeDemo);
if (document.fullscreenEnabled) {
  $("fullscreen").hidden = false;
  $("fullscreen").addEventListener("click", () => {
    void $("stadium").requestFullscreen().catch(() => notice("이 브라우저에서 전체화면으로 전환할 수 없어요."));
  });
}
$("home").addEventListener("click", () => { location.href = new URL(location.pathname, location.href).href; });
$("start").addEventListener("click", () => {
  if (state.view !== "demo") return void hostAction("start");
  state.room.phase = "race";
  state.room.round++;
  state.room.starts_at = new Date(Date.now() + 3000).toISOString();
  state.lastDemo = Date.now();
  render();
});
$("reset").addEventListener("click", () => state.view === "demo" ? makeDemo() : void hostAction("reset"));
$("copy").addEventListener("click", async () => {
  const url = roomUrl(state.room.code);
  try {
    await navigator.clipboard.writeText(url);
    notice("참가 링크를 복사했어요.");
  } catch {
    notice(`참가 링크 ${url}`);
  }
});
$("code-form").addEventListener("submit", event => {
  event.preventDefault();
  const code = $("room-code").value.trim().toUpperCase();
  if (ROOM_PATTERN.test(code)) location.href = roomUrl(code);
  else notice("방 코드 8자리를 확인해 주세요.");
});
$("join-form").addEventListener("submit", event => {
  event.preventDefault();
  void joinStudent($("nickname").value);
});
$("horse-picker").addEventListener("change", previewHorse);
addSkinChoices();
previewHorse();
$("mic").addEventListener("click", toggleMic);
window.addEventListener("pagehide", () => {
  stopMic();
  clearTimeout(state.watchTimer);
});
const logo = document.querySelector(".mascot img");
if (logo.complete && logo.naturalWidth) logo.parentElement.classList.add("ready");
else logo.addEventListener("load", () => logo.parentElement.classList.add("ready"));
const route = new URL(location.href).searchParams.get("room")?.trim().toUpperCase();
if (route && ROOM_PATTERN.test(route)) void openStudent(route);
else if (route) notice("방 코드 8자리를 확인해 주세요.");
