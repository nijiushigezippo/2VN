import { describe, expect, it } from 'vitest';
import { approveReadingPlan, getReadingAssetQueue } from '../../src/shared/reading-flow';
import { SceneSchema } from '../../src/shared/schema';
import type { Project } from '../../src/shared/schema';
import { baseProject, approvedScene, approvedStyle, designedCharacter, PNG_A, withCharacter } from '../helpers/visual-fixture';

function lines(count: number): string {
  return Array.from({ length: count }, (_, index) => `第 ${index} 段。`).join('\n');
}

function runwayProject(): Project {
  let project = withCharacter(baseProject(lines(120).replace("第 1 段。","林溪说：“走吧。”")) as Project);
  project = approvedStyle(project);
  project = designedCharacter(project, 'char-a');
  const template = approvedScene(project).scenes[0];
  const scenes = Array.from({ length: 12 }, (_, index) => {
    const start = index * 10;
    return SceneSchema.parse({
      ...template,
      id: `scene-${index + 1}`,
      paragraphStartIdx: start,
      paragraphEndIdx: start + 2,
      location: `地点${index + 1}`,
      locationCanonicalName: `地点${index + 1}`,
      evidenceRefs: [{ paragraphId: `p-${start}`, quote: `第 ${start} 段。` }],
      image: null,
      imageArchive: []
    });
  });
  project = {
    ...project,
    scenes,
    readingPlan: {
      status: 'draft', startIdx: 0, endIdx: 120, styleVersion: project.visualStyle.version,
      designVersions: {}, sceneVersions: {}, autoContinue: true, paused: false, approvedAt: null
    }
  };
  return approveReadingPlan(project, false);
}

describe('background runway', () => {
  it('backfills authorized missed portraits and closeups without crossing the lookahead or explicit scope', () => {
    const project = runwayProject();
    project.scenes = project.scenes.map((s, i) => ({ ...s, presentCharacters: i ? [] : ['char-a'] }));
    const closeup = SceneSchema.parse({ id: 'scene-950', type: 'illustration', closeup: true,
      paragraphStartIdx: 2, paragraphEndIdx: 3, prompt: '桌上钥匙的特写，窗边侧光' });
    project.scenes.push(closeup, { ...closeup, id: 'scene-951', paragraphStartIdx: 100, paragraphEndIdx: 101 });
    const approved = approveReadingPlan(project);
    const queue = getReadingAssetQueue(approved, 60);
    expect(queue.filter(t => t.type === 'character').map(t => t.id)).toEqual(['char-a']);
    expect(queue.some(t => t.id === closeup.id)).toBe(true);
    expect(queue.some(t => t.id === 'scene-951')).toBe(false);
    expect(getReadingAssetQueue(approved, 60, 80).some(t => t.id === closeup.id || t.id === 'char-a')).toBe(false);
    const skipped = approveReadingPlan(project, false, [closeup.id]);
    expect(getReadingAssetQueue(skipped, 60).some(t => t.id === closeup.id)).toBe(false);
  });

  it('queues at least ten backgrounds ahead before any portrait', () => {
    const project = runwayProject();
    const queue = getReadingAssetQueue(project);
    const backgrounds = queue.filter(target => target.type === 'scene');
    expect(backgrounds).toHaveLength(12);
    expect(queue.slice(0, 10).every(target => target.type === 'scene')).toBe(true);
    // 第 90 段的场景远在 20 段默认窗口之外，也必须在冗余队列里。
    expect(backgrounds.some(target => target.id === 'scene-10')).toBe(true);
    const firstPortrait = queue.findIndex(target => target.type === 'character');
    expect(firstPortrait).toBeGreaterThanOrEqual(10);
  });

  it('keeps an explicit window queue unchanged', () => {
    const queue = getReadingAssetQueue(runwayProject(), 0, 2);
    expect(queue).toEqual([
      { type: 'scene', id: 'scene-1', kind: 'base' },
      { type: 'character', id: 'char-a', kind: 'base' }
    ]);
  });

  it('queues grounded flashbacks beyond the old limit and backfills after a jump', () => {
    const source = Array.from({ length: 60 }, (_, index) => index === 0 ? '50年前，地点1。'
      : index === 20 ? '回到现在。地点11。'
        : index === 22 ? '我走进地点12。'
          : index < 20 ? '地点' + (Math.floor(index / 2) + 1) + '。' : '地点11。');
    const project = approvedStyle(baseProject(source.join('\n')));
    const template = approvedScene(project).scenes[0];
    project.scenes = Array.from({ length: 12 }, (_, index) => {
      const start = index * 2;
      return SceneSchema.parse({ ...template, id: 'scene-' + (index + 1),
        paragraphStartIdx: start, paragraphEndIdx: start + 1,
        location: '地点' + (index + 1), presentCharacters: [],
        image: index === 1 || index === 2 ? { dataUrl: PNG_A } : null,
        narrativeFrame: index < 10 ? 'flashback' : 'current',
        evidenceRefs: [{ paragraphId: 'p-' + start, quote: index ? source[start] : '错误的旧引文' }] });
    });
    project.readingPlan = { ...project.readingPlan, status: 'draft', startIdx: 0, endIdx: source.length };
    const approved = approveReadingPlan(project);
    expect(getReadingAssetQueue(approved).map(task => task.id))
      .toEqual(['scene-4', 'scene-5', 'scene-6', 'scene-7', 'scene-8', 'scene-9', 'scene-10', 'scene-11', 'scene-12']);
    expect(getReadingAssetQueue(approved, 10).map(task => task.id))
      .toEqual(['scene-6', 'scene-7', 'scene-8', 'scene-9', 'scene-10', 'scene-11', 'scene-12', 'scene-4', 'scene-5']);
    expect(getReadingAssetQueue(approved, 10, 13).map(task => task.id)).toEqual(['scene-6', 'scene-7']);
  });
});
