/* Shared TEST-MODE configuration for desktop smoke/QA scripts.
 *
 * The production runner honors INKSCENE_TEST_MATTING_* only when
 * INKSCENE_TEST_USER_DATA is also set. QA still exercises the real spawn,
 * JSON contract, validation, adoption and display paths; only the CPU model
 * is replaced by a deterministic synthetic worker.
 */
const fs = require('node:fs');
const path = require('node:path');

function isFile(filePath) {
  try { return fs.statSync(filePath).isFile(); } catch { return false; }
}

function runtimePython(root) {
  const candidates = [
    path.join(root, '.runtime', 'portrait-matting', 'Scripts', 'python.exe'),
    process.env.INKSCENE_TEST_MATTING_PYTHON || ''
  ].filter(Boolean);
  const found = candidates.find(isFile);
  if (!found) {
    throw new Error('QA test-mode requires the provisioned project runtime .runtime/portrait-matting/Scripts/python.exe');
  }
  return found;
}

function fixtureModel(root, output) {
  const candidates = [
    path.join(root, '.runtime', 'portrait-matting', 'models', 'birefnet-portrait.onnx'),
    path.join(root, '.runtime', 'portrait-matting', 'models', 'BiRefNet-portrait-epoch_150.onnx')
  ];
  const verified = candidates.find(candidate => isFile(candidate) && fs.statSync(candidate).size >= 1024 * 1024);
  if (verified) return verified;
  const placeholder = path.join(output, 'qa-matting-model.onnx');
  if (!isFile(placeholder)) {
    const buffer = Buffer.alloc(1024 * 1024 + 1024, 0x4d);
    fs.writeFileSync(placeholder, buffer);
  }
  return placeholder;
}

function mattingEnv(root, output) {
  fs.mkdirSync(output, { recursive: true });
  const worker = path.join(__dirname, 'qa-worker.py');
  if (!isFile(worker)) throw new Error(`QA test-mode worker missing: ${worker}`);
  return {
    INKSCENE_TEST_MATTING_PYTHON: runtimePython(root),
    INKSCENE_TEST_MATTING_WORKER: worker,
    INKSCENE_TEST_MATTING_MODEL: fixtureModel(root, output)
  };
}

function launchEnv(root, output, extra = {}) {
  return {
    ...process.env,
    INKSCENE_TEST_USER_DATA: path.join(output, 'profile'),
    ...mattingEnv(root, output),
    ...extra
  };
}

module.exports = { mattingEnv, launchEnv };
