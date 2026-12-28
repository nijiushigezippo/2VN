import { readFile } from 'node:fs/promises';
import type { Project, Series, SeriesInfo } from '../shared/schema';
import { validateProject } from '../shared/project-utils';
import { sequelOf } from '../shared/series';
import { mapImages, registerImage } from './media-store';
import { readProjectBundle } from './project-bundle';
import { copyInstanceId, snapshotKey } from './work-snapshots';

export interface SeriesSourceJob {
  kind: 'seriesSource';
  file: string;
  bundle: boolean;
  pathKey: string;
  recoveryKey: string;
  series: SeriesInfo;
}

// Select fields before resolving any bundleRef. Character reconciliation needs
// the novel and identity records. No scene, illustration or reading state is
// required. Never use the projected object to open or save a project.
function sourceFields(raw: Record<string, unknown>) {
  const book = raw as unknown as Project;
  if (!book?.series || !Array.isArray(book.characters ?? []) ||
      !Array.isArray(book.series.cast ?? [])) throw Error('前卷已变化，请重新打开并保存前卷。');
  const { schemaVersion, version, id, instanceId, name, createdAt, updatedAt,
    novel, storyState, worldBible, visualStyle, series } = book;
  const characters = (book.characters ?? []).map(c => {
    // An expression may be locked to a separate reference, or a previous
    // approved base in the archive while a replacement is awaiting review.
    const expressions = Object.values(c.expressionPortraits ?? {}).some(Boolean);
    const draft = c.visualDesign?.status !== 'approved';
    return {
      ...c,
      readingRole: c.readingRole?.carry === true ? c.readingRole : undefined,
      posePortraits: draft ? c.posePortraits : undefined,
      referenceImages: draft || expressions ? c.referenceImages : undefined,
      assetArchive: draft ? c.assetArchive : c.assetArchive?.filter(entry =>
        !entry.mergedFromCharacterId && entry.asset?.meta?.status === 'approved' &&
        (entry.kind === 'base' || (expressions && ['front', 'side', 'back', 'face'].includes(entry.kind))))
    };
  });
  // A returning actor's current opt-in replaces the older choice. Do not even
  // resolve an obsolete photo from the cast stored two or more volumes ago.
  const linked = new Set(characters.map(c => c.seriesIdentity));
  const cast = (series.cast ?? []).flatMap(member => {
    const role = !linked.has(member.key) && member.role?.carry === true ? member.role : undefined;
    return member.base || role ? [{ ...member, role }] : [];
  });
  return { schemaVersion, version, id, instanceId, name, createdAt, updatedAt,
    novel, storyState, worldBible, visualStyle, characters, series: { ...series, cast } };
}

export async function loadSeriesSnapshot(job: SeriesSourceJob): Promise<Series> {
  const input = job.bundle
    ? await readProjectBundle(job.file, sourceFields)
    : sourceFields(JSON.parse(await readFile(job.file, 'utf8')));
  const book = validateProject(input);
  const key = snapshotKey(book);
  if (key !== job.recoveryKey) book.instanceId = copyInstanceId(key, job.pathKey);
  if (book.series?.id !== job.series.id || book.series.volume !== job.series.volume ||
      book.series.title !== job.series.title || (key !== job.recoveryKey && snapshotKey(book) !== job.recoveryKey))
    throw Error('前卷已变化，请重新打开并保存前卷。');
  // The worker returns just the adopted images, not every candidate it inspected.
  return mapImages(sequelOf(book), registerImage);
}
