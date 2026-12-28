import { createProject } from '../../src/shared/project-utils';
import { CharacterSchema, DialogueLineSchema, SceneSchema, TextProviderConfigSchema, type Project, type Scene } from '../../src/shared/schema';
import { GoldCaseSchema } from '../../src/shared/quality-evaluation';
import { bootstrapWorldBible, confirmWorldWindow, manuallyLinkWorld } from '../../src/shared/worldbible';
import { approvedBaseProject, approvedStyle, PNG_B } from '../helpers/visual-fixture';
import { buildEnvironmentPrompt, sceneBackgroundKeyDigest } from '../../src/shared/scene-environment';
import { legacyBackgroundIdentity } from '../../src/shared/background-reuse';

export const night = [
  '第一章 夜客', '黑衣人说：“门关着。”', '一名女生说：“我去守门。”',
  '第二章 真名', '黑衣人本名张三。', '黑衣人说：“我会回来。”', '张三说：“今晚出发。”',
  '另一名女生说：“我等消息。”', '阿珞终于抬起了头。', '张三换上白制服。'
].join('\n');
export const place = [
  '第一章 学校', '她来到桐楼走廊，窗边摆着木桌。', '她提起丁香医院，说那里也有走廊。',
  '第二章 夜间', '她回到桐楼走廊，夜色深了。', '北楼走廊属于北楼。', '她来到北楼走廊。',
  '桐楼东廊又名桐楼走廊。', '她走进桐楼东廊，窗边摆着木桌。',
  '在梦里，她走进桐楼走廊。', '回到现在，她仍站在窗边。'
].join('\n');
export const mockWorldProvider = TextProviderConfigSchema.parse({ baseUrl: 'http://127.0.0.1:9/v1', model: 'worldbible-fixed-v1' });
export const ref = (index: number, quote: string) => ({ paragraphId: `p-${index}`, quote });
const identity = (characterId: string, index: number, quote: string) =>
  ({ characterId, presence: 'present' as const, provisional: false, evidence: ref(index, quote), appearance: [] });
const stamp = '2026-12-04T00:00:00.000Z';

export function peopleBase() {
  const project = approvedBaseProject(night, 'char-zhang');
  project.id = 'proj-world-names';
  project.name = '夜客身份';
  project.analysisHistory = [{ timestamp: stamp, chunkStartIdx: 0, chunkEndIdx: project.novel.paragraphs.length,
    success: true, errorMessage: null, sceneDisposition: 'unknown' }];
  Object.assign(project.characters[0], { name: '张三', appearanceFacts: [], aliases: [],
    baseAppearanceBefore: 7 });
  project.characters.push(CharacterSchema.parse({ id: 'char-mask', name: '黑衣人' }),
    CharacterSchema.parse({ id: 'char-girl-one', name: '女生' }), CharacterSchema.parse({ id: 'char-girl-two', name: '女生' }));
  project.storyState = { facts: [], conflicts: [], windows: [],
    identities: [identity('char-mask', 1, '黑衣人说'), identity('char-girl-one', 2, '一名女生说'),
      identity('char-mask', 4, '黑衣人本名张三'), identity('char-zhang', 4, '黑衣人本名张三'),
      identity('char-mask', 5, '黑衣人说'), identity('char-zhang', 6, '张三说'),
      identity('char-girl-two', 7, '另一名女生说')] };
  for (const [index, who, name] of [[1, 'char-mask', '黑衣人'], [5, 'char-mask', '黑衣人'], [6, 'char-zhang', '张三']] as const) {
    const p = project.novel.paragraphs[index];
    const start = p.text.indexOf('“');
    project.dialogueLines.push(DialogueLineSchema.parse({ paragraphId: p.id, text: p.text, isNarration: false, speakerId: who,
      speakerName: name, emotion: null, segments: [
        { start: 0, end: start, type: 'narration' },
        { start, end: p.text.length, type: 'dialogue', speakerId: who, speakerName: name }
      ] }));
  }
  return project;
}

export function peopleGold() {
  return GoldCaseSchema.parse({ id: 'world-reveal', title: '夜客身份', source: night,
    identities: [
      { id: 'zhang', name: '张三', aliases: ['黑衣人'], mentions: [ref(1, '黑衣人说'), ref(6, '张三说')] },
      { id: 'girl-a', name: '女生甲', aliases: ['女生'], mentions: [ref(2, '一名女生说')] },
      { id: 'girl-b', name: '女生乙', aliases: ['女生'], mentions: [ref(7, '另一名女生说')] }
    ],
    dialogue: [ref(1, '“门关着。”'), ref(5, '“我会回来。”'), ref(6, '“今晚出发。”')].map(marker =>
      ({ ...marker, kind: 'dialogue', speakers: ['zhang'] })),
    reveals: []
  });
}

export function placeBase(): Project {
  const project = approvedStyle(createProject(place, '地点复用'));
  project.id = 'proj-world-places';
  const scene = (index: number, name: string, time = '白天', frame: Scene['narrativeFrame'] = 'current') => {
    const environment = { description: '长廊窗边摆着木桌，内侧为木地板。', layout: '窗边木桌，内侧木地板', camera: '平视远景',
      timeOfDay: time, objects: ['木桌'], materials: ['木材'], weather: '无', ambient: '安静',
      lighting: time === '夜间' ? '室内灯光' : '自然光', inferredAdditions: [] };
    return SceneSchema.parse({ id: `scene-${index}`, location: name, locationId: `loc-old-${name === '桐楼走廊' ? 'tong' : index}`,
      paragraphStartIdx: index, paragraphEndIdx: index + 1, narrativeFrame: frame, environment,
      transitionEvidence: ref(index, project.novel.paragraphs[index].text.split(/[，。]/u)[0]),
      promptStatus: 'approved', prompt: buildEnvironmentPrompt(environment), evidenceRefs: [ref(index, name)],
      backgroundVisual: { layoutFacts: ['木桌在窗边'], environmentState: '完好', visibleObjects: ['木桌'],
        timeOfDay: time, weather: '无', lighting: environment.lighting, camera: environment.camera } });
  };
  project.scenes = [scene(1, '桐楼走廊'), scene(4, '桐楼走廊', '夜间'), scene(6, '北楼走廊'),
    scene(8, '桐楼东廊'), scene(9, '桐楼走廊', '白天', 'dream')];
  const donor = project.scenes[0];
  donor.image = { dataUrl: PNG_B, meta: { id: 'world-approved-corridor', kind: 'base', status: 'approved',
    styleVersion: project.visualStyle.version, designVersion: 0, baseId: null, referenceId: null,
    promptVersion: donor.promptVersion, sceneKey: sceneBackgroundKeyDigest(donor), createdAt: stamp, prompt: '',
    backgroundVariantKey: legacyBackgroundIdentity(project, donor)?.variantId } };
  return project;
}

export function withPeopleIndex(project = peopleBase()) {
  return confirmWorldWindow({ ...project, worldBible: bootstrapWorldBible(project) }, 3, 7);
}

export function withPlacesIndex(project = placeBase()) {
  const indexed = { ...project, worldBible: bootstrapWorldBible(project) };
  return manuallyLinkWorld(indexed, 'location', 'same', 'scene-8', 'scene-1', ref(7, '桐楼东廊又名桐楼走廊。'));
}

export function realModelSeed() {
  const project = approvedStyle(createProject(night, '夜客身份'));
  project.id = 'proj-world-actual-model';
  return project;
}
