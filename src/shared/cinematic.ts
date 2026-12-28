import type { Camera, Scene } from './schema';

export function performanceBeat(scene:Scene) {
  const beat=scene.closeupBeat;
  const stage=beat?.event?.stage;
  if(scene.narrativeFrame==='current' && (stage==='conceal' || stage==='reveal')) return stage;
  return beat?.kind;
}

export function cameraFor(scene: Scene, image = scene.image): Camera {
  if (image?.camera) return image.camera;
  const hint = scene.compositionHint;
  // A text model plans the composition, but has never seen the final pixels.
  return hint ? { ...hint, fit: 'auto', zoom: 1 } :
    { focusX: 0.5, focusY: 0.5, zoom: 1, fit: 'auto', text: scene.closeup && scene.cgPresentation!=='full' ? 'left' : 'bottom' };
}

// Same normalized 16:9 viewport as inkscene_cinematic_image, for editor preview.
export function cameraView(c: Camera, aspect: number) {
  const ratio = aspect * 9 / 16;
  const fit = c.fit === 'auto' ? (ratio < .85 || ratio > 1.18 ? 'contain' : 'cover') : c.fit;
  const w = fit === 'contain' ? Math.min(1, ratio) : Math.max(1, ratio) * c.zoom;
  const h = w / ratio;
  const side = c.text === 'auto' ? (c.focusX < .37 ? 'right' : c.focusX > .63 ? 'left' :
    c.focusY > .58 ? 'top' : 'bottom') : c.text;
  const offset = (size: number, focus: number, target: number) =>
    size <= 1 ? (1-size)/2 : Math.min(0, Math.max(1-size, target-focus*size));
  const x = offset(w, c.focusX, side === 'left' ? .70 : side === 'right' ? .30 : .5);
  const y = offset(h, c.focusY, side === 'bottom' ? .33 : side === 'top' ? .67 : .5);
  return { x, y, w, h, side };
}
