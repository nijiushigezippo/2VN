import { describe, it, expect } from 'vitest';
import { validateDialogueCoverage, validateSceneRefs, checkSceneCoverage } from '../../src/shared/coverage';
import { parseNovelText } from '../../src/shared/novel-parser';
import { DialogueLine, Scene } from '../../src/shared/schema';

describe('coverage', () => {
  const novel = parseNovelText('p0\np1\np2\np3\np4', 't', 'utf-8');

  describe('validateDialogueCoverage', () => {
    it('passes complete coverage in order', () => {
      const lines: DialogueLine[] = [
        { paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false },
        { paragraphId: 'p-1', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false },
        { paragraphId: 'p-2', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false }
      ];
      const issues = validateDialogueCoverage(lines, novel, 0, 3);
      expect(issues.length).toBe(0);
    });

    it('finds missing paragraphs', () => {
      const lines: DialogueLine[] = [
        { paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false },
        { paragraphId: 'p-2', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false }
      ];
      const issues = validateDialogueCoverage(lines, novel, 0, 3);
      const missing = issues.filter(i => i.type === 'missing');
      expect(missing.length).toBe(1);
      expect(missing[0].paragraphId).toBe('p-1');
    });

    it('finds duplicate paragraph refs', () => {
      const lines: DialogueLine[] = [
        { paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false },
        { paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false },
        { paragraphId: 'p-1', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false }
      ];
      const issues = validateDialogueCoverage(lines, novel, 0, 2);
      expect(issues.filter(i => i.type === 'duplicate').length).toBe(1);
    });

    it('finds out-of-order refs', () => {
      const lines: DialogueLine[] = [
        { paragraphId: 'p-1', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false },
        { paragraphId: 'p-0', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false }
      ];
      const issues = validateDialogueCoverage(lines, novel, 0, 2);
      expect(issues.filter(i => i.type === 'out_of_order').length).toBe(1);
    });

    it('finds invalid refs outside chunk', () => {
      const lines: DialogueLine[] = [
        { paragraphId: 'p-5', speakerId: null, speakerName: null, emotion: null, isNarration: true, isInternalThought: false }
      ];
      const issues = validateDialogueCoverage(lines, novel, 0, 3);
      expect(issues.filter(i => i.type === 'invalid_ref').length).toBeGreaterThan(0);
    });
  });

  describe('validateSceneRefs', () => {
    it('passes valid scenes', () => {
      const scenes: Scene[] = [
        { id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 3, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: ['char-a'], evidenceRefs: [{ paragraphId: 'p-1', quote: 'test' }], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const issues = validateSceneRefs(scenes, novel, ['char-a']);
      expect(issues.length).toBe(0);
    });

    it('finds invalid character refs', () => {
      const scenes: Scene[] = [
        { id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 2, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: ['char-bad'], evidenceRefs: [], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const issues = validateSceneRefs(scenes, novel, ['char-a']);
      expect(issues.some(i => i.type === 'invalid_ref' && i.message.includes('未知角色'))).toBe(true);
    });

    it('finds invalid paragraph range', () => {
      const scenes: Scene[] = [
        { id: 'scene-1', paragraphStartIdx: 10, paragraphEndIdx: 20, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: [], evidenceRefs: [], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const issues = validateSceneRefs(scenes, novel, []);
      expect(issues.length).toBeGreaterThan(0);
    });

    it('reports zero-length ranges with the correct single-paragraph exclusive end and chunk bounds', () => {
      const rangeNovel = parseNovelText(Array.from({ length: 8 }, (_, index) => `段落${index + 1}`).join('\n'), 't', 'utf-8');
      const scenes: Scene[] = [
        { id: 'scene-0', paragraphStartIdx: 7, paragraphEndIdx: 7, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: [], evidenceRefs: [], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const issues = validateSceneRefs(scenes, rangeNovel, [], { chunkStartIdx: 7, chunkEndIdx: 8 });
      expect(issues).toHaveLength(1);
      expect(issues[0].type).toBe('invalid_range');
      expect(issues[0].range).toMatchObject({ start: 7, end: 7, novelLength: 8, chunkStartIdx: 7, chunkEndIdx: 8 });
      expect(issues[0].message).toContain('paragraphStartIdx=7');
      expect(issues[0].message).toContain('paragraphEndIdx=7');
      expect(issues[0].message).toContain('单段 p-7 应写');
      expect(issues[0].message).toContain('[7,8)');
      expect(issues[0].message).toContain('requestedChunkStart=7');
    });

    it('reports chunk-local zero-based numbering with the actual global chunk IDs', () => {
      const scenes: Scene[] = [
        { id: 'scene-0', paragraphStartIdx: 0, paragraphEndIdx: 2, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: [], evidenceRefs: [], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const issues = validateSceneRefs(scenes, novel, [], { chunkStartIdx: 2, chunkEndIdx: 4 });
      expect(issues).toHaveLength(1);
      expect(issues[0].categories).toContain('outside_chunk');
      expect(issues[0].categories).toContain('global_offset_hint');
      expect(issues[0].message).toContain('本次批次从全局 p-2 开始');
      expect(issues[0].message).toContain('[2,4)');
      expect(issues[0].message).toContain('p-2..p-3');
    });

    it('reports end beyond the novel with the maximum allowed exclusive end', () => {
      const scenes: Scene[] = [
        { id: 'scene-0', paragraphStartIdx: 2, paragraphEndIdx: 9, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: [], evidenceRefs: [], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const issues = validateSceneRefs(scenes, novel, [], { chunkStartIdx: 2, chunkEndIdx: 4 });
      expect(issues[0].categories).toContain('end_outside_novel');
      expect(issues[0].message).toContain('paragraphEndIdx=9');
      expect(issues[0].message).toContain('全书段落总数 5');
      expect(issues[0].message).toContain('end 最大只能等于 5');
      expect(issues[0].message).toContain('[2,4)');
    });
  });

  describe('checkSceneCoverage', () => {
    it('calculates gaps correctly', () => {
      const scenes: Scene[] = [
        { id: 's1', paragraphStartIdx: 1, paragraphEndIdx: 3, summary: '', timeOfDay: '', location: '', lighting: '', composition: '', requiredObjects: [], presentCharacters: [], evidenceRefs: [], inferredAdditions: [], prompt: '', promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null }
      ];
      const result = checkSceneCoverage(scenes, 5);
      expect(result.coveredCount).toBe(2);
      expect(result.gaps.length).toBe(2);
      expect(result.gaps[0]).toEqual({ start: 0, end: 1 });
      expect(result.gaps[1]).toEqual({ start: 3, end: 5 });
    });
  });
});
