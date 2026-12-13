const { test } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { createServer } = require('../server');

async function start(t, options) {
  const server = createServer({ scale: 0.02, graceMs: 300, wifiFile: 'no-such-file', ...options });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const sockets = [];
  t.after(async () => {
    sockets.forEach((s) => s.close());
    await server.close();
  });
  async function connect(extra) {
    const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...extra });
    sockets.push(socket);
    socket.log = [];
    socket.onAny((event, data) => socket.log.push({ event, data }));
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return socket;
  }
  return { server, url, connect };
}

const ask = (socket, event, payload) => socket.timeout(2000).emitWithAck(event, payload);
const last = (socket, event) => socket.log.filter((e) => e.event === event).at(-1)?.data;
const state = (socket) => last(socket, 'state');

async function until(check, message = 'condition') {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function room(connect, names = ['Asha', 'Ben', 'Chen'], game = 'doodle') {
  const host = await connect();
  const created = await ask(host, 'room:create', { name: names[0], game });
  const players = [{ socket: host, ...created }];
  for (const name of names.slice(1)) {
    const socket = await connect();
    players.push({ socket, ...(await ask(socket, 'room:join', { code: created.code, name })) });
  }
  return { code: created.code, players };
}

test('serves the app, fonts and health locally with a strict policy', async (t) => {
  const { url } = await start(t);
  assert.equal((await (await fetch(`${url}/health`)).json()).ok, true);
  const page = await fetch(url);
  assert.match(await page.text(), /LAN Express/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  for (const file of ['socket.io/socket.io.js', 'app.js', 'style.css', 'fonts/patrick-hand.woff2']) {
    assert.equal((await fetch(`${url}/${file}`)).status, 200, file);
  }
  assert.equal((await fetch(`${url}/wifi.json`)).status, 404);
});

test('hello lists games; open rooms can be listed, hidden and joined', async (t) => {
  const { connect } = await start(t);
  const { code, players } = await room(connect, ['Asha']);
  const visitor = await connect();
  await until(() => last(visitor, 'hello'), 'hello');
  assert.deepEqual(last(visitor, 'hello').games.map((g) => g.id), ['doodle', 'quiz', 'tales', 'spy']);
  const open = await ask(visitor, 'rooms:list');
  assert.deepEqual([open.rooms[0].code, open.rooms[0].host, open.rooms[0].players], [code, 'Asha', 1]);
  await ask(players[0].socket, 'room:setup', { listed: false });
  assert.equal((await ask(visitor, 'rooms:list')).rooms.length, 0);
  assert.equal((await ask(visitor, 'room:join', { code, name: 'Vi' })).ok, true);
});

test('invite gives a join link and QR; Wi-Fi QR only when configured', async (t) => {
  const fs = require('node:fs');
  const file = require('node:path').join(require('node:os').tmpdir(), `lx-wifi-${process.pid}.json`);
  const { url, connect, server } = await start(t, { wifiFile: file });
  const stranger = await connect();
  assert.equal((await ask(stranger, 'room:share')).ok, false);
  const { code, players } = await room(connect, ['Asha']);
  let share = await ask(players[0].socket, 'room:share');
  assert.equal(share.url, `${url}/?room=${code}`);
  assert.match(share.qr, /^data:image\/svg\+xml;base64,/);
  assert.equal(share.wifi, null);
  fs.writeFileSync(file, JSON.stringify({ ssid: 'LAN-Express', password: 'abc;def12' }));
  t.after(() => fs.rmSync(file, { force: true }));
  share = await ask(players[0].socket, 'room:share');
  assert.equal(share.wifi.password, 'abc;def12');
  assert.ok(server.rooms.size);
});

test('a doodle turn over sockets: strokes relayed, late joiner gets the picture', async (t) => {
  const { connect } = await start(t, { scale: 1 });
  const { code, players } = await room(connect);
  const [a, b, c] = players;
  assert.equal((await ask(a.socket, 'game:start')).ok, true);
  await until(() => state(a.socket).game?.phase === 'choose');
  await ask(a.socket, 'game:action', { type: 'pick', turnId: state(a.socket).game.turnId, index: 0 });
  await until(() => state(b.socket).game?.phase === 'draw');
  const { turnId } = state(b.socket).game;
  const { word } = state(a.socket).game;
  await ask(a.socket, 'game:action', { type: 'line', turnId, points: [[0.1, 0.1]], color: '#1b1b1f', size: 10, stroke: 1 });
  await until(() => last(b.socket, 'draw') && last(c.socket, 'draw'), 'relay');
  assert.equal(last(a.socket, 'draw'), undefined);

  const late = await connect();
  await ask(late, 'room:join', { code, name: 'Late' });
  await until(() => last(late, 'draw:sync'), 'sync');
  assert.equal(last(late, 'draw:sync').ops.length, 1);
  assert.ok(!JSON.stringify(late.log).includes(`"${word}"`));

  assert.equal((await ask(b.socket, 'game:action', { type: 'guess', turnId, text: word })).correct, true);
  await until(() => state(c.socket).players.find((p) => p.id === b.playerId).score > 0);
  assert.equal(last(c.socket, 'chat').kind, 'correct');
});

test('resume, kick, and rooms stay separate', async (t) => {
  const { connect, server } = await start(t);
  const one = await room(connect, ['Asha', 'Ben', 'Chen'], 'quiz');
  const two = await room(connect, ['Xi', 'Yu'], 'quiz');
  const [host, ben, chen] = one.players;

  ben.socket.close();
  const back = await connect();
  assert.equal((await ask(back, 'room:resume', { code: one.code, token: 'nope' })).ok, false);
  assert.equal((await ask(back, 'room:resume', { code: one.code, token: ben.token })).playerId, ben.playerId);

  assert.equal((await ask(back, 'room:kick', { playerId: host.playerId })).ok, false);
  assert.equal((await ask(host.socket, 'room:kick', { playerId: chen.playerId })).ok, true);
  await until(() => chen.socket.log.some((e) => e.event === 'room:kicked'));
  assert.equal((await ask(chen.socket, 'game:start')).ok, false);

  const marks = two.players.map((p) => p.socket.log.length);
  await ask(host.socket, 'game:start');
  await until(() => state(back).game?.phase === 'question');
  assert.deepEqual(two.players.map((p) => p.socket.log.length), marks, 'other room heard nothing');

  host.socket.close();
  back.close();
  two.players.forEach((p) => p.socket.close());
  await until(() => server.rooms.size === 0, 'cleanup');
});

test('limits: 10 rooms, cross-origin, oversized and spammed messages', async (t) => {
  const { connect } = await start(t);
  for (let i = 0; i < 10; i++) assert.equal((await ask(await connect(), 'room:create', { name: 'H' })).ok, true);
  const socket = await connect();
  assert.equal((await ask(socket, 'room:create', { name: 'H' })).ok, false);
  await assert.rejects(connect({ extraHeaders: { origin: 'http://evil.example' } }));
  const results = await Promise.all(Array.from({ length: 40 }, () => ask(socket, 'rooms:list')));
  assert.ok(results.some((r) => !r.ok && /slow/i.test(r.error)));
  let dropped = false;
  socket.on('disconnect', () => { dropped = true; });
  socket.emit('room:join', { name: 'x'.repeat(100000) });
  await until(() => dropped, 'disconnect');
});
