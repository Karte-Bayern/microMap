import microMap = require('./micromap');
import vector = require('./vector');

/** PMTiles v3 archive opened from a Blob or an HTTP byte-range source. */
type pmtiles = pmtiles.Archive;
declare const pmtiles: pmtiles.Constructor;
declare namespace pmtiles {
  interface Constructor {
    new (source: string | Blob, options?: Options): Archive;
    (source: string | Blob, options?: Options): Archive;
    tileID(z: number, x: number, y: number): number;
  }
  interface Options { fetch?: typeof fetch; maxTileBytes?: number; }
  interface Header {
    rootOffset: number;
    rootLength: number;
    metadataOffset: number;
    metadataLength: number;
    leafOffset: number;
    leafLength: number;
    tileOffset: number;
    tileLength: number;
    internalCompression: number;
    tileCompression: number;
    tileType: number;
    minZoom: number;
    maxZoom: number;
    bounds: microMap.Bounds;
    center: microMap.LonLat;
    centerZoom: number;
  }
  interface Archive {
    readonly source: string | Blob;
    readonly maxTileBytes: number;
    read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
    getHeader(): Promise<Header>;
    getMetadata(): Promise<Record<string, unknown>>;
    getTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<{ data: Uint8Array; mime: string } | null>;
    vectorOptions(): { tiles(z: number, x: number, y: number): string; fetch: vector.Fetch };
    rasterSource(): { type: 'raster'; tiles(z: number, x: number, y: number): Promise<Blob> };
  }
}
export = pmtiles;
