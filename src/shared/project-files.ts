// New and legacy single-file projects share a binary format. Only the default
// suffix changed. Always inspect the file header before decoding its contents.
export const PROJECT_EXTENSION = '2VN';
export const PROJECT_SUFFIX = '.' + PROJECT_EXTENSION;
export const BUNDLE_EXTENSIONS = [PROJECT_EXTENSION, 'inkscene'];
export const PROJECT_EXTENSIONS = [...BUNDLE_EXTENSIONS, 'json'];

function matches(file: string, extensions: string[]) {
  return extensions.some(extension => file.toLowerCase().endsWith('.' + extension.toLowerCase()));
}

export const isBundlePath = (file: string) => matches(file, BUNDLE_EXTENSIONS);
export const isProjectPath = (file: string) => matches(file, PROJECT_EXTENSIONS);

export function upgradedBundlePath(file: string) {
  const stem = file.replace(/\.json$/i, '');
  return (isBundlePath(stem) ? stem.slice(0,stem.lastIndexOf('.')) : stem) + PROJECT_SUFFIX;
}
