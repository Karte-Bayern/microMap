import microMap = require('./micromap');
import maplibre = require('./maplibre');
import camera = require('./camera');
import geojson = require('./geojson');
import vector = require('./vector');
import ui = require('./ui');
import offline = require('./offline');

declare function compose(map: microMap.MicroMap, options?: compose.Options): compose.Facade;
declare namespace compose {
  interface Options {
    camera?: boolean | camera.Adapter;
    cameraOptions?: camera.Options;
    geojson?: boolean | geojson.Options | typeof geojson;
    vector?: vector.Renderer;
    vectors?: vector.Renderer[];
    overlays?: geojson.Overlay;
    offline?: offline.Cache;
    transformRequest?: maplibre.RequestTransformFunction;
  }
  interface StyleOptions extends Pick<Options, 'camera' | 'cameraOptions' | 'geojson' | 'offline' | 'transformRequest'> {
    vector?: typeof vector;
    vectorOptions?: vector.LoadOptions;
  }
  function fromStyle(map: microMap.MicroMap, style: maplibre.StyleSpecification, options?: StyleOptions): Promise<Facade>;

  type Point = microMap.Point & { x: number; y: number };
  type LngLat = microMap.LonLat & { lng: number; lat: number };
  type Bounds = microMap.Bounds & {
    getWest(): number;
    getSouth(): number;
    getEast(): number;
    getNorth(): number;
    getSouthWest(): LngLat;
    getNorthEast(): LngLat;
    getNorthWest(): LngLat;
    getSouthEast(): LngLat;
    getCenter(): LngLat;
    contains(point: maplibre.LngLatLike): boolean;
    toArray(): [microMap.LonLat, microMap.LonLat];
  };
  type RenderedFeature = vector.RenderedFeature | geojson.RenderedFeature;
  interface MouseEvent {
    type: string;
    target: Facade | microMap.MicroMap;
    point: Point;
    lngLat: LngLat;
    lonLat: microMap.LonLat;
    originalEvent?: Event | null;
    features?: RenderedFeature[];
  }
  type VectorEvent = 'tileload' | 'tileerror' | 'spriteload' | 'styleimagemissing' | 'sourcedata' | 'sourceerror';
  type LayerEvent<T extends string> = T extends 'click'
    ? (MouseEvent & { features: RenderedFeature[] }) | Parameters<geojson.Listener<'click'>>[0]
    : T extends 'mouseenter' | 'mouseover' | 'mousemove' | 'mousedown' | 'mouseup' | 'dblclick' | 'contextmenu'
      ? MouseEvent & { features: RenderedFeature[] } : MouseEvent;
  type EventFor<T extends string> = T extends VectorEvent ? { type: T; target: Facade; map: microMap.MicroMap } & vector.Events[T]
    : T extends 'style.load' | 'styledata' ? { type: T; target: Facade }
    : T extends 'click' | 'contextmenu' | 'mousemove' | 'mousedown' | 'mouseup' | 'mouseover' | 'mouseout' | 'dblclick' | 'touchstart' | 'touchend'
      ? MouseEvent : microMap.MapEvent;
  interface Subscribe {
    <T extends string>(type: T, handler: (event: EventFor<T>) => void): Facade;
    <T extends string>(type: T, layerId: string, handler: (event: LayerEvent<T>) => void): Facade;
  }
  type CoreMembers = 'dragPan' | 'scrollZoom' | 'doubleClickZoom' | 'keyboard' | 'boxZoom' | 'dragRotate' | 'touchPitch' | 'touchZoomRotate'
    | 'getContainer' | 'getZoom' | 'getBearing' | 'getPitch' | 'getCameraState' | 'addMarker' | 'addRoute';
  interface Facade extends Pick<microMap.MicroMap, CoreMembers>, vector.StyleMethods {
    readonly isMicroMapCompose: true;
    readonly map: microMap.MicroMap;
    readonly overlays: geojson.Overlay | null;
    readonly vectors: vector.Renderer[];
    readonly camera: camera.Adapter | null;
    getMap(): microMap.MicroMap;
    loaded(): boolean;
    isStyleLoaded(): boolean;
    areTilesLoaded(): boolean;
    getStyle(): maplibre.StyleSpecification | geojson.Style | undefined;
    getCenter(): LngLat;
    getBounds(): Bounds;
    project(lngLat: maplibre.LngLatLike): Point;
    unproject(point: maplibre.PointLike): LngLat;
    setView(center: maplibre.LngLatLike, zoom?: number): this;
    setCenter(center: maplibre.LngLatLike): this;
    setZoom(zoom: number, around?: microMap.Point, duration?: number): this;
    fitBounds(bounds: microMap.BoundsLike, options?: camera.FitOptions): this;
    cameraForBounds: camera.Adapter['cameraForBounds'];
    panBy(offset: microMap.Point): this;
    setBearing(bearing: number): this;
    setPitch(pitch: number): this;
    resize(): this;
    setTiles(...args: Parameters<microMap.MicroMap['setTiles']>): this;
    setMaxBounds(bounds: microMap.BoundsLike | null): this;
    addSource(id: string, source: maplibre.SourceSpecification | geojson.SourceSpecification): this;
    getSource(id: string): vector.Source | geojson.Source | undefined;
    addLayer(layer: vector.Layer | geojson.Layer, beforeId?: string): this;
    getLayer(id: string): vector.Layer | geojson.Layer | undefined;
    getOverlayBounds(sourceId?: string): microMap.Bounds | null;
    queryRenderedFeatures(geometry?: vector.QueryGeometry, options?: maplibre.QueryRenderedFeaturesOptions): RenderedFeature[];
    queryRenderedFeatures(options?: maplibre.QueryRenderedFeaturesOptions): RenderedFeature[];
    whenIdle(): Promise<this>;
    loadImage(url: string): Promise<{ data: HTMLImageElement }>;
    getCanvas(): HTMLElement;
    getCanvasContainer(): HTMLElement;
    getAttributions(): string[];
    addControl(control: ui.IControl<Facade>, position?: ui.Position): this;
    removeControl(control: ui.IControl<Facade>): this;
    hasControl(control: ui.IControl<Facade>): boolean;
    on: Subscribe;
    once: Subscribe;
    off(type: string, handler?: (event: never) => void): this;
    off(type: string, layerId: string, handler?: (event: never) => void): this;
    redraw(): this;
    jumpTo(target: camera.Target): this;
    easeTo(target: camera.Target & maplibre.AnimationOptions): this;
    flyTo(target: camera.Flight): this;
    isEasing(): boolean;
    panTo(center: maplibre.LngLatLike, options?: camera.Target & maplibre.AnimationOptions): this;
    cancelCamera(): this;
    /** Release the facade and any camera and overlay it created. */
    destroy(): void;
    /** Release all modules and the underlying core map. */
    remove(): void;
  }
}
export = compose;
