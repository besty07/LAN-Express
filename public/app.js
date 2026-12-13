/* global io */
// Shell: home, lobby, invite, player management, results. Each game's screen lives in games/*.js.
window.LX = { games: {} };

(() => {
  const $ = (id) => document.getElementById(id);
  const SEAT = 'lanexpress.seat';
  const storedSeat = () => {
    try { return JSON.parse(sessionStorage.getItem(SEAT)); } catch { return null; }
  };
  // Sent with every (re)connection, so queued taps arrive already seated.
  const socket = io({ auth: (send) => send({ seat: storedSeat() }) });
  const savedKey = (code) => `${SEAT}.${code}`; // survives a closed tab
  const ICONS = { doodle: '🖍️', quiz: '🎤', tales: '🔥', spy: '🕵️' };

  let catalog = [];
  let avatars = [];
  let avatar = localStorage.getItem('lanexpress.avatar');
  let room = null;
  let screen = 'home';
  let ui = null; // the mounted game screen
  let mounted = null;
  let deadline = 0;
  let lastPhase = null;
  let sheetKind = null;
  const muted_players = new Set();
  let customText = localStorage.getItem('lanexpress.words') ?? '';

  // ---------- helpers ----------
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === false) continue;
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }

  // Like replaceChildren, but leaves out optional parts instead of printing "null".
  const fill = (node, ...children) =>
    node.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));

  let toastTimer;
  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2600);
  }

  // First tap arms the button, second tap does it. No browser pop-ups.
  function armed(button, action) {
    const label = button.textContent;
    let timer;
    button.addEventListener('click', () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        button.textContent = label;
        action();
        return;
      }
      button.textContent = 'Sure?';
      timer = setTimeout(() => {
        timer = null;
        button.textContent = label;
      }, 3000);
    });
    return button;
  }

  function request(event, payload) {
    return new Promise((resolve) => {
      socket.timeout(5000).emit(event, payload, (timeout, response) => {
        const result = timeout ? { ok: false, error: 'No answer from the server. Check the Wi-Fi.' } : response;
        if (!result.ok && result.error) toast(result.error);
        resolve(result);
      });
    });
  }

  // ---------- sound (made on the phone, no files) ----------
  let audio;
  let muted = localStorage.getItem('lanexpress.mute') === '1';
  // iOS only lets sound start from a finished tap, and pauses it after a screen lock.
  function unlockAudio() {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state !== 'running') audio.resume();
  }
  for (const type of ['pointerup', 'touchend', 'click', 'keydown']) document.addEventListener(type, unlockAudio);
  const TUNES = {
    join: [[520, 0], [780, .08]],
    turn: [[440, 0], [660, .1], [880, .2]],
    good: [[660, 0], [990, .09]],
    bad: [[220, 0], [170, .12]],
    tick: [[900, 0]],
    win: [[523, 0], [659, .12], [784, .24], [1047, .38]],
  };
  function sound(name) {
    if (muted || !audio) return;
    for (const [freq, at] of TUNES[name]) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      const t = audio.currentTime + at;
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(.12, t);
      gain.gain.exponentialRampToValueAtTime(.001, t + (name === 'tick' ? .05 : .2));
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + .25);
    }
  }
  const paintMute = () => { $('mute').textContent = muted ? '🔇' : '🔊'; };
  $('mute').addEventListener('click', () => {
    muted = !muted;
    localStorage.setItem('lanexpress.mute', muted ? '1' : '0');
    paintMute();
  });
  paintMute();

  function confetti() {
    const colors = ['#ffc93c', '#c8322b', '#2f80ed', '#3fae4e', '#ec6fa9'];
    for (let i = 0; i < 70; i++) {
      const bit = el('i');
      bit.style.left = `${Math.random() * 100}%`;
      bit.style.background = colors[i % colors.length];
      bit.style.animationDelay = `${Math.random() * .8}s`;
      bit.style.setProperty('--drift', `${Math.random() * 160 - 80}px`);
      $('confetti').append(bit);
    }
    setTimeout(() => $('confetti').replaceChildren(), 4200);
  }

  const player = (id) => room?.players.find((p) => p.id === id);
  const isHost = () => room?.hostId === room?.me;
  const act = (type, data = {}) => request('game:action', { type, turnId: room?.game?.turnId, ...data });
  Object.assign(window.LX, { el, fill, armed, toast, sound, confetti, act, player, me: () => room?.me });

  // ---------- home ----------
  function renderAvatars() {
    if (!avatars.includes(avatar)) avatar = avatars[Math.floor(Math.random() * avatars.length)];
    $('avatars').replaceChildren(...avatars.map((face) => el('button', {
      type: 'button',
      'aria-pressed': String(face === avatar),
      'aria-label': `Face ${face}`,
      onclick: () => {
        avatar = face;
        localStorage.setItem('lanexpress.avatar', face);
        renderAvatars();
      },
    }, face)));
  }

  function poster(game, props) {
    return el('button', { type: 'button', class: `poster poster-${game.id}`, ...props },
      el('span', { class: 'emoji' }, ICONS[game.id]),
      el('strong', {}, game.title),
      el('span', {}, `${game.tagline}. ${game.min} to 15 players.`));
  }

  function nickname() {
    const name = $('name').value.trim();
    if (!name) {
      toast('Type your name first.');
      $('name').focus();
      $('name').scrollIntoView({ block: 'center' });
    }
    localStorage.setItem('lanexpress.name', name);
    return name;
  }

  function seated(response) {
    if (!response.ok) return;
    const seat = { code: response.code, token: response.token };
    sessionStorage.setItem(SEAT, JSON.stringify(seat));
    localStorage.setItem(savedKey(seat.code), JSON.stringify({ ...seat, name: $('name').value.trim() }));
    history.replaceState(null, '', '/');
    sound('join');
  }

  const join = async (code) => {
    const name = nickname();
    if (!name) return;
    // Same phone, same name, same room: take the old seat and score back.
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(savedKey(code))); } catch { /* none */ }
    if (saved?.name === name) {
      const back = await new Promise((resolve) => {
        socket.timeout(5000).emit('room:resume', saved, (timeout, r) => resolve(timeout ? null : r));
      });
      if (back?.ok) return seated(back);
    }
    seated(await request('room:join', { name, code, avatar }));
  };

  async function refreshRooms() {
    if (screen !== 'home' || !socket.connected) return;
    const response = await new Promise((resolve) => {
      socket.timeout(4000).emit('rooms:list', {}, (timeout, r) => resolve(timeout ? null : r));
    });
    if (!response?.ok) return;
    $('openRooms').hidden = !response.rooms.length;
    $('roomList').replaceChildren(...response.rooms.map((r) => el('li', {},
      el('button', { type: 'button', onclick: () => join(r.code) },
        el('span', {}, ICONS[r.gameId]),
        el('span', { class: 'grow' }, `${r.host}'s room`,
          el('small', {}, `${r.game}, ${r.players} of ${r.max}${r.playing ? ', playing now' : ''}`)),
        el('span', {}, 'Join')))));
  }
  setInterval(refreshRooms, 3000);

  // ---------- lobby ----------
  function renderLobby() {
    const game = catalog.find((g) => g.id === room.gameId);
    const host = isHost();
    $('roomCode').textContent = room.code;
    $('seatTitle').textContent = `Passengers: ${room.players.length} of ${room.maxPlayers}`;

    const seats = [];
    const highest = Math.max(room.maxPlayers, ...room.players.map((p) => p.seat));
    for (let n = 1; n <= highest; n++) {
      if ((n - 1) % 5 === 2) seats.push(el('div', { class: 'aisle' }));
      const p = room.players.find((x) => x.seat === n);
      if (!p) {
        seats.push(el('button', { class: 'seat empty', type: 'button', onclick: openInvite, 'aria-label': `Seat ${n} is free. Add people` }, String(n)));
        continue;
      }
      const classes = ['seat', p.id === room.hostId && 'host', !p.connected && 'away', p.id === room.me && 'me'];
      seats.push(el('button', { class: classes.filter(Boolean).join(' '), type: 'button', onclick: openPlayers },
        el('span', { class: 'emoji' }, p.avatar),
        el('span', { class: 'who' }, p.name),
        p.id === room.hostId ? el('span', {}, 'Host') : null));
    }
    $('coach').replaceChildren(...seats);

    $('picker').replaceChildren(...catalog.map((g) => poster(g, {
      'aria-pressed': String(g.id === room.gameId),
      disabled: !host,
      onclick: () => request('room:setup', { game: g.id }),
    })));

    renderOptions(game, host);
    // Words remembered from last time are shown in the box, so send them too.
    if (host && room.gameId === 'doodle' && customText && sentWords !== room.code && !room.options.customWords) {
      sentWords = room.code;
      request('room:setup', { options: { customWords: customText } });
    }

    $('hostControls').hidden = !host;
    $('listed').checked = room.listed;
    $('locked').checked = room.locked;
    const need = game.min - room.players.filter((p) => p.connected).length;
    $('start').disabled = need > 0;
    $('start').textContent = `Start ${game.title}`;
    $('lobbyHint').textContent = need > 0 ? `${game.title} needs ${need} more player${need > 1 ? 's' : ''}.`
      : host ? '' : `${player(room.hostId)?.name} will start the game.`;
  }

  let optionsKey = '';
  let sentWords = null;
  function renderOptions(game, host) {
    // Rebuilding would wipe the word box while the host is typing in it.
    const key = JSON.stringify([game.id, host, room.options, room.limit]);
    if (key === optionsKey) return;
    optionsKey = key;
    // If the server refuses a change, put the control back to what is really set.
    const change = async (payload) => {
      const result = await request('room:setup', payload);
      if (!result.ok) {
        optionsKey = '';
        renderLobby();
      }
    };
    const set = (option, value) => change({ options: { [option]: value } });
    const select = (label, values, current, apply) => el('label', {}, label,
      el('select', { disabled: !host, onchange: (e) => apply(values.find((v) => String(v) === e.target.value)) },
        values.map((v) => el('option', { value: v, selected: v === current }, String(v)))));
    const limits = Array.from({ length: room.maxPlayers - 1 }, (_, i) => i + 2);
    fill($('options'),
      select('Player limit', limits, room.limit, (v) => change({ limit: v })),
      game.options.map((option) => {
        if (option.type === 'flag') {
          return el('label', { class: 'toggle' }, el('input', {
            type: 'checkbox', disabled: !host, checked: room.options[option.key],
            onchange: (e) => set(option.key, e.target.checked),
          }), option.label);
        }
        if (option.type === 'words') {
          const count = el('small', { class: 'muted' }, `${room.options[option.key] ?? 0} of your words added`);
          if (!host) return el('div', { class: 'words' }, count);
          const area = el('textarea', { rows: 3, maxlength: 6000, placeholder: 'chai wala, Ravi uncle, window seat' });
          area.value = customText;
          area.addEventListener('change', () => {
            customText = area.value;
            localStorage.setItem('lanexpress.words', customText);
            set(option.key, customText);
          });
          return el('label', { class: 'words' }, option.label, area, count);
        }
        return select(option.label, option.values, room.options[option.key], (v) => set(option.key, v));
      }));
  }

  // ---------- chat ----------
  function lobbyChat(message) {
    const text = message.kind === 'system' ? message.text : `${message.name}: ${message.text}`;
    $('lobbyLog').append(el('li', {}, text));
    while ($('lobbyLog').children.length > 40) $('lobbyLog').firstChild.remove();
    $('lobbyLog').scrollTop = $('lobbyLog').scrollHeight;
  }

  // ---------- sheets ----------
  function openSheet(kind, title, ...body) {
    sheetKind = kind;
    $('sheetTitle').textContent = title;
    fill($('sheetBody'), body);
    $('sheet').hidden = false;
  }
  function closeSheet() {
    sheetKind = null;
    $('sheet').hidden = true;
  }
  $('sheetClose').addEventListener('click', closeSheet);
  $('sheet').addEventListener('click', (event) => { if (event.target === $('sheet')) closeSheet(); });

  function copy(text) {
    // navigator.clipboard is unavailable on plain http.
    const area = el('textarea', { readonly: true });
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.top = '0';
    document.body.append(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    area.remove();
    toast(ok ? 'Link copied' : 'Could not copy. Show the QR code instead.');
  }

  async function openInvite() {
    const share = await request('room:share', {});
    if (!share.ok) return;
    const wifi = share.wifi
      ? [el('h2', {}, '1. Join the Wi-Fi'),
        el('img', { class: 'qr', src: share.wifi.qr, alt: 'Wi-Fi QR code' }),
        el('p', { class: 'center' }, `Network ${share.wifi.ssid}, password ${share.wifi.password}`),
        el('h2', {}, '2. Open the game')]
      : [el('p', { class: 'muted center' }, 'Friends join the same Wi-Fi first, then scan this with their camera.')];
    openSheet('invite', 'Add people', ...wifi,
      el('img', { class: 'qr', src: share.qr, alt: 'QR code that opens this room' }),
      el('p', { class: 'url' }, share.url),
      el('button', { class: 'accent wide', onclick: () => copy(share.url) }, 'Copy link'),
      el('p', { class: 'muted center' }, `Or type the room code ${room.code} on the home screen.`));
  }

  // The sheet keeps seat order and fixed button places, and is only rebuilt when
  // people change, so buttons never slide under a finger.
  let playersKey = '';
  function openPlayers() {
    const host = isHost();
    const key = JSON.stringify([host, room.hostId, room.locked, Boolean(room.game), [...muted_players],
      room.players.map((p) => [p.id, p.name])]);
    if (sheetKind === 'players' && key === playersKey) {
      for (const p of room.players) {
        const row = $('sheetBody').querySelector(`[data-player="${p.id}"]`);
        if (!row) continue;
        row.classList.toggle('away', !p.connected);
        const score = row.querySelector('.points');
        if (score) score.textContent = String(p.score);
        const promote = row.querySelector('.promote');
        if (promote) promote.disabled = !p.connected;
      }
      return;
    }
    playersKey = key;
    const button = (label, action, props = {}) => armed(el('button', { type: 'button', ...props }, label), action);
    const rows = [...room.players].sort((a, b) => a.seat - b.seat).map((p) => {
      const other = p.id !== room.me;
      return el('li', { 'data-player': p.id, class: p.connected ? undefined : 'away' },
        el('span', {}, p.avatar),
        el('span', { class: 'grow' }, `${p.name}${p.id === room.me ? ' (you)' : ''}${p.id === room.hostId ? ', host' : ''}`),
        room.game ? el('strong', { class: 'points' }, String(p.score)) : null,
        host && other ? button('Make host', () => request('room:host', { playerId: p.id }), { class: 'promote', disabled: !p.connected }) : null,
        host && other ? button('Kick', () => request('room:kick', { playerId: p.id })) : null,
        host && other ? button('Block', () => request('room:kick', { playerId: p.id, ban: true })) : null,
        !host && other && p.id !== room.hostId ? button('Vote out', () => request('room:votekick', { playerId: p.id })) : null,
        other ? el('button', { type: 'button', onclick: () => {
          if (!muted_players.delete(p.id)) muted_players.add(p.id);
          openPlayers();
        } }, muted_players.has(p.id) ? 'Unmute' : 'Mute') : null);
    });
    openSheet('players', 'Players',
      el('ul', { class: 'list' }, rows),
      el('button', { class: 'accent wide', onclick: openInvite }, 'Add people'),
      host && room.game ? el('button', { class: 'wide', onclick: () => { request('room:setup', { locked: !room.locked }); } },
        room.locked ? 'Let new people join' : 'Stop new people joining') : null,
      host && room.game ? button('End game for everyone', () => { closeSheet(); request('game:end', {}); }, { class: 'wide' }) : null,
      button('Leave room', leave, { class: 'wide' }));
  }

  async function leave() {
    closeSheet();
    await request('room:leave', {});
    forget();
  }

  // ---------- results ----------
  function renderOver() {
    const ranked = [...room.players].sort((a, b) => b.score - a.score);
    const step = (p, place) => p && el('div', { class: `step p${place}` },
      el('div', { class: 'emoji' }, p.avatar),
      el('div', { class: 'who' }, p.name),
      el('div', { class: 'block' }, String(p.score)));
    $('podium').replaceChildren(...[step(ranked[1], 2), step(ranked[0], 1), step(ranked[2], 3)].filter(Boolean));
    $('rest').replaceChildren(...ranked.slice(3).map((p, i) => el('li', {},
      el('span', {}, `${i + 4}.`), el('span', {}, p.avatar), el('span', { class: 'grow' }, p.name), el('strong', {}, String(p.score)))));
    $('overControls').hidden = !isHost();
    $('overHint').hidden = isHost();
  }

  // ---------- screens ----------
  function show(name) {
    if (screen !== name) window.scrollTo(0, 0);
    screen = name;
    for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== name;
    $('codeChip').hidden = $('menu').hidden = name === 'home';
  }

  function unmount() {
    ui?.destroy?.();
    ui = null;
    mounted = null;
    $('stage').replaceChildren();
  }

  function render() {
    if (!room) {
      unmount();
      closeSheet();
      document.body.dataset.theme = 'hub';
      show('home');
      refreshRooms();
      return;
    }
    $('codeChip').textContent = `Room ${room.code}`;
    const { game } = room;
    document.body.dataset.theme = game ? room.gameId : 'hub';
    if (!game) {
      unmount();
      show('lobby');
      renderLobby();
      lastPhase = null;
    } else if (game.phase === 'over') {
      show('over');
      renderOver();
      if (lastPhase !== 'over') {
        unmount();
        confetti();
        sound('win');
      }
      lastPhase = 'over';
    } else {
      show('stage');
      if (mounted !== room.gameId) {
        unmount();
        ui = window.LX.games[room.gameId]($('stage'));
        mounted = room.gameId;
      }
      deadline = performance.now() + game.msLeft;
      lastPhase = game.phase;
      ui.update(game, room);
      tick();
    }
    if (sheetKind === 'players') openPlayers();
  }

  let lastSecond = 0;
  function tick() {
    if (!ui || !room?.game) return;
    const left = Math.max(0, deadline - performance.now());
    const seconds = Math.ceil(left / 1000);
    ui.tick?.(left, room.game.totalMs, seconds);
    if (seconds !== lastSecond && seconds > 0 && seconds <= 5 && room.game.totalMs > 8000) sound('tick');
    lastSecond = seconds;
  }
  setInterval(tick, 200);

  // ---------- server events ----------
  // keep=true leaves the saved seat, so a phone can still come back to it.
  function forget(message, keep) {
    if (room && !keep) localStorage.removeItem(savedKey(room.code));
    $('lobbyLog').replaceChildren();
    sessionStorage.removeItem(SEAT);
    room = null;
    render();
    if (message) toast(message);
  }

  socket.on('hello', (hello) => {
    catalog = hello.games;
    avatars = hello.avatars;
    renderAvatars();
    $('posters').replaceChildren(...catalog.map((g) => poster(g, {
      onclick: async () => {
        const name = nickname();
        if (name) seated(await request('room:create', { name, avatar, game: g.id }));
      },
    })));
    // The server already seated us from the connection if our seat still exists.
    if (!hello.seated) forget(storedSeat() ? 'That seat has expired.' : undefined, true);
  });
  // A phone coming back from the background reconnects, or asks what it missed.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!socket.connected) socket.connect();
    else if (room) socket.emit('room:sync', {});
  });
  // How much of the screen is left above the on-screen keyboard.
  const viewport = window.visualViewport;
  const fit = () => document.documentElement.style.setProperty('--vvh', `${Math.round(viewport.height)}px`);
  if (viewport) {
    viewport.addEventListener('resize', fit);
    fit();
  }
  socket.on('state', (next) => {
    const ended = room?.game && room.game.phase !== 'over' && !next.game && next.hostId !== next.me;
    room = next;
    render();
    if (ended) toast('The host ended the game.');
  });
  socket.on('draw', (op) => ui?.draw?.(op));
  socket.on('draw:sync', (snapshot) => ui?.sync?.(snapshot));
  socket.on('chat', (message) => {
    if (muted_players.has(message.from)) return;
    if (ui?.chat) ui.chat(message);
    else if (ui && message.kind === 'system') toast(message.text);
    else lobbyChat(message);
  });
  socket.on('room:kicked', () => forget('The host removed you from the room.'));
  socket.on('room:replaced', () => forget('This seat was opened in another tab.', true));
  socket.on('disconnect', (reason) => {
    $('offline').hidden = false;
    if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 1000);
  });
  socket.on('connect', () => { $('offline').hidden = true; });

  // ---------- static controls ----------
  $('name').value = localStorage.getItem('lanexpress.name') ?? '';
  const invited = new URLSearchParams(location.search).get('room');
  if (/^\d{6}$/.test(invited ?? '')) {
    $('code').value = invited;
    setTimeout(() => toast('Type your name, then tap Board.'), 500);
  }
  $('join').addEventListener('submit', (event) => {
    event.preventDefault();
    join($('code').value.trim());
  });
  $('invite').addEventListener('click', openInvite);
  $('lobbyChat').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = $('lobbyText').value.trim();
    $('lobbyText').value = '';
    if (text) request('room:chat', { text });
  });
  $('codeChip').addEventListener('click', openInvite);
  $('menu').addEventListener('click', openPlayers);
  $('listed').addEventListener('change', (e) => request('room:setup', { listed: e.target.checked }));
  $('locked').addEventListener('change', (e) => request('room:setup', { locked: e.target.checked }));
  $('start').addEventListener('click', () => request('game:start', {}));
  $('again').addEventListener('click', () => request('game:start', {}));
  $('backToLobby').addEventListener('click', () => request('game:end', {}));
})();
