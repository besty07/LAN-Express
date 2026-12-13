// Things that go wrong on a train: locked phones, Wi-Fi blips, awkward input.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('socket.io-client');
const { Room } = require('../lib/room');
const { createServer } = require('../server');

function setup(t, game, count = 3, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const relayed = [];
  const room = new Room({
    code: '1', game, random: (n) => n - 1,
    onRelay: (event, data, to) => relayed.push({ event, data, ...to }),
  });
  const ids = Array.from({ length: count }, (_, i) => room.join(`P${i + 1}`).player.id);
  if (Object.keys(options).length) room.setup(ids[0], { options });
  const view = (id = ids[0]) => room.view(id).game;
  const act = (id, type, data = {}) => room.action(id, type, { turnId: view().turnId, ...data });
  return { room, ids, view, act, relayed, tick: (ms) => t.mock.timers.tick(ms) };
}

async function startDraw(t, word) {
  const s = setup(t, 'doodle', 3, { customWords: `${word},b1x,c2x,d3x,e4x,f5x,g6x,h7x,i8x,j9x`, customOnly: true, mode: word.includes(' + ') ? 'combination' : 'normal' });
  s.room.start(s.ids[0]);
  s.room.game.choices = [word];
  s.act(s.ids[0], 'pick', { index: 0 });
  return s;
}

for (const [word, typed] of [['t-shirt', 'tshirt'], ['ice cream', 'IceCream'], ['vada pav', 'vada-pav'],
  ['slingshot + boomerang', 'slingshot boomerang'], ['slingshot + boomerang', 'boomerang and slingshot']]) {
  test(`"${typed}" counts for "${word}"`, async (t) => {
    const s = await startDraw(t, word);
    assert.equal(s.act(s.ids[1], 'guess', { text: typed }).correct, true);
  });
}

test('a long word inside another guess is not treated as close for short words', async (t) => {
  const s = await startDraw(t, 'ant');
  assert.equal(s.act(s.ids[1], 'guess', { text: 'elephant' }).close, undefined);
  assert.equal(s.act(s.ids[1], 'guess', { text: 'an ant?' }).close, true);
  assert.equal(s.act(s.ids[1], 'guess', { text: 'ants' }).close, true);
});

test('custom words need a letter, and combination choices are always distinct', (t) => {
  const s = setup(t, 'doodle', 3, {
    customWords: '?!?,aa,bb,cc,dd,ee,ff,gg,hh,ii,jj', customOnly: true, mode: 'combination', choices: 5,
  });
  assert.equal(s.room.options.customWords.length, 10);
  s.room.start(s.ids[0]);
  for (let turn = 0; turn < 6; turn++) {
    const { drawerId } = s.view();
    const { choices } = s.view(drawerId);
    assert.equal(new Set(choices).size, 5, choices.join(' / '));
    assert.ok(choices.every((c) => new Set(c.split(' + ')).size === 2), choices.join(' / '));
    s.act(drawerId, 'pick', { index: 0 });
    s.tick(80000);
    s.tick(6000);
  }
});

test('typing the truth as a lie gives no hint that it was right', (t) => {
  const s = setup(t, 'tales');
  s.room.start(s.ids[0]);
  const truth = s.room.game.fact.a;
  assert.deepEqual(s.act(s.ids[0], 'lie', { text: truth }), { ok: true });
  s.act(s.ids[1], 'lie', { text: 'soup' });
  s.act(s.ids[2], 'lie', { text: 'socks' });
  const { choices } = s.view(s.ids[0]);
  assert.equal(choices.filter((c) => c.text.toLowerCase() === truth.toLowerCase()).length, 1);
});

test('spy: locked phones still get a card and do not end the game', (t) => {
  const s = setup(t, 'spy');
  s.room.disconnect(s.ids[2]);
  assert.equal(s.room.start(s.ids[0]).ok, false, 'starting still needs 3 awake phones');
  s.room.reconnect(s.ids[2]);
  s.room.start(s.ids[0]);
  s.room.disconnect(s.ids[2]);
  s.room.game.end('none', 'test');
  s.tick(15000);
  assert.equal(s.view().phase, 'talk');
  s.room.reconnect(s.ids[2]);
  assert.equal(s.view(s.ids[2]).playing, true);
});

test('doodle: locked phones at a turn change get a chance to wake up', (t) => {
  const s = setup(t, 'doodle', 3, { rounds: 1 });
  s.room.start(s.ids[0]);
  s.act(s.ids[0], 'pick', { index: 0 });
  s.room.disconnect(s.ids[1]);
  s.room.disconnect(s.ids[2]);
  s.tick(80000);
  s.tick(6000);
  assert.equal(s.view().phase, 'choose');
  assert.equal(s.view().drawerId, s.ids[1]);
  s.room.reconnect(s.ids[1]);
  assert.equal(s.view(s.ids[1]).choices.length, 3);
});

test('spy: votes and vote calls of someone who left are dropped', (t) => {
  const s = setup(t, 'spy', 5);
  s.room.start(s.ids[0]);
  s.act(s.ids[3], 'callvote');
  s.room.leave(s.ids[3]);
  assert.equal(s.view().wantVote, 0);
  for (const id of [s.ids[0], s.ids[1], s.ids[2]]) s.act(id, 'callvote');
  s.act(s.ids[4], 'vote', { target: s.ids[1] });
  s.room.leave(s.ids[4]);
  assert.equal(s.room.game.votes.size, 0);
});

test('a returning player takes over from a host who has been away too long', (t) => {
  const s = setup(t, 'doodle');
  for (const id of s.ids) s.room.disconnect(id);
  s.tick(30000);
  s.room.reconnect(s.ids[1]);
  assert.equal(s.room.hostId, s.ids[1]);
});

test('an artist who drops twice still gets the full 15 seconds', (t) => {
  const s = setup(t, 'doodle');
  s.room.start(s.ids[0]);
  s.act(s.ids[0], 'pick', { index: 0 });
  s.room.disconnect(s.ids[0]);
  s.tick(10000);
  s.room.reconnect(s.ids[0]);
  s.room.disconnect(s.ids[0]);
  s.tick(10000);
  assert.equal(s.view().phase, 'draw');
  s.tick(5000);
  assert.equal(s.view().phase, 'reveal');
});

test('play again does not repeat facts from the last game', (t) => {
  const s = setup(t, 'tales', 3, { rounds: 3 });
  const seen = [];
  for (let game = 0; game < 3; game++) {
    s.room.start(s.ids[0]);
    while (s.view().phase !== 'over') {
      if (s.view().phase === 'write') seen.push(s.view().prompt);
      s.tick(60000);
    }
  }
  assert.equal(new Set(seen).size, seen.length);
});

test('settings are fixed while a game runs, and bad game names are refused', (t) => {
  const s = setup(t, 'doodle');
  s.room.start(s.ids[0]);
  assert.equal(s.room.setup(s.ids[0], { options: { rounds: 1 } }).ok, false);
  assert.equal(s.room.summary().playing, true);
  for (const game of ['__proto__', 'constructor', 'toString']) {
    assert.equal(new Room({ code: '2', game }).gameId, 'doodle');
  }
});

test('vote-out needs a majority of everyone, including locked phones', (t) => {
  const s = setup(t, 'doodle', 10);
  for (const id of s.ids.slice(3)) s.room.disconnect(id);
  s.room.votekick(s.ids[1], s.ids[2]);
  s.room.votekick(s.ids[0], s.ids[2]);
  assert.ok(s.room.players.has(s.ids[2]));
});

test('resuming over a socket the server still holds does not end the question', async (t) => {
  const server = createServer({ wifiFile: 'none' });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const sockets = [];
  t.after(async () => {
    sockets.forEach((s) => s.close());
    await server.close();
  });
  const connect = () => new Promise((resolve) => {
    const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    sockets.push(socket);
    socket.on('state', (state) => { socket.state = state; });
    socket.on('connect', () => resolve(socket));
  });
  const ask = (socket, event, data) => socket.timeout(2000).emitWithAck(event, data);
  const [a, b, c] = [await connect(), await connect(), await connect()];
  const { code } = await ask(a, 'room:create', { name: 'A', game: 'quiz' });
  await ask(b, 'room:join', { code, name: 'B' });
  const seat = await ask(c, 'room:join', { code, name: 'C' });
  await ask(a, 'game:start', {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  const { turnId } = a.state.game;
  await ask(a, 'game:action', { type: 'answer', turnId, choice: 0 });
  await ask(b, 'game:action', { type: 'answer', turnId, choice: 0 });

  const again = await connect();
  await ask(again, 'room:resume', { code, token: seat.token });
  assert.deepEqual(await ask(again, 'game:action', { type: 'answer', turnId, choice: 0 }), { ok: true });
  assert.equal((await ask(again, 'room:resume', { code, token: seat.token })).ok, false, 'already seated');
});

test('actions queued while offline are accepted after the phone reconnects', async (t) => {
  const server = createServer({ wifiFile: 'none' });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const sockets = [];
  t.after(async () => {
    sockets.forEach((s) => s.close());
    await server.close();
  });
  const connect = (auth) => {
    const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, auth });
    sockets.push(socket);
    return socket;
  };
  const host = connect();
  const made = await host.timeout(2000).emitWithAck('room:create', { name: 'A' });
  const phone = connect({ seat: { code: made.code, token: made.token } });
  // Sent before the connection is up, exactly like a tap made while offline.
  const reply = await phone.timeout(2000).emitWithAck('room:chat', { text: 'back' });
  assert.deepEqual(reply, { ok: true });
});
