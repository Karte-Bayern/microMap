import microMap = require('./micromap');
import geojson = require('./geojson');
import formats = require('./formats');

declare function measure(map: microMap.MicroMap, options?: measure.Options): measure.Measurements;
declare namespace measure {
  /** Directed adjacency lists indexed by position in nodes. */
  interface Graph { nodes: microMap.LonLat[]; edges: Array<Array<{ to: number; cost?: number }>>; }
  type LineString = { type: 'LineString'; coordinates: microMap.LonLat[] };
  type Area = { type: 'Polygon'; coordinates: microMap.LonLat[][] };
  type Route = LineString | microMap.LonLat[] | { type?: 'Feature'; geometry: LineString; properties?: Record<string, unknown> | null };
  interface Options {
    id?: string;
    color?: string;
    overlay?: geojson.Overlay;
    geojson?: geojson.Options;
    graph?: Graph;
    router?(from: microMap.LonLat, to: microMap.LonLat, options: { signal: AbortSignal | null }): Route | Promise<Route>;
    onChange?(measurements: Measurement[]): void;
    onError?(error: Error): void;
  }
  interface Result { id: string; label: string; }
  interface Path<T extends 'route' | 'line'> extends Result { type: T; geometry: LineString; distanceMeters: number; }
  interface Circle extends Result { type: 'circle'; geometry: Area; radiusMeters: number; circumferenceMeters: number; areaM2: number; }
  interface Polygon extends Result { type: 'polygon'; geometry: Area; perimeterMeters: number; areaM2: number; }
  type Measurement = Path<'line'> | Path<'route'> | Circle | Polygon;
  function shortestPath(graph: Graph, from: microMap.LonLat, to: microMap.LonLat): LineString;
  interface Measurements {
    line(from: microMap.LonLat, to: microMap.LonLat): Path<'line'> | null;
    circle(center: microMap.LonLat, radiusMeters: number): Circle | null;
    polygon(vertices: microMap.LonLat[]): Polygon | null;
    route(from: microMap.LonLat, to: microMap.LonLat): Promise<Path<'route'> | null>;
    shortestPath: typeof shortestPath;
    setTool(tool: Measurement['type'] | null): this;
    getTool(): Measurement['type'] | null;
    finish(): Polygon | null;
    cancel(): this;
    clear(): this;
    getMeasurements(): Measurement[];
    getData(): formats.FeatureCollection;
    getOverlay(): geojson.Overlay;
    destroy(): void;
  }
}
export = measure;
