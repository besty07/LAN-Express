// Odd One Out: everyone learns the secret place except the spy. Talk, then vote.
const { Game, fail } = require('./base');
const places = require('../data/places.json'); // { name, roles: [..] }

class Spy extends Game {
  start() {
    this.round = 0;
    this.next();
  }

  next() {
    if (this.round >= this.options.rounds) return this.finish();
    // Locked phones still get a card: it is waiting when they wake up.
    const present = this.ctx.players().map((p) => p.id);
    if (present.length < 3) return this.finish();
    this.round += 1;
    this.place = this.deal(places, 'spy');
    this.crew = new Set(present);
    this.spies = new Set(this.shuffle(present).slice(0, present.length >= 10 ? 2 : 1));
    const roles = this.shuffle(this.place.roles);
    this.roles = new Map(present.filter((id) => !this.spies.has(id)).map((id, i) => [id, roles[i % roles.length]]));
    this.starter = present[this.ctx.random(present.length)];
    this.wantVote = new Set();
    this.votes = new Map(); // voter -> target
    this.accused = null;
    this.outcome = null;
    this.gains = null;
    this.enter('talk', this.options.minutes * 60000, () => this.startVote());
    this.ctx.update();
  }

  startVote() {
    if (this.phase !== 'talk') return;
    this.enter('vote', 60000, () => this.tally());
    this.ctx.update();
  }

  voters() {
    return this.connected().filter((p) => this.crew.has(p.id));
  }

  tally() {
    if (this.phase !== 'vote') return;
    const counts = new Map();
    for (const target of this.votes.values()) counts.set(target, (counts.get(target) ?? 0) + 1);
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    const clear = ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]);
    this.accused = clear ? ranked[0][0] : null;
    if (!this.spies.has(this.accused)) {
      return this.end('spy', clear ? `${this.name(this.accused)} was innocent.` : 'No majority. The spy slipped away.');
    }
    // A caught spy can still steal the win by naming the place.
    this.enter('guess', 30000, () => this.end('crew', `${this.name(this.accused)} could not name the place.`));
    this.ctx.update();
  }

  end(winner, reason) {
    this.gains = {};
    const give = (id, points) => {
      this.gains[id] = (this.gains[id] ?? 0) + points;
      this.ctx.award(id, points);
    };
    if (winner === 'spy') {
      for (const id of this.spies) give(id, 300);
    } else if (winner === 'crew') {
      for (const id of this.crew) if (!this.spies.has(id)) give(id, 100);
      for (const [voter, target] of this.votes) {
        if (!this.spies.has(voter) && this.spies.has(target)) give(voter, 50);
      }
    }
    this.outcome = { winner, reason };
    this.enter('reveal', 15000, () => this.next());
    this.ctx.update();
  }

  presence(id) {
    if (!['talk', 'vote', 'guess'].includes(this.phase)) return;
    const removed = !this.ctx.players().some((p) => p.id === id);
    if (removed && this.spies.has(id)) return this.end('none', 'A spy left the game.');
    if (removed) {
      this.crew.delete(id);
      this.wantVote.delete(id);
      this.votes.delete(id);
      for (const [voter, target] of this.votes) if (target === id) this.votes.delete(voter);
    }
    if (this.phase === 'vote') this.checkVotes();
  }

  checkVotes() {
    if (this.votes.size && this.voters().every((p) => this.votes.has(p.id))) this.tally();
  }

  action(id, type, { turnId, target, place }) {
    if (turnId !== this.turnId) return fail('Too late.');
    if (!this.crew.has(id)) return fail('You join from the next round.');
    if (type === 'callvote' && this.phase === 'talk') {
      this.wantVote.add(id);
      if (this.wantVote.size > this.voters().length / 2) this.startVote();
      else this.ctx.update();
      return { ok: true };
    }
    if (type === 'vote' && this.phase === 'vote') {
      if (target === id || !this.crew.has(target)) return fail('Pick another player.');
      this.votes.set(id, target);
      this.checkVotes();
      if (this.phase === 'vote') this.ctx.update();
      return { ok: true };
    }
    if (type === 'guess' && (this.phase === 'talk' || (this.phase === 'guess' && id === this.accused))) {
      if (!this.spies.has(id)) return fail('Only the spy can name the place.');
      if (!places.some((p) => p.name === place)) return fail('Pick a place from the list.');
      if (place === this.place.name) this.end('spy', `${this.name(id)} worked out the place.`);
      else this.end('crew', `${this.name(id)} guessed ${place}. Wrong place.`);
      return { ok: true };
    }
    return fail('Not right now.');
  }

  view(id) {
    const playing = this.crew?.has(id) ?? false;
    const spy = this.spies?.has(id) ?? false;
    const view = {
      ...this.common(),
      round: this.round,
      rounds: this.options.rounds,
      playing,
      spyCount: this.spies?.size ?? 1,
      crew: [...(this.crew ?? [])],
      places: places.map((p) => p.name),
      starter: this.name(this.starter),
      accused: this.accused,
    };
    if (playing) view.card = spy ? { spy: true } : { spy: false, place: this.place.name, role: this.roles.get(id) };
    if (this.phase === 'talk') {
      Object.assign(view, {
        wantVote: this.wantVote.size,
        votesNeeded: Math.floor(this.voters().length / 2) + 1,
        iWantVote: this.wantVote.has(id),
      });
    }
    if (this.phase === 'vote') Object.assign(view, { myVote: this.votes.get(id) ?? null, done: [...this.votes.keys()] });
    if (this.phase === 'reveal') {
      Object.assign(view, {
        place: this.place.name,
        spies: [...this.spies].map((s) => this.name(s)),
        outcome: this.outcome,
        gains: this.gains,
      });
    }
    return view;
  }
}

module.exports = {
  Spy,
  meta: {
    id: 'spy', title: 'Odd One Out', tagline: 'Someone at this table is bluffing about where you are', min: 3,
    options: [
      { key: 'rounds', label: 'Rounds', values: [1, 3, 5], default: 3 },
      { key: 'minutes', label: 'Talk time (minutes)', values: [3, 5, 8], default: 5 },
    ],
  },
};
