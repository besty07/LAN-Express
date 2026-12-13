// Quiz Express: everyone answers the same question; faster right answers score more.
const { Game, fail } = require('./base');
const questions = require('../data/quiz.json'); // [category, question, right, wrong, wrong, wrong]

class Quiz extends Game {
  start() {
    this.number = 0;
    this.streak = new Map();
    this.next();
  }

  next() {
    if (this.number >= this.options.count) return this.finish();
    this.number += 1;
    const [category, text, right, ...wrong] = this.deal(questions, 'quiz');
    const answers = this.shuffle([right, ...wrong]);
    this.question = { category, text, answers, right: answers.indexOf(right) };
    this.picks = new Map(); // id -> { choice, left }
    this.gains = null;
    this.enter('question', 20000, () => this.reveal());
    this.ctx.update();
  }

  reveal() {
    if (this.phase !== 'question') return;
    this.gains = {};
    for (const { id } of this.ctx.players()) {
      const pick = this.picks.get(id);
      const right = pick?.choice === this.question.right;
      const streak = right ? (this.streak.get(id) ?? 0) + 1 : 0;
      this.streak.set(id, streak);
      if (!right) continue;
      const points = 500 + Math.round((500 * pick.left) / this.total) + Math.min(500, 100 * (streak - 1));
      this.gains[id] = points;
      this.ctx.award(id, points);
    }
    this.enter('reveal', 6000, () => this.next());
    this.ctx.update();
  }

  allIn() {
    return this.picks.size > 0 && this.connected().every((p) => this.picks.has(p.id));
  }

  presence() {
    if (this.phase === 'question' && this.allIn()) this.reveal();
  }

  action(id, type, { turnId, choice }) {
    if (type !== 'answer') return fail('Unknown action.');
    if (turnId !== this.turnId || this.phase !== 'question') return fail('Too late.');
    if (![0, 1, 2, 3].includes(choice)) return fail('Pick one of the four answers.');
    if (this.picks.has(id)) return fail('Your answer is locked.');
    this.picks.set(id, { choice, left: this.left() });
    if (this.allIn()) this.reveal();
    else this.ctx.update();
    return { ok: true };
  }

  view(id) {
    const view = {
      ...this.common(),
      number: this.number,
      count: this.options.count,
      category: this.question?.category,
      question: this.question?.text,
      answers: this.question?.answers,
      myChoice: this.picks?.get(id)?.choice ?? null,
      answered: [...(this.picks?.keys() ?? [])],
    };
    if (this.phase === 'reveal') {
      const counts = [0, 0, 0, 0];
      for (const { choice } of this.picks.values()) counts[choice] += 1;
      Object.assign(view, { right: this.question.right, counts, gains: this.gains, streak: this.streak.get(id) ?? 0 });
    }
    return view;
  }
}

module.exports = {
  Quiz,
  meta: {
    id: 'quiz', title: 'Quiz Express', tagline: 'Four answers, one buzzer, fastest wins', min: 2,
    options: [{ key: 'count', label: 'Questions', values: [5, 10, 15], default: 10 }],
  },
};
