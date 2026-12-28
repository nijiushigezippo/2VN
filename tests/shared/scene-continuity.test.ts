import { describe, expect, it } from 'vitest';
import { SceneSchema, VisualStyleSchema, type Project } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import { backgroundContinuityKey, mergeContinuousBackgroundScenes, replaceContinuousBackgroundScenes } from '../../src/shared/scene-continuity';
import { buildEnvironmentPrompt } from '../../src/shared/scene-environment';
import { STYLE } from '../helpers/visual-fixture';

function project(texts: string[]): Project {
  const base = createProject(texts.join('\n'), '场景延续', 'utf-8');
  return { ...base, visualStyle: VisualStyleSchema.parse(STYLE) };
}

const environment = {
  description: '圆桌会议室内部，中央圆桌与办公椅',
  layout: '圆桌位于中央，靠墙有文件柜',
  camera: '平视中景',
  objects: ['圆桌', '办公椅'],
  ambient: '安静',
  timeOfDay: '不明',
  lighting: '室内灯光',
  weather: '不明',
  materials: ['木材'],
  inferredAdditions: [] as string[]
};

function scene(input: { id: string; start: number; end: number; locationId?: string | null;
  location?: string; evidence: { paragraphId: string; quote: string }; withEnvironment?: boolean }) {
  return SceneSchema.parse({
    id: input.id,
    type: 'background',
    paragraphStartIdx: input.start,
    paragraphEndIdx: input.end,
    location: input.location ?? '圆桌会议室',
    locationCanonicalName: input.location ?? '圆桌会议室',
    locationId: input.locationId === undefined ? 'loc-ec0b2a44f1c65619' : input.locationId,
    evidenceRefs: [input.evidence],
    environment: input.withEnvironment ? environment : undefined,
    prompt: input.withEnvironment ? buildEnvironmentPrompt(environment) : '',
    promptStatus: input.withEnvironment ? 'approved' : 'unreviewed',
    promptVersion: input.withEnvironment ? 1 : 0,
    image: null,
    imageArchive: []
  });
}

const texts = [
  '第一天，大家还在会议室。', '一夜过去了。', '梁教授挑选了圆桌会议室接待这两个人。',
  '画龙先到，他站在圆桌会议室里。', '众人陆续落座。', '会议开始了。', '会议继续。', '散会。'
];

describe('continuous background scenes', () => {
  it('merges adjacent scenes of the same location into one', () => {
    const p = project(texts);
    const merged = mergeContinuousBackgroundScenes(p, [
      scene({ id: 'scene-1900', start: 1, end: 2, evidence: { paragraphId: 'p-1', quote: texts[1] } }),
      scene({ id: 'scene-2900', start: 2, end: 3, evidence: { paragraphId: 'p-2', quote: texts[2] } }),
      scene({ id: 'scene-3900', start: 3, end: 4, evidence: { paragraphId: 'p-3', quote: texts[3] } })
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('scene-1900');
    expect(merged[0].paragraphStartIdx).toBe(1);
    expect(merged[0].paragraphEndIdx).toBe(4);
    expect(merged[0].evidenceRefs.map(ref => ref.paragraphId)).toEqual(['p-1', 'p-2', 'p-3']);
  });

  it('keeps scenes separated by a time reset', () => {
    const p = project(texts);
    const merged = mergeContinuousBackgroundScenes(p, [
      scene({ id: 'scene-0900', start: 0, end: 1, evidence: { paragraphId: 'p-0', quote: texts[0] } }),
      scene({ id: 'scene-1900', start: 1, end: 4, evidence: { paragraphId: 'p-1', quote: texts[1] } })
    ]);
    expect(merged).toHaveLength(2);
  });

  it('does not merge different locations or generic names', () => {
    const p = project(texts);
    const merged = mergeContinuousBackgroundScenes(p, [
      scene({ id: 'scene-1900', start: 1, end: 2, evidence: { paragraphId: 'p-1', quote: texts[1] } }),
      scene({ id: 'scene-2900', start: 2, end: 3, locationId: 'loc-other', location: '值班室',
        evidence: { paragraphId: 'p-2', quote: texts[2] } })
    ]);
    expect(merged).toHaveLength(2);
    expect(backgroundContinuityKey(merged[0])).not.toBe(backgroundContinuityKey(merged[1]));
    const generic = mergeContinuousBackgroundScenes(p, [
      scene({ id: 'scene-1900', start: 1, end: 2, locationId: null, location: '房间',
        evidence: { paragraphId: 'p-1', quote: texts[1] } }),
      scene({ id: 'scene-2900', start: 2, end: 3, locationId: null, location: '房间',
        evidence: { paragraphId: 'p-2', quote: texts[2] } })
    ]);
    expect(generic).toHaveLength(2);
  });

  it('keeps the earlier approved prompt and preserves both images', () => {
    const p = project(texts);
    const left = scene({ id: 'scene-1900', start: 1, end: 2, withEnvironment: true,
      evidence: { paragraphId: 'p-1', quote: texts[1] } });
    const right = scene({ id: 'scene-2900', start: 2, end: 3, withEnvironment: true,
      evidence: { paragraphId: 'p-2', quote: texts[2] } });
    left.image = { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' };
    right.image = { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
    const merged = mergeContinuousBackgroundScenes(p, [left, right]);
    expect(merged).toHaveLength(1);
    expect(merged[0].promptStatus).toBe('approved');
    expect(merged[0].promptVersion).toBe(1);
    expect(merged[0].image?.dataUrl).toBe(left.image?.dataUrl);
    expect(merged[0].imageArchive).toHaveLength(1);
  });

  it('joins a re-established location across a blank separator without delaying its original reveal', () => {
    const p = project(['她坐在圆桌会议室。', '　', '圆桌会议室里依然安静。']);
    const left = scene({ id: 'scene-1', start: 0, end: 1, withEnvironment: true,
      evidence: { paragraphId: 'p-0', quote: '圆桌会议室' } });
    const right = scene({ id: 'scene-2', start: 2, end: 3, evidence: { paragraphId: 'p-2', quote: '圆桌会议室' } });
    const merged = mergeContinuousBackgroundScenes(p, [left, right]);
    expect(merged).toEqual([{ ...left, paragraphEndIdx: 3 }]);
    expect(mergeContinuousBackgroundScenes(p, [left, { ...right, prompt: '独立审核的环境提示词',
      promptStatus: 'approved' }])).toHaveLength(2);
    const otherChapter = project(['她坐在圆桌会议室。', '　', '第二章 另一个日子', '圆桌会议室里依然安静。']);
    expect(mergeContinuousBackgroundScenes(otherChapter, [left, { ...right, paragraphEndIdx: 4 }])).toHaveLength(2);
  });

  it('never emits duplicate ids when the same scene is supplied twice', () => {
    const p = project(texts);
    const first = scene({ id: 'scene-1900', start: 1, end: 2, evidence: { paragraphId: 'p-1', quote: texts[1] } });
    const second = scene({ id: 'scene-2900', start: 2, end: 3, evidence: { paragraphId: 'p-2', quote: texts[2] } });
    const replaced = replaceContinuousBackgroundScenes(p, [first, second], [first, second, first, second]);
    expect(replaced.map(item => item.id)).toEqual(['scene-1900']);
    expect(new Set(replaced.map(item => item.id)).size).toBe(replaced.length);
  });

  it('replaces only the supplied candidates', () => {
    const p = project(texts);
    const outside = scene({ id: 'scene-8900', start: 6, end: 8, evidence: { paragraphId: 'p-6', quote: texts[6] } });
    const first = scene({ id: 'scene-1900', start: 1, end: 2, evidence: { paragraphId: 'p-1', quote: texts[1] } });
    const second = scene({ id: 'scene-2900', start: 2, end: 3, evidence: { paragraphId: 'p-2', quote: texts[2] } });
    const replaced = replaceContinuousBackgroundScenes(p, [outside, first, second], [first, second]);
    expect(replaced.map(item => item.id)).toEqual(['scene-1900', 'scene-8900']);
    expect(replaced[0].paragraphEndIdx).toBe(3);
  });
});
