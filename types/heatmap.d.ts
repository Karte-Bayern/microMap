import microMap = require('./micromap');
import formats = require('./formats');

declare function heatmap(map: microMap.MicroMap, options?: heatmap.Options): heatmap.Heatmap;
declare namespace heatmap {
  type Time = string | number;
  type TimeRange = [Time, Time];
  interface Point {
    coordinates: microMap.LonLat;
    weight?: number;
    time?: Time | null;
    [property: string]: unknown;
  }
  type Data = Array<Point | formats.Feature> | formats.FeatureCollection;
  interface Paint {
    radius?: number;
    intensity?: number;
    opacity?: number;
    resolution?: number;
    cellSize?: number;
    /** Between two and sixteen #rrggbb colours. */
    palette?: string[];
  }
  interface Options extends Paint {
    data?: Data;
    weightProperty?: string;
    timeProperty?: string;
    timeRange?: TimeRange | null;
    zIndex?: number;
  }
  interface Heatmap {
    setData(data: Data): this;
    getData(): Array<{ coordinates: microMap.LonLat; time: number | null; weight: number }>;
    setTimeRange(range: TimeRange | null): this;
    setPaint(paint: Paint): this;
    getCanvas(): HTMLCanvasElement;
    redraw(): void;
    destroy(): void;
  }
}
export = heatmap;
