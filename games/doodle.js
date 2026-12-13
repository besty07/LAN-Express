// Doodle Dash: one player draws a secret word, everyone else types guesses.
const { Game, fail, normalize, squash } = require('./base');
const words = require('../data/words');

// Eleven light shades, then the matching eleven dark ones.
const COLORS = ['#ffffff', '#c3c6cc', '#e23d3d', '#f5892a', '#ffd23f', '#3fae4e', '#4fd1c5', '#2f80ed', '#8e44ad', '#ec6fa9', '#c98a52',
  '#1b1b1f', '#6b6f76', '#8c1f1f', '#b4561a', '#c79a10', '#1f6b2b', '#1f8a70', '#1c3fa8', '#54217a', '#a83272', '#6b3f1d'];
const SIZES = [4, 10, 18, 30, 44];
const MAX_OPS = 4000;
const MAX_POINTS = 40000;
const MAX_FILLS = 80;

const inUnit = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
const validPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(inUnit);

// True when the two strings differ by one typo.
function nearly(a, b) {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const skipA = a.length >= b.length ? 1 : 0;
  const skipB = b.length >= a.length ? 1 : 0;
  return a.slice(i + skipA) === b.slice(i + skipB);
}

class Doodle extends Game {
  start() {
    const custom = this.options.customWords;
    // Custom words are mixed in with the built-in list unless the host asked for only theirs.
    this.words = this.options.customOnly && custom.length >= 10 ? custom : [...new Set([...custom, ...words])];
    this.round = 1;
    this.drawn = new Set();
    this.drawerId = null;
    this.reset();
    this.nextTurn();
  }

  reset() {
    this.ops = [];
    this.points = 0;
    this.fills = 0;
    this.guessed = new Map(); // id -> points won this turn
    this.word = null;
    this.choices = [];
    this.gains = null;
    this.ratings = new Map();
  }

  option(taken) {
    const key = `doodle:${this.options.customOnly}:${this.options.customWords.join()}`;
    let choice;
    for (let tries = 0; tries < 20; tries++) {
      const first = this.deal(this.words, key);
      if (this.options.mode !== 'combination') choice = first;
      else {
        const second = this.deal(this.words, key);
        if (first === second) continue;
        choice = `${first} + ${second}`;
      }
      if (!taken.includes(choice)) break;
    }
    return choice;
  }

  nextTurn() {
    if (this.ctx.players().length < 2 || !this.connected().length) return this.finish();
    const waiting = (p) => !this.drawn.has(p.id);
    // A locked phone still gets its turn offered: the pick screen waits 15 seconds.
    let next = this.connected().find(waiting) ?? this.ctx.players().find(waiting);
    if (!next) {
      if (this.round >= this.options.rounds) return this.finish();
      this.round += 1;
      this.drawn.clear();
      [next] = this.connected();
    }
    this.reset();
    this.drawerId = next.id;
    this.drawn.add(next.id);
    this.choices = [];
    while (this.choices.length < this.options.choices) this.choices.push(this.option(this.choices));
    this.enter('choose', 15000, () => {
      if (this.connected().some((p) => p.id === this.drawerId)) this.begin(0);
      else this.nextTurn();
    });
    this.ctx.update();
  }

  begin(index) {
    this.word = this.choices[index];
    this.letters = this.shuffle([...this.word].map((c, i) => (/[\p{L}\p{N}]/u.test(c) ? i : null)).filter((i) => i !== null));
    this.enter('draw', this.options.seconds * 1000, () => this.reveal());
    for (let i = 1; i <= this.hintCount(); i++) this.after((this.total * i) / (this.hintCount() + 1), () => this.ctx.update());
    this.ctx.update();
  }

  hintCount() {
    // At least two letters always stay hidden.
    return this.options.mode === 'hidden' ? 0 : Math.max(0, Math.min(this.options.hints, this.letters.length - 2));
  }

  mask() {
    if (this.options.mode === 'hidden') return null;
    const elapsed = this.total ? 1 - this.left() / this.total : 0;
    const count = this.hintCount();
    const shown = new Set(this.letters.slice(0, Math.min(count, Math.floor(elapsed * (count + 1) + 0.001))));
    return [...this.word].map((c, i) => (!/[\p{L}\p{N}]/u.test(c) || shown.has(i) ? c : '_')).join('');
  }

  reveal() {
    if (this.phase !== 'draw') return;
    const guessers = Math.max(1, this.ctx.players().length - 1);
    const drawerPoints = Math.round((250 * this.guessed.size) / guessers);
    if (drawerPoints) this.ctx.award(this.drawerId, drawerPoints);
    this.gains = Object.fromEntries(this.guessed);
    this.gains[this.drawerId] = drawerPoints;
    this.enter('reveal', 6000, () => this.nextTurn());
    this.ctx.update();
  }

  everyoneGuessed() {
    if (this.phase !== 'draw' || !this.guessed.size) return false;
    return !this.connected().some((p) => p.id !== this.drawerId && !this.guessed.has(p.id));
  }

  presence(id) {
    if (this.phase !== 'choose' && this.phase !== 'draw') return;
    if (id === this.drawerId) {
      const turn = this.turnId;
      const gone = () => !this.connected().some((p) => p.id === id);
      if (!this.ctx.players().some((p) => p.id === id)) return this.skip();
      // A locked phone gets 15 seconds to come back before the turn is skipped.
      this.absence = (this.absence ?? 0) + 1;
      const mark = this.absence;
      if (gone()) {
        this.after(15000 * this.ctx.scale, () => {
          if (this.turnId === turn && mark === this.absence && gone()) this.skip();
        });
      }
    } else if (this.everyoneGuessed()) {
      this.reveal();
    }
  }

  skip() {
    if (this.phase === 'draw') this.reveal();
    else this.nextTurn();
  }

  action(id, type, data) {
    if (data.turnId !== this.turnId) return fail('That turn is over.');
    if (type === 'pick') return this.pick(id, data.index);
    if (type === 'guess') return this.guess(id, data.text);
    if (type === 'rate') return this.rate(id, data.like);
    if (this.phase !== 'draw' || id !== this.drawerId) return fail('Only the artist can draw.');
    if (type === 'line') return this.line(data);
    if (type === 'fill') return this.fill(data);
    if (type === 'undo') return this.undo();
    if (type === 'clear') {
      this.ops = [];
      this.points = 0;
      this.fills = 0;
      this.ctx.relay('draw', { kind: 'clear', turnId: this.turnId }, { except: id });
      return { ok: true };
    }
    return fail('Unknown action.');
  }

  pick(id, index) {
    if (this.phase !== 'choose' || id !== this.drawerId) return fail('Not your word to pick.');
    if (!Number.isInteger(index) || !this.choices[index]) return fail('Pick one of the words.');
    this.begin(index);
    return { ok: true };
  }

  add(op) {
    this.ops.push(op);
    this.ctx.relay('draw', { ...op, turnId: this.turnId }, { except: this.drawerId });
    return { ok: true };
  }

  line({ points, color, size, stroke }) {
    if (!Array.isArray(points) || points.length < 1 || points.length > 64 || !points.every(validPoint)
      || !COLORS.includes(color) || !SIZES.includes(size) || !Number.isInteger(stroke)) {
      return fail('Invalid line.');
    }
    if (this.ops.length >= MAX_OPS || this.points + points.length > MAX_POINTS) {
      return fail('The page is full. Clear it to keep drawing.');
    }
    this.points += points.length;
    return this.add({ kind: 'line', points, color, size, stroke });
  }

  fill({ at, color, stroke }) {
    if (!validPoint(at) || !COLORS.includes(color) || !Number.isInteger(stroke)) return fail('Invalid fill.');
    if (this.ops.length >= MAX_OPS || this.fills >= MAX_FILLS) return fail('Too many fills. Clear the page.');
    this.fills += 1;
    return this.add({ kind: 'fill', at, color, stroke });
  }

  undo() {
    const last = this.ops.at(-1)?.stroke;
    if (last === undefined) return { ok: true };
    while (this.ops.length && this.ops.at(-1).stroke === last) {
      const op = this.ops.pop();
      if (op.kind === 'line') this.points -= op.points.length;
      else this.fills -= 1;
    }
    this.ctx.relay('draw', { kind: 'undo', stroke: last, turnId: this.turnId }, { except: this.drawerId });
    return { ok: true };
  }

  rate(id, like) {
    if (this.phase !== 'draw' || id === this.drawerId) return fail('You cannot rate this drawing.');
    if (this.ratings.has(id)) return fail('You already rated this drawing.');
    this.ratings.set(id, Boolean(like));
    this.ctx.relay('chat', { name: this.name(id), kind: like ? 'like' : 'dislike', from: id, turnId: this.turnId });
    this.ctx.update();
    return { ok: true };
  }

  guess(id, text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 70) return fail('Type 1 to 70 characters.');
    if (id === this.drawerId) return fail('The artist cannot chat.');
    const name = this.name(id);
    const message = { name, from: id, text: text.trim(), turnId: this.turnId };
    if (this.phase !== 'draw') { // chatting between drawings
      this.ctx.relay('chat', { ...message, kind: 'guess' });
      return { ok: true };
    }
    if (this.guessed.has(id)) {
      // People who already know the word can only talk among themselves.
      for (const to of [this.drawerId, ...this.guessed.keys()]) {
        this.ctx.relay('chat', { ...message, kind: 'insider' }, { to });
      }
      return { ok: true };
    }
    if (this.matches(text)) {
      const points = 100 + Math.round((200 * this.left()) / this.total);
      this.guessed.set(id, points);
      this.ctx.award(id, points);
      this.ctx.relay('chat', { name, kind: 'correct', turnId: this.turnId });
      if (this.everyoneGuessed()) this.reveal();
      else this.ctx.update();
      return { ok: true, correct: true };
    }
    // Anything that gives the word away stays private.
    if (this.givesAway(text)) return { ok: true, close: true };
    this.ctx.relay('chat', { ...message, kind: 'guess' });
    return { ok: true };
  }

  // Spacing, hyphens and capitals do not matter; a combination may be in either order.
  matches(text) {
    const said = squash(text);
    if (this.options.mode !== 'combination') return said === squash(this.word);
    const [a, b] = this.word.split(' + ').map(squash);
    return [a + b, b + a, `${a}and${b}`, `${b}and${a}`].includes(said);
  }

  givesAway(text) {
    const said = squash(text);
    const tokens = normalize(text).split(/[^\p{L}\p{N}]+/u);
    return this.word.split(' + ').map(squash).some((target) => nearly(said, target)
      // Short words only count as whole words: "elephant" does not give away "ant".
      || (target.length >= 5 ? said.includes(target) : tokens.some((t) => t === target || t === `${target}s`)));
  }

  view(id) {
    const artist = id === this.drawerId;
    const view = {
      ...this.common(),
      round: this.round,
      rounds: this.options.rounds,
      drawerId: this.drawerId,
      drawerName: this.name(this.drawerId),
      guessed: [...this.guessed.keys()],
      mode: this.options.mode,
      rated: this.ratings.has(id),
      likes: [...this.ratings.values()].filter(Boolean).length,
    };
    if (this.phase === 'choose' && artist) view.choices = this.choices;
    if (this.phase === 'draw') {
      view.mask = this.mask();
      if (artist || this.guessed.has(id)) view.word = this.word;
    }
    if (this.phase === 'reveal') Object.assign(view, { word: this.word, gains: this.gains });
    return view;
  }

  snapshot() {
    return { turnId: this.turnId, ops: this.ops };
  }
}

module.exports = {
  Doodle,
  meta: {
    id: 'doodle', title: 'Doodle Dash', tagline: 'Draw it, guess it, beat the clock', min: 2,
    options: [
      { key: 'rounds', label: 'Rounds', values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], default: 3 },
      { key: 'seconds', label: 'Draw time (seconds)', values: [30, 40, 50, 60, 70, 80, 90, 100, 120, 150, 180], default: 80 },
      { key: 'choices', label: 'Word choices', values: [1, 2, 3, 4, 5], default: 3 },
      { key: 'hints', label: 'Hint letters', values: [0, 1, 2, 3, 4, 5], default: 2 },
      { key: 'mode', label: 'Word mode', values: ['normal', 'hidden', 'combination'], default: 'normal' },
      { key: 'customWords', label: 'Your own words, separated by commas', type: 'words', default: [] },
      { key: 'customOnly', label: 'Use only your words (needs at least 10)', type: 'flag', default: false },
    ],
  },
};
