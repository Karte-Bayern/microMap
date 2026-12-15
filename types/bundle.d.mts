// Native ESM has a decorated core as its default and microMap exports.
// Top-level control constructors and worker helpers are available as named exports only.
import core = require('./micromap.js');
import legacy from './bundle.js';
import type { LonLat, Point, BoundsLike, Bounds, TileTemplate, PreloadOptions, NavigationState,
  SkyOptions, MenuItem, CameraState, TileCoordinate, CoverOptions, Camera, MapEvent, PointerMapEvent,
  Handler, MarkerHandle, RouteOptions, RouteHandle, MicroMap, SearchOptions } from './micromap.js';
import { vector, geojson, camera, compose, ui, raster, pmtiles, export as exporter,
  maplibre, Map, LngLat, LngLatBounds, addProtocol, removeProtocol } from './bundle.js';
import type { StyleSpecification, LayerSpecification, SourceSpecification,
  LngLatLike, LngLatBoundsLike, MapGeoJSONFeature, IControl,
  Marker, Popup, NavigationControl, ScaleControl, GeolocateControl, AttributionControl, FullscreenControl } from './bundle.js';
export * from './bundle.js';

declare function microMap(...args: Parameters<typeof core>): ReturnType<typeof core>;
declare namespace microMap {
  export import search = core.search;
  export import createCamera = core.createCamera;
  export import FOV = core.FOV;
  export type MapOptions = core.MapOptions;
  export type CoreOptions = core.MapOptions;
  export type { LonLat, Point, BoundsLike, Bounds, TileTemplate, PreloadOptions, NavigationState,
    SkyOptions, MenuItem, CameraState, TileCoordinate, CoverOptions, Camera, MapEvent, PointerMapEvent,
    Handler, MarkerHandle, RouteOptions, RouteHandle, MicroMap, SearchOptions };
  export { vector, geojson, camera, compose, ui, raster, pmtiles, exporter as export,
    maplibre, Map, LngLat, LngLatBounds, addProtocol, removeProtocol };
}

// In 0.3 NodeNext exposed the namespace's MapOptions (MapLibre) and
// bundler resolution selected the default function's MapOptions (core).
declare function engine(...args: Parameters<typeof core>): ReturnType<typeof core>;
declare namespace engine {
  export type { core as microMap, core as default };
  export import search = core.search;
  export import createCamera = core.createCamera;
  export import FOV = core.FOV;
  export type CoreOptions = core.MapOptions;
  export type MapOptions = legacy.MapOptions;
  export type { StyleSpecification, LayerSpecification, SourceSpecification,
    LngLatLike, LngLatBoundsLike, MapGeoJSONFeature, IControl,
    Marker, Popup, NavigationControl, ScaleControl, GeolocateControl, AttributionControl, FullscreenControl };
  export type { LonLat, Point, BoundsLike, Bounds, TileTemplate, PreloadOptions, NavigationState,
    SkyOptions, MenuItem, CameraState, TileCoordinate, CoverOptions, Camera, MapEvent, PointerMapEvent,
    Handler, MarkerHandle, RouteOptions, RouteHandle, MicroMap, SearchOptions };
  export { vector, geojson, camera, compose, ui, raster, pmtiles, exporter as export,
    maplibre, Map, LngLat, LngLatBounds, addProtocol, removeProtocol };
}
export { microMap, engine as default };
