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
  demoTaps: [0,0,0,0], lastDemo: null, mic: null, micPending: null, power: 0, tap: 0,
  lastSample: performance.now(), lastPulse: 0, lastTick: 0, lastSentPower: 0, notices: "",
  audio: null, sound: false, lastCue: "", previousLeader: -1, leadChangeAt: -Infinity, currentRound: null,
};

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
    NEED_TEAMS: "2팀 이상 참가하면 출발할 수 있어요.",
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

const trackViews = byTeam.map((team, index) => {
  const lane = node("div", "lane");
  colorize(lane, team);
  const runner = node("div", "runner");
  const name = node("strong", "", team.name);
  const horse = node("span", "horse-picture");
  horse.setAttribute("aria-hidden", "true");
  const image = node("img");
  image.src = "./mascot.png";
  image.alt = "";
  horse.append(image);
  runner.append(name, horse);
  lane.append(node("span", "lane-badge", index + 1), runner);
  $("lanes").append(lane);
  const row = node("div", "team");
  colorize(row, team);
  const input = node("input");
  input.value = team.name;
  input.maxLength = 14;
  input.setAttribute("aria-label", `${index + 1}팀 말 별명`);
  input.addEventListener("input", () => { name.textContent = input.value.trim() || team.name; });
  const count = node("span", "", "0명");
  const boost = node("button", "secondary", "응원");
  boost.type = "button";
  colorize(boost, team);
  boost.addEventListener("click", () => { state.demoTaps[index] = Math.min(1, state.demoTaps[index] + .28); });
  $("demo-controls").append(boost);
  const progress = node("progress");
  progress.max = 1;
  progress.value = 0;
  progress.setAttribute("aria-label", `${index + 1}팀 응원 힘`);
  row.append(input, count, progress);
  $("teams").append(row);
  return { lane, runner, name, input, count, row, boost, progress };
});

function order(room) {
  return room.finish.map((seconds, index) => ({ seconds, index }))
    .filter(entry => Number.isFinite(entry.seconds))
    .sort((a, b) => a.seconds - b.seconds || a.index - b.index);
}

function position(results, seconds) {
  return results.findIndex(entry => Math.abs(entry.seconds - seconds) < .005) + 1;
}

function soundCue(cue) {
  if (!state.sound || state.audio?.state !== "running") return;
  const notes = cue === "done" ? [392, 523, 659, 784] : cue === "launch" ? [698, 932] : cue === "stretch" ? [440, 554] : [330];
  const context = state.audio;
  notes.forEach((frequency, index) => {
    const start = context.currentTime + index * .1;
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = frequency;
    envelope.gain.setValueAtTime(.001, start);
    envelope.gain.exponentialRampToValueAtTime(.065, start + .025);
    envelope.gain.exponentialRampToValueAtTime(.001, start + .15);
    oscillator.connect(envelope).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + .16);
  });
}

function renderBroadcast(room, seconds, results, countdown) {
  const active = room.counts.map((count, index) => count > 0 ? index : -1).filter(index => index >= 0);
  const racers = active.sort((a,b) => (room.finish[a] ?? Infinity) - (room.finish[b] ?? Infinity) ||
    room.distance[b] - room.distance[a] || a - b);
  const first = racers[0];
  const started = room.phase !== "lobby" && countdown <= 0;
  const left = started ? Math.ceil(200 - (room.distance[first] ?? 0)) : 200;
  const racing = room.phase === "race";
  const sprint = racing && started && left <= 50;
  const done = room.phase === "done";
  if (state.currentRound !== room.round || room.phase === "lobby") {
    state.currentRound = room.round;
    state.previousLeader = -1;
    state.leadChangeAt = -Infinity;
    state.lastCue = "";
  }
  const changedLead = started && racing && state.previousLeader !== -1 && first !== state.previousLeader;
  if (changedLead) state.leadChangeAt = seconds;
  let headline = state.view === "demo" ? "응원 버튼을 연타해 원하는 말을 가속하세요." : "학생들이 준비되면 출발하세요.";
  let cue = "";
  if (countdown > 0) {
    headline = "출발 게이트가 열립니다.";
    cue = `count-${countdown}`;
  } else if (done) {
    const winner = results[0];
    const tied = winner && results[1] && position(results, results[1].seconds) === 1;
    headline = winner ? tied ? "사진 판정 끝, 공동 우승!" : `${room.names[winner.index]} 우승!` : "경기 종료";
    cue = "done";
  } else if (racing && seconds < .7) {
    headline = "출발!";
    cue = "launch";
  } else if (sprint) {
    headline = left === 0 ? "선두 결승 통과! 나머지 팀이 달리고 있어요." :
      seconds - state.leadChangeAt < 1.35 ? `막판 추월! ${room.names[first]} 선두` :
      racers.length > 1 && room.distance[first] - room.distance[racers[1]] < 7 ? "막판 접전! 결승까지 50m 안쪽" : "마지막 50m! 끝까지 응원하세요.";
    cue = "stretch";
  } else if (racing) {
    headline = seconds - state.leadChangeAt < 1.35 ? `${room.names[first]} 추월! 선두 교체` : `${room.names[first]} 선두 질주 중`;
  }
  if (started) state.previousLeader = first;
  if (cue && cue !== state.lastCue) {
    soundCue(cue);
    state.lastCue = cue;
  }
  showText($("leader"), started && first !== undefined ? room.names[first] : "대기 중");
  showText($("leader-distance"), `${left}m`);
  showText($("race-clock"), `${seconds.toFixed(1)}초`);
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
  const countdown = r.phase === "race" ? Math.ceil((Date.parse(r.starts_at) - Date.now()) / 1000) : 0;
  if (state.view === "student") {
    renderStudent(r, countdown);
    return;
  }
  $("board-mode").textContent = demo ? "연습 경기" : "교사용 경기 화면";
  const total = r.counts.reduce((sum, count) => sum + count, 0);
  const enough = r.counts.filter(count => count > 0).length >= 2;
  const results = order(r);
  $("head-count").textContent = demo ? "응원 버튼으로 가속" : `${total}명 참가`;
  showText($("phase"), r.phase === "done" ? "결승 도착" : countdown > 0 ? "출발 준비" : r.phase === "race" ? "경주 중" : "참가 대기");
  const raceStart = Date.parse(r.starts_at);
  const seconds = r.phase === "done" && results.length ? results.at(-1).seconds :
    Number.isFinite(raceStart) ? Math.max(0,(Date.now() - raceStart) / 1000) : 0;
  const launching = r.phase === "race" && countdown <= 0 && seconds < .63;
  $("countdown").hidden = countdown <= 0 && !launching;
  $("countdown").classList.toggle("launch", launching);
  if (countdown > 0 || launching) showText($("countdown"), launching ? "GO!" : String(countdown));
  $("lanes").classList.toggle("running", r.phase === "race" && countdown <= 0);
  $("start").disabled = r.phase !== "lobby" || !enough || state.startPending;
  $("start").hidden = r.phase !== "lobby";
  $("reset").hidden = r.phase === "lobby";
  $("reset").textContent = r.phase === "done" ? "다음 경기" : "경기 중단";
  $("reset").disabled = state.startPending;
  $("host-hint").textContent = demo ? "각 팀의 응원 버튼을 여러 번 눌러 보세요." : enough ? "학생들이 준비되면 출발하세요." : "2팀 이상 참가하면 출발할 수 있어요.";
  $("demo-controls").hidden = !demo || r.phase === "done";
  renderBroadcast(r, seconds, results, countdown);
  trackViews.forEach((view, index) => {
    view.lane.classList.toggle("empty", r.counts[index] === 0);
    view.runner.classList.toggle("finished", r.finish[index] !== null || r.counts[index] === 0);
    view.runner.style.setProperty("--position", r.distance[index] / 200);
    view.runner.style.setProperty("--speed", r.power[index]);
    view.name.textContent = r.phase === "lobby" ? view.input.value.trim() || r.names[index] : r.names[index];
    view.input.disabled = r.phase !== "lobby";
    view.count.textContent = `${r.counts[index]}명`;
    view.count.hidden = demo;
    showText(view.boost, `${r.names[index]} 응원`);
    view.progress.value = r.power[index];
  });
  if (r.phase === "done" && $("podium").hidden) {
    $("podium").replaceChildren(...results.map(entry => {
      const li = node("li");
      colorize(li, byTeam[entry.index]);
      li.append(node("span", "", `${position(results, entry.seconds)}위 ${r.names[entry.index]}`),
        node("time", "", `${entry.seconds.toFixed(2)}초`));
      return li;
    }));
  }
  $("podium").hidden = r.phase !== "done";
}

function renderStudent(r, countdown) {
  const player = state.player;
  $("join").disabled = r.phase !== "lobby";
  $("join-notice").textContent = r.phase === "lobby" ? "닉네임을 입력하면 팀이 자동으로 정해져요." : "선생님이 다음 경기를 열면 참가할 수 있어요.";
  if (!player) return;
  const index = player.team - 1;
  const myDistance = Math.floor(r.distance[index]);
  $("student-title").textContent = `${r.names[index]} 팀`;
  $("my-name").textContent = player.nickname;
  $("my-progress-label").textContent = `우리 말 ${myDistance} / 200m`;
  $("my-progress").value = myDistance;
  let phase = "출발 대기";
  if (r.phase === "race") phase = countdown > 0 ? `${countdown}초 후 출발` : "응원 시작!";
  if (r.phase === "done") phase = `경기 종료 · ${position(order(r), r.finish[index])}위`;
  showText($("my-phase"), phase);
  $("mic").disabled = r.phase === "done";
  $("tap").disabled = r.phase === "done";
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
  const oldPhase = state.room.phase;
  state.room = room;
  if (oldPhase !== room.phase && room.phase !== "race") {
    state.tap = 0;
    if (room.phase === "done" || oldPhase === "race") stopMic();
  }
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
      if ((state.view === "host" && state.room.phase === "race") || (state.view === "student" && state.sending)) return;
      applyRoom(await fetchRoom(code));
      if (state.notices === "연결이 끊겼어요. 다시 연결하는 중입니다.") notice("");
    } catch (error) {
      notice(error.message === "ROOM_MISSING" ? messageFor(error) : "연결이 끊겼어요. 다시 연결하는 중입니다.");
    } finally {
      state.watchTimer = setTimeout(refresh, state.room.phase === "race" ? 900 : 1450);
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
    state.room = await rpc("create", { p_secret: state.hostKey, p_code: storage("get", "voice-derby-room") });
    storage("set", "voice-derby-room", state.room.code);
    selectView("host");
    trackViews.forEach((view, index) => { view.input.value = state.room.names[index]; });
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
    const players = await rpc("join", { p_code: state.room.code, p_secret: state.peerKey, p_nickname: nickname });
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
    if (action === "start") params.p_names = trackViews.map((view, index) => view.input.value.trim() || byTeam[index].name);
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
    code: "DEMO", phase: "lobby", round: 0, starts_at: null,
    names: byTeam.map(team => team.name), counts: [1,1,1,1],
    power: [0,0,0,0], distance: [0,0,0,0], finish: [null,null,null,null],
  };
  state.demoTaps.fill(0);
  state.lastCue = "";
  render();
}

function runDemo(now, dt) {
  const r = state.room;
  if (r.phase !== "race" || Date.parse(r.starts_at) > now) return;
  const elapsed = Math.max(0, (now - Date.parse(r.starts_at)) / 1000);
  state.demoTaps.forEach((tap, index) => {
    state.demoTaps[index] = Math.max(0, tap - dt * .68);
    r.power[index] = Math.max(state.demoTaps[index], .24 + .21 * Math.sin(elapsed * (1.15 + index * .04) + index * 2));
    if (r.finish[index] !== null) return;
    const speed = 8 + 14 * r.power[index];
    const remaining = 200 - r.distance[index];
    if (remaining <= speed * dt) r.finish[index] = Math.max(0, elapsed - dt + remaining / speed);
    r.distance[index] = Math.min(200, r.distance[index] + speed * dt);
  });
  if (r.finish.every(value => value !== null)) r.phase = "done";
}

function halt(source) {
  source?.stream?.getTracks().forEach(track => track.stop());
  if (source?.context && source.context.state !== "closed") void source.context.close().catch(() => {});
}

function stopMic(message = "마이크에 말하거나 응원 버튼을 반복해서 눌러 주세요.") {
  halt(state.mic);
  halt(state.micPending);
  state.mic = null;
  state.micPending = null;
  $("mic").textContent = "마이크 켜기";
  $("student-hint").textContent = message;
}

async function toggleMic() {
  if (state.mic || state.micPending) return stopMic();
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !Context) {
    return stopMic("마이크를 사용할 수 없어요. 아래 응원 버튼으로 참가해 주세요.");
  }
  const request = {};
  state.micPending = request;
  $("mic").textContent = "연결 취소";
  try {
    request.context = new Context();
    const resume = request.context.resume().catch(() => {});
    request.stream = await navigator.mediaDevices.getUserMedia({
      audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false },
    });
    await resume;
    if (state.micPending !== request) return halt(request);
    if (request.context.state !== "running") throw new Error("inactive microphone");
    const analyser = request.context.createAnalyser();
    analyser.fftSize = 1024;
    const source = request.context.createMediaStreamSource(request.stream);
    source.connect(analyser);
    state.mic = { ...request, analyser, source, samples: new Float32Array(analyser.fftSize) };
    for (const track of request.stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (state.mic?.stream === request.stream) stopMic("마이크 연결이 끊겼어요. 다시 켜 주세요.");
      });
    }
    state.micPending = null;
    $("mic").textContent = "마이크 끄기";
    $("student-hint").textContent = "게이지가 너무 낮거나 높으면 감도를 조절해 보세요.";
  } catch {
    if (state.micPending === request) stopMic("마이크 권한을 확인하거나 응원 버튼을 눌러 주세요.");
  }
}

function sample() {
  const now = performance.now();
  const dt = Math.min(.3, (now - state.lastSample) / 1000);
  state.lastSample = now;
  if (state.view !== "student" || !state.player) return;
  let volume = 0;
  if (state.mic) {
    const { analyser, samples } = state.mic;
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const value of samples) energy += value * value;
    volume = clamp((Math.sqrt(energy / samples.length) - .003) * 6 * 2 ** (Number($("sensitivity").value) / 25));
  }
  state.tap = Math.max(0, state.tap - dt * .65);
  const target = Math.max(volume, state.tap);
  state.power += (target - state.power) * (1 - Math.exp(-dt * (target > state.power ? 15 : 6)));
  $("volume").value = state.power;
  $("volume-text").textContent = `${Math.round(state.power * 100)}%`;
  $("controller").classList.toggle("cheering", state.power > .2);
  const room = state.room;
  if (room.phase !== "race" || state.sending || now - state.lastPulse < 1250) return;
  const power = state.power < .035 ? 0 : state.power;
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
  }
  if (r.phase === "race") render();
  if (state.view !== "host" || r.phase !== "race" || state.ticking || state.startPending ||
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
$("sound").addEventListener("click", async () => {
  state.sound = !state.sound;
  if (state.sound) {
    const Context = window.AudioContext || window.webkitAudioContext;
    try {
      if (!Context) throw new Error("Unusable audio");
      state.audio ||= new Context();
      await state.audio.resume();
      soundCue("launch");
    } catch {
      state.sound = false;
    }
  }
  $("sound").setAttribute("aria-pressed", String(state.sound));
  $("sound").textContent = state.sound ? "효과음 끄기" : "효과음 켜기";
});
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
  state.room.names = trackViews.map((view, index) => view.input.value.trim() || byTeam[index].name);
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
$("mic").addEventListener("click", toggleMic);
$("tap").addEventListener("click", () => { state.tap = Math.min(1, state.tap + .28); });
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
