import { planShelfPreview } from './shelf-preview';
import { spoilerEnabled } from './spoiler-protection';
import type { Project } from './schema';

// Reuse an establishing shot. Don't put a later reveal, rejected draft or CG on the shelf.
type Shot<T> = { type?:string; image?:T|null; promptStatus?:string; imageReplacementReviewRequired?:boolean; paragraphStartIdx:number };
export function firstBackdrop<T>(rows:readonly Shot<T>[]) {
  let selected: Shot<T>|undefined;
  for(const row of rows) {
    if(!row?.image || (row.image as {meta?:{status?:string}}).meta?.status==='rejected' || row.type !== 'background' || row.promptStatus === 'rejected' || row.imageReplacementReviewRequired) continue;
    if(!selected || row.paragraphStartIdx < selected.paragraphStartIdx) selected=row;
  }
  return selected?.image ?? null;
}
export function activeBackdrop(project:Project) {
  if (spoilerEnabled(project)) return planShelfPreview(project).cover?.dataUrl;
  return firstBackdrop(project.scenes)?.dataUrl;
}
