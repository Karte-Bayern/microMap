import microMap = require('./micromap');
import maplibre = require('./maplibre');
import formats = require('./formats');
import geojson = require('./geojson');

declare function field(map: microMap.MicroMap, options?: field.Options): field.Editor;
declare namespace field {
  type Tool = 'point' | 'line' | 'area';
  type Properties = Record<string, unknown>;
  interface Options {
    id?: string;
    overlay?: geojson.Overlay;
    geojson?: geojson.Options;
    historyLimit?: number;
    logLimit?: number;
    onChange?(data: formats.FeatureCollection): void;
  }
  interface EditLog {
    version: 1;
    initial: formats.FeatureCollection;
    steps: Array<{ operation: 'add' | 'remove' | 'clear' | 'update' | 'setData' | 'undo' | 'redo'; data: formats.FeatureCollection }>;
  }
  interface Editor {
    addPoint(position: microMap.LonLat, properties?: Properties): string | null;
    addLine(positions: microMap.LonLat[], properties?: Properties): string | null;
    addArea(positions: microMap.LonLat[], properties?: Properties): string | null;
    setData(data: geojson.Data): this;
    getData(): formats.FeatureCollection;
    update(id: geojson.Id, patch: { geometry?: formats.Geometry | null; properties?: Properties }): boolean;
    remove(id: geojson.Id): boolean;
    clear(): this;
    setTool(tool: Tool | null, properties?: Properties): this;
    getTool(): Tool | null;
    undo(): boolean;
    redo(): boolean;
    getEditLog(): EditLog;
    canUndo(): boolean;
    canRedo(): boolean;
    finish(): string | null;
    cancel(): this;
    undoVertex(): this;
    getBounds(): microMap.Bounds | null;
    queryRenderedFeatures(point: maplibre.PointLike, options?: { radius?: number }): geojson.RenderedFeature[];
    getOverlay(): geojson.Overlay;
    destroy(): void;
  }
}
export = field;
