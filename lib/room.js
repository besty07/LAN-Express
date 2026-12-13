// A room: who is in it, who hosts, and which game is running. No networking here.
const crypto = require('node:crypto');
const { fail } = require('../games/base');
const doodle = require('../games/doodle');
const quiz = require('../games/quiz');
const tales = require('../games/tales');
const spy = require('../games/spy');

const GAMES = {
  doodle: { ...doodle.meta, Type: doodle.Doodle },
  quiz: { ...quiz.meta, Type: quiz.Quiz },
  tales: { ...tales.meta, Type: tales.Tales },
  spy: { ...spy.meta, Type: spy.Spy },
};
const CATALOG = Object.values(GAMES).map(({ Type, ...meta }) => meta);
const AVATARS = ['🦊', '🐼', '🐸', '🐵', '🐯', '🦁', '🐨', '🐰', '🐙', '🦉', '🐢', '🦄', '🐝', '🐳', '🦖', '🐧'];
const MAX_PLAYERS = 15;

const defaults = (game) => Object.fromEntries(GAMES[game].options.map((o) => [o.key, o.default]));

// Returns the accepted value for one setting, or undefined to leave it alone.
function accept(option, value) {
  if (option.type === 'flag') return typeof value === 'boolean' ? value : undefined;
  if (option.type === 'words') {
    if (typeof value !== 'string') return undefined;
    const words = value.split(/[,\n]/).map((w) => w.trim().replace(/\s+/g, ' ').toLowerCase())
      .filter((w) => /[\p{L}\p{N}]/u.test(w) && w.length <= 30);
    return [...new Set(words)].slice(0, 500);
  }
  return option.values.includes(value) ? value : undefined;
}

class Room {
  constructor({ code, game = 'doodle', onChange = () => {}, onRelay = () => {}, onEmpty = () => {},
    scale = 1, graceMs = 180000, hostGraceMs = 20000, random = (n) => crypto.randomInt(n) }) {
    Object.assign(this, { code, onChange, onRelay, onEmpty, scale, graceMs, hostGraceMs, random });
    this.players = new Map(); // id -> player, in seat order
    this.hostId = null;
    this.gameId = Object.hasOwn(GAMES, game) ? game : 'doodle';
    this.options = defaults(this.gameId);
    this.listed = true;
    this.locked = false;
    this.limit = MAX_PLAYERS;
    this.game = null;
    this.banned = new Set(); // device addresses
    this.kickVotes = new Map(); // target id -> Set of voter ids
    this.decks = new Map(); // cards not yet dealt, kept across games
  }

  join(name, avatar, address) {
    if (address && this.banned.has(address)) return fail('The host has blocked this device from the room.');
    if (typeof name !== 'string') return fail('Enter a nickname.');
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean || clean.length > 16) return fail('Nickname must be 1 to 16 characters.');
    if (this.locked) return fail('The host has closed this room to new players.');
    if (this.players.size >= this.limit) return fail(`This room is full (${this.limit} players).`);
    if ([...this.players.values()].some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      return fail('That nickname is taken in this room.');
    }
    const player = {
      id: crypto.randomBytes(8).toString('hex'),
      token: crypto.randomBytes(24).toString('hex'),
      name: clean,
      avatar: AVATARS.includes(avatar) ? avatar : AVATARS[this.random(AVATARS.length)],
      score: 0,
      connected: true,
      seat: this.freeSeat(),
      address,
      timers: [],
    };
    this.players.set(player.id, player);
    this.hostId ??= player.id;
    this.changed();
    return { ok: true, player };
  }

  freeSeat() {
    const taken = new Set([...this.players.values()].map((p) => p.seat));
    let seat = 1;
    while (taken.has(seat)) seat += 1;
    return seat;
  }

  findByToken(token) {
    return [...this.players.values()].find((p) => p.token === token);
  }

  stopTimers(player) {
    player.timers.forEach(clearTimeout);
    player.timers = [];
  }

  disconnect(id) {
    const player = this.players.get(id);
    if (!player) return;
    player.connected = false;
    player.awaySince = Date.now();
    this.stopTimers(player);
    player.timers.push(setTimeout(() => this.leave(id), this.graceMs));
    // Do not let a dead phone hold the host controls.
    if (id === this.hostId) player.timers.push(setTimeout(() => this.passHost(), this.hostGraceMs));
    this.changed();
    this.game?.presence(id);
  }

  reconnect(id) {
    const player = this.players.get(id);
    if (!player) return;
    this.stopTimers(player);
    player.connected = true;
    const host = this.players.get(this.hostId);
    if (host && !host.connected && Date.now() - host.awaySince >= this.hostGraceMs) this.hostId = id;
    this.changed();
  }

  passHost() {
    const next = [...this.players.values()].find((p) => p.connected);
    if (!next) return;
    this.hostId = next.id;
    this.changed();
  }

  leave(id) {
    const player = this.players.get(id);
    if (!player) return;
    this.stopTimers(player);
    this.players.delete(id);
    this.kickVotes.delete(id);
    for (const votes of this.kickVotes.values()) votes.delete(id);
    if (!this.players.size) {
      this.destroy();
      this.onEmpty();
      return;
    }
    if (this.hostId === id) {
      const all = [...this.players.values()];
      this.hostId = (all.find((p) => p.connected) ?? all[0]).id;
    }
    this.changed();
    if (this.game && this.game.phase !== 'over') {
      if (this.players.size < 2) this.game.finish();
      else this.game.presence(id);
    }
  }

  hostOnly(id) {
    return id === this.hostId ? null : fail('Only the host can do that.');
  }

  kick(id, target, ban = false) {
    if (this.hostOnly(id)) return this.hostOnly(id);
    if (target === id || !this.players.has(target)) return fail('Pick another player.');
    const { address } = this.players.get(target);
    if (ban && address) this.banned.add(address);
    this.leave(target);
    return { ok: true };
  }

  // More than half of the other connected players can remove someone. Never the host.
  votekick(id, target) {
    const player = this.players.get(target);
    if (!player || target === id) return fail('Pick another player.');
    if (target === this.hostId) return fail('The host cannot be voted out.');
    const votes = this.kickVotes.get(target) ?? new Set();
    if (votes.has(id)) return fail('You already voted.');
    votes.add(id);
    this.kickVotes.set(target, votes);
    // Count locked phones too, or two people could remove anyone while the rest sleep.
    const others = this.players.size - 1;
    const needed = Math.max(2, Math.floor(others / 2) + 1);
    this.onRelay('chat', { kind: 'system', text: `${this.players.get(id).name} voted to remove ${player.name} (${votes.size} of ${needed})` }, {});
    if (votes.size >= needed) this.leave(target);
    return { ok: true };
  }

  chat(id, text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 60) return fail('Type 1 to 60 characters.');
    if (this.game && this.game.phase !== 'over') return fail('Chat in the game instead.');
    const { name } = this.players.get(id);
    this.onRelay('chat', { kind: 'guess', name, from: id, text: text.trim() }, {});
    return { ok: true };
  }

  makeHost(id, target) {
    if (this.hostOnly(id)) return this.hostOnly(id);
    if (!this.players.get(target)?.connected) return fail('That player is not here right now.');
    this.hostId = target;
    this.changed();
    return { ok: true };
  }

  setup(id, { game, options, listed, locked, limit } = {}) {
    if (this.hostOnly(id)) return this.hostOnly(id);
    if (options !== undefined && this.game && this.game.phase !== 'over') return fail('Settings change between games.');
    if (Number.isInteger(limit) && limit < this.players.size) {
      return fail(`${this.players.size} people are already here.`);
    }
    if (game !== undefined) {
      if (this.game) return fail('Finish the current game first.');
      if (!Object.hasOwn(GAMES, game)) return fail('No such game.');
      this.gameId = game;
      this.options = defaults(game);
    }
    for (const option of GAMES[this.gameId].options) {
      const value = accept(option, options?.[option.key]);
      if (value !== undefined) this.options[option.key] = value;
    }
    if (Number.isInteger(limit) && limit >= 2 && limit <= MAX_PLAYERS) this.limit = limit;
    if (typeof listed === 'boolean') this.listed = listed;
    if (typeof locked === 'boolean') this.locked = locked;
    this.changed();
    return { ok: true };
  }

  start(id) {
    if (this.hostOnly(id)) return this.hostOnly(id);
    if (this.game && this.game.phase !== 'over') return fail('A game is already running.');
    const { min, Type, title } = GAMES[this.gameId];
    if ([...this.players.values()].filter((p) => p.connected).length < min) {
      return fail(`${title} needs at least ${min} players.`);
    }
    this.game?.destroy();
    for (const p of this.players.values()) p.score = 0;
    this.game = new Type({
      decks: this.decks,
      scale: this.scale,
      random: this.random,
      players: () => [...this.players.values()].map(({ id: pid, name, connected }) => ({ id: pid, name, connected })),
      award: (pid, points) => {
        const p = this.players.get(pid);
        if (p) p.score += points;
      },
      update: () => this.changed(),
      relay: (event, data, to = {}) => this.onRelay(event, data, to),
    }, { ...this.options });
    this.game.start();
    return { ok: true };
  }

  // Back to the lobby.
  end(id) {
    if (this.hostOnly(id)) return this.hostOnly(id);
    this.game?.destroy();
    this.game = null;
    this.changed();
    return { ok: true };
  }

  action(id, type, data) {
    if (!this.players.has(id) || !this.game || this.game.phase === 'over') return fail('No game is running.');
    return this.game.action(id, type, data ?? {});
  }

  // What one player may see. Never tokens, never other people's secrets.
  view(id) {
    return {
      code: this.code,
      me: id,
      hostId: this.hostId,
      gameId: this.gameId,
      // The custom word list itself is never sent out: guessers would see the answers.
      options: { ...this.options, customWords: this.options.customWords?.length },
      limit: this.limit,
      listed: this.listed,
      locked: this.locked,
      maxPlayers: MAX_PLAYERS,
      players: [...this.players.values()].map(({ id: pid, name, avatar, score, connected, seat }) =>
        ({ id: pid, name, avatar, score, connected, seat })),
      game: this.game ? this.game.view(id) : null,
    };
  }

  summary() {
    return {
      code: this.code,
      host: this.players.get(this.hostId)?.name,
      game: GAMES[this.gameId].title,
      gameId: this.gameId,
      players: this.players.size,
      max: this.limit,
      playing: Boolean(this.game) && this.game.phase !== 'over',
    };
  }

  changed() {
    this.onChange();
  }

  destroy() {
    this.game?.destroy();
    this.game = null;
    for (const p of this.players.values()) this.stopTimers(p);
    this.players.clear();
  }
}

module.exports = { Room, CATALOG, AVATARS, MAX_PLAYERS };
