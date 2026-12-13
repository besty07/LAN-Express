const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { Room, CATALOG, AVATARS } = require('./lib/room');

const MAX_ROOMS = 10;

// Token bucket per socket and kind of event.
function limiter(perSecond, burst) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * perSecond);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function sameOrigin(req, callback) {
  const { origin, host } = req.headers;
  let allowed = !origin; // non-browser clients send none
  if (origin) {
    try { allowed = new URL(origin).host === host; } catch { allowed = false; }
  }
  callback(null, allowed);
}

const qr = async (text) =>
  `data:image/svg+xml;base64,${Buffer.from(await QRCode.toString(text, { type: 'svg', margin: 1 })).toString('base64')}`;

// Optional file the owner creates so the invite screen can show a Wi-Fi QR code.
function readWifi(file) {
  try {
    const { ssid, password } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof ssid === 'string' && typeof password === 'string' ? { ssid, password } : null;
  } catch {
    return null;
  }
}
const wifiEscape = (s) => s.replace(/([\\;,:"])/g, '\\$1');

function createServer({ scale = 1, graceMs, hostGraceMs, wifiFile = path.join(__dirname, 'wifi.json') } = {}) {
  const app = express();
  const rooms = new Map();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    // Also proves the pages load nothing from outside this server.
    res.set('Content-Security-Policy', "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:");
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.get('/health', (req, res) => {
    const players = [...rooms.values()].reduce((n, r) => n + r.players.size, 0);
    const { rss } = process.memoryUsage();
    res.json({ ok: true, rooms: rooms.size, players, uptime: Math.round(process.uptime()), rssMb: Math.round(rss / 1e6) });
  });
  app.use(express.static(path.join(__dirname, 'public')));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, { maxHttpBufferSize: 16 * 1024, allowRequest: sameOrigin });
  const channel = (playerId) => `player:${playerId}`;

  function createRoom(game) {
    let code;
    do code = String(crypto.randomInt(1000000)).padStart(6, '0'); while (rooms.has(code));
    let pending = false;
    const room = new Room({
      code, game, scale, graceMs, hostGraceMs,
      // Several changes in one tick become one message per player.
      onChange: () => {
        if (pending) return;
        pending = true;
        setImmediate(() => {
          pending = false;
          for (const id of room.players.keys()) io.to(channel(id)).emit('state', room.view(id));
        });
      },
      onRelay: (event, data, { to, except }) => {
        let target = io.to(to ? channel(to) : code);
        if (except) target = target.except(channel(except));
        target.emit(event, data);
      },
      onEmpty: () => rooms.delete(code),
    });
    rooms.set(code, room);
    return room;
  }

  io.on('connection', (socket) => {
    const allow = { lobby: limiter(2, 15), act: limiter(4, 10), draw: limiter(60, 120) };

    const current = () => {
      const room = rooms.get(socket.data.code);
      const id = socket.data.playerId;
      return room?.players.has(id) ? { room, id } : null;
    };

    function enter(room, player) {
      socket.data = { code: room.code, playerId: player.id };
      player.socketId = socket.id;
      socket.join([room.code, channel(player.id)]);
      socket.emit('state', room.view(player.id));
      const snapshot = room.game?.snapshot();
      if (snapshot) socket.emit('draw:sync', snapshot);
      return { ok: true, code: room.code, playerId: player.id, token: player.token };
    }

    function exit(target, code, playerId) {
      target.leave(code);
      target.leave(channel(playerId));
      target.data = {};
    }

    // Registers an event: rate limit, optional membership check, acknowledgement.
    function on(event, bucket, handler, { member = true } = {}) {
      socket.on(event, async (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        const data = payload && typeof payload === 'object' ? payload : {};
        const kind = typeof bucket === 'function' ? bucket(data) : bucket;
        if (!allow[kind]()) return reply({ ok: false, error: 'Slow down a moment.' });
        const me = current();
        if (member && !me) return reply({ ok: false, error: 'You are not in a room.' });
        try {
          const { player, ...result } = (await handler(data, me)) ?? { ok: true };
          reply(result);
        } catch (error) {
          console.error(event, error);
          reply({ ok: false, error: 'Something went wrong on the server.' });
        }
      });
    }

    function joinRoom(room, name, avatar) {
      const result = room.join(name, avatar, socket.handshake.address);
      return result.ok ? enter(room, result.player) : result;
    }

    on('rooms:list', 'lobby', () => ({
      ok: true,
      rooms: [...rooms.values()].filter((r) => r.listed && !r.locked).map((r) => r.summary()),
    }), { member: false });

    on('room:create', 'lobby', ({ name, avatar, game }, me) => {
      if (me) return { ok: false, error: 'Leave your current room first.' };
      if (rooms.size >= MAX_ROOMS) return { ok: false, error: 'Too many rooms. Join an existing one.' };
      const room = createRoom(game);
      const result = joinRoom(room, name, avatar);
      if (!result.ok) rooms.delete(room.code);
      return result;
    }, { member: false });

    on('room:join', 'lobby', ({ code, name, avatar }, me) => {
      if (me) return { ok: false, error: 'Leave your current room first.' };
      const room = typeof code === 'string' && rooms.get(code);
      return room ? joinRoom(room, name, avatar) : { ok: false, error: 'No room with that code.' };
    }, { member: false });

    // Takes back a seat with its token, closing any older connection still holding it.
    function resume({ code, token }) {
      const room = typeof code === 'string' && rooms.get(code);
      const player = room && typeof token === 'string' && room.findByToken(token);
      if (!player) return { ok: false, error: 'That seat has expired.' };
      const old = io.sockets.sockets.get(player.socketId);
      if (old && old !== socket) {
        // Detach first: otherwise closing it would count as the player dropping.
        old.data = {};
        old.emit('room:replaced');
        old.disconnect(true);
      }
      room.reconnect(player.id);
      return enter(room, player);
    }

    on('room:resume', 'lobby', (data, me) =>
      (me ? { ok: false, error: 'Leave your current room first.' } : resume(data)), { member: false });

    // A phone coming back from the background asks for the current picture.
    on('room:sync', 'lobby', (data, { room, id }) => {
      socket.emit('state', room.view(id));
      const snapshot = room.game?.snapshot();
      if (snapshot) socket.emit('draw:sync', snapshot);
    });

    on('room:leave', 'lobby', (data, { room, id }) => {
      exit(socket, room.code, id);
      room.leave(id);
    });

    // Runs a removal and tells the removed player's phone.
    function remove(room, playerId, action) {
      const socketId = room.players.get(playerId)?.socketId;
      const result = action();
      const target = result.ok && !room.players.has(playerId) && io.sockets.sockets.get(socketId);
      if (target) {
        exit(target, room.code, playerId);
        target.emit('room:kicked');
      }
      return result;
    }

    on('room:kick', 'lobby', ({ playerId, ban }, { room, id }) =>
      remove(room, playerId, () => room.kick(id, playerId, ban === true)));
    on('room:votekick', 'lobby', ({ playerId }, { room, id }) =>
      remove(room, playerId, () => room.votekick(id, playerId)));
    on('room:chat', 'act', ({ text }, { room, id }) => room.chat(id, text));

    on('room:host', 'lobby', ({ playerId }, { room, id }) => room.makeHost(id, playerId));
    on('room:setup', 'lobby', (data, { room, id }) => room.setup(id, data));

    on('room:share', 'lobby', async (data, { room }) => {
      const { host } = socket.handshake.headers;
      const url = `http://${/^[\w.\-:[\]]+$/.test(host) ? host : 'localhost'}/?room=${room.code}`;
      const wifi = readWifi(wifiFile);
      return {
        ok: true,
        url,
        qr: await qr(url),
        wifi: wifi && { ...wifi, qr: await qr(`WIFI:T:WPA;S:${wifiEscape(wifi.ssid)};P:${wifiEscape(wifi.password)};;`) },
      };
    });

    on('game:start', 'lobby', (data, { room, id }) => room.start(id));
    on('game:end', 'lobby', (data, { room, id }) => room.end(id));

    const isDrawing = ({ type }) => type === 'line' || type === 'fill';
    on('game:action', (data) => (isDrawing(data) ? 'draw' : 'act'), (data, { room, id }) =>
      room.action(id, data.type, data));

    // A reconnecting phone sends its seat with the connection, so it is seated
    // before the actions it queued while offline arrive.
    const { seat } = socket.handshake.auth;
    const known = seat && typeof seat === 'object' && rooms.get(seat.code)?.findByToken(seat.token);
    socket.emit('hello', { games: CATALOG, avatars: AVATARS, seated: Boolean(known) });
    if (known) resume(seat);

    socket.on('disconnect', () => {
      const me = current();
      // A newer socket may already have taken this seat over.
      if (me && me.room.players.get(me.id).socketId === socket.id) me.room.disconnect(me.id);
    });
  });

  async function close() {
    for (const room of rooms.values()) room.destroy();
    rooms.clear();
    await io.close();
  }

  return { app, httpServer, io, rooms, close };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  const server = createServer();
  server.httpServer.listen(port, '0.0.0.0', () => console.log(`LAN Express on port ${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close().then(() => process.exit(0)));
  }
}

module.exports = { createServer };
