// Doodle Dash screen: score list, sketch pad, paint tools and guess chat.
window.LX.games.doodle = (root) => {
  const { el, act, armed, sound, player } = window.LX;
  const W = 800;
  const H = 600;
  // Same order as the server: eleven light shades, then eleven dark.
  const COLORS = ['#ffffff', '#c3c6cc', '#e23d3d', '#f5892a', '#ffd23f', '#3fae4e', '#4fd1c5', '#2f80ed', '#8e44ad', '#ec6fa9', '#c98a52',
    '#1b1b1f', '#6b6f76', '#8c1f1f', '#b4561a', '#c79a10', '#1f6b2b', '#1f8a70', '#1c3fa8', '#54217a', '#a83272', '#6b3f1d'];
  const HUES = ['white', 'grey', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown'];
  const NAMES = [...HUES.map((h) => `Light ${h}`), 'Black', ...HUES.slice(1).map((h) => `Dark ${h}`)];
  const SIZES = [4, 10, 18, 30, 44];

  let view = null;
  let me = null;
  let ops = [];
  let color = '#1b1b1f';
  let size = 10;
  let tool = 'brush';
  let pen = null;
  let turnKey = null;

  const clock = el('div', { class: 'dd-clock' });
  const round = el('div', { class: 'dd-round' });
  const word = el('div', { class: 'dd-word', 'aria-live': 'polite' });
  const canvas = el('canvas', { width: W, height: H, 'aria-label': 'Drawing pad' });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const overlay = el('div', { class: 'dd-overlay', hidden: true });
  const scores = el('ul', { class: 'dd-players' });
  const log = el('ul', { class: 'dd-log', 'aria-live': 'polite' });
  const input = el('input', { maxlength: 70, autocomplete: 'off', autocapitalize: 'off', placeholder: 'Type your guess' });
  const form = el('form', { class: 'dd-guess' }, input, el('button', {}, 'Send'));

  const amArtist = () => view?.phase === 'draw' && view.drawerId === me;

  // ---------- painting ----------
  function paintLine({ points, color: c, size: s }) {
    ctx.strokeStyle = ctx.fillStyle = c;
    ctx.lineWidth = s;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(points[0][0] * W, points[0][1] * H, s / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.moveTo(points[0][0] * W, points[0][1] * H);
    for (const [x, y] of points.slice(1)) ctx.lineTo(x * W, y * H);
    ctx.stroke();
  }

  // Every screen uses the same 800x600 pad, so fills match between phones.
  function paintFill({ at, color: hex }) {
    const image = ctx.getImageData(0, 0, W, H);
    const d = image.data;
    const x0 = Math.min(W - 1, Math.floor(at[0] * W));
    const y0 = Math.min(H - 1, Math.floor(at[1] * H));
    const start = (y0 * W + x0) * 4;
    const from = [d[start], d[start + 1], d[start + 2]];
    const to = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const near = (i, c, tolerance) => Math.abs(d[i] - c[0]) + Math.abs(d[i + 1] - c[1]) + Math.abs(d[i + 2] - c[2]) <= tolerance;
    if (near(start, to, 8)) return;
    const seen = new Uint8Array(W * H);
    const stack = [y0 * W + x0];
    while (stack.length) {
      const p = stack.pop();
      if (seen[p]) continue;
      seen[p] = 1;
      const i = p * 4;
      const inside = near(i, from, 90);
      d[i] = to[0];
      d[i + 1] = to[1];
      d[i + 2] = to[2];
      // The soft edge of a line is painted but not spread through.
      if (!inside) continue;
      const x = p % W;
      if (x > 0) stack.push(p - 1);
      if (x < W - 1) stack.push(p + 1);
      if (p >= W) stack.push(p - W);
      if (p < W * (H - 1)) stack.push(p + W);
    }
    ctx.putImageData(image, 0, 0);
  }

  const paint = (op) => (op.kind === 'fill' ? paintFill(op) : paintLine(op));
  function redraw() {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ops.forEach(paint);
  }
  redraw();

  // ---------- input ----------
  function position(event) {
    const box = canvas.getBoundingClientRect();
    const clamp = (n) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
    return [clamp((event.clientX - box.left - canvas.clientLeft) / canvas.clientWidth),
      clamp((event.clientY - box.top - canvas.clientTop) / canvas.clientHeight)];
  }
  const newStroke = () => Math.floor(Math.random() * 1e9);

  function flush() {
    if (!pen || pen.points.length < (pen.sent ? 2 : 1)) return;
    const points = pen.points.slice(0, 64);
    const op = { kind: 'line', points, color: pen.color, size: pen.size, stroke: pen.stroke };
    pen.points = pen.points.slice(points.length - 1);
    pen.sent = true;
    ops.push(op);
    act('line', op);
  }
  const flusher = setInterval(flush, 50);

  canvas.addEventListener('pointerdown', (event) => {
    if (!amArtist() || pen || !event.isPrimary) return;
    event.preventDefault();
    if (tool === 'fill') {
      const op = { kind: 'fill', at: position(event), color, stroke: newStroke() };
      ops.push(op);
      paint(op);
      act('fill', op);
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    pen = {
      pointer: event.pointerId, points: [position(event)], sent: false, stroke: newStroke(),
      color: tool === 'eraser' ? '#ffffff' : color, size,
    };
    paintLine(pen);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (pen?.pointer !== event.pointerId) return;
    const point = position(event);
    paintLine({ ...pen, points: [pen.points.at(-1), point] });
    pen.points.push(point);
    if (pen.points.length >= 64) flush();
  });
  function lift(event) {
    if (pen?.pointer !== event.pointerId) return;
    flush();
    pen = null;
  }
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);

  // ---------- toolbar ----------
  const toolButtons = {};
  const swatches = COLORS.map((c, i) => {
    const b = el('button', { type: 'button', class: 'dd-swatch', 'aria-label': NAMES[i], onclick: () => {
      color = c;
      if (tool === 'eraser') tool = 'brush';
      paintTools();
    } });
    b.style.background = c;
    return b;
  });
  const dots = SIZES.map((s) => {
    const dot = el('i');
    dot.style.width = dot.style.height = `${4 + s / 2}px`;
    return el('button', { type: 'button', class: 'dd-size', 'aria-label': `Brush size ${s}`, onclick: () => { size = s; paintTools(); } }, dot);
  });
  function undo() {
    const last = ops.at(-1)?.stroke;
    if (last === undefined) return;
    ops = ops.filter((op) => op.stroke !== last);
    redraw();
    act('undo');
  }
  function clearPad() {
    ops = [];
    redraw();
    act('clear');
  }
  // Keyboard shortcuts for people drawing on a laptop.
  function shortcut(event) {
    if (!amArtist() || event.target.matches('input, textarea, select')) return;
    const key = event.key.toLowerCase();
    if (key === 'b') tool = 'brush';
    else if (key === 'f') tool = 'fill';
    else if (key === 'e') tool = 'eraser';
    else if (key === 'z' || key === 'u') undo();
    else if (key === 'c') clearPad();
    else if (SIZES[key - 1]) size = SIZES[key - 1];
    else return;
    paintTools();
  }
  document.addEventListener('keydown', shortcut);

  const toolButton = (name, icon, label) => {
    toolButtons[name] = el('button', { type: 'button', class: 'dd-tool', onclick: () => { tool = name; paintTools(); } },
      el('span', {}, icon), label);
    return toolButtons[name];
  };
  const tools = el('div', { class: 'dd-tools', hidden: true },
    el('div', { class: 'dd-colors' }, swatches),
    el('div', { class: 'dd-row' }, dots),
    el('div', { class: 'dd-row' },
      toolButton('brush', '🖌️', 'Brush'),
      toolButton('fill', '🪣', 'Fill'),
      toolButton('eraser', '🧽', 'Erase'),
      el('button', { type: 'button', class: 'dd-tool', onclick: undo }, el('span', {}, '↩️'), 'Undo'),
      armed(el('button', { type: 'button', class: 'dd-tool' }, '🗑️ Clear'), clearPad)));

  const rate = (like) => el('button', { type: 'button', 'aria-label': like ? 'Like this drawing' : 'Dislike this drawing',
    onclick: () => act('rate', { like }) }, like ? '👍' : '👎');
  const ratings = el('div', { class: 'dd-rate', hidden: true }, rate(true), rate(false));

  function paintTools() {
    swatches.forEach((b, i) => b.setAttribute('aria-pressed', String(COLORS[i] === color && tool !== 'eraser')));
    dots.forEach((b, i) => b.setAttribute('aria-pressed', String(SIZES[i] === size)));
    for (const [name, b] of Object.entries(toolButtons)) b.setAttribute('aria-pressed', String(name === tool));
  }
  paintTools();

  // ---------- chat ----------
  function addLine(text, kind) {
    // Only follow new messages if the reader is already at the bottom.
    const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.append(el('li', { class: kind }, text));
    while (log.children.length > 60) log.firstChild.remove();
    if (follow) log.scrollTop = log.scrollHeight;
  }

  // While typing on a phone, shrink the page so the drawing stays above the keyboard.
  const head = el('div', { class: 'dd-head' }, clock, el('div', { class: 'dd-title' }, word, round));
  input.addEventListener('focus', () => {
    document.body.classList.add('typing');
    setTimeout(() => head.scrollIntoView({ block: 'start' }), 300);
  });
  input.addEventListener('blur', () => document.body.classList.remove('typing'));
  form.querySelector('button').addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard up

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    input.focus();
    const result = await act('guess', { text });
    if (result.close) addLine(`“${text}” is very close. Only you can see this.`, 'close');
    if (result.correct) sound('good');
  });

  root.append(el('div', { class: 'dd' },
    head,
    scores,
    el('div', { class: 'dd-board' }, el('div', { class: 'dd-pad' }, canvas, overlay, ratings), tools),
    el('div', { class: 'dd-chat' }, log, form)));

  // ---------- overlays ----------
  function cover(...children) {
    overlay.replaceChildren(...children);
    overlay.hidden = !children.length;
  }

  let overlayKey = '';
  function renderOverlay() {
    const key = `${view.turnId}:${view.phase}`;
    if (key === overlayKey) return; // keep the word buttons still under the finger
    overlayKey = key;
    const artist = view.drawerId === me;
    if (view.phase === 'choose') {
      if (!artist) return cover(el('p', { class: 'dd-big' }, `${view.drawerName} is picking a word`));
      return cover(el('p', { class: 'dd-big' }, 'Pick a word to draw'),
        el('div', { class: 'dd-choices' }, view.choices.map((c, index) =>
          el('button', { type: 'button', onclick: () => act('pick', { index }) }, c))));
    }
    if (view.phase === 'reveal') {
      const rows = Object.entries(view.gains).sort((a, b) => b[1] - a[1]).slice(0, 6)
        .filter(([, points]) => points > 0)
        .map(([id, points]) => el('li', {}, el('span', {}, `${player(id)?.avatar ?? ''} ${player(id)?.name ?? 'Left'}`), el('strong', {}, `+${points}`)));
      return cover(el('p', { class: 'dd-big' }, `The word was ${view.word}`),
        rows.length ? el('ul', { class: 'dd-gains' }, rows) : el('p', {}, 'Nobody got it this time.'));
    }
    cover();
  }

  return {
    update(next, room) {
      const before = view;
      view = next;
      me = room.me;
      const newTurn = before?.turnId !== next.turnId;
      if (newTurn && next.phase === 'choose') {
        ops = [];
        pen = null;
        redraw();
        const key = `${next.round}:${next.drawerId}`;
        if (key !== turnKey) addLine(next.drawerId === me ? 'Your turn to draw.' : `${next.drawerName} is drawing next.`, 'system');
        turnKey = key;
        sound('turn');
      }
      if (newTurn && next.phase === 'reveal') addLine(`The word was ${next.word}.`, 'system');

      const artist = amArtist();
      if (!artist) pen = null;
      tools.hidden = !artist;
      canvas.classList.toggle('drawing', artist);
      form.hidden = next.drawerId === me;
      ratings.hidden = next.phase !== 'draw' || next.drawerId === me || next.rated;
      input.placeholder = next.guessed.includes(me) ? 'Chat with others who got it' : 'Type your guess';
      round.textContent = `Round ${next.round} of ${next.rounds}`;

      if (next.phase === 'draw' && next.word) {
        word.replaceChildren(el('span', { class: 'dd-answer' }, `${artist ? 'Draw' : 'You got it'}: ${next.word}`));
      } else if (next.phase === 'draw' && next.mask === null) {
        word.replaceChildren(el('span', { class: 'dd-answer' }, 'Hidden word'));
      } else if (next.phase === 'draw') {
        const letters = [...next.mask].map((c) => el('span', { class: c === ' ' ? 'gap' : 'blank' }, c === '_' ? '' : c));
        const counts = next.mask.split(' ').filter((w) => w !== '+').map((w) => w.length).join(' + ');
        word.replaceChildren(...letters, el('small', {}, `${counts} letters`));
      } else {
        word.replaceChildren(el('span', { class: 'dd-answer' }, next.phase === 'choose' ? 'Get ready' : next.word));
      }

      scores.replaceChildren(...[...room.players].sort((a, b) => b.score - a.score).map((p, i) => {
        const got = next.guessed.includes(p.id);
        const classes = [got && 'got', !p.connected && 'away', p.id === me && 'me'].filter(Boolean).join(' ');
        return el('li', { class: classes },
          el('span', { class: 'rank' }, `#${i + 1}`),
          el('span', { class: 'face' }, p.avatar),
          el('span', { class: 'name' }, p.name, el('small', {}, `${p.score} points`)),
          el('span', {}, p.id === next.drawerId ? '✏️' : got ? '✅' : ''));
      }));
      renderOverlay();
    },
    tick(left, total, seconds) {
      clock.textContent = total ? String(seconds) : '';
      clock.classList.toggle('hurry', total > 0 && seconds <= 10);
    },
    draw(op) {
      if (op.turnId !== view?.turnId) return;
      if (op.kind === 'clear') ops = [];
      else if (op.kind === 'undo') ops = ops.filter((o) => o.stroke !== op.stroke);
      else {
        ops.push(op);
        paint(op);
        return;
      }
      redraw();
    },
    sync(snapshot) {
      ops = snapshot.ops.slice();
      redraw();
    },
    chat(message) {
      if (message.kind === 'correct') {
        addLine(`${message.name} guessed the word!`, 'correct');
        sound('good');
      } else if (message.kind === 'like' || message.kind === 'dislike') {
        addLine(`${message.name} ${message.kind}d the drawing.`, 'system');
      } else if (message.kind === 'system') {
        addLine(message.text, 'system');
      } else {
        addLine(`${message.name}: ${message.text}`, message.kind);
      }
    },
    destroy() {
      clearInterval(flusher);
      document.removeEventListener('keydown', shortcut);
      document.body.classList.remove('typing');
    },
  };
};
