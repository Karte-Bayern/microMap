// CommonJS returns the core function with the bundle's static properties.
import core = require('./micromap');
import { search, createCamera, FOV } from './micromap';
import type { LonLat, Point, BoundsLike, Bounds, TileTemplate, PreloadOptions, NavigationState,
  SkyOptions, MenuItem, CameraState, TileCoordinate, CoverOptions, Camera, MapEvent, PointerMapEvent,
  Handler, MarkerHandle, RouteOptions, RouteHandle, MicroMap, SearchOptions } from './micromap';
import { Map, Marker, Popup, NavigationControl, ScaleControl, GeolocateControl, AttributionControl, FullscreenControl,
  LngLat, LngLatBounds, addProtocol, removeProtocol, getVersion, setWorkerUrl, getWorkerUrl,
  setRTLTextPlugin, getRTLTextPluginStatus } from './maplibre';
import type { StyleSpecification, LayerSpecification, SourceSpecification,
  LngLatLike, LngLatBoundsLike, MapGeoJSONFeature, IControl } from './maplibre';
import maplibre = require('./maplibre');
import vector = require('./vector');
import geojson = require('./geojson');
import camera = require('./camera');
import compose = require('./compose');
import ui = require('./ui');
import raster = require('./raster');
import pmtiles = require('./pmtiles');
import exporter = require('./export');

// Preserve the MapLibre MapOptions named export alongside the 0.3 core
// option type available through a default import or bundle.microMap.
declare function bundle(...args: Parameters<typeof core>): ReturnType<typeof core>;
declare namespace bundle {
  export { search, createCamera, FOV, maplibre, vector, geojson, camera, compose, ui, raster, pmtiles, exporter as export,
    Map, Marker, Popup, NavigationControl, ScaleControl, GeolocateControl, AttributionControl, FullscreenControl,
    LngLat, LngLatBounds, addProtocol, removeProtocol, getVersion, setWorkerUrl, getWorkerUrl,
    setRTLTextPlugin, getRTLTextPluginStatus };
  export { interop as default };
  export type { core as microMap, MicroMap, StyleSpecification, LayerSpecification, SourceSpecification,
    LngLatLike, LngLatBoundsLike, MapGeoJSONFeature, IControl };
  export type CoreOptions = core.MapOptions;
  export type MapOptions = maplibre.MapOptions;
}
declare function interop(...args: Parameters<typeof core>): ReturnType<typeof core>;
declare namespace interop {
  export { interop as default };
  export { search, createCamera, FOV, maplibre, vector, geojson, camera, compose, ui, raster, pmtiles, exporter as export,
    Map, Marker, Popup, NavigationControl, ScaleControl, GeolocateControl, AttributionControl, FullscreenControl,
    LngLat, LngLatBounds, addProtocol, removeProtocol, getVersion, setWorkerUrl, getWorkerUrl,
    setRTLTextPlugin, getRTLTextPluginStatus };
  export type { LonLat, Point, BoundsLike, Bounds, TileTemplate, PreloadOptions, NavigationState,
    SkyOptions, MenuItem, CameraState, TileCoordinate, CoverOptions, Camera, MapEvent, PointerMapEvent,
    Handler, MarkerHandle, RouteOptions, RouteHandle, MicroMap, SearchOptions,
    StyleSpecification, LayerSpecification, SourceSpecification,
    LngLatLike, LngLatBoundsLike, MapGeoJSONFeature, IControl };
  export type MapOptions = core.MapOptions;
  export type CoreOptions = core.MapOptions;
}
export = bundle;
