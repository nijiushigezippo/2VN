import { createProject } from '../../../src/shared/project-utils';
import { GoldCaseSchema } from '../../../src/shared/quality-evaluation';
import { CharacterSchema, SceneSchema, TextProviderConfigSchema, VisualAssetMetaSchema, type Project } from '../../../src/shared/schema';
import { compileVisualShots } from '../../../src/shared/visual-shot';
import { PNG_A, PNG_B, approvedBaseProject } from '../../helpers/visual-fixture';
import authoredText from '../fixtures/stories.json';
import annotations from '../gold/stories.json';

export const corpus = annotations.map(gold => GoldCaseSchema.parse({ ...gold, ...authoredText[gold.id as keyof typeof authoredText] }));
export const fixtureProvider = TextProviderConfigSchema.parse({ baseUrl: 'http://127.0.0.1:9/v1', model: 'fixed-goldset-v1' });
const stamp = '2026-12-04T00:00:00.000Z';
const ref = (index: number, quote: string) => ({ paragraphId: `p-${index}`, quote });

function seeded(project: Project, id: string): Project {
  return { ...project, version: '0.3.0', id: `proj-quality-${id}`, createdAt: stamp, updatedAt: stamp };
}

export function replaySeed(): Project {
  const entry = authoredText['night-shift'];
  const project = approvedBaseProject(entry.source, 'char-gu');
  project.name = entry.title;
  project.novel = createProject(entry.source, entry.title).novel;
  project.characters[0].name = '顾苓';
  project.characters[0].aliases = ['小顾'];
  project.characters[0].appearanceFacts = [];
  if (project.characters[0].basePortrait?.meta) {
    project.characters[0].basePortrait.meta.createdAt = stamp;
    // Reconstruct the original V0.3.0 recording, before per-image editable prompts.
    delete project.characters[0].basePortrait.meta.sourcePrompt;
  }
  project.characters[0].assetArchive = [{ kind: 'base', slot: null, asset: {
    meta: VisualAssetMetaSchema.parse({ id: 'fixture-old-gu', status: 'approved' }), dataUrl: PNG_B
  } }];
  return seeded(project, 'night-shift');
}

// These are scripted provider replies, deliberately independent of the gold JSON.
// A blank identity/alternate interpretation is allowed to expose current recall and fallback behavior.
export const storyMock: typeof fetch = async (_input, init) => {
  const { messages } = JSON.parse(String(init?.body));
  const system: string = messages[0].content;
  const user: string = messages.at(-1).content;
  const location = ref(0, '顾苓走进渡口值班房');
  let result: unknown;
  if (system.startsWith('只提取')) {
    const { source } = JSON.parse(user);
    const firstWindow = source.some((p: { id: string }) => p.id === 'p-0');
    result = firstWindow ? { facts: [{ kind: 'location', frames: ['current'], certainty: 'explicit', evidence: location,
      subject: '渡口值班房' }], locations: [{ name: '渡口值班房', frame: 'current', entry: location, through: 'p-2' }] }
      : { facts: [], locations: [] };
  } else if (system.startsWith('只补提')) result = { locations: [] };
  else if (system.startsWith('只识别')) {
    const { source } = JSON.parse(user);
    result = { identities: [
      ...(source.some((p: { id: string }) => p.id === 'p-0') ? [{ name: '顾苓', presence: 'present', evidence: location }] : []),
      ...(source.some((p: { id: string }) => p.id === 'p-1') ? [{ name: '林策', presence: 'present', evidence: ref(1, '林策答道') }] : [])
    ] };
  } else if (system.startsWith('逐段核对')) {
    const { source } = JSON.parse(user);
    result = { checkedParagraphIds: source.map((p: { id: string }) => p.id), identities: [], locations: [] };
  } else if (system.includes('视觉小说场景导演')) {
    const {source}=JSON.parse(user);
    const first=source[0].id==='p-0';
    result={timeline:[{from:source[0].id,through:source.at(-1).id,kind:first?'establish':'continue',
      location:'渡口值班房',frame:'current',quote:first?location.quote:'先关门吧。',reason:'值班房内的对话，告示提及码头'}]};
  } else if (system.startsWith('只把原文转换')) {
    const { context } = JSON.parse(user);
    const proposals: Record<string, Array<{ quote: string; type: string; speakerName?: string; emotion?: string }>> = {
      'p-1': [{ quote: '“把灯点亮。”', type: 'dialogue', speakerName: '顾苓', emotion: 'neutral' },
        { quote: '“稍等。”', type: 'dialogue', speakerName: '林策' }],
      'p-2': [{ quote: '“油不多了。”', type: 'dialogue', speakerName: '林策' }],
      'p-3': [{ quote: '先关门吧。', type: 'dialogue', speakerName: '顾苓' }],
      'p-4': [{ quote: '还要再等多久？', type: 'inner_monologue', speakerName: '顾苓' }],
      'p-5': [{ quote: '“听见了吗？”', type: 'dialogue' }]
    };
    result = { dialogueLines: context.catalog.paragraphs.map(({ paragraphId }: { paragraphId: string }) =>
      ({ paragraphId, anchors: proposals[paragraphId] ?? [] })) };
  } else if (system.includes('背景环境整理助手')) {
    result = { environments: [...new Set([...user.matchAll(/"sceneId"\s*:\s*"([^"]+)"/g)].map(match => match[1]))].map(sceneId => ({
      sceneId, environment: { description: '渡口值班房内有木桌和旧钟', layout: '木桌沿后墙，前景开阔', camera: '平视中景广角',
        objects: ['木桌', '旧钟'], ambient: '室内静谧', timeOfDay: '不明', lighting: '窗边微光', weather: '不明',
        materials: ['木材', '石墙'], inferredAdditions: [] }
    })) };
  } else if (system.includes('角色视觉设计助手')) {
    result = { portraitPrompt: '成年男子，深棕短发，方脸，身形匀称，穿深灰布衫。' };
  } else if (system.startsWith('只规划')) result = { shotProposals: [] };
  else throw new Error('没有设计此模拟请求。');
  return Response.json({ choices: [{ message: { content: JSON.stringify(result) }, finish_reason: 'stop' }] });
};

function scene(project: Project, id: number, location: string, start: number, end: number, quote: string,
  time = '', weather = '', image = true, frame: Project['scenes'][number]['narrativeFrame'] = 'current') {
  const evidence = ref(start, quote);
  return SceneSchema.parse({ id: `scene-${id}`, location, summary: location, timeOfDay: time,
    paragraphStartIdx: start, paragraphEndIdx: end, narrativeFrame: frame, evidenceRefs: [evidence],
    ...(frame === 'current' ? { transitionEvidence: evidence } : {}),
    environment: { description: location + '有墙面和窗户', layout: '窗户在远侧', camera: '固定平视', objects: ['窗户'],
      timeOfDay: time || '不明', weather: weather || '不明', ambient: '安静', lighting: '自然光', materials: ['石材'] },
    prompt: `场景背景：${location}，无人物。`, promptStatus: 'approved', promptVersion: 1,
    image: image ? { dataUrl: id % 2 ? PNG_A : PNG_B, meta: { id: `fixture-bg-${id}`, styleVersion: project.visualStyle.version,
      promptVersion: 1, kind: 'scene', status: 'approved' } } : null
  });
}

export function snapshot(id: string): Project {
  const gold = corpus.find(caseItem => caseItem.id === id);
  if (!gold) throw new Error('未知模拟样本。');
  const project = seeded(createProject(gold.source, gold.title), id);
  project.visualStyle = { ...project.visualStyle, status: 'approved', version: 1 };
  if (id === 'station-weather') {
    project.characters = [CharacterSchema.parse({ id: 'char-ji', name: '纪闻', aliases: ['老纪'] }),
      CharacterSchema.parse({ id: 'char-ji-duplicate', name: '老纪' })];
    project.scenes = [scene(project, 1, '河站', 1, 4, '纪闻走进河站', '正午', '晴朗'),
      scene(project, 2, '河站', 4, 5, '纪闻回到河站', '夜间', '晴朗'),
      scene(project, 3, '砖仓', 5, 7, '进了砖仓')];
  } else if (id === 'nested-testimony') {
    project.characters = [CharacterSchema.parse({ id: 'char-shen', name: '沈葵' })];
    project.scenes = [scene(project, 1, '讯问室', 0, 10, '沈葵来到讯问室'),
      scene(project, 2, '旧影院', 1, 4, '她在旧影院做了一个梦', '', '', false, 'reported'),
      scene(project, 3, '银廊', 2, 3, '她沿着银廊往前走', '', '', false, 'dream'),
      scene(project, 4, '塔桥', 7, 9, '那时她坐在塔桥上', '', '雨', false, 'flashback')];
    const key = ref(5, '露出一枚黄铜钥匙。');
    project.visualShots = compileVisualShots(project, [{ narrativeLayer: 'current', kind: 'object_focus',
      focus: '黄铜钥匙', start: key, end: ref(6, '她把钥匙收进纸袋。'), evidence: [key] }], 0, 7);
  } else if (id === 'ambiguous-title') {
    project.characters = [CharacterSchema.parse({ id: 'char-yuan', name: '梁书原', aliases: ['梁教授'] }),
      CharacterSchema.parse({ id: 'char-jing', name: '梁静仪', aliases: ['梁教授'] })];
  } else if (id === 'continuity-gap') {
    project.characters = [CharacterSchema.parse({ id: 'char-xu', name: '许岑' })];
    project.scenes = [scene(project, 1, '木库房', 0, 3, '许岑走进木库房'), scene(project, 2, '石门厅', 4, 7, '来到石门厅', '', '', false)];
    project.analysisHistory = [
      { timestamp: stamp, chunkStartIdx: 0, chunkEndIdx: 3, success: true, errorMessage: null, sceneContinuity: 'change' },
      { timestamp: stamp, chunkStartIdx: 3, chunkEndIdx: 4, success: true, errorMessage: null, sceneContinuity: 'continue' },
      { timestamp: stamp, chunkStartIdx: 4, chunkEndIdx: 7, success: true, errorMessage: null, sceneContinuity: 'change' }
    ];
  }
  return project;
}
