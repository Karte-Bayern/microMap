declare namespace exporter {
  interface MapView { getContainer(): HTMLElement; }
  interface Options { scale?: number; background?: string; attribution?: string | false; }
  function capture(map: MapView, options?: Options): HTMLCanvasElement;
  function download(map: MapView, options?: Options & { filename?: string }): Promise<Blob>;
  function print(map: MapView, options?: Options): Promise<Window>;
}
export = exporter;
