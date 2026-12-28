import { idToIndex } from './novel-parser';
import { exactSourceQuoteEnd } from './presentation-scene';
import { characterPortraitDescription, isCompleteVisualDesign } from './reading-quality';
import type { ArchivedAsset, Character, Project } from './schema';
import { createGeneratedAsset, resolveApprovedBase, updateCharacterDesign } from './visual-workflow';
import { worldSource } from './worldbible';

export const genericIdentity = /^(?:他|她|它|男人|女人|女生|男生|少年|少女|老人|孩子|警察|店员|老师|医生|旅人|陌生人|对方|某人)$/u;
const roleLabel = /^(?:教授|主任|局长|队长|律师|法医|部长|副部长|(?:另)?(?:一|两|几)(?:个|名|位).+|某(?:个|位|名|人).+|(?:(?:男|女|老|年轻)?(?:助理|学生|同学|司机|保安|护士|警员|警官)|保洁女工|保洁员|治安科长))$/u;
const titles = '教授|老师|医生|警官|局长|主任|队长|律师|法医|部长|副部长';
const personalName = '[\\p{Script=Han}]{2,4}';
const introduction = new RegExp(
  `(?:这位|那位)(?:就|便)?是(?:[^，,。！？；、\\r\\n]{1,32}[，,]\\s*)?(${personalName})[，,]\\s*([\\p{Script=Han}](?:${titles}))(?=[，,。！？；：”」]|$)`, 'gu');
const titledName = new RegExp(`^(${personalName}?)(${titles})$`, 'u');
const explicitAlias = new RegExp(
  `(?:^|[，,。！？；：\\s“「])([\\p{Script=Han}]{2,6})[，,（(]\\s*` +
  `(本名|原名|真名|又名|也叫|别名(?:是)?|人称|绰号(?:是)?)\\s*([\\p{Script=Han}]{2,6})(?=[，,。！？；：”」）)]|$)`, 'gu');

export function namedCharacterKey(name: string): string | null {
  const key = name.normalize('NFKC').trim();
  return key && !genericIdentity.test(key) && !roleLabel.test(key) ? key : null;
}

function archiveOtherDesign(character: Character): ArchivedAsset[] {
  const from = character.id;
  const archive = character.assetArchive.map(entry =>
    ({ ...entry, mergedFromCharacterId: entry.mergedFromCharacterId ?? from }));
  if (character.basePortrait) archive.push({ kind: 'base', slot: null, asset: character.basePortrait, mergedFromCharacterId: from });
  for (const [slot, asset] of Object.entries(character.expressionPortraits)) {
    if (asset) archive.push({ kind: 'expression', slot, asset, mergedFromCharacterId: from });
  }
  for (const [slot, asset] of Object.entries(character.posePortraits)) {
    if (asset) archive.push({ kind: 'pose', slot, asset, mergedFromCharacterId: from });
  }
  for (const kind of ['front', 'side', 'back', 'face'] as const) {
    const asset = character.referenceImages[kind];
    if (asset) archive.push({ kind, slot: null, asset, mergedFromCharacterId: from });
  }
  return archive;
}

export interface MergeChoice {
  ids: string[];
  name: string;
  designId: string;
  prompt: string;
  portraitId?: string;
}

export function mergeSelectedCharacters(project: Project, choice: MergeChoice): Project {
  const members = project.characters.filter(item => choice.ids.includes(item.id));
  const name = choice.name.trim();
  if (members.length < 2 || members.length !== choice.ids.length ||
      !members.some(item => item.id === choice.designId)) throw new Error('请选择至少两条有效角色记录和要保留的设计。');
  if (!name || name.length > 100 || project.characters.some(item =>
    !choice.ids.includes(item.id) && item.name.normalize('NFKC').trim() === name.normalize('NFKC'))) {
    throw new Error('请输入有效的角色名称，不能与未选中的角色重名。');
  }
  if (choice.portraitId && !members.some(item => item.id === choice.portraitId && item.basePortrait))
    throw new Error('所选立绘已变化，请重新选择。');
  if (project.worldBible?.links.some(link => link.kind === 'character' && link.status === 'confirmed' &&
    link.relation === 'distinct' && choice.ids.includes(link.from.recordId ?? '') && choice.ids.includes(link.to.recordId ?? '')))
    throw new Error('设定库已确认这些角色是不同人物，请先撤销冲突的关联。');
  return mergeCharacterGroups(project, [{ members, names: new Set(), choice: { ...choice, name } }]);
}

interface CharacterGroup {
  choice?: MergeChoice;
  members: Character[];
  names: Set<string>;
}

interface IdentityLink {
  index: number;
  name: string;
  alias: string;
  titleIntroduction: boolean;
}

const identityLinkCache = new WeakMap<Project['novel'], {
  rows: IdentityLink[];
  claims: Map<string, Set<string>>;
}>();

function sourceIdentityLinks(novel: Project['novel']) {
  const previous = identityLinkCache.get(novel);
  if (previous) return previous;
  const claims = new Map<string, Set<string>>();
  const rows: IdentityLink[] = [];
  const record = (index: number, name: string, alias: string, titleIntroduction = false) => {
    if (name === alias || !namedCharacterKey(name) || !namedCharacterKey(alias)) return;
    const names = claims.get(alias) ?? new Set<string>();
    names.add(name);
    claims.set(alias, names);
    rows.push({ index, name, alias, titleIntroduction });
  };
  novel.paragraphs.forEach((paragraph, index) => {
    for (const [, name, alias] of paragraph.text.matchAll(introduction)) {
      if (name[0] !== alias[0] || titledName.test(name)) continue;
      record(index, name, alias, true);
    }
    for (const [, first, relation, second] of paragraph.text.matchAll(explicitAlias)) {
      if (relation === '本名' || relation === '原名' || relation === '真名') record(index, second, first);
      else record(index, first, second);
    }
  });
  const evidence = { rows, claims };
  identityLinkCache.set(novel, evidence);
  return evidence;
}

function autoGroups(project: Project): CharacterGroup[] {
  const byName = new Map<string, CharacterGroup>();
  for (const character of project.characters) {
    const key = namedCharacterKey(character.name);
    if (!key) continue;
    const group = byName.get(key);
    if (group) group.members.push(character);
    else byName.set(key, { members: [character], names: new Set([key]) });
  }
  const independent = (members: Character[]) => members.filter(character => !character.id.startsWith('char-layered-')).length;
  const link = (name: string, alias: string) => {
    const left = byName.get(name);
    const right = byName.get(alias);
    if ((!left && !right) || (left && left === right)) return;
    const members = [...(left?.members ?? []), ...(right?.members ?? [])];
    if (independent(members) > 1) return;
    const group = { members, names: new Set([name, alias, ...(left?.names ?? []), ...(right?.names ?? [])]) };
    for (const key of group.names) byName.set(key, group);
  };

  // Require a verified identity mention in the paragraph that links the names.
  const characters = new Map(project.characters.map(character => [character.id, character]));
  const grounded = new Set<string>();
  const byParagraph = new Map<number, Set<string>>();
  for (const record of project.storyState?.identities ?? []) {
    const character = characters.get(record.characterId);
    if (!character) continue;
    const names = [character.name, ...character.aliases].map(name => name.trim())
      .filter(name => name && record.evidence.quote.includes(name)).map(namedCharacterKey).filter(key => key !== null);
    if (!names.length || exactSourceQuoteEnd(project, record.evidence) === null) continue;
    const index = idToIndex(record.evidence.paragraphId);
    const mentions = byParagraph.get(index) ?? new Set<string>();
    for (const name of names) {
      grounded.add(name);
      mentions.add(name);
    }
    byParagraph.set(index, mentions);
  }
  const verifiedFullNames = new Set(grounded);
  if (byParagraph.size) {
    const { rows, claims } = sourceIdentityLinks(project.novel);
    for (const { index, name, alias, titleIntroduction } of rows) {
      // A later use of the same title can veto a link. It cannot make a new
      // identity available until its own source paragraph has been analyzed.
      const mentions = byParagraph.get(index);
      if ((!mentions?.has(name) && !mentions?.has(alias)) || claims.get(alias)?.size !== 1) continue;
      if (!titleIntroduction && (!grounded.has(name) || !grounded.has(alias))) continue;
      if (!titledName.test(name)) verifiedFullNames.add(name);
      link(name, alias);
    }
  }
  for (const key of grounded) {
    const fullName = titledName.exec(key)?.[1];
    if (!fullName || !verifiedFullNames.has(fullName)) continue;
    link(fullName, key);
  }
  return [...new Set(byName.values())].filter(group =>
    (group.members.length > 1 || group.names.size > 1) && independent(group.members) <= 1);
}

/** Repair older analysis output at the data boundary and remap every presentation reference. */
export function reconcileNamedCharacters(project: Project): Project {
  // Indexed aliases must stay reversible. Only coalesce untouched duplicate
  // drafts of the exact same named occurrence, never independent identities.
  if (project.worldBible?.source === worldSource(project)) {
    const linked = new Set(project.worldBible.links.filter(link => link.kind === 'character')
      .flatMap(link => [link.from.recordId, link.to.recordId]));
    const occurrences = new Map<string, Set<string>>();
    for (const record of project.storyState?.identities ?? []) {
      const ids = occurrences.get(record.characterId) ?? new Set<string>();
      const end = exactSourceQuoteEnd(project, record.evidence);
      const key = end === null || record.provisional ? '' : JSON.stringify([end, record.presence, record.evidence.quote]);
      ids.add(key);
      occurrences.set(record.characterId, ids);
    }
    const drafts = new Map<string, CharacterGroup>();
    for (const c of project.characters) {
      const name = namedCharacterKey(c.name);
      const refs = occurrences.get(c.id);
      if (!name || !refs?.size || refs.has('') || linked.has(c.id) || !c.id.startsWith('char-layered-') ||
          c.visualDesign.status !== 'unreviewed' || c.mergedNames?.length || c.resolvedAliases?.length ||
          c.artDraft || c.assetArchive.length || c.basePortrait || Object.values(c.referenceImages).some(Boolean) ||
          Object.values(c.posePortraits).some(Boolean) || Object.values(c.expressionPortraits).some(Boolean)) continue;
      const key = JSON.stringify([name, [...refs].sort()]);
      const group = drafts.get(key) ?? { members: [] as Character[], names: new Set<string>() };
      group.members.push(c);
      drafts.set(key, group);
    }
    return mergeCharacterGroups(project, [...drafts.values()].filter(group => group.members.length > 1));
  }
  return mergeCharacterGroups(project, autoGroups(project));
}

export function mergeConfirmedCharacters(project: Project, leftId: string, rightId: string): Project {
  const characters = project.characters.filter(character => character.id === leftId || character.id === rightId);
  if (characters.length !== 2) throw new Error('请选择两条不同的角色记录。');
  return mergeCharacterGroups(project, [{ members: characters, names: new Set() }]);
}

function mergeCharacterGroups(project: Project, groups: CharacterGroup[]): Project {
  const replacements = new Map<string, string>();
  const merged = new Map<string, Character>();
  const records = project.storyState?.identities ?? [];
  for (const { members: group, names, choice } of groups) {
    if (new Set(group.map(character => character.id)).size !== group.length) continue;
    if (group.length === 1) {
      const character = group[0];
      const confirmed = [...names].filter(name => name !== namedCharacterKey(character.name));
      const resolvedAliases = [...new Set([...(character.resolvedAliases ?? []), ...confirmed])];
      if (resolvedAliases.length !== character.resolvedAliases?.length) {
        merged.set(character.id, { ...character, aliases: [...new Set([...character.aliases, ...confirmed])], resolvedAliases });
      }
      continue;
    }
    const ids = new Set(group.map(character => character.id));
    const firstById = new Map<string, number>();
    for (const record of records) {
      if (!ids.has(record.characterId) || record.presence !== 'present' || exactSourceQuoteEnd(project, record.evidence) === null) continue;
      const paragraph = idToIndex(record.evidence.paragraphId);
      firstById.set(record.characterId, Math.min(paragraph, firstById.get(record.characterId) ?? Infinity));
    }
    const cutoff = Math.min(...firstById.values()) + 1;
    const appearanceBefore = (character: Character) => character.baseAppearanceBefore ??
      character.appearanceFacts.reduce((end, fact) => fact.evidenceParagraphIds.reduce((latest, id) =>
        Math.max(latest, idToIndex(id) + 1), end), (firstById.get(character.id) ?? 0) + 1);
    const candidates = group.map(character => {
      const approvedBase = !!resolveApprovedBase(project, character);
      const eligible = appearanceBefore(character) <= cutoff;
      const rank = (eligible ? 32 : 0) + (approvedBase ? 16 : 0) +
        (character.visualDesign.status === 'edited' || character.visualDesign.status === 'approved' ? 8 : 0) +
        (isCompleteVisualDesign(character.visualDesign) ? 2 : 0) +
        (!character.id.startsWith('char-layered-') ? 1 : 0);
      return { character, approvedBase, rank };
    }).sort((a, b) => b.rank - a.rank ||
      (firstById.get(a.character.id) ?? Infinity) - (firstById.get(b.character.id) ?? Infinity) ||
      a.character.id.localeCompare(b.character.id));
    const { character: original, approvedBase } = choice
      ? candidates.find(item => item.character.id === choice.designId)! : candidates[0];
    let keep = original;
    const others = group.filter(item => item.id !== original.id);
    if (choice) {
      const owner = group.find(item => item.id === choice.portraitId);
      const portrait = owner?.basePortrait;
      const prompt = choice.prompt.trim();
      const edited = prompt !== characterPortraitDescription(original.visualDesign);
      if (edited && !prompt) throw new Error('立绘提示词不能为空。');
      const design = edited ? updateCharacterDesign(project, original.id, { portraitPrompt: prompt })
        .characters.find(item => item.id === original.id)!.visualDesign : original.visualDesign;
      const changed = edited || owner !== original;
      const mergedNames = [...new Set(group.flatMap(item => [item.name, ...(item.mergedNames ?? [])]))];
      keep = { ...original, name: choice.name, mergedNames, artDraft: undefined, visualDesign: design,
        aliases: [...original.aliases, ...mergedNames], resolvedAliases: [...(original.resolvedAliases ?? []), ...mergedNames],
        ...(changed ? { assetArchive: archiveOtherDesign(original), basePortrait: null, readingPose: 'base' as const,
          posePortraits: {}, expressionPortraits: {}, referenceImages: { front: null, side: null, back: null, face: null } } : {}) };
      if (changed && portrait && owner) {
        // Bind an explicitly chosen existing portrait to this design; preserve its actual prompt and source archive.
        const basis = { ...project, characters: project.characters.map(c => c.id === keep.id ? keep : c) };
        const bound = createGeneratedAsset(basis, { type: 'character', id: keep.id, kind: 'base' },
          portrait.dataUrl, portrait.meta?.prompt ?? '');
        const approved = resolveApprovedBase(project, owner) === portrait && project.visualStyle.status === 'approved';
        keep.basePortrait = { ...portrait, meta: { ...portrait.meta, ...bound.meta!,
          sourcePrompt: portrait.meta?.sourcePrompt ?? characterPortraitDescription(owner.visualDesign),
          createdAt: portrait.meta?.createdAt ?? bound.meta!.createdAt, approvalMode: 'manual',
          status: approved ? 'approved' : 'unreviewed' } };
      }
      if (owner) keep.baseAppearanceBefore = appearanceBefore(owner);
    }
    for (const character of others) replacements.set(character.id, keep.id);
    const facts = new Map<string, Set<string>>();
    for (const character of [keep, ...others]) {
      for (const fact of character.appearanceFacts) {
        const evidence = facts.get(fact.description) ?? new Set<string>();
        fact.evidenceParagraphIds.forEach(id => evidence.add(id));
        facts.set(fact.description, evidence);
      }
    }
    const alternativeNames = (list: string[]) => [...new Set(list)]
      .filter(name => name.trim() && name.normalize('NFKC').trim() !== keep.name.normalize('NFKC').trim());
    const mergedNames = [...new Set([keep, ...others].flatMap(c => c.mergedNames ?? []))];
    merged.set(keep.id, { ...keep, ...(mergedNames.length ? { mergedNames } : {}),
      aliases: alternativeNames([...keep.aliases, ...others.flatMap(character => [character.name.trim(), ...character.aliases]), ...names]),
      resolvedAliases: alternativeNames([...(keep.resolvedAliases ?? []), ...others.flatMap(character =>
        [character.name.trim(), ...(character.resolvedAliases ?? [])]), ...names]),
      ...(!choice && approvedBase ? { baseAppearanceBefore: appearanceBefore(keep) } : {}),
      appearanceFacts: [...facts].map(([description, evidence]) => ({ description, evidenceParagraphIds: [...evidence] })),
      assetArchive: [...keep.assetArchive, ...others.flatMap(archiveOtherDesign)]
    });
  }
  if (!merged.size) return project;
  const characters = project.characters.filter(character => !replacements.has(character.id))
    .map(character => merged.get(character.id) ?? character);
  if (!replacements.size) return { ...project, characters };

  const resolve = (id: string) => replacements.get(id) ?? id;
  const previousNames = new Map(project.characters.map(character => [character.id, character.name]));
  const remapSpeaker = <T extends { speakerId?: string | null; speakerName?: string | null }>(entry: T): T => {
    if (!entry.speakerId) return entry;
    const renamed = merged.has(entry.speakerId) && merged.get(entry.speakerId)?.name !== previousNames.get(entry.speakerId);
    if (!renamed && !replacements.has(entry.speakerId)) return entry;
    return { ...entry, speakerId: resolve(entry.speakerId), speakerName: entry.speakerName ?? previousNames.get(entry.speakerId) };
  };
  const plan = project.readingPlan;
  const removedDesign = Object.keys(plan.designVersions).some(id => replacements.has(id));
  const story = project.storyState;
  return {
    ...project,
    characters,
    worldBible: project.worldBible && { ...project.worldBible, revision: project.worldBible.revision + 1,
      links: project.worldBible.links.map(link => {
        if (link.kind !== 'character') return link;
        const remap = (endpoint: typeof link.from) => endpoint.recordId && replacements.has(endpoint.recordId)
          ? { ...endpoint, recordId: resolve(endpoint.recordId) } : endpoint;
        return { ...link, from: remap(link.from), to: remap(link.to) };
      }).filter(link => link.kind !== 'character' || !link.from.recordId || link.from.recordId !== link.to.recordId) },
    dialogueLines: project.dialogueLines.map(line => ({ ...remapSpeaker(line),
      segments: line.segments?.map(remapSpeaker), anchors: line.anchors?.map(remapSpeaker) })),
    scenes: project.scenes.map(scene => ({ ...scene,
      cgCast: scene.cgCast?.map(role=>({...role,characterId:resolve(role.characterId)}))
        .filter((role,i,all)=>all.findIndex(r=>r.characterId===role.characterId)===i),
      presentCharacters: [...new Set(scene.presentCharacters.map(resolve))] })),
    visualShots: project.visualShots?.map(shot => shot.characterId && replacements.has(shot.characterId)
      ? { ...shot, characterId: resolve(shot.characterId) } : shot),
    readingPlan: removedDesign ? { ...plan,
      designVersions: Object.fromEntries(Object.entries(plan.designVersions).filter(([id]) => !replacements.has(id))) } : plan,
    storyState: story && { ...story, identities: story.identities.map(record => ({ ...record, characterId: resolve(record.characterId) })),
      windows: story.windows.map(window => ({ ...window, reports: window.reports.map(report =>
        report.targetId && replacements.has(report.targetId) ? { ...report, targetId: resolve(report.targetId) } : report) })),
      bookPreparation: story.bookPreparation && { ...story.bookPreparation,
        visualReviews: Object.fromEntries(Object.entries(story.bookPreparation.visualReviews ?? {}).filter(([id]) => !replacements.has(id))) }
    }
  };
}
