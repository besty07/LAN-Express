// Shared plumbing for every game: phases, one deadline per phase, stale-turn rejection.
// A game talks to its room only through ctx:
//   players()            -> [{ id, name, connected }]
//   award(id, points)
//   update()             resend every player's view
//   relay(event, data, { to, except })
//   random(n)            integer 0..n-1
//   scale                time multiplier (tests speed games up)

const fail = (error) => ({ ok: false, error });
const normalize = (text) => String(text).trim().replace(/\s+/g, ' ').toLowerCase();
const squash = (text) => normalize(text).replace(/[^\p{L}\p{N}]/gu, '');

class Game {
  constructor(ctx, options) {
    this.ctx = ctx;
    this.options = options;
    this.phase = 'idle';
    this.turnId = 0;
    this.total = 0;
    this.deadline = 0;
    this.timers = [];
  }

  // Moves to a new phase. onTimeout runs when the phase's time is up.
  enter(phase, ms = 0, onTimeout) {
    this.clearTimers();
    this.phase = phase;
    this.turnId += 1;
    this.total = Math.round(ms * this.ctx.scale);
    this.deadline = this.total ? Date.now() + this.total : 0;
    if (this.total && onTimeout) this.after(this.total, onTimeout);
  }

  after(ms, fn) {
    this.timers.push(setTimeout(fn, ms));
  }

  clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  left() {
    return this.deadline ? Math.max(0, this.deadline - Date.now()) : 0;
  }

  common() {
    // Remaining time rather than a timestamp: phone clocks are not trusted.
    return { phase: this.phase, turnId: this.turnId, msLeft: this.left(), totalMs: this.total };
  }

  connected() {
    return this.ctx.players().filter((p) => p.connected);
  }

  name(id) {
    return this.ctx.players().find((p) => p.id === id)?.name ?? 'Someone';
  }

  shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = this.ctx.random(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // Draws without repeats until the deck runs out. Decks belong to the room, so
  // "play again" carries on instead of showing the same cards.
  deal(all, key) {
    if (!this.ctx.decks.get(key)?.length) this.ctx.decks.set(key, this.shuffle(all));
    return this.ctx.decks.get(key).pop();
  }

  finish() {
    this.enter('over');
    this.ctx.update();
  }

  presence() {}

  snapshot() {
    return null;
  }

  destroy() {
    this.clearTimers();
  }
}

module.exports = { Game, fail, normalize, squash };
