import { root, clamp, finite, positiveInteger, nonNegativeInteger, own, EARTH_CIRCUMFERENCE, worldX, worldY, now, lodFor, PATH_BUDGET_MS, lodTolerance, requestFrame, cancelFrame } from './util.mjs';
import { normalizeStyle, cloneStyleValue, sameStyleValue, layerInstruction, typeMatches, passesFilter, layerText, cleanLabelText, evaluate, numberOr, styleZoomVisible, rasterLayer, callbackInstructions, textStyle, compileLayer, demLayer, basicStyle } from './style.mjs';
import { scriptURL, decoderPool, decodeWith, releasePool, workerMessage, WORKER_NAME } from './worker.mjs';
import { tileCache } from './cache.mjs';
import { styleError, parseColor, compileProperty, isExpression, compileExpression, constantNode } from './expressions.mjs';
import { measuredText, linePartsOf, symbolAnchor, mergeLines, lineAnchors, collectSymbol, MAX_LABELS, pushLabel, drawLabels } from './labels.mjs';
import { templateUrl, vectorTileJSONTemplate } from './tiles.mjs';
import { limitsFor, normalizeDecodedTile, newLayer, VectorFeature, prop, decodeMVT } from './decoder.mjs';
import { extrusionPrism, drawExtrusions, extrusionProgram, triangulate, LIGHT_X, LIGHT_Y, extrusionMatrix, shadeOf, LIGHT_Z } from './buildings.mjs';
import { shadeDEM, reliefStops, reliefDEM } from './terrain.mjs';
import { virtualLayer } from './geojson.mjs';
import { clusterSource, clusterById, clusterFeature, clusterLeaves } from './clustering.mjs';
import { emitCircles, emitPath, NO_DASH, simplifyMask, offsetLine, instructionPainted, paintInstruction, drawFeature, layerMayPaintGround } from './geometry.mjs';
import { kernelSprite, heatmapRamp } from './heatmap.mjs';
import { createQueries } from './query.mjs';
import { geoJSONSource } from './sources.mjs';
import { adaptiveQuality } from './quality.mjs';

export default function createEngine(microMap) {
  function vectorMap(map, options) {
    if (!map || typeof map.getContainer !== 'function' || typeof map.on !== 'function' || typeof map.off !== 'function') {
      throw new Error('microMap.vector: pass a microMap instance');
    }
    if (typeof microMap !== 'function') throw new Error('microMap.vector: load microMap.js before microMap.vector.js');
    options = options || {};
    // tiles: false renders a style without a base vector source, e.g. only
    // GeoJSON and raster sources (or vector sources added later).
    if (options.tiles !== false && (!options.tiles || (typeof options.tiles !== 'string' && typeof options.tiles !== 'function'))) {
      throw new Error('microMap.vector: options.tiles must be a vector-tile URL template or function (or false)');
    }
    if (!options.offline && typeof root.fetch !== 'function' && typeof options.fetch !== 'function') {
      throw new Error('microMap.vector: fetch is required to load vector tiles');
    }

    var container = map.getContainer();
    var canvas = root.document.createElement('canvas');
    var context = canvas.getContext && canvas.getContext('2d');
    if (!context) throw new Error('microMap.vector: Canvas 2D is required');
    var source = options.tiles || null;
    var sourceVersion = 0;
    var minZoom = clamp(Math.ceil(finite(options.minZoom, 0)), 0, 30);
    var maxZoom = clamp(Math.floor(finite(options.maxZoom, 22)), minZoom, 30);
    var tileBuffer = clamp(Math.ceil(finite(options.tileBuffer, 1)), 0, 8);
    var maxConcurrent = positiveInteger(options.maxConcurrent, 6, 32);
    var maxVisibleTiles = positiveInteger(options.maxVisibleTiles, 4096, 65536);
    var maxCacheBytes = positiveInteger(options.maxCacheBytes, 32 * 1024 * 1024, 512 * 1024 * 1024);
    var maxCacheTiles = positiveInteger(options.maxCacheTiles, 512, 65536);
    var maxFallbackZoomDelta = nonNegativeInteger(options.maxFallbackZoomDelta, 2, 30);
    var retryDelay = positiveInteger(options.retryDelay, 5000, 600000);
    var subdomains = typeof options.subdomains === 'string' && options.subdomains ? options.subdomains : 'abc';
    var fetcher = options.offline ? options.offline.fetch : options.fetch || root.fetch;
    var fetchOptions = options.fetchOptions || null;
    var style = normalizeStyle(options.style == null ? options.layers : options.style, options);
    var styleDocument = options.style && options.style.version === 8 ? cloneStyleValue(options.style, 0) : null;
    var primarySourceID = typeof style !== 'function' && style.report ? style.report.source : null;
    var sourceTms = (options.scheme != null ? options.scheme : styleDocument && styleDocument.sources && styleDocument.sources[primarySourceID] && styleDocument.sources[primarySourceID].scheme) === 'tms';
    var extraVectors = Object.create(null);
    var mvtClusterSettings = options.clusterMVT ? (options.clusterMVT === true ? {} : options.clusterMVT) : null;
    if (mvtClusterSettings) {
      if (typeof style === 'function') throw new Error('microMap.vector: clusterMVT requires a declarative style');
      if (!mvtClusterSettings || typeof mvtClusterSettings !== 'object' || Array.isArray(mvtClusterSettings)) throw new Error('microMap.vector: clusterMVT must be true or an options object');
      mvtClusterSettings = {
        clusterRadius: clamp(finite(mvtClusterSettings.radius, 50), 0, 512),
        clusterMaxZoom: clamp(Math.floor(finite(mvtClusterSettings.maxZoom, 14)), 0, 24),
        clusterMinPoints: clamp(Math.floor(finite(mvtClusterSettings.minPoints, 2)), 2, 100000),
        sourceLayers: Array.isArray(mvtClusterSettings.sourceLayers) ? mvtClusterSettings.sourceLayers.slice() : null
      };
    }
    var styleVersion = 0;
    // A DPR cap bounds fill-rate on 3x/4x phones (MapLibre-like crispness
    // up to 2x by default, as in microMap.webgl); maxDpr: 4 restores it.
    var maxDpr = clamp(finite(options.maxDpr, 2), 1, 4);
    var quality = options.adaptiveQuality && adaptiveQuality(options.adaptiveQuality, schedule);
    function pixelRatio() {
      const ratio = clamp(finite(root.devicePixelRatio, 1), 1, maxDpr);
      return quality ? quality.ratio(ratio) : ratio;
    }
    var frameStart = 0;
    var pathBuilds = 0;
    var pathStale = false;
    var queueDirty = false;
    // worker: true (default) uses the standalone script's own URL when it
    // is known; a string names the vector script URL; false decodes inline.
    var customDecoder = typeof options.decodeTile === 'function' ? options.decodeTile : null;
    var workerURL = customDecoder || options.worker === false || typeof root.Worker !== 'function' ? null
      : typeof options.worker === 'string' ? options.worker : scriptURL;
    var decoder = workerURL ? decoderPool(workerURL) : null;
    const tiles = tileCache(maxCacheTiles, maxCacheBytes);
    const { cache, errors, removeCache, storeTile, trimCache } = tiles;
    var inFlight = Object.create(null);
    var queue = [];
    var queued = Object.create(null);
    var active = 0;
    var frame = 0;
    var retryTimer = 0;
    var retryAt = 0;
    var destroyed = false;
    var width = 0;
    var height = 0;
    var dpr = pixelRatio();
    var useCounter = 0;
    var imageVersion = 0;
    var rasterVersion = 0;
    var needed = Object.create(null);
    // Speculative work is separate from the per-frame visible tile set, so a
    // fast pan can drop stale preloads without dropping the current view.
    var preloadWanted = Object.create(null);
    var preloadTimer = 0;
    var preloadConfig = options.preload == null || options.preload === false ? null : normalizePreload(options.preload);
    var navigation = normalizeNavigation(options.navigation, null);
    var navigationSet = options.navigation != null;
    var initialNavigation = readMapNavigation();
    if (initialNavigation) {
      navigation = normalizeNavigation(initialNavigation, navigation);
      navigationSet = true;
    }
    var listeners = Object.create(null);
    var tileJSON = options.tileJSON || null;
    // Keep the precise plans that produced the last visible Canvas frame.
    // Feature queries must describe pixels that are on screen now, rather
    // than a newer camera state which may merely be scheduled for rendering.
    var rendered = null;

    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:absolute;left:0;top:0;z-index:' +
      clamp(Math.floor(finite(options.zIndex, 1)), -100, 100) + ';pointer-events:none';
    container.appendChild(canvas);

    function emit(type, extra) {
      var list = listeners[type];
      if (!list || !list.length) return;
      var event = { type: type, target: api, map: map };
      var key;
      if (extra) for (key in extra) event[key] = extra[key];
      list = list.slice();
      for (var i = 0; i < list.length; i++) list[i](event);
    }

    function defaultPreloadConfig(enabled) {
      return { around: enabled ? 1 : 0, zoom: enabled ? [1] : [], direction: null, maxTiles: 48, delay: 120 };
    }

    function cloneDirection(direction) {
      if (!direction) return null;
      var result = {};
      if (direction.bearing != null) result.bearing = direction.bearing;
      if (direction.distance != null) result.distance = direction.distance;
      if (direction.width != null) result.width = direction.width;
      return result;
    }

    function normalizePreloadDirection(value, fallback) {
      if (value === false || value === null) return null;
      if (value === undefined) return cloneDirection(fallback);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('microMap.vector: preload.direction must be an object, null, or false');
      }
      var result = {};
      var number;
      number = +value.bearing;
      if (!isFinite(number)) throw new Error('microMap.vector: preload.direction requires a finite bearing');
      result.bearing = ((number % 360) + 360) % 360;
      if (value.distance != null && !isFinite(+value.distance)) throw new Error('microMap.vector: preload.direction.distance must be finite');
      if (value.width != null && !isFinite(+value.width)) throw new Error('microMap.vector: preload.direction.width must be finite');
      result.distance = clamp(finite(value.distance, 2), 0, 16);
      result.width = clamp(Math.floor(finite(value.width, 1)), 0, 4);
      return result;
    }

    function normalizePreloadZooms(value, fallback) {
      if (value == null) return fallback.slice();
      var values = Array.isArray(value) ? value : [value];
      var result = [];
      var seen = Object.create(null);
      for (var i = 0; i < values.length && result.length < 4; i++) {
        var number = +values[i];
        if (!isFinite(number)) throw new Error('microMap.vector: preload.zoom must contain finite relative zoom levels');
        number = clamp(Math.round(number), -4, 4);
        if (number && !seen[number]) {
          seen[number] = true;
          result.push(number);
        }
      }
      return result;
    }

    function clonePreloadConfig(config) {
      if (!config) return null;
      return {
        around: config.around,
        zoom: config.zoom.slice(),
        direction: cloneDirection(config.direction),
        maxTiles: config.maxTiles,
        delay: config.delay
      };
    }

    function normalizePreload(value, fallback) {
      if (value === false || value === null) return null;
      if (value === undefined) return null;
      var defaults = value === true;
      if (defaults) value = {};
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('microMap.vector: preload must be false, true, or an object');
      }
      var base = fallback || defaultPreloadConfig(defaults);
      return {
        around: nonNegativeInteger(value.around, base.around, 8),
        // These are offsets from the current vector tile zoom. Keeping the
        // input relative makes a navigation profile portable across zooms.
        zoom: normalizePreloadZooms(value.zoom, base.zoom),
        direction: normalizePreloadDirection(value.direction, base.direction),
        maxTiles: nonNegativeInteger(value.maxTiles, base.maxTiles, 256),
        delay: nonNegativeInteger(value.delay, base.delay, 5000)
      };
    }

    function defaultNavigation() {
      return { position: null, heading: null, speed: 0, lookAhead: 15, follow: false };
    }

    function normalizePosition(value) {
      if (value == null) return null;
      var longitude;
      var latitude;
      if (Array.isArray(value)) {
        longitude = +value[0];
        latitude = +value[1];
      } else if (typeof value === 'object') {
        longitude = +(value.lng != null ? value.lng : (value.lon != null ? value.lon : value.longitude));
        latitude = +value.lat;
      }
      if (!isFinite(longitude) || !isFinite(latitude)) return null;
      longitude = ((longitude + 180) % 360 + 360) % 360 - 180;
      return [longitude, clamp(latitude, -85.05112878, 85.05112878)];
    }

    function cloneNavigation(value) {
      value = value || defaultNavigation();
      return {
        position: value.position ? value.position.slice() : null,
        heading: value.heading,
        speed: value.speed,
        lookAhead: value.lookAhead,
        follow: !!value.follow
      };
    }

    function normalizeNavigation(value, fallback) {
      var result = cloneNavigation(fallback || defaultNavigation());
      if (value === null) return defaultNavigation();
      if (value === undefined) return result;
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('microMap.vector: navigation must be an object or null');
      }
      var number;
      if (own(value, 'position')) result.position = normalizePosition(value.position);
      if (own(value, 'heading')) {
        if (value.heading == null) result.heading = null;
        else {
          number = +value.heading;
          if (!isFinite(number)) throw new Error('microMap.vector: navigation.heading must be finite');
          result.heading = ((number % 360) + 360) % 360;
        }
      }
      if (own(value, 'speed')) {
        number = +value.speed;
        if (!isFinite(number)) throw new Error('microMap.vector: navigation.speed must be finite');
        result.speed = clamp(number, 0, 1000);
      }
      if (own(value, 'lookAhead')) {
        number = +value.lookAhead;
        if (!isFinite(number)) throw new Error('microMap.vector: navigation.lookAhead must be finite');
        result.lookAhead = clamp(number, 0, 120);
      }
      if (own(value, 'follow')) result.follow = !!value.follow;
      return result;
    }

    function readMapNavigation() {
      if (typeof map.getNavigation !== 'function') return null;
      try {
        var value = map.getNavigation();
        return value && typeof value === 'object' ? value : null;
      } catch (error) {
        return null;
      }
    }

    function navigationFromEvent(event) {
      if (event && own(event, 'navigation')) return event.navigation;
      var value = event && (event.state || event.value);
      return value && typeof value === 'object' ? value : readMapNavigation();
    }

    function canonicalKey(z, x, y) {
      var count = Math.pow(2, z);
      return z + '/' + (((x % count) + count) % count) + '/' + y;
    }

    function sourceKey(id, z, x, y) {
      var key = canonicalKey(z, x, y);
      return id == null || id === primarySourceID ? key : id + '\u0000' + key;
    }

    function sourceTileZoom(specification, metrics) {
      var zoom = tileZoomValue(metrics);
      return zoom < specification.minZoom ? null : Math.min(zoom, specification.maxZoom);
    }

    function sourceHasVisibleLayer(id, metrics) {
      if (typeof style === 'function') return false;
      for (var i = 0; i < style.length; i++) {
        var layer = style[i];
        if (layer.source === id && layerVisible(layer, zoomOf(layer, metrics))) return true;
      }
      return false;
    }

    function removeSourceTiles(id) {
      for (var key in cache) if (cache[key].sourceId === id) removeCache(key);
      errors.forEach(function (_, key) { if (key.indexOf(id + '\u0000') === 0) errors.delete(key); });
      rendered = null;
    }

    function sourceCurrent(entry) {
      return entry.version === sourceVersion && (entry.sourceId === primarySourceID ||
        (entry.sourceToken && extraVectors[entry.sourceId] === entry.sourceToken));
    }

    function cancelSourceRequests(id) {
      var descriptor = extraVectors[id];
      if (descriptor && descriptor.retryTimer) root.clearTimeout(descriptor.retryTimer);
      for (var key in inFlight) {
        var request = inFlight[key];
        if (request.sourceId !== id) continue;
        if (request.controller) request.controller.abort();
        delete inFlight[key];
        active = Math.max(0, active - 1);
      }
      queue = queue.filter(function (entry) {
        if (entry.sourceId !== id) return true;
        delete queued[entry.key];
        return false;
      });
      drain();
    }

    function cameraView(viewportWidth, viewportHeight, bearing, pitch) {
      var halfWidth = viewportWidth / 2;
      var halfHeight = viewportHeight / 2;
      var radians = bearing * Math.PI / 180;
      var cosine = Math.cos(radians);
      var sine = Math.sin(radians);
      var scale = Math.cos(pitch * Math.PI / 180);
      function raw(x, y) {
        var dx = x - halfWidth;
        var dy = (y - halfHeight) / scale;
        return [halfWidth + dx * cosine + dy * sine,
          halfHeight - dx * sine + dy * cosine];
      }
      var a = raw(0, 0);
      var b = raw(viewportWidth, 0);
      var c = raw(viewportWidth, viewportHeight);
      var d = raw(0, viewportHeight);
      return {
        x0: Math.min(a[0], b[0], c[0], d[0]),
        y0: Math.min(a[1], b[1], c[1], d[1]),
        x1: Math.max(a[0], b[0], c[0], d[0]),
        y1: Math.max(a[1], b[1], c[1], d[1])
      };
    }

    function mapMetrics() {
      // Modern microMap cores expose the exact raw world scale. Keep the
      // project()-based path for compatible older cores and map-like test
      // adapters, but do not infer a public camera contract when it exists.
      var camera = typeof map.getCameraState === 'function' ? map.getCameraState() : null;
      var center = camera && camera.center ? camera.center : map.getCenter();
      // metrics.bearing is the screen rotation of the map plane: the
      // negated MapLibre bearing (bearing 90 = east up = plane turned -90°).
      var bearing = -(camera ? finite(camera.bearing, 0) : (typeof map.getBearing === 'function' ? finite(map.getBearing(), 0) : 0));
      var pitch = camera ? finite(camera.pitch, 0) : (typeof map.getPitch === 'function' ? finite(map.getPitch(), 0) : 0);
      var radians = bearing * Math.PI / 180;
      var cosine = Math.cos(radians);
      var sine = Math.sin(radians);
      var pixelsPerWorld = camera ? finite(camera.worldSize, 0) : 0;
      if (!pixelsPerWorld) {
        var atCenter = map.project(center);
        var oneDegree = map.project([center[0] + 1, center[1]]);
        var deltaX = oneDegree[0] - atCenter[0];
        var deltaY = oneDegree[1] - atCenter[1];
        // `project()` already contains the map camera transform. Undo its
        // rotation to recover the raw world-pixel scale used for tile layout.
        pixelsPerWorld = Math.abs(deltaX * cosine + deltaY * sine / Math.max(0.05, Math.cos(pitch * Math.PI / 180))) * 360;
      }
      if (!isFinite(pixelsPerWorld) || pixelsPerWorld <= 0) pixelsPerWorld = 256 * Math.pow(2, map.getZoom());
      var viewportWidth = width || (camera ? Math.max(0, finite(camera.width, 0)) : Math.max(0, container.clientWidth || 0));
      var viewportHeight = height || (camera ? Math.max(0, finite(camera.height, 0)) : Math.max(0, container.clientHeight || 0));
      var pitchScale = Math.cos(pitch * Math.PI / 180);
      // fill-extrusion's per-meter screen offset for "straight up": zero
      // height (or zero pitch) collapses buildings back to an ordinary flat
      // fill. Foreshortened by sin(pitch) (the standard oblique-projection
      // convention -- looking straight down shows no height at all), then
      // counter-rotated and unsquished by 1/pitchScale so that,
      // after the render() pass's global scale+rotate for the whole canvas,
      // "up" always ends up pointing toward the top of the actual screen
      // regardless of the map's rotation -- matching how a real camera's
      // vertical axis is invariant to which way it's panned around to face.
      var metersPerPixel = EARTH_CIRCUMFERENCE * Math.cos(clamp(center[1], -85, 85) * Math.PI / 180) / Math.max(1, pixelsPerWorld);
      var riseFactor = Math.sin(pitch * Math.PI / 180) / Math.max(1e-6, metersPerPixel);
      // A perspective core (microMap >= 0.2) tilts with a real camera; the
      // tilted renderer then takes over from the affine Canvas pass.
      var perspective = pitch > 0 && options.perspective !== false && typeof map.getCamera === 'function' ? map.getCamera() : null;
      if (perspective && (perspective.width !== viewportWidth || perspective.height !== viewportHeight)) perspective = null;
      if (perspective) {
        var ground = perspective.groundBox();
        return {
          width: viewportWidth, height: viewportHeight, zoom: camera ? finite(camera.zoom, map.getZoom()) : map.getZoom(),
          styleZoom: Math.log(pixelsPerWorld / 512) / Math.LN2,
          centerX: worldX(center[0]),
          centerY: worldY(center[1]),
          pixelsPerWorld: pixelsPerWorld,
          bearing: bearing,
          cosine: cosine,
          sine: sine,
          pitch: pitch,
          pitchScale: Math.cos(pitch * Math.PI / 180),
          metersPerPixel: metersPerPixel,
          camera: perspective,
          extrudeDxPerMeter: 0,
          extrudeDyPerMeter: 0,
          view: { x0: viewportWidth / 2 + ground.x0, y0: viewportHeight / 2 + ground.y0, x1: viewportWidth / 2 + ground.x1, y1: viewportHeight / 2 + ground.y1 }
        };
      }
      return {
        width: viewportWidth, height: viewportHeight, zoom: camera ? finite(camera.zoom, map.getZoom()) : map.getZoom(),
        // MapLibre zoom levels are defined for a 512px world, whatever tile
        // size the core camera uses.
        styleZoom: Math.log(pixelsPerWorld / 512) / Math.LN2,
        centerX: worldX(center[0]),
        centerY: worldY(center[1]),
        pixelsPerWorld: pixelsPerWorld,
        bearing: bearing,
        cosine: cosine,
        sine: sine,
        pitch: pitch,
        pitchScale: pitchScale,
        extrudeDxPerMeter: -riseFactor * sine / Math.max(0.05, pitchScale),
        extrudeDyPerMeter: -riseFactor * cosine / Math.max(0.05, pitchScale),
        view: cameraView(viewportWidth, viewportHeight, bearing, pitch)
      };
    }

    function tileRange(z, buffer, metrics, viewportWidth, viewportHeight) {
      viewportWidth = viewportWidth == null ? width : viewportWidth;
      viewportHeight = viewportHeight == null ? height : viewportHeight;
      var view = viewportWidth === width && viewportHeight === height
        ? metrics.view : cameraView(viewportWidth, viewportHeight, metrics.bearing, metrics.pitch);
      var count = Math.pow(2, z);
      var tilePixels = metrics.pixelsPerWorld / count;
      var centerPixelX = metrics.centerX * count * tilePixels;
      var centerPixelY = metrics.centerY * count * tilePixels;
      var minX = Math.floor((centerPixelX + view.x0 - viewportWidth / 2) / tilePixels) - buffer;
      var maxX = Math.floor((centerPixelX + view.x1 - viewportWidth / 2) / tilePixels) + buffer;
      var minY = Math.max(0, Math.floor((centerPixelY + view.y0 - viewportHeight / 2) / tilePixels) - buffer);
      var maxY = Math.min(count - 1, Math.floor((centerPixelY + view.y1 - viewportHeight / 2) / tilePixels) + buffer);
      return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, count: count };
    }

    function visibleTiles(z, buffer, metrics) {
      var range = tileRange(z, buffer, metrics);
      var total = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
      // A valid camera level has a small visible tile set. This final guard
      // prevents accidental zoom-range mismatches or pathological container
      // sizes from allocating a giant request queue.
      if (!isFinite(total) || total > maxVisibleTiles) return [];
      var tiles = [];
      for (var y = range.minY; y <= range.maxY; y++) {
        for (var x = range.minX; x <= range.maxX; x++) tiles.push({ z: z, x: x, y: y });
      }
      return tiles;
    }

    // MapLibre styles use MapLibre's vector tile choice (floor of the 512px
    // zoom); compact styles keep the historical rounding of the camera zoom.
    function tileZoomValue(metrics) {
      return tileZoomMode() === 'floor' ? Math.floor(metrics.styleZoom + 1e-9) : Math.round(metrics.zoom);
    }

    function tileZoomMode() {
      if (options.tileZoom === 'floor' || options.tileZoom === 'round') return options.tileZoom;
      return typeof style !== 'function' && style.maplibre ? 'floor' : 'round';
    }

    function zoomOf(layer, metrics) {
      return layer.v8 ? metrics.styleZoom : metrics.zoom;
    }

    function currentTileZoom(metrics) {
      var cameraZoom = tileZoomValue(metrics);
      return cameraZoom < minZoom ? null : Math.min(cameraZoom, maxZoom);
    }

    function currentNavigation() {
      var value = readMapNavigation();
      if (value) {
        navigation = normalizeNavigation(value, navigation);
        navigationSet = true;
      } else if (typeof map.getNavigation === 'function') {
        navigation = defaultNavigation();
        navigationSet = false;
      }
      return navigation;
    }

    function preloadFocus(metrics, state) {
      if (state.position) {
        return {
          x: worldX(state.position[0]),
          y: worldY(state.position[1]),
          latitude: state.position[1]
        };
      }
      var center = map.getCenter();
      return { x: metrics.centerX, y: metrics.centerY, latitude: center && center[1] || 0 };
    }

    function preloadDirection(config, state, z, latitude) {
      var configured = config.direction;
      var bearing = state.heading != null ? state.heading : configured && configured.bearing;
      if (bearing == null || !isFinite(bearing)) return null;
      var distance;
      if (state.heading != null) {
        var metres = state.speed * state.lookAhead;
        var latitudeRadians = clamp(finite(latitude, 0), -85.05112878, 85.05112878) * Math.PI / 180;
        var metresPerTile = 40075016.68557849 * Math.max(0.01, Math.cos(latitudeRadians)) / Math.pow(2, z);
        distance = Math.max(configured ? configured.distance : 0, metresPerTile > 0 ? metres / metresPerTile : 0);
      } else distance = configured ? configured.distance : 0;
      distance = clamp(finite(distance, 0), 0, 16);
      var radians = bearing * Math.PI / 180;
      return {
        x: Math.sin(radians),
        y: -Math.cos(radians),
        distance: distance,
        width: configured && configured.width != null ? configured.width : 1
      };
    }

    function shiftPreloadRange(range, z, metrics, focus, direction) {
      var count = Math.pow(2, z);
      var shiftX = Math.round(focus.x * count - metrics.centerX * count);
      var shiftY = Math.round(focus.y * count - metrics.centerY * count);
      if (direction) {
        shiftX += Math.round(direction.x * direction.distance);
        shiftY += Math.round(direction.y * direction.distance);
      }
      range.minX += shiftX;
      range.maxX += shiftX;
      range.minY += shiftY;
      range.maxY += shiftY;
      if (direction && direction.width) {
        var sidewaysX = Math.ceil(Math.abs(direction.y) * direction.width);
        var sidewaysY = Math.ceil(Math.abs(direction.x) * direction.width);
        range.minX -= sidewaysX;
        range.maxX += sidewaysX;
        range.minY -= sidewaysY;
        range.maxY += sidewaysY;
      }
      // x wraps, but y does not. Shift the y range as a whole at the poles so
      // a navigation focus near a pole still has a useful, bounded area.
      if (range.maxY - range.minY >= count - 1) {
        range.minY = 0;
        range.maxY = count - 1;
      } else {
        if (range.minY < 0) {
          range.maxY -= range.minY;
          range.minY = 0;
        }
        if (range.maxY >= count) {
          range.minY -= range.maxY - count + 1;
          range.maxY = count - 1;
        }
        range.minY = Math.max(0, range.minY);
        range.maxY = Math.min(count - 1, range.maxY);
      }
      return range;
    }

    function sampleTilePositions(minimum, maximum, limit, anchor) {
      var length = maximum - minimum + 1;
      if (!isFinite(length) || !isFinite(minimum) || !isFinite(maximum) || length <= 0 || limit <= 0) return [];
      var amount = Math.min(length, Math.max(1, Math.floor(limit)));
      var result = [];
      var seen = Object.create(null);
      function add(value) {
        value = clamp(Math.round(value), minimum, maximum);
        if (!seen[value] && result.length < amount) {
          seen[value] = true;
          result.push(value);
        }
      }
      if (isFinite(anchor)) add(anchor - 0.5);
      add(minimum);
      add(maximum);
      for (var i = 1; result.length < amount && i <= amount * 2; i++) {
        add(minimum + (length - 1) * i / (amount + 1));
      }
      // Very short spans can make the first samples collapse after rounding.
      // Keep this repair pass bounded as well: a pathological longitude must
      // never turn cache preparation into a range-sized loop.
      for (var fill = 0; result.length < amount && fill < amount * 4; fill++) add(minimum + fill);
      return result;
    }

    function candidateScore(tile, meta) {
      var count = Math.pow(2, tile.z);
      var dx = tile.x + 0.5 - meta.focusX;
      dx -= Math.round(dx / count) * count;
      var dy = tile.y + 0.5 - meta.focusY;
      var score = dx * dx + dy * dy;
      if (meta.direction) {
        var forward = dx * meta.direction.x + dy * meta.direction.y;
        var sideways = Math.abs(-meta.direction.y * dx + meta.direction.x * dy);
        // The distance shift chooses the expected future viewport; this
        // secondary score makes the front edge of its ring win first.
        score += sideways * 2 - forward * 12;
      }
      return score;
    }

    function addPreloadCandidate(group, z, x, y, meta, allKeys) {
      if (group.candidates.length >= group.limit || y < 0 || y >= Math.pow(2, z)) return;
      var key = canonicalKey(z, x, y);
      if (allKeys[key] || cache[key] || inFlight[key] || queued[key] || needed[key] || preloadWanted[key]) return;
      var failed = errors.get(key);
      if (failed && (failed < 0 || failed > Date.now())) {
        return;
      }
      allKeys[key] = true;
      group.candidates.push({
        z: z,
        x: x,
        y: y,
        score: candidateScore({ z: z, x: x, y: y }, meta)
      });
    }

    function addRingCandidates(group, z, range, around, meta, allKeys) {
      if (!around) return;
      var perSide = Math.max(1, Math.floor(group.limit / (around * 4)));
      function horizontal(y, minX, maxX) {
        var values = sampleTilePositions(minX, maxX, perSide, meta.anchorX);
        for (var i = 0; i < values.length; i++) addPreloadCandidate(group, z, values[i], y, meta, allKeys);
      }
      function vertical(x, minY, maxY) {
        var values = sampleTilePositions(minY, maxY, perSide, meta.anchorY);
        for (var i = 0; i < values.length; i++) addPreloadCandidate(group, z, x, values[i], meta, allKeys);
      }
      for (var ring = 1; ring <= around; ring++) {
        var minX = range.minX - ring;
        var maxX = range.maxX + ring;
        var minY = range.minY - ring;
        var maxY = range.maxY + ring;
        horizontal(minY, minX, maxX);
        horizontal(maxY, minX, maxX);
        vertical(minX, minY + 1, maxY - 1);
        vertical(maxX, minY + 1, maxY - 1);
      }
    }

    function addGridCandidates(group, z, range, meta, allKeys) {
      var columnsAvailable = range.maxX - range.minX + 1;
      var rowsAvailable = range.maxY - range.minY + 1;
      if (columnsAvailable <= 0 || rowsAvailable <= 0) return;
      var limit = group.limit;
      var columns = Math.min(columnsAvailable, Math.max(1, Math.round(Math.sqrt(limit * columnsAvailable / rowsAvailable))));
      var rows = Math.min(rowsAvailable, Math.max(1, Math.floor(limit / columns)));
      while (columns * rows < limit && rows < rowsAvailable) rows++;
      var xs = sampleTilePositions(range.minX, range.maxX, columns, meta.anchorX);
      var ys = sampleTilePositions(range.minY, range.maxY, rows, meta.anchorY);
      for (var y = 0; y < ys.length; y++) {
        for (var x = 0; x < xs.length; x++) addPreloadCandidate(group, z, xs[x], ys[y], meta, allKeys);
      }
    }

    function clearQueuedPreloads() {
      preloadWanted = Object.create(null);
      if (!queue.length) return;
      var retained = [];
      var retainedQueued = Object.create(null);
      for (var i = 0; i < queue.length; i++) {
        var entry = queue[i];
        if (entry.preload) continue;
        retained.push(entry);
        retainedQueued[entry.key] = entry;
      }
      queue = retained;
      queued = retainedQueued;
    }

    function preparePreload(config) {
      if (destroyed || !config) return;
      var viewportWidth = Math.max(0, container.clientWidth || 0);
      var viewportHeight = Math.max(0, container.clientHeight || 0);
      if (!viewportWidth || !viewportHeight) {
        clearQueuedPreloads();
        return;
      }
      var metrics = mapMetrics();
      var currentZoom = currentTileZoom(metrics);
      clearQueuedPreloads();
      if (currentZoom == null || !config.maxTiles) return;
      var state = currentNavigation();
      var focus = preloadFocus(metrics, state);
      var allKeys = Object.create(null);
      var groups = [];
      var candidateLimit = Math.min(1024, Math.max(16, config.maxTiles * 4));
      var seenZooms = Object.create(null);

      function rangeAndMeta(z) {
        var direction = preloadDirection(config, state, z, focus.latitude);
        var range = shiftPreloadRange(tileRange(z, tileBuffer, metrics, viewportWidth, viewportHeight), z, metrics, focus, direction);
        var count = Math.pow(2, z);
        return {
          range: range,
          meta: {
            focusX: focus.x * count,
            focusY: focus.y * count,
            anchorX: focus.x * count + (direction ? direction.x * direction.distance : 0),
            anchorY: focus.y * count + (direction ? direction.y * direction.distance : 0),
            direction: direction
          }
        };
      }

      if (config.around) {
        var current = rangeAndMeta(currentZoom);
        var ringGroup = { candidates: [], limit: candidateLimit };
        addRingCandidates(ringGroup, currentZoom, current.range, config.around, current.meta, allKeys);
        if (ringGroup.candidates.length) groups.push(ringGroup);
      }

      for (var i = 0; i < config.zoom.length; i++) {
        var z = currentZoom + config.zoom[i];
        if (z < minZoom || z > maxZoom || seenZooms[z]) continue;
        seenZooms[z] = true;
        var target = rangeAndMeta(z);
        var zoomGroup = { candidates: [], limit: candidateLimit };
        addGridCandidates(zoomGroup, z, target.range, target.meta, allKeys);
        if (zoomGroup.candidates.length) groups.push(zoomGroup);
      }

      for (var groupIndex = 0; groupIndex < groups.length; groupIndex++) {
        groups[groupIndex].candidates.sort(function (a, b) { return a.score - b.score; });
      }
      var indexes = [];
      var selected = 0;
      while (selected < config.maxTiles) {
        var added = false;
        for (groupIndex = 0; groupIndex < groups.length && selected < config.maxTiles; groupIndex++) {
          var index = indexes[groupIndex] || 0;
          var candidate = groups[groupIndex].candidates[index];
          if (!candidate) continue;
          indexes[groupIndex] = index + 1;
          requestTile(candidate, metrics, true, 1000000 + candidate.score);
          selected++;
          added = true;
        }
        if (!added) break;
      }
      drain();
    }

    function schedulePreload(config) {
      if (destroyed || !config) return;
      if (preloadTimer) root.clearTimeout(preloadTimer);
      preloadTimer = root.setTimeout(function () {
        preloadTimer = 0;
        preparePreload(config);
      }, config.delay);
    }

    function scheduleConfiguredPreload() {
      if (preloadConfig) schedulePreload(preloadConfig);
    }

    // Render only cached tiles at a fallback zoom. In particular, do not
    // materialize every z=22 tile while the camera is at z=0 just to look for
    // a cached higher-resolution fallback.
    //
    // A fallback zoom is usually far coarser than the camera (a low z has few
    // real tiles), but horizontal world wrapping still repeats each cached
    // tile once per visible world copy. When the camera is zoomed out well
    // past this z, a single world copy can be only a few CSS pixels wide, so
    // the viewport spans dozens of copies -- multiplying that across a
    // session's worth of cached tiles at this z without a cap is exactly the
    // "far zoomed out" slowdown, so bail out the same way visibleTiles does.
    function cachedPlansAtZoom(z, metrics) {
      var range = tileRange(z, 0, metrics);
      var totalCells = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
      if (!isFinite(totalCells) || totalCells > maxVisibleTiles) return [];
      var plans = [];
      var key;
      for (key in cache) {
        var entry = cache[key];
        if (entry.sourceId !== primarySourceID) continue;
        if (entry.z !== z || entry.y < range.minY || entry.y > range.maxY) continue;
        var x = entry.x + Math.ceil((range.minX - entry.x) / range.count) * range.count;
        for (; x <= range.maxX; x += range.count) plans.push({ z: z, x: x, y: entry.y });
      }
      return plans;
    }

    function tileOrigin(tile, metrics) {
      var count = Math.pow(2, tile.z);
      var dx = tile.x / count - metrics.centerX;
      return [
        width / 2 + dx * metrics.pixelsPerWorld,
        height / 2 + (tile.y / count - metrics.centerY) * metrics.pixelsPerWorld,
        metrics.pixelsPerWorld / count
      ];
    }

    function screenPoint(x, y, metrics) {
      if (metrics.camera) {
        var projected = metrics.camera.project(x - width / 2, y - height / 2);
        return [projected[0], projected[1]];
      }
      var cosine = metrics.cosine;
      var sine = metrics.sine;
      var dx = x - width / 2;
      var dy = y - height / 2;
      return [width / 2 + dx * cosine - dy * sine,
        height / 2 + (dx * sine + dy * cosine) * metrics.pitchScale];
    }

    function projectLabels(labels, metrics) {
      if (metrics.camera) {
        projectTiltedLabels(labels, metrics);
        return;
      }
      var cosine = metrics.cosine;
      var sine = metrics.sine;
      var halfWidth = width / 2;
      var halfHeight = height / 2;
      var pitchScale = metrics.pitchScale;
      for (var i = 0; i < labels.length; i++) {
        var label = labels[i];
        var x = label.x - halfWidth;
        var y = label.y - halfHeight;
        label.x = halfWidth + x * cosine - y * sine;
        label.y = halfHeight + (x * sine + y * cosine) * pitchScale;
        if (label.icon) {
          x = label.ax - halfWidth;
          y = label.ay - halfHeight;
          label.ix = halfWidth + x * cosine - y * sine;
          label.iy = halfHeight + (x * sine + y * cosine) * pitchScale;
        }
        var angle = label.angle || 0;
        var dx = Math.cos(angle);
        var dy = Math.sin(angle);
        // Point labels stay upright on screen (MapLibre's viewport-aligned
        // text); only line labels follow their line through the camera.
        if (label.style.placement !== 'line') {
          label.angle = label.style.rotate;
          continue;
        }
        label.angle = Math.atan2((dx * sine + dy * cosine) * pitchScale, dx * cosine - dy * sine);
        if (label.angle > Math.PI / 2 || label.angle <= -Math.PI / 2) label.angle += Math.PI;
        label.angle += label.style.rotate;
        if (label.frame) labelPath(label, metrics, 1);
      }
    }

    // The screen polyline of a line label's line near its anchor (a window
    // a little longer than the text), and the anchor's distance along it,
    // for text that follows the line's curves.
    function labelPath(label, metrics, screenScale) {
      var candidate = label.candidate;
      var line = candidate.line;
      var frame = label.frame;
      if (!line || line.length < 4) return;
      var style = label.style;
      var textWidth = measuredText(context, label.text, style.measureFont).width * style.size / 100 + style.letterSpacing * label.text.length;
      var half = (textWidth * 0.6 + 16) / Math.max(1e-6, frame[2] * screenScale);
      var from = candidate.along - half;
      var to = candidate.along + half;
      var path = [];
      var at = -1;
      var walked = 0;
      var screen = 0;
      var last = null;
      function add(x, y) {
        var point = screenPoint(frame[0] + x * frame[2], frame[1] + y * frame[2], metrics);
        if (last) screen += Math.sqrt((point[0] - last[0]) * (point[0] - last[0]) + (point[1] - last[1]) * (point[1] - last[1]));
        path.push(point[0], point[1]);
        last = point;
      }
      for (var i = 2; i < line.length && walked <= to; i += 2) {
        var x0 = line[i - 2];
        var y0 = line[i - 1];
        var dx = line[i] - x0;
        var dy = line[i + 1] - y0;
        var length = Math.sqrt(dx * dx + dy * dy);
        if (!length) continue;
        var next = walked + length;
        if (next >= from) {
          if (!path.length) {
            var t0 = Math.max(0, (from - walked) / length);
            add(x0 + dx * t0, y0 + dy * t0);
          }
          if (at < 0 && next >= candidate.along) {
            var ta = (candidate.along - walked) / length;
            var before = screen;
            var point = screenPoint(frame[0] + (x0 + dx * ta) * frame[2], frame[1] + (y0 + dy * ta) * frame[2], metrics);
            at = before + Math.sqrt((point[0] - last[0]) * (point[0] - last[0]) + (point[1] - last[1]) * (point[1] - last[1]));
          }
          var t1 = Math.min(1, (to - walked) / length);
          add(x0 + dx * t1, y0 + dy * t1);
        }
        walked = next;
      }
      if (at < 0 || path.length < 4) return;
      label.path = path;
      label.pathAt = at;
    }

    // Anchors go through the perspective camera; offsets stay in screen
    // pixels. Labels on ground much smaller than at the centre, or beyond
    // the far row, are dropped: there the view is all fog and clutter.
    function projectTiltedLabels(labels, metrics) {
      var camera = metrics.camera;
      var halfWidth = width / 2;
      var halfHeight = height / 2;
      var limit = camera.horizonRow + 6;
      for (var i = 0; i < labels.length; i++) {
        var label = labels[i];
        var anchor = camera.project(label.ax - halfWidth, label.ay - halfHeight);
        if (anchor[1] < limit || anchor[2] < 0.3) {
          label.x = label.ix = -1e6;
          label.y = label.iy = -1e6;
          continue;
        }
        // MapLibre's perspective ratio for viewport-aligned symbols: half
        // of the ground's scale change applies to the label.
        label.scale = clamp(0.5 + 0.5 * anchor[2], 0.5, 1.5);
        label.x = anchor[0] + label.style.offsetX * label.scale;
        label.y = anchor[1] + label.style.offsetY * label.scale;
        label.ix = anchor[0];
        label.iy = anchor[1];
        if (label.style.placement !== 'line') {
          label.angle = label.style.rotate;
          continue;
        }
        var angle = label.angle || 0;
        var ahead = camera.project(label.ax - halfWidth + Math.cos(angle) * 8, label.ay - halfHeight + Math.sin(angle) * 8);
        label.angle = Math.atan2(ahead[1] - anchor[1], ahead[0] - anchor[0]);
        if (label.angle > Math.PI / 2 || label.angle <= -Math.PI / 2) label.angle += Math.PI;
        label.angle += label.style.rotate;
        if (label.frame) labelPath(label, metrics);
      }
    }

    // MapLibre's transformRequest(url, resourceType): a new URL, or
    // { url, headers, credentials } for requests made with fetch().
    function transformed(url, kind) {
      var result = typeof options.transformRequest === 'function' ? options.transformRequest(url, kind) : null;
      if (result == null) return { url: url };
      if (typeof result === 'string') return { url: result };
      return { url: result.url || url, headers: result.headers, credentials: result.credentials };
    }

    function requestOptionsFor(controller, extra) {
      var request = {};
      var key;
      if (fetchOptions) for (key in fetchOptions) request[key] = fetchOptions[key];
      if (extra && extra.headers) request.headers = extra.headers;
      if (extra && extra.credentials) request.credentials = extra.credentials;
      if (controller) request.signal = controller.signal;
      return request;
    }

    function scheduleRetry(until) {
      if (destroyed) return;
      if (retryTimer && retryAt <= until) return;
      if (retryTimer) root.clearTimeout(retryTimer);
      retryAt = until;
      retryTimer = root.setTimeout(function () {
        retryTimer = 0;
        retryAt = 0;
        schedule();
        scheduleConfiguredPreload();
      }, Math.max(1, until - Date.now()));
    }

    // Sparse vector sources commonly answer 404 for an empty tile. Retrying
    // those (or an invalid/authenticated request) forever turns an idle map
    // into needless provider traffic. Network failures and the HTTP statuses
    // that explicitly describe a temporary condition remain retryable.
    function fail(entry, error) {
      if (error && error.code === 'OFFLINE_MISS') return -1;
      var status = error && +error.status;
      var until = status >= 400 && status < 500 && status !== 408 && status !== 429 ? -1 : Date.now() + retryDelay;
      errors.set(entry.key, until);
      return until;
    }

    function finishRequest(entry) {
      // A source change intentionally resets the concurrency budget. An old
      // custom fetch may ignore AbortSignal or never settle, so it must not
      // consume (or later decrement) the new source's request slots.
      if (!sourceCurrent(entry)) return;
      active = Math.max(0, active - 1);
      delete inFlight[entry.key];
      drain();
    }

    function fetchTile(entry) {
      active++;
      var controller = root.AbortController ? new root.AbortController() : null;
      entry.controller = controller;
      inFlight[entry.key] = entry;
      var url;
      try {
        var vectorSource = entry.sourceId === primarySourceID ? null : extraVectors[entry.sourceId];
        var tileSource = entry.sourceId === primarySourceID ? source : vectorSource && vectorSource.tiles;
        url = templateUrl(tileSource, entry.z, entry.x, entry.y, subdomains, vectorSource ? vectorSource.tms : sourceTms);
        if (typeof url !== 'string' || !url) throw new Error('microMap.vector: tile source returned no URL');
      } catch (error) {
        if (entry.preload) delete preloadWanted[entry.key];
        var until = fail(entry, error);
        emit('tileerror', { source: entry.sourceId, z: entry.z, x: entry.x, y: entry.y, error: error, preload: !!entry.preload });
        if (until > 0) scheduleRetry(until);
        finishRequest(entry);
        return;
      }
      var request = transformed(url, 'Tile');
      url = entry.url = request.url;
      var response;
      try {
        response = fetcher(url, requestOptionsFor(controller, request));
      } catch (error) {
        response = Promise.reject(error);
      }
      Promise.resolve(response).then(function (result) {
        if (!result || result.ok === false) {
          var s = result && +result.status;
          var error = new Error('microMap.vector: tile request failed' + (s ? ' (' + s + ')' : ''));
          error.status = s;
          throw error;
        }
        return result.arrayBuffer();
      }).then(function (buffer) {
        if (destroyed || !sourceCurrent(entry)) return;
        var byteLength = buffer && buffer.byteLength;
        if (!byteLength && byteLength !== 0) throw new Error('microMap.vector: tile response is not an ArrayBuffer');
        var decodedResult;
        if (customDecoder) {
          try {
            decodedResult = Promise.resolve(customDecoder(buffer, limitsFor(options))).then(function (tile) {
              return normalizeDecodedTile(tile, options);
            });
          } catch (decodeError) { decodedResult = Promise.reject(decodeError); }
        } else decodedResult = decodeWith(decoder, buffer, options);
        return decodedResult.then(function (decoded) {
          if (destroyed || !sourceCurrent(entry)) return;
          var cacheEntry = storeTile(entry, entry.key, entry.sourceId, decoded, byteLength, ++useCounter);
          if (entry.preload) delete preloadWanted[entry.key];
          trimCache(needed);
          if (entry.preload && cache[entry.key] === cacheEntry) queuePrisms(cacheEntry);
          emit('tileload', { source: entry.sourceId, z: entry.z, x: cacheEntry.x, y: entry.y, url: entry.url, preload: !!entry.preload });
          schedule();
        });
      }).then(function () {
        finishRequest(entry);
      }, function (error) {
        if (!destroyed && sourceCurrent(entry) && !(error && error.name === 'AbortError')) {
          if (entry.preload) delete preloadWanted[entry.key];
          var until = fail(entry, error);
          // A 404 is an empty tile for sparse sources: keep an empty entry so
          // the area is complete (no stale fallback) and GeoJSON still draws.
          if (error && (+error.status === 404 || error.code === 'OFFLINE_MISS') && !cache[entry.key]) {
            storeTile(entry, entry.key, entry.sourceId, null, 0, ++useCounter);
          }
          emit('tileerror', { source: entry.sourceId, z: entry.z, x: entry.x, y: entry.y, url: entry.url, error: error, preload: !!entry.preload });
          if (until > 0) scheduleRetry(until);
          schedule();
        }
        finishRequest(entry);
      });
    }

    function drain() {
      // Sort once per batch of requests rather than once per request.
      if (queueDirty) {
        queue.sort(function (a, b) { return a.priority - b.priority; });
        queueDirty = false;
      }
      while (!destroyed && active < maxConcurrent && queue.length) {
        var entry = queue.shift();
        if (queued[entry.key] === entry) delete queued[entry.key];
        // Drop stale views instead of fetching an unbounded backlog after a
        // quick pan. `needed` is recreated for every draw; speculative work
        // has its own bounded desired set.
        if (!sourceCurrent(entry) || (!needed[entry.key] && (!entry.preload || !preloadWanted[entry.key]))) continue;
        if (!cache[entry.key] && !inFlight[entry.key]) fetchTile(entry);
      }
    }

    function requestTile(tile, metrics, preload, priority, sourceId) {
      sourceId = sourceId == null ? primarySourceID : sourceId;
      var key = sourceKey(sourceId, tile.z, tile.x, tile.y);
      preload = !!preload;
      if (!source && sourceId === primarySourceID) {
        // No base source: an empty tile still carries GeoJSON virtual tiles.
        if (!cache[key] && !preload) {
          storeTile(tile, key, sourceId, null, 0, ++useCounter);
        }
        if (!preload) needed[key] = true;
        return;
      }
      if (preload) preloadWanted[key] = true;
      else {
        needed[key] = true;
        delete preloadWanted[key];
      }
      if (cache[key]) {
        if (preload) delete preloadWanted[key];
        return;
      }
      if (inFlight[key]) {
        // A camera move can promote a speculative request to a visible tile;
        // preserve that fact for lifecycle events and later queue decisions.
        if (!preload) inFlight[key].preload = false;
        return;
      }
      if (queued[key]) {
        if (!preload && queued[key].preload) {
          queued[key].preload = false;
          queued[key].priority = Math.min(queued[key].priority, priority == null ? 0 : priority);
          delete preloadWanted[key];
          queueDirty = true;
        }
        return;
      }
      var failed = errors.get(key);
      if (failed && (failed < 0 || failed > Date.now())) {
        if (preload) delete preloadWanted[key];
        return;
      }
      var count = Math.pow(2, tile.z);
      var centerX = metrics.centerX * count;
      var centerY = metrics.centerY * count;
      var dx = tile.x + 0.5 - centerX;
      dx -= Math.round(dx / count) * count;
      var dy = tile.y + 0.5 - centerY;
      var entry = {
        key: key,
        sourceId: sourceId,
        z: tile.z,
        x: ((tile.x % count) + count) % count,
        y: tile.y,
        priority: priority == null ? dx * dx + dy * dy : priority,
        preload: preload,
        version: sourceVersion,
        sourceToken: sourceId === primarySourceID ? null : extraVectors[sourceId]
      };
      queue.push(entry);
      queued[key] = entry;
      queueDirty = true;
    }

    // ---- Feature state -----------------------------------------------------
    // MapLibre's setFeatureState: per { source, sourceLayer, id }; paint
    // properties read it with ['feature-state', key]. A change regroups only
    // the buckets of layers that use feature-state.
    var featureStates = new Map();
    var featureStateVersion = 0;
    var sourceStateVersions = Object.create(null);

    function changedFeatureState(key) {
      sourceStateVersions[key.split('\u0000')[0]] = ++featureStateVersion;
    }

    function layerStateVersion(layer) {
      return sourceStateVersions[String(layer.geojson || layer.source || primarySourceID)] || 0;
    }

    function stateKey(sourceId, sourceLayer, id) {
      return String(sourceId) + '\u0000' + (sourceLayer || '') + '\u0000' + String(id);
    }

    function featureTarget(feature) {
      if (!feature || feature.id == null) throw new Error('microMap.vector: feature state needs { source, id }');
      var sourceId = feature.source || (typeof style !== 'function' && style.report ? style.report.source : null);
      return stateKey(sourceId, geojsonSources[sourceId] ? '' : feature.sourceLayer, feature.id);
    }

    function setFeatureState(feature, state) {
      var key = featureTarget(feature);
      var next = {};
      var current = featureStates.get(key);
      var name;
      if (current) for (name in current) next[name] = current[name];
      for (name in state) next[name] = cloneStyleValue(state[name], 0);
      if (sameStyleValue(current || {}, next)) return api;
      featureStates.set(key, next);
      changedFeatureState(key);
      schedule();
      return api;
    }

    function removeFeatureState(feature, name) {
      var changed = false;
      if (!feature) {
        if (!featureStates.size) return api;
        featureStates.clear();
        sourceStateVersions = Object.create(null);
        featureStateVersion++;
        changed = true;
      } else if (feature.id == null) {
        var sourceId = feature.source || (style.report && style.report.source);
        var prefix = String(sourceId) + '\u0000';
        if (!geojsonSources[sourceId] && feature.sourceLayer != null) prefix += feature.sourceLayer + '\u0000';
        featureStates.forEach(function (value, key) {
          if (key.indexOf(prefix) === 0) { featureStates.delete(key); changedFeatureState(key); changed = true; }
        });
      } else {
        var key = featureTarget(feature);
        if (name == null) changed = featureStates.delete(key);
        else if (featureStates.has(key) && own(featureStates.get(key), name)) { delete featureStates.get(key)[name]; changed = true; }
        if (changed) changedFeatureState(key);
      }
      if (!changed) return api;
      schedule();
      return api;
    }

    // ---- Images (icons, patterns, sprites) ------------------------------------
    // Like MapLibre's image manager: addImage() takes ImageData, a
    // { width, height, data } object or anything drawImage accepts, with an
    // optional pixelRatio and sdf flag. A missing image fires
    // styleimagemissing once; a listener may add it synchronously.
    var images = new Map();
    var missingImages = new Set();

    function imageEntry(image, imageOptions) {
      imageOptions = imageOptions || {};
      var ratio = Math.max(0.1, finite(imageOptions.pixelRatio, 1));
      var source = image;
      var sourceWidth = image && (image.naturalWidth || image.videoWidth || image.width);
      var sourceHeight = image && (image.naturalHeight || image.videoHeight || image.height);
      if (image && image.data && !image.getContext && !image.naturalWidth) {
        // ImageData or a raw RGBA object: paint it into a canvas once.
        source = root.document.createElement('canvas');
        source.width = image.width;
        source.height = image.height;
        var paint = source.getContext('2d');
        var pixels = typeof root.ImageData === 'function' && !(image instanceof root.ImageData)
          ? new root.ImageData(new Uint8ClampedArray(image.data), image.width, image.height) : image;
        paint.putImageData(pixels, 0, 0);
      }
      if (!(sourceWidth > 0) || !(sourceHeight > 0)) throw new Error('microMap.vector: image needs a width and height');
      return {
        source: source, sx: finite(imageOptions.x, 0), sy: finite(imageOptions.y, 0),
        sw: finite(imageOptions.sourceWidth, sourceWidth), sh: finite(imageOptions.sourceHeight, sourceHeight),
        width: finite(imageOptions.sourceWidth, sourceWidth) / ratio, height: finite(imageOptions.sourceHeight, sourceHeight) / ratio,
        pixelRatio: ratio, sdf: !!imageOptions.sdf, version: 0
      };
    }

    function addImage(id, image, imageOptions) {
      id = String(id);
      if (images.has(id)) throw new Error('microMap.vector: an image named "' + id + '" already exists');
      images.set(id, imageEntry(image, imageOptions));
      imageVersion++;
      missingImages.delete(id);
      schedule();
      return api;
    }

    function updateImage(id, image) {
      var current = images.get(String(id));
      if (!current) throw new Error('microMap.vector: no image named "' + id + '"');
      var next = imageEntry(image, { pixelRatio: current.pixelRatio, sdf: current.sdf });
      next.version = current.version + 1;
      images.set(String(id), next);
      imageVersion++;
      schedule();
      return api;
    }

    function resolveImage(id) {
      var image = images.get(id);
      if (!image && !missingImages.has(id)) {
        missingImages.add(id);
        emit('styleimagemissing', { id: id });
        image = images.get(id);
      }
      return image || null;
    }

    function imageRequest(image, url, kind) {
      const request = transformed(url, kind);
      if (options.offline && !/^(data:|blob:)/.test(request.url)) {
        return options.offline.image(image, request.url, requestOptionsFor(null, request));
      }
      image.src = request.url;
    }
    const spritesPending = new Set();

    // MapLibre sprites: `url.json` plus `url.png` (with @2x on dense
    // screens), or a list of { id, url } whose images are named "id:name".
    function loadSprites(sprite) {
      var list = typeof sprite === 'string' ? [{ id: 'default', url: sprite }] : Array.isArray(sprite) ? sprite : [];
      var suffix = dpr > 1.5 ? '@2x' : '';
      list.forEach(function (entry) {
        if (!entry || typeof entry.url !== 'string' || /^mapbox:/.test(entry.url)) return;
        var base = entry.url;
        var prefix = entry.id && entry.id !== 'default' ? entry.id + ':' : '';
        var sheet = root.document.createElement('img');
        sheet.crossOrigin = rasterCrossOrigin == null ? 'anonymous' : rasterCrossOrigin;
        var loaded = new Promise(function (resolve, reject) { sheet.onload = resolve; sheet.onerror = reject; });
        const token = styleVersion;
        const cancel = imageRequest(sheet, base + suffix + '.png', 'SpriteImage');
        if (cancel) spritesPending.add(cancel);
        var indexRequest = transformed(base + suffix + '.json', 'SpriteJSON');
        Promise.all([Promise.resolve(fetcher(indexRequest.url, requestOptionsFor(null, indexRequest))).then(function (response) {
          if (!response || response.ok === false) throw new Error('microMap.vector: sprite request failed');
          return response.json();
        }), loaded]).then(function (results) {
          if (token !== styleVersion || destroyed) return;
          var index = results[0] || {};
          for (var name in index) {
            var frame = index[name];
            if (!frame || images.has(prefix + name)) continue;
            images.set(prefix + name, imageEntry(sheet, {
              x: frame.x, y: frame.y, sourceWidth: frame.width, sourceHeight: frame.height, pixelRatio: frame.pixelRatio || (suffix ? 2 : 1), sdf: frame.sdf
            }));
            missingImages.delete(prefix + name);
          }
          imageVersion++;
          emit('spriteload', { id: entry.id || 'default' });
          schedule();
        }).catch(function (error) {
          if (!destroyed && token === styleVersion) emit('error', { error: error, sprite: entry.id || 'default' });
        }).finally(() => spritesPending.delete(cancel));
      });
    }

    // ---- Raster sources ----------------------------------------------------
    // Raster layers draw at their style position inside this canvas, so a
    // satellite layer can sit above land fills and below roads and labels.
    var rasterSources = Object.create(null);
    var rasterSpecifications = Object.create(null);
    var rasterTiles = new Map();
    var rasterLoading = 0;
    var rasterUse = 0;
    var shadePending = false;
    var shadeSpent = 0;
    var renderDuration = 0;
    var groundDuration = 0, heatDuration = 0, labelDuration = 0, maxCellDuration = 0, renderFrames = 0;
    var rasterMissing = false;
    var maxRasterTiles = positiveInteger(options.maxRasterTiles, 256, 4096);
    var rasterCrossOrigin = options.rasterCrossOrigin;
    var maxRasterConcurrent = positiveInteger(options.maxRasterConcurrent, 12, 32);
    // While the camera zooms, each raster source keeps its tile zoom (like
    // MapLibre) and only switches once the zoom ends or it is 1 level off.
    var rasterZoom = Object.create(null);
    // Direction-independent hillshade samples and their original RGBA bytes.
    // Bound the extra CPU memory independently of the image/tile cache.
    var shadePreparations = new Map();
    var shadePreparationBytes = 0;
    var MAX_SHADE_PREPARATION_BYTES = 24 * 1024 * 1024;
    var zooming = false;
    // Extrusion layers render into a cached, margin-padded image. The camera
    // is orthographic, so panning and zooming only translate and scale that
    // image (building heights scale with the map); rotation, pitch, new
    // tiles or changed heights render it again.
    var extrusionCanvas = null;
    var extrusionCaches = new Map();
    var bucketSerial = 0;
    var extrusionBudget = 4;
    var prismQueue = [];
    var prismTimer = 0;

    // Speculative tiles prepare only matching building footprints. Limit both
    // queued tiles and work per turn; visible rendering always remains first.
    function queuePrisms(entry) {
      if (!preloadConfig || typeof style === 'function' || prismQueue.length >= 64) return;
      prismQueue.push({ entry: entry, layer: 0, feature: 0 });
      if (!prismTimer) prismTimer = root.setTimeout(preparePrisms, 16);
    }

    function hasPrismStyle(entry, source, metrics) {
      for (var s = 0; s < style.length; s++) {
        var layer = style[s];
        if (layer.type === 'fill-extrusion' && !layer.geojson &&
            (layerVisible(layer, entry.z) || layerVisible(layer, zoomOf(layer, metrics))) &&
            (layer.source || primarySourceID) === entry.sourceId && (!layer.sourceLayer || layer.sourceLayer === source.name)) return true;
      }
      return false;
    }

    function preparePrisms() {
      prismTimer = 0;
      if (destroyed) return;
      var deadline = now() + 2;
      var metrics = mapMetrics();
      var remaining = 64;
      while (prismQueue.length && remaining > 0 && now() < deadline) {
        var job = prismQueue[0];
        var entry = job.entry;
        if (cache[entry.key] !== entry || typeof style === 'function' || job.layer >= entry.data.layers.length) {
          prismQueue.shift();
          continue;
        }
        var source = entry.data.layers[job.layer];
        // Resolve styles once per source layer and slice, not per feature.
        // Recheck each slice so intervening visibility/style changes apply.
        if (hasPrismStyle(entry, source, metrics)) {
          while (job.feature < source.features.length && remaining > 0 && now() < deadline) {
            var feature = source.features[job.feature++];
            if (feature.type === 3) extrusionPrism(feature);
            remaining--;
          }
          if (job.feature < source.features.length) break;
        }
        job.layer++;
        job.feature = 0;
      }
      if (prismQueue.length) prismTimer = root.setTimeout(preparePrisms, 16);
    }

    function clearPrismWork() {
      if (prismTimer) root.clearTimeout(prismTimer);
      prismTimer = 0;
      prismQueue = [];
    }

    function removeRasterTiles(id) {
      rasterTiles.forEach(function (tile, key) {
        if (id != null && key.indexOf(id + '/') !== 0) return;
        tile.cancelled = true;
        if (tile.cancel) tile.cancel();
        if (!tile.loaded && !tile.failed) rasterLoading = Math.max(0, rasterLoading - 1);
        if (tile.image) tile.image.onload = tile.image.onerror = null;
        forgetDEMTile(tile);
        rasterTiles.delete(key);
      });
    }

    // MapLibre's raster-dem encodings: elevation = r·R + g·G + b·B - base.
    var DEM_ENCODINGS = {
      mapbox: [6553.6, 25.6, 0.1, 10000],
      terrarium: [256, 1, 1 / 256, 32768]
    };

    function demEncoding(spec) {
      if (spec.type !== 'raster-dem') return null;
      if (spec.encoding === 'custom') {
        return [finite(spec.redFactor, 1), finite(spec.greenFactor, 1), finite(spec.blueFactor, 1), -finite(spec.baseShift, 0)];
      }
      return DEM_ENCODINGS[spec.encoding] || DEM_ENCODINGS.mapbox;
    }

    function validTemplate(template) {
      return typeof template === 'string' && !!template && (template.indexOf('{bbox-epsg-3857}') >= 0 ||
        (template.indexOf('{z}') >= 0 && template.indexOf('{x}') >= 0 && (template.indexOf('{y}') >= 0 || template.indexOf('{-y}') >= 0)));
    }

    function registerRasterSource(id, specification) {
      var spec = cloneStyleValue(specification, 0);
      var template = Array.isArray(spec.tiles) ? spec.tiles[0] : spec.tiles;
      var viaTileJSON = template == null && typeof spec.url === 'string' && !!spec.url;
      if (!viaTileJSON && !validTemplate(template)) {
        throw styleError('raster source ' + id + ' needs an XYZ or WMS tile template or a TileJSON url');
      }
      if (spec.bounds != null && (!Array.isArray(spec.bounds) || spec.bounds.length !== 4 ||
          !spec.bounds.every(function (value) { return isFinite(+value); }) ||
          +spec.bounds[0] >= +spec.bounds[2] || +spec.bounds[1] >= +spec.bounds[3] ||
          +spec.bounds[0] < -180 || +spec.bounds[2] > 180 || +spec.bounds[1] < -85.051129 || +spec.bounds[3] > 85.051129)) {
        throw styleError('raster source ' + id + ' has invalid bounds');
      }
      var bounds = spec.bounds ? [worldX(spec.bounds[0]), worldY(spec.bounds[3]), worldX(spec.bounds[2]), worldY(spec.bounds[1])] : null;
      if (own(rasterSources, id)) removeRasterTiles(id);
      rasterSpecifications[id] = spec;
      var descriptor = rasterSources[id] = {
        template: viaTileJSON ? null : template, tileSize: clamp(finite(spec.tileSize, 512), 64, 1024),
        minzoom: clamp(Math.floor(finite(spec.minzoom, 0)), 0, 30), maxzoom: clamp(Math.floor(finite(spec.maxzoom, 22)), 0, 30),
        tms: spec.scheme === 'tms', bounds: bounds, dem: demEncoding(spec), loading: viaTileJSON, pending: 0
      };
      if (style.report && typeof spec.attribution === 'string' && spec.attribution) style.report.attributions[id] = spec.attribution;
      delete rasterZoom[id];
      if (!viaTileJSON) return;
      // A TileJSON source draws nothing until its metadata arrives.
      Promise.resolve().then(function () {
        var request = transformed(spec.url, 'Source');
        return fetcher(request.url, requestOptionsFor(null, request));
      }).then(function (response) {
        if (!response || response.ok === false) throw styleError('TileJSON request failed' + (response && response.status ? ' (' + response.status + ')' : ''));
        return response.json();
      }).then(function (tilejson) {
        if (destroyed || rasterSources[id] !== descriptor) return;
        var resolved = Array.isArray(tilejson.tiles) ? tilejson.tiles[0] : null;
        try {
          if (typeof root.URL === 'function') resolved = new root.URL(resolved, new root.URL(spec.url, root.location ? root.location.href : undefined).href).href.replace(/%7B/g, '{').replace(/%7D/g, '}');
        } catch (error) {}
        if (!validTemplate(resolved)) throw styleError('TileJSON of raster source ' + id + ' has no tile template');
        descriptor.template = resolved;
        if (spec.scheme == null) descriptor.tms = tilejson.scheme === 'tms';
        descriptor.loading = false;
        if (spec.minzoom == null && tilejson.minzoom != null) descriptor.minzoom = clamp(Math.floor(finite(tilejson.minzoom, 0)), 0, 30);
        if (spec.maxzoom == null && tilejson.maxzoom != null) descriptor.maxzoom = clamp(Math.floor(finite(tilejson.maxzoom, 22)), 0, 30);
        if (spec.encoding == null && tilejson.encoding && descriptor.dem) descriptor.dem = demEncoding({ type: 'raster-dem', encoding: tilejson.encoding });
        if (!spec.attribution && typeof tilejson.attribution === 'string' && tilejson.attribution && style.report) style.report.attributions[id] = tilejson.attribution;
        rasterVersion++;
        emit('sourcedata', { source: id, tileJSON: tilejson });
        schedule();
      }).catch(function (error) {
        if (destroyed || rasterSources[id] !== descriptor) return;
        descriptor.loading = false;
        rasterVersion++;
        emit('sourceerror', { source: id, error: error });
        schedule();
      });
    }

    function registerRasterSources() {
      removeRasterTiles();
      rasterZoom = Object.create(null);
      rasterSources = Object.create(null);
      rasterSpecifications = Object.create(null);
      if (typeof style === 'function' || !style.rasters) return;
      for (var id in style.rasters) {
        var spec = style.rasters[id];
        registerRasterSource(id, spec);
      }
    }

    function rasterURL(source, z, x, y) {
      var count = Math.pow(2, z);
      var url = templateUrl(source.template, z, x, y, subdomains, source.tms);
      if (url.indexOf('{bbox-epsg-3857}') >= 0) {
        var half = 20037508.342789244;
        var size = 2 * half / count;
        url = url.split('{bbox-epsg-3857}').join([x * size - half, half - (y + 1) * size, (x + 1) * size - half, half - y * size].join(','));
      }
      return url;
    }

    function rasterTile(id, source, z, x, y, load) {
      var key = id + '/' + z + '/' + x + '/' + y;
      var tile = rasterTiles.get(key);
      if (!tile && load && rasterLoading >= maxRasterConcurrent) rasterMissing = true;
      if (tile || !load || rasterLoading >= maxRasterConcurrent) return tile;
      var image = root.document.createElement('img');
      tile = { key: key, image: image, loaded: false, failed: false, used: ++rasterUse };
      rasterTiles.set(key, tile);
      rasterLoading++;
      source.pending++;
      image.decoding = 'async';
      if (source.dem) image.crossOrigin = rasterCrossOrigin == null ? 'anonymous' : rasterCrossOrigin;
      else if (rasterCrossOrigin != null) image.crossOrigin = rasterCrossOrigin;
      function ready() {
        if (tile.cancelled || tile.loaded) return;
        rasterLoading = Math.max(0, rasterLoading - 1);
        source.pending--;
        tile.loaded = true;
        rasterVersion++;
        emit('tileload', { source: id, z: z, x: x, y: y, raster: true });
        schedule();
      }
      // Decode off the main thread first: otherwise the first drawImage of a
      // fresh image decodes it synchronously inside a frame.
      // decode() never settles in a hidden page (and may stall elsewhere):
      // do not let it hold a request slot.
      image.onload = function () {
        image.onload = image.onerror = null;
        if (typeof image.decode === 'function' && !(root.document && root.document.hidden)) {
          image.decode().then(ready, ready);
          root.setTimeout(ready, 250);
        } else ready();
      };
      image.onerror = function (event) {
        if (tile.cancelled) return;
        image.onload = image.onerror = null;
        rasterLoading = Math.max(0, rasterLoading - 1);
        source.pending--;
        tile.failed = true;
        rasterVersion++;
        emit('tileerror', { source: id, z: z, x: x, y: y, raster: true, error: event && event.error });
        schedule();
      };
      tile.cancel = imageRequest(image, rasterURL(source, z, x, y), 'Tile');
      return tile;
    }

    function trimRasterTiles(keep) {
      if (rasterTiles.size <= maxRasterTiles) return;
      var candidates = [];
      rasterTiles.forEach(function (tile) { if (!keep[tile.key] && (tile.loaded || tile.failed)) candidates.push(tile); });
      candidates.sort(function (a, b) { return a.used - b.used; });
      for (var i = 0; i < candidates.length && rasterTiles.size > maxRasterTiles; i++) {
        forgetDEMTile(candidates[i]);
        rasterTiles.delete(candidates[i].key);
      }
    }

    function dropShadePreparation(prepared) {
      if (!shadePreparations.delete(prepared)) return;
      shadePreparationBytes -= prepared.bytes;
      if (prepared.tile.shadePreparations[prepared.key] === prepared) delete prepared.tile.shadePreparations[prepared.key];
    }

    function forgetDEMTile(tile) {
      if (!tile.shadePreparations) return;
      for (var key in tile.shadePreparations) dropShadePreparation(tile.shadePreparations[key]);
      tile.shadePreparations = null;
    }

    function shadePreparation(tile, key, pixels, size) {
      var preparations = tile.shadePreparations || (tile.shadePreparations = Object.create(null));
      var prepared = preparations[key];
      if (prepared) {
        shadePreparations.delete(prepared);
        shadePreparations.set(prepared, true);
      } else if (pixels) {
        var count = size * size;
        prepared = {
          tile: tile, key: key, pixels: pixels.slice(),
          aspect: new Float64Array(count), weight: new Float64Array(count), accentWeight: new Float64Array(count),
          bytes: pixels.byteLength + count * 24, ready: false
        };
        prepared.aspect.fill(NaN);
        preparations[key] = prepared;
        shadePreparations.set(prepared, true);
        shadePreparationBytes += prepared.bytes;
        while (shadePreparations.size > 32 || shadePreparationBytes > MAX_SHADE_PREPARATION_BYTES) {
          dropShadePreparation(shadePreparations.keys().next().value);
        }
      }
      return prepared;
    }

    // A canvas derived from one DEM tile for one layer (hillshade, colour
    // relief): recomputed when `key` changes, at up to `maxSize` px, within
    // the frame's time budget. `process(data, size)` rewrites the decoded
    // RGBA elevation in place.
    function demTile(tile, layer, key, maxSize, process, originalPixels) {
      key = layer.type + '|' + key;
      var derived = tile.derived || (tile.derived = Object.create(null));
      var entry = derived[layer.id];
      if (entry && entry.key === key) return entry.canvas;
      // Different layers may use the same DEM paint (with independent
      // opacity/order). Share that work, but never repaint a shared canvas
      // when only one of those layers changes.
      var reusable = true;
      for (var id in derived) {
        if (id === layer.id) continue;
        var other = derived[id];
        if (other.key === key) {
          derived[layer.id] = other;
          return other.canvas;
        }
        if (entry && other.canvas === entry.canvas) reusable = false;
      }
      if (shadeSpent > 8) {
        shadePending = true;
        return entry ? entry.canvas : null;
      }
      var started = now();
      var image = tile.image;
      var natural = image.naturalWidth || image.width;
      if (!(natural > 0)) return null;
      var size = Math.min(maxSize, natural);
      var canvasElement = (reusable && entry && entry.canvas) || root.document.createElement('canvas');
      canvasElement.width = canvasElement.height = size;
      var shade = canvasElement.getContext('2d', { willReadFrequently: true });
      if (!shade || typeof shade.getImageData !== 'function') return null;
      var pixels;
      try {
        if (originalPixels && shade.createImageData) {
          pixels = shade.createImageData(size, size);
          pixels.data.set(originalPixels);
        } else {
          shade.clearRect(0, 0, size, size);
          // Averaging neighbouring pixels would mix their encoded bytes, not
          // their elevations.
          shade.imageSmoothingEnabled = false;
          shade.drawImage(image, 0, 0, size, size);
          pixels = shade.getImageData(0, 0, size, size);
        }
      } catch (error) {
        // A DEM without CORS permission cannot be read.
        return null;
      }
      process(pixels.data, size);
      // A one-pixel border repeats the edge, so smoothing at the tile edge
      // never blends with transparency (which would show as a light seam).
      var padded = shade.createImageData ? shade.createImageData(size + 2, size + 2) : null;
      if (padded) {
        var from = pixels.data;
        var to = padded.data;
        for (var py = 0; py < size + 2; py++) {
          var sy = Math.min(size - 1, Math.max(0, py - 1));
          var a = 4 * sy * size;
          var b = 4 * py * (size + 2);
          to.set(from.subarray(a, a + 4), b);
          to.set(from.subarray(a, a + 4 * size), b + 4);
          to.set(from.subarray(a + 4 * (size - 1), a + 4 * size), b + 4 * (size + 1));
        }
        canvasElement.width = canvasElement.height = size + 2;
        shade.putImageData(padded, 0, 0);
        canvasElement._inset = 1;
      } else shade.putImageData(pixels, 0, 0);
      derived[layer.id] = { key: key, canvas: canvasElement };
      shadeSpent += now() - started;
      return canvasElement;
    }

    // Hillshade of one DEM tile (MapLibre's standard method, see shadeDEM),
    // at up to 256 px.
    function shadedTile(tile, layer, source, instruction, z, y, bearing) {
      var direction = instruction.direction + (instruction.anchor === 'map' ? 0 : bearing);
      var key = [direction, instruction.exaggeration, instruction.shadow, instruction.highlight, instruction.accent].join('|');
      var size = Math.min(256, tile.image.naturalWidth || tile.image.width);
      var preparationKey = [size, z, y, source.dem, instruction.exaggeration].join('|');
      var prepared = shadePreparation(tile, preparationKey);
      return demTile(tile, layer, key, 256, function (data, size) {
        if (!prepared && instruction.exaggeration > 0) prepared = shadePreparation(tile, preparationKey, data, size);
        shadeDEM(data, size, z, y, source.dem, {
          direction: direction, exaggeration: instruction.exaggeration,
          shadow: instruction.shadow, highlight: instruction.highlight, accent: instruction.accent
        }, prepared);
      }, prepared && prepared.pixels);
    }

    function reliefTile(tile, layer, source) {
      var relief = reliefStops(layer);
      return demTile(tile, layer, relief.key, 512, function (data) { reliefDEM(data, source.dem, relief); });
    }

    // Draws the square part (fx, fy, fraction of the side) of a tile image
    // into a square on the canvas; padded elevation images skip their border.
    // Without rotation (`grid` is the canvas transform) neighbouring tiles
    // meet exactly at device pixel edges: an overlap would darken
    // translucent layers (hillshade, colour relief, raster-opacity) along
    // the seams. Rotated tiles overlap by half a pixel instead, hiding the
    // gaps antialiasing leaves.
    function blit(ctx, picture, fx, fy, fraction, x, y, size, grid) {
      var inset = picture._inset || 0;
      var side = (picture.naturalWidth || picture.width) - 2 * inset;
      var width = size;
      var height = size;
      if (grid) {
        var left = Math.round(grid.a * x + grid.e);
        var top = Math.round(grid.d * y + grid.f);
        width = (Math.round(grid.a * (x + size) + grid.e) - left) / grid.a;
        height = (Math.round(grid.d * (y + size) + grid.f) - top) / grid.d;
        x = (left - grid.e) / grid.a;
        y = (top - grid.f) / grid.d;
      } else {
        x -= 0.5;
        y -= 0.5;
        width = height = size + 1;
      }
      ctx.drawImage(picture, inset + fx * side, inset + fy * side, fraction * side, fraction * side, x, y, width, height);
    }

    function rasterImage(layer, tile, source, instruction, z, y, metrics) {
      if (!tile || !tile.loaded) return null;
      if (layer.type === 'hillshade') return shadedTile(tile, layer, source, instruction, z, y, -metrics.bearing);
      if (layer.type === 'color-relief') return reliefTile(tile, layer, source);
      return tile.image;
    }

    // `cell` (tilted view) limits drawing to one cover cell, at that cell's
    // level of detail instead of the camera's.
    function drawRaster(ctx, layer, metrics, cell) {
      var source = rasterSources[layer.raster];
      if (!source || !source.template) {
        if (source && source.loading) rasterMissing = true;
        return;
      }
      var instruction = layerInstruction(layer, zoomOf(layer, metrics), null);
      if (!(instruction.opacity > 0)) return;
      var ideal = Math.round(Math.log(metrics.pixelsPerWorld / source.tileSize) / Math.LN2);
      var range;
      var z;
      if (cell) {
        // The world's size in the cell texture's CSS pixels picks the level.
        ideal = Math.round(Math.log(Math.pow(2, cell.z) * cell.wantPixels / Math.min(dpr, 2) / source.tileSize) / Math.LN2);
        if (ideal < source.minzoom) return;
        z = Math.min(ideal, source.maxzoom);
        var factor = Math.pow(2, z - cell.z);
        // One tile more on each side fills the cell's overlapping edge, which
        // would otherwise cover the neighbouring cell with background only.
        range = { minX: Math.floor(cell.x * factor) - 1, maxX: Math.ceil((cell.x + 1) * factor), minY: Math.max(0, Math.floor(cell.y * factor) - 1),
          maxY: Math.min(Math.pow(2, z) - 1, Math.ceil((cell.y + 1) * factor)), count: Math.pow(2, z) };
      } else {
        var held = rasterZoom[layer.raster];
        if (zooming && held != null && Math.abs(held - ideal) < 1.5) ideal = held;
        rasterZoom[layer.raster] = ideal;
        if (ideal < source.minzoom) return;
        z = Math.min(ideal, source.maxzoom);
        range = tileRange(z, 0, metrics);
      }
      if ((range.maxX - range.minX + 1) * (range.maxY - range.minY + 1) > 256) return;
      var keep = Object.create(null);
      ctx.save();
      ctx.globalAlpha = instruction.opacity;
      if (instruction.filter !== 'none' && 'filter' in ctx) ctx.filter = instruction.filter;
      ctx.imageSmoothingEnabled = instruction.smooth;
      var grid = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
      if (grid && (grid.b || grid.c || !(grid.a > 0) || !(grid.d > 0))) grid = null;
      for (var y = range.minY; y <= range.maxY; y++) {
        for (var x = range.minX; x <= range.maxX; x++) {
          var wrapped = ((x % range.count) + range.count) % range.count;
          if (source.bounds && ((wrapped + 1) / range.count <= source.bounds[0] || wrapped / range.count >= source.bounds[2] ||
            (y + 1) / range.count <= source.bounds[1] || y / range.count >= source.bounds[3])) continue;
          var origin = tileOrigin({ z: z, x: x, y: y }, metrics);
          var tile = rasterTile(layer.raster, source, z, wrapped, y, true);
          keep[layer.raster + '/' + z + '/' + wrapped + '/' + y] = true;
          var picture = rasterImage(layer, tile, source, instruction, z, y, metrics);
          if (picture) {
            tile.used = ++rasterUse;
            blit(ctx, picture, 0, 0, 1, origin[0], origin[1], origin[2], grid);
            continue;
          }
          // While a tile loads, show loaded children (after zooming out),
          // otherwise the nearest loaded parent's quadrant.
          if (z < source.maxzoom) {
            var children = [];
            for (var c = 0; c < 4; c++) {
              var child = rasterTile(layer.raster, source, z + 1, wrapped * 2 + (c & 1), y * 2 + (c >> 1), false);
              var childPicture = rasterImage(layer, child, source, instruction, z + 1, y * 2 + (c >> 1), metrics);
              if (childPicture) children.push([child, childPicture]);
            }
            if (children.length === 4) {
              for (c = 0; c < 4; c++) {
                children[c][0].used = ++rasterUse;
                keep[children[c][0].key] = true;
                var half = origin[2] / 2;
                blit(ctx, children[c][1], 0, 0, 1, origin[0] + (c & 1) * half, origin[1] + (c >> 1) * half, half, grid);
              }
              continue;
            }
          }
          if (!tile || !tile.failed) rasterMissing = true;
          // A failed tile (often a 404 beyond the data's coverage) is replaced
          // by its nearest parent with data, loaded level by level as in
          // MapLibre; a loading tile only borrows cached parents.
          var request = !!(tile && tile.failed);
          if (request) tile.used = ++rasterUse;
          for (var up = 1; up <= 5 && z - up >= source.minzoom; up++) {
            var factor = Math.pow(2, up);
            var parent = rasterTile(layer.raster, source, z - up, Math.floor(wrapped / factor), Math.floor(y / factor), request);
            var parentPicture = rasterImage(layer, parent, source, instruction, z - up, Math.floor(y / factor), metrics);
            if (parent && request) {
              parent.used = ++rasterUse;
              keep[parent.key] = true;
              if (!parent.loaded && !parent.failed) rasterMissing = true;
            }
            request = !!(parent && parent.failed);
            if (!parentPicture) continue;
            parent.used = ++rasterUse;
            keep[parent.key] = true;
            blit(ctx, parentPicture, (wrapped % factor) / factor, (y % factor) / factor, 1 / factor, origin[0], origin[1], origin[2], grid);
            break;
          }
        }
      }
      ctx.restore();
      // Cells of a tilted view share the raster cache; it is trimmed once
      // per frame there (see drawTilted) instead of per cell.
      if (!cell) trimRasterTiles(keep);
      if (shadePending) {
        // Shading continues in the next frame; incomplete cells repaint.
        shadePending = false;
        rasterMissing = true;
        rasterVersion++;
        schedule();
      }
    }

    // ---- GeoJSON sources ---------------------------------------------------
    // Features are projected to world coordinates once per setData(); each
    // drawn tile then gets a virtual layer of the features touching it, in
    // fractional tile units, so GeoJSON uses the same buckets, cached paths,
    // style engine and label placement as the vector tiles (like MapLibre's
    // geojson-vt, but without clipping: Canvas clips at the tile edge).
    var geojsonSources = Object.create(null);
    var maxGeoJSONFeatures = positiveInteger(options.maxGeoJSONFeatures, 50000, 500000);
    var maxGeoJSONCoordinates = positiveInteger(options.maxGeoJSONCoordinates, 1000000, 10000000);

    function clearSourceWork() {
      for (const id in geojsonSources) geojsonSources[id].cancel();
      for (const cancel of spritesPending) cancel();
      spritesPending.clear();
    }

    function loadGeoJSON(url, controller) {
      const request = transformed(url, 'Source');
      return fetcher(request.url, requestOptionsFor(controller, request));
    }

    function setSourceData(id, data, specification) {
      const entry = geojsonSources[id] || geoJSONSource(specification, maxGeoJSONFeatures, maxGeoJSONCoordinates, error => {
        rendered = null;
        schedule();
        emit(error ? 'sourceerror' : 'sourcedata', { source: id, error, dataType: 'source' });
      });
      const url = typeof data === 'string';
      if (!url || !entry.version) entry.set(url ? null : data);
      geojsonSources[id] = entry;
      if (url) {
        entry.url = data;
        // load() reports failures to the event API. Only setDataAsync
        // exposes a rejecting promise to its caller.
        entry.load(data, decoder, loadGeoJSON).catch(() => {});
      }
      rendered = null;
      schedule();
    }

    // MVT points are clustered per decoded tile. This keeps work bounded and
    // lets the existing style/filter/query pipeline consume ordinary features.
    function clusterTileLayer(entry, sourceLayer) {
      if (!mvtClusterSettings || (mvtClusterSettings.sourceLayers && mvtClusterSettings.sourceLayers.indexOf(sourceLayer.name) < 0) || entry.z > mvtClusterSettings.clusterMaxZoom) return sourceLayer;
      var cacheKey = sourceLayer.name;
      var cached = entry.mvtClusters && entry.mvtClusters[cacheKey];
      if (cached) return cached;
      var count = 1 << entry.z;
      var extent = sourceLayer.extent;
      var points = [];
      var other = [];
      for (var f = 0; f < sourceLayer.features.length; f++) {
        var feature = sourceLayer.features[f];
        var coordinateCount = sourceLayer.parts[feature._partEnd] - sourceLayer.parts[feature._partStart];
        if (feature.type !== 1 || feature._partEnd - feature._partStart !== 1 || coordinateCount !== 1) { other.push(feature); continue; }
        var at = sourceLayer.parts[feature._partStart] * 2;
        var x = (entry.x + sourceLayer.coords[at] / extent) / count;
        var y = (entry.y + sourceLayer.coords[at + 1] / extent) / count;
        points.push({ id: feature.id, type: 1, properties: feature.properties, parts: [[x, y]] });
      }
      var run = clusterSource(points, mvtClusterSettings, entry.z);
      var clustered = run.levels[Math.min(entry.z, run.maxZoom + 1)] || [];
      var layer = newLayer(sourceLayer.name, extent, sourceLayer.version, sourceLayer.keys, sourceLayer.values);
      layer.tags = new Uint32Array(0);
      var parts = [];
      var coords = [];
      var features = other;
      for (var c = 0; c < clustered.length; c++) {
        var item = clustered[c];
        var world = item.parts[0];
        if (!world || world.length < 2) continue;
        var localX = (world[0] * count - entry.x) * extent;
        var localY = (world[1] * count - entry.y) * extent;
        var partStart = parts.length;
        parts.push(coords.length / 2);
        coords.push(localX, localY);
        var id = item.cluster ? 'mvt-' + entry.z + '-' + entry.x + '-' + entry.y + '-' + item.id : item.id;
        var output = new VectorFeature(layer, id, 1, 0, 0, partStart, parts.length);
        output._properties = item.properties;
        features.push(output);
      }
      parts.push(coords.length / 2);
      layer.parts = new Uint32Array(parts);
      layer.coords = new Float64Array(coords);
      layer.features = features;
      (entry.mvtClusters || (entry.mvtClusters = Object.create(null)))[cacheKey] = layer;
      return layer;
    }

    // Promise results, with MapLibre's older (error, value) callback too.
    function clusterAnswer(id, compute, callback) {
      var promise = new Promise(function (resolve, reject) {
        var source = geojsonSources[id];
        var run = source && source.clusters;
        if (!run) { reject(new Error('microMap.vector: source ' + id + ' is not clustered')); return; }
        resolve(compute(run));
      });
      if (typeof callback === 'function') promise.then(function (value) { callback(null, value); }, function (error) { callback(error); });
      return promise;
    }

    // GeoJSON clustering follows its own 512px zoom levels, even while the
    // basemap is overzoomed beyond the last available vector tile.
    function geojsonClusterZoom(source, metrics) {
      var zoom;
      if (metrics) zoom = metrics.styleZoom;
      else {
        var camera = typeof map.getCameraState === 'function' ? map.getCameraState() : null;
        zoom = camera && camera.worldSize > 0 ? Math.log(camera.worldSize / 512) / Math.LN2 : mapMetrics().styleZoom;
      }
      return Math.max(0, Math.min(Math.floor(zoom + 1e-9), source.clusters.maxZoom + 1));
    }

    function registerStyleSources() {
      geojsonSources = Object.create(null);
      if (typeof style === 'function' || !style.geojson) return;
      for (var id in style.geojson) setSourceData(id, style.geojson[id].data, style.geojson[id]);
    }

    // Like MapLibre's buckets, a tile resolves each declarative style layer
    // once per layer version: filters (at the tile's zoom), type checks and
    // label text. Features whose style inputs are equal share a group, so
    // one cached path and one per-frame evaluation serve all of them. A
    // bucket also keeps groups per MVT layer, because extents may differ.
    function bucketFor(entry, layer) {
      if (entry.style !== styleVersion || !entry.buckets) {
        entry.style = styleVersion;
        entry.buckets = Object.create(null);
      }
      var sourceState = layer.geojson ? geojsonSources[layer.geojson] : null;
      var dataVersion = sourceState ? sourceState.version : 0;
      var clusterZoom = sourceState && sourceState.clusters ? geojsonClusterZoom(sourceState) : -1;
      var bucket = entry.buckets[layer.uid];
      var stateVersion = layer.stateDependent ? layerStateVersion(layer) : 0;
      if (bucket && bucket.version === layer.version && bucket.dataVersion === dataVersion && bucket.clusterZoom === clusterZoom && bucket.stateVersion === stateVersion) return bucket;
      bucket = entry.buckets[layer.uid] = [];
      bucket.serial = ++bucketSerial;
      bucket.version = layer.version;
      bucket.dataVersion = dataVersion;
      bucket.clusterZoom = clusterZoom;
      bucket.stateVersion = stateVersion;
      var stateSource = layer.geojson || layer.source || primarySourceID;
      var type = layer.type;
      var zoom = entry.z;
      var matchesSource = layer.geojson ? entry.sourceId === primarySourceID :
        (layer.source == null ? entry.sourceId === primarySourceID : layer.source === entry.sourceId);
      var sources = !matchesSource ? [] : layer.geojson ? (sourceState ? [virtualLayer(entry, layer.geojson, clusterZoom, sourceState)] : []) : entry.data.layers;
      for (var l = 0; l < sources.length; l++) {
        var source = sources[l];
        if (!layer.geojson && layer.sourceLayer && source.name !== layer.sourceLayer) continue;
        if (!layer.geojson && mvtClusterSettings && (type === 'symbol' || type === 'circle')) source = clusterTileLayer(entry, source);
        var groups = new Map();
        for (var f = 0; f < source.features.length; f++) {
          var feature = source.features[f];
          if (!typeMatches(type, feature.type) || !passesFilter(layer, zoom, feature)) continue;
          if (layer.stateDependent) feature._state = featureStates.get(stateKey(stateSource, layer.geojson ? '' : source.name, feature.id)) || null;
          var key = groupKey(layer, feature);
          var group = groups.get(key);
          if (!group) {
            group = { layer: source, representative: feature, features: [], labels: type === 'symbol' ? [] : null, instruction: null, instructionZoom: null, path: null, lod: null, circleScale: 0 };
            groups.set(key, group);
          }
          if (!group.labels) {
            group.features.push(feature);
            continue;
          }
          var text = layer.props['text-field'] ? layerText(layer, zoom, feature) : '';
          var icon = layer.props['icon-image'] ? cleanLabelText(evaluate(layer, 'icon-image', zoom, feature)) : '';
          if (!text && !icon) continue;
          var sortKey = numberOr(evaluate(layer, 'symbol-sort-key', zoom, feature), 0);
          // Anchors are kept in tile units; a frame only scales them.
          var placement = evaluate(layer, 'symbol-placement', zoom, feature);
          if ((placement === 'line' || placement === 'line-center') && feature.type === 2) {
            // Line labels are placed after merging same-text lines.
            var lineKey = key + '\u0001' + text + '\u0001' + icon;
            var pending = group.lines || (group.lines = new Map());
            var entryLines = pending.get(lineKey);
            if (!entryLines) pending.set(lineKey, entryLines = { feature: feature, text: text, icon: icon, sortKey: sortKey, center: placement === 'line-center', parts: [] });
            linePartsOf(feature, entryLines.parts);
            continue;
          }
          var anchor = symbolAnchor(feature, { placement: 'point' }, 0, 0, 1);
          if (anchor) {
            group.labels.push({ feature: feature, text: text, icon: icon, x: anchor.x, y: anchor.y, angle: 0, length: 0, layout: null, sortKey: sortKey });
          }
        }
        groups.forEach(function (value) {
          if (value.lines) {
            var spacing = numberOr(evaluate(layer, 'symbol-spacing', zoom, value.representative), 250) * source.extent / (layer.v8 ? 512 : 256);
            value.lines.forEach(function (line) {
              var merged = mergeLines(line.parts);
              for (var m = 0; m < merged.length; m++) {
                var anchors = lineAnchors(merged[m], line.center ? 0 : spacing);
                for (var a = 0; a < anchors.length; a++) {
                  value.labels.push({
                    feature: line.feature, text: line.text, icon: line.icon, x: anchors[a].x, y: anchors[a].y, angle: anchors[a].angle,
                    length: anchors[a].length, layout: null, sortKey: line.sortKey, line: anchors[a].line, along: anchors[a].along
                  });
                }
              }
            });
            value.lines = null;
          }
          if (value.features.length || (value.labels && value.labels.length)) bucket.push(value);
        });
      }
      return bucket;
    }

    function groupKey(layer, feature) {
      var props = layer.groupProps;
      var key = '';
      for (var i = 0; i < props.length; i++) {
        var value = props[i] === '$type' ? feature.type : props[i] === '$id' ? feature.id :
          props[i] === '$state' ? JSON.stringify(feature._state || null) : prop(feature, props[i]);
        key += (typeof value).charAt(0) + String(value) + '\u0000';
      }
      return key;
    }

    // Camera-dependent values are evaluated once per group and frame.
    function groupInstruction(group, layer, zoom) {
      if (!group.instruction || (layer.zoomDependent && group.instructionZoom !== zoom)) {
        group.instruction = layerInstruction(layer, zoom, group.representative);
        group.instructionZoom = zoom;
        group.circleScale = 0;
      }
      return group.instruction;
    }

    // Path2D geometry stays in tile units and is reused across frames. Its
    // simplification level changes only every half zoom octave; when several
    // tiles cross that boundary at once, the rebuild work is spread over a
    // few frames by reusing the slightly finer path meanwhile.
    function groupPath(group, instruction, scale, zoom) {
      var path;
      var i;
      if (instruction.type === 'circle') {
        // A circle radius is in screen pixels, so the path depends on scale.
        if (group.path && group.circleScale === scale) return group.path;
        path = new root.Path2D();
        for (i = 0; i < group.features.length; i++) emitCircles(path, group.features[i], 0, 0, 1, instruction.radius / scale);
        group.circleScale = scale;
      } else {
        var lod = lodFor(scale, zoom);
        if (group.path && group.lod === lod) return group.path;
        if (group.path && pathBuilds && now() - frameStart > PATH_BUDGET_MS) {
          pathStale = true;
          return group.path;
        }
        path = new root.Path2D();
        var tolerance = lodTolerance(lod);
        for (i = 0; i < group.features.length; i++) emitPath(path, group.features[i], 0, 0, 1, instruction.type === 'fill', tolerance);
        group.lod = lod;
      }
      pathBuilds++;
      group.path = path;
      return path;
    }

    // The pattern tile of an image (sprite frames are cropped once).
    function patternTile(image) {
      if (image.tile) return image.tile;
      var tile = image.source;
      if (image.sx || image.sy || image.sw !== (image.source.naturalWidth || image.source.width) || image.sh !== (image.source.naturalHeight || image.source.height)) {
        tile = root.document.createElement('canvas');
        tile.width = image.sw;
        tile.height = image.sh;
        tile.getContext('2d').drawImage(image.source, image.sx, image.sy, image.sw, image.sh, 0, 0, image.sw, image.sh);
      }
      return (image.tile = tile);
    }

    // fill-pattern keeps its CSS pixel size and is anchored to the world,
    // so neighbouring tiles continue it without a seam. The path is drawn
    // in tile units (translated to the tile and scaled by `scale`).
    function fillPatternFor(ctx, image, origin, scale, metrics) {
      if (typeof ctx.createPattern !== 'function') return null;
      var pattern = ctx.createPattern(patternTile(image), 'repeat');
      if (!pattern) return null;
      if (typeof pattern.setTransform === 'function' && typeof root.DOMMatrix === 'function') {
        var worldX = origin[0] - width / 2 + metrics.centerX * metrics.pixelsPerWorld;
        var worldY = origin[1] - height / 2 + metrics.centerY * metrics.pixelsPerWorld;
        var shiftX = ((worldX % image.width) + image.width) % image.width;
        var shiftY = ((worldY % image.height) + image.height) % image.height;
        var unit = 1 / (image.pixelRatio * scale);
        pattern.setTransform(new root.DOMMatrix([unit, 0, 0, unit, -shiftX / scale, -shiftY / scale]));
      }
      return pattern;
    }

    // Lines with line-offset and/or line-pattern, per frame in raw pixels.
    // The offset is perpendicular (positive: to the right of the line's
    // direction) with mitred corners; a pattern repeats along the line with
    // its height stretched to the line width, as in MapLibre.
    function drawSpecialLines(ctx, group, instruction, origin, scale, tolerance, image) {
      var lineWidth = instruction.width;
      if (!(lineWidth > 0)) return;
      var pattern = image && typeof ctx.createPattern === 'function' ? ctx.createPattern(patternTile(image), 'repeat') : null;
      if (image && !pattern) return;
      ctx.save();
      ctx.globalAlpha = instruction.opacity;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = pattern ? 'butt' : instruction.lineCap;
      ctx.lineJoin = instruction.lineJoin;
      ctx.strokeStyle = instruction.color;
      if (!pattern && ctx.setLineDash) ctx.setLineDash(instruction.dash ? instruction.dash.map(function (part) { return part * lineWidth; }) : NO_DASH);
      var points = [];
      for (var f = 0; f < group.features.length; f++) {
        var feature = group.features[f];
        var layer = feature._layer;
        var coords = layer.coords;
        var closed = feature.type === 3;
        for (var p = feature._partStart; p < feature._partEnd; p++) {
          var start = layer.parts[p];
          var end = layer.parts[p + 1];
          points.length = 0;
          var keep = tolerance ? simplifyMask(coords, start, end, tolerance / scale, closed) : null;
          for (var i = start; i < end; i++) {
            if (keep && !keep[i - start]) continue;
            points.push(origin[0] + coords[2 * i] * scale, origin[1] + coords[2 * i + 1] * scale);
          }
          if (closed && points.length > 2) points.push(points[0], points[1]);
          if (points.length < 4) continue;
          // line-gap-width: two lines either side of the gap (casings).
          if (instruction.gap && !pattern) {
            var side = (instruction.gap + lineWidth) / 2;
            for (var g = -1; g <= 1; g += 2) {
              var copy = offsetLine(points.slice(), instruction.offset + g * side);
              ctx.beginPath();
              ctx.moveTo(copy[0], copy[1]);
              for (i = 2; i < copy.length; i += 2) ctx.lineTo(copy[i], copy[i + 1]);
              ctx.stroke();
            }
            continue;
          }
          if (instruction.offset) offsetLine(points, instruction.offset);
          if (!pattern) {
            ctx.beginPath();
            ctx.moveTo(points[0], points[1]);
            for (i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
            ctx.stroke();
            continue;
          }
          var along = 0;
          // `sh` is in source pixels; convert the requested CSS-pixel line
          // width back to source pixels before creating the pattern matrix.
          var stretch = lineWidth * image.pixelRatio / image.sh;
          for (i = 2; i < points.length; i += 2) {
            var x1 = points[i - 2];
            var y1 = points[i - 1];
            var dx = points[i] - x1;
            var dy = points[i + 1] - y1;
            var length = Math.sqrt(dx * dx + dy * dy);
            if (!length) continue;
            if (typeof pattern.setTransform === 'function' && typeof root.DOMMatrix === 'function') {
              var cos = dx / length;
              var sin = dy / length;
              // pattern px -> along the segment, centred across the line
              pattern.setTransform(new root.DOMMatrix([cos * stretch, sin * stretch, -sin * stretch, cos * stretch,
                x1 - cos * along + sin * lineWidth / 2, y1 - sin * along - cos * lineWidth / 2]));
            }
            ctx.strokeStyle = pattern;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(points[i], points[i + 1]);
            ctx.stroke();
            along += length;
          }
        }
      }
      ctx.restore();
    }

    // *-translate shifts the geometry by pixels; the anchor is approximated
    // as the map plane.
    function drawGroup(ctx, group, layer, origin, metrics, isolate) {
      var instruction = groupInstruction(group, layer, zoomOf(layer, metrics));
      if (instruction.translate) {
        ctx.save();
        ctx.translate(instruction.translate[0], instruction.translate[1]);
        drawGroupAt(ctx, group, layer, origin, metrics, isolate);
        ctx.restore();
      } else drawGroupAt(ctx, group, layer, origin, metrics, isolate);
    }

    function drawGroupAt(ctx, group, layer, origin, metrics, isolate) {
      var scale = origin[2] / group.layer.extent;
      var tolerance = lodTolerance(lodFor(scale, metrics.zoom));
      var instruction = groupInstruction(group, layer, zoomOf(layer, metrics));
      var i;
      if (!instructionPainted(instruction)) return;
      if (instruction.pattern) {
        // MapLibre draws nothing for a missing pattern image.
        var image = resolveImage(instruction.pattern);
        if (!image) return;
        if (instruction.type === 'line') {
          drawSpecialLines(ctx, group, instruction, origin, scale, tolerance, image);
          return;
        }
        var pattern = fillPatternFor(ctx, image, origin, scale, metrics);
        if (!pattern) return;
        instruction = { type: 'fill', opacity: instruction.opacity, color: pattern, outlineColor: null, outlineWidth: 0 };
      } else if (instruction.type === 'line' && (instruction.offset || instruction.gap)) {
        drawSpecialLines(ctx, group, instruction, origin, scale, tolerance, null);
        return;
      }
      if (typeof root.Path2D === 'function') {
        var path = groupPath(group, instruction, scale, metrics.zoom);
        if (isolate) ctx.save();
        ctx.translate(origin[0], origin[1]);
        ctx.scale(scale, scale);
        paintInstruction(ctx, instruction, 1 / scale, path);
        if (isolate) ctx.restore();
        return;
      }
      // Without Path2D, emit the merged group path for this frame only.
      ctx.beginPath();
      for (i = 0; i < group.features.length; i++) {
        if (instruction.type === 'circle') emitCircles(ctx, group.features[i], origin[0], origin[1], scale, instruction.radius);
        else emitPath(ctx, group.features[i], origin[0], origin[1], scale, instruction.type === 'fill', tolerance);
      }
      paintInstruction(ctx, instruction, 1);
    }

    function clipTile(ctx, origin) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(origin[0] - 3, origin[1] - 3, origin[2] + 6, origin[2] + 6);
      ctx.clip();
    }

    function symbolOrder() {
      if (!style.symbolOrder) {
        var order = [];
        for (var i = 0; i < style.length; i++) if (style[i].type === 'symbol') order.push(i);
        style.symbolOrder = order.sort(function (a, b) { return style[b].priority - style[a].priority || a - b; });
      }
      return style.symbolOrder;
    }

    function layerVisible(layer, zoom) {
      return layer.visible && !layer.unpainted && styleZoomVisible(layer, zoom);
    }

    // Background layers cover the viewport before any tile is drawn.
    function renderBackground(ctx, metrics) {
      if (typeof style === 'function') return;
      for (var s = 0; s < style.length; s++) {
        if (style[s].type !== 'background' || !layerVisible(style[s], zoomOf(style[s], metrics))) continue;
        var instruction = layerInstruction(style[s], zoomOf(style[s], metrics), null);
        ctx.globalAlpha = instruction.opacity;
        ctx.fillStyle = instruction.color;
        ctx.fillRect(0, 0, width, height);
      }
      ctx.globalAlpha = 1;
    }

    // Renders an extrusion image for the current camera into a canvas with
    // a margin; progressive when `budget` (ms per frame) is given.
    function extrusionJob(key, pieces, metrics, matrix, margin, canvasElement) {
      var rawMargin = margin / Math.max(0.05, metrics.pitchScale);
      var view = metrics.view;
      var cacheWidth = Math.ceil((width + 2 * margin) * dpr);
      var cacheHeight = Math.ceil((height + 2 * margin) * dpr);
      canvasElement = canvasElement || root.document.createElement('canvas');
      if (canvasElement.width !== cacheWidth || canvasElement.height !== cacheHeight) {
        canvasElement.width = cacheWidth;
        canvasElement.height = cacheHeight;
      }
      var target = canvasElement.getContext('2d');
      target.setTransform(1, 0, 0, 1, 0, 0);
      target.clearRect(0, 0, cacheWidth, cacheHeight);
      target.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e + margin * dpr, matrix.f + margin * dpr);
      return {
        prepared: false, index: 0, deadline: 0, target: target, pieces: pieces, metrics: metrics,
        cull: { x0: view.x0 - rawMargin, y0: view.y0 - rawMargin, x1: view.x1 + rawMargin, y1: view.y1 + rawMargin },
        result: {
          canvas: canvasElement, key: key, margin: margin * dpr, pixelsPerWorld: metrics.pixelsPerWorld,
          centerX: metrics.centerX, centerY: metrics.centerY, bearing: metrics.bearing, pitch: metrics.pitch,
          // cache pixel -> raw point of the rendered frame
          inverse: typeof root.DOMMatrix === 'function' ? target.getTransform().inverse() : null
        }
      };
    }

    // Canvas 2D rasterises later, off the measured time, so a background
    // slice keeps its own draw-call time small (4 ms measured best).
    function runExtrusionJob(job, budget) {
      job.deadline = budget == null ? Infinity : now() + budget;
      return drawExtrusions(job.target, job.pieces, job.metrics, job.cull, true, job);
    }

    // cache pixel -> cached raw -> current raw -> current device pixel. Pan
    // and zoom are a uniform scale plus a shift of the raw plane.
    function extrusionTransform(cached, metrics, matrix) {
      var scale = metrics.pixelsPerWorld / cached.pixelsPerWorld;
      var shiftX = width / 2 * (1 - scale) + (cached.centerX - metrics.centerX) * metrics.pixelsPerWorld;
      var shiftY = height / 2 * (1 - scale) + (cached.centerY - metrics.centerY) * metrics.pixelsPerWorld;
      var DOMMatrixType = root.DOMMatrix;
      var transform = new DOMMatrixType([matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f])
        .multiply(new DOMMatrixType([scale, 0, 0, scale, shiftX, shiftY]))
        .multiply(cached.inverse);
      // The viewport's corners must lie inside the cached image.
      var back = transform.inverse();
      var nearEdge = false;
      var corners = [0, 0, width * dpr, 0, 0, height * dpr, width * dpr, height * dpr];
      for (var c = 0; c < 8; c += 2) {
        var x = back.a * corners[c] + back.c * corners[c + 1] + back.e;
        var y = back.b * corners[c] + back.d * corners[c + 1] + back.f;
        if (x < 0 || y < 0 || x > cached.canvas.width || y > cached.canvas.height) return null;
        if (x < 32 * dpr || y < 32 * dpr || x > cached.canvas.width - 32 * dpr || y > cached.canvas.height - 32 * dpr) nearEdge = true;
      }
      return { transform: transform, nearEdge: nearEdge };
    }

    // The displayed image and a pending replacement obey the same camera
    // tolerances. Check jobs before spending any more time rasterising them.
    function extrusionView(cached, key, metrics, matrix) {
      if (!cached || cached.key !== key || !cached.inverse || typeof root.DOMMatrix !== 'function') return null;
      var turn = Math.abs(((metrics.bearing - cached.bearing) % 360 + 540) % 360 - 180);
      var tilt = Math.abs(metrics.pitch - cached.pitch);
      var scale = metrics.pixelsPerWorld / cached.pixelsPerWorld;
      if (turn > 10 || tilt > 8 || scale <= 0.5 || scale >= 2) return null;
      var view = extrusionTransform(cached, metrics, matrix);
      if (view) view.exact = turn < 1e-9 && tilt < 1e-9 && Math.abs(scale - 1) < 1e-9;
      return view;
    }

    // Extrusion layers render into a cached image with a margin. The camera
    // is orthographic, so a pan or zoom only moves and scales that image
    // (heights scale with the map), and a turn or tilt of a few degrees is
    // close. Whenever the shown image is not exact, a new one renders in
    // the background, a few ms per frame, and replaces it when complete.
    function drawExtrusionLayer(ctx, layer, tiles, metrics) {
      // Stable bucket identities include tile, style, GeoJSON and feature-state
      // revisions. Unrelated tile loads/evictions cannot invalidate this image.
      var dependencies = [layer.uid, layer.version, styleVersion, width, height, dpr];
      if (layer.zoomDependent) dependencies.push(zoomOf(layer, metrics));
      var batches = [];
      for (var t = 0; t < tiles.length; t++) {
        var item = tiles[t];
        var groups = bucketFor(item.entry, layer);
        if (!groups.length) continue;
        dependencies.push(groups.serial, item.tileX, item.tileY);
        for (var e = 0; e < groups.length; e++) {
          var instruction = groupInstruction(groups[e], layer, zoomOf(layer, metrics));
          if (instruction.opacity > 0 && groups[e].features.length) batches.push({ group: groups[e], origin: item.origin, instruction: instruction });
        }
      }
      if (!batches.length) return;
      function piecesForFrame() {
        var pieces = [];
        for (var b = 0; b < batches.length; b++) {
          var batch = batches[b];
          var group = batch.group;
          for (var f = 0; f < group.features.length; f++) pieces.push({
            prism: extrusionPrism(group.features[f]), x: batch.origin[0], y: batch.origin[1],
            scale: batch.origin[2] / group.layer.extent, instruction: batch.instruction
          });
        }
        return pieces;
      }
      var matrix = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
      if (!matrix || !isFinite(matrix.a)) {
        drawExtrusions(ctx, piecesForFrame(), metrics);
        return;
      }
      var opacity = batches[0].instruction.opacity;
      var key = dependencies.join('|');
      var state = extrusionCaches.get(layer.uid) || {};
      extrusionCaches.set(layer.uid, state);
      var progressive = typeof root.DOMMatrix === 'function';
      var cached = state.cached && state.cached.key === key ? state.cached : null;
      var job = state.job;
      var jobView = job && extrusionView(job.result, key, metrics, matrix);
      if (job && !jobView) {
        state.spare = job.result.canvas;
        state.job = job = null;
      }
      if (job && extrusionBudget > 0) {
        var started = now();
        var completed = runExtrusionJob(job, extrusionBudget);
        extrusionBudget = Math.max(0, extrusionBudget - (now() - started));
        if (completed) {
          state.spare = state.cached ? state.cached.canvas : state.spare;
          state.cached = cached = job.result;
          state.job = job = null;
        }
      }
      var view = extrusionView(cached, key, metrics, matrix);
      var transform = view && view.transform;
      if (!transform) {
        // Nothing usable to show: render now, completely.
        state.job = job = null;
        var fresh = extrusionJob(key, piecesForFrame(), metrics, matrix, progressive ? 96 : 0, state.cached ? state.cached.canvas : null);
        runExtrusionJob(fresh);
        state.cached = cached = fresh.result;
        transform = null;
      } else if ((!view.exact || view.nearEdge) && !job) {
        state.job = extrusionJob(key, piecesForFrame(), metrics, matrix, 96, state.spare);
        state.spare = null;
      }
      if (state.job) schedule();
      ctx.save();
      if (transform) ctx.setTransform(transform);
      else ctx.setTransform(1, 0, 0, 1, -cached.margin, -cached.margin);
      ctx.globalAlpha = opacity;
      ctx.drawImage(cached.canvas, 0, 0);
      ctx.restore();
    }

    // Function styles own their draw order, so their geometry can remain
    // tile-major and is evaluated per frame (a callback may depend on zoom).
    // Declarative styles must instead be layer-major across all tiles: at a
    // tile edge, a neighbouring land fill or road casing must never paint
    // over an already-drawn road core in the buffer overlap.
    function renderGeometry(ctx, tiles, metrics, last) {
      var t;
      var item;
      if (typeof style === 'function') {
        for (t = 0; t < tiles.length; t++) {
          item = tiles[t];
          clipTile(ctx, item.origin);
          var layers = item.entry.data.layers;
          for (var l = 0; l < layers.length; l++) paintFunctionLayer(ctx, layers[l], item.origin, metrics);
          ctx.restore();
        }
        return;
      }
      for (var s = 0; s < style.length; s++) {
        var layer = style[s];
        if (layer.type === 'symbol' || layer.type === 'background' || !layerVisible(layer, zoomOf(layer, metrics))) continue;
        // Raster tiles cover the viewport independently of vector tiles,
        // so they are drawn once, in the final (target zoom) pass.
        if (rasterLayer(layer.type)) {
          if (last) drawRaster(ctx, layer, metrics);
          continue;
        }
        // Buildings are depth-sorted across all tiles and drawn unclipped,
        // since a roof rises above its tile. Only the final zoom has them.
        if (layer.type === 'fill-extrusion') {
          if (last) drawExtrusionLayer(ctx, layer, tiles, metrics);
          continue;
        }
        if (layer.type === 'heatmap') {
          if (last) drawHeatmap(ctx, layer, tiles, metrics);
          continue;
        }
        for (t = 0; t < tiles.length; t++) {
          item = tiles[t];
          var bucket = bucketFor(item.entry, layer);
          if (!bucket.length) continue;
          clipTile(ctx, item.origin);
          for (var g = 0; g < bucket.length; g++) drawGroup(ctx, bucket[g], layer, item.origin, metrics, bucket.length > 1);
          ctx.restore();
        }
      }
    }

    function paintFunctionLayer(ctx, layer, origin, metrics) {
      var scale = origin[2] / layer.extent;
      var tolerance = lodTolerance(lodFor(scale, metrics.zoom));
      for (var f = 0; f < layer.features.length; f++) {
        var feature = layer.features[f];
        var instructions = callbackInstructions(style(layer.name, feature, metrics.zoom), feature, metrics.zoom);
        for (var i = 0; i < instructions.length; i++) {
          var instruction = instructions[i];
          if (instruction.type === 'fill-extrusion') drawExtrusions(ctx, [{ prism: extrusionPrism(feature), x: origin[0], y: origin[1], scale: scale, instruction: instruction }], metrics);
          else if (instruction.type !== 'symbol') drawFeature(ctx, feature, instruction, origin[0], origin[1], scale, tolerance);
        }
      }
    }

    // Symbols are collected only from currently visible target tiles, after
    // all geometry has painted. Candidates are culled to the (raw) viewport
    // before the label cap, so off-screen text cannot crowd out visible text.
    function collectLabels(tiles, metrics, labels) {
      var view = metrics.view;
      var margin = 256;
      var t;
      var item;
      var scale;
      if (typeof style === 'function') {
        for (t = 0; t < tiles.length; t++) {
          item = tiles[t];
          for (var l = 0; l < item.entry.data.layers.length; l++) {
            var source = item.entry.data.layers[l];
            scale = item.origin[2] / source.extent;
            for (var f = 0; f < source.features.length; f++) {
              var instructions = callbackInstructions(style(source.name, source.features[f], metrics.zoom), source.features[f], metrics.zoom);
              for (var i = 0; i < instructions.length; i++) {
                if (instructions[i].type === 'symbol') collectSymbol(labels, source.features[f], instructions[i], item.origin, scale);
              }
            }
          }
        }
        return;
      }
      // Collect in placement order (highest priority first), so the label
      // cap drops the least important layers rather than the last ones.
      var order = symbolOrder();
      for (var o = 0; o < order.length && labels.length < MAX_LABELS; o++) {
        var s = order[o];
        var layer = style[s];
        if (!layerVisible(layer, zoomOf(layer, metrics))) continue;
        for (t = 0; t < tiles.length; t++) {
          item = tiles[t];
          var bucket = bucketFor(item.entry, layer);
          for (var g = 0; g < bucket.length; g++) {
            var group = bucket[g];
            var textStyle = groupInstruction(group, layer, zoomOf(layer, metrics));
            if (!(textStyle.opacity > 0) && !(textStyle.icon && textStyle.icon.opacity > 0)) continue;
            scale = item.origin[2] / group.layer.extent;
            var line = textStyle.placement === 'line';
            for (var c = 0; c < group.labels.length; c++) {
              var candidate = group.labels[c];
              var x = item.origin[0] + candidate.x * scale;
              var y = item.origin[1] + candidate.y * scale;
              if (x < view.x0 - margin || x > view.x1 + margin || y < view.y0 - margin || y > view.y1 + margin) continue;
              if (item.clip && !insideRects(item.clip, x, y)) continue;
              // Like MapLibre, a line label needs a line at least as long as its text.
              if (line && candidate.text && candidate.length * scale < measuredText(context, candidate.text, textStyle.measureFont).width * textStyle.size / 100) continue;
              var before = labels.length;
              pushLabel(labels, textStyle, candidate, x, y, item.origin, layer);
              if (line && candidate.line && labels.length > before) labels[before].frame = [item.origin[0], item.origin[1], scale];
            }
          }
        }
      }
    }

    function insideRects(rects, x, y) {
      for (var r = 0; r < rects.length; r++) {
        var rect = rects[r];
        if (x >= rect.x && y >= rect.y && x < rect.x + rect.size && y < rect.y + rect.size) return true;
      }
      return false;
    }

    // Resolve a level's tile plans to cached entries and screen origins once
    // per frame, instead of once per style layer.
    function resolvePlans(plans, metrics) {
      var view = metrics.view;
      var result = [];
      for (var p = 0; p < plans.length; p++) {
        var entry = cache[sourceKey(plans[p].sourceId, plans[p].z, plans[p].x, plans[p].y)];
        if (!entry) continue;
        entry.used = ++useCounter;
        var origin = tileOrigin(plans[p], metrics);
        if (origin[0] > view.x1 || origin[1] > view.y1 || origin[0] + origin[2] < view.x0 || origin[1] + origin[2] < view.y0) continue;
        result.push({ entry: entry, origin: origin, tileX: plans[p].x, tileY: plans[p].y });
      }
      return result;
    }

    function render(metrics, currentZoom) {
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      renderBackground(context, metrics);
      var levels = [];
      function retain(plans) {
        for (var retainIndex = 0; retainIndex < plans.length; retainIndex++) {
          needed[canonicalKey(plans[retainIndex].z, plans[retainIndex].x, plans[retainIndex].y)] = true;
        }
      }
      var currentPlans = currentZoom == null ? [] : visibleTiles(currentZoom, 0, metrics);
      var currentComplete = currentZoom != null && currentPlans.length > 0;
      for (var current = 0; current < currentPlans.length; current++) {
        if (!cache[canonicalKey(currentZoom, currentPlans[current].x, currentPlans[current].y)]) {
          currentComplete = false;
          break;
        }
      }
      // Draw lower zooms first, then a nearby cached higher zoom when a
      // zoom-out target is incomplete, and finally the target itself. The
      // target therefore always wins where it is present, while either side
      // of a zoom change can still cover a slow or failed request. The higher
      // fallback is capped below so a rapid overview jump does not redraw a
      // much denser old tile. Once the target is already complete, those lower
      // zooms would only end up fully painted over -- skip scanning and
      // drawing them, since that (not a pending zoom transition) is the steady
      // state for most of a pan/zoom session and cachedPlansAtZoom scans the
      // whole tile cache.
      var z;
      var plans;
      if (currentZoom != null && !currentComplete) for (z = minZoom; z < currentZoom; z++) {
        plans = cachedPlansAtZoom(z, metrics);
        if (!plans.length) continue;
        retain(plans);
        levels.push(plans);
        // A session that gradually zoomed in through many levels caches a
        // tile at each of them. Once one of those coarser zooms already
        // covers the whole viewport with no gaps, any zoom drawn under the
        // target from here up would only add detail beneath a layer nobody
        // sees through -- stop instead of repainting every visited zoom on
        // every frame of a zoom-out transition (cachedPlansAtZoom scans the
        // whole tile cache per level).
        var levelRange = tileRange(z, 0, metrics);
        if (plans.length >= (levelRange.maxX - levelRange.minX + 1) * (levelRange.maxY - levelRange.minY + 1)) break;
      }
      if (!currentComplete) {
        // Below a source's minzoom there is no target tile to request. Use
        // the camera level as the fallback reference there too, so an old
        // detailed tile cannot defeat the same zoom-out detail cap.
        var fallbackReference = currentZoom == null ? tileZoomValue(metrics) : currentZoom;
        var firstFallback = currentZoom == null ? minZoom : currentZoom + 1;
        var finalFallback = Math.min(maxZoom, fallbackReference + maxFallbackZoomDelta);
        for (z = firstFallback; z <= finalFallback; z++) {
          plans = cachedPlansAtZoom(z, metrics);
          if (plans.length) {
            retain(plans);
            levels.push(plans);
            break;
          }
        }
      }
      var finalPlans = currentPlans.slice();
      for (var vectorID in extraVectors) {
        var vector = extraVectors[vectorID];
        if (!vector.tiles || !sourceHasVisibleLayer(vectorID, metrics)) continue;
        var vectorZoom = sourceTileZoom(vector, metrics);
        if (vectorZoom == null) continue;
        var vectorPlans = visibleTiles(vectorZoom, 0, metrics);
        for (var vp = 0; vp < vectorPlans.length; vp++) {
          finalPlans.push({ sourceId: vectorID, z: vectorPlans[vp].z, x: vectorPlans[vp].x, y: vectorPlans[vp].y });
        }
      }
      if (finalPlans.length) levels.push(finalPlans);
      context.save();
      context.translate(width / 2, height / 2);
      context.scale(1, metrics.pitchScale);
      context.rotate(metrics.bearing * Math.PI / 180);
      context.translate(-width / 2, -height / 2);
      var visible = null;
      for (var level = 0; level < levels.length; level++) {
        visible = resolvePlans(levels[level], metrics);
        renderGeometry(context, visible, metrics, level === levels.length - 1);
      }
      if (!levels.length) renderGeometry(context, [], metrics, true);
      context.restore();
      // Cached fallback geometry is useful while a target zoom arrives, but
      // fallback labels would double every place name.
      if (finalPlans.length && visible) {
        var labels = [];
        collectLabels(visible, metrics, labels);
        projectLabels(labels, metrics);
        var symbols = drawLabels(context, labels, width, height, resolveImage);
      }
      rendered = { metrics: metrics, levels: levels, symbols: symbols };
    }

    // ---- Tilted view ---------------------------------------------------------
    // With pitch the ground is no longer an affine image of the map plane.
    // Each cell of the core camera's level-of-detail cover is painted once
    // into its own canvas -- by the flat renderer's own code, in raw map
    // pixels -- and the browser compositor applies the camera's CSS
    // perspective to the panes holding them, as the core does for raster
    // tiles. The overlay canvas carries only what faces the viewer: 3D
    // buildings and labels. Cells are repainted when better data arrives or
    // the zoom has drifted, within a per-frame time budget.
    var tiltHost = null;
    var tiltPanes = Object.create(null);
    var tiltCells = new Map();
    var tiltSequence = '';
    var tiltComplete = false;
    // Screen-space heatmaps split the cached ground into ordered bands.
    // Otherwise every heatmap would cover roads/fills that follow it.
    var tiltBands = [];
    var tiltStyleVersion = 0;
    // Only one unpublished cell is retained. Its ground layers can span
    // frames without exposing a half-painted texture or multiplying memory
    // by the number of visible cells.
    var tiltJob = null;
    var TILT_BLEED = 1;
    var TILT_MAX_CELLS = 96;
    var TILT_BUDGET_MS = 12;
    var TILT_MAX_PIXELS = 2048;

    function setTiltStyle(element, css) {
      if (element._tiltCss !== css) element.style.cssText = element._tiltCss = css;
    }

    function tiltZoomRef(metrics) {
      return tileZoomMode() === 'floor' ? metrics.styleZoom : metrics.zoom;
    }

    function tiltPane(z, metrics) {
      var pane = tiltPanes[z];
      if (!pane) {
        pane = root.document.createElement('div');
        pane.style.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform';
        var count = Math.pow(2, z);
        pane._origin = [Math.floor(metrics.centerX * count), Math.floor(metrics.centerY * count)];
        tiltHost.appendChild(pane);
        tiltPanes[z] = pane;
      }
      return pane;
    }

    // Keep layout coordinates small (see the core's rebasePane()).
    function placeTiltPane(z, metrics, cellSize, zoomRef) {
      var pane = tiltPanes[z];
      var count = Math.pow(2, z);
      var ox = Math.floor(metrics.centerX * count);
      var oy = Math.floor(metrics.centerY * count);
      if (Math.abs(ox - pane._origin[0]) >= 64 || Math.abs(oy - pane._origin[1]) >= 64) {
        pane._origin = [ox, oy];
        tiltCells.forEach(function (cell) { if (cell.z === z) positionCell(cell); });
      }
      var scale = Math.pow(2, zoomRef - z);
      var pixelX = (metrics.centerX * count - pane._origin[0]) * cellSize;
      var pixelY = (metrics.centerY * count - pane._origin[1]) * cellSize;
      var transform = 'translate(' + (width / 2 - pixelX * scale) + 'px,' + (height / 2 - pixelY * scale) + 'px) scale(' + scale + ')';
      if (pane._transform !== transform) pane.style.transform = pane._transform = transform;
    }

    function positionCell(cell) {
      var pane = tiltPanes[cell.z];
      var size = cell.cssSize;
      cell.canvas.style.cssText = 'position:absolute;left:' + ((cell.x - pane._origin[0]) * size - TILT_BLEED) + 'px;top:' +
        ((cell.y - pane._origin[1]) * size - TILT_BLEED) + 'px;width:' + (size + 2 * TILT_BLEED) + 'px;height:' + (size + 2 * TILT_BLEED) + 'px';
      if (cell.bands) for (var b = 0; b < cell.bands.length; b++) {
        cell.bands[b].style.cssText = cell.canvas.style.cssText;
        cell.bands[b].style.clipPath = 'inset(' + TILT_BLEED + 'px)';
      }
    }

    function releaseCell(cell) {
      if (tiltJob && tiltJob.cell === cell) discardCellJob();
      if (cell.canvas.parentNode) cell.canvas.parentNode.removeChild(cell.canvas);
      cell.canvas.width = cell.canvas.height = 0;
      if (cell.bands) for (var b = 0; b < cell.bands.length; b++) {
        var band = cell.bands[b];
        if (band.parentNode) band.parentNode.removeChild(band);
        band.width = band.height = 0;
      }
      tiltCells.delete(cell.key);
    }

    function clearTiltBands() {
      for (var b = 0; b < tiltBands.length; b++) {
        var band = tiltBands[b];
        if (band.host.parentNode) band.host.parentNode.removeChild(band.host);
        if (band.heat.parentNode) band.heat.parentNode.removeChild(band.heat);
        band.heat.width = band.heat.height = 0;
      }
      tiltBands = [];
    }

    function prepareTiltBands(metrics) {
      var layers = [];
      var lastGround = -1;
      if (typeof style !== 'function') {
        for (var s = style.length - 1; s >= 0; s--) {
          var layer = style[s];
          if (!layerVisible(layer, zoomOf(layer, metrics))) continue;
          if (layer.type === 'heatmap') {
            if (lastGround > s) layers.unshift(layer);
          } else if (layer.type !== 'symbol' && layer.type !== 'fill-extrusion' && lastGround < 0) lastGround = s;
        }
      }
      if (layers.length === tiltBands.length && layers.every(function (layer, i) { return tiltBands[i].layer.uid === layer.uid; })) {
        for (var i = 0; i < layers.length; i++) tiltBands[i].layer = layers[i];
        return;
      }
      tiltCells.forEach(releaseCell);
      clearTiltBands();
      for (var b = 0; b < layers.length; b++) {
        var host = root.document.createElement('div');
        var heat = root.document.createElement('canvas');
        host.setAttribute('aria-hidden', 'true');
        heat.setAttribute('aria-hidden', 'true');
        heat.setAttribute('data-heatmap-layer', layers[b].id);
        var before = glCanvas && glCanvas.parentNode === container ? glCanvas : canvas;
        container.insertBefore(heat, before);
        container.insertBefore(host, before);
        tiltBands.push({ layer: layers[b], host: host, heat: heat, panes: Object.create(null) });
      }
    }

    function hideTilt() {
      if (!tiltHost) return;
      tiltCells.forEach(releaseCell);
      clearTiltBands();
      for (var z in tiltPanes) if (tiltPanes[z].parentNode) tiltPanes[z].parentNode.removeChild(tiltPanes[z]);
      tiltPanes = Object.create(null);
      tiltSequence = '';
      tiltHost.style.display = 'none';
      tiltHost._tiltCss = null;
    }

    // The data tile drawn for a cell: the cell's own tile within the source
    // range, an ancestor when overzoomed, or (while that one loads) the
    // nearest cached ancestor. Requests the wanted tile as a side effect.
    function cellData(sourceId, cell, metrics, sourceMin, sourceMax) {
      if (cell.z < sourceMin) return null;
      var z = Math.min(cell.z, sourceMax);
      var shift = cell.z - z;
      var x = Math.floor(cell.x / Math.pow(2, shift));
      var y = Math.floor(cell.y / Math.pow(2, shift));
      requestTile({ z: z, x: x, y: y }, metrics, false, null, sourceId);
      for (var up = 0; up <= 4 && z - up >= sourceMin; up++) {
        var factor = Math.pow(2, up);
        var tx = Math.floor(x / factor);
        var ty = Math.floor(y / factor);
        var entry = cache[sourceKey(sourceId, z - up, tx, ty)];
        if (entry) {
          entry.used = ++useCounter;
          return { entry: entry, sourceId: sourceId, z: z - up, x: tx, y: ty, exact: up === 0 };
        }
      }
      return null;
    }

    function cellSources(cell, metrics) {
      var result = Object.create(null);
      result[primarySourceID == null ? '' : primarySourceID] = cellData(primarySourceID, cell, metrics, minZoom, maxZoom);
      if (typeof style !== 'function') {
        for (var id in extraVectors) {
          var vector = extraVectors[id];
          if (vector.tiles && sourceHasVisibleLayer(id, metrics)) result[id] = cellData(id, cell, metrics, vector.minZoom, vector.maxZoom);
        }
      }
      return result;
    }

    function dataFor(sources, layer) {
      var id = layer.geojson || layer.source == null ? primarySourceID : layer.source;
      return sources[id == null ? '' : id] || null;
    }

    function cellSignature(cell, sources, groundSources, metrics, groundState) {
      var signature = styleVersion + '|' + tiltStyleVersion + '|' + groundState + '|' + imageVersion;
      for (var id in sources) signature += '|' + (sources[id] ? sources[id].entry.key + ':' + sources[id].entry.serial : '-');
      // Screen-space heatmaps, labels and buildings consume their own
      // source versions. Updating them must not invalidate cached roads
      // and land in every ground cell.
      for (id in groundSources) {
        var source = geojsonSources[id];
        signature += '|' + id + ':' + source.version + (source.clusters ? ':' + geojsonClusterZoom(source, metrics) : '');
      }
      return signature;
    }

    // Raw-pixel rectangle of a cell (absolute: the map centre is at the
    // middle of the viewport), including its bleed.
    function cellRect(cell, metrics) {
      var origin = tileOrigin(cell, metrics);
      var bleed = TILT_BLEED * origin[2] / cell.cssSize;
      return { x: origin[0] - bleed, y: origin[1] - bleed, size: origin[2] + 2 * bleed, raw: origin[2] };
    }

    function discardCellJob() {
      if (!tiltJob) return;
      for (var c = 0; c < tiltJob.canvases.length; c++) tiltJob.canvases[c].width = tiltJob.canvases[c].height = 0;
      tiltJob = null;
    }

    function cellJobMatches(job, metrics) {
      return job.signature === job.cell.wantSignature && job.pixels === job.cell.wantPixels &&
        job.zoom === metrics.zoom && job.styleZoom === metrics.styleZoom && job.width === width && job.height === height && job.dpr === dpr;
    }

    function beginCellJob(cell, metrics) {
      var rect = cellRect(cell, metrics);
      var pixels = cell.wantPixels;
      var unit = pixels / rect.size;
      var canvases = [];
      var contexts = [];
      for (var b = 0; b <= tiltBands.length; b++) {
        var element = root.document.createElement('canvas');
        element.width = element.height = pixels;
        var ctx = element.getContext('2d');
        ctx.setTransform(unit, 0, 0, unit, -rect.x * unit, -rect.y * unit);
        canvases.push(element);
        contexts.push(ctx);
      }
      tiltJob = { cell: cell, metrics: metrics, sources: cell.sources, rect: rect, pixels: pixels,
        signature: cell.wantSignature, zoom: metrics.zoom, styleZoom: metrics.styleZoom,
        width: width, height: height, dpr: dpr,
        rasterBefore: rasterVersion, incomplete: false, canvases: canvases, contexts: contexts,
        layer: 0, band: 0, bucket: null, group: 0, origin: null };
    }

    function finishCellJob(job) {
      var cell = job.cell;
      var previous = [cell.canvas].concat(cell.bands || []);
      for (var c = 0; c < previous.length; c++) {
        var parent = previous[c].parentNode;
        if (parent) {
          if (parent.insertBefore) parent.insertBefore(job.canvases[c], previous[c]);
          else parent.appendChild(job.canvases[c]);
          parent.removeChild(previous[c]);
        }
        previous[c].width = previous[c].height = 0;
      }
      cell.canvas = job.canvases[0];
      cell.ctx = job.contexts[0];
      cell.bands = job.canvases.slice(1);
      positionCell(cell);
      cell.painted = true;
      cell.pixels = job.pixels;
      cell.paintZoom = job.zoom;
      cell.signature = job.signature;
      cell.incomplete = job.incomplete;
      cell.rasterSeen = job.rasterBefore;
      tiltJob = null;
      // A raster layer may have deferred shading several frames before
      // this job's last road group. Its original scheduled draw has then
      // already run; explicitly revisit that incomplete published cell.
      if (cell.incomplete && cell.rasterSeen !== rasterVersion) schedule();
    }

    // A group (or one raster layer) is the smallest atomic paint operation.
    // In particular, a dense cell must not draw all following roads once
    // a DEM paint has already consumed this frame's cooperative budget.
    function runCellJob(job, deadline) {
      var progressed = false;
      var metrics = job.metrics;
      while (true) {
        if (progressed && now() >= deadline) return false;
        var ctx = job.contexts[job.band];
        if (typeof style === 'function') {
          var own = job.sources[primarySourceID == null ? '' : primarySourceID];
          if (!own || job.layer >= own.entry.data.layers.length) break;
          paintFunctionLayer(ctx, own.entry.data.layers[job.layer++], tileOrigin(own, metrics), metrics);
          progressed = true;
          continue;
        }
        if (job.layer >= style.length) break;
        var layer = style[job.layer];
        if (job.bucket) {
          if (job.group < job.bucket.length) {
            drawGroup(ctx, job.bucket[job.group++], layer, job.origin, metrics, true);
            progressed = true;
            continue;
          }
          job.bucket = null;
          job.layer++;
          continue;
        }
        var zoom = zoomOf(layer, metrics);
        if (job.band < tiltBands.length && layer === tiltBands[job.band].layer) ctx = job.contexts[++job.band];
        if (layer.type === 'symbol' || layer.type === 'fill-extrusion' || layer.type === 'heatmap' || !layerVisible(layer, zoom)) { job.layer++; continue; }
        if (layer.type === 'background') {
          var instruction = layerInstruction(layer, zoom, null);
          ctx.globalAlpha = instruction.opacity;
          ctx.fillStyle = instruction.color;
          ctx.fillRect(job.rect.x, job.rect.y, job.rect.size, job.rect.size);
          ctx.globalAlpha = 1;
        } else if (rasterLayer(layer.type)) {
          rasterMissing = false;
          drawRaster(ctx, layer, metrics, job.cell);
          job.incomplete = job.incomplete || rasterMissing;
        } else {
          var data = dataFor(job.sources, layer);
          if (data) {
            job.bucket = bucketFor(data.entry, layer);
            job.group = 0;
            job.origin = tileOrigin(data, metrics);
            progressed = true;
            continue;
          }
        }
        job.layer++;
        progressed = true;
      }
      finishCellJob(job);
      return true;
    }

    // Largest on-screen scale of a cell: its texture resolution.
    function cellScreenSize(cell, metrics, camera) {
      var origin = tileOrigin(cell, metrics);
      var best = 0;
      for (var c = 0; c < 4; c++) {
        var point = camera.project(origin[0] + (c & 1) * origin[2] - width / 2, origin[1] + (c >> 1) * origin[2] - height / 2);
        best = Math.max(best, point[2]);
      }
      return origin[2] * best;
    }

    function drawTilted(metrics) {
      var camera = metrics.camera;
      // Cached ground textures contain the hillshade. Viewport-anchored
      // light changes with bearing even when the cell and zoom do not.
      var lighting = 0;
      var opaqueGround = false;
      var groundSources = Object.create(null);
      var groundState = typeof style === 'function' ? featureStateVersion : '';
      if (typeof style !== 'function') {
        for (var s = 0; s < style.length; s++) {
          var layer = style[s];
          var zoom = zoomOf(layer, metrics);
          if ((layer.geojson || layer.stateDependent) && layer.type !== 'heatmap' && layer.type !== 'symbol' && layer.type !== 'fill-extrusion' &&
            layerVisible(layer, zoom) && layerMayPaintGround(layer, zoom)) {
            if (layer.stateDependent) groundState += '|' + layer.uid + ':' + layerStateVersion(layer);
            if (layer.geojson) groundSources[layer.geojson] = true;
          }
          if (layer.type === 'background' && layerVisible(layer, zoom)) {
            var background = layerInstruction(layer, zoom, null);
            var color = parseColor(background.color);
            if (background.opacity === 1 && color && color[3] === 1) opaqueGround = true;
          }
          if (layer.type === 'hillshade' && layerVisible(layer, zoom) && layerInstruction(layer, zoom, null).anchor !== 'map') {
            lighting = metrics.bearing;
          }
        }
      }
      if (!tiltHost) {
        tiltHost = root.document.createElement('div');
        tiltHost.setAttribute('aria-hidden', 'true');
        container.insertBefore ? container.insertBefore(tiltHost, canvas) : container.appendChild(tiltHost);
      }
      setTiltStyle(tiltHost, 'position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;pointer-events:none;z-index:' +
        clamp(Math.floor(finite(options.zIndex, 1)), -100, 100) + ';transform:' + camera.cssTransform());
      prepareTiltBands(metrics);
      for (var b = 0; b < tiltBands.length; b++) setTiltStyle(tiltBands[b].host, tiltHost.style.cssText);
      var zoomRef = tiltZoomRef(metrics);
      var cellSize = metrics.pixelsPerWorld / Math.pow(2, zoomRef);
      var cover = camera.cover({
        tileSize: cellSize, zoom: zoomRef, centerX: metrics.centerX, centerY: metrics.centerY,
        minZoom: 0, maxZoom: 24, buffer: tileBuffer ? 0.5 : 0, maxTiles: TILT_MAX_CELLS,
        lodBias: tileZoomMode() === 'floor' ? 0.5 : 0, underlay: false
      });
      needed = Object.create(null);
      var wanted = Object.create(null);
      var cells = [];
      var pixelRatio = Math.min(dpr, 2);
      var c;
      for (c = 0; c < cover.length; c++) {
        var tile = cover[c];
        var key = tile.z + '/' + tile.x + '/' + tile.y;
        wanted[key] = true;
        var cell = tiltCells.get(key);
        if (!cell) {
          var element = root.document.createElement('canvas');
          cell = { key: key, z: tile.z, x: tile.x, y: tile.y, canvas: element, ctx: element.getContext('2d'), cssSize: cellSize, painted: false, pixels: 0 };
          tiltCells.set(key, cell);
          tiltPane(tile.z, metrics);
          positionCell(cell);
        } else if (cell.cssSize !== cellSize) {
          cell.cssSize = cellSize;
          positionCell(cell);
        }
        if (cell.canvas.parentNode !== tiltPanes[cell.z]) tiltPane(cell.z, metrics).appendChild(cell.canvas);
        cell.bands = cell.bands || [];
        for (var b = 0; b < tiltBands.length; b++) {
          var band = tiltBands[b];
          var pane = band.panes[cell.z];
          if (!pane) {
            pane = band.panes[cell.z] = root.document.createElement('div');
            band.host.appendChild(pane);
          }
          if (!cell.bands[b]) {
            var bandCanvas = cell.bands[b] = root.document.createElement('canvas');
            bandCanvas.style.cssText = cell.canvas.style.cssText;
            bandCanvas.style.clipPath = 'inset(' + TILT_BLEED + 'px)';
            pane.appendChild(bandCanvas);
          }
        }
        cell.sources = cellSources(cell, metrics);
        for (var used in cell.sources) if (cell.sources[used]) needed[cell.sources[used].entry.key] = true;
        cell.wantSignature = cellSignature(cell, cell.sources, groundSources, metrics, groundState) + '|' + lighting;
        var screenSize = cellScreenSize(cell, metrics, camera) * (1 + 2 * TILT_BLEED / cellSize);
        cell.wantPixels = clamp(Math.ceil(screenSize * pixelRatio / 32) * 32, 32, TILT_MAX_PIXELS);
        cell.distance = Math.abs(tile.x + 0.5 - metrics.centerX * Math.pow(2, tile.z)) + Math.abs(tile.y + 0.5 - metrics.centerY * Math.pow(2, tile.z));
        cells.push(cell);
      }
      drain();
      if (tiltJob && (!wanted[tiltJob.cell.key] || !cellJobMatches(tiltJob, metrics))) discardCellJob();
      // Repaint order: never painted first, then stale data, then blur, then
      // a drifted zoom; nearer cells first within each class.
      var work = [];
      var complete = true;
      for (c = 0; c < cells.length; c++) {
        cell = cells[c];
        var urgency = !cell.painted ? 0 : cell.signature !== cell.wantSignature ? 1 :
          cell.incomplete && cell.rasterSeen !== rasterVersion ? 2 :
          cell.wantPixels > cell.pixels * 1.3 ? 3 : Math.abs(cell.paintZoom - metrics.zoom) > 0.2 && !zooming ? 4 : -1;
        var hasData = false;
        for (var id in cell.sources) if (cell.sources[id]) hasData = true;
        if (!hasData && typeof style === 'function') urgency = -1;
        for (id in cell.sources) if (cell.sources[id] && !cell.sources[id].exact) complete = false;
        if (tiltJob && tiltJob.cell === cell) urgency = -2;
        if (urgency >= 0 || urgency === -2) work.push({ cell: cell, urgency: urgency });
      }
      work.sort(function (a, b) { return a.urgency - b.urgency || a.cell.distance - b.cell.distance; });
      var deadline = frameStart + TILT_BUDGET_MS;
      var worked = false;
      for (var w = 0; w < work.length; w++) {
        if (w && now() >= deadline) break;
        var cellStarted = now();
        if (!tiltJob) beginCellJob(work[w].cell, metrics);
        worked = true;
        var finished = runCellJob(tiltJob, deadline);
        maxCellDuration = Math.max(maxCellDuration, now() - cellStarted);
        if (!finished) break;
      }
      if (tiltJob || w < work.length) {
        complete = false;
        schedule();
      }
      if (worked) trimRasterTiles(Object.create(null));
      // Opaque cells of an earlier cover stay below the new ones until
      // every new cell has been painted once. Translucent cells cannot be
      // stacked this way without applying their opacity twice.
      var allPainted = true;
      for (c = 0; c < cells.length; c++) if (!cells[c].painted) { allPainted = false; break; }
      var stale = [];
      tiltCells.forEach(function (old) {
        if (wanted[old.key]) return;
        if (!opaqueGround || tiltBands.length || allPainted || !old.painted) releaseCell(old);
        else stale.push(old);
      });
      var order = [];
      var z;
      var staleZooms = Object.create(null);
      for (c = 0; c < stale.length; c++) staleZooms[stale[c].z] = true;
      var liveZooms = Object.create(null);
      for (c = 0; c < cells.length; c++) liveZooms[cells[c].z] = true;
      for (z in tiltPanes) {
        if (!staleZooms[z] && !liveZooms[z]) {
          if (tiltPanes[z].parentNode) tiltPanes[z].parentNode.removeChild(tiltPanes[z]);
          delete tiltPanes[z];
          for (b = 0; b < tiltBands.length; b++) {
            var oldPane = tiltBands[b].panes[z];
            if (oldPane && oldPane.parentNode) oldPane.parentNode.removeChild(oldPane);
            delete tiltBands[b].panes[z];
          }
        }
      }
      // A pane holds both kinds at one level, so order panes by level, with
      // levels that only hold stale cells first.
      for (z in tiltPanes) order.push(+z);
      order.sort(function (a, b) { return (liveZooms[a] ? 1 : 0) - (liveZooms[b] ? 1 : 0) || a - b; });
      var sequence = order.join();
      if (sequence !== tiltSequence) {
        tiltSequence = sequence;
        for (c = 0; c < order.length; c++) tiltHost.appendChild(tiltPanes[order[c]]);
      }
      for (z in tiltPanes) placeTiltPane(+z, metrics, cellSize, zoomRef);
      for (b = 0; b < tiltBands.length; b++) {
        for (c = 0; c < order.length; c++) {
          var bandPane = tiltBands[b].panes[order[c]];
          if (!bandPane) continue;
          setTiltStyle(bandPane, tiltPanes[order[c]].style.cssText);
          if (sequence !== tiltBands[b].sequence) tiltBands[b].host.appendChild(bandPane);
        }
        tiltBands[b].sequence = sequence;
      }
      // Bleed hides antialiasing gaps on opaque ground, but doubles alpha
      // along translucent cell edges. Keep the padded texture for sampling
      // and clip its displayed extent to the cell when no background hides it.
      tiltCells.forEach(function (cell) {
        var clip = opaqueGround ? '' : 'inset(' + TILT_BLEED + 'px)';
        if (cell.canvas.style.clipPath !== clip) cell.canvas.style.clipPath = clip;
      });
      // Painting may have left cells waiting for raster parts.
      for (c = 0; c < cells.length && complete; c++) if (cells[c].incomplete) complete = false;
      tiltComplete = complete && allPainted;

      // The overlay: buildings, then labels, both projected per frame.
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      // Data tiles of the cells, once each. A fallback ancestor drawn while
      // a cell's own tile loads also spans neighbouring cells: its labels are
      // kept to the cells that use it, and it adds no buildings.
      var data = [];
      var seenData = Object.create(null);
      for (c = 0; c < cells.length; c++) {
        var rect = cellRect(cells[c], metrics);
        for (id in cells[c].sources) {
          var item = cells[c].sources[id];
          if (!item) continue;
          var dataKey = item.sourceId + '\u0000' + item.z + '/' + item.x + '/' + item.y;
          var known = seenData[dataKey];
          if (!known) {
            known = seenData[dataKey] = { entry: item.entry, origin: tileOrigin(item, metrics), tileX: item.x, tileY: item.y, exact: item.exact, clip: [],
              plan: { sourceId: item.sourceId, z: item.z, x: item.x, y: item.y } };
            data.push(known);
          }
          known.exact = known.exact || item.exact;
          known.clip.push(rect);
        }
      }
      var exactData = data.filter(function (entry) { return entry.exact; });
      var buildingLayers = [];
      groundDuration = now() - frameStart;
      var heatStarted = now();
      if (typeof style !== 'function') {
        for (b = 0; b < tiltBands.length; b++) {
          var heat = tiltBands[b].heat;
          if (heat.width !== canvas.width) heat.width = canvas.width;
          if (heat.height !== canvas.height) heat.height = canvas.height;
          setTiltStyle(heat, canvas.style.cssText);
          var heatContext = heat.getContext('2d');
          heatContext.setTransform(1, 0, 0, 1, 0, 0);
          heatContext.clearRect(0, 0, heat.width, heat.height);
          drawHeatmap(heatContext, tiltBands[b].layer, exactData, metrics);
        }
        for (var h = 0; h < style.length; h++) {
          if (style[h].type === 'heatmap' && !tiltBands.some(function (band) { return band.layer === style[h]; }) && layerVisible(style[h], zoomOf(style[h], metrics))) drawHeatmap(context, style[h], exactData, metrics);
        }
        for (var s = 0; s < style.length; s++) {
          if (style[s].type === 'fill-extrusion' && layerVisible(style[s], zoomOf(style[s], metrics))) buildingLayers.push(style[s]);
        }
      }
      heatDuration = now() - heatStarted;
      if (!buildingLayers.length || !drawExtrusionsGL(buildingLayers, exactData, metrics)) {
        hideGL();
        for (var b = 0; b < buildingLayers.length; b++) drawExtrusions3D(context, buildingLayers[b], exactData, metrics);
      }
      var labels = [];
      var labelStarted = now();
      collectLabels(data, metrics, labels);
      projectLabels(labels, metrics);
      var symbols = drawLabels(context, labels, width, height, resolveImage);
      labelDuration = now() - labelStarted;
      rendered = { metrics: metrics, levels: [data.map(function (item) { return item.plan; })], symbols: symbols };
    }

    // Buildings of the tilted view go to WebGL when it is available: each
    // data tile's prisms become one cached mesh, drawn with a depth buffer
    // through the same camera as the CSS ground. Per frame only matrices
    // change. Without WebGL, drawExtrusions3D() paints them with Canvas 2D.
    var glCanvas = null;
    var glState = null;
    var glFailed = options.webgl === false;
    var meshes = new Map();
    var meshBudgetUntil = 0;
    var glMatrix = new Float32Array(16);

    function extrusionGL() {
      if (glFailed) return null;
      if (glState) return glState;
      try {
        glCanvas = root.document.createElement('canvas');
        var gl = glCanvas.getContext && (glCanvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, depth: true }) ||
          glCanvas.getContext('experimental-webgl'));
        var program = gl && typeof gl.createShader === 'function' ? extrusionProgram(gl) : null;
        if (!program) throw new Error('no WebGL');
        glState = { gl: gl, program: program, lost: false };
        glCanvas.setAttribute('aria-hidden', 'true');
        glCanvas.addEventListener('webglcontextlost', function (event) {
          event.preventDefault();
          if (glState) glState.lost = true;
          meshes.clear();
        });
        glCanvas.addEventListener('webglcontextrestored', function () {
          var restored = extrusionProgram(gl);
          if (restored && glState) { glState.program = restored; glState.lost = false; }
          schedule();
        });
        if (container.insertBefore) container.insertBefore(glCanvas, canvas);
        else container.appendChild(glCanvas);
      } catch (error) {
        glFailed = true;
        glCanvas = null;
        glState = null;
      }
      return glState;
    }

    function hideGL() {
      if (glCanvas) glCanvas.style.display = 'none';
    }

    function releaseMeshes(keep) {
      meshes.forEach(function (mesh, key) {
        if (keep && keep[key]) return;
        if (glState && !glState.lost) glState.gl.deleteBuffer(mesh.buffer);
        meshes.delete(key);
      });
    }

    // Interleaved vertices of 24 bytes: position (3 x float32), wall normal
    // (2 x int8), padding, colour with luminance in alpha (4 x uint8),
    // gradient shade and roof flag (2 x uint8), padding.
    function buildMesh(entry, layer, metrics) {
      var groups = bucketFor(entry, layer);
      var floats = [];
      var vertices = 0;
      var parts = [];
      for (var g = 0; g < groups.length; g++) {
        var instruction = groupInstruction(groups[g], layer, zoomOf(layer, metrics));
        if (!(instruction.opacity > 0) || !groups[g].features.length) continue;
        var rgb = parseColor(instruction.color) || [0, 0, 0, 1];
        var roofRgb = parseColor(instruction.roofColor || instruction.color) || rgb;
        var height = instruction.height;
        var base = Math.min(height, instruction.base);
        var gradient = instruction.verticalGradient === false ? 0 : Math.sqrt(height / 150);
        var bottom = gradient ? clamp(base * gradient, 0.84, 1) : 1;
        var top = gradient ? clamp((1 + base) * gradient, 0.84, 1) : 1;
        for (var f = 0; f < groups[g].features.length; f++) {
          var prism = extrusionPrism(groups[g].features[f]);
          if (!prism.rings.length) continue;
          var roof = triangulate(prism.rings, []);
          var walls = prism.walls;
          parts.push({ roof: roof, walls: walls, rgb: rgb, roofRgb: roofRgb, height: height, base: base, bottom: bottom, top: top });
          vertices += roof.length / 2 + (height > base ? walls.length : 0);
        }
      }
      if (!vertices) return { buffer: null, count: 0 };
      var bytes = new ArrayBuffer(vertices * 24);
      var f32 = new Float32Array(bytes);
      var i8 = new Int8Array(bytes);
      var u8 = new Uint8Array(bytes);
      var v = 0;
      function vertex(x, y, z, nx, ny, color, shade, isRoof) {
        var o = v * 24;
        f32[o / 4] = x;
        f32[o / 4 + 1] = y;
        f32[o / 4 + 2] = z;
        i8[o + 12] = Math.round(nx * 127);
        i8[o + 13] = Math.round(ny * 127);
        u8[o + 16] = color[0];
        u8[o + 17] = color[1];
        u8[o + 18] = color[2];
        u8[o + 19] = Math.round((color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722));
        u8[o + 20] = Math.round(shade * 255);
        u8[o + 21] = isRoof ? 255 : 0;
        v++;
      }
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p];
        for (var r = 0; r < part.roof.length; r += 2) vertex(part.roof[r], part.roof[r + 1], part.height, 0, 0, part.roofRgb, 1, true);
        if (!(part.height > part.base)) continue;
        for (var w = 0; w < part.walls.length; w += 6) {
          var x1 = part.walls[w], y1 = part.walls[w + 1], x2 = part.walls[w + 2], y2 = part.walls[w + 3];
          var nx = part.walls[w + 4], ny = part.walls[w + 5];
          vertex(x1, y1, part.base, nx, ny, part.rgb, part.bottom, false);
          vertex(x2, y2, part.base, nx, ny, part.rgb, part.bottom, false);
          vertex(x2, y2, part.height, nx, ny, part.rgb, part.top, false);
          vertex(x1, y1, part.base, nx, ny, part.rgb, part.bottom, false);
          vertex(x2, y2, part.height, nx, ny, part.rgb, part.top, false);
          vertex(x1, y1, part.height, nx, ny, part.rgb, part.top, false);
        }
      }
      var gl = glState.gl;
      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
      return { buffer: buffer, count: v };
    }

    // Returns false when WebGL is unavailable (the caller then paints with
    // Canvas 2D).
    function drawExtrusionsGL(layers, data, metrics) {
      var state = extrusionGL();
      if (!state || state.lost) return false;
      var gl = state.gl;
      var program = state.program;
      var pixelWidth = Math.round(width * dpr);
      var pixelHeight = Math.round(height * dpr);
      if (glCanvas.width !== pixelWidth) glCanvas.width = pixelWidth;
      if (glCanvas.height !== pixelHeight) glCanvas.height = pixelHeight;
      var opacity = 1;
      var camera = metrics.camera;
      var perMeter = 1 / Math.max(1e-9, metrics.metersPerPixel);
      gl.viewport(0, 0, pixelWidth, pixelHeight);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.BLEND);
      gl.useProgram(program.program);
      var viewX = metrics.sine;
      var viewY = metrics.cosine;
      gl.uniform2f(program.light, -viewY * LIGHT_X - viewX * LIGHT_Y, viewX * LIGHT_X - viewY * LIGHT_Y);
      gl.enableVertexAttribArray(program.pos);
      gl.enableVertexAttribArray(program.normal);
      gl.enableVertexAttribArray(program.color);
      gl.enableVertexAttribArray(program.shade);
      var keep = Object.create(null);
      var drawn = 0;
      var building = now();
      var pending = false;
      for (var l = 0; l < layers.length; l++) {
        var layer = layers[l];
        var zoom = zoomOf(layer, metrics);
        for (var d = 0; d < data.length; d++) {
          var groups = bucketFor(data[d].entry, layer);
          if (!groups.length) continue;
          var key = data[d].entry.key + '\u0000' + layer.uid;
          var signature = layer.version + '|' + styleVersion + '|' + groups.serial + '|' + (layer.zoomDependent ? Math.round(zoom * 20) : 0);
          var mesh = meshes.get(key);
          if (!mesh || mesh.signature !== signature) {
            // Building meshes is bounded per frame; an older mesh of the
            // same tile keeps showing meanwhile.
            if (now() - building > 8 && mesh) pending = true;
            else if (now() - building > 16) { pending = true; continue; }
            else {
              if (mesh && mesh.buffer) gl.deleteBuffer(mesh.buffer);
              mesh = buildMesh(data[d].entry, layer, metrics);
              mesh.signature = signature;
              meshes.set(key, mesh);
            }
          }
          keep[key] = true;
          if (!mesh.buffer || !mesh.count) continue;
          for (var g = 0; g < groups.length; g++) {
            var instruction = groupInstruction(groups[g], layer, zoom);
            if (instruction.opacity > 0) { opacity = instruction.opacity; break; }
          }
          var origin = data[d].origin;
          extrusionMatrix(camera, origin[0] - width / 2, origin[1] - height / 2, origin[2] / groups[0].layer.extent, perMeter, glMatrix);
          gl.uniformMatrix4fv(program.matrix, false, glMatrix);
          gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
          gl.vertexAttribPointer(program.pos, 3, gl.FLOAT, false, 24, 0);
          gl.vertexAttribPointer(program.normal, 2, gl.BYTE, true, 24, 12);
          gl.vertexAttribPointer(program.color, 4, gl.UNSIGNED_BYTE, true, 24, 16);
          gl.vertexAttribPointer(program.shade, 2, gl.UNSIGNED_BYTE, true, 24, 20);
          gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
          drawn++;
        }
      }
      // Meshes of tiles that are gone are freed; a few spare ones are kept
      // only while still in the decoded cache.
      meshes.forEach(function (mesh, key) {
        if (keep[key]) return;
        if (!cache[key.split('\u0000')[0]] || meshes.size > 160) {
          if (mesh.buffer) gl.deleteBuffer(mesh.buffer);
          meshes.delete(key);
        }
      });
      glCanvas.style.cssText = 'position:absolute;left:0;top:0;width:' + width + 'px;height:' + height + 'px;pointer-events:none;z-index:' +
        clamp(Math.floor(finite(options.zIndex, 1)), -100, 100) + ';opacity:' + opacity + (drawn ? '' : ';display:none');
      if (pending) schedule();
      return true;
    }

    // Heatmap layers: kernel density at half resolution, accumulated
    // additively in the alpha channel, then coloured by heatmap-color. Each
    // point counts in the tile that owns it, never in a neighbour's buffer.
    var heatFrames = new Map();

    function paintHeatmap(ctx, heatCanvas, opacity) {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = opacity;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(heatCanvas, 0, 0, heatCanvas.width, heatCanvas.height, 0, 0, width, height);
      ctx.restore();
    }

    function drawHeatmap(ctx, layer, items, metrics) {
      var zoom = zoomOf(layer, metrics);
      var base = layerInstruction(layer, zoom, null);
      if (!(base.opacity > 0)) return;
      var quality = 0.5;
      var heatWidth = Math.max(1, Math.ceil(width * quality));
      var heatHeight = Math.max(1, Math.ceil(height * quality));
      // DEM loading can request many identical frames. Bucket serials
      // change with source data, layer paints/filters and feature state;
      // the actual item origins also distinguish wrapped/exact tile sets.
      var dependencies = [styleVersion, layer.version, zoom, width, height, dpr,
        metrics.centerX, metrics.centerY, metrics.pixelsPerWorld, metrics.bearing, metrics.pitch,
        !!metrics.camera, metrics.camera && metrics.camera.distance, metrics.camera && metrics.camera.horizonRow];
      var batches = [];
      for (var t = 0; t < items.length; t++) {
        var groups = bucketFor(items[t].entry, layer);
        if (!groups.length) continue;
        var origin = items[t].origin;
        dependencies.push(items[t].entry.key, items[t].entry.serial, groups.serial, origin[0], origin[1], origin[2]);
        batches.push({ origin: origin, groups: groups });
      }
      var key = dependencies.join('|');
      var cached = heatFrames.get(layer.uid);
      if (cached && cached.key === key) {
        heatFrames.delete(layer.uid);
        heatFrames.set(layer.uid, cached);
        if (cached.drawn) paintHeatmap(ctx, cached.canvas, base.opacity);
        return;
      }
      var heatCanvas = cached ? cached.canvas : root.document.createElement('canvas');
      if (heatCanvas.width !== heatWidth) heatCanvas.width = heatWidth;
      if (heatCanvas.height !== heatHeight) heatCanvas.height = heatHeight;
      // Every density frame is read back for colour mapping. Keep it on the
      // CPU, including its kernel sprites, to avoid GPU readback stalls.
      var density = heatCanvas.getContext('2d', { willReadFrequently: true });
      if (!density || typeof density.getImageData !== 'function') return;
      density.setTransform(1, 0, 0, 1, 0, 0);
      density.globalCompositeOperation = 'source-over';
      density.clearRect(0, 0, heatWidth, heatHeight);
      density.globalCompositeOperation = 'lighter';
      var horizon = metrics.camera ? metrics.camera.horizonRow : -Infinity;
      var drawn = 0;
      var x0 = heatWidth, y0 = heatHeight, x1 = 0, y1 = 0;
      for (t = 0; t < batches.length; t++) {
        origin = batches[t].origin;
        groups = batches[t].groups;
        for (var g = 0; g < groups.length; g++) {
          var instruction = groupInstruction(groups[g], layer, zoom);
          var strength = instruction.weight * instruction.intensity;
          if (!(strength > 0) || !(instruction.radius > 0)) continue;
          var sprite = null;
          var reach = Math.max(1, Math.round(instruction.radius * quality));
          var extent = groups[g].layer.extent;
          var scale = origin[2] / extent;
          for (var f = 0; f < groups[g].features.length; f++) {
            var feature = groups[g].features[f];
            var coords = feature._layer.coords;
            var parts = feature._layer.parts;
            for (var i = parts[feature._partStart]; i < parts[feature._partEnd]; i++) {
              var x = coords[2 * i];
              var y = coords[2 * i + 1];
              if (x < 0 || y < 0 || x >= extent || y >= extent) continue;
              var point = screenPoint(origin[0] + x * scale, origin[1] + y * scale, metrics);
              if (point[1] < horizon) continue;
              var sx = point[0] * quality;
              var sy = point[1] * quality;
              if (sx < -reach || sy < -reach || sx > heatWidth + reach || sy > heatHeight + reach) continue;
              if (!sprite) sprite = kernelSprite(instruction.radius * quality, strength);
              density.drawImage(sprite, sx - reach - 0.5, sy - reach - 0.5);
              // Round the union once, rather than every point's rectangle.
              if (sx - reach < x0) x0 = sx - reach;
              if (sy - reach < y0) y0 = sy - reach;
              if (sx + reach > x1) x1 = sx + reach;
              if (sy + reach > y1) y1 = sy + reach;
              drawn++;
            }
          }
        }
      }
      density.globalCompositeOperation = 'source-over';
      heatFrames.delete(layer.uid);
      heatFrames.set(layer.uid, { key: key, canvas: heatCanvas, drawn: drawn });
      if (heatFrames.size > 8) heatFrames.delete(heatFrames.keys().next().value);
      if (!drawn) return;
      var ramp = heatmapRamp(layer, zoom);
      // Sparse overlays need only a small readback and colour pass. A ramp
      // with visible zero density deliberately colours the whole viewport.
      if (ramp[3]) { x0 = y0 = 0; x1 = heatWidth; y1 = heatHeight; }
      else {
        // Include fractional sprite edges and their filtered pixels.
        x0 = Math.max(0, Math.floor(x0 - 1)); y0 = Math.max(0, Math.floor(y0 - 1));
        x1 = Math.min(heatWidth, Math.ceil(x1 + 1)); y1 = Math.min(heatHeight, Math.ceil(y1 + 1));
      }
      var image = density.getImageData(x0, y0, x1 - x0, y1 - y0);
      var data = image.data;
      // Copy complete RGBA pixels. Both views use native byte order, while
      // density still comes from the alpha byte on either endianness.
      var colors = new Uint32Array(ramp.buffer);
      var pixels = new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
      for (var p = 0; p < pixels.length; p++) pixels[p] = colors[data[4 * p + 3]];
      density.putImageData(image, x0, y0);
      paintHeatmap(ctx, heatCanvas, base.opacity);
    }

    // fill-extrusion under the perspective camera: prisms are projected
    // vertex by vertex and painted back to front, walls facing the camera
    // before their roof, with the same light and shading as the flat pass.
    function drawExtrusions3D(ctx, layer, data, metrics) {
      var camera = metrics.camera;
      var halfWidth = width / 2;
      var halfHeight = height / 2;
      var perMeter = 1 / Math.max(1e-9, metrics.metersPerPixel);
      // The camera's ground position in raw offsets (not rotated).
      var back = camera.distance * camera.sinPitch;
      var eyeX = back * camera.sinBearing;
      var eyeY = back * camera.cosBearing;
      var viewX = metrics.sine;
      var viewY = metrics.cosine;
      var lightX = -viewY * LIGHT_X - viewX * LIGHT_Y;
      var lightY = viewX * LIGHT_X - viewY * LIGHT_Y;
      var horizon = camera.horizonRow;
      var pieces = [];
      for (var d = 0; d < data.length; d++) {
        var groups = bucketFor(data[d].entry, layer);
        var origin = data[d].origin;
        for (var g = 0; g < groups.length; g++) {
          var instruction = groupInstruction(groups[g], layer, zoomOf(layer, metrics));
          if (!(instruction.opacity > 0)) continue;
          var scale = origin[2] / groups[g].layer.extent;
          for (var f = 0; f < groups[g].features.length; f++) {
            var prism = extrusionPrism(groups[g].features[f]);
            if (!prism.rings.length) continue;
            var cx = origin[0] + prism.x * scale - halfWidth;
            var cy = origin[1] + prism.y * scale - halfHeight;
            var centre = camera.project(cx, cy, 0);
            var reach = Math.max(prism.box[2] - prism.box[0], prism.box[3] - prism.box[1]) * scale * centre[2];
            if (centre[1] < horizon || centre[0] < -reach - 64 || centre[0] > width + reach + 64 || centre[1] > height + reach + 256) continue;
            pieces.push({ prism: prism, ox: origin[0] - halfWidth, oy: origin[1] - halfHeight, scale: scale, instruction: instruction,
              depth: (cx - eyeX) * (cx - eyeX) + (cy - eyeY) * (cy - eyeY) });
          }
        }
      }
      if (!pieces.length) return;
      pieces.sort(function (a, b) { return b.depth - a.depth; });
      var opacity = pieces[0].instruction.opacity;
      var target = ctx;
      if (opacity < 1 && ctx.canvas && typeof ctx.getTransform === 'function') {
        extrusionCanvas = extrusionCanvas || root.document.createElement('canvas');
        if (extrusionCanvas.width !== ctx.canvas.width || extrusionCanvas.height !== ctx.canvas.height) {
          extrusionCanvas.width = ctx.canvas.width;
          extrusionCanvas.height = ctx.canvas.height;
        }
        target = extrusionCanvas.getContext('2d');
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.clearRect(0, 0, extrusionCanvas.width, extrusionCanvas.height);
        target.setTransform(ctx.getTransform());
      }
      target.globalAlpha = target === ctx ? opacity : 1;
      var visible = [];
      for (var p = 0; p < pieces.length; p++) {
        var piece = pieces[p];
        instruction = piece.instruction;
        prism = piece.prism;
        scale = piece.scale;
        var top = instruction.height * perMeter;
        var base = Math.min(instruction.height, instruction.base) * perMeter;
        var walls = prism.walls;
        if (top > base) {
          var gradient = instruction.verticalGradient === false ? 0 : Math.sqrt(instruction.height / 150);
          var bottomShade = gradient ? clamp(instruction.base * gradient, 0.84, 1) : 1;
          var topShade = gradient ? clamp((1 + instruction.base) * gradient, 0.84, 1) : 1;
          visible.length = 0;
          for (var w = 0; w < walls.length; w += 6) {
            var mx = piece.ox + (walls[w] + walls[w + 2]) / 2 * scale;
            var my = piece.oy + (walls[w + 1] + walls[w + 3]) / 2 * scale;
            var facing = walls[w + 4] * (eyeX - mx) + walls[w + 5] * (eyeY - my);
            if (facing > 0) visible.push({ index: w, depth: (mx - eyeX) * (mx - eyeX) + (my - eyeY) * (my - eyeY) });
          }
          visible.sort(function (a, b) { return b.depth - a.depth; });
          for (var v = 0; v < visible.length; v++) {
            w = visible[v].index;
            var light = walls[w + 4] * lightX + walls[w + 5] * lightY;
            var x1 = piece.ox + walls[w] * scale;
            var y1 = piece.oy + walls[w + 1] * scale;
            var x2 = piece.ox + walls[w + 2] * scale;
            var y2 = piece.oy + walls[w + 3] * scale;
            var a = camera.project(x1, y1, base);
            var b = camera.project(x2, y2, base);
            var c2 = camera.project(x2, y2, top);
            var d2 = camera.project(x1, y1, top);
            if (bottomShade === topShade) target.fillStyle = shadeOf(instruction, light, bottomShade);
            else {
              var fill = target.createLinearGradient(a[0], a[1], d2[0], d2[1]);
              fill.addColorStop(0, shadeOf(instruction, light, bottomShade));
              fill.addColorStop(1, shadeOf(instruction, light, topShade));
              target.fillStyle = fill;
            }
            target.beginPath();
            target.moveTo(a[0], a[1]);
            target.lineTo(b[0], b[1]);
            target.lineTo(c2[0], c2[1]);
            target.lineTo(d2[0], d2[1]);
            target.closePath();
            target.fill();
          }
        }
        target.beginPath();
        for (var r = 0; r < prism.rings.length; r++) {
          var ring = prism.rings[r];
          for (var i = 0; i < ring.length; i += 2) {
            var point = camera.project(piece.ox + ring[i] * scale, piece.oy + ring[i + 1] * scale, top);
            if (i) target.lineTo(point[0], point[1]);
            else target.moveTo(point[0], point[1]);
          }
          target.closePath();
        }
        target.fillStyle = shadeOf(instruction, LIGHT_Z, 1, true);
        target.fill('nonzero');
      }
      if (target !== ctx) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = opacity;
        ctx.drawImage(extrusionCanvas, 0, 0);
        ctx.restore();
      }
    }

    function resizeCanvas() {
      width = Math.max(0, container.clientWidth || 0);
      height = Math.max(0, container.clientHeight || 0);
      dpr = pixelRatio();
      var pixelWidth = Math.round(width * dpr);
      var pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      // Avoid a style write (and possible invalidation) on every frame.
      if (canvas.style.width !== width + 'px') canvas.style.width = width + 'px';
      if (canvas.style.height !== height + 'px') canvas.style.height = height + 'px';
    }

    // Render state (buckets and Path2D) is kept for the tiles of the current
    // frame only; decoded tile data stays in the byte-bounded LRU cache.
    function releaseBuckets() {
      for (var key in cache) {
        if (needed[key]) continue;
        // Synthetic GeoJSON carriers cost nothing to recreate. They have no
        // network payload, so retaining them defeats a byte-only LRU.
        if (!source && cache[key].sourceId === primarySourceID) removeCache(key);
        else if (cache[key].buckets) {
          cache[key].buckets = null;
          cache[key].virtual = null;
          cache[key].style = -1;
        }
      }
    }

    function draw() {
      frame = 0;
      if (destroyed) return;
      frameStart = now();
      renderFrames++;
      shadeSpent = 0;
      groundDuration = heatDuration = labelDuration = maxCellDuration = 0;
      extrusionBudget = 4;
      pathBuilds = 0;
      pathStale = false;
      resizeCanvas();
      if (!width || !height) return;
      var metrics = mapMetrics();
      if (metrics.camera) {
        drawTilted(metrics);
        finishDraw();
        return;
      }
      if (tiltHost) hideTilt();
      if (glCanvas) {
        hideGL();
        releaseMeshes(null);
      }
      // Requesting a source above its declared minzoom at a lower camera zoom
      // can mean millions of tiles. There is no useful vector fallback in
      // that direction, so stay empty (or render cached tiles) until the
      // camera reaches the source range. Overzooming above maxZoom is safe.
      var currentZoom = currentTileZoom(metrics);
      needed = Object.create(null);
      var requests = currentZoom == null ? [] : visibleTiles(currentZoom, tileBuffer, metrics);
      for (var i = 0; i < requests.length; i++) requestTile(requests[i], metrics);
      for (var vectorID in extraVectors) {
        var vector = extraVectors[vectorID];
        if (!vector.tiles || !sourceHasVisibleLayer(vectorID, metrics)) continue;
        var vectorZoom = sourceTileZoom(vector, metrics);
        if (vectorZoom == null) continue;
        var vectorRequests = visibleTiles(vectorZoom, tileBuffer, metrics);
        for (i = 0; i < vectorRequests.length; i++) requestTile(vectorRequests[i], metrics, false, null, vectorID);
      }
      drain();
      render(metrics, currentZoom);
      finishDraw();
      // Paths reused past their detail level are finished in later frames.
      if (pathStale) schedule();
    }

    function finishDraw() {
      releaseBuckets();
      trimCache(needed);
      renderDuration = now() - frameStart;
      if (quality) quality.frame(renderDuration, dpr);
    }

    function schedule() {
      if (!frame && !destroyed) frame = requestFrame.call(root, draw);
    }

    function clearRequests() {
      clearPrismWork();
      extrusionCaches.clear();
      sourceVersion++;
      rendered = null;
      var key;
      for (key in inFlight) if (inFlight[key].controller) inFlight[key].controller.abort();
      active = 0;
      if (retryTimer) root.clearTimeout(retryTimer);
      retryTimer = 0;
      retryAt = 0;
      if (preloadTimer) root.clearTimeout(preloadTimer);
      preloadTimer = 0;
      preloadWanted = Object.create(null);
      queue = [];
      queued = Object.create(null);
      inFlight = Object.create(null);
      errors.clear();
    }

    function clearPreloadWork() {
      clearPrismWork();
      if (preloadTimer) root.clearTimeout(preloadTimer);
      preloadTimer = 0;
      clearQueuedPreloads();
    }

    function setPreload(next) {
      if (destroyed) return api;
      clearPreloadWork();
      preloadConfig = normalizePreload(next);
      if (preloadConfig) {
        schedule();
        scheduleConfiguredPreload();
      }
      emit('preloadchange', { preload: clonePreloadConfig(preloadConfig) });
      return api;
    }

    function preload(next) {
      if (destroyed) return api;
      if (arguments.length) return setPreload(next);
      if (!preloadConfig) return api;
      // Keep visible work in front even for an explicit zero-delay call.
      schedule();
      schedulePreload(preloadConfig);
      return api;
    }

    function getPreload() {
      return clonePreloadConfig(preloadConfig);
    }

    function getNavigation() {
      currentNavigation();
      return navigationSet ? cloneNavigation(navigation) : null;
    }

    function setNavigation(next) {
      if (destroyed) return api;
      var clearsNavigation = next == null;
      navigation = clearsNavigation ? defaultNavigation() : normalizeNavigation(next, navigation);
      navigationSet = !clearsNavigation;
      var delegatesToMap = typeof map.setNavigation === 'function';
      if (delegatesToMap) {
        map.setNavigation(clearsNavigation ? null : cloneNavigation(navigation));
        var mapState = readMapNavigation();
        if (mapState) {
          navigation = normalizeNavigation(mapState, navigation);
          navigationSet = true;
        } else navigationSet = false;
      } else if (navigation.follow && navigation.position && typeof map.setCenter === 'function') {
        map.setCenter(navigation.position);
      }
      if (!delegatesToMap) emit('navigationchange', { navigation: navigationSet ? cloneNavigation(navigation) : null });
      schedule();
      scheduleConfiguredPreload();
      return api;
    }

    function onMapChange(event) {
      if (event && event.type === 'zoom') zooming = true;
      if (quality && event && event.type === 'move') quality.move();
      schedule();
      scheduleConfiguredPreload();
    }

    function onZoomEnd() {
      zooming = false;
      schedule();
    }

    function onMapNavigation(event) {
      var state = navigationFromEvent(event);
      if (state === null) {
        navigation = defaultNavigation();
        navigationSet = false;
      } else if (state) {
        navigation = normalizeNavigation(state, navigation);
        navigationSet = true;
      }
      emit('navigationchange', { navigation: navigationSet ? cloneNavigation(navigation) : null });
      schedule();
      scheduleConfiguredPreload();
    }

    function setTiles(nextSource, nextOptions) {
      if (destroyed) return api;
      if (nextSource !== false && (!nextSource || (typeof nextSource !== 'string' && typeof nextSource !== 'function'))) {
        throw new Error('microMap.vector: tiles must be an MVT URL template or function (or false)');
      }
      nextSource = nextSource || null;
      nextOptions = nextOptions || {};
      if (nextOptions.subdomains != null && (typeof nextOptions.subdomains !== 'string' || !nextOptions.subdomains)) {
        throw new Error('microMap.vector: subdomains must be a non-empty string');
      }
      clearRequests();
      source = nextSource;
      sourceTms = nextOptions.scheme === 'tms';
      if (styleDocument && style.report && styleDocument.sources && own(styleDocument.sources, style.report.source) && typeof nextSource === 'string') {
        styleDocument.sources[style.report.source].tiles = [nextSource];
        if (sourceTms || styleDocument.sources[style.report.source].scheme != null) styleDocument.sources[style.report.source].scheme = sourceTms ? 'tms' : 'xyz';
      }
      if (nextOptions.subdomains != null) subdomains = nextOptions.subdomains;
      if (nextOptions.minZoom != null) minZoom = clamp(Math.ceil(finite(nextOptions.minZoom, 0)), 0, 30);
      if (nextOptions.maxZoom != null) maxZoom = clamp(Math.floor(finite(nextOptions.maxZoom, 22)), minZoom, 30);
      removeSourceTiles(primarySourceID);
      rendered = null;
      tileJSON = nextOptions.tileJSON || null;
      emit('tileschange', { tiles: source });
      schedule();
      scheduleConfiguredPreload();
      return api;
    }

    function setStyle(nextStyle, nextOptions) {
      if (destroyed) return api;
      var settings = {};
      for (var key in options) settings[key] = options[key];
      if (nextOptions) for (key in nextOptions) settings[key] = nextOptions[key];
      var normalized = normalizeStyle(nextStyle, settings);
      if (mvtClusterSettings && typeof normalized === 'function') throw new Error('microMap.vector: clusterMVT requires a declarative style');
      clearRequests();
      for (var vectorID in extraVectors) if (extraVectors[vectorID].retryTimer) root.clearTimeout(extraVectors[vectorID].retryTimer);
      tiles.clear();
      extraVectors = Object.create(null);
      style = normalized;
      heatFrames.clear();
      styleDocument = nextStyle && nextStyle.version === 8 ? cloneStyleValue(nextStyle, 0) : null;
      primarySourceID = typeof style !== 'function' && style.report ? style.report.source : null;
      if (styleDocument) sourceTms = (nextOptions && nextOptions.scheme != null ? nextOptions.scheme :
        styleDocument.sources && styleDocument.sources[primarySourceID] && styleDocument.sources[primarySourceID].scheme) === 'tms';
      styleVersion++;
      clearSourceWork();
      registerStyleSources();
      registerRasterSources();
      registerStyleVectors();
      if (typeof style !== 'function' && style.sprite) loadSprites(style.sprite);
      rendered = null;
      emit('stylechange', { style: style });
      schedule();
      return api;
    }

    function layerIndex(id) {
      if (typeof style !== 'function') for (var i = 0; i < style.length; i++) if (style[i].id === id) return i;
      return -1;
    }

    // MapLibre-shaped layer access for declarative styles. getLayer returns
    // a copy; changes recompile just that layer and rebuild its buckets.
    function getLayer(id) {
      var index = layerIndex(id);
      return index < 0 ? undefined : cloneStyleValue(style[index].raw, 0);
    }

    function updateLayer(id, change) {
      if (destroyed) return api;
      var index = layerIndex(id);
      if (index < 0) throw styleError('unknown style layer ' + String(id));
      var current = style[index];
      var raw = cloneStyleValue(current.raw, 0);
      var visibilityOnly = change(raw);
      if (sameStyleValue(current.raw, raw)) return api;
      var next = compileLayer(raw, current.index, current.v8, options.strict !== false, style.report);
      next.uid = current.uid;
      next.geojson = current.geojson;
      next.raster = current.raster;
      // A visibility switch keeps the layer's buckets and cached paths.
      next.version = visibilityOnly ? current.version : current.version + 1;
      style[index] = next;
      if (current.type !== 'heatmap' && current.type !== 'symbol' && current.type !== 'fill-extrusion') tiltStyleVersion++;
      rendered = null;
      schedule();
      return api;
    }

    function renumber() {
      tiltStyleVersion++;
      for (var i = 0; i < style.length; i++) {
        style[i].index = i;
        if (style[i].v8) style[i].priority = i;
      }
      style.symbolOrder = null;
      rendered = null;
      schedule();
    }

    function declarative(name) {
      if (typeof style === 'function') throw styleError(name + ' needs a declarative style');
    }

    function registerVectorSource(id, specification) {
      var next = cloneStyleValue(specification, 0);
      if (next.tiles != null && (!Array.isArray(next.tiles) || !next.tiles.length)) throw styleError('vector source ' + id + ' needs a non-empty tiles array');
      var tiles = Array.isArray(next.tiles) && next.tiles.length ? next.tiles[0] : null;
      if (!tiles && (typeof next.url !== 'string' || !next.url)) throw styleError('vector source ' + id + ' needs tiles or a TileJSON url');
      if (tiles && (typeof tiles !== 'string' || tiles.indexOf('{z}') < 0 || tiles.indexOf('{x}') < 0 || (tiles.indexOf('{y}') < 0 && tiles.indexOf('{-y}') < 0))) {
        throw styleError('vector source ' + id + ' needs an XYZ tile template');
      }
      if (own(extraVectors, id)) {
        cancelSourceRequests(id);
        removeSourceTiles(id);
      }
      var descriptor = {
        specification: next,
        tiles: tiles,
        tms: next.scheme === 'tms',
        minZoom: clamp(Math.ceil(finite(next.minzoom, 0)), 0, 30),
        maxZoom: clamp(Math.floor(finite(next.maxzoom, 22)), 0, 30),
        retryTimer: 0
      };
      descriptor.maxZoom = Math.max(descriptor.minZoom, descriptor.maxZoom);
      extraVectors[id] = descriptor;
      if (style.report) delete style.report.attributions[id];
      if (style.report && typeof next.attribution === 'string' && next.attribution) style.report.attributions[id] = next.attribution;
      if (tiles) { schedule(); return; }
      function loadMetadata() {
        if (destroyed || extraVectors[id] !== descriptor) return;
        var response;
        var request = transformed(next.url, 'Source');
        try { response = fetcher(request.url, requestOptionsFor(null, request)); }
        catch (error) { response = Promise.reject(error); }
        Promise.resolve(response).then(function (result) {
          if (!result || result.ok === false) {
            var error = styleError('TileJSON request failed' + (result && result.status ? ' (' + result.status + ')' : ''));
            error.status = result && +result.status;
            throw error;
          }
          return result.json();
        }).then(function (tilejson) {
          var template = vectorTileJSONTemplate(tilejson, next.url);
          if (destroyed || extraVectors[id] !== descriptor) return;
          descriptor.tiles = template;
          if (next.scheme == null) descriptor.tms = tilejson.scheme === 'tms';
          if (next.minzoom == null && tilejson.minzoom != null) descriptor.minZoom = clamp(Math.ceil(finite(tilejson.minzoom, 0)), 0, 30);
          if (next.maxzoom == null && tilejson.maxzoom != null) descriptor.maxZoom = clamp(Math.floor(finite(tilejson.maxzoom, 22)), descriptor.minZoom, 30);
          if (!next.attribution && typeof tilejson.attribution === 'string' && tilejson.attribution && style.report) style.report.attributions[id] = tilejson.attribution;
          emit('sourcedata', { source: id, tileJSON: tilejson });
          schedule();
        }).catch(function (error) {
          if (destroyed || extraVectors[id] !== descriptor) return;
          emit('sourceerror', { source: id, error: error });
          if (error && error.code === 'OFFLINE_MISS') return -1;
      var status = error && +error.status;
          if ((error && (error.permanent || error.name === 'SyntaxError')) ||
              (status >= 400 && status < 500 && status !== 408 && status !== 429)) return;
          descriptor.retryTimer = root.setTimeout(function () {
            descriptor.retryTimer = 0;
            loadMetadata();
          }, retryDelay);
        });
      }
      loadMetadata();
    }

    // Further vector sources of a MapLibre style, beside the base source.
    function registerStyleVectors() {
      if (typeof style === 'function' || !style.vectors) return;
      for (var id in style.vectors) {
        if (own(extraVectors, id)) continue;
        try {
          registerVectorSource(id, style.vectors[id]);
        } catch (error) {
          emit('sourceerror', { source: id, error: error });
        }
      }
    }

    // MapLibre-shaped sources share this ordered
    // style canvas with the base vector source.
    function addSource(id, specification) {
      if (destroyed) return api;
      declarative('addSource');
      if (typeof id !== 'string' || !id) throw styleError('a source needs a non-empty id');
      if (own(geojsonSources, id) || own(rasterSources, id) || own(extraVectors, id) || id === primarySourceID) throw styleError('source already exists: ' + id);
      if (!specification || (specification.type !== 'geojson' && specification.type !== 'raster' && specification.type !== 'raster-dem' && specification.type !== 'vector')) {
        throw styleError('addSource supports GeoJSON, raster, raster-dem and vector sources');
      }
      if (specification.type === 'vector') registerVectorSource(id, specification);
      else if (specification.type === 'raster' || specification.type === 'raster-dem') registerRasterSource(id, specification);
      else setSourceData(id, specification.data, specification);
      if (styleDocument) styleDocument.sources[id] = cloneStyleValue(specification, 0);
      return api;
    }

    function getSource(id) {
      if (own(extraVectors, id)) {
        var vectorSource = extraVectors[id];
        var result = cloneStyleValue(vectorSource.specification, 0);
        result.serialize = function () { return own(extraVectors, id) ? cloneStyleValue(extraVectors[id].specification, 0) : undefined; };
        result.setTiles = function (tiles) {
          if (!own(extraVectors, id) || destroyed) return result;
          if (!Array.isArray(tiles) || !tiles.length || typeof tiles[0] !== 'string') throw styleError('setTiles needs a non-empty tile array');
          var next = cloneStyleValue(extraVectors[id].specification, 0);
          next.tiles = tiles.slice();
          if (next.scheme == null && extraVectors[id].tms) next.scheme = 'tms';
          registerVectorSource(id, next);
          if (styleDocument) styleDocument.sources[id] = cloneStyleValue(next, 0);
          result.tiles = tiles.slice();
          return result;
        };
        return result;
      }
      if (typeof style !== 'function' && style.report && id === style.report.source) {
        var vector = styleDocument && styleDocument.sources && own(styleDocument.sources, id)
          ? cloneStyleValue(styleDocument.sources[id], 0) : { type: 'vector' };
        vector.type = 'vector';
        if (!Array.isArray(vector.tiles) && typeof source === 'string') vector.tiles = [source];
        vector.serialize = function () {
          var current = styleDocument && styleDocument.sources && own(styleDocument.sources, id)
            ? cloneStyleValue(styleDocument.sources[id], 0) : { type: 'vector' };
          if (typeof source === 'string') current.tiles = [source];
          return current;
        };
        vector.setTiles = function (tiles) {
          if (!Array.isArray(tiles) || !tiles.length || typeof tiles[0] !== 'string') throw styleError('setTiles needs a non-empty tile array');
          setTiles(tiles[0], { scheme: sourceTms ? 'tms' : 'xyz' });
          vector.tiles = tiles.slice();
          return vector;
        };
        return vector;
      }
      if (own(rasterSpecifications, id)) {
        var raster = cloneStyleValue(rasterSpecifications[id], 0);
        raster.serialize = function () { return own(rasterSpecifications, id) ? cloneStyleValue(rasterSpecifications[id], 0) : undefined; };
        raster.setTiles = function (tiles) {
          if (destroyed || !own(rasterSpecifications, id)) return raster;
          if (!Array.isArray(tiles) || !tiles.length || typeof tiles[0] !== 'string') throw styleError('setTiles needs a non-empty tile array');
          var next = cloneStyleValue(rasterSpecifications[id], 0);
          next.tiles = tiles.slice();
          if (next.scheme == null && rasterSources[id].tms) next.scheme = 'tms';
          registerRasterSource(id, next);
          raster.tiles = tiles.slice();
          if (styleDocument && styleDocument.sources && own(styleDocument.sources, id)) styleDocument.sources[id] = cloneStyleValue(next, 0);
          rendered = null;
          schedule();
          return raster;
        };
        return raster;
      }
      if (!own(geojsonSources, id)) return undefined;
      var source = {
        type: 'geojson',
        setData: function (data) {
          if (!destroyed && own(geojsonSources, id)) setSourceData(id, data);
          return source;
        },
        setDataAsync: function (data) {
          if (destroyed || !own(geojsonSources, id)) return Promise.resolve(false);
          return geojsonSources[id].load(data, decoder, typeof data === 'string' ? loadGeoJSON : null);
        },
        getData: function () { return own(geojsonSources, id) ? cloneStyleValue(geojsonSources[id].data, 0) : undefined; },
        // The zoom at which a cluster splits into more than one child.
        getClusterExpansionZoom: function (clusterId, callback) {
          return clusterAnswer(id, function (run) {
            var cluster = clusterById(run, clusterId);
            var zoom = cluster.zoom;
            while (cluster.children && cluster.children.length === 1 && cluster.children[0].children) { cluster = cluster.children[0]; zoom = cluster.zoom; }
            return Math.min(zoom + 1, run.maxZoom + 1);
          }, callback);
        },
        getClusterChildren: function (clusterId, callback) {
          return clusterAnswer(id, function (run) { return clusterById(run, clusterId).children.map(clusterFeature); }, callback);
        },
        getClusterLeaves: function (clusterId, limit, offset, callback) {
          return clusterAnswer(id, function (run) {
            var leaves = clusterLeaves(clusterById(run, clusterId), []);
            var start = Math.max(0, Math.floor(finite(offset, 0)));
            return leaves.slice(start, start + (limit == null ? 10 : Math.max(0, Math.floor(limit)))).map(clusterFeature);
          }, callback);
        }
      };
      return source;
    }

    function removeSource(id) {
      if (destroyed || (!own(geojsonSources, id) && !own(rasterSources, id) && !own(extraVectors, id))) return api;
      for (var i = 0; i < style.length; i++) if (style[i].geojson === id || style[i].raster === id || style[i].source === id) throw styleError('remove layers before their source: ' + id);
      if (own(extraVectors, id)) {
        cancelSourceRequests(id);
        removeSourceTiles(id);
        delete extraVectors[id];
        if (style.report) delete style.report.attributions[id];
      } else if (own(rasterSources, id)) {
        removeRasterTiles(id);
        delete rasterSources[id];
        delete rasterSpecifications[id];
        delete rasterZoom[id];
        if (style.report) delete style.report.attributions[id];
      } else {
        geojsonSources[id].cancel();
        delete geojsonSources[id];
      }
      if (styleDocument && styleDocument.sources) delete styleDocument.sources[id];
      return api;
    }

    function addLayer(specification, beforeID) {
      if (destroyed) return api;
      declarative('addLayer');
      if (!specification || typeof specification.id !== 'string' || !specification.id) throw styleError('a layer needs a non-empty id');
      if (layerIndex(specification.id) >= 0) throw styleError('layer already exists: ' + specification.id);
      var at = beforeID == null ? style.length : layerIndex(beforeID);
      if (at < 0) throw styleError('before layer does not exist: ' + beforeID);
      var raw = cloneStyleValue(specification, 0);
      var geojson = raw.source != null && own(geojsonSources, raw.source);
      var raster = raw.source != null && own(rasterSources, raw.source);
      if (raw.type !== 'background' && raw.source != null && !geojson && !raster && !own(extraVectors, raw.source) && raw.source !== style.report.source) {
        throw styleError('layer ' + raw.id + ' uses an unknown source ' + String(raw.source));
      }
      var dem = raster && !!rasterSources[raw.source].dem;
      if (raster !== rasterLayer(raw.type) || (raster && dem !== demLayer(raw.type))) {
        throw styleError('layer ' + raw.id + ' needs a matching raster source and layer type');
      }
      var layer = compileLayer(raw, at, true, options.strict !== false, style.report);
      if (geojson) layer.geojson = raw.source;
      if (raster) layer.raster = raw.source;
      style.splice(at, 0, layer);
      renumber();
      return api;
    }

    function removeLayer(id) {
      if (destroyed) return api;
      var index = layerIndex(id);
      if (index >= 0) {
        extrusionCaches.delete(style[index].uid);
        heatFrames.delete(style[index].uid);
        style.splice(index, 1);
        renumber();
      }
      return api;
    }

    function moveLayer(id, beforeID) {
      if (destroyed) return api;
      var index = layerIndex(id);
      if (index < 0) throw styleError('unknown style layer ' + String(id));
      var layer = style.splice(index, 1)[0];
      var at = beforeID == null ? style.length : layerIndex(beforeID);
      if (at < 0) {
        style.splice(index, 0, layer);
        throw styleError('before layer does not exist: ' + beforeID);
      }
      style.splice(at, 0, layer);
      renumber();
      return api;
    }

    function setProperty(kind) {
      return function (id, name, value) {
        return updateLayer(id, function (raw) {
          var group = raw[kind];
          if (value === undefined) { if (group) delete group[name]; }
          else (group || (raw[kind] = {}))[name] = cloneStyleValue(value, 0);
          return name === 'visibility';
        });
      };
    }

    function setProperties(kind) {
      return function (id, patch) {
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw styleError(kind + ' patch must be an object');
        var names = Object.keys(patch);
        if (!names.length) return api;
        return updateLayer(id, function (raw) {
          var group = raw[kind];
          var visibilityOnly = kind === 'layout';
          for (var i = 0; i < names.length; i++) {
            var name = names[i];
            if (patch[name] === undefined) {
              if (group && own(group, name)) {
                if (name !== 'visibility') visibilityOnly = false;
                delete group[name];
              }
            }
            else {
              var value = cloneStyleValue(patch[name], 0);
              if ((!group || !own(group, name) || !sameStyleValue(group[name], value)) && name !== 'visibility') visibilityOnly = false;
              if (!group) group = raw[kind] = {};
              group[name] = value;
            }
          }
          return visibilityOnly;
        });
      };
    }

    function getProperty(kind) {
      return function (id, name) {
        var layer = getLayer(id);
        return layer && layer[kind] ? layer[kind][name] : undefined;
      };
    }

    function on(type, handler) {
      if (!destroyed && typeof handler === 'function') (listeners[type] || (listeners[type] = [])).push(handler);
      return api;
    }

    function off(type, handler) {
      var list = listeners[type];
      if (!list) return api;
      if (!handler) delete listeners[type];
      else {
        var index = list.indexOf(handler);
        if (index > -1) list.splice(index, 1);
      }
      return api;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frame) cancelFrame.call(root, frame);
      frame = 0;
      clearRequests();
      for (var vectorID in extraVectors) if (extraVectors[vectorID].retryTimer) root.clearTimeout(extraVectors[vectorID].retryTimer);
      if (quality) quality.destroy();
      clearSourceWork();
      releasePool(decoder);
      decoder = null;
      removeRasterTiles();
      shadePreparations.clear();
      shadePreparationBytes = 0;
      heatFrames.clear();
      map.off('load', onMapChange).off('move', onMapChange).off('zoom', onMapChange).off('zoomend', onZoomEnd).off('rotate', onMapChange).off('pitch', onMapChange).off('resize', onMapChange).off('navigationchange', onMapNavigation).off('destroy', destroy);
      if (canvas.parentNode === container) container.removeChild(canvas);
      if (tiltHost) {
        hideTilt();
        if (tiltHost.parentNode === container) container.removeChild(tiltHost);
      }
      if (glCanvas) {
        releaseMeshes(null);
        if (glCanvas.parentNode === container) container.removeChild(glCanvas);
        var lose = glState && glState.gl.getExtension && glState.gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
        glCanvas = glState = null;
      }
      tiles.clear();
      rendered = null;
      listeners = Object.create(null);
    }

    function vectorTilesLoaded(id, metrics) {
      var vector = extraVectors[id];
      if (vector && !sourceHasVisibleLayer(id, metrics)) return true;
      if (metrics.camera) {
        // The perspective cover uses several zoom levels. Only consider
        // outstanding tiles requested for this view, excluding preloads.
        if (!tiltCells.size) return false;
        for (var key in needed) {
          var request = inFlight[key] || queued[key];
          if (request && request.sourceId === id && !cache[key]) return false;
        }
        return true;
      }
      var zoom = vector ? sourceTileZoom(vector, metrics) : currentTileZoom(metrics);
      if (zoom == null) return true;
      if (vector && !vector.tiles) return false;
      var tiles = visibleTiles(zoom, 0, metrics);
      for (var i = 0; i < tiles.length; i++) {
        if (!cache[sourceKey(id, zoom, tiles[i].x, tiles[i].y)]) return false;
      }
      return true;
    }

    const { querySourceFeatures, queryRenderedFeatures } = createQueries(
      { map, screenPoint, mapMetrics, stateKey, featureStates, geojsonClusterZoom, sourceKey, tileOrigin, layerVisible, zoomOf, bucketFor, groupInstruction },
      () => ({ style, rendered, destroyed, cache, needed, geojsonSources, extraVectors, primarySourceID }));
    var api = {
      setTiles: setTiles,
      setStyle: setStyle,
      setPreload: setPreload,
      preload: preload,
      getPreload: getPreload,
      setNavigation: setNavigation,
      getNavigation: getNavigation,
      queryRenderedFeatures: queryRenderedFeatures,
      querySourceFeatures: querySourceFeatures,
      // Diagnostics of the renderer's current work, for tooling and tests.
      getPixelRatio: function () { return dpr; },
      getRenderStats: function () {
        var stats = { mode: tiltHost && tiltHost.style.display !== 'none' && rendered && rendered.metrics.camera ? 'tilted' : 'flat',
          cells: 0, painted: 0, incomplete: 0, cachedTiles: tiles.count, cachedBytes: tiles.bytes, failedTiles: errors.size, pendingTiles: queue.length + active, rasterTiles: rasterTiles.size, rasterLoading: rasterLoading, meshes: meshes.size,
          pixelRatio: dpr, worker: !!(decoder && !decoder.failed), frames: renderFrames, renderMs: renderDuration, demMs: shadeSpent, groundMs: groundDuration, heatMs: heatDuration,
          labelMs: labelDuration, maxCellMs: maxCellDuration };
        tiltCells.forEach(function (cell) {
          stats.cells++;
          if (cell.painted) stats.painted++;
          if (cell.incomplete) stats.incomplete++;
        });
        return stats;
      },
      redraw: function () { schedule(); scheduleConfiguredPreload(); return api; },
      on: on,
      off: off,
      destroy: destroy,
      getCanvas: function () { return canvas; },
      getTileJSON: function () { return tileJSON; },
      getLayer: getLayer,
      addSource: addSource,
      getSource: getSource,
      removeSource: removeSource,
      addLayer: addLayer,
      removeLayer: removeLayer,
      moveLayer: moveLayer,
      getLayers: function () {
        return typeof style === 'function' ? [] : style.map(function (layer) { return cloneStyleValue(layer.raw, 0); });
      },
      getStyle: function () {
        if (!styleDocument) return undefined;
        var snapshot = cloneStyleValue(styleDocument, 0);
        snapshot.layers = api.getLayers();
        for (var id in geojsonSources) {
          if (own(snapshot.sources, id)) snapshot.sources[id].data = geojsonSources[id].url || cloneStyleValue(geojsonSources[id].data, 0);
        }
        for (id in rasterSpecifications) {
          if (own(snapshot.sources, id)) snapshot.sources[id] = cloneStyleValue(rasterSpecifications[id], 0);
        }
        return snapshot;
      },
      isSourceLoaded: function (id) {
        if (destroyed || typeof id !== 'string') return false;
        if (geojsonSources[id]) return !geojsonSources[id].loading;
        var raster = rasterSources[id];
        if (raster) return !raster.loading && !raster.pending;
        if (id === primarySourceID || extraVectors[id]) {
          return !!(id === primarySourceID ? source : extraVectors[id].tiles) && vectorTilesLoaded(id, mapMetrics());
        }
        // Inline data may be present before the style references it in a layer.
        var spec = styleDocument && styleDocument.sources && styleDocument.sources[id];
        return !!(spec && spec.type === 'geojson' && spec.data && typeof spec.data === 'object');
      },
      areTilesLoaded: function () {
        if (destroyed || frame) return false;
        // Source documents precede tile requests; an empty source while its
        // GeoJSON or DEM TileJSON loads must not make the map appear idle.
        for (var sourceID in geojsonSources) if (geojsonSources[sourceID].loading) return false;
        for (sourceID in rasterSources) if (rasterSources[sourceID].loading) return false;
        if (tiltHost && tiltHost.style.display !== 'none' && rendered && rendered.metrics.camera) return tiltComplete && rasterLoading === 0;
        var metrics = mapMetrics();
        if (!vectorTilesLoaded(primarySourceID, metrics)) return false;
        for (var id in extraVectors) if (!vectorTilesLoaded(id, metrics)) return false;
        return rasterLoading === 0;
      },
      setPaintProperty: setProperty('paint'),
      setLayoutProperty: setProperty('layout'),
      setPaintProperties: setProperties('paint'),
      setLayoutProperties: setProperties('layout'),
      getPaintProperty: getProperty('paint'),
      getLayoutProperty: getProperty('layout'),
      setFilter: function (id, filter) {
        return updateLayer(id, function (raw) {
          if (filter == null) delete raw.filter;
          else raw.filter = cloneStyleValue(filter, 0);
        });
      },
      getFilter: function (id) { var layer = getLayer(id); return layer ? layer.filter : undefined; },
      setLayerZoomRange: function (id, minzoom, maxzoom) {
        return updateLayer(id, function (raw) {
          if (raw.minzoom === minzoom && raw.maxzoom === maxzoom) return true;
          raw.minzoom = minzoom;
          raw.maxzoom = maxzoom;
          return true;
        });
      },
      setFeatureState: setFeatureState,
      getFeatureState: function (feature) {
        var state = featureStates.get(featureTarget(feature));
        return state ? cloneStyleValue(state, 0) : {};
      },
      removeFeatureState: removeFeatureState,
      addImage: addImage,
      updateImage: updateImage,
      hasImage: function (id) { return images.has(String(id)); },
      removeImage: function (id) { images.delete(String(id)); imageVersion++; schedule(); return api; },
      listImages: function () { return Array.from(images.keys()); },
      getStyleReport: function () {
        var report = typeof style === 'function' ? null : style.report;
        return report ? cloneStyleValue(report, 0) : null;
      }
    };

    registerStyleSources();
    registerRasterSources();
    registerStyleVectors();
    if (typeof style !== 'function' && style.sprite) loadSprites(style.sprite);
    map.on('load', onMapChange).on('move', onMapChange).on('zoom', onMapChange).on('zoomend', onZoomEnd).on('rotate', onMapChange).on('pitch', onMapChange).on('resize', onMapChange).on('navigationchange', onMapNavigation).on('destroy', destroy);
    schedule();
    scheduleConfiguredPreload();
    return api;
  }

  // Evaluates a MapLibre expression (or legacy function) for one feature:
  // { properties, id, geometryType, state, zoom }. Useful for tooling and
  // for checking what a style will draw.
  vectorMap.evaluateExpression = function (expression, input) {
    input = input || {};
    // With `property`, the value compiles like that style property: legacy
    // functions and "{token}" strings included.
    var node = input.property ? compileProperty(String(input.property), expression)
      : isExpression(expression) ? compileExpression(expression, 0, Object.create(null)) : constantNode(expression);
    var types = { Point: 1, LineString: 2, Polygon: 3 };
    var feature = { properties: input.properties || {}, id: input.id == null ? null : input.id, type: types[input.geometryType] || 1, _state: input.state || null };
    return node.fn({ zoom: input.zoom == null ? 0 : +input.zoom, feature: feature });
  };
  vectorMap.shadeDEM = shadeDEM;
  vectorMap.reliefDEM = function (data, encoding, layer) {
    return reliefDEM(data, encoding, reliefStops(compileLayer(layer, 0, true, true, null)));
  };
  vectorMap.decodeMVT = decodeMVT;
  vectorMap.workerMessage = workerMessage;
  vectorMap.basicStyle = basicStyle;
  // Preserve the earlier name for existing integrations.
  vectorMap.tinyTilesStyle = basicStyle;
  vectorMap.fromTileJSON = function (map, url, options) {
    options = options || {};
    var fetcher = options.offline ? options.offline.fetch : options.fetch || root.fetch;
    var tileJSONBase = url;
    try {
      if (typeof root.URL === 'function' && root.location && root.location.href) {
        tileJSONBase = new root.URL(url, root.location.href).href;
      }
    } catch (error) {}
    if (typeof fetcher !== 'function') return Promise.reject(new Error('microMap.vector: fetch is required to load TileJSON'));
    var request = { url: url };
    if (typeof options.transformRequest === 'function') {
      var changed = options.transformRequest(url, 'Source');
      if (typeof changed === 'string') request.url = changed;
      else if (changed) request = { url: changed.url || url, headers: changed.headers, credentials: changed.credentials };
    }
    var init = options.tileJSONFetchOptions || null;
    if (request.headers || request.credentials) {
      init = Object.assign({}, init || {});
      if (request.headers) init.headers = request.headers;
      if (request.credentials) init.credentials = request.credentials;
    }
    return Promise.resolve(fetcher(request.url, init)).then(function (response) {
      if (!response || response.ok === false) throw new Error('microMap.vector: TileJSON request failed' + (response && response.status ? ' (' + response.status + ')' : ''));
      return response.json();
    }).then(function (tilejson) {
      var resolvedTemplate = vectorTileJSONTemplate(tilejson, tileJSONBase);
      var settings = {};
      var key;
      for (key in options) if (key !== 'tileJSONFetchOptions') settings[key] = options[key];
      settings.tiles = resolvedTemplate;
      if (settings.scheme == null) settings.scheme = tilejson.scheme;
      if (settings.minZoom == null && tilejson.minzoom != null) settings.minZoom = tilejson.minzoom;
      if (settings.maxZoom == null && tilejson.maxzoom != null) settings.maxZoom = tilejson.maxzoom;
      settings.tileJSON = tilejson;
      return vectorMap(map, settings);
    });
  };

  // Renders a MapLibre style (version 8): its background, vector, GeoJSON
  // and raster/raster-dem sources. Layers of unsupported sources (image,
  // video, canvas) are listed in getStyleReport().skippedLayers. The first vector
  // source (or options.source) is the base source; a style without any
  // vector source renders its GeoJSON and raster sources alone.
  // `transformRequest(url, kind)` rewrites requests like MapLibre's hook.
  vectorMap.fromStyle = function (map, style, options) {
    options = options || {};
    if (!style || style.version !== 8 || !style.sources || !Array.isArray(style.layers)) {
      return Promise.reject(styleError('fromStyle needs a MapLibre style (version 8)'));
    }
    var sourceID = options.source;
    for (var id in style.sources) {
      if (!sourceID && own(style.sources, id) && style.sources[id] && style.sources[id].type === 'vector') sourceID = id;
    }
    var source = sourceID && own(style.sources, sourceID) ? style.sources[sourceID] : null;
    if (sourceID && (!source || source.type !== 'vector')) return Promise.reject(styleError('style has no vector source ' + String(sourceID)));
    var settings = {};
    for (var key in options) settings[key] = options[key];
    settings.style = style;
    try {
      if (!source) {
        settings.tiles = false;
        return Promise.resolve(vectorMap(map, settings));
      }
      settings.source = sourceID;
      if (settings.scheme == null) settings.scheme = source.scheme;
      if (settings.minZoom == null && source.minzoom != null) settings.minZoom = source.minzoom;
      if (settings.maxZoom == null && source.maxzoom != null) settings.maxZoom = source.maxzoom;
      if (Array.isArray(source.tiles) && typeof source.tiles[0] === 'string') {
        settings.tiles = source.tiles[0];
        return Promise.resolve(vectorMap(map, settings));
      }
      if (typeof source.url !== 'string' || !source.url) throw styleError('vector source ' + sourceID + ' needs tiles or a TileJSON url');
      return vectorMap.fromTileJSON(map, source.url, settings);
    } catch (error) {
      return Promise.reject(error);
    }
  };

  // Inside the decoder worker started above, answer decode requests.
  if (typeof root.importScripts === 'function' && typeof root.document === 'undefined' && root.name === WORKER_NAME && typeof root.postMessage === 'function') {
    root.onmessage = function (event) {
      var reply = workerMessage(event.data);
      root.postMessage(reply.message, reply.transfer);
    };
  }

  if (typeof microMap === 'function' && !microMap.vector) microMap.vector = vectorMap;
  return vectorMap;
}
