const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Room } = require('../lib/room');

// random(n) = n - 1 makes every shuffle keep its order.
function setup(t, game, count = 3, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const relayed = [];
  let emptied = 0;
  const room = new Room({
    code: '000123', game, random: (n) => n - 1,
    onRelay: (event, data, to) => relayed.push({ event, data, ...to }),
    onEmpty: () => { emptied += 1; },
  });
  const ids = Array.from({ length: count }, (_, i) => room.join(`P${i + 1}`).player.id);
  if (Object.keys(options).length) room.setup(ids[0], { options });
  const view = (id = ids[0]) => room.view(id).game;
  const score = (id) => room.players.get(id).score;
  const act = (id, type, data = {}) => room.action(id, type, { turnId: view().turnId, ...data });
  return { room, ids, view, score, act, relayed, emptied: () => emptied, tick: (ms) => t.mock.timers.tick(ms) };
}

test('join validates names, duplicates, capacity of 15 and locked rooms', (t) => {
  const { room, ids } = setup(t, 'doodle', 1);
  for (const bad of ['', '   ', 'x'.repeat(17), 42, ' p1 ']) assert.equal(room.join(bad).ok, false, String(bad));
  for (let i = 2; i <= 15; i++) assert.equal(room.join(`P${i}`).ok, true);
  assert.match(room.join('late').error, /full/i);
  room.leave([...room.players.keys()][5]);
  assert.equal(room.join('late').player.seat, 6, 'freed seat is reused');
  room.leave([...room.players.keys()][5]);
  room.setup(ids[0], { locked: true });
  assert.match(room.join('later').error, /closed/i);
  assert.doesNotMatch(JSON.stringify(room.view(ids[0])), /token/);
});

test('only the host manages the room; each game has a minimum', (t) => {
  const { room, ids } = setup(t, 'tales', 2);
  assert.equal(room.setup(ids[1], { game: 'quiz' }).ok, false);
  assert.equal(room.start(ids[1]).ok, false);
  assert.equal(room.kick(ids[1], ids[0]).ok, false);
  assert.match(room.start(ids[0]).error, /at least 3/);
  assert.equal(room.setup(ids[0], { game: 'nope' }).ok, false);
  assert.equal(room.setup(ids[0], { game: 'quiz', options: { count: 5 } }).ok, true);
  assert.equal(room.start(ids[0]).ok, true);
  assert.match(room.setup(ids[0], { game: 'spy' }).error, /finish/i);
  assert.equal(room.setup(ids[0], { locked: true }).ok, true);
  assert.equal(room.kick(ids[0], ids[0]).ok, false);
  assert.equal(room.makeHost(ids[0], ids[1]).ok, true);
  assert.equal(room.end(ids[0]).ok, false);
  assert.equal(room.end(ids[1]).ok, true);
  assert.equal(room.view(ids[0]).game, null);
});

test('seats survive a short drop; host control moves on; empty rooms report', (t) => {
  const { room, ids, tick, emptied } = setup(t, 'doodle');
  room.disconnect(ids[0]);
  tick(20000);
  assert.equal(room.hostId, ids[1]);
  room.reconnect(ids[0]);
  tick(200000);
  assert.equal(room.players.size, 3);
  for (const id of ids) room.disconnect(id);
  tick(180000);
  assert.equal(emptied(), 1);
});

test('doodle: word choice is private and guessers never see the word', (t) => {
  const { ids, room, view, act } = setup(t, 'doodle');
  room.start(ids[0]);
  assert.equal(view(ids[0]).phase, 'choose');
  assert.equal(view(ids[0]).choices.length, 3);
  assert.equal(view(ids[1]).choices, undefined);
  assert.equal(act(ids[1], 'pick', { index: 0 }).ok, false);
  const word = view(ids[0]).choices[1];
  act(ids[0], 'pick', { index: 1 });
  assert.equal(view(ids[0]).word, word);
  assert.equal(view(ids[1]).word, undefined);
  assert.equal(view(ids[1]).mask.length, word.length);
  assert.ok(!JSON.stringify(room.view(ids[1])).includes(`"${word}"`));
});

test('doodle: correct, close and insider messages', (t) => {
  const { ids, room, view, act, score, relayed, tick } = setup(t, 'doodle', 4);
  room.start(ids[0]);
  tick(15000); // word picked automatically
  const { word } = view(ids[0]);
  relayed.length = 0;
  assert.equal(act(ids[1], 'guess', { text: `is it ${word}?` }).close, true);
  assert.equal(act(ids[1], 'guess', { text: `${word.slice(0, -1)}q` }).close, true);
  assert.equal(relayed.length, 0, 'close guesses stay private');
  assert.equal(act(ids[1], 'guess', { text: `  ${word.toUpperCase()} ` }).correct, true);
  assert.equal(score(ids[1]), 300);
  assert.doesNotMatch(JSON.stringify(relayed), new RegExp(word, 'i'));
  relayed.length = 0;
  act(ids[1], 'guess', { text: 'easy one' });
  assert.deepEqual(relayed.map((m) => m.to).sort(), [ids[0], ids[1]].sort());
  assert.equal(act(ids[0], 'guess', { text: word }).ok, false);
});

test('doodle: hints appear, turns rotate, artist scores, game ends', (t) => {
  const { ids, room, view, act, score, tick } = setup(t, 'doodle', 3, { rounds: 1 });
  room.start(ids[0]);
  const drawers = [];
  while (view().phase !== 'over') {
    const drawer = view().drawerId;
    drawers.push(drawer);
    act(drawer, 'pick', { index: 0 });
    if (drawers.length === 1) {
      const before = view(ids[1]).mask;
      tick(60000);
      assert.notEqual(view(ids[1]).mask, before, 'a letter was revealed');
    }
    const { word } = view(drawer);
    for (const id of ids.filter((i) => i !== drawer)) act(id, 'guess', { text: word });
    assert.equal(view().phase, 'reveal');
    assert.equal(view().gains[drawer], 250);
    tick(6000);
  }
  assert.deepEqual(drawers, ids);
  assert.ok(ids.every((id) => score(id) > 250));
});

test('doodle: only the artist draws; undo removes one whole stroke; bad input rejected', (t) => {
  const { ids, room, view, act } = setup(t, 'doodle');
  room.start(ids[0]);
  act(ids[0], 'pick', { index: 0 });
  const line = { points: [[0, 0], [1, 1]], color: '#1b1b1f', size: 4, stroke: 1 };
  assert.equal(act(ids[1], 'line', line).ok, false);
  for (const bad of [{ points: [] }, { points: [[0, 2]] }, { points: Array(65).fill([0, 0]) },
    { color: 'red' }, { size: 500 }, { stroke: 'x' }]) {
    assert.equal(act(ids[0], 'line', { ...line, ...bad }).ok, false, JSON.stringify(bad));
  }
  act(ids[0], 'line', line);
  act(ids[0], 'line', { ...line, stroke: 2 });
  act(ids[0], 'line', { ...line, stroke: 2 });
  act(ids[0], 'fill', { at: [0.5, 0.5], color: '#e23d3d', stroke: 3 });
  act(ids[0], 'undo');
  assert.equal(room.game.snapshot().ops.length, 3);
  act(ids[0], 'undo');
  assert.equal(room.game.snapshot().ops.length, 1);
  act(ids[0], 'clear');
  assert.equal(room.game.snapshot().ops.length, 0);
  assert.equal(view().phase, 'draw');
});

test('doodle: an absent artist is skipped', (t) => {
  const { ids, room, view, act, tick } = setup(t, 'doodle', 4);
  room.start(ids[0]);
  room.disconnect(ids[0]);
  tick(15000);
  assert.equal(view(ids[1]).drawerId, ids[1]);
  act(ids[1], 'pick', { index: 0 });
  room.disconnect(ids[1]);
  tick(15000);
  assert.equal(view(ids[2]).phase, 'reveal');
});

test('quiz: hidden answer, one locked choice, speed scoring, ends', (t) => {
  const { ids, room, view, act, score, tick } = setup(t, 'quiz', 3, { count: 5 });
  room.start(ids[0]);
  assert.equal(view().right, undefined);
  const right = () => room.game.question.right;
  const wrong = () => (right() + 1) % 4;
  act(ids[0], 'answer', { choice: right() });
  assert.equal(act(ids[0], 'answer', { choice: wrong() }).ok, false);
  tick(10000);
  act(ids[1], 'answer', { choice: right() });
  act(ids[2], 'answer', { choice: wrong() });
  assert.equal(view().phase, 'reveal');
  assert.equal(view().counts.reduce((a, b) => a + b), 3);
  assert.deepEqual(ids.map(score), [1000, 750, 0]);
  for (let i = 0; i < 20 && view().phase !== 'over'; i++) tick(20000);
  assert.equal(view().phase, 'over');
});

test('tales: truth is refused as a lie, fooling and finding both score', (t) => {
  const { ids, room, view, act, score, tick } = setup(t, 'tales', 3, { rounds: 3 });
  room.start(ids[0]);
  const truth = room.game.fact.a;
  assert.equal(act(ids[0], 'lie', { text: truth.toUpperCase() }).ok, true);
  act(ids[0], 'lie', { text: 'purple soup' });
  assert.equal(view(ids[1]).myLie, null);
  act(ids[1], 'lie', { text: 'Purple Soup!' });
  act(ids[2], 'lie', { text: 'a sock' });
  assert.equal(view().phase, 'vote');
  const choices = view(ids[0]).choices;
  assert.equal(choices.length, 4, 'duplicates merge and a house lie pads the list');
  assert.ok(choices.every((c) => c.truth === undefined && c.authors === undefined));
  const mine = choices.find((c) => c.mine);
  assert.equal(act(ids[0], 'vote', { key: mine.key }).ok, false);
  const truthKey = choices.find((c) => c.text === truth).key;
  act(ids[0], 'vote', { key: truthKey });
  act(ids[1], 'vote', { key: truthKey });
  act(ids[2], 'vote', { key: mine.key });
  assert.equal(view().phase, 'reveal');
  assert.deepEqual(ids.map(score), [1500, 1500, 0]);
  for (let i = 0; i < 20 && view().phase !== 'over'; i++) tick(60000);
  assert.equal(view().phase, 'over');
});

test('spy: the spy never receives the place; big groups get two spies', (t) => {
  const { ids, room, view } = setup(t, 'spy', 12);
  room.start(ids[0]);
  const spies = ids.filter((id) => view(id).card.spy);
  assert.equal(spies.length, 2);
  for (const id of spies) {
    assert.deepEqual(view(id).card, { spy: true });
    assert.equal(view(id).place, undefined);
  }
  assert.ok(ids.filter((id) => !spies.includes(id)).every((id) => view(id).card.place));
  const late = room.join('Late').player.id;
  assert.equal(view(late).playing, false);
  assert.equal(view(late).card, undefined);
});

test('spy: catching the spy, the last guess, and a wrong accusation', (t) => {
  const { ids, room, view, act, score, tick } = setup(t, 'spy', 4, { rounds: 3 });
  room.start(ids[0]);
  const spy = () => ids.find((id) => view(id).card.spy);
  const crew = () => ids.filter((id) => id !== spy());

  // Round 1: majority calls the vote, everyone picks the spy, spy guesses wrong.
  for (const id of ids.slice(0, 3)) act(id, 'callvote');
  assert.equal(view().phase, 'vote');
  let suspect = spy();
  for (const id of crew()) act(id, 'vote', { target: suspect });
  act(suspect, 'vote', { target: crew()[0] });
  assert.equal(view().phase, 'guess');
  const wrongPlace = view().places.find((p) => p !== room.game.place.name);
  assert.equal(act(crew()[0], 'guess', { place: wrongPlace }).ok, false);
  act(suspect, 'guess', { place: wrongPlace });
  assert.equal(view().outcome.winner, 'crew');
  assert.equal(score(suspect), 0);
  assert.ok(crew().every((id) => score(id) === 150));
  tick(15000);

  // Round 2: an innocent player is accused.
  suspect = spy();
  const before = score(suspect);
  tick(5 * 60000);
  for (const id of ids) act(id, 'vote', { target: id === crew()[0] ? crew()[1] : crew()[0] });
  assert.equal(view().outcome.winner, 'spy');
  assert.equal(score(suspect), before + 300);
  tick(15000);

  // Round 3: the spy names the place during the talk.
  act(spy(), 'guess', { place: room.game.place.name });
  assert.equal(view().outcome.winner, 'spy');
  tick(15000);
  assert.equal(view().phase, 'over');
});

test('every game plays to the end with 15 players who never act', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const game of ['doodle', 'quiz', 'tales', 'spy']) {
    const room = new Room({ code: '1', game });
    const ids = Array.from({ length: 15 }, (_, i) => room.join(`P${i}`).player.id);
    if (game === 'doodle') room.setup(ids[0], { options: { rounds: 1 } });
    assert.equal(room.start(ids[0]).ok, true, game);
    for (let i = 0; i < 400 && room.view(ids[0]).game.phase !== 'over'; i++) t.mock.timers.tick(5000);
    assert.equal(room.view(ids[0]).game.phase, 'over', game);
    assert.equal(room.start(ids[0]).ok, true, 'play again');
    room.destroy();
  }
});

test('host settings: word choices, custom words, hidden and combination modes', (t) => {
  const { ids, room, view, act } = setup(t, 'doodle');
  const mine = Array.from({ length: 10 }, (_, i) => `ourword${String.fromCharCode(97 + i)}`);
  room.setup(ids[0], { options: { choices: 5, mode: 'combination', customWords: mine.join(', '), customOnly: true, hints: 99 } });
  assert.equal(room.options.hints, 2, 'out of range is ignored');
  assert.equal(room.view(ids[1]).options.customWords, 10, 'only the count leaves the server');
  assert.ok(!JSON.stringify(room.view(ids[1])).includes('ourworda'));
  room.start(ids[0]);
  assert.equal(view().choices.length, 5);
  assert.ok(view().choices.every((c) => c.split(' + ').every((w) => mine.includes(w))));
  room.end(ids[0]);
  room.setup(ids[0], { options: { mode: 'hidden' } });
  room.start(ids[0]);
  act(ids[0], 'pick', { index: 0 });
  assert.equal(view(ids[1]).mask, null);
});

test('host settings: player limit', (t) => {
  const { room, ids } = setup(t, 'doodle');
  room.setup(ids[0], { limit: 2 });
  assert.equal(room.limit, 15, 'cannot go below the people already here');
  room.setup(ids[0], { limit: 3 });
  assert.match(room.join('Fourth').error, /full/i);
});

test('block, vote out, ratings and lobby chat', (t) => {
  const { room, ids, view, act, relayed } = setup(t, 'doodle', 4);
  const guest = room.join('Guest', undefined, '10.42.0.50').player.id;
  assert.equal(room.chat(guest, 'hello').ok, true);
  assert.equal(relayed.at(-1).data.text, 'hello');
  assert.equal(room.votekick(ids[1], ids[0]).ok, false, 'the host is protected');
  room.votekick(ids[1], ids[2]);
  assert.equal(room.votekick(ids[1], ids[2]).ok, false, 'one vote each');
  room.votekick(ids[3], ids[2]);
  assert.ok(room.players.has(ids[2]), 'two of four is not a majority');
  room.votekick(guest, ids[2]);
  assert.ok(!room.players.has(ids[2]));
  room.kick(ids[0], guest, true);
  assert.match(room.join('Again', undefined, '10.42.0.50').error, /blocked/i);
  assert.equal(room.join('Other', undefined, '10.42.0.51').ok, true);
  room.start(ids[0]);
  act(ids[0], 'pick', { index: 0 });
  assert.equal(act(ids[0], 'rate', { like: true }).ok, false, 'no rating your own');
  assert.equal(act(ids[1], 'rate', { like: true }).ok, true);
  assert.equal(act(ids[1], 'rate', { like: false }).ok, false);
  assert.equal(view().likes, 1);
});
