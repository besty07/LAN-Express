// Tall Tales screen: stories told round a campfire.
window.LX.games.tales = (root) => {
  const { el, act, sound } = window.LX;
  let turnId = null;
  let cards = [];

  const round = el('span');
  const seconds = el('span');
  const prompt = el('p', { class: 'tt-prompt' });
  const body = el('div', { class: 'tt-body' });
  const circle = el('div', { class: 'tt-circle' });
  const input = el('input', { maxlength: 60, autocomplete: 'off', placeholder: 'Make something up' });
  const sent = el('p', { class: 'tt-note' });
  const form = el('form', { class: 'tt-form' }, input, el('button', {}, 'Tell this tale'));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await act('lie', { text: input.value });
    if (result.ok) sound('good');
  });

  root.append(el('div', { class: 'tt' },
    el('div', { class: 'tt-top' }, round, el('span', { class: 'tt-fire' }, '🔥'), seconds),
    el('div', { class: 'tt-scroll' }, prompt),
    body, circle));

  return {
    update(view, room) {
      const fresh = view.turnId !== turnId;
      turnId = view.turnId;
      round.textContent = `Tale ${view.round} of ${view.rounds}`;
      prompt.textContent = view.prompt;
      if (fresh) sound('turn');

      if (view.phase === 'write') {
        // The form is only mounted once per tale so typing is never wiped.
        if (fresh) {
          input.value = '';
          body.replaceChildren(el('p', { class: 'tt-note' }, 'Fill the blank with a lie your friends will believe.'), form, sent);
        }
        sent.textContent = view.myLie ? `You told: “${view.myLie}”. You can still change it.` : '';
      } else if (view.phase === 'vote') {
        // Built once per vote, then only restyled, so taps are not lost.
        if (fresh) {
          cards = view.choices.map((c) => el('button', {
            type: 'button', disabled: c.mine, onclick: () => act('vote', { key: c.key }),
          }, c.text, c.mine ? el('small', {}, 'your tale') : null));
          body.replaceChildren(el('p', { class: 'tt-note' }), ...cards);
        }
        body.firstChild.textContent = view.myVote === null ? 'Which one is true?' : 'Your vote is in. You can change it.';
        cards.forEach((card, i) => { card.className = `tt-card${view.myVote === view.choices[i].key ? ' picked' : ''}`; });
      } else {
        const ordered = [...view.choices].sort((a, b) => Number(a.truth) - Number(b.truth));
        body.replaceChildren(
          el('p', { class: 'tt-note' }, view.gains[room.me] ? `You earned ${view.gains[room.me]} points.` : 'No points for you this tale.'),
          ...ordered.map((c) => el('div', { class: `tt-card result${c.truth ? ' truth' : ''}` },
            el('strong', {}, c.text),
            el('small', {}, c.truth ? 'The true answer' : c.authors.length ? `Made up by ${c.authors.join(' and ')}` : 'A house lie'),
            c.voters.length ? el('small', {}, `Believed by ${c.voters.join(', ')}`) : null)));
      }

      const done = view.done ?? [];
      circle.replaceChildren(...room.players.map((p) => el('span', { class: done.includes(p.id) ? 'done' : '' },
        el('i', {}, p.avatar), el('small', {}, p.name), el('b', {}, String(p.score)))));
    },
    tick(left, total, s) {
      seconds.textContent = total ? `${s}s` : '';
    },
  };
};
