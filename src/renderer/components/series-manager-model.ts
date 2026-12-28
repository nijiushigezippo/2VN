import type { Character, Project, Series, VisualAsset } from '@shared/schema';
import { availableSeriesCast, seriesMatches, useSeriesLook } from '@shared/series';

type Member = Series['cast'][number];

// Opt-in inheritance belongs to this series only. Keep local photos and artwork.
export function detachSeries(book:Project): Project {
  return {
    ...book, series:undefined, characters:book.characters.map(c=>({
      ...c, seriesIdentity:undefined, seriesLocalId:undefined, independentLook:undefined,
      readingRole:c.readingRole?.carry ? {...c.readingRole,carry:false} : c.readingRole
    }))
  };
}

export function seriesVolumeProblem(volume: number, occupied: number[], series?: Series) {
  if (!Number.isInteger(volume) || volume < 1 || volume > 9999) return '卷号应为 1 至 9999 的整数。';
  if (occupied.includes(volume)) return '此卷号已使用。';
  if (series?.cast.some(member => member.volume >= volume)) return '本卷需排在已继承造型的来源卷之后。';
  return '';
}

function manualPicture(asset?: VisualAsset | null) {
  return !!asset && (!asset.meta || asset.meta.status !== 'approved' || asset.meta.reveal ||
    asset.meta.prompt.startsWith('用户导入') || asset.meta.prompt.startsWith('用户确认的已有'));
}

export function readyForLook(book: Project, actor: Character) {
  return book.visualStyle.status === 'approved' && actor.visualDesign.status === 'approved' &&
    !actor.visualDesign.pendingPortraitReview;
}

// A unique name is only a proposal. Even eligible pairs require an explicit choice.
export function listSeriesActors(book: Project) {
  const cast = availableSeriesCast(book);
  const linked = new Map(cast.map(member => [member.key, member]));
  return book.characters.map(actor => {
    const matches = seriesMatches(book, actor);
    const first = matches[0];
    const member = actor.seriesIdentity ? linked.get(actor.seriesIdentity) :
      matches.length === 1 ? first.member : undefined;
    const batch = !!member && !actor.seriesIdentity && !actor.independentLook && !first.conflict &&
      actor.name === member.name && readyForLook(book, actor) && !!member.base &&
      !member.role && !actor.readingRole && actor.artDraft === undefined &&
      !manualPicture(actor.basePortrait) && !manualPicture(member.base) &&
      (!!actor.basePortrait || actor.assetArchive.length === 0);
    return { actor, member, matches, batch };
  }).sort((a,b) => Number(!!b.matches.length) - Number(!!a.matches.length));
}

export type SeriesChoice = { actor: Character; member: Member; keep?: boolean };

// Apply one reviewed set atomically, checking stale references and one-to-one identity.
export function applySeriesChoices(book: Project, choices: SeriesChoice[]): Project {
  const changes = new Map<string, Character>();
  const used = new Set<string>();
  for (const { actor, member, keep } of choices) {
    if (!book.series?.cast.includes(member) || !book.characters.includes(actor) ||
        member.volume >= book.series.volume || used.has(member.key) || changes.has(actor.id) ||
        book.characters.some(c => c !== actor && c.seriesIdentity === member.key)) {
      throw new Error('角色已有更新或造型已被占用，请重新核对。');
    }
    used.add(member.key);
    changes.set(actor.id, keep
      ? { ...actor, seriesIdentity:member.key, independentLook:false }
      : useSeriesLook(book, actor, member, true));
  }
  return { ...book, characters:book.characters.map(c => changes.get(c.id) ?? c) };
}
