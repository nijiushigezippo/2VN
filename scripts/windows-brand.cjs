// The offline Windows build disables electron-builder's signing toolchain.
// Embed product information and the complete icon group in both unpacked and portable builds.
const fs = require('node:fs');
const path = require('node:path');
const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit');
const pkg = require('../package.json');

module.exports = async function brandWindows({electronPlatformName, appOutDir}) {
  if (electronPlatformName !== 'win32') return;
  const filename = pkg.productName + '.exe';
  const target = path.join(appOutDir, filename);
  const exe = NtExecutable.from(fs.readFileSync(target), {ignoreCert:true});
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, '..', pkg.build.win.icon)));
  const groups = resources.entries.filter(e => e.type === 14);
  if (!groups.length || !icon.icons.length) throw Error('缺少应用图标资源');
  for (const {id,lang} of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries,id,lang,icon.icons.map(i => i.data));
  }
  const [version] = Resource.VersionInfo.fromEntries(resources.entries);
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  for (const language of version.getAllLanguagesForStringValues()) {
    version.setFileVersion(major,minor,patch,0,language.lang);
    version.setProductVersion(major,minor,patch,0,language.lang);
    version.setStringValues(language, {
      ProductName:pkg.productName, FileDescription:pkg.description, CompanyName:pkg.author,
      InternalName:filename, OriginalFilename:filename, LegalCopyright:'© 2VN'
    });
  }
  version.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  fs.writeFileSync(target,Buffer.from(exe.generate()));
};
