import microMap = require('./micromap');

declare function webgl(map: microMap.MicroMap, options?: webgl.Options): webgl.Surface;
declare namespace webgl {
  type Context = WebGLRenderingContext | WebGL2RenderingContext;
  type State = {
    canvas: HTMLCanvasElement;
    map: microMap.MicroMap;
    width: number;
    height: number;
    pixelWidth: number;
    pixelHeight: number;
    dpr: number;
  } & ({ renderer: 'webgl'; gl: WebGLRenderingContext } | { renderer: 'webgl2'; gl: WebGL2RenderingContext });
  interface Options {
    zIndex?: number;
    maxDpr?: number;
    contextAttributes?: WebGLContextAttributes;
    render?(state: State): void;
    onContextLost?(event: WebGLContextEvent): void;
    onContextRestored?(event: WebGLContextEvent, state: State): void;
  }
  interface Surface {
    getCanvas(): HTMLCanvasElement;
    getContext(): Context;
    getRenderer(): State['renderer'];
    isContextLost(): boolean;
    redraw(): this;
    destroy(): void;
  }
  function isSupported(): boolean;
}
export = webgl;
