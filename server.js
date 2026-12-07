"use strict";
/* Batalla naval en línea. Servidor sin dependencias (solo Node 18 o más).
   - Las páginas hablan con el servidor por HTTP (acciones) y SSE (tiempo real).
   - Las reglas se validan aquí: nadie recibe la posición de los barcos del rival
     hasta que la partida termina. */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const SIZE = 10;
const FLEET = [5, 4, 3, 3, 2];
const EMOTES = ["👏", "😎", "😱", "🔥", "😂", "🫡"];
const ROOM_TTL = 3 * 60 * 60 * 1000;
const MAX_ROOMS = 500;
const INDEX = path.join(__dirname, "index.html");
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

const rooms = new Map();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new HttpError(status, message); }

/* ---------- utilidades ---------- */
function newId() { return crypto.randomBytes(12).toString("hex"); }
function newCode() {
  for (;;) {
    let c = "";
    for (let i = 0; i < 4; i++) c += CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)];
    if (!rooms.has(c)) return c;
  }
}
function cleanCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); }
function cleanName(s) {
  const n = String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 14);
  return n || "Capitán";
}

function makePlayer(name) {
  return {
    id: newId(), name,
    ships: [],                         // { len, cells:[idx], hits }
    shipAt: new Int8Array(100).fill(-1),
    shots: new Uint8Array(100),        // disparos RECIBIDOS: 0 nada, 1 agua, 2 tocado
    ready: false, res: null, lastEmote: 0
  };
}
function resetPlayer(p) {
  p.ships = []; p.shipAt.fill(-1); p.shots.fill(0); p.ready = false;
}
function makeRoom(code, streak) {
  return {
    code, streak: !!streak, players: [], phase: "waiting", turn: 0, winner: -1,
    round: 1, score: [0, 0], rematch: [false, false], seq: 0, log: [], last: null,
    touched: Date.now()
  };
}

/* ---------- lo que ve cada jugador ---------- */
function view(room, i) {
  const me = room.players[i];
  const op = room.players[1 - i] || null;
  const v = {
    sala: room.code, phase: room.phase, streak: room.streak, you: i, round: room.round,
    score: room.score, turn: room.turn, winner: room.winner, rematch: room.rematch,
    me: { name: me.name, ready: me.ready },
    op: op ? { name: op.name, ready: op.ready, connected: !!op.res } : null,
    last: room.last, log: room.log,
    myShips: me.ships.map(function (s) { return { len: s.len, cells: s.cells, sunk: s.hits === s.len }; }),
    incoming: Array.from(me.shots)
  };
  if (op) {
    v.shots = Array.from(op.shots);
    v.opFleet = op.ships
      .map(function (s) { return { len: s.len, sunk: s.hits === s.len }; })
      .sort(function (a, b) { return b.len - a.len || Number(a.sunk) - Number(b.sunk); });
    v.opSunk = op.ships.filter(function (s) { return s.hits === s.len; }).map(function (s) { return s.cells; });
    if (room.phase === "over") v.opShips = op.ships.map(function (s) { return s.cells; });
  }
  return v;
}
function send(p, event, data) {
  if (!p.res) return;
  try { p.res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); } catch (e) { /* conexión caída */ }
}
function broadcast(room) {
  room.touched = Date.now();
  room.players.forEach(function (p, i) { send(p, "state", view(room, i)); });
}

/* ---------- acciones ---------- */
function auth(body) {
  const room = rooms.get(cleanCode(body.sala));
  if (!room) fail(404, "Esa sala ya no existe.");
  const seat = room.players.findIndex(function (p) { return p.id === body.id; });
  if (seat < 0) fail(403, "No formas parte de esta sala.");
  return { room: room, seat: seat, me: room.players[seat], op: room.players[1 - seat] || null };
}

function create(body) {
  if (rooms.size >= MAX_ROOMS) fail(503, "Hay demasiadas salas abiertas. Intenta en un rato.");
  const room = makeRoom(newCode(), body.streak);
  const p = makePlayer(cleanName(body.name));
  room.players.push(p);
  rooms.set(room.code, room);
  return { sala: room.code, id: p.id, seat: 0 };
}

function join(body) {
  const code = cleanCode(body.sala);
  const room = rooms.get(code);
  if (!room) fail(404, "No encontré esa sala. Revisa el código.");
  const idx = room.players.findIndex(function (p) { return body.id && p.id === body.id; });
  if (idx >= 0) return { sala: code, id: room.players[idx].id, seat: idx };
  if (room.players.length >= 2) fail(409, "La sala ya tiene dos jugadores.");
  const p = makePlayer(cleanName(body.name));
  room.players.push(p);
  room.phase = "placing";
  broadcast(room);
  return { sala: code, id: p.id, seat: room.players.length - 1 };
}

function validFleet(ships) {
  if (!Array.isArray(ships) || ships.length !== FLEET.length) return null;
  const lens = ships.map(function (s) { return s && s.len; }).sort(function (a, b) { return b - a; });
  if (lens.join() !== FLEET.join()) return null;
  const used = new Set();
  const out = [];
  for (const s of ships) {
    const x = s.x, y = s.y, len = s.len, h = !!s.h;
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    const cells = [];
    for (let k = 0; k < len; k++) {
      const cx = x + (h ? k : 0), cy = y + (h ? 0 : k);
      if (cx < 0 || cx >= SIZE || cy < 0 || cy >= SIZE) return null;
      const idx = cy * SIZE + cx;
      if (used.has(idx)) return null;
      used.add(idx);
      cells.push(idx);
    }
    out.push({ len: len, cells: cells, hits: 0 });
  }
  return out;
}

function place(body) {
  const a = auth(body);
  if (a.room.phase !== "placing") fail(400, "Ahora no se puede colocar la flota.");
  if (a.me.ready) fail(400, "Tu flota ya está lista.");
  const ships = validFleet(body.ships);
  if (!ships) fail(400, "La flota no es válida. Revisa que no se crucen ni se salgan del tablero.");
  a.me.ships = ships;
  a.me.shipAt.fill(-1);
  ships.forEach(function (s, k) { s.cells.forEach(function (i) { a.me.shipAt[i] = k; }); });
  a.me.ready = true;
  const room = a.room;
  if (room.players.length === 2 && room.players.every(function (p) { return p.ready; })) {
    room.phase = "battle";
    room.turn = (room.round - 1) % 2;
    room.winner = -1; room.last = null; room.log = [];
    room.rematch = [false, false];
  }
  broadcast(room);
  return { ok: true };
}

function fire(body) {
  const a = auth(body);
  const room = a.room;
  if (room.phase !== "battle") fail(400, "La batalla no está en curso.");
  if (room.turn !== a.seat) fail(400, "No es tu turno.");
  const x = body.x, y = body.y;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= SIZE || y < 0 || y >= SIZE) fail(400, "Casilla inválida.");
  const idx = y * SIZE + x;
  const op = a.op;
  if (!op) fail(400, "Falta tu rival.");
  if (op.shots[idx]) fail(400, "Ya disparaste en esa casilla.");
  let result = "miss", len = 0;
  const si = op.shipAt[idx];
  if (si >= 0) {
    op.shots[idx] = 2;
    const ship = op.ships[si];
    ship.hits++;
    if (ship.hits === ship.len) { result = "sunk"; len = ship.len; } else { result = "hit"; }
  } else {
    op.shots[idx] = 1;
  }
  room.seq++;
  const entry = { n: room.seq, by: a.seat, idx: idx, result: result, len: len };
  room.last = entry;
  room.log.push(entry);
  if (room.log.length > 8) room.log.shift();
  if (op.ships.every(function (s) { return s.hits === s.len; })) {
    room.phase = "over";
    room.winner = a.seat;
    room.score[a.seat]++;
    room.rematch = [false, false];
  } else if (!(room.streak && result !== "miss")) {
    room.turn = 1 - a.seat;
  }
  broadcast(room);
  return { ok: true, result: result };
}

function rematch(body) {
  const a = auth(body);
  const room = a.room;
  if (room.phase !== "over") fail(400, "La partida todavía no termina.");
  room.rematch[a.seat] = true;
  if (room.rematch[0] && room.rematch[1]) {
    room.players.forEach(resetPlayer);
    room.phase = "placing";
    room.round++;
    room.winner = -1; room.last = null; room.log = [];
    room.rematch = [false, false];
  }
  broadcast(room);
  return { ok: true };
}

function emote(body) {
  const a = auth(body);
  if (EMOTES.indexOf(body.e) < 0) fail(400, "Reacción inválida.");
  const now = Date.now();
  if (now - a.me.lastEmote < 700) return { ok: true };
  a.me.lastEmote = now;
  a.room.players.forEach(function (p) { send(p, "emote", { by: a.seat, e: body.e }); });
  return { ok: true };
}

function leave(body) {
  const a = auth(body);
  const room = a.room;
  const p = a.me;
  room.players.splice(a.seat, 1);
  if (p.res) { try { p.res.end(); } catch (e) { /* nada */ } p.res = null; }
  if (room.players.length === 0) {
    rooms.delete(room.code);
    return { ok: true };
  }
  const rest = room.players[0];
  resetPlayer(rest);
  room.phase = "waiting"; room.turn = 0; room.winner = -1; room.round = 1;
  room.score = [0, 0]; room.rematch = [false, false]; room.last = null; room.log = [];
  broadcast(room);
  return { ok: true };
}

const routes = {
  "/api/create": create, "/api/join": join, "/api/place": place, "/api/fire": fire,
  "/api/rematch": rematch, "/api/emote": emote, "/api/leave": leave
};

/* ---------- HTTP ---------- */
function json(res, status, obj) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on("data", function (c) {
      size += c.length;
      if (size > 16384) { reject(new HttpError(413, "Solicitud demasiado grande.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", function () {
      try {
        const t = Buffer.concat(chunks).toString("utf8");
        resolve(t ? JSON.parse(t) : {});
      } catch (e) { reject(new HttpError(400, "Solicitud inválida.")); }
    });
    req.on("error", reject);
  });
}
async function handlePost(pathname, req, res) {
  try {
    const fn = routes[pathname];
    if (!fn) fail(404, "Ruta no encontrada.");
    const body = await readBody(req);
    if (typeof body !== "object" || body === null || Array.isArray(body)) fail(400, "Solicitud inválida.");
    json(res, 200, fn(body));
  } catch (e) {
    const known = e instanceof HttpError;
    if (!known) console.error(e);
    json(res, known ? e.status : 500, { error: known ? e.message : "Error del servidor." });
  }
}

function events(url, req, res) {
  const room = rooms.get(cleanCode(url.searchParams.get("sala")));
  const id = url.searchParams.get("id");
  const seat = room ? room.players.findIndex(function (p) { return p.id === id; }) : -1;
  if (seat < 0) return json(res, 404, { error: "Sala no encontrada." });
  const p = room.players[seat];
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.write("retry: 2000\n\n");
  if (p.res && p.res !== res) { try { p.res.end(); } catch (e) { /* nada */ } }
  p.res = res;
  broadcast(room);
  req.on("close", function () {
    if (p.res === res) {
      p.res = null;
      if (rooms.get(room.code) === room) broadcast(room);
    }
  });
}

function sendIndex(res) {
  fs.readFile(INDEX, function (err, data) {
    if (err) { res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("No encuentro index.html"); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    res.end(data);
  });
}

const server = http.createServer(function (req, res) {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch (e) { res.writeHead(400); return res.end(); }
  if (req.method === "GET") {
    if (url.pathname === "/api/events") return events(url, req, res);
    if (url.pathname === "/" || url.pathname === "/index.html") return sendIndex(res);
    if (url.pathname === "/health") { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end("ok"); }
    if (url.pathname === "/favicon.ico") { res.writeHead(204); return res.end(); }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("No encontrado");
  }
  if (req.method === "POST" && url.pathname.indexOf("/api/") === 0) return handlePost(url.pathname, req, res);
  res.writeHead(405); res.end();
});

/* Latido para que Render y los navegadores no corten las conexiones inactivas. */
setInterval(function () {
  rooms.forEach(function (room) {
    room.players.forEach(function (p) {
      if (p.res) { try { p.res.write(":\n\n"); } catch (e) { /* nada */ } }
    });
  });
}, 15000);

/* Limpieza de salas abandonadas. */
setInterval(function () {
  const now = Date.now();
  rooms.forEach(function (room, code) {
    if (now - room.touched > ROOM_TTL) {
      room.players.forEach(function (p) { if (p.res) { try { p.res.end(); } catch (e) { /* nada */ } } });
      rooms.delete(code);
    }
  });
}, 10 * 60 * 1000);

server.listen(PORT, "0.0.0.0", function () {
  console.log("Batalla naval escuchando en el puerto " + PORT);
});
process.on("SIGTERM", function () { server.close(function () { process.exit(0); }); });
