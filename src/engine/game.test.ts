import { describe, expect, it } from 'vitest';
import { applyAction, createGame, currentBatterId, currentFatigue, getPrompt, homeThrowFielders, IllegalActionError, infieldTotal, runs, throwNumbers } from './game';
import { cardFieldingAt, chanceToBeat, chartRanges, fatigueOf, fieldingAt, homeThrowTarget, resultForRoll } from './rules';
import type { Action, Chart, GameCard, GameState, HitterCard, LineupSlot, PitcherCard, TeamSetup } from './types';

// ---------------------------------------------------------------- helpers

const ALL_OUTS: Chart = { SO: 20 };
const SLOTS: LineupSlot[] = ['C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF', 'DH'];

function hitter(id: string, slot: LineupSlot, extra: Partial<HitterCard> = {}): HitterCard {
  return {
    id,
    playerId: id,
    name: id,
    year: 2000,
    set: 'BS',
    number: 1,
    team: 'NYY',
    points: 100,
    hand: 'R',
    foil: false,
    chart: ALL_OUTS,
    kind: 'hitter',
    onBase: 7,
    speed: 15,
    positions: slot === 'DH' ? [{ pos: 'DH', fielding: 0 }] : [{ pos: slot, fielding: 0 }],
    ...extra,
  };
}

function pitcher(id: string, extra: Partial<PitcherCard> = {}): PitcherCard {
  return {
    id,
    playerId: id,
    name: id,
    year: 2000,
    set: 'BS',
    number: 1,
    team: 'NYY',
    points: 100,
    hand: 'R',
    foil: false,
    chart: ALL_OUTS,
    kind: 'pitcher',
    control: 3,
    ip: 6,
    role: 'Starter',
    ...extra,
  };
}

function buildTeam(prefix: string, cards: Record<string, GameCard>, overrides: Record<string, Partial<HitterCard>> = {}): TeamSetup {
  const lineup = SLOTS.map((slot) => {
    const card = hitter(`${prefix}${slot}`, slot, overrides[slot]);
    cards[card.id] = card;
    return { cardId: card.id, slot };
  });
  const rotation = [1, 2, 3, 4].map((n) => {
    const card = pitcher(`${prefix}SP${n}`);
    cards[card.id] = card;
    return card.id;
  });
  const reliever = pitcher(`${prefix}RP`, { role: 'Reliever', ip: 1 });
  cards[reliever.id] = reliever;
  const backup = hitter(`${prefix}BN`, 'SS');
  cards[backup.id] = backup;
  return { name: prefix, lineup, rotation, bullpen: [reliever.id], bench: [backup.id] };
}

function seedForRoll(wanted: number): number {
  for (let seed = 0; seed < 100000; seed++) {
    let t = (seed + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const roll = Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 20) + 1;
    if (roll === wanted) return seed;
  }
  throw new Error(`No seed gives ${wanted}`);
}

/** Acts for whichever manager's turn it is, optionally forcing the next die. */
function act(s: GameState, action: Action, roll?: number): GameState {
  const prompt = getPrompt(s);
  if (!prompt) throw new Error('Game over');
  const next = roll === undefined ? s : { ...s, rng: seedForRoll(roll) };
  return applyAction(next, prompt.actor, action).state;
}

const ROLL: Action = { type: 'ROLL' };

function newGame(
  overrides: { away?: Record<string, Partial<HitterCard>>; home?: Record<string, Partial<HitterCard>> } = {},
  starters: { away?: string; home?: string } = {},
) {
  const cards: Record<string, GameCard> = {};
  const away = { ...buildTeam('a', cards, overrides.away), starterId: starters.away };
  const home = { ...buildTeam('h', cards, overrides.home), starterId: starters.home };
  return createGame({ away, home, cards, seed: 1 });
}

function setChart(s: GameState, id: string, chart: Chart): GameState {
  return { ...s, cards: { ...s.cards, [id]: { ...s.cards[id], chart } } };
}

/** Plays one at-bat to a known result: the batter always wins the pitch. */
function swing(s: GameState, result: keyof Chart, batterId: string): GameState {
  let state = setChart(s, batterId, { [result]: 20 });
  if (state.phase.kind === 'offense') state = act(state, { type: 'PROCEED' });
  state = act(state, ROLL, 1);
  return act(state, ROLL, 10);
}

function place(s: GameState, bases: [string | null, string | null, string | null], outs = 0): GameState {
  const next = { ...s, bases, outs };
  return { ...next, phase: bases[0] && !bases[1] ? { kind: 'offense' } : s.phase };
}

function lastOf<T extends GameState['log'][number]['t']>(s: GameState, t: T) {
  return [...s.log].reverse().find((e) => e.t === t) as Extract<GameState['log'][number], { t: T }>;
}

// ---------------------------------------------------------------- charts

describe('charts', () => {
  const card = { year: 2001, chart: { SO: 2, GB: 3, FB: 2, BB: 4, '1B': 6, '1B+': 1, '2B': 1, HR: 1 } as Chart };

  it('stacks results in card order', () => {
    expect(chartRanges(card)[0]).toEqual({ result: 'SO', from: 1, to: 2 });
    expect(chartRanges(card).at(-1)).toEqual({ result: 'HR', from: 20, to: 20 });
  });

  it('finds the result for every roll', () => {
    expect(resultForRoll(card, 1)).toBe('SO');
    expect(resultForRoll(card, 3)).toBe('GB');
    expect(resultForRoll(card, 18)).toBe('1B+');
    expect(resultForRoll(card, 20)).toBe('HR');
  });

  it('puts strikeouts above pop-ups in 2000 and below them in 2001', () => {
    const chart: Chart = { PU: 2, SO: 4, GB: 14 };
    expect(chartRanges({ year: 2000, chart }).slice(0, 2)).toEqual([
      { result: 'SO', from: 1, to: 4 },
      { result: 'PU', from: 5, to: 6 },
    ]);
    expect(chartRanges({ year: 2001, chart }).slice(0, 2)).toEqual([
      { result: 'PU', from: 1, to: 2 },
      { result: 'SO', from: 3, to: 6 },
    ]);
  });
});

describe('positions', () => {
  it('lets OF cover all three outfield spots and LF/RF only two', () => {
    const of = hitter('x', 'LF', { positions: [{ pos: 'OF', fielding: 2 }] });
    const corner = hitter('y', 'LF', { positions: [{ pos: 'LF/RF', fielding: 1 }] });
    expect(cardFieldingAt(of, 'CF')).toBe(2);
    expect(cardFieldingAt(corner, 'RF')).toBe(1);
    expect(cardFieldingAt(corner, 'CF')).toBeNull();
  });

  it('lets any hitter DH', () => {
    expect(fieldingAt(hitter('x', 'C'), 'DH')).toBe(0);
  });

  it('lets an infielder play anywhere in the infield and a DH play first, at +0 off his card', () => {
    const shortstop = hitter('x', 'SS', { positions: [{ pos: 'SS', fielding: 3 }] });
    expect(fieldingAt(shortstop, 'SS')).toBe(3);
    expect(fieldingAt(shortstop, '3B')).toBe(0);
    expect(fieldingAt(shortstop, 'LF')).toBeNull();
    expect(fieldingAt(shortstop, 'C')).toBeNull();
    const dh = hitter('y', 'DH');
    expect(fieldingAt(dh, '1B')).toBe(0);
    expect(fieldingAt(dh, '2B')).toBeNull();
    expect(fieldingAt(hitter('z', 'CF', { positions: [{ pos: 'CF', fielding: 2 }] }), '1B')).toBeNull();
    expect(fieldingAt(hitter('c', 'C', { positions: [{ pos: 'C', fielding: 5 }] }), '1B')).toBeNull();
  });

  it('lets an outfielder play anywhere in the outfield, at +0 off his card', () => {
    const center = hitter('x', 'CF', { positions: [{ pos: 'CF', fielding: 2 }] });
    expect(fieldingAt(center, 'CF')).toBe(2);
    expect(fieldingAt(center, 'LF')).toBe(0);
    const corner = hitter('y', 'LF', { positions: [{ pos: 'LF/RF', fielding: 1 }] });
    expect(fieldingAt(corner, 'RF')).toBe(1);
    expect(fieldingAt(corner, 'CF')).toBe(0);
    expect(fieldingAt(corner, '2B')).toBeNull();
    expect(fieldingAt(hitter('z', 'SS', { positions: [{ pos: 'SS', fielding: 3 }] }), 'CF')).toBeNull();
    expect(fieldingAt(hitter('d', 'DH'), 'LF')).toBeNull();
  });

  it('counts a DH at first as +0 in the infield total for a double play', () => {
    const s = newGame({ home: { '1B': { positions: [{ pos: 'DH', fielding: 0 }] }, SS: { positions: [{ pos: 'SS', fielding: 3 }] } } });
    expect(infieldTotal(s, 'home')).toBe(3);
  });
});

// ---------------------------------------------------------------- starting pitchers

describe('starting pitchers', () => {
  it('starts with the ace on the mound and the first pitch waiting, no roll needed', () => {
    const s = newGame();
    expect(s.teams.away.pitcherId).toBe('aSP1');
    expect(s.teams.home.pitcherId).toBe('hSP1');
    expect(s.phase).toEqual({ kind: 'pitch' });
    expect(s.log[0]).toEqual({ t: 'starters', away: 'aSP1', home: 'hSP1' });
  });

  it("uses each manager's pick from the rotation", () => {
    const s = newGame({}, { away: 'aSP3', home: 'hSP2' });
    expect(s.teams.away.pitcherId).toBe('aSP3');
    expect(s.teams.away.starterId).toBe('aSP3');
    expect(s.teams.away.pitchersUsed).toEqual(['aSP3']);
    expect(s.teams.home.pitcherId).toBe('hSP2');
    expect(s.teams.home.pitching.hSP2.outs).toBe(0);
  });

  it('falls back to the ace if the pick is not in the rotation', () => {
    expect(newGame({}, { away: 'aRP' }).teams.away.pitcherId).toBe('aSP1');
  });
});

// ---------------------------------------------------------------- the pitch

describe('the pitch', () => {
  it('gives the pitcher the advantage only when his total is higher', () => {
    const s = newGame();
    // Control 3 against On-Base 7.
    expect(act(s, ROLL, 5).phase).toEqual({ kind: 'swing', on: 'pitcher' });
    expect(act(s, ROLL, 4).phase).toEqual({ kind: 'swing', on: 'batter' });
    expect(lastOf(act(s, ROLL, 4), 'pitch').total).toBe(7);
  });

  it('counts IP in outs: 1 off once he has his IP in outs, and 1 more every 3 outs after', () => {
    // The rulebook example in outs: an IP 6 starter going into the 9th has 24.
    expect(fatigueOf(pitcher('x', { ip: 6 }), { outs: 24 })).toBe(3);
    expect(fatigueOf(pitcher('x', { ip: 6 }), { outs: 17 })).toBe(0);
    expect(fatigueOf(pitcher('x', { ip: 6 }), { outs: 18 })).toBe(1);
    // An IP 1 reliever stays fresh until he's recorded 3 outs, however they're spread.
    expect(fatigueOf(pitcher('x', { ip: 1 }), { outs: 2 })).toBe(0);
    expect(fatigueOf(pitcher('x', { ip: 1 }), { outs: 3 })).toBe(1);
    expect(fatigueOf(pitcher('x', { ip: 1 }), { outs: 6 })).toBe(2);
  });

  it('applies fatigue to the total pitch once a pitcher is tired', () => {
    let s = newGame();
    s = { ...s, teams: { ...s.teams, home: { ...s.teams.home, pitching: { ...s.teams.home.pitching, hSP1: { ...s.teams.home.pitching.hSP1, outs: 24 } } } } };
    const after = act(s, ROLL, 5);
    const event = lastOf(after, 'pitch');
    expect(event.fatigue).toBe(3);
    expect(event.total).toBe(5);
    expect(after.phase).toEqual({ kind: 'swing', on: 'batter' });
  });
});

// ---------------------------------------------------------------- results

describe('swing results', () => {
  it('moves runners one base on a single', () => {
    let s = place(newGame(), [null, 'a1B', 'a2B']);
    s = swing(s, '1B', 'aC');
    expect(s.bases[0]).toBe('aC');
    expect(s.bases[2]).toBe('a1B');
    expect(runs(s, 'away')).toBe(1);
  });

  it('moves runners two bases on a double', () => {
    let s = place(newGame(), ['a1B', 'a2B', null]);
    s = swing(s, '2B', 'aC');
    expect(s.bases).toEqual([null, 'aC', 'a1B']);
    expect(runs(s, 'away')).toBe(1);
  });

  it('scores everyone on a triple and a homer', () => {
    let s = place(newGame(), ['a1B', 'a2B', 'a3B']);
    s = swing(s, '3B', 'aC');
    expect(s.bases).toEqual([null, null, 'aC']);
    expect(runs(s, 'away')).toBe(3);
    s = swing(s, 'HR', 'a1B');
    expect(s.bases).toEqual([null, null, null]);
    expect(runs(s, 'away')).toBe(5);
  });

  it('only forces runners on a walk', () => {
    let s = place(newGame(), [null, 'a2B', null]);
    s = swing(s, 'BB', 'aC');
    expect(s.bases).toEqual(['aC', 'a2B', null]);

    s = place(newGame(), ['a1B', 'a2B', 'a3B']);
    s = swing(s, 'BB', 'aC');
    expect(s.bases).toEqual(['aC', 'a1B', 'a2B']);
    expect(runs(s, 'away')).toBe(1);
  });

  it('leaves runners alone on strikeouts and pop-ups', () => {
    for (const result of ['SO', 'PU'] as const) {
      let s = place(newGame(), [null, 'a2B', 'a3B']);
      s = swing(s, result, 'aC');
      expect(s.outs).toBe(1);
      expect(s.bases).toEqual([null, 'a2B', 'a3B']);
      expect(runs(s, 'away')).toBe(0);
    }
  });

  it('takes second before the next pitch on a 1B+ if it is open', () => {
    let s = newGame();
    s = swing(s, '1B+', 'aC');
    expect(s.bases).toEqual([null, 'aC', null]);
    expect(lastOf(s, 'advance').reason).toBe('single+');
    expect(s.teams.away.batting.aC.sb).toBe(1);
  });

  it('stays on first after a 1B+ if second is taken', () => {
    let s = place(newGame(), ['a1B', null, null]);
    s = swing(s, '1B+', 'aC');
    expect(s.phase.kind).toBe('send');
    s = act(s, { type: 'SEND', from: [] });
    expect(s.bases).toEqual(['aC', 'a1B', null]);
    expect(s.teams.away.batting.aC.sb).toBe(0);
  });
});

// ---------------------------------------------------------------- ground balls

describe('ground balls', () => {
  it('just retires the batter and moves runners up with first base empty', () => {
    let s = place(newGame(), [null, 'a2B', 'a3B']);
    s = swing(s, 'GB', 'aC');
    expect(s.outs).toBe(1);
    expect(s.bases).toEqual([null, null, 'a2B']);
    expect(runs(s, 'away')).toBe(1);
  });

  it('never scores a run on the third out', () => {
    let s = place(newGame(), [null, 'a2B', 'a3B'], 2);
    s = swing(s, 'GB', 'aC');
    expect(runs(s, 'away')).toBe(0);
    expect(s.half).toBe('bottom');
  });

  it('always gets the runner from first, then rolls for the batter', () => {
    let s = place(newGame(), ['a1B', null, null]);
    s = swing(s, 'GB', 'aC');
    expect(s.outs).toBe(1);
    expect(s.phase).toEqual({ kind: 'doublePlay' });

    // Infield Fielding is 0 and batter Speed is 15, so a 16 turns two and a 15 doesn't.
    const turned = act(s, ROLL, 16);
    expect(turned.outs).toBe(2);
    expect(turned.bases).toEqual([null, null, null]);
    expect(turned.teams.away.batting.aC.gidp).toBe(1);
    expect(turned.teams.home.doublePlays).toBe(1);

    const safe = act(s, ROLL, 15);
    expect(safe.outs).toBe(1);
    expect(safe.bases).toEqual(['aC', null, null]);
    expect(safe.teams.away.batting.aC.gidp).toBe(0);
    expect(safe.teams.home.doublePlays).toBe(0);
  });

  it('adds the infielders’ total Fielding to the double-play roll', () => {
    let s = newGame({ home: { '2B': { positions: [{ pos: '2B', fielding: 3 }] }, SS: { positions: [{ pos: 'SS', fielding: 4 }] } } });
    s = place(s, ['a1B', null, null]);
    s = swing(s, 'GB', 'aC');
    const after = act(s, ROLL, 9);
    expect(lastOf(after, 'doublePlay')).toMatchObject({ bonus: 7, total: 16, target: 15, out: true });
  });

  it('skips the roll when the force is the third out, leaving the batter on first', () => {
    let s = place(newGame(), ['a1B', null, 'a3B'], 2);
    s = swing(s, 'GB', 'aC');
    expect(s.half).toBe('bottom');
    expect(runs(s, 'away')).toBe(0);
    expect(s.teams.away.lob).toBe(2); // The runner on third and the batter.
  });

  it('scores from third on a failed double play but not a completed one for out three', () => {
    let s = place(newGame(), ['a1B', null, 'a3B'], 1);
    s = swing(s, 'GB', 'aC');
    expect(s.phase).toEqual({ kind: 'doublePlay' });
    expect(runs(act(s, ROLL, 15), 'away')).toBe(1);
    const completed = act(s, ROLL, 16);
    expect(runs(completed, 'away')).toBe(0);
    expect(completed.half).toBe('bottom');
  });
});

// ---------------------------------------------------------------- tagging up and extra bases

describe('tagging up', () => {
  it('offers the runners on second and third, not first', () => {
    let s = place(newGame(), ['a1B', 'a2B', 'a3B']);
    s = swing(s, 'FB', 'aC');
    expect(s.phase.kind).toBe('send');
    expect(getPrompt(s)?.actions).toEqual([
      { type: 'SEND', from: [] },
      { type: 'SEND', from: [2] },
      { type: 'SEND', from: [2, 1] },
    ]);
  });

  it('skips the offer on the third out', () => {
    let s = place(newGame(), [null, null, 'a3B'], 2);
    s = swing(s, 'FB', 'aC');
    expect(s.half).toBe('bottom');
    expect(runs(s, 'away')).toBe(0);
  });

  it('holds with no offer when only first is occupied', () => {
    let s = place(newGame(), ['a1B', null, null]);
    s = swing(s, 'FB', 'aC');
    expect(s.phase.kind).not.toBe('send');
    expect(s.bases).toEqual(['a1B', null, null]);
  });

  it('sends a tagging runner home under the throw-home rule, ties to the defense', () => {
    let s = place(newGame(), [null, null, 'a3B']);
    s = swing(s, 'FB', 'aC');
    s = act(s, { type: 'SEND', from: [2] });
    expect(s.phase.kind).toBe('throw');
    // Roll for the thrower (left fielder, +0 arm), then Speed B is 17: a tie is out.
    s = act(s, ROLL, 1);
    const tie = act(s, ROLL, 17);
    expect(lastOf(tie, 'throw')).toMatchObject({ target: 17, total: 17, out: true });
    expect(runs(tie, 'away')).toBe(0);
    const safe = act(s, ROLL, 16);
    expect(lastOf(safe, 'throw')).toMatchObject({ total: 16, out: false });
    expect(runs(safe, 'away')).toBe(1);
  });

  it('scores a sacrifice fly, not an at-bat, when the runner scores, and a double play when he is out', () => {
    let s = place(newGame(), [null, null, 'a3B']);
    s = swing(s, 'FB', 'aC');
    s = act(s, { type: 'SEND', from: [2] });
    s = act(s, ROLL, 1); // The left fielder throws: +0 arm against Speed B's 17.
    const scored = act(s, ROLL, 16);
    expect(scored.teams.away.batting.aC).toMatchObject({ ab: 0, sf: 1, rbi: 1 });
    expect(scored.teams.home.doublePlays).toBe(0);
    const thrownOut = act(s, ROLL, 17);
    expect(thrownOut.teams.away.batting.aC).toMatchObject({ ab: 1, sf: 0, rbi: 0 });
    expect(thrownOut.teams.home.doublePlays).toBe(1);
  });

  it('can throw a tagging runner out for an out', () => {
    let s = newGame({ home: { LF: { positions: [{ pos: 'LF/RF', fielding: 2 }] }, CF: { positions: [{ pos: 'CF', fielding: 3 }] } } });
    s = place(s, [null, 'a2B', null]);
    s = swing(s, 'FB', 'aC');
    s = act(s, { type: 'SEND', from: [1] });
    const after = act(s, ROLL, 11);
    expect(lastOf(after, 'throw')).toMatchObject({ bonus: 5, total: 16, target: 15, out: true });
    expect(after.outs).toBe(2);
    expect(after.bases).toEqual([null, null, null]);
  });
});

describe('extra bases on hits', () => {
  it('matches the rulebook example: run counts even on the third out', () => {
    // 2 outs, Soriano on third, Jeter on second, Giambi on first. Single, send both,
    // outfield throws at Giambi. The book adds +5 for two outs (17); we don't, so the
    // target is his Speed 12. Roll 13 + 5 = 18: out either way.
    const speeds = { a1B: 12 };
    let s = newGame({
      away: { '1B': { speed: speeds.a1B } },
      home: { LF: { positions: [{ pos: 'LF/RF', fielding: 2 }] }, CF: { positions: [{ pos: 'CF', fielding: 3 }] } },
    });
    s = place(s, ['a1B', 'a2B', 'a3B'], 2);
    s = swing(s, '1B', 'aC');
    expect(runs(s, 'away')).toBe(1);
    expect(s.bases).toEqual(['aC', 'a1B', 'a2B']);
    s = act(s, { type: 'SEND', from: [2, 1] });
    expect(s.phase.kind).toBe('aim');
    s = act(s, { type: 'AIM', from: 1 });
    const numbers = throwNumbers(s, 'hit', { runnerId: 'a1B', from: 1, to: 2 });
    expect(numbers).toMatchObject({ bonus: 5, target: 12 });
    const after = act(s, ROLL, 13);
    expect(lastOf(after, 'throw')).toMatchObject({ total: 18, target: 12, out: true });
    expect(runs(after, 'away')).toBe(2);
    expect(after.half).toBe('bottom');
  });

  describe('throws home (house rule)', () => {
    // Home team's outfield: LF +2, CF +4, RF +1.
    const outfield = {
      LF: { positions: [{ pos: 'LF/RF' as const, fielding: 2 }] },
      CF: { positions: [{ pos: 'CF' as const, fielding: 4 }] },
      RF: { positions: [{ pos: 'LF/RF' as const, fielding: 1 }] },
    };
    // Runner on second (Speed B unless given), the catcher singles, and the runner is sent home.
    const sendHome = (batterHand: 'L' | 'R' | 'S' = 'R', runnerSpeed = 15, outs = 0) => {
      let s = newGame({ away: { '2B': { speed: runnerSpeed }, C: { hand: batterHand } }, home: outfield });
      s = place(s, [null, 'a2B', null], outs);
      s = swing(s, '1B', 'aC');
      return act(s, { type: 'SEND', from: [2] });
    };

    it('needs 20, 17 or 14 by Speed letter, with no two-out bonus', () => {
      for (const [speed, target] of [[20, 20], [15, 17], [10, 14], [18, 20], [13, 17], [11, 14]]) {
        expect(homeThrowTarget(speed), `Speed ${speed}`).toBe(target);
      }
      for (const outs of [0, 2]) {
        const s = sendHome('R', 15, outs);
        if (s.phase.kind !== 'throw') throw new Error('expected a throw');
        expect(throwNumbers(s, 'hit', s.phase.attempts[0], 'LF').target).toBe(17);
      }
    });

    it('rolls for the thrower first: 1-10 the corner the batter pulls to, 11-20 center', () => {
      expect(homeThrowFielders(sendHome('R'))).toEqual(['LF', 'CF']);
      expect(homeThrowFielders(sendHome('L'))).toEqual(['RF', 'CF']);
      // A switch hitter bats lefty against this right-handed pitcher.
      expect(homeThrowFielders(sendHome('S'))).toEqual(['RF', 'CF']);
      const s = sendHome('R');
      expect(getPrompt(s)).toMatchObject({ actor: 'home', actions: [ROLL] });
      const corner = act(s, ROLL, 10);
      expect(lastOf(corner, 'fielder')).toMatchObject({ roll: 10, slot: 'LF', fielderId: 'hLF' });
      expect(corner.phase).toMatchObject({ kind: 'throw', fielder: 'LF' });
      expect(corner.bases).toEqual(['aC', null, 'a2B']);
      expect(act(s, ROLL, 11).phase).toMatchObject({ kind: 'throw', fielder: 'CF' });
    });

    it("throws with that one outfielder's arm, ties to the defense", () => {
      const toLeft = act(sendHome('R'), ROLL, 3);
      // LF arm +2 against Speed B's 17.
      const tie = act(toLeft, ROLL, 15);
      expect(lastOf(tie, 'throw')).toMatchObject({ bonus: 2, total: 17, target: 17, out: true, fielderId: 'hLF' });
      expect(runs(tie, 'away')).toBe(0);
      expect(tie.outs).toBe(1);
      const safe = act(toLeft, ROLL, 14);
      expect(lastOf(safe, 'throw')).toMatchObject({ total: 16, out: false });
      expect(runs(safe, 'away')).toBe(1);
    });

    it('gives a +0 arm a 5% chance at a Speed A runner: a 20 gets him', () => {
      let s = newGame({ away: { '2B': { speed: 20 } } });
      s = place(s, [null, 'a2B', null]);
      s = swing(s, '1B', 'aC');
      s = act(act(s, { type: 'SEND', from: [2] }), ROLL, 1);
      if (s.phase.kind !== 'throw') throw new Error('expected a throw');
      expect(throwNumbers(s, 'hit', s.phase.attempts[0], 'LF')).toMatchObject({ bonus: 0, target: 20, outChance: 0.05 });
      expect(lastOf(act(s, ROLL, 20), 'throw').out).toBe(true);
      expect(lastOf(act(s, ROLL, 19), 'throw').out).toBe(false);
    });

    it('shows the odds before the send as the average of the two possible throwers', () => {
      const s = sendHome('R');
      if (s.phase.kind !== 'throw') throw new Error('expected a throw');
      // LF +2 needs 15+ (30%), CF +4 needs 13+ (40%).
      expect(throwNumbers(s, 'hit', s.phase.attempts[0]).outChance).toBeCloseTo(0.35);
    });

    it('uses the same rule for a runner tagging up from third', () => {
      let s = newGame({ home: outfield });
      s = place(s, [null, null, 'a3B']);
      s = swing(s, 'FB', 'aC');
      expect(s.phase.kind).toBe('send');
      s = act(s, { type: 'SEND', from: [2] });
      expect(s.phase).toMatchObject({ kind: 'throw', play: 'fly' });
      s = act(s, ROLL, 20);
      expect(s.phase).toMatchObject({ fielder: 'CF' });
      expect(lastOf(act(s, ROLL, 13), 'throw')).toMatchObject({ bonus: 4, total: 17, target: 17, out: true });
    });

    it('leaves other extra bases on the whole outfield against Speed', () => {
      let s = newGame({ home: outfield });
      s = place(s, ['a1B', null, null]);
      s = swing(s, '1B', 'aC');
      s = act(s, { type: 'SEND', from: [1] });
      if (s.phase.kind !== 'throw') throw new Error('expected a throw');
      expect(throwNumbers(s, 'hit', s.phase.attempts[0])).toMatchObject({ bonus: 7, target: 15 });
      expect(getPrompt(s)?.actions).toEqual([ROLL]);
      expect(lastOf(act(s, ROLL, 8), 'throw')).toMatchObject({ total: 15, out: true });
      expect(lastOf(act(s, ROLL, 7), 'throw')).toMatchObject({ total: 14, out: false });
    });
  });

  it('never lets the batter try for an extra base', () => {
    let s = newGame();
    s = swing(s, '2B', 'aC');
    expect(s.phase.kind).not.toBe('send');
    expect(s.bases).toEqual([null, 'aC', null]);
  });

  it('lets a runner from first try for home on a double', () => {
    let s = place(newGame(), ['a1B', null, null]);
    s = swing(s, '2B', 'aC');
    expect(s.phase.kind).toBe('send');
    expect(getPrompt(s)?.actions).toEqual([
      { type: 'SEND', from: [] },
      { type: 'SEND', from: [2] },
    ]);
  });
});

// ---------------------------------------------------------------- stealing

describe('stealing', () => {
  it('offers a steal only when the next base is open, and never home', () => {
    const s = place(newGame(), ['a1B', null, 'a3B']);
    expect(getPrompt(s)?.actions).toEqual([{ type: 'PROCEED' }, { type: 'STEAL', from: [0] }]);
  });

  it('adds the catcher Arm and calls the runner out only if the total beats his Speed', () => {
    let s = newGame({ home: { C: { positions: [{ pos: 'C', fielding: 5 }] } } });
    s = place(s, ['a1B', null, null]);
    s = act(s, { type: 'STEAL', from: [0] });
    const tie = act(s, ROLL, 10);
    expect(lastOf(tie, 'throw')).toMatchObject({ bonus: 5, total: 15, target: 15, out: false });
    expect(tie.bases).toEqual([null, 'a1B', null]);
    const caught = act(s, ROLL, 11);
    expect(lastOf(caught, 'throw').out).toBe(true);
    expect(caught.outs).toBe(1);
    expect(caught.bases).toEqual([null, null, null]);
  });

  it('credits a stolen base when the runner is safe and a caught stealing when he is out', () => {
    let s = place(newGame(), ['a1B', null, null]);
    s = act(s, { type: 'STEAL', from: [0] });
    expect(act(s, ROLL, 1).teams.away.batting.a1B).toMatchObject({ sb: 1, cs: 0 });
    expect(act(s, ROLL, 20).teams.away.batting.a1B).toMatchObject({ sb: 0, cs: 1 });
  });

  it('credits both runners on a successful double steal, and only the safe one otherwise', () => {
    let s = place(newGame(), ['a1B', 'a2B', null]);
    s = { ...s, phase: { kind: 'offense' } };
    s = act(s, { type: 'STEAL', from: [1, 0] });
    s = act(s, { type: 'AIM', from: 1 });
    const safe = act(s, ROLL, 1);
    expect([safe.teams.away.batting.a2B.sb, safe.teams.away.batting.a1B.sb]).toEqual([1, 1]);
    const caught = act(s, ROLL, 20);
    expect([caught.teams.away.batting.a2B.sb, caught.teams.away.batting.a1B.sb]).toEqual([0, 1]);
  });

  it('adds +5 to the throw when stealing third', () => {
    let s = place(newGame(), [null, 'a2B', null]);
    s = { ...s, phase: { kind: 'offense' } };
    s = act(s, { type: 'STEAL', from: [1] });
    if (s.phase.kind !== 'throw') throw new Error('expected a throw');
    expect(throwNumbers(s, 'steal', s.phase.attempts[0]).bonus).toBe(5);
  });

  it('lets the defense pick a runner on a double steal, and the other one advances', () => {
    let s = place(newGame(), ['a1B', 'a2B', null]);
    s = { ...s, phase: { kind: 'offense' } };
    s = act(s, { type: 'STEAL', from: [1, 0] });
    expect(s.phase.kind).toBe('aim');
    s = act(s, { type: 'AIM', from: 1 });
    const after = act(s, ROLL, 20);
    expect(after.outs).toBe(1);
    expect(after.bases).toEqual([null, 'a1B', null]);
  });

  it('brings the same batter back if a caught stealing ends the inning', () => {
    let s = place(newGame(), ['a1B', null, null], 2);
    const before = s.teams.away.battingIndex;
    s = act(s, { type: 'STEAL', from: [0] });
    s = act(s, ROLL, 20);
    expect(s.half).toBe('bottom');
    expect(s.teams.away.battingIndex).toBe(before);
  });

  it('computes the odds shown for a steal', () => {
    expect(chanceToBeat(5, 20)).toBe(0.25);
    expect(chanceToBeat(5, 15)).toBe(0.5);
    expect(chanceToBeat(5, 10)).toBe(0.75);
    expect(chanceToBeat(10, 10)).toBe(1);
  });
});

// ---------------------------------------------------------------- substitutions

describe('substitutions', () => {
  function atInning(s: GameState, inning: number, half: 'top' | 'bottom', battedAll = true): GameState {
    const next = structuredClone(s);
    next.inning = inning;
    next.half = half;
    for (const side of ['away', 'home'] as const) {
      next.teams[side].runsByInning = Array<number>(inning).fill(0);
      if (battedAll) next.teams[side].lineup.forEach((entry) => (entry.hasBatted = true));
      if (!next.teams[side].pitcherId) throw new Error('no pitcher');
    }
    next.phase = { kind: 'offense' };
    return next;
  }

  it('protects the starter through the 4th unless he gives up 10 runs', () => {
    const s = newGame();
    const noChange = { ...atInning(s, 4, 'top'), phase: { kind: 'pitch' as const } };
    expect(getPrompt(noChange)?.actions).toEqual([ROLL]);

    const fifth = { ...atInning(s, 5, 'top'), phase: { kind: 'pitch' as const } };
    expect(getPrompt(fifth)?.actions).toContainEqual({ type: 'CHANGE_PITCHER', cardId: 'hRP' });

    const shelled = structuredClone(noChange);
    shelled.teams.home.pitching.hSP1.r = 10;
    expect(getPrompt(shelled)?.actions).toContainEqual({ type: 'CHANGE_PITCHER', cardId: 'hRP' });
  });

  it('counts a reliever by the outs he gets, not the inning he came in', () => {
    const s = { ...atInning(newGame(), 5, 'top'), phase: { kind: 'pitch' as const } };
    const after = act(s, { type: 'CHANGE_PITCHER', cardId: 'hRP' });
    expect(after.teams.home.pitching.hRP.outs).toBe(0);
    expect(after.teams.home.pitcherId).toBe('hRP');
    expect(after.teams.home.bullpen).toEqual([]);
    // The IP 1 reliever got the last out of an inning: still fresh the next, until he has 3.
    const withOuts = (outs: number): GameState => ({
      ...after,
      teams: { ...after.teams, home: { ...after.teams.home, pitching: { ...after.teams.home.pitching, hRP: { ...after.teams.home.pitching.hRP, outs } } } },
    });
    expect(currentFatigue(withOuts(1))).toBe(0);
    expect(currentFatigue(withOuts(2))).toBe(0);
    expect(currentFatigue(withOuts(3))).toBe(1);
  });

  it('keeps the bench out until the 7th, or the bottom of the 6th for the home team', () => {
    const s = newGame();
    const canPinchHit = (state: GameState) => getPrompt(state)?.actions.some((a) => a.type === 'PINCH_HIT') ?? false;
    const shortstopUp = (state: GameState) => {
      state.teams.away.battingIndex = 4; // The backup can play short.
      return state;
    };
    expect(canPinchHit(shortstopUp(atInning(s, 6, 'top')))).toBe(false);
    expect(canPinchHit(shortstopUp(atInning(s, 7, 'top')))).toBe(true);
    const bottomSixth = atInning(s, 6, 'bottom');
    bottomSixth.teams.home.battingIndex = 4; // The shortstop is up, and the backup can play short.
    expect(canPinchHit(bottomSixth)).toBe(true);
  });

  it('only allows a pinch hitter the team could still field', () => {
    const s = atInning(newGame(), 7, 'top');
    // The backup only plays short, so he can't replace the catcher who bats first.
    expect(getPrompt(s)?.actions.some((a) => a.type === 'PINCH_HIT')).toBe(false);
    const shortstopUp = structuredClone(s);
    shortstopUp.teams.away.battingIndex = 4;
    expect(getPrompt(shortstopUp)?.actions).toContainEqual({ type: 'PINCH_HIT', cardId: 'aBN' });
  });

  it('puts the pinch hitter in the same batting spot, and the old player is gone', () => {
    const s = atInning(newGame(), 7, 'top');
    s.teams.away.battingIndex = 4;
    const after = act(s, { type: 'PINCH_HIT', cardId: 'aBN' });
    expect(after.teams.away.lineup[4]).toMatchObject({ cardId: 'aBN', slot: 'SS' });
    expect(after.teams.away.bench).toEqual([]);
    expect(lastOf(after, 'pinchHit')).toMatchObject({ inId: 'aBN', outId: 'aSS' });
  });

  it('lets anyone pinch hit for the DH', () => {
    const s = atInning(newGame(), 7, 'top');
    s.teams.away.battingIndex = 8;
    expect(getPrompt(s)?.actions).toContainEqual({ type: 'PINCH_HIT', cardId: 'aBN' });
  });

  /** Top of the 5th with runners on first and third and the home starter still in. */
  function runnersOn(): GameState {
    const s = atInning(newGame(), 5, 'top');
    return { ...s, bases: ['aLF', null, 'aRF'], phase: { kind: 'pitch' } };
  }

  it('charges runners a reliever inherits to the pitcher who put them on', () => {
    let s = act(runnersOn(), { type: 'CHANGE_PITCHER', cardId: 'hRP' });
    expect(s.inheritedRunners).toEqual({ aLF: 'hSP1', aRF: 'hSP1' });
    s = swing(s, 'HR', 'aC');
    expect(s.teams.home.pitching.hSP1.r).toBe(2);
    expect(s.teams.home.pitching.hRP.r).toBe(1);
    expect(s.inheritedRunners).toEqual({});
  });

  it('keeps an inherited runner with the first pitcher through a second change', () => {
    let s = runnersOn();
    const second = pitcher('hRP2', { role: 'Reliever', ip: 1 });
    s = { ...s, cards: { ...s.cards, hRP2: second }, teams: { ...s.teams, home: { ...s.teams.home, bullpen: ['hRP', 'hRP2'] } } };
    s = act(s, { type: 'CHANGE_PITCHER', cardId: 'hRP' });
    s = swing(s, 'SO', 'aC');
    if (s.phase.kind === 'offense') s = act(s, { type: 'PROCEED' }); // No steal.
    s = act(s, { type: 'CHANGE_PITCHER', cardId: 'hRP2' });
    s = swing(s, 'HR', 'a1B');
    expect(s.teams.home.pitching.hSP1.r).toBe(2);
    expect(s.teams.home.pitching.hRP.r).toBe(0);
    expect(s.teams.home.pitching.hRP.outs).toBe(1);
    expect(s.teams.home.pitching.hRP2.r).toBe(1);
  });

  it('charges a batter who reaches on a force of an inherited runner to that runner\'s pitcher', () => {
    let s = act(runnersOn(), { type: 'CHANGE_PITCHER', cardId: 'hRP' });
    s = swing(s, 'GB', 'aC'); // aLF is forced at second.
    s = act(s, ROLL, 1); // No double play: aC is safe at first.
    expect(s.bases[0]).toBe('aC');
    expect(s.inheritedRunners).toEqual({ aC: 'hSP1' });
    s = swing(s, 'HR', 'a1B');
    expect(s.teams.home.pitching.hSP1.r).toBe(2); // aRF, who scored on the grounder, and aC.
    expect(s.teams.home.pitching.hRP.r).toBe(1); // a1B.
  });

  it('forgets an inherited runner once he is out', () => {
    let s = act(runnersOn(), { type: 'CHANGE_PITCHER', cardId: 'hRP' });
    s = swing(s, 'GB', 'aC');
    s = act(s, ROLL, 20); // Double play: aLF and aC are both out.
    expect(s.inheritedRunners).toEqual({});
    expect(s.teams.home.pitching.hSP1.r).toBe(1); // aRF still scored: the double play made only two outs.
    expect(s.teams.home.pitching.hRP.r).toBe(0);
  });

  it('counts doubles and triples on the batting line', () => {
    let s = atInning(newGame(), 5, 'top');
    s = swing(s, '2B', 'aC');
    if (s.phase.kind === 'send') s = act(s, { type: 'SEND', from: [] });
    s = swing(s, '3B', 'a1B');
    expect(s.teams.away.batting.aC).toMatchObject({ h: 1, doubles: 1, triples: 0 });
    expect(s.teams.away.batting.a1B).toMatchObject({ h: 1, doubles: 0, triples: 1 });
  });
});

// ---------------------------------------------------------------- ending a game

describe('ending the game', () => {
  function inning(s: GameState, n: number, half: 'top' | 'bottom', away: number, home: number): GameState {
    const next = structuredClone(s);
    next.inning = n;
    next.half = half;
    next.teams.away.runsByInning = [...Array<number>(n - 1).fill(0), away];
    next.teams.home.runsByInning = [...Array<number>(n - 1).fill(0), home];
    return next;
  }

  it('skips the bottom of the 9th when the home team leads', () => {
    let s = inning(newGame(), 9, 'top', 0, 1);
    s = { ...s, outs: 2 };
    s = swing(s, 'SO', 'aC');
    expect(s.phase).toEqual({ kind: 'over' });
    expect(s.winner).toBe('home');
  });

  it('ends on the spot on a walk-off', () => {
    let s = inning(newGame(), 9, 'bottom', 1, 1);
    s = { ...s, bases: [null, null, 'h3B'] };
    s = swing(s, '1B', 'hC');
    expect(s.phase).toEqual({ kind: 'over' });
    expect(s.winner).toBe('home');
    expect(lastOf(s, 'over').walkoff).toBe(true);
    expect(s.teams.home.lob).toBe(1); // The batter, on first.
  });

  it('counts the runners left on base when the inning ends', () => {
    let s = place(newGame(), ['a1B', 'a2B', null], 2);
    s = swing(s, 'SO', 'aC');
    expect(s.half).toBe('bottom');
    expect(s.teams.away.lob).toBe(2);
    expect(s.teams.home.lob).toBe(0);
  });

  it('leaves the runners behind the winning run on base after a walk-off', () => {
    let s = inning(newGame(), 9, 'bottom', 1, 1);
    s = { ...s, bases: ['h1B', 'h2B', 'h3B'] };
    s = swing(s, '2B', 'hC');
    expect(s.winner).toBe('home');
    expect(runs(s, 'home')).toBe(2);
    expect(s.teams.home.lob).toBe(3); // From second, from first, and the batter.
  });

  it('counts every run on a walk-off homer', () => {
    let s = inning(newGame(), 10, 'bottom', 5, 5);
    s = { ...s, bases: ['h1B', null, 'h3B'] };
    s = swing(s, 'HR', 'hC');
    expect(s.phase).toEqual({ kind: 'over' });
    expect(s.winner).toBe('home');
    expect(runs(s, 'home')).toBe(8);
    expect(s.teams.home.batting.hC).toMatchObject({ hr: 1, r: 1, rbi: 3 });
    expect(s.teams.home.batting.h1B.r).toBe(1);
    expect(s.teams.away.pitching[s.teams.away.pitcherId as string].r).toBe(3);
    expect(s.teams.home.lob).toBe(0);
    // The game ends once, after the last run is in.
    expect(s.log.filter((e) => e.t === 'over')).toHaveLength(1);
    expect(s.log.at(-1)).toMatchObject({ t: 'over', walkoff: true });
  });

  it('goes to extra innings on a tie', () => {
    let s = inning(newGame(), 9, 'bottom', 0, 0);
    s = { ...s, outs: 2 };
    s = swing(s, 'SO', 'hC');
    expect(s.phase.kind).not.toBe('over');
    expect(s.inning).toBe(10);
    expect(s.half).toBe('top');
  });

  it('ends after the bottom of an extra inning with the visitors ahead', () => {
    let s = inning(newGame(), 10, 'bottom', 1, 0);
    s = { ...s, outs: 2 };
    s = swing(s, 'SO', 'hC');
    expect(s.winner).toBe('away');
  });
});

// ---------------------------------------------------------------- pitching decisions

describe('pitching decisions', () => {
  /** A game at a half-inning with the score already up, each starter with the outs he'd have by then. */
  function scoreAt(inning: number, half: 'top' | 'bottom', away: number, home: number, outs = 0): GameState {
    const s = structuredClone(newGame());
    s.inning = inning;
    s.half = half;
    s.outs = outs;
    s.teams.away.runsByInning = [away, ...Array<number>(inning - 1).fill(0)];
    s.teams.home.runsByInning = [home, ...Array<number>(half === 'top' ? inning - 2 : inning - 1).fill(0)];
    s.teams.away.pitching.aSP1.outs = (inning - 1) * 3 + (half === 'bottom' ? outs : 0);
    s.teams.home.pitching.hSP1.outs = (inning - 1) * 3 + (half === 'top' ? outs : 3);
    s.phase = { kind: 'pitch' };
    return s;
  }

  /** Skips ahead to the start of a later half-inning, score unchanged. */
  function skipTo(state: GameState, inning: number, half: 'top' | 'bottom'): GameState {
    const s = structuredClone(state);
    s.inning = inning;
    s.half = half;
    s.outs = 0;
    s.bases = [null, null, null];
    const pad = (row: number[], length: number) => [...row, ...Array<number>(Math.max(0, length - row.length)).fill(0)];
    s.teams.away.runsByInning = pad(s.teams.away.runsByInning, inning);
    s.teams.home.runsByInning = pad(s.teams.home.runsByInning, half === 'top' ? inning - 1 : inning);
    s.atBat = { phUsed: false, pitchingChangeUsed: false };
    s.phase = { kind: 'pitch' };
    return s;
  }

  function changePitcher(s: GameState, cardId: string): GameState {
    if (s.phase.kind === 'offense') s = act(s, { type: 'PROCEED' });
    return act(s, { type: 'CHANGE_PITCHER', cardId });
  }

  function strikeOut(s: GameState, times: number): GameState {
    for (let i = 0; i < times; i++) s = swing(s, 'SO', currentBatterId(s));
    return s;
  }

  function decisions(s: GameState, side: 'away' | 'home', id: string) {
    const { w, l, sv, bs, hld } = s.teams[side].pitching[id];
    return { w, l, sv, bs, hld };
  }

  const NONE = { w: 0, l: 0, sv: 0, bs: 0, hld: 0 };

  it('gives a hold to a reliever who gets outs with the lead and hands it on', () => {
    let s = scoreAt(8, 'bottom', 1, 0);
    s = { ...s, goAhead: { side: 'away', pitcherId: 'aSP1', chargedTo: 'hSP1' } };
    s.cards.aRP2 = pitcher('aRP2', { role: 'Reliever', ip: 1 });
    s.teams.away.bullpen.push('aRP2');
    s = changePitcher(s, 'aRP'); // Up 1 in the 8th.
    s = strikeOut(s, 3);
    s = strikeOut(s, 3);
    s = changePitcher(s, 'aRP2'); // Still up 1 in the 9th.
    s = strikeOut(s, 3);
    expect(s.winner).toBe('away');
    expect(decisions(s, 'away', 'aRP')).toEqual({ ...NONE, hld: 1 });
    expect(decisions(s, 'away', 'aRP2')).toEqual({ ...NONE, sv: 1 });
  });

  it('gives the win to the pitcher of record, the loss to the one charged with the go-ahead run, and the save to the closer', () => {
    let s = scoreAt(9, 'top', 0, 0, 2);
    s = swing(s, 'HR', currentBatterId(s)); // Visitors up 1-0.
    s = strikeOut(s, 1);
    s = changePitcher(s, 'aRP'); // Comes in up 1 for the bottom of the 9th.
    s = strikeOut(s, 3);
    expect(s.winner).toBe('away');
    expect(decisions(s, 'away', 'aSP1')).toEqual({ ...NONE, w: 1 });
    expect(decisions(s, 'home', 'hSP1')).toEqual({ ...NONE, l: 1 });
    expect(decisions(s, 'away', 'aRP')).toEqual({ ...NONE, sv: 1 });
  });

  it("gives a starter's win to the reliever who got the most outs if the starter didn't go five", () => {
    let s = scoreAt(5, 'top', 0, 0, 2); // The visiting starter has 12 outs.
    s.cards.aRP2 = pitcher('aRP2', { role: 'Reliever', ip: 1 });
    s.teams.away.bullpen.push('aRP2');
    s = swing(s, 'HR', currentBatterId(s)); // Visitors up 1-0, with their starter the pitcher of record.
    s = strikeOut(s, 1);
    s = changePitcher(s, 'aRP');
    s = skipTo(s, 9, 'bottom');
    s.teams.away.pitching.aRP.outs = 12; // He pitched the 5th through the 8th.
    s = changePitcher(s, 'aRP2');
    s = strikeOut(s, 3);
    expect(s.winner).toBe('away');
    expect(decisions(s, 'away', 'aSP1')).toEqual(NONE);
    expect(decisions(s, 'away', 'aRP')).toEqual({ ...NONE, w: 1 });
    expect(decisions(s, 'away', 'aRP2')).toEqual({ ...NONE, sv: 1 });
    expect(decisions(s, 'home', 'hSP1')).toEqual({ ...NONE, l: 1 });
  });

  it('charges a blown save, and gives that reliever the win if his team goes back ahead while he is in', () => {
    let s = scoreAt(8, 'bottom', 1, 0);
    s = changePitcher(s, 'aRP'); // Up 1.
    s = swing(s, 'HR', currentBatterId(s)); // Tied 1-1.
    expect(decisions(s, 'away', 'aRP')).toEqual({ ...NONE, bs: 1 });
    s = strikeOut(s, 3);
    s = swing(s, 'HR', currentBatterId(s)); // Visitors up 2-1 in the 9th.
    s = strikeOut(s, 3);
    s = strikeOut(s, 3);
    expect(s.winner).toBe('away');
    expect(decisions(s, 'away', 'aRP')).toEqual({ ...NONE, w: 1, bs: 1 });
    expect(decisions(s, 'away', 'aSP1')).toEqual(NONE);
    expect(decisions(s, 'home', 'hSP1')).toEqual({ ...NONE, l: 1 });
  });

  it('saves a one-out finish if the tying run was on deck when he came in, but not with a bigger lead', () => {
    const finish = (away: number) => {
      let s = place(scoreAt(9, 'bottom', away, 1, 2), ['hLF', 'hCF', null], 2);
      s = { ...s, goAhead: { side: 'away', pitcherId: 'aSP1', chargedTo: 'hSP1' } };
      s = changePitcher(s, 'aRP');
      s = strikeOut(s, 1);
      expect(s.winner).toBe('away');
      return s.teams.away.pitching.aRP.sv;
    };
    expect(finish(5)).toBe(1); // Up 4 with two on: the tying run is on deck.
    expect(finish(6)).toBe(0); // Up 5: it's in the hole.
  });

  it('charges the blown save to the reliever even when the tying run was inherited', () => {
    let s = place(scoreAt(8, 'bottom', 1, 0, 1), [null, 'hLF', null], 1);
    s = changePitcher(s, 'aRP');
    s = swing(s, '2B', currentBatterId(s));
    if (s.phase.kind === 'send') s = act(s, { type: 'SEND', from: [] });
    expect(runs(s, 'home')).toBe(1);
    expect(s.teams.away.pitching.aSP1.r).toBe(1);
    expect(s.teams.away.pitching.aRP).toMatchObject({ r: 0, bs: 1 });
  });

  it('charges no blown save to a reliever who came in up 4 with the bases empty', () => {
    let s = scoreAt(8, 'bottom', 4, 0);
    s = changePitcher(s, 'aRP');
    for (let i = 0; i < 4; i++) s = swing(s, 'HR', currentBatterId(s));
    expect(runs(s, 'home')).toBe(4);
    expect(s.teams.away.pitching.aRP.bs).toBe(0);
  });
});

// ---------------------------------------------------------------- engine guarantees

describe('engine guarantees', () => {
  it('rejects the wrong manager and moves that are not on offer', () => {
    const s = newGame();
    expect(() => applyAction(s, 'away', ROLL)).toThrow(IllegalActionError);
    expect(() => applyAction(s, 'home', { type: 'STEAL', from: [0] })).toThrow(IllegalActionError);
  });

  it('never changes the state it was given', () => {
    const s = newGame();
    const snapshot = JSON.stringify(s);
    applyAction(s, 'home', ROLL);
    expect(JSON.stringify(s)).toBe(snapshot);
  });

  it('survives being saved and reloaded', () => {
    const s = newGame();
    const reloaded = JSON.parse(JSON.stringify(s)) as GameState;
    expect(applyAction(reloaded, 'home', ROLL).state).toEqual(applyAction(s, 'home', ROLL).state);
  });
});
