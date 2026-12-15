import microMap = require('./micromap');
import maplibre = require('./maplibre');
import compose = require('./compose');

declare namespace ui {
  type Target = microMap.MicroMap | compose.Facade | maplibre.Map;
  type Position = maplibre.ControlPosition | 'topleft' | 'topright' | 'bottomleft' | 'bottomright';
  type Locale = Record<string, string>;
  const locale: Locale;
  let styles: boolean;
  function refresh(target: Target): typeof ui;
  function sanitizeHTML(html: string): string;

  interface Constructor<T, Options> {
    (options?: Options): T;
    new (options?: Options): T;
    readonly prototype: T;
  }
  interface EventData {
    geolocate: { coords: GeolocationCoordinates; timestamp: number };
    error: { code?: number; message?: string };
    drag: { originalEvent: Event };
    dragstart: { originalEvent: Event };
    dragend: { originalEvent: Event };
    click: { originalEvent: Event };
  }
  type UIEvent<T, K extends string> = { target: T; type: K } & (K extends keyof EventData ? EventData[K] : Record<string, unknown>);
  interface Evented {
    on<K extends string>(type: K, handler: (event: UIEvent<this, K>) => void): this;
    once<K extends string>(type: K, handler: (event: UIEvent<this, K>) => void): this;
    off<K extends string>(type: K, handler?: (event: UIEvent<this, K>) => void): this;
    fire(type: string, data?: Record<string, unknown>): this;
    listens(type: string): boolean;
  }
  interface IconOptions {
    iconUrl?: string;
    iconRetinaUrl?: string;
    iconSize?: maplibre.PointLike | null;
    iconAnchor?: maplibre.PointLike;
    popupAnchor?: maplibre.PointLike;
    tooltipAnchor?: maplibre.PointLike;
    alt?: string;
    className?: string;
  }
  interface DivIconOptions extends IconOptions { html?: string | Node; }
  interface Icon {
    options: IconOptions;
    createIcon(): HTMLElement;
    anchor(): microMap.Point;
  }
  interface DivIcon extends Icon { options: DivIconOptions; createIcon(): HTMLDivElement; }
  const Icon: Constructor<Icon, IconOptions>;
  const DivIcon: Constructor<DivIcon, DivIconOptions>;
  function icon(options: IconOptions): Icon;
  function divIcon(options?: DivIconOptions): DivIcon;

  interface Layer { addTo(target: Target): this; remove(): this; }
  /** setLngLat uses [longitude, latitude]. The Leaflet spelling setLatLng reverses the pair. */
  interface Positionable extends Evented, Layer {
    setLngLat(value: maplibre.LngLatLike): this;
    getLngLat(): { lng: number; lat: number; toArray(): microMap.LonLat } | undefined;
    setLatLng(value: maplibre.LngLatLike): this;
    getLatLng(): { lng: number; lat: number } | undefined;
  }
  interface MarkerOptions extends maplibre.MarkerOptions { icon?: Icon; keyboard?: boolean; locale?: Locale; }
  type Content = string | Node | ((marker: Marker) => string | Node);
  interface Marker extends Positionable {
    options: MarkerOptions;
    getElement(): HTMLElement;
    setIcon(icon: Icon): this;
    setOffset(value: maplibre.PointLike): this;
    getOffset(): microMap.Point;
    setDraggable(value: boolean): this;
    isDraggable(): boolean;
    setRotation(value: number): this;
    getRotation(): number;
    setRotationAlignment(value: 'map' | 'viewport' | 'auto'): this;
    setOpacity(value: number): this;
    setPopup(popup?: Popup | null): this;
    getPopup(): Popup | null;
    bindPopup(content: Content | Popup, options?: PopupOptions): this;
    unbindPopup(): this;
    openPopup(): this;
    closePopup(): this;
    togglePopup(): this;
    isPopupOpen(): boolean;
    setPopupContent(content: Content): this;
    bindTooltip(content: Content | Tooltip, options?: TooltipOptions): this;
    unbindTooltip(): this;
    openTooltip(): this;
    closeTooltip(): this;
    toggleTooltip(): this;
    getTooltip(): Tooltip | null;
    isTooltipOpen(): boolean;
  }
  const Marker: Constructor<Marker, MarkerOptions | HTMLElement>;
  /** Leaflet factory. Tuples use [latitude, longitude]. */
  function marker(latLng?: maplibre.LngLatLike | null, options?: MarkerOptions): Marker;

  interface PopupOptions extends Omit<maplibre.PopupOptions, 'maxWidth'> {
    maxWidth?: string | number;
    closeOnEscapeKey?: boolean;
    autoPan?: boolean;
    autoClose?: boolean;
    locale?: Locale;
  }
  interface Popup extends Positionable {
    options: PopupOptions;
    setText(text: string): this;
    setHTML(html: string): this;
    setDOMContent(node: Node): this;
    setContent(content: Content): this;
    setMaxWidth(value: string | number): this;
    getMaxWidth(): string;
    setOffset(value: PopupOptions['offset']): this;
    getElement(): HTMLElement | null;
    addClassName(name: string): this;
    removeClassName(name: string): this;
    toggleClassName(name: string): boolean;
    openOn(target: Target): this;
    isOpen(): boolean;
    close(): this;
  }
  interface TooltipOptions extends Pick<PopupOptions, 'className' | 'locale' | 'offset'> {
    direction?: 'auto' | 'top' | 'bottom' | 'left' | 'right' | 'center';
    permanent?: boolean;
    opacity?: number;
  }
  interface Tooltip extends Popup {}
  const Popup: Constructor<Popup, PopupOptions>;
  const Tooltip: Constructor<Tooltip, TooltipOptions>;
  function popup(options?: PopupOptions): Popup;
  function tooltip(options?: TooltipOptions): Tooltip;

  interface LayerGroup extends Evented, Layer {
    addLayer(layer: Layer): this;
    removeLayer(layer: Layer): this;
    hasLayer(layer: Layer): boolean;
    clearLayers(): this;
    eachLayer(callback: (layer: Layer, index: number, layers: Layer[]) => void, context?: unknown): this;
    getLayers(): Layer[];
    getBounds(): microMap.Bounds | null;
  }
  const LayerGroup: Constructor<LayerGroup, Layer[]>;
  function layerGroup(layers?: Layer[]): LayerGroup;
  const featureGroup: typeof layerGroup;

  interface IControl<T extends Target = Target> {
    onAdd(map: T): HTMLElement;
    onRemove?(map: T): void;
    getDefaultPosition?(): Position;
  }
  interface ControlOptions extends Partial<IControl> { position?: Position; locale?: Locale; }
  interface Control extends Evented, Layer, IControl {
    options: ControlOptions;
    onRemove(map: Target): void;
    getDefaultPosition(): maplibre.ControlPosition;
    getPosition(): maplibre.ControlPosition;
    setPosition(position: Position): this;
    getContainer(): HTMLElement | null | undefined;
  }
  const Control: Constructor<Control, ControlOptions>;
  function addControl<T extends Target>(map: T, control: IControl<T>, position?: Position): T;
  function removeControl<T extends Target>(map: T, control: IControl<T>): T;
  function hasControl<T extends Target>(map: T, control: IControl<T>): boolean;

  interface NavigationOptions extends ControlOptions {
    showZoom?: boolean;
    showCompass?: boolean;
    visualizePitch?: boolean;
    zoomDelta?: number;
    zoomInText?: string;
    zoomOutText?: string;
    zoomInTitle?: string;
    zoomOutTitle?: string;
  }
  type Unit = 'metric' | 'imperial' | 'nautical';
  interface ScaleOptions extends ControlOptions { maxWidth?: number; unit?: Unit; units?: Unit[]; }
  interface CoordinateOptions extends ControlOptions { precision?: number; buttonText?: string; }
  interface AttributionOptions extends ControlOptions { prefix?: string | false; compact?: boolean; customAttribution?: string | string[]; }
  interface GeolocateOptions extends ControlOptions {
    positionOptions?: PositionOptions;
    trackUserLocation?: boolean;
    showUserLocation?: boolean;
    showAccuracyCircle?: boolean;
    fitBoundsOptions?: maplibre.FitBoundsOptions;
  }
  interface NavigationControl extends Control { options: NavigationOptions; }
  interface ScaleControl extends Control { options: ScaleOptions; setUnit(unit: Unit): this; }
  interface CoordinateControl extends Control { options: CoordinateOptions; copy(): Promise<boolean>; }
  interface AttributionControl extends Control {
    options: AttributionOptions;
    addAttribution(value: string): this;
    removeAttribution(value: string): this;
    setPrefix(value: string | false): this;
  }
  interface GeolocateControl extends Control { options: GeolocateOptions; trigger(): boolean; }
  const NavigationControl: Constructor<NavigationControl, NavigationOptions>;
  const ScaleControl: Constructor<ScaleControl, ScaleOptions>;
  const CoordinateControl: Constructor<CoordinateControl, CoordinateOptions>;
  const AttributionControl: Constructor<AttributionControl, AttributionOptions>;
  const GeolocateControl: Constructor<GeolocateControl, GeolocateOptions>;
  function control(options?: ControlOptions): Control;
  namespace control {
    function zoom(options?: NavigationOptions): NavigationControl;
    function scale(options?: ControlOptions & { maxWidth?: number; metric?: boolean; imperial?: boolean }): ScaleControl;
    function coordinates(options?: CoordinateOptions): CoordinateControl;
    function attribution(options?: AttributionOptions): AttributionControl;
    function locate(options?: GeolocateOptions): GeolocateControl;
  }
}
export = ui;
