// Quiz Express screen: a game-show stage with four answer buttons.
window.LX.games.quiz = (root) => {
  const { el, act, sound } = window.LX;
  let turnId = null;
  let question_id = '';
  let buttons = [];

  const number = el('span');
  const category = el('span', { class: 'qz-cat' });
  const seconds = el('span', { class: 'qz-seconds' });
  const fuse = el('i');
  const question = el('p', { class: 'qz-question' });
  const grid = el('div', { class: 'qz-answers' });
  const verdict = el('p', { class: 'qz-verdict', 'aria-live': 'polite' });
  const audience = el('div', { class: 'qz-audience' });

  root.append(el('div', { class: 'qz' },
    el('div', { class: 'qz-top' }, number, category, seconds),
    el('div', { class: 'qz-fuse' }, fuse),
    question, grid, verdict, audience));

  return {
    update(view, room) {
      const fresh = view.turnId !== turnId;
      turnId = view.turnId;
      const reveal = view.phase === 'reveal';
      number.textContent = `Question ${view.number} of ${view.count}`;
      category.textContent = view.category;
      question.textContent = view.question;
      if (fresh && !reveal) sound('turn');

      // The four buttons are built once per question and then only restyled, so a
      // tap is never lost because someone else answered at the same moment.
      const key = `${view.number}:${view.question}`;
      if (key !== question_id) {
        question_id = key;
        buttons = view.answers.map((text, choice) => el('button', {
          type: 'button',
          onclick: (event) => {
            event.currentTarget.classList.add('mine');
            act('answer', { choice });
          },
        }, el('b', {}, 'ABCD'[choice]), el('span', {}, text), el('em', {})));
        grid.replaceChildren(...buttons);
      }
      buttons.forEach((button, choice) => {
        button.className = ['qz-answer',
          view.myChoice === choice && 'mine',
          reveal && view.right === choice && 'right',
          reveal && view.right !== choice && 'wrong'].filter(Boolean).join(' ');
        button.disabled = reveal || view.myChoice !== null;
        button.lastChild.textContent = reveal ? String(view.counts[choice]) : '';
      });

      verdict.className = 'qz-verdict';
      if (reveal) {
        const points = view.gains[room.me];
        const right = view.myChoice === view.right;
        verdict.classList.add(right ? 'good' : 'bad');
        verdict.textContent = right ? `Correct! +${points}${view.streak > 1 ? `, ${view.streak} in a row` : ''}`
          : view.myChoice === null ? 'No answer this time.' : 'Not this one.';
        if (fresh) sound(right ? 'good' : 'bad');
      } else {
        verdict.textContent = view.myChoice === null ? 'Faster right answers score more.' : 'Locked in. Waiting for the others.';
      }

      audience.replaceChildren(...room.players.map((p) => el('span', {
        class: reveal ? (view.gains[p.id] ? 'lit' : '') : view.answered.includes(p.id) ? 'lit' : '',
      }, el('i', {}, p.avatar), el('small', {}, reveal && view.gains[p.id] ? `+${view.gains[p.id]}` : p.name))));
    },
    tick(left, total, s) {
      seconds.textContent = total ? `${s}s` : '';
      fuse.style.width = total ? `${(left / total) * 100}%` : '0%';
    },
  };
};
