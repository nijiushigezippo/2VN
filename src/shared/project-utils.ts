import { withSceneTimeline } from './presentation-scene';
import { Project, validateProjectImport } from './schema';
import { parseNovelText, idToIndex, type NovelEncoding } from './novel-parser';
import { dialogueSegmentProblem, downgradeDialogueLineToNarration } from './analysis-fragments';
import { PROJECT_SCHEMA_VERSION, APP_VERSION } from './constants';
import { isValidDataImageUrl } from './url-utils';
import { validateSceneRefs } from './coverage';
import { PortraitCutoutSchema, cutoutMatchesSource } from './portrait-cutout';
import { reconcileNamedCharacters } from './character-identity';

export function createProject(
  text: string,
  title: string,
  encoding: NovelEncoding = 'utf-8'
): Project {
  if(!text.trim()) throw new Error('小说内容不能为空');
  const novel = parseNovelText(text, title, encoding);
  const now = new Date().toISOString();
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    version: APP_VERSION,
    id: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: title || '未命名项目',
    createdAt: now,
    updatedAt: now,
    novel,
    characters: [],
    scenes: [],
    dialogueLines: [],
    visualStyle: {
      genre: '', era: '', region: '', rendering: '', palette: '', lighting: '',
      texture: '', negativePrompt: '', notes: '', status: 'unreviewed', version: 0,
      evidenceParagraphIds: [], sourceDescription: ''
    },
    analysisHistory: [],
    readingProgress: { paragraphIdx: 0, timestamp: null },
    readingPlan: {
      status: 'empty', startIdx: 0, endIdx: 0, styleVersion: 0,
      designVersions: {}, sceneVersions: {}, sceneKeys: {}, autoContinue: true,
      paused: false, approvedAt: null
    }
  };
}

export function validateProject(input: unknown, imageCache?: { known: ReadonlySet<string>; checked: Set<string> }): Project {
  const p = validateProjectImport(input);
  const canonical=parseNovelText(p.novel.fullText,p.novel.title,p.novel.encoding);
  if(!canonical.paragraphs.length) throw new Error('小说内容不能为空');
  if(JSON.stringify(canonical.paragraphs)!==JSON.stringify(p.novel.paragraphs)) throw new Error('原文段落覆盖或偏移量无效');
  const suppliedChapters = JSON.stringify(p.novel.chapters);
  if (JSON.stringify(canonical.chapters) !== suppliedChapters &&
      JSON.stringify(parseNovelText(p.novel.fullText, p.novel.title, p.novel.encoding, true).chapters) !== suppliedChapters) {
    throw new Error('章节范围与原文不匹配');
  }
  // Semantic: verify paragraph spans match fullText
  for (const para of p.novel.paragraphs) {
    if (para.start < 0 || para.end > p.novel.fullText.length || para.start > para.end) {
      throw new Error(`段落 ${para.id} 偏移量无效`);
    }
    const sliceText = p.novel.fullText.slice(para.start, para.end);
    if (sliceText !== para.text) {
      throw new Error(`段落 ${para.id} 文本与源范围不匹配`);
    }
  }
  // Validate unique IDs
  const pids = new Set<string>();
  for (const para of p.novel.paragraphs) {
    if (pids.has(para.id)) throw new Error(`重复段落 ID: ${para.id}`);
    pids.add(para.id);
  }
  const cids = new Set<string>();
  const validateAsset = (asset: { dataUrl: string; cutout?: unknown } | null | undefined, label: string) => {
    if (!asset) return;
    if (!imageCache?.known.has(asset.dataUrl) && !isValidDataImageUrl(asset.dataUrl)) throw new Error(`${label}必须是 32MB 以内的 PNG/JPEG/WebP`);
    imageCache?.checked.add(asset.dataUrl);
    if (asset.cutout !== undefined) {
      const parsed = PortraitCutoutSchema.safeParse(asset.cutout);
      if (!parsed.success) throw new Error(`${label}的透明显示副本无效`);
      if (!cutoutMatchesSource(parsed.data, asset.dataUrl)) throw new Error(`${label}的透明显示副本与原始图片不匹配`);
    }
  };
  for (const member of p.series?.cast ?? []) {
    validateAsset(member.role?.photo,'系列个人形象');
    validateAsset(member.base,'系列立绘');
    for (const image of Object.values(member.expressions)) validateAsset(image,'系列表情');
  }
  for (const c of p.characters) {
    if (cids.has(c.id)) throw new Error(`重复角色 ID: ${c.id}`);
    cids.add(c.id);
    validateAsset(c.readingRole?.photo,'个人形象');
    validateAsset(c.basePortrait, '角色基准图');
    for(const asset of Object.values(c.expressionPortraits)) validateAsset(asset, '表情图片');
    for(const asset of Object.values(c.referenceImages)) validateAsset(asset, '角色参考图');
    for(const asset of Object.values(c.posePortraits)) validateAsset(asset, '角色姿态图');
    for(const entry of c.assetArchive) validateAsset(entry.asset, '角色归档图片');
    for(const fact of c.appearanceFacts) for(const id of fact.evidenceParagraphIds) if(!pids.has(id)) throw new Error(`人物外貌引用未知段落 ${id}`);
  }
  for(const id of p.visualStyle.evidenceParagraphIds) {
    if(!pids.has(id)) throw new Error(`视觉风格引用未知段落 ${id}`);
  }
  const sids = new Set<string>();
  for (const s of p.scenes) {
    for(const ref of s.evidenceRefs) {
      const index=idToIndex(ref.paragraphId);
      const paragraph=p.novel.paragraphs[index];
      if(!paragraph||!ref.quote||!paragraph.text.includes(ref.quote)||index>=s.paragraphEndIdx) throw new Error('场景证据与当前原文范围不匹配');
    }
    if (sids.has(s.id)) throw new Error(`重复场景 ID: ${s.id}`);
    sids.add(s.id);
    validateAsset(s.image, '场景图片');
    for(const asset of s.imageArchive) validateAsset(asset, '场景归档图片');
  }
  const sceneErrors=validateSceneRefs(p.scenes,p.novel,[...cids]);
  if(sceneErrors.length) throw new Error(sceneErrors[0].message);
  let lastDialogue=-1;
  // Validate scene presentCharacters reference existing chars
  for (const s of p.scenes) {
    for (const cid of s.presentCharacters) {
      if (!cids.has(cid)) throw new Error(`场景 ${s.id} 引用未知角色 ${cid}`);
    }
  }
  // Validate dialogue paragraph refs. Invalid optional in-paragraph presentation metadata
  // is stripped (line downgraded to narration) so an old project still opens; unrelated
  // structural validation below stays strict.
  for (let lineIndex = 0; lineIndex < p.dialogueLines.length; lineIndex++) {
    const d = p.dialogueLines[lineIndex];
    if (!pids.has(d.paragraphId)) throw new Error(`对话引用未知段落 ${d.paragraphId}`);
    if (d.speakerId && !cids.has(d.speakerId)) throw new Error(`对话引用未知角色 ${d.speakerId}`);
    const index=idToIndex(d.paragraphId);
    const segmentProblem = dialogueSegmentProblem(d, p.novel.paragraphs[index].text);
    const unknownSegmentSpeaker = d.segments?.some(segment => segment.speakerId && !cids.has(segment.speakerId));
    if (segmentProblem || unknownSegmentSpeaker) p.dialogueLines[lineIndex] = downgradeDialogueLineToNarration(d);
    if(index<=lastDialogue) throw new Error('对话段落重复或顺序错误');
    lastDialogue=index;
  }
  // Validate readingProgress
  if (p.readingProgress.paragraphIdx >= p.novel.paragraphs.length) {
    throw new Error('阅读进度超出段落总数');
  }
  // Validate reading plan range. Empty plans use 0/0; prepared plans must be in-bounds.
  if (p.readingPlan.startIdx > p.novel.paragraphs.length ||
      p.readingPlan.endIdx > p.novel.paragraphs.length ||
      p.readingPlan.startIdx > p.readingPlan.endIdx) {
    throw new Error('阅读计划范围无效');
  }
  if (p.readingPlan.status !== 'empty' && p.readingPlan.startIdx === p.readingPlan.endIdx) {
    throw new Error('阅读计划范围不能为空');
  }
  // Recompile old or stale indexes from validated source data, never from stored offsets.
  return withSceneTimeline(reconcileNamedCharacters(p));
}
