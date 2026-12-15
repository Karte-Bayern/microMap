import microMap = require('./micromap');
import maplibre = require('./maplibre');
import formats = require('./formats');

declare function geojson(map: microMap.MicroMap, options?: geojson.Options): geojson.Overlay;
declare namespace geojson {
  interface Options { maxFeatures?: number; maxCoordinates?: number; maxDpr?: number; zIndex?: number; }
  type Data = formats.FeatureCollection | formats.Feature | formats.Geometry;
  type Id = string | number;
  interface SourceSpecification { type?: 'geojson'; attribution?: string; data?: Data | null; }
  interface Update {
    id: Id;
    newGeometry?: formats.Geometry | null;
    removeAllProperties?: boolean;
    removeProperties?: string[];
    addOrUpdateProperties?: Array<{ key: string; value: unknown }>;
  }
  interface Diff {
    removeAll?: boolean;
    remove?: Id[];
    add?: Array<formats.Feature & { id: Id }>;
    update?: Update[];
  }
  interface Source {
    type: 'geojson';
    setData(data: Data | null): this;
    getData(): formats.FeatureCollection;
    updateData(diff: Diff): this;
  }
  interface Layer extends Omit<maplibre.LayerSpecification, 'filter'> {
    type: 'fill' | 'line' | 'circle' | 'symbol';
    source: string;
    filter?: unknown[] | null;
    lineCap?: CanvasLineCap;
    lineJoin?: CanvasLineJoin;
    text?: string;
    size?: number;
    font?: string;
    offset?: microMap.Point;
  }
  interface RenderedFeature extends formats.Feature {
    properties: Record<string, unknown>;
    geometry: formats.Geometry;
    source: string;
    layer: Pick<Layer, 'id' | 'type' | 'source'>;
  }
  interface Click { features: RenderedFeature[]; point: microMap.Point; lonLat: microMap.LonLat; originalEvent?: Event; }
  interface Events {
    click: Click;
    featureclick: Click;
    data: { source: string; removed?: boolean };
    stylechange: { layer: string; removed?: boolean; property?: string | null; properties?: string[] };
  }
  type Listener<T extends keyof Events> = (event: { type: T; target: Overlay; map: microMap.MicroMap } & Events[T]) => void;
  interface Style {
    version: 8;
    sources: Record<string, { type: 'geojson'; attribution?: string; data: formats.FeatureCollection }>;
    layers: Layer[];
  }
  interface Overlay {
    addSource(id: string, source?: SourceSpecification): this;
    getSource(id: string): Source | null;
    removeSource(id: string): this;
    getStyle(): Style;
    addLayer(layer: Layer, beforeId?: string): this;
    getLayer(id: string): Layer | null;
    removeLayer(id: string): this;
    setPaintProperty(id: string, property: string, value: unknown): this;
    setLayoutProperty(id: string, property: string, value: unknown): this;
    setPaintProperties(id: string, patch: Record<string, unknown>): this;
    setLayoutProperties(id: string, patch: Record<string, unknown>): this;
    setFilter(id: string, filter: unknown[] | null): this;
    getBounds(sourceId?: string): microMap.Bounds | null;
    queryRenderedFeatures(point: maplibre.PointLike, options?: { layers?: string[]; radius?: number }): RenderedFeature[];
    on<T extends keyof Events>(type: T, listener: Listener<T>): this;
    on<T extends 'click' | 'featureclick'>(type: T, layerId: string, listener: Listener<T>): this;
    off<T extends keyof Events>(type: T, listener?: Listener<T>): this;
    off<T extends 'click' | 'featureclick'>(type: T, layerId: string, listener?: Listener<T>): this;
    redraw(): this;
    getCanvas(): HTMLCanvasElement;
    destroy(): void;
  }
}
export = geojson;
