import { describe, expect, it } from 'vitest';
import type { ImageTarget } from '../../src/shared/schema';
import {
  CharacterSchema,
  validateProjectImport
} from '../../src/shared/schema';
import { validateProject } from '../../src/shared/project-utils';
import {
  applyDesignProposal,
  applyGeneratedAsset,
  applyStyleProposal,
  approveCharacterDesign,
  approveVisualStyle,
  attachImportedCharacterAsset,
  buildAssetPrompt,
  buildImagePrompt,
  confirmCharacterAsset,
  createGeneratedAsset,
  getGenerationBlockReason,
  getGenerationContext,
  getReadablePortrait,
  normalizeImageTarget,
  resolveApprovedBase,
  resolveApprovedReference,
  updateCharacterDesign,
  updateVisualStyle
} from '../../src/shared/visual-workflow';
import {
  addApprovedExpression,
  approvedBaseProject,
  approvedScene,
  approvedStyle,
  baseProject,
  designedCharacter,
  freshDesignProposal,
  freshStyleProposal,
  PNG_A,
  PNG_B,
  PNG_C,
  reviseStyle,
  STYLE,
  testCutout,
  withCharacter,
  DESIGN
} from '../helpers/visual-fixture';

describe('visual schema compatibility', () => {
  it('loads an old schemaVersion 1 project without visual fields and keeps legacy images readable', () => {
    const old = baseProject() as unknown as Record<string, any>;
    delete old.visualStyle;
    old.characters = [{
      id: 'char-a',
      name: '旧角色',
      basePortrait: { dataUrl: PNG_A },
      expressionPortraits: { happy: { dataUrl: PNG_B } }
    }];

    const parsed = validateProjectImport(JSON.parse(JSON.stringify(old)));
    expect(parsed.visualStyle).toEqual({
      genre: '', era: '', region: '', rendering: '', palette: '', lighting: '',
      texture: '', negativePrompt: '', notes: '', status: 'unreviewed', version: 0,
      evidenceParagraphIds: [], sourceDescription: ''
    });
    const character = parsed.characters[0];
    expect(character.visualDesign.status).toBe('unreviewed');
    expect(character.visualDesign.version).toBe(0);
    expect(character.referenceImages).toEqual({ front: null, side: null, back: null, face: null });
    expect(character.posePortraits).toEqual({});
    expect(character.readingPose).toBe('base');
    expect(character.assetArchive).toEqual([]);
    expect(() => validateProject(parsed)).not.toThrow();
    expect(getReadablePortrait(parsed, character, 'happy')?.dataUrl).toBe(PNG_B);
    expect(getReadablePortrait(parsed, character, 'neutral')?.dataUrl).toBe(PNG_A);
  });

  it('does not use a stale new-format asset in the reader but still shows data-only legacy assets', () => {
    const project = validateProjectImport({
      ...baseProject(),
      visualStyle: { status: 'approved', version: 1, rendering: '水彩', genre: '古风' },
      characters: [CharacterSchema.parse({
        id: 'char-a',
        name: '甲',
        basePortrait: {
          dataUrl: PNG_A,
          meta: { id: 'stale-base', kind: 'base', status: 'unreviewed', styleVersion: 1, designVersion: 0 }
        },
        expressionPortraits: { happy: { dataUrl: PNG_B } }
      })]
    });
    const character = project.characters[0];
    expect(getReadablePortrait(project, character, 'happy')?.dataUrl).toBe(PNG_B);
    expect(getReadablePortrait(project, character, 'neutral')).toBeNull();
  });
});

describe('review gates', () => {
  it('resets approval and increments versions on content edits', () => {
    const start = withCharacter(baseProject());
    expect(() => approveVisualStyle(start)).toThrow(/呈现方式/);

    const drafted = updateVisualStyle(start, { rendering: '水彩', genre: '古风' });
    expect(drafted.visualStyle.status).toBe('unreviewed');
    expect(drafted.visualStyle.version).toBe(1);
    const approved = approveVisualStyle(drafted);
    expect(approved.visualStyle.status).toBe('approved');

    const edited = updateVisualStyle(approved, { palette: '青蓝' });
    expect(edited.visualStyle.status).toBe('unreviewed');
    expect(edited.visualStyle.version).toBe(2);
    expect(() => updateVisualStyle(approved, { status: 'approved' })).toThrow(/审核函数/);

    const styled = approvedStyle(start);
    const blankDesign = styled.characters[0];
    expect(() => approveCharacterDesign(styled, blankDesign.id)).toThrow(/立绘提示词/);
    const faceHairOnly = updateCharacterDesign(styled, blankDesign.id, { face: DESIGN.face, hair: DESIGN.hair });
    expect(approveCharacterDesign(faceHairOnly, blankDesign.id).characters[0].visualDesign.status).toBe('approved');

    const detailed = updateCharacterDesign(styled, blankDesign.id, DESIGN);
    expect(detailed.characters[0].visualDesign.status).toBe('unreviewed');
    expect(detailed.characters[0].visualDesign.version).toBe(1);
    const designApproved = approveCharacterDesign(detailed, blankDesign.id);
    expect(designApproved.characters[0].visualDesign.status).toBe('approved');
    const designEdited = updateCharacterDesign(designApproved, blankDesign.id, { clothing: '红色衣裙' });
    expect(designEdited.characters[0].visualDesign.status).toBe('unreviewed');
    expect(designEdited.characters[0].visualDesign.version).toBe(2);
    expect(() => updateCharacterDesign(designApproved, blankDesign.id, { version: 9 })).toThrow(/审核函数/);
  });

  it('requires an approved whole-book style before approving a character design', () => {
    const project = withCharacter(baseProject());
    expect(() => approveCharacterDesign(updateCharacterDesign(project, 'char-a', DESIGN), 'char-a'))
      .toThrow(/全书风格/);
  });

  it('never lets AI proposals approve themselves or bump their own versions', () => {
    const project = approvedStyle(withCharacter(baseProject()));
    const styleResult = applyStyleProposal(project, freshStyleProposal(project, { rendering: '油画' }));
    expect(styleResult.visualStyle.status).toBe('unreviewed');
    expect(styleResult.visualStyle.version).toBe(project.visualStyle.version + 1);

    const designResult = applyDesignProposal(project, freshDesignProposal(project, 'char-a', DESIGN));
    expect(designResult.characters[0].visualDesign.status).toBe('unreviewed');
    expect(designResult.characters[0].visualDesign.version).toBe(1);
  });

  it('rejects stale style and design proposals instead of silently overwriting', () => {
    const project = approvedStyle(withCharacter(baseProject()));
    const styleProposal = freshStyleProposal(project, { rendering: '油画' });
    expect(() => applyStyleProposal(project, { ...styleProposal, sourceVersion: 0 })).toThrow(/过期/);
    const designProposal = freshDesignProposal(project, 'char-a', DESIGN);
    expect(() => applyDesignProposal(project, { ...designProposal, styleVersion: 0 })).toThrow(/过期/);
    expect(() => applyDesignProposal(project, { ...designProposal, projectId: 'proj-other' })).toThrow(/其他项目/);
  });

  it('rejects proposals with missing or malformed review-context tokens', () => {
    const project = approvedStyle(withCharacter(baseProject()));
    const styleProposal = freshStyleProposal(project, { notes: 'AI 备注' });
    expect(() => applyStyleProposal(project, { ...styleProposal, reviewContextToken: '' })).toThrow(/过期/);
    expect(() => applyStyleProposal(project, { ...styleProposal, reviewContextToken: 'bogus' })).toThrow(/过期/);

    const designProposal = freshDesignProposal(project, 'char-a', { designNotes: 'AI 设计备注' });
    expect(() => applyDesignProposal(project, { ...designProposal, reviewContextToken: '' })).toThrow(/过期/);
    // 跨 scope 的令牌也算不匹配：风格令牌不能冒充设计令牌。
    expect(() => applyDesignProposal(project, {
      ...designProposal,
      reviewContextToken: styleProposal.reviewContextToken
    })).toThrow(/过期/);
  });

  it('rejects a pending style proposal after a notes-only edit instead of overwriting the new notes', () => {
    const project = approvedStyle(withCharacter(baseProject()));
    const pending = freshStyleProposal(project, { notes: 'AI 备注 A' });
    const notesEdited = updateVisualStyle(project, { notes: '用户新备注 B' });
    expect(notesEdited.visualStyle.version).toBe(project.visualStyle.version);
    expect(notesEdited.visualStyle.status).toBe('approved');

    expect(() => applyStyleProposal(notesEdited, pending)).toThrow(/过期/);
    expect(notesEdited.visualStyle.notes).toBe('用户新备注 B');
  });

  it('rejects a pending design proposal after style-only or design-only notes edits', () => {
    const start = designedCharacter(approvedStyle(withCharacter(baseProject())));
    const pending = freshDesignProposal(start, 'char-a', { designNotes: 'AI 设计备注' });

    const styleNotesEdited = updateVisualStyle(start, { notes: '用户新的风格备注' });
    expect(styleNotesEdited.visualStyle.version).toBe(start.visualStyle.version);
    expect(() => applyDesignProposal(styleNotesEdited, pending)).toThrow(/过期/);
    expect(styleNotesEdited.characters[0].visualDesign.designNotes).toBe(DESIGN.designNotes);

    const designNotesEdited = updateCharacterDesign(start, 'char-a', { designNotes: '用户新的设计备注' });
    expect(designNotesEdited.characters[0].visualDesign.version).toBe(start.characters[0].visualDesign.version);
    expect(() => applyDesignProposal(designNotesEdited, pending)).toThrow(/过期/);
    expect(designNotesEdited.characters[0].visualDesign.designNotes).toBe('用户新的设计备注');
  });

  it('rejects pending style and design proposals after same-length middle notes edits', () => {
    const baseNotes = `${'a'.repeat(3000)}OLD${'z'.repeat(3000)}`;
    const editedNotes = `${'a'.repeat(3000)}NEW${'z'.repeat(3000)}`;
    expect(editedNotes.length).toBe(baseNotes.length);

    const styleStart = updateVisualStyle(approvedStyle(withCharacter(baseProject())), { notes: baseNotes });
    const pendingStyle = freshStyleProposal(styleStart, { notes: baseNotes });
    const styleEdited = updateVisualStyle(styleStart, { notes: editedNotes });
    expect(styleEdited.visualStyle.version).toBe(styleStart.visualStyle.version);
    expect(styleEdited.visualStyle.status).toBe('approved');
    expect(() => applyStyleProposal(styleEdited, pendingStyle)).toThrow(/过期/);
    expect(styleEdited.visualStyle.notes).toBe(editedNotes);

    const freshStyle = freshStyleProposal(styleEdited, { notes: editedNotes });
    const appliedStyle = applyStyleProposal(styleEdited, freshStyle);
    expect(appliedStyle.visualStyle.notes).toBe(editedNotes);
    expect(appliedStyle.visualStyle.status).toBe('approved');
    expect(appliedStyle.visualStyle.version).toBe(styleEdited.visualStyle.version);

    const designStart = updateCharacterDesign(designedCharacter(approvedStyle(withCharacter(baseProject()))), 'char-a', { designNotes: baseNotes });
    const pendingDesign = freshDesignProposal(designStart, 'char-a', { designNotes: baseNotes });
    const designEdited = updateCharacterDesign(designStart, 'char-a', { designNotes: editedNotes });
    expect(designEdited.characters[0].visualDesign.version).toBe(designStart.characters[0].visualDesign.version);
    expect(designEdited.characters[0].visualDesign.status).toBe('approved');
    expect(() => applyDesignProposal(designEdited, pendingDesign)).toThrow(/过期/);
    expect(designEdited.characters[0].visualDesign.designNotes).toBe(editedNotes);

    const freshDesign = freshDesignProposal(designEdited, 'char-a', { designNotes: editedNotes });
    const appliedDesign = applyDesignProposal(designEdited, freshDesign);
    expect(appliedDesign.characters[0].visualDesign.designNotes).toBe(editedNotes);
    expect(appliedDesign.characters[0].visualDesign.status).toBe('approved');
    expect(appliedDesign.characters[0].visualDesign.version).toBe(designEdited.characters[0].visualDesign.version);
  });

  it('applies a fresh notes-only style proposal without touching approval, versions, images, cutouts or consent', () => {
    const project = addApprovedExpression(approvedBaseProject());
    const baseId = project.characters[0].basePortrait?.meta?.id;
    const cutout = project.characters[0].expressionPortraits.happy?.cutout?.dataUrl;
    const context = getGenerationContext(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    });
    const proposal = freshStyleProposal(project, { notes: 'AI 仅备注变化' });

    const applied = applyStyleProposal(project, proposal);
    expect(applied.visualStyle.notes).toBe('AI 仅备注变化');
    expect(applied.visualStyle.status).toBe('approved');
    expect(applied.visualStyle.version).toBe(project.visualStyle.version);
    const character = applied.characters[0];
    expect(resolveApprovedBase(applied, character)?.meta?.id).toBe(baseId);
    expect(getReadablePortrait(applied, character, 'happy')?.cutout?.dataUrl).toBe(cutout);
    expect(getGenerationContext(applied, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    })).toBe(context);
    expect(applied.readingPlan).toEqual(project.readingPlan);
  });

  it('applies a fresh notes-only design proposal without touching approval, versions, images, cutouts or consent', () => {
    const project = addApprovedExpression(approvedBaseProject());
    const baseId = project.characters[0].basePortrait?.meta?.id;
    const cutout = project.characters[0].expressionPortraits.happy?.cutout?.dataUrl;
    const context = getGenerationContext(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    });
    const proposal = freshDesignProposal(project, 'char-a', { designNotes: 'AI 仅设计备注变化' });

    const applied = applyDesignProposal(project, proposal);
    expect(applied.characters[0].visualDesign.designNotes).toBe('AI 仅设计备注变化');
    expect(applied.characters[0].visualDesign.status).toBe('approved');
    expect(applied.characters[0].visualDesign.version).toBe(project.characters[0].visualDesign.version);
    const character = applied.characters[0];
    expect(resolveApprovedBase(applied, character)?.meta?.id).toBe(baseId);
    expect(getReadablePortrait(applied, character, 'happy')?.cutout?.dataUrl).toBe(cutout);
    expect(getGenerationContext(applied, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    })).toBe(context);
    expect(applied.readingPlan).toEqual(project.readingPlan);
  });

  it('still invalidates approval and bumps versions for real visual/provenance changes', () => {
    const project = addApprovedExpression(approvedBaseProject());
    const styleProposal = freshStyleProposal(project, { rendering: '厚涂油画质感' });
    const styleApplied = applyStyleProposal(project, styleProposal);
    expect(styleApplied.visualStyle.status).toBe('unreviewed');
    expect(styleApplied.visualStyle.version).toBe(project.visualStyle.version + 1);
    expect(getReadablePortrait(styleApplied, styleApplied.characters[0], 'happy')).toBeNull();

    const designProposal = freshDesignProposal(project, 'char-a', { clothing: '深红色斗篷' });
    const designApplied = applyDesignProposal(project, designProposal);
    expect(designApplied.characters[0].visualDesign.status).toBe('unreviewed');
    expect(designApplied.characters[0].visualDesign.version).toBe(project.characters[0].visualDesign.version + 1);
    expect(resolveApprovedBase(designApplied, designApplied.characters[0])).toBeNull();

    const provenanceProposal = freshStyleProposal(project, { sourceDescription: '仅来源说明变化' });
    const provenanceApplied = applyStyleProposal(project, provenanceProposal);
    expect(provenanceApplied.visualStyle.status).toBe('unreviewed');
    expect(provenanceApplied.visualStyle.version).toBe(project.visualStyle.version + 1);
  });
});

describe('generation prompts and gates', () => {
  it('sends one portrait layout while keeping the wardrobe layers and original design notes separate', () => {
    const initial = approvedBaseProject();
    const project = { ...initial, visualStyle: { ...initial.visualStyle,
      rendering: '冷峻写实；环境中景、人物半身和物证特写交替呈现' } };
    const target = { type: 'character', id: 'char-a', kind: 'base' } as const;
    const design = project.characters[0].visualDesign;
    design.clothing = '藏青外套，内搭浅灰衬衫';
    design.designNotes = '原文另有站姿与坐姿，后续再核对';
    const prompt = buildImagePrompt(project, target);
    expect(prompt.positive).toMatch(/^纯白色 #FFFFFF 背景上的一张单人上半身肖像.*只出现一次/u);
    expect(prompt.positive).toContain('藏青外套，内搭浅灰衬衫');
    expect(prompt.positive).not.toMatch(/交替呈现|物证特写|后续再核对|三视图/u);
    expect(prompt.negative).toContain('角色设定表');
    design.body = '纤瘦匀称，站姿挺直；坐姿端正，持纸朗读时前倾';
    expect(getGenerationBlockReason(project, target)).toMatch(/体型.*固定状态/u);
  });

  it('uses approved style, source facts and detailed design instead of a forced anime template', () => {
    const project = approvedBaseProject();
    const basePrompt = buildAssetPrompt(project, { type: 'character', id: 'char-a', kind: 'base' });
    expect(basePrompt).toContain('水彩与细腻数字绘画结合');
    expect(basePrompt).toContain('浅蓝色衣裙，乌黑长发');
    expect(basePrompt).toContain('清秀柔和的脸型，杏眼');
    expect(basePrompt).toContain('原文事实优先');
    expect(basePrompt).not.toMatch(/动漫/);
    expect(basePrompt).not.toContain('（尚未填写视觉风格）');

    const expressionPrompt = buildAssetPrompt(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    });
    expect(expressionPrompt).toContain('只把面部表情改为“高兴”');
    expect(expressionPrompt).toContain('保持同一角色的脸型');
    // DESIGN.avoid 是用户明确声明的负向意图，只进入 negative；程序不再无条件拼接通用伤疤/轮椅模板。
    expect(expressionPrompt).not.toContain('不要添加原文未提及的伤疤');
    expect(buildImagePrompt(project, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy'
    }).negative).toContain('不要添加原文未提及的伤疤');
    expect(expressionPrompt).not.toMatch(/犯罪记录|疾病|轮椅|纹身/);
    expect(expressionPrompt).not.toMatch(/动漫/);
  });

  it('applies the common style to scenes and blocks unapproved scene prompts', () => {
    const project = approvedScene(approvedStyle(withCharacter(baseProject())));
    const prompt = buildAssetPrompt(project, { type: 'scene', id: 'scene-1' });
    expect(prompt).toContain('场景背景：');
    expect(prompt).toContain('全书统一视觉风格：');
    expect(prompt).toContain('水彩与细腻数字绘画结合');
    expect(prompt).not.toMatch(/动漫/);

    const unreviewed = {
      ...project,
      scenes: project.scenes.map(scene => ({ ...scene, promptStatus: 'unreviewed' as const }))
    };
    expect(getGenerationBlockReason(unreviewed, { type: 'scene', id: 'scene-1' })).toContain('场景提示词');
    expect(() => buildAssetPrompt(unreviewed, { type: 'scene', id: 'scene-1' })).toThrow(/场景提示词/);
  });

  it('reports actionable reasons for every unfinished gate', () => {
    const blank = withCharacter(baseProject());
    expect(getGenerationBlockReason(blank, { type: 'character', id: 'char-a', kind: 'base' })).toContain('全书风格');
    const styled = approvedStyle(blank);
    expect(getGenerationBlockReason(styled, { type: 'character', id: 'char-a', kind: 'base' })).toContain('角色视觉设计');
    const designed = designedCharacter(styled);
    expect(getGenerationBlockReason(designed, { type: 'character', id: 'char-a', kind: 'base' })).toBeNull();
    expect(getGenerationBlockReason(designed, { type: 'character', id: 'char-a', kind: 'expression', expression: 'happy' }))
      .toContain('基准图');
    const withBase = approvedBaseProject();
    expect(getGenerationBlockReason(withBase, {
      type: 'character', id: 'char-a', kind: 'expression', expression: 'happy', reference: 'front'
    })).toContain('正面参考图');
  });

  it('normalizes legacy targets and rejects invalid combinations', () => {
    expect(normalizeImageTarget({ type: 'character', id: 'char-a', expression: 'happy' }).kind).toBe('expression');
    expect(normalizeImageTarget({ type: 'character', id: 'char-a' }).kind).toBe('base');
    expect(normalizeImageTarget({ type: 'scene', id: 'scene-1' }).kind).toBe('base');
    expect(() => normalizeImageTarget({ type: 'scene', id: 'scene-1', kind: 'face' })).toThrow(/场景/);
    expect(() => normalizeImageTarget({ type: 'character', id: 'char-a', kind: 'pose' })).toThrow(/姿态/);
    expect(() => normalizeImageTarget({ type: 'character', id: 'char-a', kind: 'base', reference: 'front' })).toThrow(/参考图/);
    expect(() => normalizeImageTarget({ type: 'character', id: 'char-a', kind: 'front', expression: 'happy' })).toThrow(/表情/);
  });
});

describe('asset versioning, replacement and stale results', () => {
  it('keeps an old confirmed base usable while a replacement is pending, then switches only after confirmation', () => {
    let project = addApprovedExpression(approvedBaseProject());
    const character = project.characters[0];
    const oldBaseId = character.basePortrait!.meta!.id;
    expect(getReadablePortrait(project, character, 'happy')?.dataUrl).toBe(PNG_B);

    const target: ImageTarget = { type: 'character', id: 'char-a', kind: 'base' };
    const replacement = createGeneratedAsset(project, target, PNG_C, '替换基准图提示词');
    replacement.cutout = testCutout(PNG_C);
    project = applyGeneratedAsset(project, target, {
      dataUrl: PNG_C,
      projectId: project.id,
      targetId: 'char-a',
      contextToken: getGenerationContext(project, target),
      kind: 'base',
      asset: replacement
    });
    expect(project.characters[0].basePortrait?.meta?.status).toBe('unreviewed');
    expect(resolveApprovedBase(project, project.characters[0])?.meta?.id).toBe(oldBaseId);
    expect(getReadablePortrait(project, project.characters[0], 'happy')?.dataUrl).toBe(PNG_B);

    project = confirmCharacterAsset(project, 'char-a', 'base');
    const newBase = project.characters[0].basePortrait!;
    expect(newBase.meta?.status).toBe('approved');
    expect(newBase.meta?.id).not.toBe(oldBaseId);
    expect(project.characters[0].assetArchive.some(entry =>
      entry.kind === 'base' && entry.asset.meta?.id === oldBaseId && entry.asset.meta?.status === 'approved'
    )).toBe(true);
    expect(project.characters[0].expressionPortraits.happy?.dataUrl).toBe(PNG_B);
    expect(getReadablePortrait(project, project.characters[0], 'happy')?.dataUrl).toBe(PNG_C);

    const confirmedAgain = confirmCharacterAsset(project, 'char-a', 'base');
    expect(confirmedAgain.characters[0].basePortrait?.meta?.id).toBe(newBase.meta?.id);
  });

  it('invalidates dependent approvals after style or design edits while retaining the image data', () => {
    const baseProjectWithAssets = addApprovedExpression(approvedBaseProject());
    const styleEdited = reviseStyle(baseProjectWithAssets);
    expect(styleEdited.characters[0].expressionPortraits.happy?.dataUrl).toBe(PNG_B);
    expect(getReadablePortrait(styleEdited, styleEdited.characters[0], 'happy')).toBeNull();
    expect(getGenerationBlockReason(styleEdited, { type: 'character', id: 'char-a', kind: 'base' })).toContain('全书风格');
    expect(() => confirmCharacterAsset(styleEdited, 'char-a', 'expression', 'happy')).toThrow(/全书风格/);
    const styleReapproved = approveVisualStyle(styleEdited);
    expect(() => confirmCharacterAsset(styleReapproved, 'char-a', 'expression', 'happy')).toThrow(/基准图/);

    const designEdited = updateCharacterDesign(baseProjectWithAssets, 'char-a', { clothing: '深红斗篷' });
    expect(designEdited.characters[0].expressionPortraits.happy?.dataUrl).toBe(PNG_B);
    expect(resolveApprovedBase(designEdited, designEdited.characters[0])).toBeNull();
    expect(getReadablePortrait(designEdited, designEdited.characters[0], 'happy')).toBeNull();
    expect(() => confirmCharacterAsset(designEdited, 'char-a', 'base')).toThrow(/角色视觉设计尚未审核通过/);
    const designReapproved = approveCharacterDesign(designEdited, 'char-a');
    expect(() => confirmCharacterAsset(designReapproved, 'char-a', 'base')).toThrow(/版本已过期/);
  });

  it('rejects generation results whose context became stale or whose target does not match', () => {
    let project = approvedBaseProject();
    const target: ImageTarget = { type: 'character', id: 'char-a', kind: 'expression', expression: 'happy' };
    const asset = createGeneratedAsset(project, target, PNG_B, '表情提示词');
    asset.cutout = testCutout(PNG_B);
    const result = {
      dataUrl: PNG_B,
      projectId: project.id,
      targetId: 'char-a',
      contextToken: getGenerationContext(project, target),
      kind: 'expression',
      expression: 'happy' as const,
      asset
    };
    const changed = updateCharacterDesign(project, 'char-a', { clothing: '深红斗篷' });
    expect(() => applyGeneratedAsset(changed, target, result)).toThrow(/过期/);
    expect(changed.characters[0].expressionPortraits.happy).toBeUndefined();

    expect(() => applyGeneratedAsset(project, target, { ...result, targetId: 'char-b' })).toThrow(/目标/);
    expect(() => applyGeneratedAsset(project, target, { ...result, kind: 'pose' })).toThrow(/类型/);
    expect(() => applyGeneratedAsset(project, target, { ...result, expression: 'sad' })).toThrow(/表情槽位/);
  });

  it('labels imported user images as draft with current source versions and only approves on explicit confirmation', () => {
    let project = approvedBaseProject();
    project = attachImportedCharacterAsset(project, 'char-a', 'base', PNG_B);
    expect(project.characters[0].basePortrait?.meta?.status).toBe('unreviewed');
    expect(project.characters[0].basePortrait?.meta?.styleVersion).toBe(project.visualStyle.version);
    expect(project.characters[0].basePortrait?.meta?.designVersion).toBe(project.characters[0].visualDesign.version);
    expect(resolveApprovedReference(project, project.characters[0], 'base')?.dataUrl).toBe(PNG_A);

    project = confirmCharacterAsset(project, 'char-a', 'base');
    expect(project.characters[0].basePortrait?.meta?.status).toBe('approved');
    expect(project.characters[0].basePortrait?.dataUrl).toBe(PNG_B);
  });

  it('reads an approved expression, then the selected pose, then the base', () => {
    let project = addApprovedExpression(approvedBaseProject());
    expect(getReadablePortrait(project, project.characters[0], 'happy')?.dataUrl).toBe(PNG_B);

    const poseTarget: ImageTarget = { type: 'character', id: 'char-a', kind: 'pose', pose: 'sitting' };
    const poseAsset = createGeneratedAsset(project, poseTarget, PNG_C, '坐姿提示词');
    poseAsset.cutout = testCutout(PNG_C);
    project = applyGeneratedAsset(project, poseTarget, {
      dataUrl: PNG_C,
      projectId: project.id,
      targetId: 'char-a',
      contextToken: getGenerationContext(project, poseTarget),
      kind: 'pose',
      pose: 'sitting',
      asset: poseAsset
    });
    project = confirmCharacterAsset(project, 'char-a', 'pose', 'sitting');
    project = {
      ...project,
      characters: project.characters.map(character => character.id === 'char-a'
        ? { ...character, readingPose: 'sitting' as const }
        : character)
    };
    expect(getReadablePortrait(project, project.characters[0], 'neutral')?.dataUrl).toBe(PNG_C);
    expect(getReadablePortrait(project, project.characters[0], 'happy')?.dataUrl).toBe(PNG_B);
    expect(() => validateProjectImport(project)).not.toThrow();
    expect(project.characters[0].posePortraits.sitting?.meta?.status).toBe('approved');
  });
});
