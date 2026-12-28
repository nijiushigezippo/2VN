import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const prefix = 'portable:/';
let profile: ReturnType<typeof prepareProfile> | undefined;

function prepareProfile(root: string) {
  const data = path.join(root, 'Data');
  const dirs = {
    userData: path.join(data, 'Profile'),
    sessionData: path.join(data, 'Cache'),
    logs: path.join(data, 'Logs'),
    crashDumps: path.join(data, 'CrashDumps'),
    books: path.join(data, 'Books'),
    saves: path.join(data, 'RenPy')
  };
  for (const dir of Object.values(dirs)) {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.write-' + randomUUID());
    fs.writeFileSync(probe, '', { flag: 'wx' });
    fs.unlinkSync(probe);
  }
  return { root, ...dirs };
}

export function initPortableProfile(executable: string) {
  const root = path.dirname(executable);
  if (!fs.existsSync(path.join(root, 'resources', 'portable.flag'))) return;
  profile = prepareProfile(root);
  return profile;
}

export function isPortable() { return !!profile; }
export function portableSaves() { return profile?.saves; }
export function defaultBookPath(name: string) { return profile ? path.join(profile.books, name) : name; }

// Keep external books absolute. The renderer and file dialogs always see native, absolute paths.
export function storedBookPath(file: string, root = profile?.root) {
  if (!root) return file;
  const rel = path.relative(root, file);
  if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) return file;
  return prefix + rel.split(path.sep).join('/');
}

export function resolveBookPath(file: string, root = profile?.root) {
  if (!file.startsWith(prefix)) return file;
  const parts = file.slice(prefix.length).split('/');
  if (!root || parts.some(p => !p || /[:\\\0]|[. ]$/.test(p))) return '';
  return path.join(root, ...parts);
}

export function bookPathKey(file: string) {
  const location = storedBookPath(path.resolve(file));
  return process.platform === 'win32' ? location.toLowerCase() : location;
}
