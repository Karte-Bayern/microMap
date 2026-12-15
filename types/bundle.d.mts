// Native ESM has a decorated core as its default and microMap exports.
// Top-level control constructors and worker helpers are available as named exports only.
import core = require('./micromap.js');
import { vector, geojson, camera, compose, ui, raster, pmtiles, export as exporter,
  maplibre, Map, LngLat, LngLatBounds, addProtocol, removeProtocol } from './bundle.js';
export * from './bundle.js';

declare function microMap(...args: Parameters<typeof core>): ReturnType<typeof core>;
declare namespace microMap {
  export import search = core.search;
  export import createCamera = core.createCamera;
  export import FOV = core.FOV;
  export type MapOptions = core.MapOptions;
  export type MicroMap = core.MicroMap;
  export type LonLat = core.LonLat;
  export { vector, geojson, camera, compose, ui, raster, pmtiles, exporter as export,
    maplibre, Map, LngLat, LngLatBounds, addProtocol, removeProtocol };
}
export { microMap, microMap as default };
