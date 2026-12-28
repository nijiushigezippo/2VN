import { describe, expect, it } from 'vitest';
import { cameraFor, cameraView } from '../../src/shared/cinematic';
import { renpySourceReadingEnds } from '../../src/shared/reading-pages';
import { closeupConflict } from '../../src/main/layered-analysis';
import { liveProjectSignature } from '../../src/renderer/live-reader';
import { SceneSchema } from '../../src/shared/schema';
import { approveReadingPlan, acceptReadingAsset, getReadingAssetQueue, hasApprovedReadingPlan,
  readingSceneAdmission } from '../../src/shared/reading-flow';
import { buildImagePrompt, createGeneratedAsset, getGenerationContext } from '../../src/shared/visual-workflow';
import { resolveVisualPresentation } from '../../src/shared/visual-shot-resolver';
import { approvedBaseProject, approvedScene, PNG_A } from '../helpers/visual-fixture';

function withCloseup(project: ReturnType<typeof approvedBaseProject>) {
  const closeup = SceneSchema.parse({
    id: 'scene-3950',
    type: 'illustration',
    paragraphStartIdx: 3,
    paragraphEndIdx: 4,
    summary: '特写：钥匙',
    closeup: true,
    closeupFocus: '钥匙',
    cgPresentation: 'closeup',
    prompt: '钥匙放在木桌上，冷光反射，背景虚化',
    promptStatus: 'approved',
    promptVersion: 1,
    evidenceRefs: [{ paragraphId: 'p-3', quote: '第四段。' }],
    narrativeFrame: 'current',
    image: null,
    imageArchive: []
  });
  return { ...project, scenes: [...project.scenes, closeup] };
}

describe('automatic closeups', () => {
  it.each(['unreviewed', 'edited'] as const)('preflights three closeups alongside a complete %s style without granting consent', status => {
    const draft = withCloseup(approvedBaseProject());
    draft.visualStyle = { ...draft.visualStyle, status };
    draft.readingPlan = { ...draft.readingPlan, status: 'draft', startIdx: 0, endIdx: 4 };
    draft.scenes = [0, 1, 2].map(index => ({ ...draft.scenes[0], id: 'scene-' + index,
      paragraphStartIdx: index, paragraphEndIdx: index + 1, promptStatus: 'unreviewed' as const,
      evidenceRefs: [{ paragraphId: 'p-' + index, quote: draft.novel.paragraphs[index].text }] }));
    const before = structuredClone(draft);
    const first = { type: 'scene', id: 'scene-0', kind: 'base' } as const;
    expect(readingSceneAdmission(draft, 0, 4).issues.size).toBe(0);
    expect(getReadingAssetQueue(draft)).toEqual([]);
    expect(() => buildImagePrompt(draft, first)).toThrow(/全书风格尚未审核/);
    const approved = approveReadingPlan(draft, false);
    expect(draft).toEqual(before);
    expect(approved.readingPlan.deferredSceneIds).toBeUndefined();
    expect(approved.readingPlan.closeupVersions).toEqual({ 'scene-0': 1, 'scene-1': 1, 'scene-2': 1 });
    expect(getReadingAssetQueue(approved).filter(row => row.type === 'scene')).toHaveLength(3);
    expect(buildImagePrompt(approved, first).type).toBe('event_cg');
  });

  it('isolates a real preflight error and still blocks rejected and incomplete styles', () => {
    const draft = withCloseup(approvedBaseProject());
    draft.visualStyle = { ...draft.visualStyle, status: 'unreviewed' };
    draft.scenes.push({ ...draft.scenes[0], id: 'scene-2', prompt: '界面包含对话框和选项按钮' });
    const issues = readingSceneAdmission(draft, 0, 4).issues;
    expect([...issues.keys()]).toEqual(['scene-2']);
    expect(issues.get('scene-2')).not.toContain('全书风格');
    const approved = approveReadingPlan(draft, false);
    expect(approved.readingPlan.deferredSceneIds).toEqual(['scene-2']);
    expect(approved.readingPlan.closeupVersions).toEqual({ 'scene-3950': 1 });
    expect(() => approveReadingPlan({ ...draft, visualStyle: { ...draft.visualStyle, status: 'rejected' } })).toThrow(/风格/);
    expect(() => approveReadingPlan({ ...draft, visualStyle: { ...draft.visualStyle, rendering: '' } })).toThrow(/风格/);
  });

  it('is covered by the reading plan and enters the automatic queue', () => {
    let project = approvedBaseProject();
    project = approvedScene(project);
    project = withCloseup(project);
    const approved = approveReadingPlan(project, false);
    expect(approved.readingPlan?.closeupVersions).toEqual({ 'scene-3950': 1 });
    expect(hasApprovedReadingPlan(approved)).toBe(true);
    expect(getReadingAssetQueue(approved)).toContainEqual({ type: 'scene', id: 'scene-3950', kind: 'base' });
  });

  it('allows a window whose only visual plan is a closeup', () => {
    const project = withCloseup(approvedBaseProject());
    const approved = approveReadingPlan(project, false);
    expect(approved.readingPlan?.status).toBe('approved');
    expect(approved.readingPlan?.closeupVersions).toEqual({ 'scene-3950': 1 });
    expect(hasApprovedReadingPlan(approved)).toBe(true);
    expect(getReadingAssetQueue(approved)).toContainEqual({ type: 'scene', id: 'scene-3950', kind: 'base' });
  });

  it('auto-adopts a generated closeup without manual review', () => {
    let project = approvedBaseProject();
    project = approvedScene(project);
    project = withCloseup(project);
    const approved = approveReadingPlan(project, false);
    const target = { type: 'scene' as const, id: 'scene-3950', kind: 'base' as const };
    const asset = createGeneratedAsset(approved, target, PNG_A, '钥匙放在木桌上，冷光反射，背景虚化');
    const result = {
      dataUrl: PNG_A,
      projectId: approved.id,
      targetId: target.id,
      contextToken: getGenerationContext(approved, target),
      kind: 'base',
      asset
    };
    const accepted = acceptReadingAsset(approved, target, result);
    const closeup = accepted.scenes.find(scene => scene.id === 'scene-3950')!;
    expect(closeup.image?.meta?.status).toBe('approved');
    expect(closeup.image?.meta?.approvalMode).toBe('reading-plan');
    const direction = resolveVisualPresentation(accepted, 3, accepted.novel.paragraphs[3].start);
    expect(direction.cg.map(candidate => candidate.scene.id)).toContain('scene-3950');
    expect(direction.cg[0].scene.cgPresentation).toBe('closeup');
  });
});

describe('cinematic inserts', () => {
  it.each([false, true])('leaves the insert on the next page, beat=%s', withBeat => {
    const book = withCloseup(approvedBaseProject('第一段。\n第二段。\n第三段。\n第四段。' +
      '雨落在了窗户上。'.repeat(16)));
    const cg = book.scenes.at(-1)!;
    cg.image = createGeneratedAsset(book, {type:'scene',id:cg.id,kind:'base'}, PNG_A, cg.prompt);
    cg.image.meta!.status = 'approved';
    if (withBeat) cg.closeupBeat = { kind:'clue', origin:'local', score:70, reviewed:true };
    const p = book.novel.paragraphs[3];
    const ends = renpySourceReadingEnds(p.text);
    expect(ends.length).toBeGreaterThan(1);
    expect(resolveVisualPresentation(book, 3, p.start).cg).toHaveLength(1);
    expect(resolveVisualPresentation(book, 3, p.start + ends[0]).cg).toHaveLength(0);
    expect(resolveVisualPresentation(book, 3, p.end).cg).toHaveLength(0);
    expect(resolveVisualPresentation(book, 3, p.start).cg).toHaveLength(1);
  });
  it('separates focus hints, manual crop, approval and live updates', () => {
    const book = withCloseup(approvedBaseProject());
    const cg = book.scenes.at(-1)!;
    const camera = { focusX:.465, focusY:.776, zoom:4.4, fit:'cover', text:'left' } as const;
    cg.image = { dataUrl: PNG_A };
    cg.compositionHint = camera;
    expect(cameraFor(cg).zoom).toBe(1);
    const before = liveProjectSignature(book);
    cg.image.camera = camera;
    expect(liveProjectSignature(book)).not.toBe(before);
    expect(cameraFor(SceneSchema.parse(cg))).toEqual(camera);
    expect(cameraFor(cg, {dataUrl:PNG_A}).zoom).toBe(1);
    const view = cameraView(camera, 4558/2560);
    expect(view.x + camera.focusX * view.w).toBeCloseTo(.7);
    expect(view.y + camera.focusY * view.h).toBeCloseTo(.5);
    expect(cameraView({...camera, fit:'contain'}, .5).h).toBe(1);
    expect(cameraView({...camera, text:'auto'}, 1).side).toBe('top');
    expect(SceneSchema.parse({...cg, compositionHint:{focusX:4}}).compositionHint).toBeUndefined();
  });
  it('requires literal evidence for a prop mentioned only in a comparison', () => {
    expect(closeupConflict('画面中央有两个雪人', '他们像是两个雪人。')).toMatch(/比喻/);
    expect(closeupConflict('画面中央有两个雪人', '广场中堆着两个雪人。')).toBeNull();
  });
});
