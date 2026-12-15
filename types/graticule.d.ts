import microMap = require('./micromap');

declare function graticule(map: microMap.MicroMap, options?: graticule.Options): graticule.Grid;
declare namespace graticule {
  interface Options {
    /** Grid spacing in degrees, chosen automatically when omitted. */
    interval?: number;
    width?: number;
    color?: string;
    dash?: number[];
    maxDpr?: number;
    zIndex?: number;
  }
  interface Grid {
    map: microMap.MicroMap;
    canvas: HTMLCanvasElement;
    redraw(): void;
    destroy(): void;
  }
}
export = graticule;
