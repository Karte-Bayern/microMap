// The 0.3 default import exposed core options under bundler resolution.
import engine, { Map, type MapOptions, microMap } from '@karte.bayern/micromap/bundle';

function openRaster(options: engine.MapOptions): microMap.MicroMap {
  return engine('#map', options);
}
function openStyle(options: MapOptions): Map {
  return new Map(options);
}

openRaster({ tiles: false });
openStyle({ container: 'map' });
const point: microMap.Point = [12, 48];
// @ts-expect-error The named MapOptions are for the MapLibre constructor.
openStyle({ tiles: false });
// @ts-expect-error The core requires a tile template or false.
openRaster({ container: 'map' });
