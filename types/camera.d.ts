import microMap = require('./micromap');
import maplibre = require('./maplibre');

declare function camera(map: microMap.MicroMap, options?: camera.Options): camera.Adapter;
declare namespace camera {
  interface Options { duration?: number; }
  interface Target { center?: maplibre.LngLatLike; around?: maplibre.LngLatLike; zoom?: number; bearing?: number; pitch?: number; }
  interface Flight extends Target, maplibre.AnimationOptions {
    curve?: number;
    speed?: number;
    screenSpeed?: number;
    minZoom?: number;
    maxDuration?: number;
  }
  type FitOptions = number | microMap.Point | (maplibre.AnimationOptions & {
    padding?: maplibre.PaddingOptions | microMap.Point;
    maxZoom?: number;
  });
  interface HashOptions { prefix?: string; listen?: boolean; read?: boolean; write?: boolean; }
  interface HashLink { read(): void; write(): void; destroy(): void; }
  interface Adapter extends Pick<microMap.MicroMap, 'getCameraState' | 'getCenter' | 'getZoom' | 'getBearing' | 'getPitch'> {
    map: microMap.MicroMap;
    jumpTo(target: Target): this;
    easeTo(target: Target & maplibre.AnimationOptions): this;
    flyTo(target: Flight): this;
    panTo(center: maplibre.LngLatLike, options?: Target & maplibre.AnimationOptions): this;
    isEasing(): boolean;
    fitBounds(bounds: microMap.BoundsLike, options?: FitOptions): this;
    cameraForBounds(bounds: microMap.BoundsLike, options?: FitOptions): { center: microMap.LonLat; zoom: number; bearing: number; pitch: number };
    linkHash(settings?: HashOptions): HashLink;
    cancelCamera(): this;
    setView(center: microMap.LonLat, zoom?: number): this;
    on(type: string, handler: (event: microMap.PointerMapEvent) => void): this;
    once(type: string, handler: (event: microMap.PointerMapEvent) => void): this;
    off(type: string, handler?: (event: microMap.PointerMapEvent) => void): this;
    destroy(): void;
  }
}
export = camera;
