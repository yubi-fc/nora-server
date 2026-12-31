// YUBi FC 対戦サーバー（Node.js だけで動く。追加インストール不要）
//   node server.js          → 同じWi-Fiの端末から http://<このPCのアドレス>:8080
//   PORT / HOST 環境変数で変更できる
//   SIZE=5 PITCH=small node server.js → 5対5・小さめのコート（SIZE は 3〜11、PITCH は full / mid / small。省くと10対10）
//   RULES=0 node server.js → ルールなし（1 オフサイド + 2 スローイン + 4 ゴールキック・コーナーキック + 8 ファール。省くと全部あり）
//   LOBBY=http://… node server.js → 部屋サーバー。http://localhost:8089 の画面で部屋を作ると、ロビーの一覧に出る
// Up to 11 on 11: the server plays every body that no person has taken, and owns the ball, score and clock. Each phone owns its own runner and reports it; a kick is
// computed on the phone and accepted here only when the ball is within reach.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const Sim = require('./shared.js');
const { PR, BR, REACH, clamp } = Sim; let { FW, FH, GW } = Sim, { BOX, SIX, SPOT: DOT, CIRCLE } = Sim.PITCHES.full;
const tunnel = process.env.TUNNELS === 'parent' && process.send ? lent(require('./tunnel.js')) : require('./tunnel.js');
// An official room: the tunnel belongs to official.js, so that a new version of this program goes on under the same address. The same doors as in tunnel.js
function lent({ ready, alive }) {
  let n = 0, url = '', pid = 0, every = 0; const asked = new Map();
  process.on('message', m => { if (!m || !m.line) return; if (m.line === 'down') { url = ''; pid = 0; return; } const f = asked.get(m.n); asked.delete(m.n); if (f) f(m); });
  process.on('disconnect', () => { try { if (pid) process.kill(pid); } catch {} });   // official.js is gone without a word: nobody else would clear it away
  const start = (port, wanted, anew) => new Promise((done, no) => { asked.set(++n, a => { if (!a.url) return no(new Error(a.error)); url = a.url; pid = a.pid; every = a.every || 0; done(wanted() ? url : ''); }); process.send({ ask: n, anew: !!anew }); });   // anew: the one there is does not answer
  return { ready, alive, start, stop() { url = ''; }, running: () => !!url, every: () => every };   // every: how often to look from outside, when official.js itself watches the tunnel
}
let config = {}; try { config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch {}   // comes with the package: { lobby }
const LOBBY = (process.env.LOBBY ?? config.lobby ?? '').replace(/\/+$/, '');   // with a lobby, people come in only while a room is open
const TUNNEL = !!LOBBY && process.env.TUNNEL !== '0' && tunnel.ready();   // open to the internet, and then only through the tunnel
const PORT = +process.env.PORT || (LOBBY ? 8090 : 8080), HOST = process.env.HOST || (TUNNEL ? '127.0.0.1' : '0.0.0.0'), HOSTPORT = +process.env.HOSTPORT || 8089;
let MATCH = +process.env.MATCH || 180;
const room = { open: !LOBBY, name: '', pass: '', id: '', key: '', pages: [], error: '', told: '', at: 0, busy: false, opening: false, step: '', turn: 0, url: '', lost: 0, checked: 0, fails: 0, limits: 0, retryAt: 0, shut: false };
const DT = 1 / 120, SEND = 1 / 30;

// ---- Web page ----
const bank = LOBBY ? null : require('./bankfile.js');   // with a lobby, the lobby keeps what the players own
const FILES = { '/': ['index.html', 'text/html'], '/index.html': ['index.html', 'text/html'], '/shared.js': ['shared.js', 'text/javascript'] };
const lanUrls = () => Object.values(os.networkInterfaces()).flat()
  .filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map(a => `http://${a.address}:${PORT}`);
const server = http.createServer((req, res) => {
  if (bank && bank(req, res)) return;
  const url = req.url.split('?')[0];
  if (url === '/info') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ urls: /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '') ? lanUrls() : [], locked: !!room.pass })); }
  const f = FILES[url];
  if (!f) { res.writeHead(404); return res.end(); }
  fs.readFile(path.join(__dirname, f[0]), (err, data) => {
    if (err && LOBBY && f[0] === 'index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(`<!DOCTYPE html><html lang="ja"><meta name="viewport" content="width=device-width"><title>YUBi FC</title><p>ここはYUBi FCの部屋サーバーです。ゲームは <a href="${new URL(LOBBY).origin}">${new URL(LOBBY).origin}</a> から遊べます。`); }   // the package for others comes without the game's page
    if (err) { res.writeHead(500); return res.end(); }
    res.writeHead(200, { 'content-type': f[1] + '; charset=utf-8', 'cache-control': 'no-store' }); res.end(data);
  });
});

// ---- WebSocket (RFC 6455, small text messages only) ----
// ---- The training ground: no match and no clock. As many balls as people; everything that is about "the ball" is done with one of them at a time ----
let arena = process.env.ARENA === '1';
const GONE = 1e9, slots = [];   // GONE: nobody has this place, its body stands aside. slots: { ball, trail, on, last, man, n, hold, holdT, goalT }; man: the person who played it last, n: how often it was played
let slot = null;
const YARD = { size: 9, pitch: 'half', rules: 0 }, ROOMFOR = YARD.size - 1;   // half a pitch with one goal: everybody is on the same side, against one keeper
// something to go for together: a target in a corner of each goal (3 points instead of 1), and points everybody collects
const AIMR = 24, ROUND = 20, aim = { x: 0, z: 0 }; let sum = 0;
function newAim() { const was = aim.x + aim.z; do { aim.x = (GW / 2 - 28) * (Math.random() < 0.5 ? -1 : 1); aim.z = Math.random() < 0.5 ? 22 : 52; } while (aim.x + aim.z === was); }
function tally(more = {}) { const top = people().filter(c => c.nets).sort((a, b) => b.nets - a.nets)[0]; return { t: 'net', ep: game.ep, i: -1, aim: [aim.x, aim.z], sum, of: ROUND, top: top ? [top.i, top.nets] : null, ...more }; }
function withBall(k, fn) {
  const s = slots[k], was = [ball, trail, slot, game.last, game.hold, game.holdT]; if (!s) return;
  ball = s.ball; trail = s.trail; slot = s; game.last = s.last; game.hold = s.hold; game.holdT = s.holdT;
  try { return fn(s); } finally { Object.assign(s, { last: game.last, hold: game.hold, holdT: game.holdT }); [ball, trail, slot, game.last, game.hold, game.holdT] = was; }
}
function arenaStart() {
  console.log('練習アリーナを開きました'); slots.length = 0; for (let i = 0; i < ROOMFOR; i++) slots.push({ ball: Sim.newBall(), trail: [], on: false });
  Object.assign(game, { mode: 'play', freeze: 0, ep: game.ep + 1, score: [0, 0], clock: 0, hold: -1, owner: -1, ko: null, set: null, foul: null, offs: [], last: -1, by: -1, chase: [-1, -1] }); stats = []; heat = []; giveGifts(); sum = 0; newAim();
  body.forEach(p => { place(p); if (p.i !== fmt.size) { park(p); p.out = GONE; } }); for (const c of people()) arenaIn(c);
}
function arenaIn(c) {   // onto the pitch, with one more ball
  const p = body[c.i], w = turn({ x: FW * (0.2 + 0.6 * Math.random()), y: FH * rand(0.55, 0.7), face: -Math.PI / 2 }, p.team); Object.assign(p, { ...w, out: 0, vx: 0, vy: 0, z: 0, vz: 0, down: 0, floor: 0, safe: 0, heldT: 0, keep: 0, touches: 0, fouls: 0, yellow: 0, off: false }); c.nets ||= 0;
  c.send(tally({ me: c.nets }));
  const k = slots.findIndex(s => !s.on); if (k >= 0) { slots[k].on = true; give(c, k); }
}
function arenaOut(i) {   // the ball nobody needs goes too
  const p = body[i]; park(p); p.out = GONE; let far = -1, k = -1;
  slots.forEach((s, n) => { if (!s.on) return; const d = Math.min(1e6, ...people().map(c => gap(body[c.i], s.ball) + (c.k === n ? 0 : 200))); if (d > far) { far = d; k = n; } }); if (k >= 0) slots[k].on = false;
  for (const c of people()) if (c.k === k) lookFor(c, true);
}
function mine(c, k, jump) { c.k = k; c.kAt = game.now; c.send({ t: 'mine', ep: game.ep, k, ...(jump ? { j: 1 } : {}) }); }   // the ball this phone plays with
function give(c, k, toss) {   // to the feet, or as a lob from ahead
  const p = body[c.i], s = slots[k], a = toss ? Math.atan2(goalOf(p.team).y - p.y, FW / 2 - p.x) + rand(-0.6, 0.6) : p.face, d = toss ? 240 : 26, T = 1.1, f = 0.15 / (1 - Math.exp(-0.15 * T));
  const x = clamp(p.x + Math.cos(a) * d, BR + 1, FW - BR - 1), y = clamp(p.y + Math.sin(a) * d, BR + 1, FH - BR - 1), to = toss ? { vx: (p.x + p.vx * T * 0.9 - x) * f, vy: (p.y + p.vy * T * 0.9 - y) * f, vz: 55 / T + Sim.G * T / 2 } : {};
  Object.assign(s.ball, Sim.newBall(), { x, y, ...to }); Object.assign(s, { trail: [], last: -1, man: p.i, n: (s.n || 0) + 1, hold: -1, holdT: 0, goalT: 0 }); mine(c, k, true);
}
const STICK = 1.5;   // for so long after a kick or a call the ball stays one's own, also with another one at the feet
function called(c, toss) {   // asks for a ball: their own, or else one that nobody is near
  if (game.now - (c.calledAt ?? -9) < 0.8) return; c.calledAt = game.now; let best = -1e9, k = -1; const p = body[c.i];
  slots.forEach((s, n) => { if (!s.on || s.hold >= 0) return; const d = Math.min(400, ...people().filter(o => o !== c).map(o => gap(body[o.i], s.ball) + (o.k === n ? 0 : 60))) + (n === c.k ? 90 : 0) + (s.man === p.i ? 60 : 0); if (d > best) { best = d; k = n; } });
  if (k >= 0) { give(c, k, toss); c.stick = game.now + STICK; }
}
// which ball a player is after: the one at the feet stays; otherwise the one that is or soon comes nearest, but not for every small difference
function lookFor(c, must) {
  const p = body[c.i], now = slots[c.k], near = s => { let d = 1e9; for (const t of [0, 0.3, 0.6, 0.9, 1.2]) d = Math.min(d, Math.hypot(clamp(s.ball.x + s.ball.vx * t, 0, FW) - p.x, clamp(s.ball.y + s.ball.vy * t, 0, FH) - p.y)); return d + gap(p, s.ball) * 0.15 + (people().some(o => o !== c && gap(body[o.i], s.ball) < Math.min(50, gap(p, s.ball))) ? 160 : 0); };
  const has = now && now.on; if (has && !must) { if (gap(p, now.ball) < 70 || c.stick > game.now && now.man === p.i && now.hold < 0) return; }   // unless somebody else played it, or the keeper has it
  let best = 1e9, k = -1; slots.forEach((s, n) => { if (!s.on || has && n === c.k) return; const d = near(s); if (d < best) { best = d; k = n; } });
  if (k < 0) return; const free = gap(p, slots[k].ball) < 60;
  if (!has || free || game.now - (c.kAt ?? -9) > 0.5 && !(now.man === p.i && Math.hypot(now.ball.vx, now.ball.vy) > 90) && best < near(now) - 60) mine(c, k, !has);
}
function stepArena(dt) {
  for (const c of people()) { c.idle += dt; if ((c.lookT = (c.lookT || 0) - dt) <= 0) { c.lookT = 0.1; lookFor(c); } }
  slots.forEach((s, k) => { if (s.on) withBall(k, () => {
    if (s.goalT > 0) { Sim.stepBall(ball, dt); if ((s.goalT -= dt) <= 0) { const c = seat[s.man], p = c && body[s.man]; if (c && !slots.some((o, n) => o !== s && o.on && gap(p, o.ball) < 90)) give(c, k); else Object.assign(ball, Sim.newBall(), { x: FW * rand(0.3, 0.7), y: FH * rand(0.4, 0.6) }); game.last = game.hold = -1; } return; }
    if (game.hold >= 0) return handOut(dt);
    rollBall(dt);
    if (ball.y < -BR || ball.y > FH + BR) { s.goalT = 1.5; game.hold = -1; const c = seat[s.man], x = (ball.x - FW / 2) * (ball.y < 0 ? 1 : -1), hit = !!c && Math.hypot(x - aim.x, ball.z + BR - aim.z) < AIMR + BR, n = hit ? 3 : 1; let done = false;
      if (c) { c.nets += n; if ((sum += n) >= ROUND) { sum -= ROUND; done = true; } if (hit) newAim(); }
      for (const o of people()) o.send(tally({ i: s.man, n: c ? c.nets : 0, p: n, ...(done ? { done: 1 } : {}) }));
    }
  }); });
}
function keeps(p, dt) {   // a keeper of the training ground: after the ball that gets to the goal first
  let best = 1e9, k = -1; slots.forEach((s, n) => { if (!s.on || s.goalT > 0) return; const g = goalOf(1 - p.team), b = s.ball, way = g.y - b.y, T = b.vy * way > 0 && Math.abs(b.vy) > 120 ? way / b.vy : 9, d = s.hold === p.i ? -1 : T < 1.6 && Math.abs(b.x + b.vx * T - g.x) < GW ? T * 100 : 200 + Math.hypot(b.x - g.x, way); if (d < best) { best = d; k = n; } });
  if (k >= 0) withBall(k, () => cpu(p, dt)); else p.vx = p.vy = 0;
}
let comers = 0;   // everybody who comes in gets a number of their own, for the one who looks after the room: a shirt number goes on to the next one
const MAX_MSG = 4096, MAIL = 900, MAILS = 150, LINES = 40, SAME = 16, socks = new Set();   // SAME: from one home or school; eight who all come back at once count twice for a moment
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'], origin = req.headers.origin;
  let sameSite = true;
  try { sameSite = !origin || new URL(origin).host === req.headers.host || room.pages.includes(origin); } catch { sameSite = false; }
  if (req.url !== '/ws' || !key || !sameSite || !room.open || socks.size >= LINES) return sock.destroy();
  const line = lineFor(req, sock); let same = 0; for (const o of socks) if (o.line === line) same++; if (line && same >= SAME) return sock.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);
  const c = { alive: true, seen: Date.now(), line, n: ++comers,
    send(o) { this.sendText(JSON.stringify(o)); },
    sendText(s) { if (this.alive && sock.writableLength < 65536) sock.write(frame(1, Buffer.from(s))); },
    sendBytes(b) { if (this.alive && sock.writableLength < 8192) sock.write(frame(2, b)); },
    cut() { this.alive = false; sock.destroy(); },   // its place has passed on to a newer line
    close() { if (this.alive) { this.alive = false; try { sock.end(frame(8, Buffer.alloc(0))); } catch {} setTimeout(() => sock.destroy(), 5000).unref(); leave(this); } } };
  let buf = Buffer.alloc(0);
  sock.on('data', d => {
    if (!c.alive) return;
    buf = Buffer.concat([buf, d]);
    while (c.alive && buf.length >= 2) {
      const op = buf[0] & 15, fin = buf[0] & 128, masked = buf[1] & 128;
      let len = buf[1] & 127, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      if (len === 127 || len > MAX_MSG || !masked || !fin) return c.close();
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      buf = buf.subarray(at + 4 + len);
      for (let i = 0; i < len; i++) body[i] ^= mask[i & 3];
      if (op === 8) return c.close();
      if (op === 9 && sock.writableLength < 65536) sock.write(frame(10, body));
      if (op === 1) {
        const now = Date.now(); c.mail = Math.min(MAIL, (c.mail ?? MAIL) + (now - (c.seen || now)) / 1000 * MAILS); c.seen = now;
        if (c.mail < 1) continue; c.mail--;   // floods: what is too much is not read
        let m; try { m = JSON.parse(body); } catch { return c.close(); }
        if (m && typeof m === 'object') onMessage(c, m);
      }
    }
  });
  sock.on('close', () => { socks.delete(c); if (c.alive) { c.alive = false; leave(c); } });
  sock.on('error', () => sock.destroy());
  socks.add(c);
  setTimeout(() => { if (c.i === undefined && !c.choosing && !c.watch) c.close(); }, 8000);   // has to say who it is first
});
// ---- The door: the page's age and the room's password ----
let wrong = 0; const wrongs = new Map(), GUESSES = 10, ALLGUESSES = 100;   // in a minute: from one line, and altogether
setInterval(() => { wrong = 0; wrongs.clear(); }, 60000).unref();
// the line somebody comes in from. Kept in memory only, never shown or written down. Empty: this PC itself. The header is believed only from the tunnel's own program on this PC: anybody else could write what they like in it
const lineFor = (req, sock) => { const a = String(sock.remoteAddress || ''), local = /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(a), head = req.headers['cf-connecting-ip']; return Sim.lineOf(TUNNEL && local && typeof head === 'string' && head.length < 60 ? head : local ? '' : a); };
const plain = s => typeof s === 'string' ? s.normalize('NFKC').trim().slice(0, 40) : '';   // full-width digits are fine
const hash = s => crypto.createHash('sha256').update(s).digest();
function knock(c, m) {
  if (c.asked) return; c.asked = true;
  if (m.v !== Sim.PROTO) { c.send({ t: 'old' }); return c.close(); }
  if (c.line && outs.some(o => o.line === c.line)) return showOut(c);
  if (!room.pass) return welcome(c, m);
  const mine = wrongs.get(c.line) || 0; if (mine >= GUESSES || wrong >= ALLGUESSES) { c.send({ t: 'slow' }); return c.close(); }   // nobody tries out all the passwords
  if (crypto.timingSafeEqual(hash(plain(m.pass)), hash(room.pass))) return welcome(c, m);
  wrong++; wrongs.set(c.line, mine + 1); setTimeout(() => { c.send({ t: 'pass' }); c.close(); }, 700);
}
// whoever comes in looks at the chart and chooses a place, or watches
function welcome(c, m) {
  c.flow = { out: [], got: 0, base: 400, low: 400, prev: 400, from: clockNow(), at: 0 };
  if (typeof m.back === 'string') { if (returned(c, m.back)) return; c.send({ t: 'gone' }); }
  c.choosing = true; c.send(chartFor(c));
  setTimeout(() => { if (c.alive && c.choosing) { c.send({ t: 'idle' }); c.close(); } }, 180000);
}
// ---- Waiting for the others before the first kick-off: a choice of whoever makes the room. Starts when everybody is ready, or some time after half of them are ----
let hall = process.env.HALL === '1' || process.env.DUEL === '1';
const muster = { kind: '', left: 0 }, ALLREADY = 3, MOSTREADY = 30;
function gather() { game.mode = 'gather'; freeSides(); Object.assign(muster, { kind: '', left: 0 }); for (const c of people()) c.ready = false; console.log('参加する人を待っています'); tellHall(); }
function tellHall() {
  if (game.mode !== 'gather') return;
  const all = people(), n = all.filter(c => c.ready).length, kind = !n || duel && !both(people()) ? '' : n === all.length ? 'all' : n * 2 >= all.length ? 'most' : '';
  if (kind !== muster.kind) Object.assign(muster, { kind, left: kind === 'all' ? ALLREADY : kind ? MOSTREADY : 0 });
  for (const c of [...socks]) if (c.choosing || c.watch || c.i !== undefined) c.send(chartFor(c));
}
function setHall(on) { hall = on = on || duel; if (!on && game.mode === 'gather') newMatch(); }
const chartFor = c => ({ ...chart(), ...duelFor(c), ...(duel && c.i === undefined ? { best: freeSeat(mayTake(c)) } : {}), ...(c.i !== undefined ? { you: c.i } : c.watch && game.mode === 'gather' ? { you: -1 } : {}) });
function chart() { return { ...(game.mode === 'gather' ? { ready: people().filter(c => c.ready).map(c => c.i), left: Math.ceil(muster.left), all: muster.kind === 'all' ? 1 : 0 } : {}), t: 'room', ...(arena ? { arena: 1 } : {}), ver: Sim.VERSION, size: fmt.size, pitch: fmt.pitch, rules: fmt.rules, forms, mode: game.mode, best: freeSeat(), w: watchers().length, seats: crew().map(o => [o.i, o.no, o.name || '', o.title || '']) }; }
// ---- A broken line: the place is kept for a while and a CPU plays there; whoever comes back with the key goes on from where the match is ----
const HOLD = +process.env.HOLD || 60, IDLE = +process.env.IDLE || (process.env.OFFICIAL_KEY ? 30 : 0), idleTop = () => arena ? Math.max(IDLE, 120) : IDLE;   // training alone, one may look at things for longer   // seconds; IDLE: who does not move for so long makes room for a CPU (official rooms only)
const away = new Map();   // key: { c, until }
const crew = () => [...people(), ...[...away.values()].map(h => h.c)], kept = i => [...away.values()].some(h => h.c.i === i), latest = c => { while (c.heir) c = c.heir; return c; };
function returned(c, key) {
  const h = away.get(key), o = h ? h.c : people().find(o => o.key === key); if (!o) return false;   // still on its place: the old line is dead, only nobody has noticed yet
  away.delete(key); if (!h) o.cut();
  for (const k of ['n', 'pid', 'i', 'no', 'ack', 'ackAt', 'again', 'ready', 'secs', 'goals', 'name', 'look', 'more', 'firm', 'boot', 'skills', 'sure', 'who', 'club', 'title', 'card', 'vetted', ...PERKS]) if (o[k] !== undefined) c[k] = o[k];
  if (arena) { c.nets = o.nets; if (h) arenaIn(c); else mine(c, o.k, true); }
  o.heir = c; Object.assign(c, { choosing: false, watch: false, idle: 0, actAt: game.now, key: crypto.randomBytes(16).toString('hex') }); seat[c.i] = c;
  console.log(`復帰: P${c.no} いま${people().length}人`); c.send(hello(c)); tellNames(); if (game.mode === 'end') c.send({ t: 'wait' });
  return true;
}
// ---- Shown out by the one who made the room: stays out until the room is opened anew. Known again by the player's data, once the lobby has said that the ticket is real, and by the line only if that was asked for ----
let outs = [];   // { n, name, pid, line }
const folk = () => [...people().map(c => [c, 'play']), ...[...away.values()].map(h => [h.c, 'away']), ...watchers().map(c => [c, 'watch']), ...[...socks].filter(c => c.alive && c.choosing).map(c => [c, 'sit'])]
  .map(([c, st]) => ({ n: c.n, st, name: c.name || '', ...(st === 'play' || st === 'away' ? { no: c.no, team: teamOf(c.i) } : {}), known: !!c.pid, line: !!c.line })).sort((a, b) => a.n - b.n);
function showOut(c) {
  c.quit = true; for (const [key, h] of away) if (h.c === c) away.delete(key);
  if (c.alive) { c.send({ t: 'out' }); return c.close(); }
  if (duel) freeSides(); tellNames(); empty();   // was only waited for
}
function kick(m) {
  const c = room.open && Number.isInteger(m.n) ? [...people(), ...[...away.values()].map(h => h.c), ...socks].find(c => c.n === m.n && (c.alive || kept(c.i))) : null; if (!c) return;
  const line = m.line === true && c.line || ''; if (c.pid || line) outs = [...outs.slice(-49), { n: c.n, name: c.name || '', pid: c.pid || '', line }];
  console.log('参加者を1人、部屋から出しました'); showOut(c);
}
function pardon(m) { outs = outs.filter(o => o.n !== m.n); }
function lookAfter() {
  for (const [key, h] of away) if (Date.now() > h.until) { away.delete(key); console.log(`P${h.c.no}は戻りませんでした`); if (duel) freeSides(); tellNames(); empty(); }
  if (IDLE && game.mode === 'play') for (const c of people()) {
    if (c.idle > idleTop()) { console.log(`P${c.no}は動かないので、CPUに代わります`); c.send({ t: 'afk' }); c.close(); }
    else if (c.idle > idleTop() * 2 / 3) { if (!c.warned) c.send({ t: 'still' }); c.warned = true; } else c.warned = false;
  }
}
function frame(op, body) {
  const n = body.length, head = n < 126 ? Buffer.from([128 | op, n]) : Buffer.from([128 | op, 126, n >> 8, n & 255]);
  return Buffer.concat([head, body]);
}

// ---- With a lobby: it says what the players have on, and hears how they played. What a page claims about its skills does not count then ----
const CHECKS = !!LOBBY, sureOf = (c, k) => c.sure && c.sure[k] || 0, may = (c, k) => !CHECKS || sureOf(c, k) > 0;
const tell = async (path, o) => {
  const r = await fetch(LOBBY + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o), signal: AbortSignal.timeout(8000) });
  const a = { code: r.status, ...await r.json().catch(() => ({})) }; if (a.room === false) room.at = 0;   // it has forgotten this room: registers again at once
  return a;
};
if (CHECKS) setInterval(() => { if (room.open && room.id) for (const c of duel ? [...socks].filter(c => c.i !== undefined || c.choosing || c.watch) : people()) if (c.due && !c.asking && Date.now() >= (c.nextAsk || 0)) ask(c); }, 200).unref();
async function ask(c) {
  const pid = c.who.slice(0, 64); c.due = false; c.asking = true; c.nextAsk = Date.now() + 3000; let r = null; try { r = await tell('/rooms/' + room.id + '/who', { key: room.key, who: c.who }); } catch {}
  c.asking = false; if (!c.alive) return;
  if (r && r.code === 200 && outs.some(o => o.pid === pid)) return showOut(c);
  if (r && r.code === 200) { c.pid = pid; c.card = typeof r.card === 'string' && /^[\w-]{20,200}$/.test(r.card) ? r.card : ''; c.club = clubOf(r.club); c.title = titleOf(r.title); renamed = true; skillsAre(c, r.skills); return vetted(c); }
  if (!r || r.code !== 404 || r.room === false) { c.due = true; c.nextAsk = Date.now() + 15000; return; }   // the lobby is out of reach: once more later
  if (!c.due) { c.who = c.card = ''; c.club = null; c.title = ''; renamed = true; skillsAre(c, {}); c.send({ t: 'sure', v: 0 }); vetted(c); }
}
function skillsAre(c, s) {
  c.sure = {}; for (const k in s) { const v = Sim.KIT.SKILLS.includes(k) && Number(s[k]); if (v >= 1) c.sure[k] = Math.min(2, v); }
  c.skills = Object.keys(c.sure).map(k => Sim.KIT.SKILLS.indexOf(k)); for (const k of PERKS) c[k] = sureOf(c, k);
  c.send({ t: 'sly', v: c.sly }); if (c.i !== undefined) tellGiant(teamOf(c.i));
}
// ---- Uniforms: a team wears that of the club most of its people belong to. Chosen for each match; the first seconds still count, for that is when the lobby tells of the clubs ----
const titleOf = v => typeof v === 'string' && Sim.KIT.titleName(v) ? v : '';
const castOf = o => { const men = (Array.isArray(o.men) ? o.men.slice(0, 40) : []).map(Sim.tidyMan).filter(Sim.isMan); return { men, line: Sim.tidyLine(o.line, men) }; };   // the club's own CPUs, and who waits for which place
const clubOf = o => o && typeof o === 'object' && typeof o.tag === 'string' && /^c[a-z0-9]{4,20}$/.test(o.tag) ? { tag: o.tag, name: Sim.cleanText(o.name, Sim.KIT.CLUB.NAME), kit: Sim.isKit(o.kit) ? o.kit : 0, style: typeof o.style === 'string' && Object.hasOwn(Sim.KIT.STYLES, o.style) ? o.style : '', form: Sim.isForm(o.form) ? o.form : '', crest: Sim.isCrest(o.crest) ? o.crest : 0, gk: Sim.tidyKeeper(o.gk), ...castOf(o), boss: o.boss === true } : null;
let dyes = [[0, 0], [0, 0]], clad = ['', ''], styles = ['', ''];   // for each team: which uniform (0 = none), and 1 = the away version; whose it is; the club skill on it
const powers = () => styles.map((k, t) => k ? Sim.KIT.stylePow(people().filter(c => teamOf(c.i) === t && c.club && c.club.tag === clad[t]).length) : 0);   // how strong the club skill of the uniform is
const styleOf = (team, k) => styles[team] === k ? powers()[team] : 0;
function dyeTeams(fresh) {
  if (!fresh && (game.mode === 'end' || game.mode === 'goal' || game.mode === 'play' && MATCH - game.clock > 20)) return;
  const tags = ['', ''], on = ['', ''], [a, b] = [0, 1].map(t => {
    const n = new Map(); for (const c of crew()) if (teamOf(c.i) === t && c.club && c.club.kit) { const o = n.get(c.club.tag) || { n: 0, no: c.no, kit: c.club.kit, style: c.club.style, tag: c.club.tag }; o.n++; if (c.no < o.no) Object.assign(o, { no: c.no, kit: c.club.kit, style: c.club.style }); n.set(c.club.tag, o); }
    const top = [...n.values()].sort((x, y) => y.n - x.n || x.no - y.no)[0]; if (top) tags[t] = top.tag, on[t] = top.style; return top ? top.kit : 0;   // as many of two clubs: the one that was here first
  });
  const [x, y] = Sim.kitPair(a, b); dyes = [[a, x], [b, y]]; clad = tags; styles = on;
  const top = [0, 1].map(clubFor), now = top.map(c => c ? c.form : ''); keepers = top.map(c => c ? c.gk : null); if (now.join() !== forms.join()) { forms = now; reshape(); for (const p of body) { p.line = spotOf(p)[2]; if (p.style && !styleOk(p, p.style)) p.style = null; } } else for (const p of body) if (p.style === 'sweep' && keepers[p.team]) p.style = null;
  if (!arena) castTeams(top);
}
// ---- The club's own CPUs: each stays in the place found for him until the uniforms change again. A person who takes the place has it, and when they go he is there ----
const EDGE = { run: 0.06, kick: 0.08, aim: 1, far: 0.12, pass: 0.7, zip: 0.1, look: 0.5, win: 0.4, leg: 10 };   // what a figure of 1 brings: speed; a harder and a better placed shot, from further out; a pass that strays less, is harder to cut out and goes to somebody free; the ball won sooner and from further away
const ABLE = Object.keys(Sim.KIT.HELPER.FIG), able = (p, k) => p.man && !seat[p.i] ? p.man.fig[ABLE.indexOf(k)] : 0;
const giftOk = (p, k) => { const { GIFTS, PLACE } = Sim.KIT.HELPER; return GIFTS[''].split(' ').includes(k) || Object.keys(GIFTS).some(kind => kind && GIFTS[kind].split(' ').includes(k) && Sim.seatIs(fmt.size, p.role, kind, forms[p.team]) && (kind !== 'DF' || !PLACE[k] || Sim.seatIs(fmt.size, p.role, PLACE[k], forms[p.team]))); };
function castTeams(top) {
  for (const t of [0, 1]) {
    const c = top[t], at = c && c.men.length ? Sim.castMen(fmt.size, forms[t], c.line, c.men, r => seat[r + t * fmt.size]) : {}, us = body.filter(p => p.team === t && p.role); if (us.every(p => (p.man || null) === (at[p.role] || null))) continue;
    for (const p of us) if (p.man || at[p.role]) Object.assign(p, { man: at[p.role] || null, gift: null, style: null, dash: 0, lateAt: 0 });
    for (const p of us) if (p.man) {   // what does not work in this place rests; so does a style another of them has
      if (p.man.gift && giftOk(p, p.man.gift)) p.gift = p.man.gift; const k = p.man.act; if (!k || !styleOk(p, k)) continue;
      const mates = us.filter(q => q !== p && (q.style === k || FORWARD.includes(k) && FORWARD.includes(q.style))); if (mates.some(q => q.man)) continue; for (const q of mates) q.style = null; p.style = k;
    }
  }
}
const menTold = () => Object.fromEntries(body.filter(p => p.man).map(p => [p.i, { name: p.man.name, rank: p.man.rank, look: p.man.look }]));
// ---- Formations: a team stands as the club most of its people belong to wants it, with or without a uniform; changes when the uniforms do ----
let forms = ['', ''], SHAPE = [], keepers = [null, null];   // keepers: the club's own, in the place of the usual one
const spotOf = p => SHAPE[p.team].spots[p.role], reshape = () => { SHAPE = forms.map(f => Sim.shapeOf(fmt.size, f)); };
const FIGS = Object.keys(Sim.KIT.KEEPER.FIG), fig = (p, k) => p.role === 0 && !seat[p.i] && keepers[p.team] ? keepers[p.team].fig[FIGS.indexOf(k)] : 0, trait = (p, k) => p.role === 0 && !seat[p.i] && !!keepers[p.team] && keepers[p.team].traits.includes(k);
const keepersTold = () => keepers.map(k => k && { id: k.id, name: k.name, rank: k.rank, look: k.look });
function clubFor(t) {
  const n = new Map(); for (const c of crew()) if (teamOf(c.i) === t && c.club) { const o = n.get(c.club.tag) || { n: 0, no: c.no, club: c.club }; o.n++; if (c.no < o.no) Object.assign(o, { no: c.no, club: c.club }); n.set(c.club.tag, o); }
  const top = [...n.values()].sort((x, y) => y.n - x.n || x.no - y.no)[0]; return top ? top.club : null;
}
// ---- A room for matches between two clubs: each has one side, and only its members play there. The first two clubs to come have them ----
let duel = process.env.DUEL === '1', sides = ['', ''];
const mayTake = c => arena ? [0] : !duel ? [0, 1] : !c.club ? [] : sides.includes(c.club.tag) ? [sides.indexOf(c.club.tag)] : [0, 1].filter(t => !sides[t]);
const both = (all = crew()) => [0, 1].every(t => all.some(c => teamOf(c.i) === t));
const sideName = t => { const c = crew().find(o => teamOf(o.i) === t && o.club && o.club.tag === sides[t]); return c ? c.club.name : ''; };
function freeSides() { if (game.mode !== 'play' && game.mode !== 'goal' && game.mode !== 'end') for (const t of [0, 1]) if (!crew().some(c => teamOf(c.i) === t)) sides[t] = ''; }
const duelFor = c => duel ? { duel: { room: CHECKS ? room.id : '', names: [0, 1].map(sideName), may: mayTake(c), st: !c.vetted ? 'ask' : !c.club ? 'none' : mayTake(c).length ? 'ok' : 'third' } } : {};
function vetted(c) { const first = !c.vetted; c.vetted = true; if (duel && c.i === undefined && (c.choosing || c.watch && (c.browse || game.mode === 'gather'))) c.send(chartFor(c)); return first; }
function setDuel(on) {   // only while nobody has a place
  if (on === duel) return true; if (crew().length) return false;
  duel = on; sides = ['', '']; if (on) hall = true; if (watchers().length && game.mode !== 'wait') { nextFormat(); on ? gather() : newMatch(); } return true;
}
async function settle() {   // the match is over: the lobby pays those who played to the end
  if (!CHECKS) return;
  const [a, b] = game.score, match = 'm' + crypto.randomBytes(10).toString('hex'), all = crew().map(c => ({ c, who: c.who || '', secs: Math.min(7200, Math.round(c.secs || 0)), goals: Math.min(99, c.goals || 0), won: a !== b && teamOf(c.i) === (a > b ? 0 : 1), fig: ['a', 'p', 't', 'd'].map(k => Math.max(0, Math.round((stats[c.i] ? stats[c.i][k] : 0) / (k === 'd' ? Sim.PITCHES.full.FH / 105 : 1)))) }));
  const due = all.filter(o => o.who); for (const o of all) if (!o.who) latest(o.c).send({ t: 'paid' }); if (!due.length) return;
  for (const s of [0, 5, 15, 45, 120]) {
    if (s) await new Promise(r => setTimeout(r, s * 1000)); if (!room.id) break;
    let r = null; try { r = await tell('/rooms/' + room.id + '/pay', { key: room.key, match, ...(duel ? { duel: true } : {}), list: due.map(({ c, ...o }) => ({ ...o, who: latest(c).who || o.who })) }); } catch {}
    if (r && r.code === 200 && Array.isArray(r.list)) { due.forEach((o, i) => { const c = latest(o.c); c.send({ ...r.list[i], t: 'paid' }); if (!r.list[i]) c.send({ t: 'sure', v: 0 }); }); return; }   // sure 0: the page gets a new ticket
  }
  for (const o of due) latest(o.c).send({ t: 'paid' });
}

// ---- Match: the first half of the bodies is yellow (attacks y = 0), the second red (attacks y = FH, and gets everything turned by 180 degrees) ----
// In each team: 0 keeper, then defence, midfield, attack (SHAPES in shared.js). People replace CPUs; keepers stay CPU.
const fmt = { size: 0, pitch: 'full', rules: 0, next: null, note: '' };   // next: what the coming match changes to
const seat = [];   // who plays each body, null = CPU
const teamOf = i => i < fmt.size ? 0 : 1;
let ball = Sim.newBall();   // the one in play; in the training ground the one being looked at (withBall)
const GOAL_SCENE = 8.4;   // seconds: the scorer, then the replay on the phones, which are told (4 + REPLAY in index.html)
const game = { giant: [0, 0], mode: 'wait', ep: 0, score: [0, 0], clock: MATCH, freeze: 0, goalT: 0, endT: 0, first: 0, hold: -1, holdT: 0, thinkT: 0, chase: [-1, -1], owner: -1, side: 0, now: 0, hit: [-9, -9], hitBy: [-1, -1], by: -1, call: null,
  set: null, setN: 0, last: -1, offs: [], foul: null, exempt: false };   // set: the throw-in, corner or free kick going on; last: who touched the ball last; offs: who stood offside at that touch; foul: a trip that may still turn out to be a fair tackle
const rand = (a, b) => a + Math.random() * (b - a);
const people = () => seat.filter(Boolean);
const MAX_WATCH = 10, watchers = () => [...socks].filter(c => c.watch && c.alive);   // they see the match from the yellow side, and take no place

const POSE = ['x', 'y', 'vx', 'vy', 'z', 'vz', 'face', 'nod', 'nodP', 'headT', 'slideT', 'down', 'rest', 'kickT', 'kickAng', 'kickSide', 'noTouch'];
const LIMIT = { x: null, y: null, vx: [-500, 500], vy: [-500, 500], z: [0, 120], vz: [-600, 260], slideT: [0, 0.7], down: [0, 0.9], rest: [0, 0.4], kickT: [0, 0.3], noTouch: [0, 0.4] };
const BALL = Object.keys(ball).filter(k => k !== 'roll' && k !== 'dir');
const SPEED = { vx: 1250, vy: 1250, vz: 700, spin: 6, back: 3, knuckle: 1, dx: 1, dy: 1, rev: 60, sway: 3, swayT: 1, swayTo: 3 };

const turn = (o, team) => {   // between a team's own view and the pitch
  if (!team) return o;
  const r = { ...o };
  if ('x' in r) r.x = FW - r.x;
  if ('y' in r) r.y = FH - r.y;
  for (const k of ['vx', 'vy', 'dx', 'dy']) if (k in r) r[k] = -r[k];
  for (const k of ['face', 'kickAng']) if (k in r) r[k] += Math.PI;
  return r;
};
const pick = (o, keys) => { const r = {}; for (const k of keys) r[k] = Math.round(o[k] * 1000) / 1000; return r; };
function numbers(o, keys) {   // null unless every field is a real number
  if (!o || typeof o !== 'object') return null;
  const r = {};
  for (const k of keys) { if (!Number.isFinite(o[k])) return null; r[k] = o[k]; }
  return r;
}
const body = [];
// the size of the teams and of the pitch; whoever is in the room keeps the team and the nearest place
function setFormat(size, pitch, rules = fmt.rules) {
  if (size === fmt.size && pitch === fmt.pitch && rules === fmt.rules) return true;
  const was = people().map(c => ({ c, team: teamOf(c.i), at: spotOf(body[c.i]) }));
  if (was.length > (size - 1) * 2 || duel && [0, 1].some(t => was.filter(o => o.team === t).length > size - 1)) return false;
  away.clear();   // the places are dealt out anew
  Object.assign(fmt, { size, pitch, rules });
  Sim.setPitch(pitch); Sim.setRules(rules); ({ FW, FH, GW } = Sim); ({ BOX, SIX, SPOT: DOT, CIRCLE } = Sim.PITCHES[pitch]); LIMIT.x = [-50, FW + 50]; LIMIT.y = [-50, FH + 50];
  reshape();
  seat.splice(0, seat.length, ...Array(size * 2).fill(null));
  body.splice(0, body.length, ...Array.from({ length: size * 2 }, (_, i) => ({ i, team: teamOf(i), role: i % size, line: SHAPE[teamOf(i)].spots[i % size][2], touches: 0 })));
  Object.assign(game, { chase: [-1, -1], owner: -1, hold: -1, by: -1, call: null, set: null, foul: null, offs: [], last: -1 }); body.forEach(place);
  for (const { c } of was) c.i = undefined;
  for (const { c, team, at } of was) {
    let best = 1e9;
    for (const t of [0, 1]) for (const s of SHAPE[t].order) {
      const i = s + t * size, [x, d] = SHAPE[t].spots[s], far = (t === team ? 0 : 10) + Math.abs(x - at[0]) * 0.5 + Math.abs(d - at[1]);
      if (!seat[i] && far < best) { best = far; c.i = i; }
    }
    seat[c.i] = c; c.send(hello(c));
  }
  for (const c of watchers()) c.send(hello(c));
  tellNames(); return true;
}
function wantFormat(size, pitch, rules) {   // now if nobody is playing, otherwise after this match
  fmt.note = '';
  if (game.mode === 'gather') { fmt.next = { size, pitch, rules }; return nextFormat(); } fmt.next = size === fmt.size && pitch === fmt.pitch && rules === fmt.rules ? null : { size, pitch, rules };
  if (game.mode === 'wait' || game.mode === 'end') return nextFormat();
  if (fmt.next && !crew().length) { nextFormat(); newMatch(); }   // only CPUs, for somebody who watches
}
function nextFormat() {
  const n = fmt.next; fmt.next = null;
  if (n && !setFormat(n.size, n.pitch, n.rules)) fmt.note = `いま${people().length}人いるため、${n.size}対${n.size}（最大${n.size * 2 - 2}人）にはできません。`;
}
// who stands at the ball for the kick-off: the first of the team who has not been sent off
function striker(team) { const o = SHAPE[team].order; return o.find(r => { const q = body[r + team * fmt.size]; return !(q && (q.off || q.out > 0)); }) ?? o[0]; }
// the kick-off belongs to one team: the ball lies still until its taker kicks it, as at a free kick, and the others stay out of the circle. Who waits too long has it taken for them
const barred = p => !!game.ko && game.ko.team !== p.team && p.role > 0;
function koKick() {
  const p = body[game.ko.p], to = findPass(p, false) || findPass(p, true), g = goalOf(p.team);
  if (gap(p, ball) > Sim.KOFF.near + PR) { const a = goalOf(1 - p.team).y ? 1 : -1; Object.assign(p, { x: FW / 2, y: FH / 2 + a * Sim.KOFF.near, vx: 0, vy: 0 }); moveTo(p); }
  game.ko = null; if (to) sendPass(p, to, 0.9); else strike(p, Math.atan2(g.y - ball.y, g.x - ball.x) + rand(-0.3, 0.3), 330, 0, 0.9);
}
function ring(p) {
  const dx = p.x - FW / 2, dy = p.y - FH / 2, d = Math.hypot(dx, dy) || 1; if (d >= CIRCLE) return;
  p.x = FW / 2 + dx / d * CIRCLE; p.y = FH / 2 + (dx || dy ? dy / d : p.team ? -1 : 1) * CIRCLE;
}
const koTold = team => game.ko ? { q: [game.ko.p, game.ko.team === team ? 1 : 0, Math.ceil(game.ko.t)] } : {};
function place(p) {   // kick-off place
  const [sx, sd] = spotOf(p);
  let x = FW / 2 + sx * FW / 2, y = FH * (1 - Math.min(sd * 0.68, 0.4));
  if (p.role === 0) y = FH - 40;
  if (p.role === striker(p.team)) { x = FW / 2; y = FH / 2 + (game.first === p.team ? Sim.KOFF.near : Math.min(300, CIRCLE + 23)); }
  Object.assign(p, turn({ x, y, vx: 0, vy: 0, face: -Math.PI / 2, kickAng: 0 }, p.team),
    { foot: null, z: 0, vz: 0, nod: 0, nodP: 0, headT: 0, slideT: 0, down: 0, rest: 0, kickT: 0, kickSide: 0, noTouch: 0, floor: 0, safe: 0, heldT: 0, cool: rand(0.1, 0.5), near: 0, slideCd: rand(4, 9), tx: x, ty: y });
}

function freeSeat(may = arena ? [0] : [0, 1]) {   // the team with fewer people, then the first free seat
  const count = t => crew().filter(o => teamOf(o.i) === t).length, t = count(0) <= count(1) ? 0 : 1;
  return [t, 1 - t].filter(t => may.includes(t)).flatMap(t => SHAPE[t].order.map(s => s + t * fmt.size)).find(s => !seat[s] && !kept(s));
}
const hello = c => ({ t: 'hi', ...(c.watch ? { watch: 1 } : {}), i: c.watch ? -1 : c.i, ...(c.key && !c.watch ? { back: c.key } : {}), no: c.no, ...(arena ? { arena: 1 } : {}), size: fmt.size, pitch: fmt.pitch, rules: fmt.rules, scene: GOAL_SCENE, ...(CHECKS ? { room: room.id, sly: c.sly || 0 } : {}) });
function sit(c, m) {   // the place chosen on the chart, unless somebody was quicker or the chart is out of date
  if (game.mode === 'gather' && c.i !== undefined && seat[c.i] === c) {   // changes places while waiting
    if (m.size === fmt.size && Number.isInteger(m.i) && m.i > 0 && m.i < seat.length && m.i !== fmt.size && !seat[m.i] && !kept(m.i) && (!duel || teamOf(m.i) === teamOf(c.i))) { seat[c.i] = null; c.i = m.i; seat[c.i] = c; c.send(hello(c)); }
    return tellNames();
  }
  if (!c.choosing && !c.watch) return;   // whoever watches may come on too
  if (m.size === fmt.size && Number.isInteger(m.i) && m.i > 0 && m.i < seat.length && m.i !== fmt.size && !seat[m.i] && !kept(m.i) && mayTake(c).includes(teamOf(m.i))) return join(c, m.i);
  c.send({ ...chartFor(c), taken: 1 });
}
function watch(c) {   // with nobody playing, the CPUs play for whoever watches
  if (!c.choosing) return; if (arena) return c.send({ ...chartFor(c), crowd: 1 });
  if (watchers().length >= MAX_WATCH) return c.send({ ...chartFor(c), crowd: 1 });
  c.choosing = false; c.watch = true; console.log(`観戦: いま${watchers().length}人`);
  c.send(hello(c)); tellNames();
  if (game.mode === 'gather') c.send(chartFor(c)); else if (game.mode === 'wait') duel ? gather() : newMatch(); else if (game.mode === 'end') c.send({ t: 'wait' }); else snapshot();
}
function join(c, i) {
  c.choosing = c.watch = c.browse = false;
  if (i === undefined) { c.send({ t: 'full' }); return c.close(); }
  const alone = !crew().length;
  let no = 1; while (crew().some(o => o.no === no)) no++;
  Object.assign(c, { i, no, ack: 0, again: false, ready: false, secs: 0, goals: 0, actAt: game.now, idle: 0, key: crypto.randomBytes(16).toString('hex') }); seat[i] = c; if (duel && c.club) sides[teamOf(i)] = c.club.tag; body[i].fouls = body[i].yellow = 0;
  console.log(`参加: P${no}（${teamOf(i) ? '赤' : '黄'}・${Sim.seatName(fmt.size, i % fmt.size, forms[teamOf(i)])}） いま${people().length}人`);
  c.send(hello(c)); tellNames();
  if (arena && game.mode === 'play') return arenaIn(c);
  if (game.mode === 'gather') return;
  if (game.mode === 'wait' || alone) hall ? gather() : newMatch(); else if (game.mode === 'end') c.send({ t: 'wait' });
}
function leave(c) {
  if (c.watch) { c.watch = false; console.log(`観戦をやめた人がいます。いま${watchers().length}人`); return empty(); }
  if (c.i === undefined || seat[c.i] !== c) return;
  seat[c.i] = null; body[c.i].cool = 0.5; if (c.key && !c.quit && room.open) away.set(c.key, { c, until: Date.now() + HOLD * 1000 }); if (duel) freeSides(); if (arena && game.mode === 'play') arenaOut(c.i); tellNames();
  console.log(`${kept(c.i) ? '切断' : '退出'}: P${c.no} いま${people().length}人`);
  empty();
}
function empty() {   // nobody plays: stop, unless somebody still watches
  if (crew().length || game.mode === 'wait') return;
  if (watchers().length && duel) { nextFormat(); return gather(); }
  if (watchers().length) { if (fmt.next || game.mode === 'gather') { nextFormat(); newMatch(); } return; }
  game.mode = 'wait'; sides = ['', '']; console.log('待機中'); nextFormat();
}
function newMatch() {
  if (arena) return arenaStart();
  if (duel && !both()) return gather();   // one of the clubs has gone
  console.log('試合開始'); const was = JSON.stringify([dyes, styles, forms, keepers]); dyeTeams(true); if (JSON.stringify([dyes, styles, forms, keepers]) !== was) tellNames();
  Object.assign(game, { score: [0, 0], clock: MATCH, first: Math.random() < 0.5 ? 0 : 1 });
  for (const c of crew()) Object.assign(c, { again: false, secs: 0, goals: 0, actAt: game.now, idle: 0 });
  for (const p of body) Object.assign(p, { fouls: 0, yellow: 0, out: 0, off: false });
  const some = body.some(p => p.style), men = JSON.stringify(menTold()); giveGifts(); castTeams([0, 1].map(clubFor)); if (some || body.some(p => p.style) || JSON.stringify(menTold()) !== men) tellNames();
  stats = body.map(() => Object.fromEntries(FIGURES.map(k => [k, 0]))); heat = body.map(() => new Uint16Array(HEAT[0] * HEAT[1])); held = [0, 0];
  kickoff();
}
function kickoff() {   // a new ep: whatever the phones sent before it no longer counts
  Object.assign(game, { mode: 'play', freeze: 1.1, ep: game.ep + 1, hold: -1, owner: -1, side: game.first, thinkT: 0, hit: [-9, -9], hitBy: [-1, -1], by: -1, set: null, last: -1, offs: [], foul: null, ko: { team: game.first, p: striker(game.first) + game.first * fmt.size, t: Sim.KOFF.wait } });
  Object.assign(ball, Sim.newBall()); freshPlay();
  body.forEach(place); for (const p of body) { if (p.off) sendOff(p); if (p.out > 0) park(p); }
  Object.assign(ref, { x: FW * 0.62, y: FH * 0.56, vx: 0, vy: 0, face: -2.2 });
  for (const p of body) p.boostT = 0;
  snapshot(); tellGiant(0); tellGiant(1);
}
// what everybody did in the match, by place: goals, assists, shots, passes that arrived, balls won, saves, own goals, distance, passes tried, touches, top speed, fouls, yellow and red cards
const FIGURES = ['g', 'a', 's', 'p', 't', 'v', 'o', 'd', 'k', 'c', 'm', 'f', 'y', 'r'], END = 40, HEAT = [14, 20];   // END: seconds to look at it; everybody pressing "again" starts the next match at once
let stats = [], heat = [], held = [0, 0];   // heat: how long everybody was where, in HEAT squares; held: how long each team had the ball
const play = { pass: false, px: 0, py: 0, by: -1, at: -9, from: [], shot: null, x: [], y: [], t: 0 };   // the last touch, who fed whom, the shot on its way, where everybody was
const count = (i, k, n = 1) => { if (stats[i]) stats[i][k] += n; };
function freshPlay() { Object.assign(play, { pass: false, by: -1, at: -9, from: [], shot: null, x: [], y: [], t: 0 }); }
function noteTouch(p) {
  if (game.mode !== 'play') return;
  const q = body[play.by];
  if (q !== p || game.now - play.at > 0.6) count(p.i, 'c');
  if (q && q !== p) {
    if (q.team === p.team || play.pass && Math.hypot(ball.x - play.px, ball.y - play.py) > 120) count(q.i, 'k');   // lost within 4 m: a duel, not a pass
    if (q.team === p.team) { count(q.i, 'p'); if (play.pass) goodPass(q, p); const r = play.from[q.i]; if (play.pass && r && r.i === p.i && game.now - r.at < 10) duet(q, p); play.from[p.i] = { i: q.i, at: game.now }; }
    else { play.from[p.i] = null; if (p.role && game.now - (p.wonAt ?? -9) > 1.5) { count(p.i, 't'); p.wonAt = game.now; carry(p); if (gifted(p, 'counter')) faster(p, 4); if (gifted(p, 'kaiser')) faster(p, 6); } }
  }
  play.by = p.i; play.at = game.now; play.px = ball.x; play.py = ball.y;
  const g = goalOf(p.team), way = g.y - ball.y, sp = Math.hypot(ball.vx, ball.vy), T = ball.vy * way > 0 ? way / ball.vy : 9;
  if (sp > 330 && T < 2.2 && Math.abs(way) < Math.max(420, FH * 0.36) && Math.abs(ball.x + ball.vx * T - FW / 2) < GW / 2 + 45) {
    if (!play.shot || play.shot.i !== p.i || game.now - play.shot.at > 1) count(p.i, 's'); play.shot = { i: p.i, at: game.now };
    play.pass = false;
  } else {
    if (play.shot && body[play.shot.i].team === p.team) play.shot = null;
    play.pass = sp > Math.max(215, Math.hypot(p.vx, p.vy) * 1.45 + 60);   // faster than a dribble: meant for somebody
  }
}
function noteOut() { if (play.pass && stats[play.by]) count(play.by, 'k'); play.pass = false; }
function noteSave(p) { const s = play.shot; if (s && body[s.i].team !== p.team && game.now - s.at < 2.5) count(p.i, 'v'); play.shot = null; }
function noteGoal(g) {
  const p = body[game.by]; if (!p) return; if (p.team !== g) return count(p.i, 'o');
  if (seat[p.i]) seat[p.i].goals++; count(p.i, 'g'); if (stats[p.i] && stats[p.i].s < stats[p.i].g) stats[p.i].s = stats[p.i].g;
  const f = play.from[p.i]; if (f && game.now - f.at < 8 && body[f.i].team === g) count(f.i, 'a');
}
function noteRuns(dt) {   // looked at five times a second: what the phones send jumps about a little
  if (game.freeze > 0 || (play.t -= dt) > 0) return; play.t += 0.2; held[game.side]++;
  for (const p of body) {
    if (p.out > 0) { play.x[p.i] = p.x; play.y[p.i] = p.y; continue; }
    const d = Math.hypot(p.x - play.x[p.i], p.y - play.y[p.i]); if (d > 3 && d < 110) { count(p.i, 'd', d); if (stats[p.i]) stats[p.i].m = Math.max(stats[p.i].m, Math.min(d / 0.2, Math.hypot(p.vx, p.vy))); }
    if (heat[p.i]) heat[p.i][clamp(Math.floor(p.y / FH * HEAT[1]), 0, HEAT[1] - 1) * HEAT[0] + clamp(Math.floor(p.x / FW * HEAT[0]), 0, HEAT[0] - 1)]++;
    play.x[p.i] = p.x; play.y[p.i] = p.y; }
}
const warm = h => { const top = Math.max(1, ...h); return Array.from(h, v => (v ? Math.max(1, Math.round(v / top * 35)) : 0).toString(36)).join(''); };   // one character a square
// cards: with them the pages can ask the lobby for friendship; what is on them only the lobby can read
function sendStats() { for (const c of [...people(), ...watchers()]) c.send({ t: 'stats', v: stats.map(s => FIGURES.map(k => Math.round(s[k]))), heat: heat.map(warm), held, skills: seat.map((o, i) => o ? o.skills || null : body[i].gift ? [Sim.KIT.SKILLS.indexOf(body[i].gift)] : []), cards: seat.map(o => o && o.card || ''), left: END }); }
function finish() { game.mode = 'end'; game.endT = END; console.log(`試合終了 黄${game.score[0]} - ${game.score[1]}赤`); snapshot(); sendStats(); settle(); nextFormat(); }

// names on the shirts: sent to everybody when they change, not with every picture of the match
const cleanName = s => [...(typeof s === 'string' ? s : '').slice(0, 60).normalize('NFKC').replace(/\p{Extended_Pictographic}|\uFE0F|[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/ +/g, ' ').trim()].slice(0, 10).join('').trim();
let renamed = false;
setInterval(() => { if (renamed) tellNames(); }, 400).unref();
function tellNames() {
  renamed = false; dyeTeams(); const v = {}, clubs = {}, titles = {}, free = freeSeat() === undefined ? 0 : 1;   // free: is there a place for one who watches
  for (const c of people()) { if (c.name) v[c.i] = c.name; if (c.club) clubs[c.i] = c.club.name; if (c.title) titles[c.i] = c.title; }
  const tops = [0, 1].map(clubFor), caps = people().filter(c => c.club && c.club.boss && tops[teamOf(c.i)].tag === c.club.tag).map(c => c.i);   // the captain of the club a team plays as wears the band
  for (const c of [...people(), ...watchers()]) c.send({ t: 'names', v, free, clubs, titles, caps, kits: dyes, styles, pow: powers(), forms, gks: keepersTold(), men: menTold(), crests: tops.map(c => c ? c.crest : 0), acts: stylesTold() });
  if (game.mode === 'gather') return tellHall();
  for (const c of socks) if (c.choosing || c.browse && c.watch) c.send(chartFor(c));
}

function onMessage(c, m) {
  if (m.t === 'join') return knock(c, m);
  if (m.t === 'bye') { c.quit = true; return c.close(); }   // leaves on purpose
  if (m.t === 'sit') return sit(c, m);
  if (m.t === 'watch') return watch(c);
  if (m.t === 'seats') { if (c.watch && (c.browse = m.v === 1)) c.send(chartFor(c)); return; }   // looks at the chart while the match goes on
  if (m.t === 'ping') return c.send({ t: 'pong', at: m.at });
  if (m.t === 'got') return arrived(c, m.h);
  if (m.t === 'boot') { if (Number.isInteger(m.v) && m.v >= 0 && m.v < 40) c.boot = m.v; return; }   // only for how it looks
  if (m.t === 'look') { if (Number.isInteger(m.v) && m.v > 0 && m.v < Sim.LOOKTOP) { c.look = m.v; c.more = Number.isInteger(m.m) && m.m > 0 && m.m < 1e4 ? m.m : 0; c.firm = Sim.traits(Sim.bodyOf(m.v)).firm; } return; }   // shirt number, skin, hair and what is worn; m: a second thing on the face and on the arms
  if (m.t === 'who') { if (CHECKS && typeof m.v === 'string' && /^[0-9a-f]{64}\.[a-z0-9]{10,40}$/.test(m.v)) { c.who = m.v; c.due = true; } return; }   // a ticket from the lobby
  if (m.t === 'skills') { if (CHECKS) return; const club = clubOf(m.club); { const v = titleOf(m.title); if (v !== (c.title || '')) { c.title = v; renamed = true; } } if (JSON.stringify(club) !== JSON.stringify(c.club || null)) { c.club = club; renamed = true; c.vetted = false; } if (!c.vetted) vetted(c); if (Array.isArray(m.v) && m.v.length <= 16 && m.v.every(k => Number.isInteger(k) && k >= 0 && k < 100)) c.skills = [...new Set(m.v)]; for (const k of PERKS) c[k] = m.q && m.q[k] >= 1 && m.q[k] <= 2 ? m.q[k] : 0; c.send({ t: 'sly', v: c.sly }); if (c.i !== undefined) { const p = body[c.i]; tellGiant(p.team); } return; }   // only shown, and only after the match
  if (m.t === 'name') { const v = cleanName(m.v); if (v !== (c.name || '')) { c.name = v; renamed = true; } return; }
  if (m.t === 'say') {   // a shout: everybody hears who it was; a call for the ball also reaches the CPUs of the team
    const own = m.v === 8 ? Sim.cleanText(m.x, Sim.WORD) : ''; if (m.v === 8 && (!own || Date.now() - (c.wroteAt || 0) < 2000)) return;   // 8: words of one's own, not so often
    if (c.i === undefined || !Number.isInteger(m.v) || m.v < 0 || m.v > 8 || game.now - (c.said ?? -9) < 0.6 && Date.now() - (c.saidAt || 0) < 600) return;
    c.said = game.now; c.saidAt = Date.now(); if (own) c.wroteAt = c.saidAt;
    if (m.v === 1 || m.v === 2) game.call = { i: c.i, till: game.now + 2.5 };
    for (const o of [...people(), ...watchers()]) if (o !== c) o.send({ t: 'say', i: c.i, v: m.v, ...(own ? { x: own } : {}) });
    return;
  }
  if (m.t === 'emo') {   // a celebration: only for show. v = -1 ends it
    if (c.i === undefined || !Number.isInteger(m.v) || m.v < -1 || m.v >= Sim.MOVES || m.v >= 0 && Date.now() - (c.emoAt || 0) < 250) return;
    if (m.v >= 0) { c.emoAt = Date.now(); cheerUp(body[c.i]); }
    for (const o of [...people(), ...watchers()]) if (o !== c) o.send({ t: 'emo', i: c.i, v: m.v });
    return;
  }
  if (m.t === 'ready') { if (c.i !== undefined && game.mode === 'gather') { c.ready = m.v === 1; tellHall(); } return; }
  if (m.t === 'again') { if (c.i === undefined) return; c.again = true; if (game.mode === 'end' && people().every(o => o.again)) newMatch(); return; }
  if (c.i === undefined || (game.mode !== 'play' && game.mode !== 'goal') || m.ep !== game.ep) return;
  if (m.t === 'me') arrived(c, m.h);
  if (!arena) return played(c, m);
  if (m.t === 'ball') { c.idle = 0; return called(c, m.v === 1); }
  if (m.t === 'grab') return;   // everybody trains in peace
  if (m.t === 'touch' && Number.isInteger(m.k) && m.k !== c.k && slots[m.k] && slots[m.k].on) mine(c, m.k);   // touched before the phone heard that it is after another one
  withBall(c.k, () => played(c, m));
}
// How far a phone may move its runner: counted by the clock on the wall from the last place that was believed, not from where the runner was carried on to in between.
// Somebody who stood still, or whose line was cut, has LEAP in hand; more comes in at PACE a second (nobody is faster than 500, see LIMIT). Whoever wants more gets as far as it lasts
const LEAP = 250, PACE = 540;
function walk(c, p, b) {
  const at = performance.now(); let f = p.foot; if (!f || f.c !== c) f = p.foot = { c, x: p.x, y: p.y, left: LEAP, at };
  f.left = Math.min(LEAP, f.left + (at - f.at) / 1000 * PACE); f.at = at;
  const far = Math.hypot(b.x - f.x, b.y - f.y), go = Math.min(far, f.left); f.left -= go;
  if (go < far) { b.x = f.x + (b.x - f.x) / far * go; b.y = f.y + (b.y - f.y) / far * go; }
}
function played(c, m) {
  const p = body[c.i];
  if (p.out > 0) { c.idle = 0; if (m.t === 'touch' && Number.isInteger(m.n)) { c.ack = m.n; c.ackAt = clockNow(); } return; }   // off the pitch
  if (m.t !== 'me' || m.p && Math.hypot(m.p.vx, m.p.vy) > 20) { c.actAt = game.now; c.idle = 0; }   // standing about is not paid
  if (m.t === 'me') {
    let b = numbers(m.p, POSE); if (!b) return;
    b = turn(b, p.team);
    if (p.moved > game.now && Math.hypot(b.x - p.x, b.y - p.y) > 90) return;   // sent before the phone heard that it takes the throw or kick
    p.moved = 0;
    for (const k in LIMIT) b[k] = clamp(b[k], LIMIT[k][0], LIMIT[k][1]);
    if (!arena) walk(c, p, b);   // the training ground pays nothing: there everybody is simply where their phone says
    Object.assign(p, b); if (barred(p)) ring(p); if (p.foot) { p.foot.x = p.x; p.foot.y = p.y; }
  }
  if (m.t === 'show') {   // the overhead kick, for the others to see
    if (game.mode === 'play' && may(c, 'bike') && Date.now() - (c.showAt || 0) > 900) { c.showAt = Date.now(); for (const o of [...people(), ...watchers()]) if (o !== c) o.send({ t: 'show', ep: game.ep, i: c.i }); }
    return;
  }
  if (m.t === 'skill') {   // a move with the ball (k: 0 roulette, 1 elastico, 2 V turn, 3 just won it): for a moment only a sliding tackle gets the ball
    if (m.k === 4) { if (m.v === 1 && game.mode === 'play' && game.freeze <= 0) through(c, p, Number.isInteger(m.i) ? body[m.i] : null); return; }
    if (m.k === 5) {   // only pretends to kick: a CPU near by falls for it, most of the time
      if (!may(c, 'fake') || game.mode !== 'play' || game.freeze > 0 || game.now - (p.skillAt ?? -9) < 1.2 || lying(p) || gap(p, ball) > REACH + 45) return; p.skillAt = game.now; let sold = false;
      for (const q of body) if (q.team !== p.team && !seat[q.i] && q.role && !lying(q) && gap(q, p) < 120 && Math.abs(angDiff(Math.atan2(q.y - p.y, q.x - p.x), p.face)) < 1.2 && Math.random() < (gifted(q, 'read') ? 0.4 : 0.8)) { Object.assign(q, { rest: 0.5, cool: 0.8, near: 0, kickT: 0.2, kickAng: q.face }); sold = true; }
      if (sold) c.send({ t: 'beat', ep: game.ep }); return;
    }
    if (m.k !== 3 && !may(c, m.k === 1 ? 'elastico' : m.k === 2 ? 'vturn' : 'roulette')) return;
    if (m.v === 1 && game.mode === 'play' && game.freeze <= 0 && game.now - (p.skillAt ?? -9) > 1.2 && !lying(p) && within(p, asSeen(p, m.s))) {
      if (m.k === 3) for (const q of body) if (q.team !== p.team && !seat[q.i] && q.role && gap(q, ball) < 75) Object.assign(q, { rest: 0.5, cool: 0.8, near: 0 });   // the one who lost it needs a moment
      Object.assign(p, { skillAt: game.now, guard: m.k === 1 ? 0.36 : m.k === 2 ? 0.32 : m.k === 3 ? 0.4 : 0.53 }); p.trick = m.k === 3 ? 0 : p.guard;
    }
    return;
  }
  if (m.t === 'keep') {   // shields the ball with the body; said again every quarter of a second
    p.keep = m.v === 1 && !(p.lost > game.now) && game.mode === 'play' && !game.set && !lying(p) && within(p, asSeen(p, m.s)) ? game.now + 0.45 : 0; return;
  }
  if (m.t === 'free') {   // the one who is held taps the holder
    if (p.heldT > 0) { p.heldT = 0; const h = seat[p.heldBy]; if (h) h.send({ t: 'shaken', ep: game.ep }); }
    return;
  }
  if (m.t === 'letgo') {
    for (const q of body) if (q.heldT > 0 && q.heldBy === p.i) { q.heldT = 0; if (seat[q.i]) seat[q.i].send({ t: 'held', ep: game.ep, s: 0 }); }
    return;
  }
  if (m.t === 'grab') {   // holds an opponent back for a moment: both are slower
    const q = Number.isInteger(m.i) ? body[m.i] : null;
    if (!q || q.team === p.team || q.role === 0 || game.mode !== 'play' || game.freeze > 0 || game.owner === p.i || lying(p) || lying(q) || q.z > 20 || game.set || gap(p, q) > 110 || game.now - (p.grabAt ?? -9) < (m.q === 1 && may(c, 'arms') ? 2.6 : 3.8) || game.now < (p.grabFree ?? -9) || q.heldT > 0) return;
    const long = Number.isFinite(m.s) ? Math.min(CHECKS ? 1.5 + 0.6 * sureOf(c, 'grip') : 2.7, Math.max(1.5, m.s)) : 1.5;   // some hold on for longer
    p.grabAt = game.now; p.grabFree = game.now + long + 1.1; q.heldT = long; q.heldBy = p.i; q.pulled = 0; c.send({ t: 'grabbed', ep: game.ep, i: q.i, s: long });
    if (seat[q.i]) seat[q.i].send({ t: 'held', ep: game.ep, s: long, n: m.n === 2 && may(c, 'grip') ? 2 : 1, by: p.i });
    return;
  }
  if (m.t === 'touch') {
    if (Number.isInteger(m.n)) { c.ack = m.n; c.ackAt = clockNow(); }
    const set = game.set; if (set && (set.phase !== 1 || set.taker !== p.i)) return;
    if (game.ko && (game.ko.p !== p.i || m.g !== 1)) return;   // the kick-off is a kick, not a dribble
    const reads = CHECKS ? sureOf(c, 'read') : m.r, sees = Number.isFinite(reads) && reads > 0 ? 0.2 + 0.1 * Math.min(2, reads) : 0;   // some read a move sooner: it protects the ball for a shorter time
    if (!set && p.slideT <= 0 && body.some(q => q.team !== p.team && guarded(q) && q.guard > sees * (q.trick || 0) && gap(q, ball) < 48)) return;
    if (!set && p.slideT <= 0 && body.some(q => q.team !== p.team && shields(q, p))) return;
    if (!set && p.slideT <= 0 && p.through > game.now) return;   // between the legs
    if (!set && p.lost > game.now) return;   // the ball has just been poked away: what was sent before that no longer counts
    // answered either way: a refused kick is corrected by the next snapshot
    let b = numbers(m.b, BALL); if (!b || game.mode !== 'play' || game.freeze > 0 || p.floor > 0 || game.hold >= 0) return;
    b = turn(b, p.team);
    const was = asSeen(p, m.s);   // where the phone had the ball when it was touched
    if (!within(p, was) || was.z - p.z > 110 || was.z - p.z < -50) return;
    const fast = Math.hypot(b.vx, b.vy) / SPEED.vx; if (fast > 1) { b.vx /= fast; b.vy /= fast; }   // slower, but the same way
    for (const k in SPEED) b[k] = clamp(b[k], -SPEED[k], SPEED[k]);
    if (Math.hypot(b.x - was.x, b.y - was.y) > 70 || Math.abs(b.z - was.z) > 60) { b.x = was.x; b.y = was.y; b.z = was.z; }
    b.x = clamp(b.x, BR, FW - BR); b.y = clamp(b.y, BR, FH - BR); b.z = Math.max(0, b.z);
    if (set) {
      if (set.kind === THROW) { const v = Math.hypot(b.vx, b.vy), top = 640 * (1 + 0.25 * fits(p, 'toss', 'SB')), k = v > top ? top / v : 1, s = ball.x < FW / 2 ? 1 : -1; b.vx *= k; b.vy *= k; if (b.vx * s < 30) b.vx = 30 * s; b.vz = Math.min(b.vz, 330); }
      return live(p, () => { Object.assign(ball, b); touched(p, set.kind === THROW ? 0.6 : 0.3); });
    }
    if (m.g === 1) p.sentAt = game.now;   // a kick, not a touch on the run
    Object.assign(ball, b); if (slot && Math.hypot(b.vx, b.vy) > 90) c.stick = game.now + STICK;
    touched(p, 0.2);
  }
}
// ---- Lag: a phone sees the ball a little late. Its touch is judged by the ball it saw, up to LENIENT back, unless an opponent has played it well away since ----
const LENIENT = 150; let trail = [];   // ms
const clockNow = () => Math.max(0, last - acc * 1000);   // the time of what `body` and `ball` say now
const within = (p, b) => Math.hypot(b.x - p.x, b.y - p.y) <= REACH + 45;
function leaveTrail() { trail.push({ at: clockNow(), x: ball.x, y: ball.y, z: ball.z, by: game.last, n: game.last >= 0 ? body[game.last].touches : 0, ep: game.ep }); if (trail.length > 40) trail.shift(); }
function asSeen(p, at) {   // the present ball, or the one of that moment if only that one was in reach
  if (within(p, ball) || !Number.isFinite(at) || game.set || game.hold >= 0) return ball;
  const from = Math.max(at, clockNow() - LENIENT); let b = null; for (const t of trail) if (t.ep === game.ep && t.at >= from - 9) { b = t; break; }
  if (!b || !within(p, b)) return ball;
  const q = body[game.last], other = q && q.team !== p.team && (b.by !== game.last || b.n !== q.touches);   // played by an opponent since
  return other && gap(p, ball) > REACH + 115 ? ball : b;
}
function touched(p, noTouch) {
  if (p.slideT > 0) p.won = game.now;   // the ball in a sliding tackle
  if (game.offs.includes(p.i)) { p.noTouch = noTouch; p.touches++; return whistle(OFFSIDE, 1 - p.team, p.x, p.y, p.i); }
  game.last = p.i; game.offs = fmt.rules & 1 && !game.exempt ? body.filter(q => q.team === p.team && q !== p && isOff(q)).map(q => q.i) : [];
  for (const q of body) if (q.team !== p.team && q.keep > game.now && gap(q, ball) < 60) { q.keep = 0; q.lost = game.now + 0.35; }
  if (slot) { slot.n++; if (seat[p.i]) slot.man = p.i; } else noteTouch(p);
  p.noTouch = noTouch; p.touches++; game.side = p.team; game.hit[p.team] = game.now; game.hitBy[p.team] = p.i; }
// a shot counts for the attacker even when a defender got something on it; otherwise it is an own goal
function scorer(g) { return game.hitBy[g] >= 0 && (game.now - game.hit[g] < 3 || game.hit[g] >= game.hit[1 - g]) ? game.hitBy[g] : game.hitBy[1 - g]; }

// ---- Offside ----
const up = (team, y) => team ? FH - y : y;   // distance from the line a team attacks
function offLine(team) {   // the last but one opponent, the ball or the halfway line, whichever is nearest to the goal
  let a = 1e9, b = 1e9; for (const q of body) if (q.team !== team) { const d = up(team, q.y); if (d < a) { b = a; a = d; } else if (d < b) b = d; }
  return Math.min(b, up(team, ball.y), FH / 2);
}
const isOff = q => up(q.team, q.y) < offLine(q.team) - 5 - 14 * Math.min(1.5, fits(q, 'brink', 'FW'));   // one born on the line gets away with half a body

// ---- Throw-ins, goal kicks, corners, free kicks and penalties: first the whistle, while the ball rolls out (phase 0), then one player gets the ball and everybody waits (phase 1) ----
const THROW = 0, GOALKICK = 1, CORNER = 2, FREE = 3, OFFSIDE = 4, PENALTY = 5;
function whistle(kind, team, x, y, by = -1) {
  if (game.set || game.mode !== 'play') return;
  game.set = { n: game.setN = (game.setN + 1) % 1000, kind, team, x: clamp(x, 12, FW - 12), y: clamp(y, 12, FH - 12), by, phase: 0, t: 0.9, taker: -1 };
  Object.assign(game, { hold: -1, offs: [], foul: null, owner: -1, side: team, thinkT: 0 });
  if (kind === OFFSIDE) trapped(team);
  for (const p of body) if (p.heldT > 0) { p.heldT = 0; if (seat[p.i]) seat[p.i].send({ t: 'held', ep: game.ep, s: 0 }); }
}
function outOfPlay() {
  noteOut();
  const by = game.last < 0 ? game.side : teamOf(game.last);
  if (ball.y >= -BR && ball.y <= FH + BR) return whistle(THROW, 1 - by, ball.x < 0 ? 0 : FW, clamp(ball.y, 40, FH - 40));
  const owner = ball.y < 0 ? 1 : 0, side = ball.x < FW / 2 ? -1 : 1, line = owner ? 0 : FH, inward = owner ? 1 : -1;   // owner: the team whose goal line it is
  if (by === owner) whistle(CORNER, 1 - owner, side < 0 ? 0 : FW, line);
  else whistle(GOALKICK, owner, FW / 2 + side * SIX[0] * 0.6, line + inward * SIX[1]);
}
// ---- The umpire: runs after the ball, and only what happens near by is a foul. Cards for the third foul (then every second one) and for stopping a clear chance ----
const ref = { x: 0, y: 0, vx: 0, vy: 0, face: 0 }, OUT = 60, MANY = 3;   // OUT: seconds of play without the one who was sent off
const umpire = () => (fmt.rules & 8) > 0;
// skills that others feel: sly and act (the umpire), maker (a pass), line (offside), giant (behind), toss (long throws), mood (a celebration), coach (the keeper), brink (offside), water (winning the ball), pal (the ball stays near). 0 = not there, 1 to 2
const PERKS = ['sly', 'act', 'maker', 'line', 'giant', 'toss', 'mood', 'coach', 'brink', 'water', 'pal', 'duo'], has = (p, k) => !p ? 0 : seat[p.i] ? seat[p.i][k] || 0 : p.gift === k ? 1 : 0, slyOf = p => has(p, 'sly');
const fits = (p, k, kind) => has(p, k) * (Sim.seatIs(fmt.size, p.role, kind, forms[p.team]) ? 1 : 0.3 + 0.7 * styleOf(p.team, 'total'));   // a little anywhere, all of it in the right place
// Now and then a CPU has one skill of its own for a match, never more. Only those that do something in the hands of a CPU, and in the right place
const GIFTED = process.env.GIFTED !== undefined ? +process.env.GIFTED : process.env.SIMTEST ? 0 : 0.25;   // how many of them
const { GIFTS, PLACE } = Sim.KIT.HELPER;
function giveGifts() {
  for (const p of body) {
    p.man = p.gift = null; if (!p.role || Math.random() >= GIFTED) continue;
    const all = []; for (const kind in GIFTS) if (!kind || Sim.seatIs(fmt.size, p.role, kind, forms[p.team])) for (const k of GIFTS[kind].split(' ')) if (kind !== 'DF' || !PLACE[k] || Sim.seatIs(fmt.size, p.role, PLACE[k], forms[p.team])) all.push(k, ...(Sim.KIT.starsOf(k) < 3 ? [k] : []), ...(Sim.KIT.starsOf(k) < 2 ? [k] : []));   // the rare ones are rare here too
    p.gift = all[Math.floor(Math.random() * all.length)];
  }
  giveStyles();
}
// Play styles (Sim.CPUSTYLES): where a CPU stands, when it runs and whom it plays to; never how fast or how hard. Apart from the skill above: a CPU can have both. A person who takes the place does not have it, and when they go it is there again
const STYLED = process.env.STYLED !== undefined ? +process.env.STYLED : process.env.SIMTEST ? 0 : 0.15, ONLY = process.env.CPUSTYLES ? process.env.CPUSTYLES.split(',') : null;   // how many have one; ONLY: these and no others
const FORWARD = ['inv', 'wingback', 'libero'], styled = (p, k) => p.style === k && !seat[p.i];   // FORWARD: defenders who leave their place, one in a team
const styleOk = (p, k) => Sim.styleFits(k, fmt.size, p.role, forms[p.team]) && !(k === 'sweep' && keepers[p.team]);   // a club's own keeper plays as the club made him
function giveStyles() {
  for (const p of body) Object.assign(p, { style: null, dash: 0, lateAt: 0, lateFree: 0, heldUp: -9 }); if (arena) return;
  for (const p of [...body].sort(() => Math.random() - 0.5)) {
    if (Math.random() >= STYLED) continue; const had = body.filter(q => q.team === p.team && q.style).map(q => q.style), out = had.some(k => FORWARD.includes(k));
    const all = Object.keys(Sim.CPUSTYLES).filter(k => (!ONLY || ONLY.includes(k)) && !had.includes(k) && !(out && FORWARD.includes(k)) && styleOk(p, k)); if (all.length) p.style = all[Math.floor(Math.random() * all.length)];
  }
}
const stylesTold = () => Object.fromEntries(body.filter(p => p.style && !seat[p.i]).map(p => [p.i, p.style]));
// where the style wants him, across and up the pitch; depth: how far up the ball is
function styleSpot(p, mine, depth, across, x, d) {
  const side = x < 0 ? -1 : 1, spot = spotOf(p)[0] < 0 ? -1 : 1;
  switch (p.style) {
    case 'brk': return [x, mine ? d : d + 0.05];
    case 'target': return [x * 0.4, mine ? d : d + 0.05];
    case 'false9': return mine ? [x * 0.3, clamp(Math.min(d - 0.15, depth + 0.04), 0.3, 0.7)] : [x, d];
    case 'winger': return mine ? [spot * 0.93, d] : [x, d];
    case 'inv': return mine && depth > 0.3 && body.filter(q => q.team === p.team && q !== p && q.line === 1 && !(q.out > 0)).length > 1 ? [spot * 0.14, clamp(depth - 0.06, 0.32, 0.55)] : [x, d];
    case 'wingback': return mine && depth > 0.42 ? [spot * 0.88, clamp(depth + 0.04, 0.35, 0.7)] : [x, d];
    case 'sweeper': return [clamp(x * 0.3 + across * 0.25, -0.6, 0.6), Math.max(0.07, d - (mine ? 0.1 : 0.08))];
    case 'box': return [x, mine ? clamp(depth + 0.12, 0.25, 0.88) : clamp(depth - 0.1, 0.1, 0.5)];
    case 'regi': return mine ? [side * Math.abs(x) * 0.5, Math.min(d, clamp(depth - 0.06, 0.24, 0.5))] : [x, d];
  }
  return [x, d];
}
function aceOf(team) {   // the midfielder or forward of a team who has had most to do with its goals; a person before a CPU; before there are any, its centre forward
  const all = body.filter(q => q.team === team && q.line > 1 && !(q.out > 0)), n = q => stats[q.i] ? stats[q.i].g + stats[q.i].a : 0, top = Math.max(0, ...all.map(n)), of = top ? all.filter(q => n(q) === top) : all.filter(q => q.line === 3);
  return (of.length ? of : all).sort((a, b) => (top ? (seat[b.i] ? 1 : 0) - (seat[a.i] ? 1 : 0) : 0) || Math.abs(spotOf(a)[0]) - Math.abs(spotOf(b)[0]))[0];
}
const gifted = (p, k) => p.gift === k && !seat[p.i], faster = (p, s) => { if (!(p.boostT > s)) { p.boostT = s; p.boostK = 1; } };
function perk(p, k, v, more) { if (seat[p.i]) seat[p.i].send({ t: 'perk', ep: game.ep, k, v: cent(v) / 100, ...more }); }
function tellGiant(team) {
  const v = game.score[team] < game.score[1 - team] && game.mode !== 'end' ? Math.max(0, ...body.filter(p => p.team === team).map(p => has(p, 'giant'))) : 0; game.giant[team] = v;
  for (const p of body) if (p.team === team) perk(p, 'giant', v);
}
function goodPass(q, p) {   // from q to p: runs faster for a while
  const v = fits(q, 'maker', 'MF'); if (!v || Math.hypot(p.x - play.px, p.y - play.py) < 120) return;
  p.boostT = 3; p.boostK = v; perk(p, 'maker', v, { s: 3 }); perk(q, 'maker', v, { s: 0 });
}
function cheerUp(p) {   // a celebration near team-mates gives them breath
  const v = has(p, 'mood'); if (!v || game.mode !== 'play' || p.out > 0 || game.now - (p.moodAt ?? -99) < 20) return; const near = body.filter(q => q !== p && q.team === p.team && seat[q.i] && !(q.out > 0) && gap(q, p) < 400); if (!near.length) return;
  p.moodAt = game.now; for (const q of near) perk(q, 'mood', v, { s: 1 }); perk(p, 'mood', v, { s: 0 });
}
function duet(q, p) {   // two who play the ball to and fro: both run faster for a while
  const v = Math.max(has(q, 'duo'), has(p, 'duo')); if (v) for (const o of [q, p]) { perk(o, 'duo', v, { s: 5 }); if (!seat[o.i]) Object.assign(o, { boostT: 5, boostK: 0.75 * v }); }
}
function through(c, p, q) {   // the ball between the legs of q, who cannot get at it for a moment; not when they are just reaching for it
  if (!q || q.team === p.team || q.role === 0 || q.out > 0 || !may(c, 'meg') || game.set || game.now - (p.megAt ?? -9) < 3.5 || lying(p) || gap(p, q) > 110 || gap(p, ball) > REACH + 45) return;
  p.megAt = game.now; if (seat[q.i] ? q.rest > 0 || q.kickT > 0 : Math.random() < 0.25) return;
  q.through = game.now + 0.45; if (seat[q.i]) seat[q.i].send({ t: 'meg', ep: game.ep }); else Object.assign(q, { rest: 0.45, cool: 0.8, near: 0 });
}
function carry(p) {   // the water carrier won the ball: those near by get some breath back
  const v = fits(p, 'water', 'MF'); if (!v || p.out > 0 || game.now - (p.waterAt ?? -99) < 10) return; const near = body.filter(q => q !== p && q.team === p.team && seat[q.i] && !(q.out > 0) && gap(q, p) < 500); if (!near.length) return;
  p.waterAt = game.now; for (const q of near) perk(q, 'water', v, { s: 1 }); perk(p, 'water', v, { s: 0 });
}
const coached = team => body.reduce((m, p) => p.team === team && !(p.out > 0) ? Math.max(m, fits(p, 'coach', 'DF')) : m, 0);   // how well the keeper is told what is coming
function trapped(team) {   // the other side was offside: everybody gets some breath back
  const v = Math.max(0, ...body.filter(p => p.team === team).map(p => fits(p, 'line', 'CB'))); if (v) for (const p of body) if (p.team === team) perk(p, 'line', v);
}
const seen = (x, y, p, q) => Math.hypot(ref.x - x, ref.y - y) / Sim.glance(Math.atan2(y - ref.y, x - ref.x) - ref.face) * (1 + 0.5 * slyOf(p)) / (1 + 0.5 * has(q, 'act'));   // up to 1 = in sight. p did it: for a sly one the umpire has to be nearer; q suffered it: an actor is seen from further away
function stepRef(dt) {
  if (!umpire() || game.freeze > 0) return;
  const s = game.set, k = clamp(FH / 3180, 0.5, 1), on = goalOf(game.side).y ? 1 : -1, who = s && s.phase === 0 && s.card ? body[s.by] : null, at = s && s.phase === 1 ? s : ball, side = at.x < FW / 2 ? 1 : -1;
  const x = who ? who.x + side * 55 : clamp(at.x + side * 150 * k, 30, FW - 30), y = who ? who.y : clamp(at.y - on * 170 * k, 60, FH - 60), dx = x - ref.x, dy = y - ref.y, d = Math.hypot(dx, dy) || 1, v = d < 14 ? 0 : Math.min(d * 1.8, who ? 300 : 225);
  ref.vx += (dx / d * v - ref.vx) * Math.min(1, dt * 4); ref.vy += (dy / d * v - ref.vy) * Math.min(1, dt * 4); ref.x += ref.vx * dt; ref.y += ref.vy * dt;
  const to = who || ball; ref.face += angDiff(Math.atan2(to.y - ref.y, to.x - ref.x), ref.face) * Math.min(1, dt * 6);
}
function clearChance(q, p) {   // q had the ball near the goal, with nobody but the keeper and the one who did it in the way
  if (!q || !(game.owner === q.i || game.last === q.i && gap(q, ball) < 90)) return false;
  const d = up(q.team, q.y); if (d > FH * 0.36 || Math.abs(q.x - FW / 2) > FW * 0.36) return false;
  return !body.some(o => o.team !== q.team && o !== p && o.role && !lying(o) && up(q.team, o.y) < d + 10);
}
function foulBy(p, x, y, trip = true, chance = false) {   // in the area of the one who did it: a penalty
  if (game.set || game.mode !== 'play') return;
  const own = p.team ? 0 : FH, inBox = Math.abs(y - own) < BOX[1] && Math.abs(x - FW / 2) < BOX[0];
  if (inBox) whistle(PENALTY, 1 - p.team, FW / 2, Math.abs(own - DOT), p.i); else whistle(FREE, 1 - p.team, x, y, p.i);
  p.fouls = (p.fouls || 0) + 1; count(p.i, 'f');
  // straight off for a clear chance, but not in the smallest teams, nor when a tackle for the ball gives a penalty anyway
  let v = chance ? inBox && trip || fmt.size < 5 ? 1 : 2 : p.fouls >= MANY && (p.fouls - MANY) % 2 === 0 ? 1 : 0; if (!v) return;
  if (v === 1 && p.yellow) v = 3;   // the second yellow
  if (v === 1) p.yellow = 1; else p.off = true;
  if (v !== 2) count(p.i, 'y'); if (v !== 1) count(p.i, 'r');
  game.set.card = v; game.set.t = 2.8;
  for (const c of [...people(), ...watchers()]) c.send({ t: 'card', ep: game.ep, i: p.i, v, why: chance ? 1 : 0 });
}
function park(p) { Object.assign(p, { x: p.team ? FW + 34 : -34, y: FH / 2 + (p.team ? 1 : -1) * 34 * p.role, vx: 0, vy: 0, z: 0, vz: 0, face: p.team ? Math.PI : 0, slideT: 0, down: 0, floor: 0, rest: 0, heldT: 0, kickT: 0, nod: 0, headT: 0, keep: 0 }); }
function moveTo(p) { p.foot = null; if (seat[p.i]) { p.moved = game.now + 1.5; seat[p.i].send({ t: 'take', ep: game.ep, ...turn({ x: p.x, y: p.y, face: p.face }, p.team) }); } }
function sendOff(p) { Object.assign(p, { off: false, out: OUT, yellow: 0, fouls: 0 }); park(p); moveTo(p); }
function comeBack(p) { Object.assign(p, { out: 0, x: p.team ? FW - 14 : 14, safe: 1.5, cool: 0.5 }); moveTo(p); }
const room4 = (s, p) => s.kind === PENALTY ? CIRCLE : p.team === s.team ? 48 : s.kind === THROW ? 75 : Math.min(230, CIRCLE);   // how far the others stay away
function setUp(s) {
  s.phase = 1; let who = -1, best = 1e9; for (const p of body) if (p.off) sendOff(p);
  for (const p of body) {   // the nearest; rather a person than a CPU. A goal kick is for the keeper, and all is when nobody else is left
    if (p.team !== s.team || p.out > 0 || (p.role === 0) !== (s.kind === GOALKICK || body.every(o => o.team !== s.team || !o.role || o.out > 0))) continue;
    const d = Math.hypot(p.x - s.x, p.y - s.y) - (seat[p.i] ? s.kind === PENALTY ? 1e4 : 250 : 0); if (d < best) { best = d; who = p.i; }
  }
  const p = body[who], g = goalOf(p.team), inward = s.x < FW / 2 ? 1 : -1; s.taker = who;
  const a = s.kind === THROW ? (inward > 0 ? 0 : Math.PI) : s.kind === CORNER ? Math.atan2(Math.abs(g.y - DOT) - s.y, g.x - s.x) : s.kind === GOALKICK ? Math.atan2(g.y - s.y, 0) : Math.atan2(g.y - s.y, g.x - s.x), back = s.kind === THROW ? 4 : 44;
  Object.assign(p, { x: s.x - Math.cos(a) * back, y: s.y - Math.sin(a) * back, vx: 0, vy: 0, z: 0, vz: 0, face: a, slideT: 0, down: 0, floor: 0, rest: 0, nod: 0, headT: 0, kickT: 0, heldT: 0, near: 0 }); if (s.kind === THROW) p.x = inward > 0 ? -Sim.THROWX : FW + Sim.THROWX; else Sim.hem(p);
  s.t = seat[who] ? 10 : [1.5, 2.2, 3.2, 2, 2, 2.6][s.kind];
  Object.assign(ball, Sim.newBall(), { x: s.x, y: s.y }); game.last = who; game.thinkT = 0; dead(s);
  moveTo(p);
}
function dead(s) { const p = body[s.taker]; Object.assign(ball, s.kind === THROW ? { x: p.x, y: p.y, z: 64 } : { x: s.x, y: s.y, z: 0 }, { vx: 0, vy: 0, vz: 0 }); }
function stepSet(dt) {
  const s = game.set; s.t -= dt;
  if (s.phase === 0) { Sim.stepBall(ball, dt); if (s.t <= 0) setUp(s); return; }
  for (const q of body) {   // the phones keep their own runner away
    if (seat[q.i] || q.i === s.taker || q.role === 0 || q.out > 0) continue;
    const dx = q.x - s.x, dy = q.y - s.y, d = Math.hypot(dx, dy) || 1, r = room4(s, q);
    if (d < r) { const k = Math.min(r - d, 280 * dt) / d; q.x += dx * k; q.y += dy * k; Sim.hem(q); }
  }
  const p = body[s.taker]; if (!seat[p.i]) s.t = Math.min(s.t, 3.2);
  dead(s); if (s.t <= 0) live(p, () => cpuTake(p, s));   // a person who waits too long has it taken for them
}
function live(p, kick) { const k = game.set.kind; game.set = null; game.exempt = k === THROW || k === GOALKICK || k === CORNER; kick(); game.exempt = false; p.cool = 0.9; }
function cpuTake(p, s) {
  const g = goalOf(p.team), d = Math.hypot(g.x - s.x, g.y - s.y);
  const lob = (x, y, T, z = 0) => { const l = Math.hypot(x - ball.x, y - ball.y); strike(p, Math.atan2(y - ball.y, x - ball.x), l / T * 1.05, Sim.G * T / 2 - z / T, 0.9); };
  if (s.kind === THROW) {
    ball.x = clamp(ball.x, BR, FW - BR);   // the arms reach over the line: a ball let go behind it would be out again
    let to = null, top = -1e9;
    for (const q of body) {
      const l = gap(p, q); if (q.team !== p.team || q === p || q.out > 0 || q.role === 0 || l < 70 || l > (gifted(p, 'toss') ? 760 : 560)) continue;
      let free = 250; for (const e of body) if (e.team !== p.team) free = Math.min(free, gap(e, q));
      const v = free - l * 0.25 + (seat[q.i] ? 60 : 0) + (calling(p) === q.i ? 200 : 0) + rand(-30, 30); if (v > top) { top = v; to = q; }
    }
    const x = to ? to.x + to.vx * 0.5 : s.x + (s.x > FW / 2 ? -200 : 200), y = to ? to.y + to.vy * 0.5 : s.y + (g.y ? 80 : -80), l = Math.hypot(x - p.x, y - p.y), T = clamp(l / 440, 0.4, 1.1);
    lob(clamp(x, 30, FW - 30), y, T, 58); Object.assign(p, { kickT: 0, noTouch: 0.6 }); return;
  }
  if (s.kind === PENALTY) return strike(p, Math.atan2(g.y - ball.y, (Math.random() < 0.5 ? -1 : 1) * rand(0.2, 0.44) * GW), rand(680, 900), rand(0, 130), 0.9);
  if (s.kind === CORNER) { const y = Math.abs(g.y - DOT * rand(0.45, 1)); return lob(FW / 2 + rand(-0.6, 0.6) * GW, y, clamp(d / 720, 0.7, 1.6), 40); }
  if (s.kind !== GOALKICK && d < clamp(FH * 0.258, 430, 820)) return strike(p, Math.atan2(g.y - ball.y, g.x + (Math.random() < 0.5 ? -1 : 1) * rand(0.2, 0.46) * GW - ball.x), rand(700, 900), rand(110, 200), 0.9);
  const to = findPass(p, true); if (to) sendPass(p, to, 0.9); else strike(p, Math.atan2(g.y - ball.y, g.x - ball.x) + rand(-0.3, 0.3), 600, 400, 0.9);
}

// ---- CPU ----
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const goalOf = team => ({ x: FW / 2, y: team ? FH : 0 });   // the goal a team attacks
const lying = p => p.out > 0 || p.slideT > 0 || p.down > 0 || p.floor > 0 || p.rest > 0;
// q keeps the ball on the far side of the body: p has to get round first
const shields = (q, p) => { if (!(q.keep > game.now) || lying(q) || gap(q, ball) > 42) return false; const a = gap(p, q), b = gap(p, ball); return a < b && ((q.x - p.x) * (ball.x - p.x) + (q.y - p.y) * (ball.y - p.y)) / (a * b || 1) > 0.75; };
const guarded = p => p.guard > 0 && p.guard < 0.51;   // in the middle of a move
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
function strike(p, ang, spd, vz, cool) {
  Object.assign(ball, { vx: Math.cos(ang) * spd + p.vx * 0.1, vy: Math.sin(ang) * spd + p.vy * 0.1, vz, spin: 0, back: 0, knuckle: 0, dx: Math.cos(ang), dy: Math.sin(ang) });
  Object.assign(p, { kickT: 0.22, kickAng: ang, kickSide: Math.random() < 0.5 ? 0 : 1, face: ang, cool, near: 0 });
  touched(p, 0.25);
}
// where a chaser meets the ball
function meet(p, sp) {
  let t = 0;
  for (let k = 0; k < 3; k++) t = Math.min(1.6, Math.hypot(ball.x + ball.vx * t * 0.75 - p.x, ball.y + ball.vy * t * 0.75 - p.y) / sp);
  return { x: clamp(ball.x + ball.vx * t * 0.75, 10, FW - 10), y: clamp(ball.y + ball.vy * t * 0.75, 10, FH - 10), t };
}
// ten times a second: who has the ball, who goes for it, where everyone else stands
const RUNS = [2.5, 6];   // seconds between two runs in behind of a CPU
function think() {
  let own = -1, best = 48;
  if (ball.z < 45) for (const p of body) { const d = gap(p, ball); if (d < best && !lying(p)) { best = d; own = p.i; } }
  for (const p of body) if (p.keep > game.now && !lying(p) && gap(p, ball) < 48) own = p.i;   // whoever shields the ball has it, however close the others get
  const set = game.set; if (set || game.ko) own = -1;
  game.owner = own; if (own >= 0) game.side = teamOf(own);
  for (const team of [0, 1]) {
    let who = -1, soon = 9;
    // a team-mate who has the ball is left alone with it, unless they are a person standing still for long
    if (!set && (own < 0 || teamOf(own) !== team || !seat[own])) for (const p of body) {
      if (p.team !== team || seat[p.i] || p.role === 0 || lying(p) || game.offs.includes(p.i) || barred(p)) continue;   // one who stood offside leaves it
      const t = meet(p, 215).t + gap(p, ball) / 2000 - (game.chase[team] === p.i ? 0.12 : 0);
      if (t < soon) { soon = t; who = p.i; }
    }
    game.chase[team] = who;
    const v = turn({ x: ball.x, y: ball.y }, team), depth = 1 - v.y / FH, across = v.x / FW * 2 - 1, mine = game.side === team;
    // the second nearest defender steps between the ball and the goal
    const line = offLine(team), near = set && set.kind === THROW && mine ? body.filter(p => p.team === team && p.role > 0 && !(p.out > 0) && p.i !== set.taker && !seat[p.i]).sort((a, b) => gap(a, set) - gap(b, set)).slice(0, 3) : [];
    let cover = -1, cd = 1e9;
    if (!mine) for (const p of body) if (p.team === team && !seat[p.i] && p.role > 0 && p.line < 3 && p.i !== who && !(p.out > 0)) { const d = gap(p, ball); if (d < cd) { cd = d; cover = p.i; } }
    for (const p of body) {
      if (p.team !== team || p.role === 0) continue;
      let [x, d] = spotOf(p);
      const back = p.line === 1;
      const base = d; d = clamp(d + (depth - 0.5) * (back ? 0.5 : 0.62) + (mine ? 0.09 : -0.07), back ? 0.09 : 0.14, back ? 0.62 : 0.93);
      // without the ball the last line stays up: some way behind the ball, not in front of its own goal
      if (!mine) { const high = clamp(0.05 + depth * 0.38, 0.1, 0.42); d = back ? Math.max(d, high + clamp(base - 0.2, -0.06, 0.06) * 0.5) : d; }
      x = clamp(x * (mine ? 1 : 0.75) + across * 0.3, -0.93, 0.93);
      const st = !seat[p.i] && !set && !game.ko && p.i !== who && p.i !== cover ? p.style : null; if (st) { [x, d] = styleSpot(p, mine, depth, across, x, d); if (st === 'shadow' && !(mine && depth > 0.66)) p.lateAt = 0; }
      let sx = FW / 2 + x * FW / 2, sy = FH * (1 - d);
      if (st === 'ace' && !mine) { const q = aceOf(1 - team); if (q) { const a = turn({ x: q.x, y: q.y }, team), l = Math.hypot(FW / 2 - a.x, FH - a.y) || 1; sx = a.x + (FW / 2 - a.x) / l * 45; sy = a.y + (FH - a.y) / l * 45; } }
      if (p.i === cover) { const l = Math.hypot(FW / 2 - v.x, FH - v.y) || 1; sx = v.x + (FW / 2 - v.x) / l * 130; sy = v.y + (FH - v.y) / l * 130; }
      if (set && (set.kind === CORNER || set.kind === FREE && depth > 0.8 || set.kind === FREE && depth < 0.2)) {   // into the area, both teams
        if (mine && p.line > 1 || !mine) { sx = FW / 2 + x * GW * (mine ? 1.1 : 0.9); const deep = set.kind === CORNER ? DOT * (mine ? 0.55 + 0.35 * (p.role % 3) : 0.4 + 0.3 * (p.role % 3)) : BOX[1] * 0.7; if (mine === depth > 0.5) sy = mine ? deep : FH - deep; }
      } else if (set && set.kind === PENALTY) { const deep = BOX[1] + 30 + 35 * (p.role % 3); sx = FW / 2 + x * BOX[0]; sy = mine ? deep : FH - deep; }
      if (mine && !set && own >= 0 && own !== p.i && p.i !== who && !seat[p.i] && p.line > 1) {
        // now and then one runs in behind: he starts level with the last man, so that a pass played in time finds him onside
        const every = st === 'brk' ? [1, 2.2] : RUNS, stays = st === 'target' || st === 'false9' || st === 'regi' || st === 'diag' && Math.abs(p.x - FW / 2) < FW * 0.17, room = st !== 'winger' && body.some(q => q.team === team && q !== p && !(q.out > 0) && styled(q, 'false9')), slow = (p.line === 3 ? 1 : 2.2) * (room ? 0.55 : 1);   // room: a false nine has left the middle free, so the others go there, and more often
        if (!(p.nextRun > 0)) p.nextRun = game.now + rand(0.5, every[1]);
        if (st === 'brk') { p.nextRun = Math.min(p.nextRun, Math.max(game.now, p.dash || 0) + every[1]); if (depth > 0.35) sy = Math.max(60, line + 14); }
        if (st === 'shadow' && depth > 0.66 && game.now > (p.lateFree || 0)) { if (!p.lateAt) p.lateAt = game.now + rand(0.5, 1.2); else if (game.now > p.lateAt) { p.dash = game.now + 2.2; p.lateAt = 0; p.lateFree = game.now + 4; } }
        if (!stays && game.now > p.nextRun && depth > 0.35 && up(team, p.y) > line - 10 && up(team, p.y) < line + (p.line === 3 ? 230 : 330)) { p.dash = game.now + rand(1.1, 1.6); p.nextRun = p.dash + rand(...every) * slow; }
        if (!(p.dash > game.now) && game.now > (p.lookAt || 0)) {   // otherwise he steps to where the ball can reach him
          p.lookAt = game.now + rand(0.5, 0.9); let top = -1; const was = p.shift || 0;
          for (const s of [0, -0.07 * FW, 0.07 * FW]) { const w = turn({ x: clamp(sx + s, 30, FW - 30), y: sy }, team), o = Math.min(150, lane(team, w.x, w.y)) + (s === was ? 18 : 0) + (s ? 0 : 8); if (o > top) { top = o; p.shift = s; } }
        }
        if (p.dash > game.now) { const me = turn({ x: p.x, y: p.y }, team); sx = me.x + (FW / 2 - me.x) * (st === 'diag' ? 0.6 : st === 'winger' ? 0 : room ? 0.5 : 0.25); sy = Math.max(60, me.y - 300); if (st === 'shadow' && depth > 0.66) { sx = FW / 2 + x * GW; sy = Math.max(DOT * 0.6, me.y - 300); } } else sx = clamp(sx + (p.shift || 0), 25, FW - 25);
      } else p.dash = 0;
      const by = near.indexOf(p); if (by >= 0) { sx = v.x + (v.x < FW / 2 ? 1 : -1) * [150, 260, 210][by]; sy = v.y + [-90, 40, 190][by]; }   // offer themselves for the throw
      if (fmt.rules & 1 && mine && !(p.dash > game.now) && !(set && set.kind === CORNER)) sy = Math.max(sy, line + 14);   // level with the last but one opponent
      const w = turn({ x: sx, y: clamp(sy, 15, FH - 15) }, team);
      p.tx = w.x; p.ty = w.y;
    }
  }
}
// how open the ground is between the ball and a point: distance of the nearest opponent to that line
function lane(team, x, y) {
  const dx = x - ball.x, dy = y - ball.y, l2 = dx * dx + dy * dy || 1; let m = 999;
  for (const q of body) {
    if (q.team === team) continue;
    const t = clamp(((q.x - ball.x) * dx + (q.y - ball.y) * dy) / l2, 0.05, 1);
    m = Math.min(m, Math.hypot(ball.x + dx * t - q.x, ball.y + dy * t - q.y) / (0.55 + 0.45 * t));
  }
  return m;
}
const calling = p => game.call && game.call.till > game.now && game.call.i !== p.i && teamOf(game.call.i) === p.team ? game.call.i : -1;   // the team-mate who shouts for the ball
function findPass(p, far) {
  const call = calling(p);
  const g = goalOf(p.team), deep = styled(p, 'regi'); let best = null, top = far ? -99 : 0.35;   // deep: looks for the far side and for the runners
  for (const q of body) {
    if (q.team !== p.team || q === p || lying(q) || (q.role === 0 && !far) || fmt.rules & 1 && !game.exempt && isOff(q)) continue;
    const d0 = gap(ball, q), runs = q.dash > game.now && q.vy * (q.team ? 1 : -1) > 90, ahead0 = runs ? clamp(d0 / 520, 0.6, 1.2) : 0.5;   // into the way of a runner
    const x = clamp(q.x + q.vx * ahead0, 20, FW - 20), y = clamp(q.y + q.vy * ahead0, runs ? 70 : 20, FH - (runs ? 70 : 20)), d = Math.hypot(x - ball.x, y - ball.y);
    if (d0 < 130 || d > (far ? 1500 : deep ? 1250 : 850)) continue;
    let free = 400; for (const e of body) if (e.team !== p.team) free = Math.min(free, gap(e, q));
    const open = lane(p.team, x, y), ahead = (Math.hypot(g.x - ball.x, g.y - ball.y) - Math.hypot(g.x - x, g.y - y)) / 600;
    const s = clamp(open / 110, 0, 1) + clamp(free / 220, 0, 1) * 0.7 + clamp(ahead, -1, 1) * 0.9 - d / 2200 + (seat[q.i] ? 0.35 : 0) + (q.i === call ? 0.9 : 0) + (runs ? 0.9 : 0) - 0.9 + (deep && open > 80 ? d / 3200 + Math.abs(x - ball.x) / FW * 0.5 + (runs ? 0.3 : 0) : 0) + rand(-0.12, 0.12) * (1 - EDGE.pass * able(p, 'pass')) + (clamp(open / 160, 0, 1) - 0.5) * EDGE.look * able(p, 'pass');
    if (s > top) { top = s; best = { x, y, d, open }; }
  }
  return best;
}
const wildly = p => gifted(p, 'horse') ? rand(-0.05, 0.05) : 0;   // what a wild one adds to every kick
function sendPass(p, to, cool) {
  const sure = gifted(p, 'glass') || gifted(p, 'lob') || gifted(p, 'thru') ? 0.3 : 1, ang = Math.atan2(to.y - ball.y, to.x - ball.x) + rand(-0.04, 0.04) * sure * (1 - EDGE.pass * able(p, 'pass')) + wildly(p);
  if (gifted(p, 'wall')) faster(p, 2);
  if (to.open < 45 && to.d > 260 || to.d > 800) {   // over their heads
    const T = clamp(to.d / 560, 0.7, 1.9); strike(p, ang, to.d / T * 1.02, Sim.G * T / 2, cool);
  } else strike(p, ang, clamp((to.d * 0.95 + 190) * (gifted(p, 'thru') ? 1.1 : 1) * (1 + EDGE.zip * able(p, 'pass')), 280, 900), 0, cool);
}
function playBall(p) {   // a CPU at the ball decides
  const g = goalOf(p.team), d = Math.hypot(g.x - ball.x, g.y - ball.y), toGoal = Math.atan2(g.y - ball.y, g.x - ball.x);
  let foe = null, fd = 999; for (const q of body) if (q.team !== p.team && !lying(q)) { const k = gap(q, ball); if (k < fd) { fd = k; foe = q; } }
  const wide = Math.abs(Math.sin(toGoal)), good = able(p, 'shot'), range = clamp(FH * 0.258, 430, 820) * (gifted(p, 'middle') ? 1.25 : 1) * (1 + EDGE.far * good), k = GW / 222;   // wide: 1 in front of the goal, 0 on the end line
  if (d < range && wide > 0.4 && (d < range * 0.585 || Math.random() < 0.75)) {   // aims for whichever side of the goal is more open
    const l = lane(p.team, g.x - 75 * k, g.y), r = lane(p.team, g.x + 75 * k, g.y), x = g.x + (l + rand(-15, 15) > r ? -1 : 1) * (gifted(p, 'goal') || gifted(p, 'glass') ? rand(75, 105) : rand(45 + 33 * EDGE.aim * good, 122 - 17 * EDGE.aim * good)) * k;
    strike(p, Math.atan2(g.y - ball.y, x - ball.x) + wildly(p), rand(680, 940) * (gifted(p, 'goal') || gifted(p, 'middle') && d > range * 0.6 ? 1.08 : 1) * (1 + EDGE.kick * good), Math.random() < 0.6 ? rand(50, 190) : 0, 0.9);
    if (gifted(p, 'knuckle') && d > 260) Object.assign(ball, { knuckle: 1, sway: 0, swayT: 0.08, vz: Math.max(ball.vz, 120) });
    return;
  }
  if (styled(p, 'winger') && Math.abs(ball.x - FW / 2) > FW * 0.25 && up(p.team, ball.y) < FH * 0.3) {   // from the line into the middle
    const at = body.filter(q => q.team === p.team && q !== p && q.role && !lying(q) && up(p.team, q.y) < FH * 0.22 && Math.abs(q.x - FW / 2) < BOX[0] && !(fmt.rules & 1 && isOff(q))), q = at[Math.floor(Math.random() * at.length)];
    if (q) { const x = q.x + q.vx * 0.5, y = clamp(q.y + q.vy * 0.5, 50, FH - 50), l = Math.hypot(x - ball.x, y - ball.y), T = clamp(l / 620, 0.7, 1.5); return strike(p, Math.atan2(y - ball.y, x - ball.x) + wildly(p), l / T * 1.05, Sim.G * T / 2 - 40 / T, 0.9); }
  }
  if (styled(p, 'target')) {   // lays it off to somebody who faces the goal
    let to = null, top = 60; for (const q of body) { const l = gap(q, ball); if (q.team !== p.team || q === p || !q.role || lying(q) || l < 80 || l > 420 || up(p.team, q.y) < up(p.team, ball.y) - 30 || fmt.rules & 1 && isOff(q)) continue; const x = q.x + q.vx * 0.35, y = q.y + q.vy * 0.35; let free = 220; for (const e of body) if (e.team !== p.team) free = Math.min(free, gap(e, q)); const open = lane(p.team, x, y), v = Math.min(open * 1.5, free) + (seat[q.i] ? 40 : 0) - l * 0.1; if (open > 40 && v > top) { top = v; to = { x, y, d: Math.hypot(x - ball.x, y - ball.y), open: 99 }; } }
    if (to) { p.laid = (p.laid || 0) + 1; return sendPass(p, to, 0.6); }
  }
  // nobody but the keeper in front of him: straight at the goal, no more passes
  const free = up(p.team, ball.y) < FH * 0.55 && !body.some(q => q.team !== p.team && q.role > 0 && !lying(q) && up(p.team, q.y) < up(p.team, ball.y) - 10 && Math.abs(q.x - (ball.x + (g.x - ball.x) * 0.4)) < 330);
  if (free && (fd > 45 || Math.random() < 0.6)) return strike(p, toGoal + rand(-0.06, 0.06), fd < 90 ? 320 : 370, 0, 0.3);
  const danger = d > FH * 0.72 && fd < 90;
  const goes = body.some(q => q.team === p.team && q !== p && q.dash > game.now && gap(q, ball) < 850);   // somebody is on his way: look up
  const carries = styled(p, 'libero') && calling(p) < 0 && fd > 110 && up(p.team, ball.y) > FH * 0.45, gives = styled(p, 'regi') && fd < 220 || styled(p, 'libero') && !carries;   // the one brings it to the middle himself, the other lets it go at once
  if (!carries && (gives || fd < 120 || calling(p) >= 0 || goes && Math.random() < 0.7 || Math.random() < 0.22)) { const to = findPass(p, false); if (to) return sendPass(p, to, 0.6); }
  if (danger) { const to = findPass(p, true); if (to) return sendPass(p, { ...to, open: 0 }, 0.7); return strike(p, toGoal + rand(-0.4, 0.4), 620, 330, 0.7); }
  // carry it on, round whoever is in the way
  let a = toGoal; if (foe && fd < 150) { const off = angDiff(Math.atan2(foe.y - ball.y, foe.x - ball.x), a); if (Math.abs(off) < 1) a -= (off >= 0 ? 1 : -1) * (1 - Math.abs(off)) * 1.1; }
  if (ball.x < 60 && Math.cos(a) < 0 || ball.x > FW - 60 && Math.cos(a) > 0) a = toGoal;
  strike(p, a, fd < 150 ? 270 : 330, 0, 0.25);
}
function run(p, x, y, sp, dt, look) {
  if (p.heldT > 0) sp *= gifted(p, 'oni') ? 0.88 : 0.45; if (gifted(p, 'speed') || gifted(p, 'horse')) sp *= 1.06; if (p.boostT > 0) sp *= 1 + 0.08 * p.boostK; sp *= 1 + 0.03 * game.giant[p.team]; if (p.man) sp *= 1 + EDGE.run * able(p, 'run');
  const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy), v = sp * clamp((d - 4) / 40, 0, 1), k = Math.min(1, dt * 6);
  p.vx += ((d ? dx / d * v : 0) - p.vx) * k; p.vy += ((d ? dy / d * v : 0) - p.vy) * k;
  const f = Math.hypot(p.vx, p.vy) > 40 && !look ? Math.atan2(p.vy, p.vx) : Math.atan2(ball.y - p.y, ball.x - p.x);
  p.face += angDiff(f, p.face) * Math.min(1, dt * 8);
}
function cpu(p, dt) {
  p.cool -= dt; p.slideCd -= dt; p.boostT = Math.max(0, (p.boostT || 0) - dt);
  for (const k of ['kickT', 'headT', 'down', 'rest']) p[k] = Math.max(0, p[k] - dt);
  if (p.slideT > 0 && (p.slideT -= dt) <= 0) { p.slideT = 0; p.rest = gifted(p, 'slide') ? 0.15 : 0.35; }
  if (p.heldT > 0 && p.pulled > 0.5 && gifted(p, 'slip')) { p.heldT = 0; const h = seat[p.heldBy]; if (h) h.send({ t: 'shaken', ep: game.ep }); }
  if (lying(p) || game.freeze > 0 || game.mode !== 'play') { const f = Math.exp(-(p.slideT > 0 ? 1.5 : 5) * dt); p.vx *= f; p.vy *= f; return; }
  if (p.z > 0 || p.vz > 0) return;
  if (p.role === 0) return keeper(p, dt);   // in the training ground no other CPU gets this far
  if (game.set) {
    if (game.set.taker === p.i) { p.vx = p.vy = 0; return; }
    const l = Math.hypot(p.tx - p.x, p.ty - p.y); return run(p, p.tx, p.ty, l > 200 ? 270 : 170, dt, l < 30);
  }
  if (game.ko) { if (game.ko.p === p.i) { p.vx = p.vy = 0; return; } const l = Math.hypot(p.tx - p.x, p.ty - p.y); return run(p, p.tx, p.ty, 170, dt, l < 30); }
  if (game.offs.includes(p.i)) return run(p, p.tx, p.ty, 200, dt);
  const d = gap(p, ball), chasing = game.chase[p.team] === p.i, own = game.owner >= 0 ? body[game.owner] : null;
  const theirs = own && own.team !== p.team && own !== p;
  if (theirs && guarded(own) && gap(p, own) < 50) {   // sold the turn
    Object.assign(p, { rest: gifted(p, 'read') ? 0.2 : 0.4, cool: gifted(p, 'read') ? 0.3 : 0.6, near: 0 }); if (seat[own.i]) seat[own.i].send({ t: 'beat', ep: game.ep }); return;
  }
  // a ball in the air
  const mates = own && own !== p && own.team === p.team && gap(own, ball) < 45;   // a team-mate is juggling it
  const jumps = gifted(p, 'air'), power = jumps ? 420 : 340;
  if (d < (jumps ? 38 : 30) && ball.z > 34 && ball.z < (jumps ? 100 : 88) && p.cool <= 0 && game.hold < 0 && ball.vz < 80 && !mates) {
    const g = goalOf(p.team), near = Math.hypot(g.x - ball.x, g.y - ball.y) < Math.min(560, FH * 0.24), to = near ? null : findPass(p, false);
    const a = near ? Math.atan2(g.y - ball.y, g.x + rand(-0.4, 0.4) * GW - ball.x) : to ? Math.atan2(to.y - ball.y, to.x - ball.x) : Math.atan2(g.y - ball.y, g.x - ball.x) + rand(-0.6, 0.6);
    Object.assign(ball, { vx: Math.cos(a) * power, vy: Math.sin(a) * power, vz: 50, spin: 0, back: 0, knuckle: 0 });
    Object.assign(p, { headT: 0.25, face: a, cool: 0.6 }); if (ball.z > 56) p.vz = 200; touched(p, 0.35); return;
  }
  // at the feet: at once when it is free, after a moment when an opponent shields it
  const home = gifted(p, 'last') && up(1 - p.team, p.y) < FH * 0.3, leg = own === null && game.last >= 0 && teamOf(game.last) !== p.team && (gifted(p, 'cut') || home) ? 48 : 33 + EDGE.leg * able(p, 'guard');   // the leg goes out for a pass of theirs
  if (d < leg && ball.z < 26 && game.hold < 0) {
    p.near += dt;
    if (p.cool <= 0 && p.near > (theirs ? (own.keep > game.now ? 0.9 : 0.42) * (gifted(p, 'hunter') || home ? 0.7 : 1) * (1 - EDGE.win * able(p, 'guard')) : 0.04)) {
      if (styled(p, 'target') && !theirs && game.now - (p.heldUp ?? -9) > 3 && body.some(q => q.team !== p.team && !lying(q) && gap(q, p) < 95)) {   // back to the man behind him: holds it until the others have come up
        p.heldUp = game.now; Object.assign(ball, { vx: p.vx * 0.4, vy: p.vy * 0.4, vz: 0, spin: 0, back: 0, knuckle: 0 }); touched(p, 0.45); p.keep = game.now + 0.7; p.cool = 0.5; return;
      }
      p.keep = 0; return playBall(p);
    }
  } else p.near = 0;
  if (theirs && chasing && p.slideCd <= 0 && d > 40 && d < 90 && ball.z < 18 && own.safe <= 0 && Math.random() < dt * 0.9 && !(umpire() && clearChance(own, p))) {
    p.slideCd = rand(7, 14) * (p.yellow ? 2.5 : 1); const a = Math.atan2(ball.y + ball.vy * 0.2 - p.y, ball.x + ball.vx * 0.2 - p.x);
    Object.assign(p, { vx: Math.cos(a) * (gifted(p, 'slide') ? 335 : 290), vy: Math.sin(a) * (gifted(p, 'slide') ? 335 : 290), face: a, slideT: 0.7, noTouch: 0 }); return;
  }
  if (theirs && chasing && own.keep > game.now && gap(p, own) < 75) {   // round the body, one way
    const at = Math.atan2(p.y - own.y, p.x - own.x), to = angDiff(Math.atan2(ball.y - own.y, ball.x - own.x), at);
    if (Math.abs(to) > 0.8) { if (!p.round) p.round = to < 0 ? -1 : 1; const a = at + p.round * 1.2; return run(p, own.x + Math.cos(a) * 38, own.y + Math.sin(a) * 38, 215, dt, true); }
  }
  p.round = 0;
  if (chasing && game.hold < 0) { const m = meet(p, 215); return run(p, m.x, m.y, (theirs ? 200 : 235) * (theirs && gifted(p, 'press') ? 1.1 : 1), dt); }
  const far = Math.hypot(p.tx - p.x, p.ty - p.y);
  run(p, p.tx, p.ty, p.dash > game.now ? 252 : far > 260 ? 215 : 150, dt, far < 30);
}
function keeper(p, dt) {
  const v = turn({ x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy }, p.team), me = turn({ x: p.x, y: p.y }, p.team);
  const go = (x, y, sp) => { const w = turn({ x, y }, p.team); run(p, w.x, w.y, sp, dt, true); };
  if (game.hold === p.i || game.set && game.set.taker === p.i) { p.vx *= 0.9; p.vy *= 0.9; return; }
  if (game.set) { p.see = 0; if (game.set.kind === PENALTY) p.pkAt = game.now; const l = Math.hypot(v.x - FW / 2, v.y - FH) || 1, out = game.set.kind === PENALTY ? 0 : clamp(l * 0.13, 28, 170); return go(FW / 2 + (v.x - FW / 2) / l * out, Math.min(FH - 22, FH + (v.y - FH) / l * out), 220); }
  const d = gap(p, ball), inBox = v.y > FH - BOX[1] + 20 && Math.abs(v.x - FW / 2) < BOX[0] - 10, sp = Math.hypot(v.vx, v.vy);
  const T = v.vy > 120 ? (FH - 12 - v.y) / v.vy : 9, cross = v.x + v.vx * T, shot = T > 0 && T < 1.3 && Math.abs(cross - FW / 2) < GW / 2 + 35;
  p.see = shot && sp > 260 ? (p.see || 0) + dt : 0;   // takes a moment to react
  const told = p.see > 0 ? coached(p.team) : 0, jump = 1 + 0.1 * told + 0.05 * fig(p, 'jump');
  if (p.see > 0 && p.see < Math.max(0.07, 0.2 - 0.07 * told - 0.03 * fig(p, 'react')) && !(trait(p, 'pk') && game.now - p.pkAt < 2)) { p.vx *= 0.97; p.vy *= 0.97; return; }
  if (p.see > 0) {
    const gx = cross - me.x;
    if (Math.abs(gx) > 24 && T < 0.42 && p.cool <= 0) {   // dive
      const w = turn({ vx: Math.sign(gx) * Math.min(240 * jump, Math.abs(gx) / Math.max(0.12, T)), vy: 0 }, p.team);
      Object.assign(p, { vx: w.vx, vy: w.vy, face: Math.atan2(w.vy, w.vx), slideT: 0.6, cool: 1.4 }); return;
    }
    return go(clamp(cross, FW / 2 - GW / 2, FW / 2 + GW / 2), Math.max(me.y, FH - 40), 190 * jump);
  }
  let first = true; for (const q of body) if (q !== p && gap(q, ball) < d - 25) first = false;
  const rush = fig(p, 'rush'); if (inBox && first && ball.z < 80 && d < 230) { const m = meet(p, 230 + 40 * rush); return run(p, m.x, m.y, 235 + 40 * rush, dt); }   // comes out for a loose ball
  const bold = styled(p, 'sweep'), field = clamp(FH * 0.115, 170, 360);   // he stands higher, and comes out of the area for a ball nobody else gets to: there he has only his feet
  if (bold && !inBox && ball.z < 26 && d < 33 && p.cool <= 0) { const to = findPass(p, true); return to ? sendPass(p, { ...to, open: 0 }, 0.7) : strike(p, Math.atan2(goalOf(p.team).y - p.y, FW / 2 - p.x), 620, 330, 0.7); }
  if (bold && !shot && ball.z < 80 && v.y > FH - field * 2.4 && !(game.owner >= 0 && body[game.owner] !== p)) {
    const m = meet(p, 235), t = Math.hypot(m.x - p.x, m.y - p.y) / 235; if (t < 1.8 && !body.some(q => q !== p && !lying(q) && Math.hypot(m.x - q.x, m.y - q.y) / 235 < t + (q.team === p.team ? -0.1 : 0.15))) return run(p, m.x, m.y, 235, dt);
  }
  const dx = v.x - FW / 2, dy = v.y - FH, l = Math.hypot(dx, dy) || 1, own = game.owner >= 0 && body[game.owner].team !== p.team, out = clamp(l * (own && l < 480 && trait(p, 'wall') ? 0.18 : bold ? 0.17 : 0.13), 28, bold ? field : 170);
  go(FW / 2 + dx / l * out, Math.min(FH - 22, FH + dy / l * out), 200);
}
// the keeper's hands: hold a slow ball, push a hard one away
function hands(p) {
  if (seat[p.i] || p.floor > 0 || p.down > 0 || game.hold >= 0 || p.noTouch > 0 || ball.z > (p.slideT > 0 ? 48 : 70) || gap(p, ball) > (p.slideT > 0 ? 28 : 22) + (trait(p, 'long') ? 2 : 0)) return;
  const v = turn({ x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy }, p.team);
  if (v.y < FH - BOX[1] || Math.abs(v.x - FW / 2) > BOX[0]) return;
  noteSave(p);
  if (Math.hypot(ball.vx, ball.vy) > 620 + 120 * fig(p, 'hands') && !trait(p, 'grab') && Math.random() < 0.6 - 0.3 * fig(p, 'hands')) {
    const w = turn({ vx: (v.x < FW / 2 ? -1 : 1) * rand(160, 320), vy: -rand(60, 240) }, p.team);
    Object.assign(ball, { vx: w.vx, vy: w.vy, vz: rand(80, 220), spin: 0, back: 0, knuckle: 0 }); const offs = game.offs; touched(p, 0.5); game.offs = offs; return;   // a save does not help those who stood offside
  }
  touched(p, 0.4); game.hold = p.i; game.holdT = trait(p, 'quick') ? 0.6 : 1.3;
}

function handOut(dt) {   // the keeper has the ball, and plays it out after a moment
  const p = body[game.hold], a = Math.atan2(goalOf(p.team).y - p.y, FW / 2 - p.x);
  if (p.slideT <= 0) p.face += angDiff(a, p.face) * Math.min(1, dt * 6);
  Object.assign(ball, { x: p.x + Math.cos(p.face) * 11, y: p.y + Math.sin(p.face) * 11, z: p.slideT > 0 || p.rest > 0 ? 6 : 30, vx: 0, vy: 0, vz: 0 });
  // it never carries the ball over its own line
  ball.y = clamp(ball.y, BR + 1, FH - BR - 1);
  if (game.mode !== 'play') game.hold = -1;
  else if (!lying(p) && (game.holdT -= dt) <= 0) { game.hold = -1; if (arena) { const q = seat[slot.man] ? body[slot.man] : null, l = q ? Math.max(120, gap(p, q)) : 500; strike(p, q ? Math.atan2(q.y - p.y, q.x - p.x) : a, clamp(l / 1.1, 260, 760), clamp(l * 0.55, 90, 420), 0.8); p.noTouch = 0.6; return; } const to = findPass(p, true), crowd = body.some(q => q.team !== p.team && !lying(q) && gap(q, p) < 200); if (to && !(crowd && to.open < 100)) sendPass(p, to, 0.8); else if (crowd) strike(p, clearWay(p, a), 520, 520, 0.8); else strike(p, a, 560, 420, 0.8); p.noTouch = 0.5; }
}
function clearWay(p, a) {   // opponents close by and no safe pass: high over them, to where the fewest of them stand. 900: as far as it flies and rolls, so that it stays on the pitch
  let best = a, top = -1e9;
  for (let k = -3; k <= 3; k++) { const w = a + k * 0.3, x = ball.x + Math.cos(w) * 900, v = lane(p.team, ball.x + Math.cos(w) * 200, ball.y + Math.sin(w) * 200) - (x < 0 || x > FW ? 150 : 0); if (v > top) { top = v; best = w; } }
  return best;
}
function rollBall(dt) {
  Sim.stepBall(ball, dt, () => {
    const pal = body[game.last]; if (pal && game.mode === 'play' && (pal.close = has(pal, 'pal')) && !(pal.out > 0) && game.now - (pal.sentAt ?? -9) > 0.6 && !body.some(q => q.team !== pal.team && gap(q, ball) < gap(pal, ball))) Sim.tend(ball, pal, dt);
    if (game.mode === 'play' && game.freeze <= 0) { hands(body[0]); hands(body[fmt.size]); }
    for (const p of body) if (p.floor <= 0 && !(p.out > 0) && !(p.through > game.now)) if (!(p.slideT <= 0 && body.some(q => q.team !== p.team && guarded(q) && gap(q, ball) < 48))) {
      if (!Sim.bodyHit(ball, p) || game.mode !== 'play' || game.freeze > 0) continue;
      if (game.offs.includes(p.i)) return whistle(OFFSIDE, 1 - p.team, p.x, p.y, p.i);
      game.last = p.i;
    }
  });
}
function step(dt) {
  game.now += dt;
  if (game.mode === 'goal') { if ((game.goalT -= dt) <= 0) { if (game.clock <= 0) return finish(); return kickoff(); } }
  else if (arena) ;   // no clock
  else if (game.freeze > 0) game.freeze -= dt;
  else if (game.set) ;   // the clock waits
  else if ((game.clock -= dt) <= 0) { game.clock = 0; return finish(); }
  if (game.ko && game.freeze <= 0 && (game.mode !== 'play' || game.set || game.last >= 0 || Math.hypot(ball.x - FW / 2, ball.y - FH / 2) > 2)) game.ko = null;
  if (game.ko && game.freeze <= 0 && ((game.ko.t -= dt) <= 0 || !seat[game.ko.p] && game.ko.t < Sim.KOFF.wait - 0.7)) koKick();
  if (!arena && (game.thinkT -= dt) <= 0) { game.thinkT = 0.1; think(); }
  if (!arena && game.mode === 'play' && !game.set) noteRuns(dt);
  if (!arena && game.mode === 'play' && game.freeze <= 0) for (const c of seat) if (c && game.now - c.actAt < 15) c.secs += dt;
  if (!arena && game.mode === 'play' && game.freeze <= 0 && !game.set) for (const c of seat) if (c) c.idle += dt;
  stepRef(dt);

  for (const p of body) {   // people report their own place; carry them on between reports
    if (p.out === GONE) continue;
    if (p.out > 0) { if (game.mode === 'play' && !game.set && game.freeze <= 0 && (p.out -= dt) <= 0) comeBack(p); continue; }
    if (p.heldT > 0) {   // until time is up or the one who holds is left behind
      const h = body[p.heldBy]; p.heldT -= dt; p.pulled = (p.pulled || 0) + dt; const far = h ? seen(p.x, p.y, h, p) : 9;
      if (p.heldT > 0 && (!h || lying(h) || gap(h, p) > 130)) { p.heldT = 0; if (seat[p.i]) seat[p.i].send({ t: 'held', ep: game.ep, s: 0 }); }
      else if (umpire() && far < 1 && p.pulled > (0.35 + 0.85 * far) * (1 + 0.4 * slyOf(h)) && !game.set && game.mode === 'play') foulBy(h, p.x, p.y, false, clearChance(p, h));   // the nearer the umpire, the sooner the whistle
    }
    if (!seat[p.i]) arena ? keeps(p, dt) : cpu(p, dt); else p.slideT = Math.max(0, p.slideT - dt);
    p.x += p.vx * dt; p.y += p.vy * dt; Sim.hem(p); if (barred(p)) ring(p);
    if (p.z > 0 || p.vz > 0) { p.vz -= Sim.G * dt; p.z += p.vz * dt; if (p.z <= 0) p.z = p.vz = 0; }
    p.noTouch = Math.max(0, p.noTouch - dt); p.floor = Math.max(0, p.floor - dt); p.safe = Math.max(0, p.safe - dt); p.guard = Math.max(0, (p.guard || 0) - dt);
  }
  for (let i = 0; i < body.length; i++) for (let j = i + 1; j < body.length; j++) {   // nobody stands inside anybody; phones move their own runner
    const a = body[i], b = body[j], dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dx) > PR * 2 || Math.abs(dy) > PR * 2 || lying(a) || lying(b) || Math.abs(a.z - b.z) > 20) continue;
    const d = Math.hypot(dx, dy); if (!d || d >= PR * 2) continue;
    const k = (PR * 2 - d) / d, share = Sim.giveWay(seat[i] ? seat[i].firm || 0 : 0, seat[j] ? seat[j].firm || 0 : 0), l = k * (1 - share), s = k * share;   // the broader one gives way less
    if (!seat[i]) { a.x -= dx * s; a.y -= dy * s; } if (!seat[j]) { b.x += dx * l; b.y += dy * l; }
  }
  if (game.foul && (game.foul.t -= dt) <= 0) { const f = game.foul, p = body[f.p]; game.foul = null; if (game.now - (p.won ?? -9) > 0.8 && game.mode === 'play' && !game.set) {
    if (seen(f.x, f.y, p, body[f.q]) < 1) foulBy(p, f.x, f.y, true, f.chance); else for (const i of [f.p, f.q]) if (seat[i]) seat[i].send({ t: 'missed', ep: game.ep, by: i === f.p ? 1 : 0, sly: seen(f.x, f.y, null, body[f.q]) < 1 ? 1 : 0 });
  } }
  if (game.mode === 'play' && !game.set) for (const p of body) {   // a slide knocks the ball away and trips an opponent who has not jumped
    if (p.slideT <= 0 || p.role === 0) continue;
    const cx = Math.cos(p.face), sy = Math.sin(p.face), fx = p.x + cx * 16, fy = p.y + sy * 16;
    if (!seat[p.i] && p.noTouch <= 0 && game.hold < 0 && ball.z < 22 && Math.hypot(ball.x - fx, ball.y - fy) < 25) {
      const sp = Math.hypot(p.vx, p.vy) + 170;
      Object.assign(ball, { vx: cx * sp, vy: sy * sp, vz: 40, spin: 0, back: 0, knuckle: 0 }); touched(p, 0.4);
    }
    for (const q of body) {
      if (q.team === p.team || q.role === 0 || q.out > 0 || q.safe > 0 || q.z > 10 || arena && !(seat[q.i] && slots[seat[q.i].k] && gap(q, slots[seat[q.i].k].ball) < 80) || Math.hypot(q.x - fx, q.y - fy) > PR + 9) continue;
      q.floor = 0.9; q.safe = 2.6; if (fmt.rules & 8 && !game.foul) game.foul = { p: p.i, q: q.i, x: q.x, y: q.y, t: 0.15, chance: clearChance(q, p) };   // word of the ball may still be on its way
      if (seat[q.i]) seat[q.i].send({ t: 'down', ep: game.ep, ...turn({ vx: cx * 130, vy: sy * 130 }, q.team) });
      else Object.assign(q, { down: 0.9, slideT: 0, vx: cx * 130, vy: sy * 130 });
      if (seat[p.i]) seat[p.i].send({ t: 'tackled', ep: game.ep });
    }
  }
  if (arena) return stepArena(dt);
  if (game.set) stepSet(dt);
  else if (game.hold >= 0) handOut(dt);
  else if (game.ko) Object.assign(ball, { x: FW / 2, y: FH / 2, z: 0, vx: 0, vy: 0, vz: 0 });
  else rollBall(dt);
  if (game.mode === 'play' && game.freeze <= 0 && !game.set) {
    if ((ball.x < -BR || ball.x > FW + BR || ball.y < -BR || ball.y > FH + BR) && !(Math.abs(ball.x - FW / 2) < GW / 2 && ball.z < Sim.BAR)) return outOfPlay();
    const g = ball.y < -BR ? 0 : ball.y > FH + BR ? 1 : -1;
    if (g >= 0) { game.score[g]++; game.mode = 'goal'; game.goalT = GOAL_SCENE; game.by = scorer(g); noteGoal(g); game.first = 1 - g; game.hold = -1; game.foul = null; game.offs = []; console.log(`ゴール 黄${game.score[0]} - ${game.score[1]}赤`); snapshot();
      if (game.by >= 0 && !seat[game.by] && body[game.by].team === g) for (const c of [...people(), ...watchers()]) c.send({ t: 'emo', i: game.by, v: Math.floor(Math.random() * Sim.MOVES), d: 0.8 }); }   // a CPU celebrates too
  }
}
// one text per team, the same for everyone in it apart from their own last touch
const cent = v => Math.round(v * 100);
function snapshot(playersOnly) {
  for (const team of [0, 1]) {
    const to = people().filter(c => teamOf(c.i) === team); if (!team && !playersOnly) to.push(...watchers()); if (!to.length) continue;
    const all = body.map(b => { const p = turn(b, team);
      return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z), Math.round(p.vx), Math.round(p.vy), Math.round(p.vz), cent(p.face % (Math.PI * 2)), cent(p.nod), cent(p.headT), cent(p.slideT),
        cent(Math.max(p.floor, p.down)), cent(p.rest), cent(p.kickT), cent(p.kickAng % (Math.PI * 2)), p.kickSide, cent(p.noTouch), p.touches, seat[p.i] ? seat[p.i].no : 0, seat[p.i] ? seat[p.i].boot || 0 : 0, seat[p.i] ? seat[p.i].look || 0 : 0, ...(seat[p.i] && seat[p.i].more ? [p.keep > game.now ? 1 : 0, seat[p.i].more] : p.keep > game.now ? [1] : [])]; });   // the last two: 1 = a sole on the ball; the second part of the look
    const r = turn(ref, team), out = body.filter(b => b.out > 0 && b.out !== GONE).map(b => [b.i, Math.ceil(b.out)]), yel = body.filter(b => b.yellow).map(b => b.i);
    sendSmall(to, team, all, r, out, yel);
  }
}
// ---- The small snapshot: numbers in bytes, a fifth of the text. What changes seldom goes ahead as a text of its own ('who') ----
// time u32 (ms) | last touch heard u32 | when u32 | the ball 15 x f32 | bodies u8 | each: x y u16 (tenths), vx vy i8 (4 px/s), face u8, touches u8, flags u8, then what the flags name | the rest as JSON
const b1 = v => clamp(Math.round(v), 0, 255), s1 = v => clamp(Math.round(v), -127, 127), round256 = a => Math.round(a / (Math.PI * 2) * 256) & 255;
function sendSmall(to, team, all, r, out, yel) {
  const who = JSON.stringify({ t: 'who', v: all.map(a => a[21] ? [...a.slice(17, 20), a[21]] : a.slice(17, 20)) }), buf = Buffer.alloc(2048), at = Math.round(clockNow()) >>> 0; let o = 12;   // after 49 days it begins anew
  const b = turn(ball, team); for (const k of BALL) o = buf.writeFloatLE(b[k] || 0, o);
  o = buf.writeUInt8(all.length, o);
  for (const [x, y, z, vx, vy, vz, face, nod, headT, slideT, down, rest, kickT, kickAng, side, noTouch, n, , , , sole] of all) {
    const f = (z || vz ? 1 : 0) | (nod || headT ? 2 : 0) | (slideT > 0 || down > 0 || rest > 0 ? 4 : 0) | (kickT > 0 ? 8 : 0) | (side ? 16 : 0) | (noTouch > 0 ? 32 : 0) | (sole ? 64 : 0);
    o = buf.writeUInt16LE(clamp(Math.round((x + 100) * 10), 0, 65535), o); o = buf.writeUInt16LE(clamp(Math.round((y + 100) * 10), 0, 65535), o);
    o = buf.writeInt8(s1(vx / 4), o); o = buf.writeInt8(s1(vy / 4), o); o = buf.writeUInt8(round256(face / 100), o); o = buf.writeUInt8(n & 255, o); o = buf.writeUInt8(f, o);
    if (f & 1) { o = buf.writeUInt8(b1(z), o); o = buf.writeInt8(s1(vz / 5), o); }
    if (f & 2) { o = buf.writeInt8(s1(nod), o); o = buf.writeUInt8(b1(headT), o); }
    if (f & 4) { o = buf.writeUInt8(b1(slideT), o); o = buf.writeUInt8(b1(down), o); o = buf.writeUInt8(b1(rest), o); }
    if (f & 8) { o = buf.writeUInt8(b1(kickT), o); o = buf.writeUInt8(round256(kickAng / 100), o); }
    if (f & 32) o = buf.writeUInt8(b1(noTouch), o);
  }
  o += buf.write(JSON.stringify({ ...(arena ? { B: slots.flatMap((s, k) => { if (!s.on) return []; const q = turn(s.ball, team); return [[k, Math.round(q.x), Math.round(q.y), Math.round(q.z), Math.round(q.vx), Math.round(q.vy), Math.round(q.vz), cent(q.spin), s.last, (s.n || 0) & 255]]; }) } : {}), ...(umpire() ? { r: [Math.round(r.x), Math.round(r.y), Math.round(r.vx), Math.round(r.vy), cent(r.face % (Math.PI * 2))] } : {}), ...(out.length ? { o: out } : {}), ...(yel.length ? { y: yel } : {}), ep: game.ep, ...(game.mode !== 'play' ? { m: game.mode } : {}), ...(game.hold >= 0 ? { h: 1 } : {}),
    ...(game.set ? { k: [game.set.n, game.set.kind, game.set.team === team ? 1 : 0, game.set.taker, game.set.phase, Math.ceil(game.set.t), game.set.by] } : {}), ...koTold(team), ...(game.mode !== 'play' ? { g: game.by } : {}), c: +game.clock.toFixed(1), ...(game.freeze > 0 ? { f: +game.freeze.toFixed(3) } : {}), s: [game.score[team], game.score[1 - team]] }), o);
  buf.writeUInt32LE(at, 0);
  for (const c of to) {
    if (game.mode === 'play' && c.linkEp === game.ep && c.modeSent === 'play' && jammed(c, at)) continue;
    if (c.whoSent !== who) { c.whoSent = who; c.sendText(who); }
    c.linkEp = game.ep; c.modeSent = game.mode; c.flow.out.push(at); if (c.flow.out.length > 90) c.flow.out.shift(); c.flow.at = at;
    const own = Buffer.from(buf.subarray(0, o)); own.writeUInt32LE((c.ack || 0) >>> 0, 4); own.writeUInt32LE(Math.round(c.ackAt || 0) >>> 0, 8); if (arena && slots[c.k]) { const q = turn(slots[c.k].ball, team); BALL.forEach((f, n) => own.writeFloatLE(q[f] || 0, 12 + n * 4)); } c.sendBytes(own);
  }
}
// A line that is stuck gets nothing more until it has swallowed what is under way: old places are worth nothing. The phone says which snapshot it has
function arrived(c, h) {
  const l = c.flow; if (!l || !Number.isInteger(h) || !l.out.includes(h)) return;
  const took = Math.max(1, clockNow() - h); l.got = h; if (clockNow() - l.from > 4000) Object.assign(l, { from: clockNow(), prev: l.low, low: took }); l.low = Math.min(l.low, took); l.base = Math.min(l.low, l.prev); l.out.splice(0, l.out.indexOf(h) + 1);
}
function jammed(c, at) {
  const l = c.flow; if (!l.out.length || at - l.out[0] < Math.min(600, l.base) + 250) return false;
  return at - l.at < 500;   // once in a while all the same
}

const isRules = n => Number.isInteger(n) && n >= 0 && n <= Sim.ALLRULES;
const isSize = n => Number.isInteger(n) && !!Sim.SHAPES[n], isPitch = k => typeof k === 'string' && Object.hasOwn(Sim.PITCHES, k);
if (arena) setFormat(YARD.size, YARD.pitch, YARD.rules); else { const size = isSize(+process.env.SIZE) ? +process.env.SIZE : 10; setFormat(size, isPitch(process.env.PITCH) ? process.env.PITCH : Sim.pitchFor(size), isRules(+(process.env.RULES || NaN)) ? +process.env.RULES : LOBBY || process.env.SIMTEST ? 0 : Sim.ALLRULES); }

let last = performance.now(), acc = 0, sendT = 0, sent = 0, trailN = 0;
setInterval(() => {
  const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
  for (const c of [...people(), ...watchers()]) if (Date.now() - c.seen > 10000) c.close();   // a phone that went to sleep
  lookAfter();
  if (game.mode === 'end' && (game.endT -= dt) <= 0) newMatch();
  if (game.mode === 'gather' && muster.left > 0 && (muster.left -= dt) <= 0) { console.log('そろったので始めます'); newMatch(); }
  if (game.mode !== 'play' && game.mode !== 'goal') { acc = 0; return; }
  acc += dt;
  while (acc >= DT && (game.mode === 'play' || game.mode === 'goal')) { step(DT); acc -= DT; if (++trailN % 2 === 0) arena ? slots.forEach((s, k) => s.on && withBall(k, leaveTrail)) : leaveTrail(); }
  if ((sendT += dt) >= SEND) { sendT %= SEND; if (game.mode === 'play' || game.mode === 'goal') snapshot(++sent % 2 === 1); }   // half as often for those who watch: this PC has to send it all
}, 5);

server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `ポート${PORT}は使用中です。前に開いたサーバーの画面を閉じてください。` : e.message); process.exit(1); });
server.listen(PORT, HOST, () => {
  if (LOBBY) return console.log('YUBi FC 部屋サーバー v' + Sim.VERSION + '\n\n終わるときは、この画面を閉じてください。\n');
  console.log('YUBi FC 対戦サーバー v' + Sim.VERSION + '\n');
  console.log(`  このPCで開く:      http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') for (const u of lanUrls()) console.log(`  スマホなどで開く:  ${u}`);
  console.log('\n終わるときは、この画面を閉じてください。\n');
});


// ---- The room: made on a page that only this PC can open, and reported to the lobby ----
if (LOBBY) {
  const say = tell;
  const facts = () => ({ n: crew().length, mode: game.mode === 'wait' || game.mode === 'gather' || !crew().length ? 'wait' : 'play', max: arena ? ROOMFOR : fmt.size * 2 - 2, size: fmt.size, pitch: fmt.pitch, rules: fmt.rules, duel, arena, ver: Sim.VERSION, v: Sim.PROTO, who: [...new Set(crew().map(c => (c.pid || '').slice(0, 16)).filter(Boolean))].sort() });
  const addr = () => room.url ? room.url.replace(/^http/, 'ws') + '/ws' : `ws://${HOST === '0.0.0.0' ? (lanUrls()[0] || 'http://127.0.0.1:' + PORT).slice(7) : HOST + ':' + PORT}/ws`;
  const SAVE = process.env.SAVE || path.join(__dirname, 'room.json');   // what the room was like last time; stays on this PC
  let saved = {}; try { saved = JSON.parse(fs.readFileSync(SAVE, 'utf8')) || {}; } catch {}
  let ROOM = null; try { ROOM = JSON.parse(process.env.ROOM || 'null'); } catch {}   // an official room (official.js): opens by itself, and again whenever that failed
  const failed = e => { room.fails++; room.retryAt = Date.now() + (e && e.limited ? Math.min(36e5, 6e5 * 2 ** (room.limits++)) : Math.min(120e3, 3000 * 2 ** room.fails)); };   // limited: Cloudflare refuses who asks too often, so a long rest: 10 minutes, 20, 40, an hour
  const save = () => ROOM || fs.writeFile(SAVE, JSON.stringify(saved), () => {});
  const known = (r, now) => { room.pages = [new URL(LOBBY).origin, ...(Array.isArray(r.pages) ? r.pages.filter(p => typeof p === 'string') : [])]; room.at = Date.now(); room.told = JSON.stringify(now); room.error = ''; room.lobbyVer = Sim.isVer(r.ver) ? r.ver : ''; };   // now: the facts that were sent, not those of this moment; what changed during the answer is still news
  // this copy's own key to the lobby: asked for once, then kept beside the room
  const MAKER = process.env.MAKER || path.join(path.dirname(SAVE), 'maker.json'); let maker = ''; try { maker = JSON.parse(fs.readFileSync(MAKER, 'utf8')).maker || ''; } catch {}
  const credentials = async () => {
    if (process.env.OFFICIAL_KEY) return { official: process.env.OFFICIAL_KEY };
    if (!maker) { const r = await say('/makers', {}); if (r.code !== 200 || typeof r.maker !== 'string') throw new Error(r.error || 'ロビーに登録できませんでした。'); maker = r.maker; try { fs.writeFileSync(MAKER, JSON.stringify({ maker })); } catch {} }
    return { maker };
  };
  const announce = async again => {
    const who = await credentials(), now = facts(), r = await say('/rooms', { ...who, name: room.name, locked: !!room.pass, addr: addr(), min: MATCH / 60, ...now });
    if (r.renew && !again) { maker = ''; return announce(true); }   // unused for so long that the lobby forgot it
    if (r.code !== 200) throw Object.assign(new Error(r.error || 'ロビーに登録できませんでした。'), { refused: r.code === 403 });
    Object.assign(room, { id: r.id, key: r.key }); known(r, now);
    for (const c of people()) c.send({ t: 'id', v: r.id });   // registered anew: the old tickets are for another room
  };
  const trouble = e => /fetch failed|timeout|aborted/i.test(e.message) ? 'ロビーにつながりません。インターネット接続を確かめてください。' : e.message;
  const slow = min => { room.step = `Cloudflareが混んでいて、時間がかかっています。このままお待ちください。15分ほどかかることもあります。${min ? `（いま${min}分）` : ''}`; };   // the tunnel is there, but its address is not known outside yet
  const open = async m => {   // answers at once; the rest goes on behind and shows in the state
    if (m.arena === true) m = { ...m, ...YARD };
    const name = plain(m.name), min = [3, 5, 10].includes(m.min) ? m.min : 3, size = isSize(m.size) ? m.size : 10, pitch = isPitch(m.pitch) ? m.pitch : '', rules = isRules(m.rules) ? m.rules : 0;
    if (room.open || room.opening) return;
    if (!name || [...name].length > 20) { room.error = '部屋の名前は1〜20文字にしてください。'; return; }
    const turn = ++room.turn, wanted = () => room.turn === turn;
    outs = []; Object.assign(room, { shut: false, name, pass: plain(m.pass), error: '', opening: true, step: TUNNEL ? '外からつながるようにしています。30秒ほどかかります…' : 'ロビーに登録しています…' }); MATCH = min * 60;
    arena = m.arena === true; setDuel(!arena && m.duel === true); setHall(!arena && m.hall === true); wantFormat(size, pitch || Sim.pitchFor(size), rules);
    saved = { name, pass: room.pass, min, size, pitch, rules, hall, duel, auto: m.auto === true }; save();
    (async () => {
      try {
        if (TUNNEL) { room.url = await tunnel.start(PORT, wanted, false, slow); if (!wanted()) return; room.step = 'ロビーに登録しています…'; }
        await announce();
        if (!wanted()) { say('/rooms/' + room.id, { key: room.key, gone: true }).catch(() => {}); return; }
        Object.assign(room, { open: true, opening: false, step: '', lost: 0, fails: 0, limits: 0, checked: Date.now() }); wrong = 0; wrongs.clear(); console.log(`部屋「${name}」を開きました`);
      } catch (e) { if (wanted()) { tunnel.stop(); failed(e); Object.assign(room, { opening: false, step: '', url: '', error: trouble(e) }); } }
    })();
  };
  const close = async () => {
    if (!room.open && !room.opening) return;
    const was = room.open; room.turn++; Object.assign(room, { open: false, opening: false, step: '' });
    for (const c of [...socks]) c.close(); away.clear(); empty(); tunnel.stop(); console.log('部屋を閉じました');
    if (was) try { await say('/rooms/' + room.id, { key: room.key, gone: true }); } catch {}
    Object.assign(room, { id: '', key: '', url: '', error: '' });
  };
  const format = async m => {   // while the room is open
    if (!isSize(m.size)) return;
    const kept = typeof m.duel === 'boolean' && !setDuel(m.duel); if (typeof m.hall === 'boolean') setHall(m.hall); Object.assign(saved, { hall, duel }); save();
    const pitch = isPitch(m.pitch) ? m.pitch : ''; const rules = isRules(m.rules) ? m.rules : fmt.rules; wantFormat(m.size, pitch || Sim.pitchFor(m.size), rules);
    if (!fmt.note) { Object.assign(saved, { size: m.size, pitch, rules }); save(); } if (kept) fmt.note = '「クラブ対抗戦」は、だれも参加していないときに切り替えられます。';
  };
  const shut = async () => { room.shut = true; await close(); };
  if (ROOM) setInterval(() => { if (!room.open && !room.opening && !room.shut && !leaving && Date.now() >= room.retryAt) open(ROOM); }, 1000);
  const auto = async m => { saved.auto = m.auto === true; save(); };
  // the tunnel answers through the outside; after three misses a new one takes its place, under a new address
  if (TUNNEL) setInterval(async () => {
    if (!room.open || room.checking || Date.now() < room.retryAt || Date.now() - room.checked < (!tunnel.running() ? 3000 : room.lost ? 5000 : tunnel.every && tunnel.every() || 30000)) return;
    room.checking = true; const turn = room.turn, wanted = () => room.turn === turn;
    try {
      if (tunnel.running() && await tunnel.alive(room.url)) { room.lost = 0; if (room.step) room.step = ''; }
      else if (++room.lost >= 3 || !tunnel.running()) {
        room.step = '接続が切れたので、つなぎ直しています…'; console.log('外からの接続をつなぎ直しています');
        const url = await tunnel.start(PORT, wanted, true, slow);
        if (wanted()) { Object.assign(room, { url, lost: 0, fails: 0, limits: 0, step: '', told: '', moved: true, at: 0 }); console.log('つなぎ直しました'); }
      }
    } catch (e) { if (wanted()) { room.lost = 3; failed(e); } }   // no internet: keeps trying
    room.checked = Date.now(); room.checking = false;
  }, 1000);
  setInterval(async () => {   // soon after somebody comes or goes, otherwise once a minute
    const since = Date.now() - room.at, now = facts(), news = JSON.stringify(now) !== room.told;
    if (!room.open || room.busy || since < (room.error ? 10000 : news ? 5000 : 60000)) return;
    room.busy = true; const turn = room.turn, url = room.url;
    try {
      const r = await say('/rooms/' + room.id, { key: room.key, ...now, ...(room.moved ? { addr: addr() } : {}) });
      if (room.turn !== turn) { /* closed meanwhile */ }
      else if (r.code === 404) { await announce(); if (room.url === url) room.moved = false; if (room.turn !== turn) say('/rooms/' + room.id, { key: room.key, gone: true }).catch(() => {}); }
      else if (r.code === 200) { known(r, now); if (room.url === url) room.moved = false; } else throw new Error('ロビーに知らせられませんでした。');
    } catch (e) { if (e.refused && !ROOM && room.turn === turn) await close(); room.error = trouble(e); room.at = Date.now(); }   // refused: whoever looks after the lobby took the room off it
    room.busy = false;
  }, 1000);
  const state = () => ({ ver: Sim.VERSION, lobbyVer: room.lobbyVer || '', old: Sim.verCmp(Sim.VERSION, room.lobbyVer) < 0, saved, tunnel: TUNNEL, shut: room.shut, opening: room.opening, step: room.step, open: room.open, name: room.name, pass: room.pass, lobby: LOBBY, n: crew().length, watch: watchers().length, max: fmt.size * 2 - 2, mode: game.mode, hall, duel, ready: people().filter(c => c.ready).length, score: game.score, size: fmt.size, pitch: fmt.pitch, rules: fmt.rules, next: fmt.next, note: fmt.note, error: room.error, folk: folk(), outs: outs.map(o => ({ n: o.n, name: o.name, pid: !!o.pid, line: !!o.line })) });
  let queue = Promise.resolve();   // one button press after another
  const desk = http.createServer((req, res) => {
    const me = [`localhost:${HOSTPORT}`, `127.0.0.1:${HOSTPORT}`], json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (!me.includes(req.headers.host)) { res.writeHead(403); return res.end(); }
    if (req.method === 'GET' && req.url === '/state') return json(200, state());
    if (req.method === 'GET' && req.url === '/') return fs.readFile(path.join(__dirname, 'host.html'), (err, data) => { res.writeHead(err ? 500 : 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }); res.end(data); });
    const act = { '/open': open, '/close': shut, '/auto': auto, '/format': format, '/kick': async m => kick(m), '/pardon': async m => pardon(m) }[req.url];
    if (req.method !== 'POST' || !act || !me.includes((req.headers.origin || '').slice(7)) || !/^application\/json/.test(req.headers['content-type'] || '')) { res.writeHead(404); return res.end(); }
    let text = ''; req.setEncoding('utf8');
    req.on('data', d => { text += d; if (text.length > 2000) req.destroy(); });
    req.on('end', () => { let m; try { m = JSON.parse(text); } catch {} queue = queue.then(() => act(m && typeof m === 'object' ? m : {})).then(() => json(200, state())); });
  });
  desk.on('error', e => { console.error(e.code === 'EADDRINUSE' ? '部屋サーバーはもう開いています。前の画面を使ってください。' : e.message); process.exit(1); });
  desk.listen(HOSTPORT, '127.0.0.1', () => {
    console.log(`  部屋を作る画面:    http://localhost:${HOSTPORT}\n`);
    if (saved.auto) setTimeout(open, 300, saved);   // asked for last time
    if (process.env.OPEN) { const page = `http://localhost:${HOSTPORT}`, [cmd, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '', page] : [process.platform === 'darwin' ? 'open' : 'xdg-open', page]; require('child_process').spawn(cmd, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {}); }   // no browser to open: the address is on the screen
  });
  let leaving = false; const leave = () => { if (leaving) return; leaving = true; close().finally(() => process.exit()); setTimeout(() => process.exit(), 2000); };   // the lobby is told first
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, leave);
  if (process.send) { process.on('message', m => { if (m === 'stop') leave(); }); process.on('disconnect', leave); }
}

if (process.env.SIMTEST) module.exports = { EDGE, castTeams, menTold, giveGifts, styled, aceOf, playBall, findPass, think, aim, slots, withBall, lookFor, called, hands, keepers: v => v ? keepers = v : keepers, touched, through, keeper, coached, cheerUp, noteTouch, tellGiant, seen, run, ref, clearChance, figures: () => [stats, heat, held], step, game, body, ball, newMatch, seat, snapshot, setFormat, fmt, whistle, foulBy, sides: () => sides, forms: () => forms, spotOf, place };
