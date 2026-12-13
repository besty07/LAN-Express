// Tall Tales: finish a strange-but-true fact with a believable lie, then spot the truth.
const { Game, fail, squash } = require('./base');
const facts = require('../data/tales.json'); // { q, a, decoys: [..] }

class Tales extends Game {
  start() {
    this.round = 0;
    this.next();
  }

  next() {
    if (this.round >= this.options.rounds) return this.finish();
    this.round += 1;
    this.fact = this.deal(facts, 'tales');
    this.lies = new Map(); // id -> text
    this.votes = new Map(); // id -> option key
    this.choices = [];
    this.gains = null;
    this.enter('write', 60000, () => this.startVote());
    this.ctx.update();
  }

  startVote() {
    if (this.phase !== 'write') return;
    const byText = new Map();
    byText.set(squash(this.fact.a), { text: this.fact.a, truth: true, authors: [] });
    for (const [id, text] of this.lies) {
      const key = squash(text);
      if (!byText.has(key)) byText.set(key, { text, truth: false, authors: [] });
      // Someone who typed the truth gets no credit, and no hint that they did.
      if (!byText.get(key).truth) byText.get(key).authors.push(id);
    }
    // House lies keep the vote interesting when few people wrote one.
    for (const decoy of this.fact.decoys) {
      if (byText.size >= 4) break;
      if (!byText.has(squash(decoy))) byText.set(squash(decoy), { text: decoy, truth: false, authors: [] });
    }
    this.choices = this.shuffle([...byText.values()]).map((c, key) => ({ ...c, key }));
    this.enter('vote', 40000, () => this.reveal());
    this.ctx.update();
  }

  reveal() {
    if (this.phase !== 'vote') return;
    this.gains = {};
    const give = (id, points) => {
      this.gains[id] = (this.gains[id] ?? 0) + points;
      this.ctx.award(id, points);
    };
    for (const [voter, key] of this.votes) {
      const choice = this.choices[key];
      if (choice.truth) give(voter, 1000);
      else for (const author of choice.authors) give(author, 500);
    }
    this.enter('reveal', 12000, () => this.next());
    this.ctx.update();
  }

  done(map) {
    return map.size > 0 && this.connected().every((p) => map.has(p.id));
  }

  presence() {
    if (this.phase === 'write' && this.done(this.lies)) this.startVote();
    else if (this.phase === 'vote' && this.done(this.votes)) this.reveal();
  }

  action(id, type, { turnId, text, key }) {
    if (turnId !== this.turnId) return fail('Too late.');
    if (type === 'lie' && this.phase === 'write') {
      if (typeof text !== 'string' || !text.trim() || text.length > 60) return fail('Write 1 to 60 characters.');
      this.lies.set(id, text.trim());
      if (this.done(this.lies)) this.startVote();
      else this.ctx.update();
      return { ok: true };
    }
    if (type === 'vote' && this.phase === 'vote') {
      const choice = this.choices[key];
      if (!Number.isInteger(key) || !choice) return fail('Pick one of the answers.');
      if (choice.authors.includes(id)) return fail('You cannot vote for your own tale.');
      this.votes.set(id, key);
      if (this.done(this.votes)) this.reveal();
      else this.ctx.update();
      return { ok: true };
    }
    return fail('Not right now.');
  }

  view(id) {
    const view = { ...this.common(), round: this.round, rounds: this.options.rounds, prompt: this.fact?.q };
    if (this.phase === 'write') Object.assign(view, { myLie: this.lies.get(id) ?? null, done: [...this.lies.keys()] });
    if (this.phase === 'vote') {
      view.choices = this.choices.map((c) => ({ key: c.key, text: c.text, mine: c.authors.includes(id) }));
      Object.assign(view, { myVote: this.votes.get(id) ?? null, done: [...this.votes.keys()] });
    }
    if (this.phase === 'reveal') {
      view.gains = this.gains;
      view.choices = this.choices.map((c) => ({
        text: c.text,
        truth: c.truth,
        authors: c.authors.map((a) => this.name(a)),
        voters: [...this.votes].filter(([, k]) => k === c.key).map(([v]) => this.name(v)),
      }));
    }
    return view;
  }
}

module.exports = {
  Tales,
  meta: {
    id: 'tales', title: 'Tall Tales', tagline: 'Lie convincingly, then sniff out the truth', min: 3,
    options: [{ key: 'rounds', label: 'Rounds', values: [3, 5, 8], default: 5 }],
  },
};
