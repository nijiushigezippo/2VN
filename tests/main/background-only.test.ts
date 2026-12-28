import { describe, expect, it, vi } from 'vitest';
import { generateImageAsset } from '../../src/main/image-pipeline';
import { AppSettingsSchema, CharacterSchema, ProjectSchema, SceneSchema, MOSS_EDIT_DEFAULT_CONFIG } from '../../src/shared/schema';
import type { Project, SceneEnvironment } from '../../src/shared/schema';
import { createProject } from '../../src/shared/project-utils';
import {
  applyGeneratedAsset,
  buildAssetPrompt,
  buildImagePrompt,
  confirmSceneAsset,
  createGeneratedAsset,
  getReadableSceneImage
} from '../../src/shared/visual-workflow';
import { buildScenePrompt } from '../../src/shared/prompts';
import { effectiveSceneBackgroundPrompt, sceneBackgroundKeyDigest } from '../../src/shared/scene-environment';
import { approvedStyle, baseProject, PNG_A, PNG_B, STYLE, withCharacter } from '../helpers/visual-fixture';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

function json(body: unknown) {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

function settings() {
  return AppSettingsSchema.parse({
    schemaVersion: 1,
    imageProvider: {
      enabled: true,
      protocol: 'openai-images',
      baseUrl: 'https://images.example.com/v1',
      model: 'fixture-image',
      timeoutMs: 5000,
      comfyuiReference: MOSS_EDIT_DEFAULT_CONFIG
    }
  });
}

function pureEnvironment(description: string, patch: Partial<SceneEnvironment> = {}): SceneEnvironment {
  return {
    description,
    layout: '院落由前景向深处展开，门墙与地面形成稳定纵深',
    camera: '平视中景广角，前景干净，为人物立绘保留空间',
    objects: ['木门', '院墙', '石阶'],
    ambient: '午后安静温暖',
    timeOfDay: '午后',
    lighting: '柔和自然光',
    weather: '晴',
    materials: ['木材', '青石'],
    inferredAdditions: [],
    ...patch
  };
}

const backgroundPrompt = '场景背景：午后的安静院落，木门与院墙围绕，光线柔和。纯环境空镜。';

function pairProject(): Project {
  let project = withCharacter(approvedStyle(baseProject('第一段，林溪穿过林家院落。\n第二段，她在门边停下。\n第三段，远处传来风声。\n第四段，林家院落重新安静下来。')));
  const scenes = [
    SceneSchema.parse({
      id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 2,
      summary: '林溪穿过安静院落', location: '林家院落', timeOfDay: '午后', lighting: '柔和自然光',
      evidenceRefs: [{ paragraphId: 'p-0', quote: '林家院落' }],
      composition: '林溪站在前景，背后是木门', requiredObjects: ['木门', '石阶'],
      presentCharacters: ['char-a'],
      prompt: backgroundPrompt, promptStatus: 'approved', promptVersion: 2, type: 'background',
      environment: pureEnvironment('午后的安静院落，木门与院墙围绕')
    }),
    SceneSchema.parse({
      id: 'scene-2', paragraphStartIdx: 2, paragraphEndIdx: 4,
      summary: '风声过后院落安静', location: '林家院落', timeOfDay: '午后', lighting: '柔和自然光',
      evidenceRefs: [{ paragraphId: 'p-3', quote: '林家院落' }],
      composition: '林溪在门边停留', requiredObjects: ['院墙'],
      presentCharacters: ['char-a'],
      prompt: backgroundPrompt, promptStatus: 'approved', promptVersion: 3, type: 'background',
      environment: pureEnvironment('午后的安静院落，木门与院墙围绕')
    })
  ];
  project = { ...project, scenes };
  // 作为捐赠者的 scene-1 需要一张已确认、与当前环境/风格匹配的背景图。
  const donorAsset = createGeneratedAsset(project, { type: 'scene', id: 'scene-1' }, PNG_A, backgroundPrompt);
  project.scenes[0].image = donorAsset;
  return confirmSceneAsset(project, 'scene-1');
}

function cloneProject(project: Project): Project {
  return ProjectSchema.parse(JSON.parse(JSON.stringify(project)));
}

describe('background-only provider boundary', () => {
  it('keeps reported meeting-room narrative metadata out of the displayed/actual background prompt', async () => {
    const novel = [
      '散会后会议室只剩白景玉、女助理和梁教授。',
      '梁教授查看优秀警察资料，打量女助理并点名要她加入特案组。',
      '白景玉随后介绍她叫苏眉及其黑客与计算机背景。'
    ].join('\n');
    let project = approvedStyle(createProject(novel, '会议室回归', 'utf-8'), {
      notes: '笔记中的人物：白景玉穿OL制服，苏眉抱文件，不得进入背景'
    });
    project = {
      ...project,
      characters: [
        CharacterSchema.parse({ id: 'char-baijingyu', name: '白景玉', aliases: [], appearanceFacts: [], visualSuggestions: [] }),
        CharacterSchema.parse({ id: 'char-sumei', name: '苏眉', aliases: [], appearanceFacts: [], visualSuggestions: [] }),
        CharacterSchema.parse({ id: 'char-liangshuye', name: '梁教授', aliases: [], appearanceFacts: [], visualSuggestions: [] })
      ]
    };
    const environment = pureEnvironment('冬季会议室室内，长桌与电脑、文件占据主要空间', {
      objects: ['长桌', '电脑', '文件', '投影幕'],
      ambient: '散会后的会议室安静而温暖',
      timeOfDay: '冬季白天',
      lighting: '室内暖光',
      weather: '室外寒冷不明',
      materials: ['木质长桌', '金属设备', '纸张']
    });
    const scene = SceneSchema.parse({
      id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 3,
      summary: '散会后会议室只剩白景玉、女助理和梁教授；梁教授查看优秀警察资料，打量女助理并点名要她加入特案组，白景玉介绍苏眉的黑客背景。',
      location: '会议室', timeOfDay: '冬季', lighting: '室内暖光',
      composition: '梁教授、白景玉和女助理围在电脑前，苏眉抱文件站立',
      requiredObjects: ['电脑', '文件', 'OL白领制服', '丝巾'],
      presentCharacters: ['char-baijingyu', 'char-sumei', 'char-liangshuye'],
      evidenceRefs: [
        { paragraphId: 'p-0', quote: '散会后会议室只剩白景玉、女助理和梁教授。' },
        { paragraphId: 'p-1', quote: '梁教授查看优秀警察资料，打量女助理并点名要她加入特案组。' },
        { paragraphId: 'p-2', quote: '白景玉随后介绍她叫苏眉及其黑客与计算机背景。' }
      ],
      inferredAdditions: [],
      environment,
      prompt: '',
      promptStatus: 'approved',
      promptVersion: 1,
      type: 'background'
    });
    scene.prompt = buildScenePrompt(scene);
    project = { ...project, scenes: [scene] };

    // 叙事元数据仍属于选角/故事层，不需要从场景中清除。
    expect(project.scenes[0].summary).toContain('白景玉');
    expect(project.scenes[0].presentCharacters).toEqual(['char-baijingyu', 'char-sumei', 'char-liangshuye']);
    expect(project.scenes[0].requiredObjects).toContain('OL白领制服');
    expect(project.novel.paragraphs.map(paragraph => paragraph.text)).toEqual(novel.split('\n'));

    // 展示层与请求层共用同一个纯环境提示词。
    const displayed = buildScenePrompt(project.scenes[0]);
    expect(displayed).toContain('电脑');
    expect(displayed).toContain('文件');
    expect(displayed).not.toContain('白景玉');
    expect(displayed).not.toContain('苏眉');
    expect(displayed).not.toContain('梁教授');
    expect(displayed).not.toContain('char-');
    expect(displayed).not.toContain('场景插画');
    expect(displayed).not.toContain('制服');
    expect(displayed).not.toContain('丝巾');
    expect(displayed).not.toContain('围在电脑前');
    expect(displayed).not.toContain('抱文件');

    const actualPrompt = buildAssetPrompt(project, { type: 'scene', id: scene.id });
    expect(actualPrompt).toContain(displayed);
    expect(actualPrompt).toContain('电脑');
    expect(actualPrompt).toContain('文件');
    expect(actualPrompt).not.toContain('白景玉');
    expect(actualPrompt).not.toContain('苏眉');
    expect(actualPrompt).not.toContain('梁教授');
    expect(actualPrompt).not.toContain('char-');
    expect(actualPrompt).not.toContain('制服');
    expect(actualPrompt).not.toContain('丝巾');
    expect(actualPrompt).not.toContain(STYLE.notes);
    expect(actualPrompt).not.toContain('笔记中的人物');
    // 人物/界面/文字排除只进入 negative，正向保持纯画面文本。
    const spec = buildImagePrompt(project, { type: 'scene', id: scene.id });
    expect(actualPrompt).toBe(spec.positive);
    expect(actualPrompt).not.toMatch(/对话框|对话文字|立绘|UI|字幕|人物剪影/);
    expect(spec.negative).toContain('人物、人物剪影、可识别人形');
    expect(spec.negative).toContain('对话框');
    expect(spec.negative).toContain('文字、水印');

    const bodies: any[] = [];
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] });
    });
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: scene.id },
      settings(),
      'image-key',
      { requestId: 'req-meeting', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].prompt).toBe(actualPrompt);
    expect(bodies[0].prompt).not.toContain('白景玉');
    expect(bodies[0].prompt).not.toContain('char-');
    expect(bodies[0].prompt).not.toContain('制服');
    expect(bodies[0].prompt).not.toContain('场景插画');
    expect(result.asset.meta?.prompt).toBe(actualPrompt);
    expect(result.targetId).toBe('scene-1');
    expect(result.kind).toBe('base');
  });
});

describe('raw provider boundary matches contamination validation', () => {
  function boundarySceneProject(options: { prompt?: string; environmentDescription?: string }): Project {
    const project = approvedStyle(baseProject('第一段，窗外下着雨。\n第二段，房间里安静下来。'));
    project.characters = [
      CharacterSchema.parse({ id: 'char-liang', name: '梁教授', aliases: [] })
    ];
    const environment = pureEnvironment(
      options.environmentDescription ?? '安静的会议室，长桌与文件占据主要空间',
      { objects: ['长桌', '文件', '投影幕'], materials: ['木质长桌', '纸张'] }
    );
    const scene = SceneSchema.parse({
      id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 2,
      summary: '会议结束后的会议室', location: '会议室', timeOfDay: '午后', lighting: '室内暖光',
      composition: '长桌位于画面中部', requiredObjects: ['长桌', '文件'],
      presentCharacters: ['char-liang'],
      prompt: options.prompt ?? '场景背景：安静的会议室，长桌与文件整齐摆放。',
      promptStatus: 'approved', promptVersion: 1, type: 'background',
      environment
    });
    return { ...project, scenes: [scene] };
  }

  it.each([
    ['Chinese ASCII-comma prompt bypass', { prompt: '无人物,梁教授站立' }, true],
    ['Chinese ASCII-comma environment bypass', { environmentDescription: '无人物,梁教授站立' }, false],
    ['English person prompt leak', { prompt: '场景背景：no people, a man standing at the desk' }, true],
    ['English person environment leak', { environmentDescription: 'no people, a man standing at the desk' }, false]
  ] as const)('rejects %s before any provider HTTP', (_label, options, promptIsContaminated) => {
    const project = boundarySceneProject(options);
    const scene = project.scenes[0];
    expect(() => buildAssetPrompt(project, { type: 'scene', id: scene.id })).toThrow();
    if (promptIsContaminated) {
      expect(() => effectiveSceneBackgroundPrompt(project, scene)).toThrow();
    }
    const fetchFn = vi.fn();
    return expect(generateImageAsset(
      project,
      { type: 'scene', id: scene.id },
      settings(),
      'image-key',
      { requestId: 'req-negation', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    )).rejects.toThrow(/角色名|人物动作|场景环境|场景背景提示词/).then(() => {
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });

  it('lets UI layout metadata reach the image provider but still blocks actual people', async () => {
    const project = boundarySceneProject({
      prompt: '场景背景：安静的会议室，长桌与文件整齐摆放。画面下方预留对话框区域，左侧与下方保留立绘和对话空间。'
    });
    const scene = project.scenes[0];
    scene.environment = {
      ...scene.environment!,
      camera: '平视中景广角，小院门位于画面右侧，左侧与下方保留立绘和对话空间',
      layout: '为底部对话框留白，前景干净'
    };
    expect(() => effectiveSceneBackgroundPrompt(project, scene)).not.toThrow();
    const prompt = buildAssetPrompt(project, { type: 'scene', id: scene.id });
    const spec = buildImagePrompt(project, { type: 'scene', id: scene.id });
    // 旧版绑定版式句只在生成投影中忽略，正向不得再出现 UI 词；已审核字段保持原样。
    expect(prompt).not.toMatch(/对话框|对话文字|立绘|UI|字幕/);
    expect(prompt).toContain('安静的会议室');
    expect(spec.negative).toContain('对话框');
    expect(scene.prompt).toContain('画面下方预留对话框区域');
    expect(scene.environment?.camera).toContain('左侧与下方保留立绘和对话空间');

    const bodies: any[] = [];
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] });
    });
    await generateImageAsset(
      project,
      { type: 'scene', id: scene.id },
      settings(),
      'image-key',
      { requestId: 'req-layout', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].prompt).toBe(prompt);

    for (const environmentDescription of ['人物对话', '二人对话', '两个男子正在对话', '站着交谈', '围桌对话']) {
      const blocked = boundarySceneProject({ environmentDescription });
      expect(() => buildAssetPrompt(blocked, { type: 'scene', id: blocked.scenes[0].id })).toThrow();
      const blockedFetch = vi.fn();
      await expect(generateImageAsset(
        blocked,
        { type: 'scene', id: blocked.scenes[0].id },
        settings(),
        'image-key',
        { requestId: 'req-layout-blocked', fetchFn: blockedFetch as typeof fetch },
        new AbortController().signal
      )).rejects.toThrow(/人物动作|场景环境|角色名/);
      expect(blockedFetch).not.toHaveBeenCalled();
    }
  });
});

describe('conservative same-environment background reuse', () => {
  it('reuses a current approved background without any provider request and keeps recipient metadata/archive correct', async () => {
    const project = pairProject();
    const recipient = project.scenes.find(scene => scene.id === 'scene-2')!;
    const donor = project.scenes.find(scene => scene.id === 'scene-1')!;
    expect(getReadableSceneImage(project, donor)?.dataUrl).toBe(PNG_A);

    const fetchFn = vi.fn();
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-reuse', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );

    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.dataUrl).toBe(PNG_A);
    expect(result.reusedFromSceneId).toBe('scene-1');
    expect(result.asset.meta?.status).toBe('unreviewed');
    expect(result.asset.meta?.styleVersion).toBe(project.visualStyle.version);
    expect(result.asset.meta?.promptVersion).toBe(recipient.promptVersion);
    expect(result.asset.meta?.sceneKey).toBe(sceneBackgroundKeyDigest(recipient));
    expect(result.asset.meta?.reusedFromSceneId).toBe('scene-1');
    // 复用没有新的生图请求，保留原始图像的提示词与模板版本。
    expect(result.asset.meta?.prompt).toBe(donor.image?.meta?.prompt);
    expect(result.asset.meta?.promptTemplateVersion).toBe(donor.image?.meta?.promptTemplateVersion);

    let applied = applyGeneratedAsset(project, { type: 'scene', id: 'scene-2' }, result);
    // 复用不会自动审批：接收方仍需用户确认后才可读。
    expect(getReadableSceneImage(applied, applied.scenes[1])).toBeNull();
    applied = confirmSceneAsset(applied, 'scene-2');

    const reopened = ProjectSchema.parse(JSON.parse(JSON.stringify(applied)));
    const reopenedRecipient = reopened.scenes.find(scene => scene.id === 'scene-2')!;
    const reopenedDonor = reopened.scenes.find(scene => scene.id === 'scene-1')!;
    expect(getReadableSceneImage(reopened, reopenedRecipient)?.dataUrl).toBe(PNG_A);
    expect(reopenedRecipient.image?.meta?.sceneKey).toBe(sceneBackgroundKeyDigest(reopenedRecipient));
    expect(reopenedRecipient.image?.meta?.reusedFromSceneId).toBe('scene-1');
    expect(reopenedRecipient.image?.meta?.promptVersion).toBe(recipient.promptVersion);
    expect(reopenedDonor.image?.dataUrl).toBe(PNG_A);
    expect(reopenedDonor.image?.meta?.reusedFromSceneId).toBeUndefined();
  });

  const changes: Array<[string, (scene: Project['scenes'][number], project: Project) => void]> = [
    ['timeOfDay', scene => { scene.environment = { ...scene.environment!, timeOfDay: '夜晚' }; }],
    ['ambient state', scene => { scene.environment = { ...scene.environment!, ambient: '入夜后紧张压抑' }; }],
    ['lighting', scene => { scene.environment = { ...scene.environment!, lighting: '清冷月光' }; }],
    ['weather', scene => { scene.environment = { ...scene.environment!, weather: '雪' }; }],
    ['environment objects', scene => { scene.environment = { ...scene.environment!, objects: [...scene.environment!.objects, '盆栽'] }; }],
    ['layout', scene => { scene.environment = { ...scene.environment!, layout: '院墙改为低矮花架，空间纵深不同' }; }],
    ['prompt', scene => { scene.prompt = '场景背景：安静的院落，木门与院墙保持原样。纯环境空镜。'; }],
    ['approved style', (_scene, project) => {
      project.visualStyle = { ...project.visualStyle, palette: '暖金与深红', version: project.visualStyle.version + 1, status: 'approved' };
    }]
  ];

  it.each(changes)('does not reuse when %s changes', async (_label, mutate) => {
    const project = cloneProject(pairProject());
    mutate(project.scenes.find(scene => scene.id === 'scene-2')!, project);
    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-changed', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
    expect(result.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('does not reuse a donor whose approved image is stale', async () => {
    const project = pairProject();
    project.scenes[0].image = {
      ...project.scenes[0].image!,
      meta: { ...project.scenes[0].image!.meta!, status: 'unreviewed' }
    };
    project.scenes[0].imageArchive = [];
    expect(getReadableSceneImage(project, project.scenes[0])).toBeNull();
    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-stale-donor', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
  });

  it('keeps a legacy no-meta donor readable but never reuses it as a new pure background', async () => {
    const project = cloneProject(pairProject());
    const donor = project.scenes[0];
    donor.image = { dataUrl: PNG_A };
    donor.imageArchive = [];
    // 旧项目仍能读取无元数据历史图片。
    expect(getReadableSceneImage(project, donor)?.dataUrl).toBe(PNG_A);

    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-legacy-no-meta', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
  });

  it('keeps a legacy no-sceneKey donor readable but never reuses it as a new pure background', async () => {
    const project = cloneProject(pairProject());
    const donor = project.scenes[0];
    const meta = { ...donor.image!.meta! };
    delete (meta as { sceneKey?: string }).sceneKey;
    donor.image = { dataUrl: PNG_A, meta };
    donor.imageArchive = [];
    expect(getReadableSceneImage(project, donor)?.dataUrl).toBe(PNG_A);

    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-legacy-no-key', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
  });

  it.each([
    ['stale styleVersion', (asset: NonNullable<Project['scenes'][number]['image']>) => {
      asset.meta!.styleVersion += 1;
    }],
    ['wrong sceneKey', (asset: NonNullable<Project['scenes'][number]['image']>) => {
      asset.meta!.sceneKey = 'deadbeef';
    }],
    ['unapproved asset', (asset: NonNullable<Project['scenes'][number]['image']>) => {
      asset.meta!.status = 'unreviewed';
    }]
  ] as const)('does not reuse a donor with %s', async (_label, mutate) => {
    const project = cloneProject(pairProject());
    const donor = project.scenes[0];
    mutate(donor.image!);
    donor.imageArchive = [];
    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-strict-donor', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
  });

  it('does not reuse a donor whose prompt approval is no longer current', async () => {
    const project = cloneProject(pairProject());
    project.scenes[0].promptStatus = 'unreviewed';
    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-stale-prompt', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
  });

  it('reuses a strict eligible candidate from the donor archive instead of the first legacy-readable image', async () => {
    const project = pairProject();
    const donor = project.scenes[0];
    const archived = createGeneratedAsset(project, { type: 'scene', id: 'scene-1' }, PNG_B, backgroundPrompt);
    const eligibleArchive = { ...archived, meta: { ...archived.meta!, status: 'approved' as const } };
    donor.imageArchive = [eligibleArchive];
    donor.image = { ...donor.image!, meta: { ...donor.image!.meta!, status: 'unreviewed' as const } };

    const fetchFn = vi.fn();
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-archive-reuse', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.dataUrl).toBe(PNG_B);
    expect(result.reusedFromSceneId).toBe('scene-1');
    expect(result.asset.meta?.sceneKey).toBe(sceneBackgroundKeyDigest(project.scenes[1]));
    expect(result.asset.meta?.promptVersion).toBe(project.scenes[1].promptVersion);
    expect(result.asset.meta?.reusedFromSceneId).toBe('scene-1');
  });

  it('rejects an already-aborted request instead of returning a reused background', async () => {
    const project = pairProject();
    const controller = new AbortController();
    controller.abort();
    const fetchFn = vi.fn();
    await expect(generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-aborted-reuse', fetchFn: fetchFn as typeof fetch },
      controller.signal
    )).rejects.toThrow(/请求已取消/);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('bypasses reuse and requests a fresh image for explicit redraw', async () => {
    const project = pairProject();
    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      project,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-redraw', fresh: true, fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();
  });

  it('does not reuse across projects and rejects delayed old art after the background plan changes', async () => {
    const project = pairProject();
    // 同样的 scene-2 环境但项目中没有任何捐赠者：只能请求新图。
    const noDonor = cloneProject(project);
    noDonor.scenes = noDonor.scenes.filter(scene => scene.id !== 'scene-1');
    const fetchFn = vi.fn(async () => json({ data: [{ b64_json: PNG_BYTES.toString('base64') }] }));
    const result = await generateImageAsset(
      noDonor,
      { type: 'scene', id: 'scene-2' },
      settings(),
      'image-key',
      { requestId: 'req-cross', fetchFn: fetchFn as typeof fetch },
      new AbortController().signal
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(result.reusedFromSceneId).toBeUndefined();

    // 生成后环境/提示词发生变更，旧异步结果必须过期而不是被接收。
    const changed = cloneProject(noDonor);
    const changedRecipient = changed.scenes.find(scene => scene.id === 'scene-2')!;
    changedRecipient.environment = { ...changedRecipient.environment!, lighting: '雷雨中的冷光' };
    expect(() => applyGeneratedAsset(changed, { type: 'scene', id: 'scene-2' }, result)).toThrow(/过期/);
    expect(changedRecipient.image).toBeNull();
  });
});
