import type { Character, Paragraph, Project, Scene } from './schema';
import { exactSourceQuoteEnd, groundedNarrativeText, narrativeFrameRegion, sceneNarrativeFrame } from './presentation-scene';
import { WorldProposal, WORLD_INDEX_VERSION, WORLD_PROMPT_VERSION, type WorldBible, type WorldCandidateEntry,
  type WorldKindName, type WorldLink, type WorldProposalInput } from './worldbible-schema';
import type { SceneEvidenceRef } from './schema';
import { idToIndex } from './novel-parser';

const normalize = (value: string) => value.normalize('NFKC').trim();
const genericPerson = /^(?:他|她|黑衣人|那人|(?:这名|那名|这位|那位|那个|这一个|一个|一名|一位|两名|另一名|另一个|另一位)?(?:女生|男生|女人|男人|老人|孩子|老师|警察|学生|医生|店员|陌生人)|某人|对方)$/u;
const genericPlace = /^(?:这里|那里|卧室|寝室|房间|客房|病房|教室|走廊|书房|会议室|办公室|院子|院内|门口|室内|室外|街道|大厅|地下室|学校|医院|宿舍|家里|未知|不明)$/u;
const sameCue = /^(?:[，、 ]|(?:原来|原本|其实|也|曾经|仍然|便|就|正|的|是|叫|作|称|为|本名|真名|原名|名字|别名|又名|人称|绰号|即|相同|同一|又)){1,25}$/u;
const explicitSame = /本名|真名|原名|也叫|又名|别名|人称|绰号|就是|即是|同一/u;
const distinctCue = /不同|不是同一|各有|分别|另一个|另一处|两名|两栋/u;
const parentCue = /属于|位于|设在|坐落|里面|内的|中的|楼内|校内|下辖/u;
const explicitNames = /([\p{Script=Han}]{2,6})[，,（(]?\s*(?:本名|真名|原名|又名|也叫|人称|绰号(?:是)?)[：:\s]*([\p{Script=Han}]{2,6})(?=[，,。！？；：”」）)]|$)/gu;
const personCue = /(?:^|[，。！？：；\s“”])([\p{Script=Han}]{2,5})(?=轻声说|低声说|答道|问道|说道|回答|说[:：“「]|走进|回到|推门|抬手)/gu;
const placeCue = /(?:走进|来到|回到|抵达|赶到|离开|位于|住在|坐在|身在)(?:了|那座|那间|这间)?([^\s，。！？，：；、“”「」]{2,14}?)(?=[，。！？：；、“”「」]|$)/gu;
const knownPlaces = /[\p{Script=Han}]{2,10}?(?:宿舍楼下|宿舍楼|委员会|博物馆|派出所|大学|旅馆|走廊|医院|书房|仓库|山洞|礼堂|码头|地下室|值班房|讯问室|砖仓|石门厅|木库房|河站)/gu;

// This synchronous, browser-safe fingerprint binds the index to the exact UTF-16 source.
export function worldDigest(value: string): string {
  let a = 2166136261, b = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 0x85ebca6b);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

const sources = new WeakMap<Project['novel'], string>();
export function worldSource(project: Pick<Project, 'novel'>): string {
  const saved = sources.get(project.novel);
  if (saved) return saved;
  const hash = worldDigest(project.novel.fullText);
  sources.set(project.novel, hash);
  return hash;
}

export function activeWorld(project: Pick<Project, 'novel' | 'worldBible'>): WorldBible | undefined {
  const index = project.worldBible;
  return index?.enabled && index.source === worldSource(project) ? index : undefined;
}

function linkedId(proposal: WorldProposalInput) {
  const endpoints = proposal.relation === 'distinct' ? [proposal.from, proposal.to].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b))) : [proposal.from, proposal.to];
  return 'wlink-' + worldDigest(JSON.stringify([proposal.kind, proposal.relation, endpoints, proposal.proof]));
}

function groundedEnd(project: Project, ref: SceneEvidenceRef) {
  return exactSourceQuoteEnd(project, ref);
}

function sourceSame(proof: string, left: string, right: string) {
  if (left === right || !explicitSame.test(proof)) return false;
  const between = (a: string, b: string) => {
    const index = proof.indexOf(a);
    const after = index < 0 ? -1 : proof.indexOf(b, index + a.length);
    return after >= 0 && sameCue.test(proof.slice(index + a.length, after));
  };
  return between(left, right) || between(right, left);
}

export function validateWorldProposal(project: Project, input: unknown, origin: WorldLink['origin']): WorldLink | null {
  const parsed = WorldProposal.safeParse(input);
  if (!parsed.success) return null;
  const p = parsed.data;
  const a = groundedEnd(project, p.from.evidence), b = groundedEnd(project, p.to.evidence);
  const reveal = groundedEnd(project, p.proof);
  if (a === null || b === null || reveal === null || !p.from.evidence.quote.includes(p.from.name) ||
      !p.to.evidence.quote.includes(p.to.name) || !p.proof.quote.includes(p.from.name) ||
      !p.proof.quote.includes(p.to.name) || (p.relation === 'parent' && p.kind !== 'location')) return null;
  const at = project.novel.paragraphs[idToIndex(p.proof.paragraphId)];
  if (!at || !groundedNarrativeText(at.text, reveal - at.start).includes(p.proof.quote)) return null;
  if (p.kind === 'location' && [p.from.evidence, p.to.evidence, p.proof].some(ref =>
    (narrativeFrameRegion(project, idToIndex(ref.paragraphId), groundedEnd(project, ref)!) ?? 'current') !== 'current')) return null;
  if (p.relation === 'parent' && (!parentCue.test(p.proof.quote) || p.from.name === p.to.name)) return null;
  if (p.relation === 'distinct' && !distinctCue.test(p.proof.quote) && origin !== 'manual') return null;
  if (p.relation === 'same' && !sourceSame(p.proof.quote, p.from.name, p.to.name) && origin !== 'manual') return null;
  // Unqualified roles are useful search tokens. Only explicit source relations or manual selection can bind them.
  if (p.from.name === p.to.name && (origin !== 'manual' || !p.from.recordId || !p.to.recordId ||
      p.from.recordId === p.to.recordId)) return null;
  return { ...p, id: linkedId(p), reveal: Math.max(a, b, reveal), origin,
    status: origin === 'manual' ? 'confirmed' : 'candidate' };
}

function anchorsFor(project: Project, kind: WorldKindName, recordId: string) {
  return kind === 'character'
    ? (project.storyState?.identities ?? []).filter(item => item.characterId === recordId).map(item => item.evidence)
    : project.scenes.filter(scene => scene.id === recordId || scene.locationId === recordId).flatMap(scene => scene.evidenceRefs);
}

function endpointId(project: Project, kind: WorldKindName, endpoint: WorldProposalInput['from']): string | undefined {
  if (endpoint.recordId) {
    const valid = kind === 'character' ? project.characters.some(c => c.id === endpoint.recordId) :
      project.scenes.some(scene => scene.type === 'background' && (scene.id === endpoint.recordId || scene.locationId === endpoint.recordId));
    return valid ? endpoint.recordId : undefined;
  }
  const reference = endpoint.evidence;
  const evidenceMatches = (e: SceneEvidenceRef) => e.paragraphId === reference.paragraphId &&
    groundedEnd(project, e) !== null && e.quote.includes(endpoint.name) &&
    (reference.quote.includes(e.quote) || e.quote.includes(reference.quote));
  const ids = kind === 'character'
    ? (project.storyState?.identities ?? []).filter(item => item.presence !== 'unknown' &&
      evidenceMatches(item.evidence) && project.characters.some(c => c.id === item.characterId &&
        (c.name === endpoint.name || c.aliases.includes(endpoint.name)))).map(item => item.characterId)
    : project.scenes.filter(scene => scene.type === 'background' && (scene.narrativeFrame ?? 'current') === 'current' &&
      scene.location === endpoint.name && scene.evidenceRefs.some(evidenceMatches)).map(scene => scene.id);
  const found = [...new Set(ids)];
  if (found.length === 1) return found[0];
  if (found.length || kind !== 'character' || /^(?:他|她|女生|男生|某人|警察|老师)$/u.test(endpoint.name)) return undefined;
  const proofOffset = groundedEnd(project, reference);
  const compatible = (project.storyState?.identities ?? []).filter(record => record.presence === 'present' &&
    record.evidence.quote.includes(endpoint.name) && (groundedEnd(project, record.evidence) ?? Infinity) <= (proofOffset ?? -1) &&
    (!genericPerson.test(endpoint.name) || idToIndex(reference.paragraphId) - idToIndex(record.evidence.paragraphId) <= 2));
  const prior = [...new Set(compatible.filter(record => project.characters.some(c => c.id === record.characterId &&
    (c.name === endpoint.name || c.aliases.includes(endpoint.name)))).map(record => record.characterId))];
  return prior.length === 1 ? prior[0] : undefined;
}

export function confirmWorldWindow(project: Project, start: number, end: number): Project {
  const state = activeWorld(project);
  if (!state) return project;
  const low = project.novel.paragraphs[start]?.start ?? 0;
  const high = project.novel.paragraphs[end - 1]?.end ?? low;
  let changed = false;
  const candidates = new Map(state.candidates.map(item => [item.id, item]));
  const characterNames = new Map(project.characters.map(character => [character.id, [character.name, ...character.aliases]]));
  const evidence = (kind: WorldKindName, names: string[], ref: SceneEvidenceRef) => {
    const index = idToIndex(ref.paragraphId);
    if (index < start || index >= end) return;
    const finish = groundedEnd(project, ref);
    if (finish === null) return;
    const chapter = state.chapters.find(row => index >= row.start && index < row.end)?.id;
    for (const name of names) {
      const match = ref.quote.indexOf(name);
      if (!name || match < 0 || ref.quote.indexOf(name, match + name.length) >= 0) continue;
      const id = 'w-' + worldDigest(`${kind}:${normalize(name)}`);
      const prior = candidates.get(id);
      if (prior?.mentions.some(item => item.paragraphId === ref.paragraphId && item.quote.includes(name) &&
        item.start <= finish - ref.quote.length + match && finish - ref.quote.length + match + name.length <= item.end)) continue;
      if (!prior && candidates.size >= 8000) continue;
      const mention = { ...ref, start: finish - ref.quote.length, end: finish };
      const mentions = [...(prior?.mentions ?? []), mention].sort((a, b) => a.start - b.start);
      if (mentions.length > 12) mentions.splice(11, mentions.length - 12);
      candidates.set(id, { id, name, kind, count: (prior?.count ?? 0) + 1, mentions,
        ambiguous: prior?.ambiguous ?? (kind === 'character' ? genericPerson : genericPlace).test(name),
        cooccurrences: prior?.cooccurrences ?? [], chapterIds: [...new Set([...(prior?.chapterIds ?? []), ...(chapter ? [chapter] : [])])].slice(0, 512) });
      changed = true;
    }
  };
  for (const record of project.storyState?.identities ?? []) {
    if (record.presence === 'unknown') continue;
    evidence('character', characterNames.get(record.characterId) ?? [], record.evidence);
  }
  for (const scene of project.scenes) if (scene.type === 'background') {
    for (const ref of scene.evidenceRefs) evidence('location', [scene.location], ref);
  }
  const links = state.links.map(link => {
    if (link.status !== 'candidate' || link.origin === 'manual' || link.reveal > high || link.reveal < low) return link;
    const fromId = endpointId(project, link.kind, link.from);
    const toId = endpointId(project, link.kind, link.to);
    if (!fromId || !toId || fromId === toId) return link;
    changed = true;
    return { ...link, status: 'confirmed' as const, from: { ...link.from, recordId: fromId }, to: { ...link.to, recordId: toId } };
  });
  return changed ? { ...project, worldBible: { ...state, links, candidates: [...candidates.values()], revision: state.revision + 1 } } : project;
}

export function setWorldLinkStatus(project: Project, id: string, status: 'confirmed' | 'rejected'): Project {
  const state = activeWorld(project);
  const prior = state?.links.find(item => item.id === id);
  if (!state || !prior) throw new Error('没有找到该身份关联。');
  const fromId = endpointId(project, prior.kind, prior.from);
  const toId = endpointId(project, prior.kind, prior.to);
  if (status === 'confirmed' && (!fromId || !toId || fromId === toId)) throw new Error('请先在相关窗口识别两个独立的档案。');
  const updated = { ...prior, status, origin: 'manual' as const,
    from: { ...prior.from, recordId: fromId }, to: { ...prior.to, recordId: toId } };
  return reviseLink(project, state, updated);
}

function reviseLink(project: Project, state: WorldBible, link: WorldLink): Project {
  const at = new Date().toISOString();
  const links = state.links.some(row => row.id === link.id) ? state.links.map(row => row.id === link.id ? link : row) : [...state.links, link];
  if (links.length > 10000 || state.changes.length >= 10000) throw new Error('身份关联记录已达到上限。');
  return { ...project, worldBible: { ...state, links, revision: state.revision + 1,
    changes: [...state.changes, { id: `wedit-${state.revision + 1}`, linkId: link.id, status: link.status, at }] } };
}

export function manuallyLinkWorld(project: Project, kind: WorldKindName, relation: WorldProposalInput['relation'],
  fromId: string, toId: string, proof: SceneEvidenceRef): Project {
  const state = activeWorld(project);
  if (!state || fromId === toId) throw new Error('请选择两个不同的有效档案。');
  const nameOf = (id: string) => kind === 'character' ? project.characters.find(row => row.id === id)?.name
    : project.scenes.find(scene => scene.type === 'background' && scene.id === id)?.location;
  const from = nameOf(fromId), to = nameOf(toId);
  if (!from || !to) throw new Error('档案已不存在。');
  const evidence = (id: string, name: string) => anchorsFor(project, kind, id)
    .filter(ref => groundedEnd(project, ref) !== null && ref.quote.includes(name))
    .sort((a, b) => groundedEnd(project, a)! - groundedEnd(project, b)!)[0] ?? proof;
  const link = validateWorldProposal(project, { kind, relation, proof,
    from: { name: from, recordId: fromId, evidence: evidence(fromId, from) },
    to: { name: to, recordId: toId, evidence: evidence(toId, to) } }, 'manual');
  if (!link) throw new Error('关联需要同一段唯一逐字原文，须包含两方称谓并符合叙事层或地点层级。');
  if (relation === 'parent') {
    const children = new Set([fromId]);
    let next = toId;
    while (next) {
      if (children.has(next)) throw new Error('上级地点不能形成循环。');
      children.add(next);
      next = state.links.find(row => row.kind === 'location' && row.status === 'confirmed' &&
        row.relation === 'parent' && row.from.recordId === next)?.to.recordId ?? '';
    }
  }
  return reviseLink(project, state, link);
}

const validatedLinks = new WeakMap<Project, WorldLink[]>();
function usableLinks(project: Project, index: WorldBible): WorldLink[] {
  const cached = validatedLinks.get(project);
  if (cached) return cached;
  const links = index.links.filter(link => {
    if (link.status !== 'confirmed' || !link.from.recordId || !link.to.recordId) return false;
    const check = validateWorldProposal(project, link, link.origin);
    if (!check || check.reveal !== link.reveal) return false;
    const matches = (endpoint: WorldLink['from']) => link.kind === 'character' ? project.characters.some(c => c.id === endpoint.recordId &&
      (c.name === endpoint.name || c.aliases.includes(endpoint.name))) : project.scenes.some(s => s.type === 'background' &&
        (s.id === endpoint.recordId || s.locationId === endpoint.recordId) &&
        (s.location === endpoint.name || s.locationAliases?.includes(endpoint.name)));
    return matches(link.from) && matches(link.to);
  });
  validatedLinks.set(project, links);
  return links;
}

/** Resolve a reversible identity mapping from evidence visible at the given source offset. */
export function worldRecordId(project: Project, kind: WorldKindName, id: string, sourceOffset: number): string {
  const state = activeWorld(project);
  if (!state?.links.length) return id;
  const links = usableLinks(project, state).filter(link => link.kind === kind && link.reveal <= sourceOffset);
  const traversed = new Set([id]);
  let current = id;
  for (;;) {
    const outgoing = links.filter(link => link.relation === 'same' && link.from.recordId === current);
    const manual = outgoing.filter(link => link.origin === 'manual');
    const target = new Set((manual.length ? manual : outgoing).map(link => link.to.recordId!));
    if (target.size === 0) return current;
    if (target.size > 1) return id;
    const next = [...target][0];
    if (traversed.has(next) || links.some(link => link.relation === 'distinct' &&
      ((link.from.recordId === next && traversed.has(link.to.recordId!)) ||
       (link.to.recordId === next && traversed.has(link.from.recordId!))))) return id;
    traversed.add(next);
    current = next;
  }
}

export function worldLocationId(project: Project, scene: Scene, sourceOffset: number): string | null | undefined {
  if (!activeWorld(project) || sceneNarrativeFrame(project, scene) !== 'current') return scene.locationId;
  const target = worldRecordId(project, 'location', scene.id, sourceOffset);
  const scoped = (candidate: Scene): string | null | undefined => {
    if (!candidate.locationId || candidate.locationAuthority === 'manual' || candidate.locationId.startsWith('loc-world-')) return candidate.locationId;
    const ref = candidate.transitionEvidence;
    const at = ref && groundedEnd(project, ref);
    if (ref && typeof at === 'number' && at <= sourceOffset && /回到|重返|再到|同一|原来的/u.test(ref.quote)) {
      const earlier = project.scenes.filter(row => row.paragraphStartIdx < candidate.paragraphStartIdx && row.type === 'background' &&
        row.location === candidate.location && sceneNarrativeFrame(project, row) === 'current' && row.locationId);
      if (earlier.length === 1) return scoped(earlier[0]);
    }
    return `loc-world-${worldDigest(JSON.stringify([candidate.location, candidate.evidenceRefs[0] ?? candidate.id]))}`;
  };
  if (target === scene.id) return scoped(scene);
  const canonical = project.scenes.find(row => row.id === target);
  return canonical ? scoped(canonical) ?? `loc-world-${worldDigest(canonical.id)}` : scoped(scene);
}

export function scopedWorldLocation(project: Project, name: string, ref: SceneEvidenceRef,
  frame: Scene['narrativeFrame']): string | null {
  if (genericPlace.test(name)) return null;
  const at = idToIndex(ref.paragraphId);
  const previous = project.scenes.filter(scene => scene.type === 'background' && scene.location === name &&
    sceneNarrativeFrame(project, scene) === frame && scene.paragraphStartIdx <= at &&
    !!scene.locationId && scene.evidenceRefs.some(quote =>
      (groundedEnd(project, quote) ?? Infinity) <= (groundedEnd(project, ref) ?? -1)));
  const uniqueReturn = frame === 'current' && /回到|重返|再到|同一|原来的/u.test(ref.quote);
  const earlier = previous.filter(scene => scene.paragraphStartIdx < at);
  const scope = uniqueReturn && earlier.length ? earlier : previous;
  const matches = scope.filter(scene => scene.paragraphStartIdx === at ||
    (frame === 'current' && (/回到|重返|再到|仍在|同一|原来的/u.test(ref.quote) ||
      (scene.paragraphEndIdx >= at && !/另一个|另一处|不同/u.test(ref.quote)))));
  const ids = new Set(matches.map(scene => worldLocationId(project, scene, groundedEnd(project, ref) ?? 0)!));
  if (ids.size === 1) return [...ids][0];
  return 'loc-world-' + worldDigest(JSON.stringify([name, frame, ref]));
}

const knownPeopleCache = new WeakMap<Project, Map<string, Map<string, number>>>();
function knownPeopleIndex(project: Project) {
  const old = knownPeopleCache.get(project);
  if (old) return old;
  const characters = new Map(project.characters.map(character => [character.id, character]));
  const index = new Map<string, Map<string, number>>();
  for (const row of project.storyState?.identities ?? []) {
    const character = characters.get(row.characterId);
    const end = groundedEnd(project, row.evidence);
    if (!character || end === null || row.presence === 'unknown') continue;
    const names = index.get(character.id) ?? new Map<string, number>();
    for (const name of [character.name, ...character.aliases]) if (name && row.evidence.quote.includes(name)) {
      names.set(name, Math.min(names.get(name) ?? Infinity, end));
    }
    index.set(character.id, names);
  }
  knownPeopleCache.set(project, index);
  return index;
}

export function worldKnownPeople(project: Project, offset: number) {
  const index = knownPeopleIndex(project);
  return project.characters.flatMap(character => {
    const dates = index.get(character.id);
    const named = [character.name, ...character.aliases].filter(name => (dates?.get(name) ?? Infinity) <= offset);
    if (!named.length) return [];
    return [{ id: character.id, name: named[0], aliases: named.slice(1) }];
  });
}

export function worldKnownPerson(project: Project, id: string, name: string, offset: number): boolean {
  return (knownPeopleIndex(project).get(id)?.get(name) ?? Infinity) <= offset;
}

export function worldPortraitCharacter(project: Project, id: string, offset: number, leadingSpeaker?: string): Character | undefined {
  const raw = project.characters.find(item => item.id === id);
  if (!raw || !activeWorld(project)) return raw;
  const canonical = project.characters.find(item => item.id === worldRecordId(project, 'character', id, offset)) ?? raw;
  const appeared = (item: Character) => {
    if (worldKnownPerson(project, item.id, item.name, offset) ||
        item.mergedNames?.some(name => worldKnownPerson(project, item.id, name, offset))) return true;
    // An explicit speaker tag can precede the first indexed identity by many
    // chapters. It reveals this name only, never a linked or concealed identity.
    if (item === raw && leadingSpeaker && leadingSpeaker === item.name && !genericPerson.test(item.name) &&
        !project.characters.some(other => other.id !== id &&
          (other.name === item.name || other.aliases.includes(item.name)))) return true;
    if (!item.name || knownPeopleIndex(project).has(item.id) ||
        project.characters.filter(row => row.name === item.name).length !== 1) return false;
    const first = project.novel.fullText.indexOf(item.name);
    return first >= 0 && first + item.name.length <= offset;
  };
  const clothing = (item: Character) => item.appearanceFacts.filter(fact =>
    /服装|衣|裙|裤|袍|制服|外套|斗篷|衫/u.test(fact.description)).flatMap(fact => fact.evidenceParagraphIds.map(ref => ({
      value: fact.description.trim(), paragraph: project.novel.paragraphs[idToIndex(ref)]
    }))).filter(fact => fact.paragraph && fact.paragraph.end <= offset)
    .sort((left, right) => left.paragraph.start - right.paragraph.start);
  const compatible = (item: Character) => {
    const facts = clothing(item);
    const first = facts[0];
    const approved = item.baseAppearanceBefore === undefined ? first :
      facts.filter(fact => idToIndex(fact.paragraph.id) < item.baseAppearanceBefore!).at(-1);
    return !approved || facts.at(-1)?.value === approved.value;
  };
  if (canonical !== raw && canonical.basePortrait?.meta?.status === 'approved' && appeared(canonical)) {
    const cutoff = (item: Character) => item.appearanceFacts.filter(fact => fact.evidenceParagraphIds.some(ref =>
      (project.novel.paragraphs[idToIndex(ref)]?.end ?? Infinity) <= offset)).map(fact => fact.description.trim());
    const baseline = new Set(cutoff(canonical));
    if (compatible(canonical) && cutoff(raw).every(fact => baseline.has(fact))) return canonical;
  }
  return appeared(raw) && compatible(raw) ? raw : undefined;
}

export function worldHints(project: Project, batch: readonly Pick<Paragraph, 'text' | 'start' | 'end'>[]) {
  const state = activeWorld(project);
  if (!state || !batch.length) return {};
  const end = batch.at(-1)!.end;
  const candidates = state.candidates.filter(candidate => batch.some(part => part.text.includes(candidate.name)) &&
    candidate.mentions[0].end <= end).slice(0, 32);
  return { worldHints: candidates.map(({ kind, name }) => ({ kind, name })),
    worldRelations: usableLinks(project, state).filter(link => link.reveal <= end &&
      candidates.some(row => row.name === link.from.name || row.name === link.to.name)).slice(0, 16)
      .map(({ relation, from, to }) => ({ relation, from: from.name, to: to.name })) };
}

function occurrenceAnchor(paragraph: Paragraph, offset: number, length: number) {
  let start = offset, end = offset + length, quote = paragraph.text.slice(start, end);
  while (paragraph.text.indexOf(quote) !== paragraph.text.lastIndexOf(quote) && end - start < 80) {
    const previous = end - start;
    start = Math.max(0, start - 6); end = Math.min(paragraph.text.length, end + 6);
    quote = paragraph.text.slice(start, end);
    if (end - start === previous) break;
  }
  return paragraph.text.indexOf(quote) === paragraph.text.lastIndexOf(quote)
    ? { paragraphId: paragraph.id, quote, start: paragraph.start + start, end: paragraph.start + end } : null;
}

interface TermNode { children: Map<string, TermNode>; rows: WorldCandidateEntry[] }

/** Scan discovered spellings without testing every term against every paragraph. */
function indexOccurrences(project: Project, rows: Map<string, WorldCandidateEntry>, chapters: WorldBible['chapters']) {
  const trie: TermNode = { children: new Map(), rows: [] };
  for (const row of rows.values()) {
    let node = trie;
    for (const letter of row.name.split('')) {
      const next: TermNode = node.children.get(letter) ?? { children: new Map(), rows: [] };
      node.children.set(letter, next);
      node = next;
    }
    node.rows.push(row);
  }
  const seen = new Set<string>();
  const cooccurrences = new Map<string, Map<string, number>>();
  let chapterIndex = 0;
  for (const [number, paragraph] of project.novel.paragraphs.entries()) {
    while (chapters[chapterIndex] && number >= chapters[chapterIndex].end) chapterIndex++;
    const chapter = chapters[chapterIndex]?.id;
    const inParagraph = new Set<string>();
    const attempts = new Map<string, number>();
    for (let offset = 0; offset < paragraph.text.length; offset++) {
      let node = trie.children.get(paragraph.text[offset]);
      for (let end = offset + 1; node; end++) {
        for (const row of node.rows) {
          if (!seen.has(row.id)) {
            seen.add(row.id);
            row.count = 0; row.mentions = []; row.chapterIds = [];
          }
          row.count++;
          if (chapter && row.chapterIds.at(-1) !== chapter && row.chapterIds.length < 512) row.chapterIds.push(chapter);
          if (inParagraph.size < 24) inParagraph.add(row.id);
          const tries = attempts.get(row.id) ?? 0;
          if (tries >= 16 || (row.mentions.length >= 12 && row.mentions[11].paragraphId === paragraph.id)) continue;
          attempts.set(row.id, tries + 1);
          const ref = occurrenceAnchor(paragraph, offset, end - offset);
          if (ref) {
            if (row.mentions.length < 12) row.mentions.push(ref); else row.mentions[11] = ref;
          }
        }
        node = node.children.get(paragraph.text[end]);
      }
    }
    for (const id of inParagraph) {
      const nearby = cooccurrences.get(id) ?? new Map<string, number>();
      for (const other of inParagraph) if (id !== other && (nearby.size < 48 || nearby.has(other))) {
        nearby.set(other, (nearby.get(other) ?? 0) + 1);
      }
      cooccurrences.set(id, nearby);
    }
  }
  for (const [key, row] of rows) {
    if (!row.mentions.length) { rows.delete(key); continue; }
    row.cooccurrences = [...(cooccurrences.get(row.id) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
  }
}

export function bootstrapWorldBible(project: Project): WorldBible {
  const source = worldSource(project);
  const saved = project.worldBible;
  if (saved?.source === source && saved.indexVersion === WORLD_INDEX_VERSION && saved.promptVersion === WORLD_PROMPT_VERSION) {
    return saved.enabled ? { ...saved, cacheHits: saved.cacheHits + 1, revision: saved.revision + 1 }
      : { ...saved, enabled: true, revision: saved.revision + 1 };
  }
  const chapters = project.novel.chapters.map(chapter =>
    ({ id: chapter.id, start: chapter.paragraphStartIdx, end: chapter.paragraphEndIdx }));
  const rows = new Map<string, WorldCandidateEntry>();
  const links: WorldLink[] = [];
  const sourceRelations = new Map<string, Set<string>>();
  const qualifiedExisting = new Map<string, { character: Set<string>; location: Set<string> }>();
  const existing = (id: string) => {
    const row = qualifiedExisting.get(id) ?? { character: new Set<string>(), location: new Set<string>() };
    qualifiedExisting.set(id, row); return row;
  };
  const characters = new Map(project.characters.map(row => [row.id, row]));
  for (const record of project.storyState?.identities ?? []) {
    const char = characters.get(record.characterId);
    if (char) for (const name of [char.name, ...char.aliases]) if (record.evidence.quote.includes(name)) existing(record.evidence.paragraphId).character.add(name);
  }
  for (const scene of project.scenes) if (scene.type === 'background') {
    for (const ref of scene.evidenceRefs) if (ref.quote.includes(scene.location)) existing(ref.paragraphId).location.add(scene.location);
  }
  let chapterIndex = 0;
  for (const [i, paragraph] of project.novel.paragraphs.entries()) {
    while (chapters[chapterIndex] && i >= chapters[chapterIndex].end) chapterIndex++;
    const chapter = chapters[chapterIndex]?.id;
    const here = new Set<string>();
    const add = (kind: WorldKindName, raw: string, offset: number, length: number) => {
      const name = normalize(raw);
      if (!name || name.length > 100 || offset < 0 || /^\d+$/u.test(name)) return;
      const key = `${kind}:${name}`;
      if (here.has(`${key}:${offset}`)) return;
      here.add(`${key}:${offset}`);
      const mention = occurrenceAnchor(paragraph, offset, length);
      if (!mention) return;
      const entry = rows.get(key) ?? (rows.size < 8000 ? { id: `w-${worldDigest(key)}`, kind, name, count: 0,
        mentions: [], cooccurrences: [], chapterIds: [], ambiguous: (kind === 'character' ? genericPerson : genericPlace).test(name) } : undefined);
      if (!entry) return;
      entry.count++;
      if (chapter && !entry.chapterIds.includes(chapter) && entry.chapterIds.length < 512) entry.chapterIds.push(chapter);
      if (entry.mentions.length < 12) entry.mentions.push(mention);
      else entry.mentions[11] = mention;
      rows.set(key, entry);
    };
    for (const [kind, pattern] of [['character', personCue], ['location', placeCue], ['location', knownPlaces]] as const) {
      for (const match of paragraph.text.matchAll(pattern)) {
        const raw = match[1] ?? match[0];
        const name = kind === 'location'
          ? raw.split(/(?:走进|来到|回到|抵达|赶到|离开|位于|属于|提起|又名|也叫|看见|住在|坐在|身在)/u).at(-1)!
          : raw;
        if (name.length < 2) continue;
        add(kind, name, match.index + match[0].lastIndexOf(name), name.length);
      }
    }
    for (const match of paragraph.text.matchAll(explicitNames)) {
      const [quote, from, to] = match;
      add('character', from, match.index, from.length);
      add('character', to, match.index + quote.lastIndexOf(to), to.length);
      const proof = { paragraphId: paragraph.id, quote };
      const proposal = validateWorldProposal(project, { kind: 'character', relation: 'same',
        from: { name: from, evidence: proof }, to: { name: to, evidence: proof }, proof }, 'source');
      if (proposal && links.length < 10000) {
        links.push(proposal);
        const targets = sourceRelations.get(from) ?? new Set<string>();
        targets.add(to); sourceRelations.set(from, targets);
      }
    }
    const imported = qualifiedExisting.get(paragraph.id);
    for (const kind of ['character', 'location'] as const) for (const name of imported?.[kind] ?? []) {
      let offset = paragraph.text.indexOf(name);
      while (offset >= 0 && name.length) {
        add(kind, name, offset, name.length);
        offset = paragraph.text.indexOf(name, offset + name.length);
      }
    }
  }
  indexOccurrences(project, rows, chapters);
  for (const row of rows.values()) {
    row.ambiguous ||= (sourceRelations.get(row.name)?.size ?? 0) > 1;
  }
  return { enabled: true, schemaVersion: 1, indexVersion: WORLD_INDEX_VERSION, promptVersion: WORLD_PROMPT_VERSION,
    revision: (saved?.revision ?? 0) + 1, source, scannedParagraphs: project.novel.paragraphs.length, chapters,
    candidates: [...rows.values()], links: [...new Map(links.map(link => [link.id, link])).values()],
    cacheHits: 0, processed: [], changes: [], dependencies: { story: 1, presentation: 1 } };
}

export { genericPerson as unqualifiedWorldPerson, genericPlace as unqualifiedWorldPlace };
