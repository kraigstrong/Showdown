import { describe, expect, it } from 'vitest';
import type { GameState } from '../engine';
import { battingRows } from './describe';

describe('box score', () => {
  it('lists each pinch hitter right under the player he replaced', () => {
    const s = {
      teams: { away: { battersUsed: ['c', 'ss', 'lf', 'ph1', 'ph2', 'ph3'] } },
      log: [
        { t: 'pinchHit', inId: 'ph1', outId: 'ss', side: 'away' },
        { t: 'pinchHit', inId: 'ph2', outId: 'c', side: 'away' },
        // A pinch hitter for the pinch hitter.
        { t: 'pinchHit', inId: 'ph3', outId: 'ph1', side: 'away' },
        { t: 'pinchHit', inId: 'other', outId: 'c', side: 'home' },
      ],
    } as unknown as GameState;
    expect(battingRows(s, 'away')).toEqual([
      { id: 'c', pinchHitter: false },
      { id: 'ph2', pinchHitter: true },
      { id: 'ss', pinchHitter: false },
      { id: 'ph1', pinchHitter: true },
      { id: 'ph3', pinchHitter: true },
      { id: 'lf', pinchHitter: false },
    ]);
  });
});
