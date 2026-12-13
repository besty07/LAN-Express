// Odd One Out screen: a case file with a secret card you hold to read.
window.LX.games.spy = (root) => {
  const { el, fill, armed, toast, act, sound } = window.LX;
  let turnId = null;
  let roundSeen = null;
  const crossed = new Set();

  const round = el('span');
  const timer = el('span', { class: 'sp-timer' });
  const cardFace = el('div', { class: 'sp-face' });
  const card = el('button', { type: 'button', class: 'sp-card' },
    el('div', { class: 'sp-cover' }, el('span', { class: 'sp-stamp' }, 'Secret'), el('span', {}, 'Press and hold to read your card')),
    cardFace);
  const hide = () => card.classList.remove('open');
  card.addEventListener('pointerdown', () => card.classList.add('open'));
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) card.addEventListener(type, hide);
  card.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') card.classList.add('open'); });
  card.addEventListener('keyup', hide);
  card.addEventListener('contextmenu', (e) => e.preventDefault());

  // Three fixed parts: rebuilding one never disturbs the others.
  const info = el('div', { class: 'sp-part' });
  const guess = el('div', { class: 'sp-guess', hidden: true });
  const lineup = el('div', { class: 'sp-lineup', hidden: true });
  const body = el('div', { class: 'sp-body' }, info, lineup, guess);
  const places = el('div', { class: 'sp-places' });
  let select = null;
  let suspects = new Map(); // id -> button
  let lineupKey = '';
  let placesKey = '';

  root.append(el('div', { class: 'sp' },
    el('div', { class: 'sp-tab' }, round, timer),
    el('div', { class: 'sp-folder' }, card, body,
      el('h2', {}, 'Possible places'),
      el('p', { class: 'sp-hint' }, 'Tap to cross one out. Only you see your marks.'),
      places)));

  function renderPlaces(view) {
    places.replaceChildren(...view.places.map((name) => el('button', {
      type: 'button',
      class: `sp-place${crossed.has(name) ? ' crossed' : ''}`,
      onclick: (event) => {
        if (crossed.has(name)) crossed.delete(name);
        else crossed.add(name);
        event.currentTarget.classList.toggle('crossed', crossed.has(name));
      },
    }, name)));
  }

  // Built once, so an open picker is not closed when other players do things.
  function buildGuess(view) {
    select = el('select', { 'aria-label': 'Place to guess' },
      el('option', { value: '' }, 'Choose the place'),
      view.places.map((p) => el('option', { value: p }, p)));
    const send = () => {
      if (select.value) act('guess', { place: select.value });
      else toast('Pick a place first.');
    };
    guess.replaceChildren(select, armed(el('button', { type: 'button', class: 'sp-red' }, 'Spy only: name the place'), send));
  }

  function renderLineup(view, room) {
    const list = room.players.filter((p) => view.crew.includes(p.id) && p.id !== room.me);
    const key = `${view.turnId}:${list.map((p) => p.id).join()}`;
    if (key !== lineupKey) {
      lineupKey = key;
      suspects = new Map(list.map((p) => [p.id, el('button', { type: 'button', onclick: () => act('vote', { target: p.id }) },
        el('i', {}, p.avatar), el('span', {}, p.name), el('small', {}))]));
      lineup.replaceChildren(...suspects.values());
    }
    for (const [id, button] of suspects) {
      button.className = `sp-suspect${view.myVote === id ? ' picked' : ''}`;
      button.lastChild.textContent = view.done.includes(id) ? 'voted' : '';
    }
  }

  const callVote = el('button', { type: 'button', class: 'sp-red', onclick: () => act('callvote') });

  return {
    update(view, room) {
      const fresh = view.turnId !== turnId;
      turnId = view.turnId;
      if (roundSeen !== view.round) {
        roundSeen = view.round;
        crossed.clear();
        placesKey = '';
      }
      round.textContent = `Case ${view.round} of ${view.rounds}`;
      if (fresh) sound('turn');
      if (!select) buildGuess(view);
      else if (fresh) select.value = '';
      if (placesKey !== String(view.round)) {
        placesKey = String(view.round);
        renderPlaces(view);
      }

      card.hidden = !view.playing;
      if (view.card?.spy) {
        cardFace.replaceChildren(el('strong', {}, 'You are the spy'),
          el('span', {}, 'Blend in. Work out where everyone else is.'));
      } else if (view.card) {
        cardFace.replaceChildren(el('small', {}, 'You are at the'), el('strong', {}, view.card.place),
          el('span', {}, `Your part: ${view.card.role}`));
      }

      const talking = view.playing && view.phase === 'talk';
      const accused = view.playing && view.phase === 'guess' && view.accused === room.me;
      guess.hidden = !(talking || accused);
      lineup.hidden = !(view.playing && view.phase === 'vote');

      // The result is for everyone, including people who joined mid-case.
      if (view.phase === 'reveal') {
        const won = view.outcome.winner;
        fill(info,
          el('p', { class: `sp-verdict ${won}` }, won === 'crew' ? 'Spy caught' : won === 'spy' ? 'Spy wins' : 'Case dropped'),
          el('p', {}, view.outcome.reason),
          el('p', {}, `The place was the ${view.place}. ${view.spies.length > 1 ? 'Spies' : 'The spy'}: ${view.spies.join(' and ')}.`),
          view.gains[room.me] ? el('p', {}, `You earned ${view.gains[room.me]} points.`) : null);
      } else if (!view.playing) {
        fill(info, el('p', {}, 'You joined mid-case. You will get a card next round.'));
      } else if (view.phase === 'talk') {
        callVote.disabled = view.iWantVote;
        callVote.textContent = `${view.iWantVote ? 'Waiting for others' : 'Call the vote'} (${view.wantVote}/${view.votesNeeded})`;
        if (fresh) {
          fill(info, el('p', {}, `${view.starter} asks the first question. Take turns quizzing each other out loud. `
            + `${view.spyCount > 1 ? 'There are two spies.' : 'There is one spy.'}`), callVote);
        }
      } else if (view.phase === 'vote') {
        fill(info, el('p', {}, 'Who is the spy?'));
        renderLineup(view, room);
      } else {
        const name = room.players.find((p) => p.id === view.accused)?.name;
        fill(info, el('p', {}, accused ? 'You were caught. Name the place to win anyway.'
          : `${name} was a spy, and now gets one guess at the place.`));
      }
    },
    tick(left, total, s) {
      timer.textContent = total ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
    },
  };
};
