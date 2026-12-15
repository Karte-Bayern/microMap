// The standalone ESM tools also work with TypeScript's ES-only library.
export interface Limits {
  maxTileBytes?: number;
  maxLayers?: number;
  maxFeatures?: number;
  maxTags?: number;
  maxCommands?: number;
}
export type Part = [number, number][] & { closed?: true };
export interface Feature {
  id: number | bigint | null;
  /** 1 = points, 2 = lines, 3 = polygon rings. Coordinates are in tile units. */
  type: 1 | 2 | 3;
  properties: Record<string, unknown>;
  readonly geometry: Part[];
}
export interface TileLayer {
  name: string;
  extent: number;
  version: number;
  keys: string[];
  values: Array<string | number | bigint | boolean | null>;
  tags: Uint32Array;
  parts: Uint32Array;
  coords: Int32Array;
  features: Feature[];
}
export interface Tile { layers: TileLayer[]; }
export function decodeMVT(input: Uint8Array | ArrayBuffer, limits?: Limits): Tile;

export interface ExpressionInput {
  property?: string;
  properties?: Record<string, unknown>;
  id?: string | number | bigint;
  geometryType?: 'Point' | 'LineString' | 'Polygon';
  state?: Record<string, unknown>;
  zoom?: number;
}
export function evaluateExpression(expression: unknown, input?: ExpressionInput): unknown;

export interface ThemeOptions {
  theme?: 'light' | 'dark' | 'outdoor' | 'contrast';
  colors?: Partial<Record<'landcover' | 'water' | 'building' | 'buildingOutline' | 'majorRoad' | 'secondaryRoad' | 'localRoad' | 'path', string>>;
}
export interface Layer {
  id: string;
  sourceLayer: string;
  type: 'fill' | 'line';
  minzoom?: number;
  filter?: unknown[];
  paint: Record<string, unknown>;
  layout?: Record<string, unknown>;
}
export function basicStyle(options?: ThemeOptions): Layer[];
