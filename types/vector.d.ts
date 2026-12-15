import microMap = require('./micromap');
import maplibre = require('./maplibre');
import formats = require('./formats');
import offline = require('./offline');

declare function vector(map: microMap.MicroMap, options: vector.Options): vector.Renderer;
declare namespace vector {
  type Id = string | number | bigint;
  type GeometryType = 1 | 2 | 3;
  type Properties = Record<string, unknown>;
  type Scalar = string | number | boolean | null;
  type Part = microMap.Point[] & { closed?: true };
  interface Feature {
    id: Id | null;
    /** 1 = points, 2 = lines, 3 = polygon rings. Coordinates are in tile units. */
    type: GeometryType;
    properties: Properties;
    readonly geometry: Part[];
  }
  interface TileLayer {
    name: string;
    extent: number;
    version: number;
    keys: string[];
    values: Scalar[];
    tags: Uint32Array;
    parts: Uint32Array;
    coords: Int32Array;
    features: Feature[];
  }
  interface Tile { layers: TileLayer[]; }
  /** Format-neutral geometry accepted from a custom decoder. */
  interface DecodedFeature {
    type: GeometryType;
    id?: Id | null;
    properties?: Record<string, Scalar>;
    parts: microMap.Point[][];
  }
  interface DecodedTile { layers: Array<{ name: string; extent: number; features: DecodedFeature[] }>; }
  interface Limits {
    maxTileBytes?: number;
    maxLayers?: number;
    maxFeatures?: number;
    maxTags?: number;
    maxCommands?: number;
  }
  interface DecoderLimits extends Required<Omit<Limits, 'maxTileBytes'>> { maxBytes: number; featureCount: number; }
  type DecodeTile = (data: ArrayBuffer, limits: DecoderLimits) => DecodedTile | Promise<DecodedTile>;
  interface PackedLayer extends Omit<TileLayer, 'features'> { ids: Array<Id | null>; types: Uint8Array; ranges: Uint32Array; }
  function decodeMVT(input: Uint8Array | ArrayBuffer, limits?: Limits): Tile;
  function workerMessage<T>(data: { id: T; buffer: ArrayBuffer | Uint8Array; limits?: Limits }): {
    message: { id: T; layers: PackedLayer[] } | { id: T; error: string };
    transfer: ArrayBuffer[];
  };
  type GeoJSONJob = ({ data: maplibre.GeoJSON; text?: false } | { data: string; text: true }) & {
    promoteId?: string;
    maxFeatures?: number;
    maxCoordinates?: number;
    cluster?: false | Pick<maplibre.SourceSpecification, 'clusterRadius' | 'clusterMinPoints' | 'clusterMaxZoom' | 'clusterProperties'>;
  };
  interface ProjectedFeature extends Omit<Feature, 'geometry'> {
    parts: Float64Array[];
    bbox: [number, number, number, number];
    original?: formats.Feature;
  }
  interface PreparedSource {
    data: maplibre.GeoJSON;
    features: ProjectedFeature[];
    clusters: { maxZoom: number; others: ProjectedFeature[]; levels: ProjectedFeature[][]; clusters: Map<number, unknown> } | null;
    indexes: Record<number, { order: Uint32Array; bounds: Float64Array } | null | undefined>;
  }
  function workerMessage<T>(data: { id: T; geojson: GeoJSONJob }): {
    message: { id: T; source: PreparedSource } | { id: T; error: string };
    transfer: ArrayBuffer[];
  };

  interface Layer extends Omit<maplibre.LayerSpecification, 'id'> {
    id?: string;
    sourceLayer?: string;
    priority?: number;
    lineCap?: CanvasLineCap;
    lineJoin?: CanvasLineJoin;
    size?: number;
    font?: string | string[];
    placement?: 'point' | 'line' | 'line-center';
    offset?: microMap.Point;
    offsetX?: number;
    offsetY?: number;
    anchor?: maplibre.MarkerOptions['anchor'];
  }
  interface CompactStyle { layers: Layer[]; name?: string; background?: string; }
  interface DrawInstruction extends Partial<Layer> {
    color?: string;
    opacity?: number;
    width?: number;
    radius?: number;
    outlineColor?: string;
    outlineWidth?: number;
    strokeColor?: string;
    strokeWidth?: number;
    dash?: number[];
    height?: number;
    base?: number;
    roofColor?: string;
    text?: string;
    haloColor?: string;
    haloWidth?: number;
  }
  type StyleFunction = (sourceLayer: string, feature: Feature, zoom: number) => DrawInstruction | DrawInstruction[] | null | undefined;
  type Style = maplibre.StyleSpecification | CompactStyle | Layer[] | StyleFunction;
  interface StyleReport {
    source: string | null;
    ignored: string[];
    approximated: string[];
    skippedLayers: string[];
    attributions: Record<string, string>;
  }
  interface ThemeOptions {
    theme?: 'light' | 'dark' | 'outdoor' | 'contrast';
    colors?: Partial<Record<'landcover' | 'water' | 'building' | 'buildingOutline' | 'majorRoad' | 'secondaryRoad' | 'localRoad' | 'path', string>>;
  }
  function basicStyle(options?: ThemeOptions): Layer[];
  const tinyTilesStyle: typeof basicStyle;
  interface ExpressionInput {
    property?: string;
    properties?: Properties;
    id?: Id;
    geometryType?: 'Point' | 'LineString' | 'Polygon';
    state?: Properties;
    zoom?: number;
  }
  function evaluateExpression(expression: unknown, input?: ExpressionInput): unknown;
  type Channels = [number, number, number, number];
  interface ShadeOptions { direction: number; exaggeration: number; shadow: Channels; highlight: Channels; accent: Channels; }
  function shadeDEM<T extends Uint8Array | Uint8ClampedArray>(data: T, size: number, z: number, tileY: number, encoding: Channels, settings: ShadeOptions): T;
  function reliefDEM<T extends Uint8Array | Uint8ClampedArray>(data: T, encoding: Channels, layer: Layer): T;

  interface TileJSON {
    tiles: string[];
    minzoom?: number;
    maxzoom?: number;
    scheme?: 'xyz' | 'tms';
    bounds?: microMap.Bounds;
    attribution?: string;
    vector_layers?: Array<{ id: string; fields?: Record<string, string>; [key: string]: unknown }>;
    [key: string]: unknown;
  }
  interface TileOptions {
    minZoom?: number;
    maxZoom?: number;
    subdomains?: string;
    scheme?: 'xyz' | 'tms';
    tileJSON?: TileJSON;
  }
  interface FetchResponse {
    ok?: boolean;
    status?: number;
    arrayBuffer?(): Promise<ArrayBuffer | null>;
    json?(): Promise<unknown>;
    text?(): Promise<string>;
  }
  type Fetch = (url: string, init?: RequestInit) => FetchResponse | Promise<FetchResponse>;
  interface Options extends TileOptions, Limits {
    tiles: microMap.TileTemplate | false;
    source?: string;
    style?: Style;
    layers?: Layer[];
    strict?: boolean;
    offline?: offline.Cache;
    fetch?: Fetch;
    fetchOptions?: RequestInit;
    tileJSONFetchOptions?: RequestInit;
    transformRequest?: maplibre.RequestTransformFunction;
    /** A script URL selects a custom worker. Set false for main-thread decoding. */
    worker?: boolean | string;
    decodeTile?: DecodeTile;
    tileBuffer?: number;
    tileZoom?: 'floor' | 'round';
    zIndex?: number;
    perspective?: boolean;
    webgl?: boolean;
    maxDpr?: number;
    /** Reduce the pixel ratio during sustained slow camera motion. */
    adaptiveQuality?: boolean | { targetFrameMs?: number };
    maxConcurrent?: number;
    maxCacheBytes?: number;
    maxCacheTiles?: number;
    maxVisibleTiles?: number;
    maxFallbackZoomDelta?: number;
    maxGeoJSONFeatures?: number;
    maxGeoJSONCoordinates?: number;
    maxRasterConcurrent?: number;
    maxRasterTiles?: number;
    rasterCrossOrigin?: string | null;
    retryDelay?: number;
    preload?: boolean | microMap.PreloadOptions;
    navigation?: microMap.NavigationState;
    clusterMVT?: boolean | { radius?: number; maxZoom?: number; minPoints?: number; sourceLayers?: string[] };
  }
  type LoadOptions = Omit<Options, 'tiles'>;
  function fromTileJSON(map: microMap.MicroMap, url: string, options?: LoadOptions): Promise<Renderer>;
  function fromStyle(map: microMap.MicroMap, style: maplibre.StyleSpecification, options?: LoadOptions): Promise<Renderer>;

  interface RenderStats {
    mode: 'flat' | 'tilted';
    cells: number;
    painted: number;
    incomplete: number;
    cachedTiles: number;
    cachedBytes: number;
    failedTiles: number;
    pendingTiles: number;
    rasterTiles: number;
    rasterLoading: number;
    meshes: number;
    pixelRatio: number;
    worker: boolean;
    frames: number;
    renderMs: number;
    demMs: number;
    groundMs: number;
    heatMs: number;
    labelMs: number;
    maxCellMs: number;
  }
  type ClusterCallback<T> = (error: Error | null, result?: T) => void;
  interface GeoJSONSource {
    type: 'geojson';
    setData(data: maplibre.GeoJSON | string | null): this;
    /** Resolves false if superseded or removed before the update completes. */
    setDataAsync(data: maplibre.GeoJSON | string | null): Promise<boolean>;
    getData(): maplibre.GeoJSON | undefined;
    getClusterExpansionZoom(id: number, callback?: ClusterCallback<number>): Promise<number>;
    getClusterChildren(id: number, callback?: ClusterCallback<formats.Feature[]>): Promise<formats.Feature[]>;
    getClusterLeaves(id: number, limit?: number, offset?: number, callback?: ClusterCallback<formats.Feature[]>): Promise<formats.Feature[]>;
  }
  interface TileSource extends maplibre.SourceSpecification {
    type: 'vector' | 'raster' | 'raster-dem';
    serialize(): maplibre.SourceSpecification | undefined;
    setTiles(tiles: string[]): this;
  }
  type Source = GeoJSONSource | TileSource;
  interface FeatureTarget { source?: string; sourceLayer?: string; id: Id; }
  interface RenderedFeature extends Omit<maplibre.MapGeoJSONFeature, 'id' | 'layer'> {
    id: Id | null;
    layer: NonNullable<maplibre.MapGeoJSONFeature['layer']>;
    state: Properties;
  }
  interface SourceFeature {
    type: 'Feature';
    id?: Id | null;
    geometry: formats.Geometry | null;
    properties: Properties | null;
    source?: string;
    sourceLayer?: string;
  }
  type QueryGeometry = maplibre.PointLike | [maplibre.PointLike, maplibre.PointLike];
  type ImageSource = Parameters<maplibre.Map['addImage']>[1] | HTMLCanvasElement;
  interface StyleMethods {
    removeSource(id: string): this;
    removeLayer(id: string): this;
    moveLayer(id: string, beforeId?: string): this;
    setPaintProperty(id: string, name: string, value: unknown): this;
    setLayoutProperty(id: string, name: string, value: unknown): this;
    setPaintProperties(id: string, patch: Properties): this;
    setLayoutProperties(id: string, patch: Properties): this;
    getPaintProperty(id: string, name: string): unknown;
    getLayoutProperty(id: string, name: string): unknown;
    setFilter(id: string, filter?: maplibre.FilterSpecification | null): this;
    getFilter(id: string): maplibre.FilterSpecification | undefined;
    setFeatureState(feature: FeatureTarget, state: Properties): this;
    getFeatureState(feature: FeatureTarget): Properties;
    removeFeatureState(feature?: Partial<FeatureTarget>, key?: string): this;
    addImage(id: string, image: ImageSource, options?: { pixelRatio?: number; sdf?: boolean }): this;
    updateImage(id: string, image: ImageSource): this;
    removeImage(id: string): this;
    hasImage(id: string): boolean;
    listImages(): string[];
  }
  interface Events {
    render: {};
    tileload: microMap.TileCoordinate & { source: string | null; url?: string; preload?: boolean; raster?: true };
    tileerror: Events['tileload'] & { error?: Error };
    error: { sprite: string; error: Error };
    spriteload: { id: string };
    styleimagemissing: { id: string };
    sourcedata: { source: string; tileJSON?: TileJSON; dataType?: 'source' };
    sourceerror: { source: string; error: Error };
    tileschange: { tiles: microMap.TileTemplate | null };
    stylechange: { style: StyleFunction | unknown[] };
    navigationchange: { navigation: microMap.NavigationState | null };
    preloadchange: { preload: microMap.PreloadOptions | null };
  }
  type Listener<T extends keyof Events> = (event: { target: Renderer; type: T; map: microMap.MicroMap } & Events[T]) => void;
  interface Renderer extends StyleMethods {
    setTiles(tiles: Options['tiles'], options?: TileOptions): this;
    setStyle(style: Style, options?: Pick<Options, 'source' | 'scheme' | 'strict'>): this;
    setPreload(options: boolean | microMap.PreloadOptions | null): this;
    preload(options?: boolean | microMap.PreloadOptions | null): this;
    getPreload(): microMap.PreloadOptions | null;
    setNavigation(state: microMap.NavigationState | null): this;
    getNavigation(): microMap.NavigationState | null;
    queryRenderedFeatures(geometry?: QueryGeometry, options?: maplibre.QueryRenderedFeaturesOptions): RenderedFeature[];
    queryRenderedFeatures(options?: maplibre.QueryRenderedFeaturesOptions): RenderedFeature[];
    querySourceFeatures(sourceId: string, options?: { sourceLayer?: string; filter?: maplibre.FilterSpecification }): SourceFeature[];
    getPixelRatio(): number;
    getRenderStats(): RenderStats;
    redraw(): this;
    on<T extends keyof Events>(type: T, listener: Listener<T>): this;
    off<T extends keyof Events>(type: T, listener?: Listener<T>): this;
    destroy(): void;
    getCanvas(): HTMLCanvasElement;
    getTileJSON(): TileJSON | null;
    getLayer(id: string): Layer | undefined;
    getLayers(): Layer[];
    getStyle(): maplibre.StyleSpecification | undefined;
    addSource(id: string, source: maplibre.SourceSpecification): this;
    getSource(id: string): Source | undefined;
    addLayer(layer: Layer, beforeId?: string): this;
    isSourceLoaded(id: string): boolean;
    areTilesLoaded(): boolean;
    setLayerZoomRange(id: string, minzoom: number, maxzoom: number): this;
    getStyleReport(): StyleReport | null;
  }
}
export = vector;
