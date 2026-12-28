import type { CgRole, Project, Scene } from './schema';
import { castNames } from './cast-names';
import { activeWorld, worldKnownPeople } from './worldbible';
import { exactSourceQuoteEnd } from './source-integrity';

export function shotEnd(book: Project, scene: Scene) {
  const ref = scene.evidenceRefs[0];
  return (ref && exactSourceQuoteEnd(book, ref)) ?? book.novel.paragraphs[scene.paragraphStartIdx]?.end ?? 0;
}

// Names are scoped to the shot, even if the work has already been read to the end.
export function shotPeople(book: Project, scene: Scene) {
  if (activeWorld(book)) return worldKnownPeople(book, shotEnd(book,scene));
  return book.characters.map(({id,name,aliases})=>({id,name,aliases}));
}

const scans = new WeakMap<Project['characters'],ReturnType<typeof castNames>>();
function named(book: Project, text: string) {
  let scan = scans.get(book.characters);
  if (!scan) scans.set(book.characters, scan = castNames(book.characters));
  const hits = new Map<string,string>();
  scan(text,(id,name)=>{if (!hits.has(id)) hits.set(id,name);});
  return hits;
}

function anchorText(book: Project, scene: Scene) {
  const p = book.novel.paragraphs[scene.paragraphStartIdx];
  return scene.evidenceRefs[0]?.quote || p?.text || '';
}

export function shotCandidates(book: Project, scene: Scene) {
  const p = scene.paragraphStartIdx;
  const hits = named(book, [anchorText(book,scene), scene.closeupFocus, scene.prompt,
    ...book.novel.paragraphs.slice(Math.max(0,p-3),p).reverse().map(x=>x.text)].join('\n'));
  const ids = new Set([...hits.keys(), ...scene.presentCharacters, ...scene.cgCast?.map(r=>r.characterId)??[]]);
  return shotPeople(book,scene).filter(c=>ids.has(c.id)).slice(0,20);
}

export function uniqueRoles(roles: CgRole[], candidates: {id:string}[]) {
  const allowed = new Set(candidates.map(c=>c.id));
  return roles.filter(r=>allowed.delete(r.characterId)).slice(0,8);
}

export function defaultRole(characterId: string): CgRole {
  return {characterId,action:'',position:'',importance:'primary'};
}

// Old projects have no cast table. Require both visual intent and source evidence.
// Never turn every name mentioned at the same location into an on-screen actor.
export function castForShot(book: Project, scene: Scene): CgRole[] {
  if (scene.type !== 'illustration') return [];
  const people = shotPeople(book,scene);
  if (scene.cgCast !== undefined) return uniqueRoles(scene.cgCast,people);
  const source = named(book,anchorText(book,scene));
  const visual = named(book,scene.prompt || scene.closeupFocus || '');
  const ids = [...visual.keys()].filter(id=>source.has(id));
  if (!scene.prompt && !scene.closeupFocus) ids.push(...scene.presentCharacters.filter(id=>source.has(id)));
  return uniqueRoles(ids.map(defaultRole),people);
}

export function reviewedCast(book: Project, scene: Scene, roles: CgRole[] | undefined) {
  if (scene.cgCastManual) return scene.cgCast;
  if (!roles) return undefined;
  const valid = uniqueRoles(roles,shotCandidates(book,scene));
  return valid.length || !roles.length ? valid : undefined;
}
