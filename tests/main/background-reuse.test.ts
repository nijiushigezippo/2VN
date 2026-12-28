import { describe, expect, it } from 'vitest';
import { generateImageAsset } from '../../src/main/image-pipeline';
import { backgroundProfileFingerprint, deriveBackgroundIdentity } from '../../src/shared/background-reuse';
import { acceptReadingAsset, adoptReusableReadingBackgrounds, approveReadingPlan, getReadingAssetQueue } from '../../src/shared/reading-flow';
import { packBackgroundImages } from '../../src/shared/background-storage';
import { createProject, validateProject } from '../../src/shared/project-utils';
import { AppSettingsSchema, SceneSchema, validateProjectImport, type Project } from '../../src/shared/schema';
import { buildEnvironmentPrompt } from '../../src/shared/scene-environment';
import { createRenpyStory } from '../../src/main/renpy/story';
import { reportSceneAssetIssue, sceneAssetIssue, sceneReusesAsset } from '../../src/shared/scene-asset-quality';
import { applyGeneratedAsset, confirmSceneAsset, getReadableSceneImage } from '../../src/shared/visual-workflow';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXl8AAAAASUVORK5CYII=', 'base64');
function setup(names = ['林家书房', '林家书房', '林家书房'], times = ['白天', '白天', '白天']) {
  const project = createProject(names.map(name => `打开${name}的门，左边是木书架，右边是木桌。`).join('\r\n'), '背景复用');
  Object.assign(project.visualStyle, {
    status: 'approved', rendering: '细腻水彩', palette: '暖棕', genre: '日常',
    era: '近代', region: '江南', lighting: '柔和', texture: '纸面', negativePrompt: '水印'
  });
  project.scenes = names.map((name, index) => {
    const environment = {
      description: `木陈设组成的空间，视角 ${index}`, layout: '左侧木书架，右侧木桌', camera: '平视中景',
      objects: ['木书架', '木桌'], ambient: '安静', timeOfDay: times[index],
      lighting: times[index] === '夜间' ? '灯光' : '自然光', weather: '无', materials: ['木材'], inferredAdditions: []
    };
    return SceneSchema.parse({
      id: `scene-${index}`, location: name, paragraphStartIdx: index, paragraphEndIdx: index + 1,
      promptStatus: 'approved', prompt: buildEnvironmentPrompt(environment),
      evidenceRefs: [{ paragraphId: `p-${index}`, quote: name }], environment,
      backgroundVisual: { layoutFacts: ['书架在左', '桌子在右'], environmentState: '完好', visibleObjects: ['木书架', '木桌'],
        timeOfDay: times[index], weather: environment.weather, lighting: environment.lighting, camera: environment.camera }
    });
  });
  const settings = AppSettingsSchema.parse({ schemaVersion: 1, imageProvider: { enabled: true, protocol: 'comfyui' } });
  let calls = 0;
  let imageBytes = png;
  let reject = false;
  let blocked: Promise<void> | null = null;
  const json = (value: unknown) => new Response(JSON.stringify(value));
  const fetchFn: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/prompt') {
      const id = `test-${++calls}`;
      if (blocked) await blocked;
      return reject ? new Response('test failed', { status: 503 }) : json({ prompt_id: id });
    }
    if (path.startsWith('/history/')) {
      const id = path.split('/').at(-1)!;
      return json({ [id]: { outputs: { '51': { images: [{ filename: 'sample.png', subfolder: '', type: 'output' }] } },
        status: { status_str: 'success', completed: true } } });
    }
    if (path === '/view') return new Response(imageBytes, { headers: { 'Content-Type': 'image/png' } });
    throw new Error(`Unexpected request ${path}`);
  };
  return {
    project, settings, callCount: () => calls, fail: (value: boolean) => { reject = value; },
    hold: (promise: Promise<void>) => { blocked = promise; },
    setImage: (image: Buffer) => { imageBytes = image; },
    run: (index: number, fresh = false, signal = new AbortController().signal, snapshot = project) =>
      generateImageAsset(snapshot, { type: 'scene', id: `scene-${index}` }, settings, '', {
        requestId: `test-${index}`, fetchFn, fresh
      }, signal),
    approve: (index: number, result: Awaited<ReturnType<typeof generateImageAsset>>) => {
      project.scenes[index].image = { ...result.asset, meta: { ...result.asset.meta!, status: 'approved' } };
    }
  };
}

describe('background variants through the existing ComfyUI provider', () => {
  it('submits one image for three grounded occurrences and packs duplicate image bytes once', async () => {
    const fixture = setup();
    const outcomes = [];
    for (let index = 0; index < 3; index++) {
      const result = await fixture.run(index);
      outcomes.push(result.backgroundOutcome);
      fixture.approve(index, result);
    }
    expect(outcomes).toEqual(['generated', 'reused', 'reused']);
    expect(fixture.callCount()).toBe(1);
    expect(new Set(fixture.project.scenes.map(scene => deriveBackgroundIdentity(fixture.project, scene)?.locationId)).size).toBe(1);
    const disk = packBackgroundImages(fixture.project);
    expect(JSON.stringify(disk).match(/data:image\/png/g)).toHaveLength(1);
    expect(validateProjectImport(disk)).toEqual(validateProject(fixture.project));
  });

  it('keeps day and night distinct, reuses the previous day, and respects fresh and review state', async () => {
    const fixture = setup(undefined, ['白天', '夜间', '白天']);
    const first = await fixture.run(0);
    fixture.approve(0, first);
    fixture.approve(1, await fixture.run(1));
    expect((await fixture.run(2)).reusedFromSceneId).toBe('scene-0');
    expect(fixture.callCount()).toBe(2);
    expect((await fixture.run(2, true)).backgroundOutcome).toBe('generated');
    expect(fixture.project.scenes[0].image?.meta?.id).toBe(first.asset.meta?.id);
    fixture.project.scenes[0].promptStatus = 'edited';
    expect((await fixture.run(2)).backgroundOutcome).toBe('generated');
    expect(fixture.callCount()).toBe(4);
  });

  it('keeps generic and similarly named physical spaces distinct', async () => {
    const fixture = setup(['卧室', '卧室', '乔家卧室']);
    for (let index = 0; index < 3; index++) fixture.approve(index, await fixture.run(index));
    expect(fixture.callCount()).toBe(3);
  });

  it('groups the queue and binds sibling scenes locally before native export', async () => {
    const fixture = setup();
    const project = approveReadingPlan(fixture.project, false);
    expect(getReadingAssetQueue(project).map(target => target.id)).toEqual(['scene-0']);
    const result = await fixture.run(0, false, undefined, project);
    fixture.approve(0, result);
    project.scenes[0].image = fixture.project.scenes[0].image;
    const adopted = adoptReusableReadingBackgrounds(project, backgroundProfileFingerprint(fixture.settings.imageProvider));
    expect(adopted.hits).toBe(2);
    expect(getReadingAssetQueue(adopted.project)).toEqual([]);
    expect(fixture.callCount()).toBe(1);
    const story = createRenpyStory(adopted.project, 'visual');
    expect(story.assets.filter(asset => asset.kind === 'background' &&
      asset.sourceRefs.some(ref => ref.sourceId.startsWith('scene-')))).toHaveLength(1);
    expect(story.fullText).toBe(project.novel.fullText);
  });

  it('quarantines all references across save/reopen and reuses one manually approved replacement', async () => {
    const fixture = setup();
    const profile = backgroundProfileFingerprint(fixture.settings.imageProvider);
    const target = { type: 'scene', id: 'scene-0', kind: 'base' } as const;
    const plan = approveReadingPlan(fixture.project, false);
    const old = await fixture.run(0, false, undefined, plan);
    const approved = acceptReadingAsset(plan, target, old);
    const shared = adoptReusableReadingBackgrounds(approved, profile).project;
    expect(sceneReusesAsset(shared, old.asset)).toHaveLength(3);

    const quarantine = reportSceneAssetIssue(shared, 'scene-1', 'ui_contamination', '右下有姓名栏');
    const reopened = validateProject(packBackgroundImages(quarantine));
    expect(reopened.novel.fullText).toBe(plan.novel.fullText);
    expect(reopened.scenes.map(scene => scene.image)).toEqual([null, null, null]);
    expect(reopened.scenes.every(scene => scene.imageArchive[0].meta?.status === 'approved')).toBe(true);
    expect(sceneAssetIssue(reopened, old.asset)).toMatchObject({ type: 'ui_contamination', note: '右下有姓名栏' });
    expect(reopened.scenes.map(scene => getReadableSceneImage(reopened, scene))).toEqual([null, null, null]);
    expect(getReadingAssetQueue(reopened)).toEqual([]);
    expect(adoptReusableReadingBackgrounds(reopened, profile).hits).toBe(0);
    expect(() => applyGeneratedAsset(reopened, target, old)).toThrow(/标记异常/);
    expect(createRenpyStory(reopened, 'visual').assets.some(asset => asset.dataUrl === old.dataUrl)).toBe(false);

    fixture.setImage(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
    const next = await fixture.run(0, true, undefined, reopened);
    expect(() => acceptReadingAsset(reopened, target, next)).toThrow(/候选图/);
    const candidate = applyGeneratedAsset(reopened, target, next);
    expect(getReadableSceneImage(candidate, candidate.scenes[0])).toBeNull();
    expect(adoptReusableReadingBackgrounds(candidate, profile).hits).toBe(0);
    const manual = confirmSceneAsset(candidate, target.id);
    const reassigned = adoptReusableReadingBackgrounds(manual, profile);
    expect(reassigned.hits).toBe(2);
    expect(reassigned.project.scenes.map(scene => scene.image?.dataUrl)).toEqual(Array(3).fill(next.dataUrl));
    expect(fixture.callCount()).toBe(2);
  });

  it('joins matching work, isolates projects, cancels a follower and permits retry after failure', async () => {
    const fixture = setup();
    let release!: () => void;
    fixture.hold(new Promise<void>(resolve => { release = resolve; }));
    const first = fixture.run(0);
    const second = fixture.run(1);
    const cancelling = new AbortController();
    const cancelled = fixture.run(2, false, cancelling.signal);
    cancelling.abort();
    await expect(cancelled).rejects.toThrow(/取消/);
    const separate = fixture.run(0, false, undefined, { ...fixture.project, id: 'other-project' } as Project);
    release();
    expect((await first).backgroundOutcome).toBe('generated');
    expect((await second).backgroundOutcome).toBe('joined');
    expect((await separate).backgroundOutcome).toBe('generated');
    expect(fixture.callCount()).toBe(2);
    fixture.fail(true);
    await expect(fixture.run(0)).rejects.toThrow();
    fixture.fail(false);
    expect((await fixture.run(0)).backgroundOutcome).toBe('generated');
    expect(fixture.callCount()).toBe(4);
  });
});
