import { Project, Character, Scene, DialogueLine, VisualStyle, VisualDesign } from './schema';
import { parseNovelText } from './novel-parser';
import { PROJECT_SCHEMA_VERSION } from './constants';
import { demoArt } from './demo-art';
import { buildEnvironmentPrompt } from './scene-environment';
import type { SceneEnvironment } from './schema';

const DEMO_ENVIRONMENTS: Record<string, SceneEnvironment> = {
  'scene-1': {
    description: '雨后清晨的古镇青石板路，石缝与低洼处留着积水并映出晨光，两侧是古朴木门和白墙',
    layout: '石板路从前景向远处延伸，两侧建筑形成纵深，远景青山层叠',
    camera: '平视中景广角，前景干净，为人物立绘保留空间',
    objects: ['青石板路', '积水', '木门', '屋檐', '石阶'],
    ambient: '清晨雨后湿润安静，薄雾尚未散尽',
    timeOfDay: '清晨',
    lighting: '雨后晨光散射，积水与湿润石板有柔和反光',
    weather: '雨后',
    materials: ['湿润青石板', '旧木材', '白墙'],
    inferredAdditions: ['远处青山', '晨雾']
  },
  'scene-2': {
    description: '镇子东头的小院子，院墙斑驳却整洁，木门、屋檐与石阶围出安静的生活庭院',
    layout: '小院呈围合式，屋檐下走廊连接木门与院墙，中间留出开阔地面',
    camera: '平视中景广角，前景干净，为人物立绘保留空间',
    objects: ['斑驳院墙', '木门', '屋檐', '石阶', '木桌'],
    ambient: '白天温暖明亮，庭院安静而有家常生活气息',
    timeOfDay: '白天',
    lighting: '充足阳光与屋檐柔和阴影',
    weather: '晴',
    materials: ['斑驳灰墙', '旧木材', '青石'],
    inferredAdditions: ['桂花树', '庭院植物']
  }
};

const DEMO_TEXT = `第一章 初遇

雨后的清晨，空气里弥漫着泥土与青草的气息。

林溪走在石板路上，雨水打湿了她的发梢，却丝毫不减她眼中的灵动。她穿着一身浅蓝色的衣裙，手中握着一把半旧的油纸伞。

"这位姑娘，请留步。"身后传来一个清朗的声音。

她停下脚步，回过头。

只见一名白衣少年站在不远处，眉宇间带着几分书卷气。他的腰间挂着一枚玉佩，在晨光中微微闪烁。

"公子有何事？"林溪微微福身，语气平静。

少年走上前，拱手道："在下苏珩，方才见姑娘的伞似乎有些损坏，不知可否让在下帮忙看看？"

林溪低头看了看手中的伞——伞骨确实断了两根，是刚才一阵疾风吹的。

"那就有劳公子了。"她将伞递了过去。

苏珩接过伞，手指修长而灵活，三两下便找到了问题所在。他从袖中取出一根细铁丝，动作娴熟地开始修理。

林溪站在一旁，看着他专注的侧脸，心中微动。

"姑娘是本地人吗？"苏珩一边修伞一边问，目光并未抬起。

"不是，"林溪摇头，"我是来投奔亲戚的。"

"原来如此。"苏珩应了一声，又道，"这镇子不大，姑娘若需要指引，或许在下可以帮上一二。"

他抬起头，与她四目相对。

那一刻，晨雾尚未散尽，远处的青山若隐若现。

第二章 旧居

三日后，林溪终于找到了表舅家。

那是一座位于镇子东头的小院子，院墙有些斑驳，却收拾得干净。

"表姐！"一个扎着羊角辫的小姑娘从门里跑出来，脸上满是惊喜。

林溪认出那是表舅的女儿，名叫阿禾。

"阿禾，都长这么大了。"林溪笑着蹲下身。

阿禾拉着她的手往里走："娘早就盼着表姐来了，说要做桂花糕给你吃。"

院子里，一名中年妇人正站在屋檐下，手中捧着针线笸箩。看见林溪，她脸上绽开笑意。

"溪儿来了，快进来坐。"

表舅母周氏是个爽朗的人，一番嘘寒问暖之后，便张罗着午饭。

林溪看着这个虽不富裕却温馨的家，心中安定了不少。

只是不知为何，她的脑海里总是浮现出那日雨巷中白衣少年的模样。

"表姐，你在想什么呀？"阿禾歪着头看她。

林溪回过神，轻轻摇了摇头："没什么，只是在想些旧事。"

窗外，阳光正好。`;

const DEMO_STYLE: VisualStyle = {
  genre: '古代市井言情 · 雨后相遇',
  era: '架空古代，生活化的江南小镇',
  region: '青石板巷、临水旧居与带院墙的小院',
  rendering: '柔和东方水彩与轻薄数字笔触；人物结构清晰，场景保留写意水汽',
  palette: '青灰、浅蓝与水色为主，暖木色、桂花金作点缀',
  lighting: '雨后晨光散射；屋檐、伞面与石板有湿润柔光',
  texture: '纸面颗粒与轻微水彩晕染，避免过度光滑的塑料质感',
  negativePrompt: '现代物件、夸张血腥、原文未提到的伤疤或武器、过度滤镜',
  notes: '画法由用户选定；不因情感或悬疑题材自动套用暗黑写实。人物年龄、服装以原文为准，未知处只作克制提案。',
  status: 'approved',
  version: 1,
  evidenceParagraphIds: ['p-1', 'p-2', 'p-5', 'p-17', 'p-18', 'p-30'],
  sourceDescription: '演示示例：从雨巷清晨、白衣少年与旧居院落等代表性段落整理出的全书风格。该状态是演示数据，不代表 AI 自动批准。'
};

export const DEMO_VISUAL_DESIGNS: Record<string, VisualDesign> = {
  'char-linxi': {
    age: '原文未明确年龄；按“来投奔亲戚的年轻少女”处理，属于设计提案。',
    face: '清秀温婉，眉眼柔和，眼中带灵动感。原文只写“眼中灵动”，五官细节为克制提案。',
    hair: '原文未明确发型与发色；提案为未及腰的深色长发，雨后发梢微湿，简单挽起。',
    body: '身形纤细，站姿轻盈；具体身高未知。',
    clothing: '浅蓝色衣裙，布料朴素、层叠自然，适合赶路与雨后出行；不添加原文没有的华丽纹样。',
    accessories: '半旧的油纸伞（伞骨断过两根后由苏珩修好）；无额外首饰。',
    identityFeatures: '浅蓝衣裙、油纸伞、湿润发梢与温和眼神；这些用于跨图保持可识别性。',
    avoid: '不要添加伤疤、胎记、武器、未来剧情服饰；不要把她画成过度成熟的形象。',
    designNotes: '整体气质温和安静，镜头以自然站姿和回身动作为主。',
    status: 'approved',
    version: 1
  },
  'char-suheng': {
    age: '原文称“白衣少年”；具体年龄未知，提案为清俊少年感。',
    face: '眉目清朗，眉宇间带书卷气；五官细节为提案，不添加伤疤。',
    hair: '原文未明确发型；提案为深色短发或简单束发，整洁不张扬。',
    body: '身形清瘦，手指修长灵活，动作娴熟。',
    clothing: '白衣，样式朴素整洁，便于行走与修伞；腰间系挂玉佩。',
    accessories: '腰间玉佩；修伞用的细铁丝属于临时物件，不必每次出现。',
    identityFeatures: '白衣、玉佩、修长手指与清朗书卷气。',
    avoid: '不要添加未来伤势、武器或原文没有的佩剑；不要把他画得过于年长。',
    designNotes: '专注修伞时的侧脸与抬眼对视是重要识别画面。',
    status: 'approved',
    version: 1
  },
  'char-ahe': {
    age: '原文称“小姑娘”；提案约七八岁，具体年龄未知。',
    face: '圆润稚气，笑容明亮；五官细节为提案。',
    hair: '扎着羊角辫，这是原文明确特征。',
    body: '年纪尚小，身形轻巧，动作活泼。',
    clothing: '家常朴素的古代童装，颜色柔和，便于跑动。',
    accessories: '无原文明确配饰；可在场景中拿桂花糕，但不是固定随身物。',
    identityFeatures: '羊角辫、活泼笑容、轻巧身形。',
    avoid: '不要添加成人化妆容、伤疤或未来剧情物品。',
    designNotes: '情绪外放、动作幅度大，适合表现惊喜与好奇。',
    status: 'approved',
    version: 1
  },
  'char-zhoushi': {
    age: '原文称“中年妇人”；提案为沉稳的中年外貌，具体年龄未知。',
    face: '面容和善，笑意亲切；五官细节为提案。',
    hair: '原文未明确；提案为整洁盘起的家常发式。',
    body: '中等身形，站姿干练，适合家务与照看庭院。',
    clothing: '朴素整洁的家常衣裙，便于做针线活。',
    accessories: '手中针线笸箩是场景中的关键物件。',
    identityFeatures: '和善笑容、家常发式、针线笸箩与干练体态。',
    avoid: '不要添加原文未提到的伤痕、疾病或夸张衰老特征。',
    designNotes: '整体温暖爽朗，体现小院生活的安定感。',
    status: 'approved',
    version: 1
  }
};

function demoVisualDesign(id: string): VisualDesign {
  return { ...DEMO_VISUAL_DESIGNS[id] };
}

export function createDemoProject(): Project {
  const novel = parseNovelText(DEMO_TEXT, '雨巷初遇（演示）', 'utf-8');

  const characters: Character[] = [
    {
      id: 'char-linxi', name: '林溪', aliases: ['溪儿', '表姐'],
      appearanceFacts: [
        { description: '穿着浅蓝色衣裙', evidenceParagraphIds: ['p-2'] },
        { description: '手持半旧油纸伞', evidenceParagraphIds: ['p-2'] },
        { description: '眼中灵动', evidenceParagraphIds: ['p-2'] }
      ],
      visualSuggestions: ['温婉清秀的少女', '长发', '浅蓝色调'],
      unknowns: ['具体年龄', '身高', '瞳色', '发型细节'],
      prompt: '角色立绘：林溪，温婉清秀的古代少女，长发，穿浅蓝色衣裙，手持油纸伞，眼中灵动。',
      promptStatus: 'unreviewed', promptVersion: 0,
      visualDesign: demoVisualDesign('char-linxi'),
      referenceImages: { front: null, side: null, back: null, face: null },
      posePortraits: {}, readingPose: 'base',
      basePortrait: null, expressionPortraits: {}, assetArchive: []
    },
    {
      id: 'char-suheng', name: '苏珩', aliases: ['公子'],
      appearanceFacts: [
        { description: '白衣少年', evidenceParagraphIds: ['p-5'] },
        { description: '眉宇间带着书卷气', evidenceParagraphIds: ['p-5'] },
        { description: '腰间挂着玉佩', evidenceParagraphIds: ['p-5'] },
        { description: '手指修长灵活', evidenceParagraphIds: ['p-9'] }
      ],
      visualSuggestions: ['清俊儒雅的少年', '白衣', '温润如玉'],
      unknowns: ['具体年龄', '身高', '瞳色'],
      prompt: '角色立绘：苏珩，清俊儒雅的古代白衣少年，眉宇间有书卷气，腰间挂玉佩，手指修长。',
      promptStatus: 'unreviewed', promptVersion: 0,
      visualDesign: demoVisualDesign('char-suheng'),
      referenceImages: { front: null, side: null, back: null, face: null },
      posePortraits: {}, readingPose: 'base',
      basePortrait: null, expressionPortraits: {}, assetArchive: []
    },
    {
      id: 'char-ahe', name: '阿禾', aliases: ['小姑娘'],
      appearanceFacts: [{ description: '扎着羊角辫', evidenceParagraphIds: ['p-18'] }],
      visualSuggestions: ['活泼可爱的小女孩', '约七八岁'],
      unknowns: ['衣着细节', '瞳色'],
      prompt: '角色立绘：阿禾，活泼可爱的古代小女孩，扎着羊角辫，约七八岁。',
      promptStatus: 'unreviewed', promptVersion: 0,
      visualDesign: demoVisualDesign('char-ahe'),
      referenceImages: { front: null, side: null, back: null, face: null },
      posePortraits: {}, readingPose: 'base',
      basePortrait: null, expressionPortraits: {}, assetArchive: []
    },
    {
      id: 'char-zhoushi', name: '周氏', aliases: ['表舅母'],
      appearanceFacts: [
        { description: '中年妇人', evidenceParagraphIds: ['p-21'] },
        { description: '爽朗', evidenceParagraphIds: ['p-22'] }
      ],
      visualSuggestions: ['亲切和善的中年妇人', '朴素衣着'],
      unknowns: ['具体年龄', '外貌细节'],
      prompt: '角色立绘：周氏，亲切和善的古代中年妇人，朴素衣着，爽朗爱笑。',
      promptStatus: 'unreviewed', promptVersion: 0,
      visualDesign: demoVisualDesign('char-zhoushi'),
      referenceImages: { front: null, side: null, back: null, face: null },
      posePortraits: {}, readingPose: 'base',
      basePortrait: null, expressionPortraits: {}, assetArchive: []
    }
  ];

  const scenes: Scene[] = [
    {
      id: 'scene-1', paragraphStartIdx: 0, paragraphEndIdx: 13,
      summary: '雨后清晨，林溪在石板路上遇到苏珩，苏珩帮她修伞',
      timeOfDay: '清晨', location: '青石板路，雨后小巷',
      lighting: '晨光，雨后湿润的光线',
      composition: '中景，两人相对而立，雨后石板路延伸向远方',
      requiredObjects: ['油纸伞', '细铁丝', '玉佩'],
      presentCharacters: ['char-linxi', 'char-suheng'],
      evidenceRefs: [
        { paragraphId: 'p-1', quote: '雨后的清晨，空气里弥漫着泥土与青草的气息' },
        { paragraphId: 'p-2', quote: '林溪走在石板路上' },
        { paragraphId: 'p-5', quote: '一名白衣少年站在不远处' }
      ],
      inferredAdditions: ['远处青山', '晨雾'],
      environment: DEMO_ENVIRONMENTS['scene-1'],
      prompt: buildEnvironmentPrompt(DEMO_ENVIRONMENTS['scene-1']),
      promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null,
      imageArchive: []
    },
    {
      id: 'scene-2', paragraphStartIdx: 13, paragraphEndIdx: 29,
      summary: '三日后，林溪来到表舅家，与表舅母和阿禾相聚',
      timeOfDay: '白天', location: '镇子东头的小院子',
      lighting: '充足的阳光，温暖明亮',
      composition: '中景，小院全貌，屋檐下有妇人做针线',
      requiredObjects: ['针线笸箩', '桂花糕（暗示）'],
      presentCharacters: ['char-linxi', 'char-ahe', 'char-zhoushi'],
      evidenceRefs: [
        { paragraphId: 'p-16', quote: '一座位于镇子东头的小院子，院墙有些斑驳，却收拾得干净' },
        { paragraphId: 'p-21', quote: '一名中年妇人正站在屋檐下，手中捧着针线笸箩' },
        { paragraphId: 'p-29', quote: '窗外，阳光正好' }
      ],
      inferredAdditions: ['桂花树', '庭院植物'],
      environment: DEMO_ENVIRONMENTS['scene-2'],
      prompt: buildEnvironmentPrompt(DEMO_ENVIRONMENTS['scene-2']),
      promptStatus: 'unreviewed', promptVersion: 0, type: 'background', image: null,
      imageArchive: []
    }
  ];

  const speakerHints: [string,string][] = [['这位姑娘','char-suheng'],['公子有何事','char-linxi'],['在下苏珩','char-suheng'],['那就有劳','char-linxi'],['姑娘是本地人','char-suheng'],['不是，','char-linxi'],['原来如此','char-suheng'],['表姐！','char-ahe'],['阿禾，都长','char-linxi'],['娘早就盼着','char-ahe'],['溪儿来了','char-zhoushi'],['表姐，你在想','char-ahe'],['没什么，只是在想','char-linxi']];
  const dialogueLines: DialogueLine[] = novel.paragraphs.map(p=>{
    const hint=speakerHints.find(([quote])=>p.text.includes(quote));
    const speaker=hint?characters.find(c=>c.id===hint[1]):undefined;
    return {paragraphId:p.id,speakerId:speaker?.id||null,speakerName:speaker?.name||null,emotion:speaker?'neutral':null,isNarration:!speaker,isInternalThought:!speaker&&/心中|脑海/.test(p.text)};
  });
  const second=novel.chapters[1]?.paragraphStartIdx||novel.paragraphs.length;
  scenes[0].paragraphEndIdx=second;
  scenes[1].paragraphStartIdx=second;scenes[1].paragraphEndIdx=novel.paragraphs.length;
  scenes[0].evidenceRefs=[1,2,5].map(i=>({paragraphId:novel.paragraphs[i].id,quote:novel.paragraphs[i].text}));
  scenes[1].evidenceRefs=novel.paragraphs.filter(p=>p.text.includes('小院子')||p.text.includes('针线笸箩')).map(p=>({paragraphId:p.id,quote:p.text}));
  scenes[1].requiredObjects=['针线笸箩'];
  for(const character of characters){
    const evidence=novel.paragraphs.find(p=>character.id==='char-ahe'?p.text.includes('羊角辫'):character.id==='char-zhoushi'?p.text.includes('中年妇人'):false);
    if(evidence)character.appearanceFacts=character.appearanceFacts.map(f=>({...f,evidenceParagraphIds:[evidence.id]}));
  }

  scenes[0].image={dataUrl:demoArt.street};scenes[1].image={dataUrl:demoArt.courtyard};
  for(const character of characters) {
    const key=character.id.slice(5) as 'linxi'|'suheng'|'ahe'|'zhoushi';
    character.basePortrait={dataUrl:demoArt[key]};
  }
  const now = new Date().toISOString();
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION, version: '0.1.0',
    id: 'demo-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,7), name: '雨巷初遇（演示项目）',
    createdAt: now, updatedAt: now,
    novel, characters, scenes, dialogueLines,
    visualStyle: { ...DEMO_STYLE, evidenceParagraphIds: [...DEMO_STYLE.evidenceParagraphIds] },
    analysisHistory: [{ timestamp: now, chunkStartIdx: 0, chunkEndIdx: novel.paragraphs.length, success: true, errorMessage: null }],
    readingProgress: { paragraphIdx: 0, timestamp: null },
    // 阅读优先流程的空计划默认值：演示打开时不联网，也不自动生成图片。
    readingPlan: {
      status: 'empty', startIdx: 0, endIdx: 0, styleVersion: 0,
      designVersions: {}, sceneVersions: {}, sceneKeys: {}, autoContinue: true, paused: false, approvedAt: null
    }
  };
}
