import { nativeImage, type NativeImage } from 'electron';
import { hasMultiplePortraitRegions, PORTRAIT_LAYOUT_SAMPLE_SIZE } from '../shared/portrait-layout';

export function isPortraitMontage(image: NativeImage): boolean {
  const { width, height } = image.getSize();
  const scale = Math.min(1, PORTRAIT_LAYOUT_SAMPLE_SIZE / Math.max(width, height));
  const sample = scale === 1 ? image : image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  });
  const size = sample.getSize();
  return hasMultiplePortraitRegions(sample.toBitmap(), size.width, size.height);
}

export function validPortraitCutout(dataUrl: string): boolean {
  const image = nativeImage.createFromDataURL(dataUrl);
  return !image.isEmpty() && !isPortraitMontage(image);
}
