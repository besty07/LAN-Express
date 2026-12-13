// Simulated players, not real phones. Plays all four games in one room and reports
// latency and drops:   node scripts/loadtest.js http://BOARD_IP:8080 [minutes] [players]
const { io } = require('socket.io-client');

const url = process.argv[2] ?? 'http://localhost:8080';
const minutes = Number(process.argv[3] ?? 15);
const count = Number(process.argv[4] ?? 15);
const GAMES = [
  ['doodle', { rounds: 1, seconds: 60 }],
  ['quiz', { count: 5 }],
  ['tales', { rounds: 3 }],
  ['spy', { rounds: 1, minutes: 3 }],
];

const bots = [];
const latency = { draw: [], reply: [] };
const sent = new Map(); // stroke id -> time sent
const finished = {};
let errors = 0;
let drops = 0;
let gameIndex = 0;
const words = new Map(); // turn id -> the word the artist was given
let stroke = 0;
let ending = false;

const random = (n) => Math.floor(Math.random() * n);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function ask(bot, event, payload) {
  const start = performance.now();
  return new Promise((resolve) => {
    bot.socket.timeout(5000).emit(event, payload, (timeout, response) => {
      if (timeout) errors += 1;
      else latency.reply.push(performance.now() - start);
      resolve(timeout ? { ok: false } : response);
    });
  });
}

async function play(bot, state) {
  const { game } = state;
  if (!game) return;
  if (game.phase === 'over') {
    if (state.hostId !== bot.id || ending) return;
    ending = true;
    finished[state.gameId] = (finished[state.gameId] ?? 0) + 1;
    console.log(`finished ${state.gameId}`);
    await ask(bot, 'game:end', {});
    gameIndex = (gameIndex + 1) % GAMES.length;
    await startGame();
    ending = false;
    return;
  }
  const key = `${state.gameId}:${game.turnId}:${game.phase}`;
  if (bot.seen === key) return;
  bot.seen = key;
  const act = (type, data = {}) => ask(bot, 'game:action', { type, turnId: game.turnId, ...data });
  await wait(300 + random(1500));

  if (state.gameId === 'doodle') {
    const artist = game.drawerId === bot.id;
    if (game.phase === 'choose' && artist) await act('pick', { index: 0 });
    if (game.phase === 'draw' && artist) {
      for (let i = 0; i < 100; i++) { // five seconds at 20 lines a second
        stroke += 1;
        sent.set(stroke, performance.now());
        act('line', { points: [[Math.random(), Math.random()], [Math.random(), Math.random()]], color: '#1b1b1f', size: 10, stroke });
        await wait(50);
      }
      words.set(game.turnId, game.word);
    }
    if (game.phase === 'draw' && !artist) {
      while (!words.has(game.turnId) && bot.seen === key) await wait(200);
      if (bot.seen === key) await act('guess', { text: words.get(game.turnId) });
    }
  } else if (state.gameId === 'quiz' && game.phase === 'question') {
    await act('answer', { choice: random(4) });
  } else if (state.gameId === 'tales') {
    if (game.phase === 'write') await act('lie', { text: `lie ${random(100000)}` });
    if (game.phase === 'vote') {
      const open = game.choices.filter((c) => !c.mine);
      await act('vote', { key: open[random(open.length)].key });
    }
  } else if (state.gameId === 'spy' && game.playing) {
    if (game.phase === 'talk') await act('callvote');
    if (game.phase === 'vote') {
      const others = game.crew.filter((id) => id !== bot.id);
      await act('vote', { target: others[random(others.length)] });
    }
    if (game.phase === 'guess' && game.accused === bot.id) await act('guess', { place: game.places[random(game.places.length)] });
  }
}

async function startGame() {
  const [game, options] = GAMES[gameIndex];
  words.clear();
  await ask(bots[0], 'room:setup', { game });
  await ask(bots[0], 'room:setup', { options });
  const result = await ask(bots[0], 'game:start', {});
  if (!result.ok) console.log('could not start', game, result.error);
}

function connect() {
  const bot = { socket: io(url, { transports: ['websocket'], forceNew: true, reconnection: false }), seen: null };
  bot.socket.on('state', (state) => { play(bot, state).catch((e) => { errors += 1; console.error(e.message); }); });
  bot.socket.on('draw', (op) => {
    if (sent.has(op.stroke)) latency.draw.push(performance.now() - sent.get(op.stroke));
  });
  bot.socket.on('disconnect', (reason) => { if (reason !== 'io client disconnect') drops += 1; });
  return new Promise((resolve, reject) => {
    bot.socket.once('connect', () => resolve(bot));
    bot.socket.once('connect_error', reject);
  });
}

const summary = (list) => {
  if (!list.length) return 'no samples';
  const sorted = [...list].sort((a, b) => a - b);
  const at = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]);
  return `n=${sorted.length} median=${at(0.5)}ms p95=${at(0.95)}ms max=${at(1)}ms`;
};

async function main() {
  for (let i = 0; i < count; i++) bots.push(await connect());
  const created = await ask(bots[0], 'room:create', { name: 'Sim0' });
  if (!created.ok) throw new Error(created.error);
  bots[0].id = created.playerId;
  for (let i = 1; i < count; i++) {
    const joined = await ask(bots[i], 'room:join', { code: created.code, name: `Sim${i}` });
    if (!joined.ok) throw new Error(joined.error);
    bots[i].id = joined.playerId;
  }
  console.log(`${count} simulated players in room ${created.code} for ${minutes} minutes`);
  await startGame();
  const end = Date.now() + minutes * 60000;
  let peak = 0;
  while (Date.now() < end) {
    await wait(Math.min(30000, Math.max(0, end - Date.now())));
    const health = await (await fetch(`${url}/health`)).json();
    peak = Math.max(peak, health.rssMb);
    console.log(`t-${Math.round((end - Date.now()) / 1000)}s players=${health.players} server memory=${health.rssMb}MB drops=${drops} errors=${errors}`);
  }
  console.log('--- result (SIMULATED clients)');
  console.log('games finished:', JSON.stringify(finished));
  console.log('drawing relay latency:', summary(latency.draw));
  console.log('request reply latency:', summary(latency.reply));
  console.log(`peak server memory: ${peak} MB, dropped connections: ${drops}, timeouts/errors: ${errors}`);
  bots.forEach((b) => b.socket.close());
  process.exit(drops || errors ? 1 : 0);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
