import { BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { createHash, randomBytes } from "node:crypto";

const ORIGIN = "https://parkhc2122-cell.github.io";
const MAX_AGE = 8 * 60 * 60 * 1000;
const CODE = /^[A-F0-9]{8}$/;
const SECRET = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const NAMES = ["번개", "바람", "샛별", "구름"];
const SKINS = new Set(["classic", "mint", "berry", "gold", "sky", "cherry", "peach", "night", "snow", "forest", "cocoa", "lemon"]);
const COURSE_METERS = 1000;
const RACE_SECONDS = 150;
const PRACTICE_SECONDS = 10;
const WARMUP_SECONDS = 30;
const MAX_PLAYERS = 48;
const slots = (length, value = 0) => Array(length).fill(value);
const modeOf = room => room.mode ?? "team";
const isWarmup = room => room.mode === "warmup";
const isActive = room => room.phase === "practice" || room.phase === "race";
const hash = key => createHash("sha256").update(key).digest("hex");
const file = code => `voice-derby/rooms/${code}.json`;
const inputFile = (room, playerId) => `voice-derby/inputs/${room.code}/${playerId}.json`;
const asIso = time => time == null ? null : new Date(time).toISOString();
const raceDistance = room => room.distanceM ?? (room.phase === "lobby" ? COURSE_METERS : 200);
const raceLimit = room => room.limit ?? (room.phase === "lobby" ? RACE_SECONDS : 45);

function setStage(room, phase, now) {
  room.phase = phase;
  room.distance.fill(0);
  room.power.fill(0);
  room.finish.fill(null);
  room.endedAt = null;
  if (isWarmup(room)) {
    room.limit = phase === "practice" ? PRACTICE_SECONDS : WARMUP_SECONDS;
    room.distanceM = 24 * room.limit;
  } else {
    room.limit = RACE_SECONDS;
    room.distanceM = COURSE_METERS;
  }
  room.startsAt = phase === "lobby" ? null : now + 3000;
  room.tickAt = room.startsAt;
  if (phase !== "lobby") room.round++;
}

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function read(path) {
  const blob = await get(path, { access: "private", useCache: false, headers: { "Accept-Encoding": "identity" } });
  return blob?.statusCode === 200 ? { data: await new Response(blob.stream).json(), etag: blob.blob.etag } : null;
}

function write(path, data, options) {
  return put(path, JSON.stringify(data), {
    access: "private", contentType: "application/json", addRandomSuffix: false, ...options,
  });
}

function live(entry) {
  return entry && entry.data.createdAt + MAX_AGE > Date.now();
}

function publicRoom(room) {
  return {
    code: room.code, mode: modeOf(room), phase: room.phase, round: room.round, revision: room.revision,
    names: room.names, counts: room.counts, distance: room.distance, power: room.power, finish: room.finish,
    skins: room.skins ?? slots(room.names.length, null),
    starts_at: asIso(room.startsAt), tick_at: asIso(room.tickAt), ended_at: asIso(room.endedAt),
    distance_m: raceDistance(room), limit: raceLimit(room),
  };
}

function name(value) {
  const clean = typeof value === "string" ? value.replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
  if (!clean || [...clean].length > 14) reject(400, "INVALID_NAME");
  return clean;
}

function getKey({ p_secret }) {
  if (typeof p_secret !== "string" || !SECRET.test(p_secret)) reject(400, "INVALID_KEY");
  return hash(p_secret);
}

async function create(body) {
  const host = getKey(body);
  const mode = body.p_mode ?? "team";
  if (!["team", "solo", "warmup"].includes(mode)) reject(400, "INVALID_MODE");
  if (CODE.test(body.p_code ?? "")) {
    const previous = await read(file(body.p_code));
    if (live(previous) && previous.data.host === host && modeOf(previous.data) === mode) return publicRoom(previous.data);
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = randomBytes(4).toString("hex").toUpperCase();
    const names = mode === "solo" ? [] : [...NAMES];
    const room = {
      code, host, mode, createdAt: Date.now(), phase: "lobby", round: 0, revision: 0, names,
      counts: slots(names.length), distance: slots(names.length), power: slots(names.length),
      finish: slots(names.length, null), skins: slots(names.length, null),
      startsAt: null, tickAt: null, endedAt: null, distanceM: COURSE_METERS, limit: RACE_SECONDS, players: {},
    };
    setStage(room, "lobby", Date.now());
    try {
      await write(file(code), room);
      return publicRoom(room);
    } catch (error) {
      if (!/already exists/i.test(error.message)) throw error;
    }
  }
  reject(503, "ROOM_BUSY");
}

function join(room, key, body) {
  const known = room.players[key];
  if (known) return { data: [{ nickname: known.nickname, team: known.team, skin: known.skin ?? null }], changed: false };
  if (room.phase !== "lobby") reject(409, "WAIT_NEXT_RACE");
  const nickname = name(body.p_nickname);
  if (Object.values(room.players).some(player => player.nickname.toLowerCase() === nickname.toLowerCase())) {
    reject(409, "NAME_IN_USE");
  }
  if (Object.keys(room.players).length >= MAX_PLAYERS) reject(409, "ROOM_FULL");
  const individual = modeOf(room) === "solo";
  const index = individual ? room.names.length : room.counts.indexOf(Math.min(...room.counts));
  const skin = SKINS.has(body.p_skin) ? body.p_skin : null;
  room.skins ??= slots(room.names.length, null);
  if (individual) {
    room.names.push(nickname);
    room.counts.push(0);
    room.distance.push(0);
    room.power.push(0);
    room.finish.push(null);
  }
  const team = index + 1;
  room.players[key] = { nickname, team, skin, id: randomBytes(8).toString("hex") };
  if (!room.counts[index]) room.skins[index] = skin;
  room.counts[index]++;
  return { data: [{ nickname, team, skin }], changed: true };
}

async function pulse(room, key, body) {
  const player = room.players[key];
  if (!player) reject(403, "INVALID_PLAYER");
  const stamp = Date.now();
  if (!isActive(room) || room.round !== body.p_round || room.startsAt > stamp ||
      stamp >= room.startsAt + raceLimit(room) * 1000) return publicRoom(room);
  const power = Number.isFinite(body.p_power) ? Math.max(0, Math.min(1, body.p_power)) : 0;
  await write(inputFile(room, player.id), { stamp, power, round: room.round }, { allowOverwrite: true });
  return publicRoom(room);
}

async function tick(room, now) {
  if (!isActive(room) || now - room.tickAt < 650) return false;
  const distance = raceDistance(room);
  const deadline = room.startsAt + raceLimit(room) * 1000;
  if (room.phase === "practice" && now >= deadline) {
    setStage(room, "race", now);
    return true;
  }
  const updateAt = Math.min(now, deadline);
  // Each student writes their own signal, so simultaneous cheering never contends for the room file.
  const players = Object.values(room.players).filter(player => room.finish[player.team - 1] === null);
  const inputs = await Promise.all(players.map(async player => [player.team - 1, await read(inputFile(room, player.id))]));
  const totals = slots(room.names.length);
  for (const [index, entry] of inputs) {
    const signal = entry?.data;
    if (signal?.round === room.round && signal.stamp >= now - 1900 && signal.stamp <= deadline) totals[index] += signal.power;
  }
  const dt = Math.max(0, Math.min(1.8, (updateAt - room.tickAt) / 1000));
  const elapsed = (updateAt - room.startsAt) / 1000 - dt;
  for (let index = 0; index < room.names.length; index++) {
    if (!room.counts[index] || room.finish[index] !== null) continue;
    room.power[index] = totals[index] / room.counts[index];
    const speed = 24 * room.power[index] ** .85;
    const left = distance - room.distance[index];
    if (speed * dt >= left) {
      room.finish[index] = elapsed + left / speed;
      room.distance[index] = distance;
      room.power[index] = 0;
    } else {
      room.distance[index] += speed * dt;
    }
  }
  room.tickAt = updateAt;
  const allFinished = room.counts.every((count, index) => !count || room.finish[index] !== null);
  if ((!isWarmup(room) && allFinished) || now >= deadline) {
    room.phase = "done";
    room.power.fill(0);
    room.endedAt = !isWarmup(room) && allFinished ? room.startsAt + Math.max(...room.finish.filter(Number.isFinite)) * 1000 : deadline;
  }
  return true;
}

async function hostAction(room, key, body) {
  if (room.host !== key) reject(403, "INVALID_HOST");
  const now = Date.now();
  const action = body.p_action;
  let changed = false;
  if (action === "start" && room.phase === "lobby") {
    if (room.counts.filter(count => count > 0).length < 2) reject(409, "NEED_TEAMS");
    if (modeOf(room) !== "solo") {
      if (!Array.isArray(body.p_names) || body.p_names.length !== 4) reject(400, "INVALID_NAMES");
      room.names = body.p_names.map(name);
    }
    setStage(room, isWarmup(room) ? "practice" : "race", now);
    changed = true;
  } else if (action === "reset") {
    setStage(room, "lobby", now);
    changed = true;
  } else if (action === "tick") {
    changed = await tick(room, now);
  }
  if (changed) room.revision++;
  return { changed, data: publicRoom(room) };
}

async function update(code, body) {
  const key = getKey(body);
  for (let attempt = 0; attempt < 6; attempt++) {
    const entry = await read(file(code));
    if (!live(entry)) reject(404, "ROOM_MISSING");
    const room = entry.data;
    if (body.op === "pulse") return pulse(room, key, body);
    const result = body.op === "join" ? join(room, key, body) : await hostAction(room, key, body);
    if (!result.changed) return result.data;
    if (body.op === "join") room.revision++;
    try {
      await write(file(code), room, { allowOverwrite: true, ifMatch: entry.etag });
      return result.data;
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError)) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.random() * 45 + attempt * 25));
    }
  }
  reject(503, "ROOM_BUSY");
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  if (req.headers.origin === ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ORIGIN);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  try {
    if (req.method === "GET" && req.query.health === "1") {
      return res.json({ configured: Boolean(process.env.BLOB_READ_WRITE_TOKEN) });
    }
    if (req.method === "GET") {
      if (!CODE.test(req.query.code ?? "")) reject(400, "INVALID_CODE");
      const entry = await read(file(req.query.code));
      if (!live(entry)) reject(404, "ROOM_MISSING");
      return res.json(publicRoom(entry.data));
    }
    if (req.method !== "POST") return res.status(405).end();
    const body = req.body;
    if (!body || typeof body !== "object") reject(400, "INVALID_REQUEST");
    if (body.op === "create") return res.json(await create(body));
    if (!CODE.test(body.p_code ?? "")) reject(400, "INVALID_CODE");
    if (body.op === "host" && !["start", "tick", "reset"].includes(body.p_action)) reject(400, "INVALID_ACTION");
    if (!["join", "host", "pulse"].includes(body.op)) reject(400, "INVALID_ACTION");
    return res.json(await update(body.p_code, body));
  } catch (error) {
    if (!error.status) console.error("Derby room storage error", error.name, error.message);
    return res.status(error.status || 500).json({ error: error.status ? error.message : "STORAGE_ERROR" });
  }
}
