import { describe, expect, it } from 'vitest';
import { castForBeat, type Actor } from '../../src/main/renpy/stage';

describe('reading stage', () => {
  function speak(cast: Actor[], ordinal: number, characterId: string, continuous = true) {
    return castForBeat(cast, { ordinal, continuous, narration: null }, { characterId, lastLine: ordinal });
  }

  it('keeps slots stable, limits visible actors and drops the least recent speaker', () => {
    let stage: Actor[] = [];
    for (const [i, id] of ['A', 'B', 'C', 'A', 'D'].entries()) stage = speak(stage, i, id);
    expect(stage.map(actor => actor.characterId)).toEqual(['A', 'D', 'C']);
    expect(speak(stage, 5, 'E', false)).toEqual([{ characterId: 'E', lastLine: 5 }]);
  });

  it('uses only recent speakers, clears on exit, long narration or unbound dialogue', () => {
    const stage = speak([], 1, 'A');
    const beat = (narration: string | null, ordinal = 2) => castForBeat(stage, { ordinal, continuous: true, narration });
    expect(beat('她点点头。')).toEqual(stage);
    expect(beat('她点点头。', 4)).toEqual([]);
    expect(beat('她离开房间。')).toEqual([]);
    expect(beat('门外的长街空无一人。'.repeat(4))).toEqual([]);
    expect(beat(null)).toEqual([]);
  });
});
