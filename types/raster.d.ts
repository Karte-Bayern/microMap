import microMap = require('./micromap');
import offline = require('./offline');

declare function raster(map: microMap.MicroMap, options?: raster.Options): raster.Renderer;
declare namespace raster {
  interface Options { maxTiles?: number; zIndex?: number; offline?: offline.Cache; }
  type TileLoader = (z: number, x: number, y: number) => string | Blob | Promise<string | Blob>;
  type Tiles = string | string[] | TileLoader;
  type SourceSpecification = {
    tileSize?: number;
    minzoom?: number;
    maxzoom?: number;
    scheme?: 'xyz' | 'tms';
    bounds?: microMap.Bounds;
    crossOrigin?: string | null;
    subdomains?: string;
    attribution?: string;
  } & ({ type: 'wms'; url: string } | { type?: 'raster'; tiles: Tiles } | { type?: 'raster'; url: string });
  interface Source {
    type: 'raster' | 'wms';
    tiles: Tiles;
    url?: string;
    tileSize: number;
    scheme: 'xyz' | 'tms';
    bounds?: microMap.Bounds;
    setTiles(tiles: Tiles): this;
    getTiles(): Tiles;
  }
  interface Layer {
    id: string;
    type: 'raster';
    source: string;
    minzoom?: number;
    maxzoom?: number;
    paint?: { 'raster-opacity'?: number };
    layout?: { visibility?: 'visible' | 'none' };
  }
  interface Events {
    tileload: microMap.TileCoordinate & { source: string; url: string };
    tileerror: microMap.TileCoordinate & { source: string; url?: string; error?: Error };
    sourcechange: { source: string; removed?: boolean };
    stylechange: { layer: string; removed?: boolean; property?: string };
  }
  type Listener<T extends keyof Events> = (event: { type: T; target: Renderer; map: microMap.MicroMap } & Events[T]) => void;
  interface Renderer {
    addSource(id: string, source: SourceSpecification): this;
    getSource(id: string): Source | null;
    removeSource(id: string): this;
    addLayer(layer: Layer, beforeId?: string): this;
    getLayer(id: string): Layer | null;
    removeLayer(id: string): this;
    setPaintProperty(id: string, property: 'raster-opacity', value: number): this;
    setLayoutProperty(id: string, property: 'visibility', value: 'visible' | 'none'): this;
    on<T extends keyof Events>(type: T, listener: Listener<T>): this;
    off<T extends keyof Events>(type: T, listener?: Listener<T>): this;
    getCanvas(): HTMLCanvasElement;
    redraw(): this;
    destroy(): void;
  }
}
export = raster;
