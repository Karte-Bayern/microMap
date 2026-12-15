// require('@karte.bayern/micromap/bundle') returns the core function itself.
// The namespace keeps constructors, module properties and their types together.
import core = require('./micromap');
import maplibre = require('./maplibre');
import vector = require('./vector');
import geojson = require('./geojson');
import camera = require('./camera');
import compose = require('./compose');
import ui = require('./ui');
import raster = require('./raster');
import pmtiles = require('./pmtiles');
import exporter = require('./export');

declare function bundle(...args: Parameters<typeof core>): ReturnType<typeof core>;
declare namespace bundle {
  export import search = core.search;
  export import createCamera = core.createCamera;
  export import FOV = core.FOV;
  export type MicroMap = core.MicroMap;
  export type CoreOptions = core.MapOptions;
  export import Map = maplibre.Map;
  export import Marker = maplibre.Marker;
  export import Popup = maplibre.Popup;
  export import NavigationControl = maplibre.NavigationControl;
  export import ScaleControl = maplibre.ScaleControl;
  export import GeolocateControl = maplibre.GeolocateControl;
  export import AttributionControl = maplibre.AttributionControl;
  export import FullscreenControl = maplibre.FullscreenControl;
  export import LngLat = maplibre.LngLat;
  export import LngLatBounds = maplibre.LngLatBounds;
  export import addProtocol = maplibre.addProtocol;
  export import removeProtocol = maplibre.removeProtocol;
  export import getVersion = maplibre.getVersion;
  export import setWorkerUrl = maplibre.setWorkerUrl;
  export import getWorkerUrl = maplibre.getWorkerUrl;
  export import setRTLTextPlugin = maplibre.setRTLTextPlugin;
  export import getRTLTextPluginStatus = maplibre.getRTLTextPluginStatus;
  export type MapOptions = maplibre.MapOptions;
  export type StyleSpecification = maplibre.StyleSpecification;
  export type LayerSpecification = maplibre.LayerSpecification;
  export type SourceSpecification = maplibre.SourceSpecification;
  export type LngLatLike = maplibre.LngLatLike;
  export type LngLatBoundsLike = maplibre.LngLatBoundsLike;
  export type MapGeoJSONFeature = maplibre.MapGeoJSONFeature;
  export type IControl = maplibre.IControl;
  export { maplibre, vector, geojson, camera, compose, ui, raster, pmtiles, exporter as export };
}
export = bundle;
