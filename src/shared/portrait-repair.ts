import type { Character, Project } from './schema';
import { characterPortraitDescription } from './reading-quality';
import { exactSourceQuoteEnd } from './presentation-scene';
import { idToIndex } from './novel-parser';

// Never copy the rejected prompt, a role name or untrusted prose into this last-resort design.
// The final image prompt already includes the allowed first-appearance facts separately.
export function neutralPortrait(id: string, hasAppearanceFacts: boolean) {
  if (hasAppearanceFacts) return '单人半身像，头肩轮廓清楚，面部比例自然，衣料纹理细腻，轮廓简洁。';
  let seed = 0;
  for (const c of id) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0;
  const color = ['雾蓝', '灰褐', '浅灰', '墨绿', '米白', '深灰', '灰紫', '暖棕'][seed % 8];
  const texture = ['细密织纹', '柔和哑光质感', '细小自然褶皱', '平整的素色布纹'][(seed >>> 4) % 4];
  const angle = ['面向前方', '面部略向左转', '面部略向右转'][(seed >>> 8) % 3];
  return '单人半身像，' + angle + '，五官比例自然，神情平和。' +
    color + '色素面上衣，领口简洁，衣料呈现' + texture + '。';
}

export function canSupplyPortrait(character: Character) {
  return !character.basePortrait && !character.artDraft && !character.prompt.trim() &&
    character.visualDesign.status === 'unreviewed' &&
    !characterPortraitDescription(character.visualDesign);
}

// Upgrade failed pre-repair books in memory. No remote calls, writes or image authorization.
export function recoverPortraitDrafts(project: Project, requested?: ReadonlySet<string>): Project {
  const story = project.storyState;
  if (!story || project.readingMode === 'text') return project;
  const failed = new Set(requested);
  for (const window of story.windows) for (const report of window.reports) {
    if (report.stage === 'design' && report.targetId && report.status === 'failed' && report.failure === 'format' &&
        /立绘草稿未通过原文核对|角色立绘提示词含有备选造型|模型需返回一段非空的角色立绘提示词|角色立绘提示词需要具体可见的描述/.test(report.reason ?? '')) failed.add(report.targetId);
  }
  if (!failed.size) return project;
  const first = new Map<string, number>();
  for (const row of story.identities) {
    if (!failed.has(row.characterId) || row.presence !== 'present' || exactSourceQuoteEnd(project, row.evidence) === null) continue;
    first.set(row.characterId, Math.min(first.get(row.characterId) ?? Infinity, idToIndex(row.evidence.paragraphId) + 1));
  }
  let changed = false;
  const characters = project.characters.map(character => {
    const end = first.get(character.id);
    if (!end || !canSupplyPortrait(character) || character.visualDesign.version !== 0) return character;
    const before = Math.min(end, character.baseAppearanceBefore ?? end);
    const hasFacts = character.appearanceFacts.some(f => f.evidenceParagraphIds.some(id => idToIndex(id) < before));
    changed = true;
    return { ...character, baseAppearanceBefore: before, visualDesign: { ...character.visualDesign,
      portraitPrompt: neutralPortrait(character.id, hasFacts), pendingPortraitReview: true as const, version: 1 } };
  });
  return changed ? { ...project, characters } : project;
}
