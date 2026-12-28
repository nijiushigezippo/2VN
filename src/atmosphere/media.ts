import neutral from './neutral.png?inline';
import snow from './snow.png?inline';
import rain from './rain.png?inline';
import night from './night.png?inline';
import fog from './fog.png?inline';
import darkness from './darkness.png?inline';
import snowOverlay from './snow-overlay.png?inline';
import rainOverlay from './rain-overlay.png?inline';
import type { AtmospherePresentation } from '../shared/background-presentation';

export const atmosphereImages: Record<AtmospherePresentation, string> = { neutral, snow, rain, night, fog, darkness };
export const weatherOverlays = { snow: snowOverlay, rain: rainOverlay };

export const atmosphereFiles = {
  ...Object.fromEntries(Object.entries(atmosphereImages).map(([name, data]) => [`inkscene_atmosphere_${name}.png`, data])),
  ...Object.fromEntries(Object.entries(weatherOverlays).map(([name, data]) => [`inkscene_weather_${name}.png`, data]))
};
