import { styleError, compileCondition, compileProperty, toNumber, parseColor } from './expressions.mjs';
import { own, finite, clamp } from './util.mjs';

// ---- Style layers ---------------------------------------------------------
// Supported properties with their MapLibre defaults. Compact MicroMap
// styles use short aliases and their own historical defaults.
var PROPERTIES = {
  background: { 'background-color': '#000000', 'background-opacity': 1 },
  raster: {
    'raster-opacity': 1, 'raster-hue-rotate': 0, 'raster-brightness-min': 0, 'raster-brightness-max': 1, 'raster-saturation': 0,
    'raster-contrast': 0, 'raster-resampling': 'linear', 'raster-fade-duration': 300
  },
  fill: { 'fill-color': '#000000', 'fill-opacity': 1, 'fill-outline-color': null, 'fill-outline-width': 1, 'fill-antialias': true, 'fill-sort-key': 0, 'fill-pattern': null,
    'fill-translate': null, 'fill-translate-anchor': 'map' },
  line: {
    'line-color': '#000000', 'line-opacity': 1, 'line-width': 1, 'line-dasharray': null, 'line-cap': 'butt', 'line-join': 'miter',
    'line-blur': 0, 'line-miter-limit': 2, 'line-round-limit': 1.05, 'line-sort-key': 0, 'line-pattern': null, 'line-offset': 0,
    'line-gap-width': 0, 'line-translate': null, 'line-translate-anchor': 'map'
  },
  circle: {
    'circle-color': '#000000', 'circle-opacity': 1, 'circle-radius': 5, 'circle-stroke-color': '#000000', 'circle-stroke-width': 0,
    'circle-stroke-opacity': 1, 'circle-blur': 0, 'circle-pitch-alignment': 'viewport', 'circle-pitch-scale': 'map', 'circle-sort-key': 0
  },
  heatmap: {
    'heatmap-radius': 30, 'heatmap-weight': 1, 'heatmap-intensity': 1, 'heatmap-color': null, 'heatmap-opacity': 1
  },
  'color-relief': { 'color-relief-color': null, 'color-relief-opacity': 1 },
  hillshade: {
    'hillshade-illumination-direction': 335, 'hillshade-illumination-anchor': 'viewport', 'hillshade-exaggeration': 0.5,
    'hillshade-shadow-color': '#000000', 'hillshade-highlight-color': '#FFFFFF', 'hillshade-accent-color': '#000000',
    'hillshade-method': 'standard'
  },
  'fill-extrusion': {
    'fill-extrusion-color': '#000000', 'fill-extrusion-roof-color': null, 'fill-extrusion-opacity': 1, 'fill-extrusion-height': 0,
    'fill-extrusion-base': 0, 'fill-extrusion-vertical-gradient': true
  },
  symbol: {
    'text-field': '', 'text-font': ['Open Sans Regular', 'Arial Unicode MS Regular'], 'text-size': 16, 'text-color': '#000000',
    'text-opacity': 1, 'text-halo-color': 'rgba(0,0,0,0)', 'text-halo-width': 0, 'text-halo-blur': 0, 'text-offset': null,
    'text-radial-offset': 0, 'text-anchor': 'center', 'text-variable-anchor': null, 'text-max-width': 10, 'text-padding': 2,
    'text-allow-overlap': false, 'text-ignore-placement': false, 'text-optional': false, 'text-transform': 'none',
    'text-letter-spacing': 0, 'text-line-height': 1.2, 'text-justify': 'center', 'text-rotate': 0, 'symbol-placement': 'point',
    'symbol-sort-key': 0, 'symbol-spacing': 250, 'symbol-avoid-edges': false, 'text-rotation-alignment': 'auto',
    'text-pitch-alignment': 'auto', 'text-keep-upright': true, 'text-max-angle': 45, 'symbol-z-order': 'auto',
    'icon-image': '', 'icon-size': 1, 'icon-opacity': 1, 'icon-anchor': 'center', 'icon-offset': null, 'icon-rotate': 0,
    'icon-allow-overlap': false, 'icon-ignore-placement': false, 'icon-optional': false, 'icon-padding': 2, 'icon-color': '#000000',
    'icon-rotation-alignment': 'auto', 'icon-pitch-alignment': 'auto', 'icon-keep-upright': false, 'icon-halo-color': 'rgba(0,0,0,0)',
    'icon-halo-width': 0, 'icon-halo-blur': 0, 'icon-text-fit': 'none', 'icon-text-fit-padding': null
  }
};

// Accepted, but only approximated (or purely cosmetic) on Canvas 2D.
var APPROXIMATED = {
  'fill-antialias': 1, 'line-blur': 1, 'line-miter-limit': 1, 'line-round-limit': 1, 'circle-blur': 1, 'circle-pitch-alignment': 1,
  'circle-pitch-scale': 1, 'text-halo-blur': 1, 'text-letter-spacing': 1, 'text-justify': 1,
  'symbol-spacing': 1, 'symbol-avoid-edges': 1, 'text-rotation-alignment': 1, 'text-pitch-alignment': 1, 'text-keep-upright': 1,
  'symbol-z-order': 1, 'text-optional': 1, 'text-variable-anchor': 1, 'text-radial-offset': 1,
  'fill-sort-key': 1, 'line-sort-key': 1, 'circle-sort-key': 1, 'raster-hue-rotate': 1, 'raster-brightness-min': 1,
  'raster-brightness-max': 1, 'raster-saturation': 1, 'raster-contrast': 1, 'raster-fade-duration': 1,
  'icon-rotation-alignment': 1, 'icon-pitch-alignment': 1, 'icon-keep-upright': 1, 'icon-halo-color': 1, 'icon-halo-width': 1,
  'icon-halo-blur': 1, 'icon-text-fit': 1, 'icon-text-fit-padding': 1, 'fill-translate-anchor': 1, 'line-translate-anchor': 1,
  'hillshade-method': 1
};

var ALIASES = {
  background: { color: 'background-color', opacity: 'background-opacity' },
  fill: { color: 'fill-color', opacity: 'fill-opacity', outlineColor: 'fill-outline-color', outlineWidth: 'fill-outline-width' },
  line: { color: 'line-color', opacity: 'line-opacity', width: 'line-width' },
  circle: { color: 'circle-color', opacity: 'circle-opacity', radius: 'circle-radius', strokeColor: 'circle-stroke-color', strokeWidth: 'circle-stroke-width' },
  'fill-extrusion': { color: 'fill-extrusion-color', roofColor: 'fill-extrusion-roof-color', opacity: 'fill-extrusion-opacity', height: 'fill-extrusion-height', base: 'fill-extrusion-base', verticalGradient: 'fill-extrusion-vertical-gradient' },
  symbol: { color: 'text-color', opacity: 'text-opacity', haloColor: 'text-halo-color', haloWidth: 'text-halo-width' }
};

var LAYER_ALIASES = {
  lineCap: 'line-cap', lineJoin: 'line-join', size: 'text-size', font: 'text-font', offset: 'text-offset',
  placement: 'symbol-placement', anchor: 'text-anchor'
};

// The compact MicroMap format kept its own defaults.
var COMPACT_DEFAULTS = {
  'fill-color': '#9fb8a8', 'line-color': '#607080', 'circle-color': '#303840', 'circle-radius': 3, 'circle-stroke-color': null,
  'fill-extrusion-color': '#9fb8a8', 'text-color': '#33424a', 'text-size': 12, 'text-font': null, 'text-halo-color': null,
  'text-max-width': 0, 'text-padding': null
};

var layerUid = 0;

function compileLayer(layer, index, v8, strict, report) {
  if (!layer || typeof layer !== 'object') throw styleError('every style layer must be an object');
  var type = layer.type;
  if (!own(PROPERTIES, type) || (rasterLayer(type) && !v8)) throw styleError('style layer type ' + String(type) + ' is not supported' + (rasterLayer(type) ? ' without a MapLibre raster source' : ''));
  var table = PROPERTIES[type];
  var id = layer.id != null ? String(layer.id) : type + '-' + index;
  var compiled = {
    uid: ++layerUid, geojson: null, raster: null,
    id: id, type: type, source: layer.source, sourceLayer: sourceLayerOf(layer), minzoom: layer.minzoom, maxzoom: layer.maxzoom,
    index: index, v8: v8, visible: true, props: Object.create(null), groupProps: [], zoomDependent: false, version: 0,
    priority: v8 ? index : finite(layer.priority, 0), pixelOffset: [finite(layer.offsetX, 0), finite(layer.offsetY, 0)],
    defaults: v8 ? table : null, filter: null, raw: layer
  };
  if (!v8) {
    compiled.defaults = Object.create(table);
    for (var key in COMPACT_DEFAULTS) if (own(table, key)) compiled.defaults[key] = COMPACT_DEFAULTS[key];
  }
  try {
    compiled.filter = layer.filter == null ? null : compileCondition(layer.filter);
  } catch (error) {
    throw styleError(id + ': ' + error.message.replace('microMap.vector: ', ''));
  }
  function add(name, value) {
    if (name === 'visibility') {
      compiled.visible = value !== 'none';
      return;
    }
    if (!own(table, name)) {
      if (strict) throw styleError(id + ': ' + type + ' property ' + name + ' is not supported');
      if (report) report.ignored.push(id + ' ' + name);
      // A pattern replaces the colour in MapLibre: without pattern support
      // the layer draws nothing rather than its default black.
      if (/-pattern$/.test(name)) compiled.unpainted = true;
      return;
    }
    if (APPROXIMATED[name] && report && !(name === 'hillshade-method' && value === 'standard')) report.approximated.push(id + ' ' + name);
    try {
      compiled.props[name] = compileProperty(name, value);
    } catch (error) {
      throw styleError(id + ' ' + name + ': ' + error.message.replace('microMap.vector: ', ''));
    }
  }
  var groups = [layer.layout || {}, layer.paint || {}];
  for (var g = 0; g < groups.length; g++) {
    for (var name in groups[g]) if (own(groups[g], name)) add(ALIASES[type] && ALIASES[type][name] || name, groups[g][name]);
  }
  if (!v8) {
    for (var alias in LAYER_ALIASES) {
      if (layer[alias] != null && !compiled.props[LAYER_ALIASES[alias]] && own(table, LAYER_ALIASES[alias])) add(LAYER_ALIASES[alias], layer[alias]);
    }
  }
  if (type === 'symbol' && !compiled.props['text-field'] && !compiled.props['icon-image']) {
    if (strict) throw styleError(id + ': symbol layers need a text-field or an icon-image');
    if (report) report.ignored.push(id + ' (empty symbol layer)');
  }
  for (var property in compiled.props) {
    var node = compiled.props[property];
    if (node.zoom) compiled.zoomDependent = true;
    if (node.props.indexOf('$state') >= 0) compiled.stateDependent = true;
    // Text and sort keys are per label; everything else groups features.
    if (property === 'text-field' || property === 'icon-image' || property === 'symbol-sort-key') continue;
    for (var p = 0; p < node.props.length; p++) if (compiled.groupProps.indexOf(node.props[p]) < 0) compiled.groupProps.push(node.props[p]);
  }
  return compiled;
}

var evalContext = { zoom: 0, feature: null };

function evaluate(layer, name, zoom, feature) {
  var node = layer.props[name];
  var value = null;
  if (node) {
    if (node.constant) value = node.value;
    else {
      evalContext.zoom = zoom;
      evalContext.feature = feature;
      try {
        value = node.fn(evalContext);
      } catch (error) {
        value = null;
      }
    }
  }
  return value == null ? layer.defaults[name] : value;
}

function passesFilter(layer, zoom, feature) {
  if (!layer.filter) return true;
  if (layer.filter.constant) return layer.filter.value === true;
  evalContext.zoom = zoom;
  evalContext.feature = feature;
  try {
    return layer.filter.fn(evalContext) === true;
  } catch (error) {
    return false;
  }
}

function numberOr(value, fallback) {
  value = typeof value === 'number' ? value : toNumber(value);
  return value === null || !isFinite(value) ? fallback : value;
}

function colorOr(value, fallback) {
  return typeof value === 'string' && value ? value : fallback;
}

// Labels come from untrusted tile properties. Canvas text cannot inject
// HTML, but keeping it bounded and single-line also prevents one unusual
// feature from monopolising a render frame or the collision index.
function cleanLabelText(value) {
  var type = typeof value;
  if (type !== 'string' && type !== 'number' && type !== 'bigint') return '';
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

var FONT_WEIGHTS = {
  thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, regular: 400, normal: 400, book: 400, roman: 400,
  medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900
};

function cssFamily(name) {
  // \x22 rather than a literal quote: build.mjs does not parse regex literals.
  name = String(name).replace(/[\u0000-\u001f\u007f\x22\\]/g, '').trim().slice(0, 80);
  return /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/.test(name) ? name : '"' + name + '"';
}

// MapLibre fontstacks ("Noto Sans Bold Italic") become CSS fonts; the
// browser's own fonts replace the glyph PBF pipeline.
function fontFromStack(stack) {
  var weight = 400;
  var italic = false;
  var families = [];
  for (var i = 0; i < stack.length && i < 8; i++) {
    var words = String(stack[i]).split(/\s+/);
    while (words.length > 1) {
      var word = words[words.length - 1].toLowerCase();
      if (word === 'italic' || word === 'oblique') italic = italic || i === 0;
      else if (own(FONT_WEIGHTS, word)) { if (i === 0) weight = FONT_WEIGHTS[word]; } else break;
      words.pop();
    }
    var family = cssFamily(words.join(' '));
    if (families.indexOf(family) < 0) families.push(family);
  }
  families.push('sans-serif');
  return { prefix: (italic ? 'italic ' : '') + (weight === 400 ? '' : weight + ' '), family: families.join(', ') };
}

// Compact styles give a CSS family list, optionally led by style/weight.
function fontFromCSS(value) {
  value = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  var lead = /^((?:italic|oblique|normal|bold|bolder|lighter|[1-9]00)\s+)+/i.exec(value);
  var family = lead ? value.slice(lead[0].length) : value;
  return { prefix: lead ? lead[0] : '', family: family || 'system-ui, sans-serif' };
}

var fontCache = new Map();

function fontOf(value, v8) {
  var key = (v8 ? '8' : 'c') + (Array.isArray(value) ? value.join('\u0000') : String(value));
  var font = fontCache.get(key);
  if (!font) {
    font = Array.isArray(value) ? (v8 ? fontFromStack(value) : fontFromCSS(value.join(', '))) : fontFromCSS(value);
    if (fontCache.size > 256) fontCache.clear();
    fontCache.set(key, font);
  }
  return font;
}

// text-anchor names the side of the text placed at the anchor point.
var ANCHORS = {
  center: ['center', 'middle', 0, 0], top: ['center', 'top', 0, 1], bottom: ['center', 'bottom', 0, -1],
  left: ['left', 'middle', 1, 0], right: ['right', 'middle', -1, 0], 'top-left': ['left', 'top', 1, 1],
  'top-right': ['right', 'top', -1, 1], 'bottom-left': ['left', 'bottom', 1, -1], 'bottom-right': ['right', 'bottom', -1, -1]
};

function textStyle(options) {
  var size = clamp(finite(options.size, 12), 1, 96);
  var anchor = ANCHORS[options.anchor] || ANCHORS.center;
  var offset = Array.isArray(options.offset) ? options.offset : [0, 0];
  var radial = finite(options.radialOffset, 0) * size;
  var font = options.font && options.font.family ? options.font : fontOf(options.font, false);
  var line = options.placement === 'line' || options.placement === 'line-center';
  if (line) anchor = ANCHORS.center;
  return {
    type: 'symbol',
    color: colorOr(options.color, '#33424a'),
    opacity: clamp(finite(options.opacity, 1), 0, 1),
    size: size,
    font: font.prefix + size + 'px ' + font.family,
    measureFont: font.prefix + '100px ' + font.family,
    haloColor: typeof options.haloColor === 'string' ? options.haloColor : null,
    haloWidth: clamp(finite(options.haloWidth, 0), 0, 8),
    offsetX: clamp(finite(offset[0], 0), -8, 8) * size + finite(options.offsetX, 0) + anchor[2] * radial * (anchor[3] ? 0.7071 : 1),
    offsetY: clamp(finite(offset[1], 0), -8, 8) * size + finite(options.offsetY, 0) + anchor[3] * radial * (anchor[2] ? 0.7071 : 1),
    placement: line ? 'line' : 'point',
    textAlign: anchor[0],
    textBaseline: anchor[1],
    priority: finite(options.priority, 0),
    padding: options.padding == null ? null : clamp(finite(options.padding, 2), 0, 64),
    allowOverlap: !!options.allowOverlap,
    ignorePlacement: !!options.ignorePlacement,
    maxWidth: clamp(finite(options.maxWidth, 0), 0, 100) * size,
    lineHeight: clamp(finite(options.lineHeight, 1.2), 0.5, 4) * size,
    maxAngle: clamp(finite(options.maxAngle, 45), 0, 180) * Math.PI / 180,
    letterSpacing: clamp(finite(options.letterSpacing, 0), -1, 4) * size,
    rotate: finite(options.rotate, 0) * Math.PI / 180,
    transform: options.transform
  };
}

function symbolInstruction(text, options) {
  text = cleanLabelText(text);
  if (!text) return null;
  options = options || {};
  var style = textStyle({
    color: options.color, opacity: options.opacity, size: options.size, font: options.font, haloColor: options.haloColor,
    haloWidth: options.haloWidth, offset: options.offset, offsetX: options.offsetX, offsetY: options.offsetY,
    placement: options.placement, anchor: options.anchor, priority: options.priority
  });
  style.text = text;
  return style;
}

function transformText(text, transform) {
  return transform === 'uppercase' ? text.toUpperCase() : transform === 'lowercase' ? text.toLowerCase() : text;
}

// Evaluates one layer for a zoom and a representative feature. Buckets
// call this once per feature group and frame, not once per feature.
function layerInstruction(layer, zoom, feature) {
  var type = layer.type;
  function value(name) { return evaluate(layer, name, zoom, feature); }
  if (type === 'heatmap') {
    return {
      type: type,
      radius: clamp(numberOr(value('heatmap-radius'), 30), 0, 256),
      weight: Math.max(0, numberOr(value('heatmap-weight'), 1)),
      intensity: Math.max(0, numberOr(value('heatmap-intensity'), 1)),
      opacity: clamp(numberOr(value('heatmap-opacity'), 1), 0, 1)
    };
  }
  if (type === 'symbol') {
    var offset = value('text-offset');
    var symbol = textStyle({
      color: value('text-color'), opacity: numberOr(value('text-opacity'), 1), size: numberOr(value('text-size'), 12),
      font: fontOf(value('text-font'), layer.v8), haloColor: value('text-halo-color'), haloWidth: numberOr(value('text-halo-width'), 0),
      offset: Array.isArray(offset) ? offset : null, offsetX: layer.pixelOffset[0], offsetY: layer.pixelOffset[1],
      radialOffset: numberOr(value('text-radial-offset'), 0), placement: value('symbol-placement'),
      anchor: value('text-anchor') || (Array.isArray(value('text-variable-anchor')) ? value('text-variable-anchor')[0] : null),
      priority: layer.priority, padding: layer.v8 ? numberOr(value('text-padding'), 2) : value('text-padding'),
      allowOverlap: value('text-allow-overlap') === true, ignorePlacement: value('text-ignore-placement') === true,
      maxWidth: numberOr(value('text-max-width'), 0), lineHeight: numberOr(value('text-line-height'), 1.2),
      maxAngle: numberOr(value('text-max-angle'), 45), letterSpacing: numberOr(value('text-letter-spacing'), 0),
      transform: value('text-transform'), rotate: numberOr(value('text-rotate'), 0)
    });
    symbol.textOptional = value('text-optional') === true;
    if (layer.props['icon-image']) {
      var iconOffset = value('icon-offset');
      symbol.icon = {
        size: Math.max(0, numberOr(value('icon-size'), 1)), opacity: clamp(numberOr(value('icon-opacity'), 1), 0, 1),
        anchor: ANCHORS[value('icon-anchor')] || ANCHORS.center, offset: Array.isArray(iconOffset) ? iconOffset : [0, 0],
        rotate: numberOr(value('icon-rotate'), 0), allowOverlap: value('icon-allow-overlap') === true,
        ignorePlacement: value('icon-ignore-placement') === true, optional: value('icon-optional') === true,
        padding: Math.max(0, numberOr(value('icon-padding'), 2)), color: colorOr(value('icon-color'), '#000'),
        fit: value('icon-text-fit') || 'none', fitPadding: value('icon-text-fit-padding'),
        haloColor: colorOr(value('icon-halo-color'), 'rgba(0,0,0,0)'),
        haloWidth: Math.max(0, numberOr(value('icon-halo-width'), 0)), haloBlur: Math.max(0, numberOr(value('icon-halo-blur'), 0))
      };
    }
    return symbol;
  }
  var opacity = function (name) { return clamp(numberOr(value(name), 1), 0, 1); };
  if (type === 'fill') {
    var fillPattern = value('fill-pattern');
    return {
      type: type, color: colorOr(value('fill-color'), '#000'), opacity: opacity('fill-opacity'), outlineColor: value('fill-outline-color'),
      outlineWidth: Math.max(0, numberOr(value('fill-outline-width'), 1)), pattern: fillPattern ? cleanLabelText(fillPattern) : null,
      translate: translateOf(value('fill-translate'))
    };
  }
  if (type === 'line') {
    var dash = value('line-dasharray');
    var width = Math.max(0, numberOr(value('line-width'), 1));
    return {
      type: type, color: colorOr(value('line-color'), '#000'), opacity: opacity('line-opacity'), width: width,
      lineCap: value('line-cap') || 'butt', lineJoin: value('line-join') || 'miter',
      pattern: value('line-pattern') ? cleanLabelText(value('line-pattern')) : null, offset: numberOr(value('line-offset'), 0),
      gap: Math.max(0, numberOr(value('line-gap-width'), 0)), translate: translateOf(value('line-translate')),
      dash: Array.isArray(dash) && dash.length && dash.every(function (part) { return part >= 0 && isFinite(part); }) && dash.some(Boolean) ? dash : null
    };
  }
  if (type === 'circle') {
    return {
      type: type, color: colorOr(value('circle-color'), '#000'), opacity: opacity('circle-opacity'), radius: Math.max(0, numberOr(value('circle-radius'), 5)),
      strokeColor: value('circle-stroke-color'), strokeWidth: Math.max(0, numberOr(value('circle-stroke-width'), 0)), strokeOpacity: opacity('circle-stroke-opacity')
    };
  }
  if (type === 'fill-extrusion') {
    return {
      type: type, color: colorOr(value('fill-extrusion-color'), '#000'), roofColor: value('fill-extrusion-roof-color'), opacity: opacity('fill-extrusion-opacity'),
      height: Math.max(0, numberOr(value('fill-extrusion-height'), 0)), base: Math.max(0, numberOr(value('fill-extrusion-base'), 0)),
      verticalGradient: value('fill-extrusion-vertical-gradient') !== false
    };
  }
  if (type === 'raster') {
    // Colour adjustments are approximated with a Canvas CSS filter.
    var filter = [];
    var saturation = numberOr(value('raster-saturation'), 0);
    var contrast = numberOr(value('raster-contrast'), 0);
    var hue = numberOr(value('raster-hue-rotate'), 0);
    var low = numberOr(value('raster-brightness-min'), 0);
    var high = numberOr(value('raster-brightness-max'), 1);
    if (saturation) filter.push('saturate(' + clamp(1 + saturation, 0, 2) + ')');
    if (contrast) filter.push('contrast(' + clamp(contrast > 0 ? 1 / (1 - Math.min(contrast, 0.99)) : 1 + contrast, 0, 10) + ')');
    if (hue) filter.push('hue-rotate(' + hue + 'deg)');
    if (low || high !== 1) filter.push('brightness(' + clamp((low + high) / 2 * 2, 0, 2) + ')');
    return { type: type, opacity: opacity('raster-opacity'), filter: filter.join(' ') || 'none', smooth: value('raster-resampling') !== 'nearest' };
  }
  if (type === 'color-relief') return { type: type, opacity: opacity('color-relief-opacity'), filter: 'none', smooth: true };
  if (type === 'hillshade') {
    return {
      type: type, opacity: 1, filter: 'none', smooth: true,
      direction: numberOr(value('hillshade-illumination-direction'), 335),
      anchor: value('hillshade-illumination-anchor'),
      exaggeration: clamp(numberOr(value('hillshade-exaggeration'), 0.5), 0, 1),
      shadow: parseColor(colorOr(value('hillshade-shadow-color'), '#000000')) || [0, 0, 0, 1],
      highlight: parseColor(colorOr(value('hillshade-highlight-color'), '#ffffff')) || [255, 255, 255, 1],
      accent: parseColor(colorOr(value('hillshade-accent-color'), '#000000')) || [0, 0, 0, 1]
    };
  }
  return { type: type, color: colorOr(value('background-color'), '#000'), opacity: opacity('background-opacity') };
}

function translateOf(value) {
  return Array.isArray(value) && (finite(value[0], 0) || finite(value[1], 0)) ? [finite(value[0], 0), finite(value[1], 0)] : null;
}

function layerText(layer, zoom, feature) {
  return transformText(cleanLabelText(evaluate(layer, 'text-field', zoom, feature)), evaluate(layer, 'text-transform', zoom, feature));
}

// Layers drawn from raster tiles; hillshade and color-relief from elevation.
function demLayer(type) {
  return type === 'hillshade' || type === 'color-relief';
}

function rasterLayer(type) {
  return type === 'raster' || demLayer(type);
}

function typeMatches(type, featureType) {
  if (type === 'heatmap') return featureType === 1;
  return type === 'symbol' || (featureType === 3 ? type === 'fill' || type === 'fill-extrusion' : type === (featureType === 2 ? 'line' : 'circle'));
}

var callbackLayers = typeof WeakMap === 'function' ? new WeakMap() : null;

function callbackInstruction(instruction, feature, zoom) {
  if (!instruction) return null;
  if (instruction.paint || instruction.layout) {
    // A layer-shaped callback result: compile it once per object.
    var layer = callbackLayers && callbackLayers.get(instruction);
    if (!layer) {
      layer = compileLayer(instruction, 0, false, true, null);
      if (callbackLayers) callbackLayers.set(instruction, layer);
    }
    if (!typeMatches(layer.type, feature.type) || !passesFilter(layer, zoom, feature)) return null;
    var result = layerInstruction(layer, zoom, feature);
    if (layer.type === 'symbol') {
      result.text = layerText(layer, zoom, feature);
      if (!result.text) return null;
    }
    return result;
  }
  var type = instruction.type || (feature.type === 3 ? 'fill' : feature.type === 2 ? 'line' : 'circle');
  if (type === 'symbol') return symbolInstruction(instruction.text, instruction);
  if ((type === 'fill' && feature.type !== 3) || (type === 'line' && feature.type !== 2) || (type === 'circle' && feature.type !== 1)) return null;
  return {
    type: type,
    color: instruction.color || (type === 'fill' ? '#9fb8a8' : type === 'line' ? '#607080' : '#303840'),
    opacity: clamp(finite(instruction.opacity, 1), 0, 1),
    width: Math.max(0, finite(instruction.width, 1)),
    radius: Math.max(0, finite(instruction.radius, 3)),
    outlineColor: instruction.outlineColor || null,
    outlineWidth: Math.max(0, finite(instruction.outlineWidth, 1)),
    strokeColor: instruction.strokeColor || null,
    strokeWidth: Math.max(0, finite(instruction.strokeWidth, 0)),
    lineCap: instruction.lineCap || 'butt',
    lineJoin: instruction.lineJoin || 'miter',
    dash: Array.isArray(instruction.dash) ? instruction.dash : null,
    height: Math.max(0, finite(instruction.height, 0)),
    base: Math.max(0, finite(instruction.base, 0)),
    roofColor: instruction.roofColor || null
  };
}

function callbackInstructions(instruction, feature, zoom) {
  var values = Array.isArray(instruction) ? instruction : [instruction];
  var result = [];
  for (var i = 0; i < values.length; i++) {
    var normalized = callbackInstruction(values[i], feature, zoom);
    if (normalized) result.push(normalized);
  }
  return result;
}
// A small starting style for sources using these common layer names.
// Applications can provide any style that matches their own tile schema.
function basicStyle(options) {
  options = options || {};
  var theme = options.theme || 'light';
  if (theme !== 'light' && theme !== 'dark' && theme !== 'outdoor' && theme !== 'contrast') {
    throw styleError('basicStyle theme must be light, dark, outdoor or contrast');
  }
  var colors = theme === 'dark' ? {
    landcover: '#304638', water: '#214e65', building: '#526068', buildingOutline: '#6b7780',
    majorRoad: '#c78b67', secondaryRoad: '#8e9292', localRoad: '#6c777c', path: '#9cb598'
  } : theme === 'outdoor' ? {
    landcover: '#cfe4be', water: '#8ec5dc', building: '#ded3bf', buildingOutline: '#b4a891',
    majorRoad: '#ad7051', secondaryRoad: '#d8bd79', localRoad: '#f1e9d4', path: '#527a4d'
  } : theme === 'contrast' ? {
    landcover: '#f0f0e8', water: '#0072b2', building: '#383838', buildingOutline: '#000000',
    majorRoad: '#b02318', secondaryRoad: '#bc7500', localRoad: '#414141', path: '#2a5d32'
  } : {
    landcover: '#dfe9d7', water: '#b8dced', building: '#d7cdbf', buildingOutline: '#c4b9aa',
    majorRoad: '#e48c62', secondaryRoad: '#f9f6ef', localRoad: '#ffffff', path: '#82997c'
  };
  if (options.colors != null) {
    if (typeof options.colors !== 'object' || Array.isArray(options.colors)) throw styleError('basicStyle colors must be an object');
    for (var name in options.colors) if (own(options.colors, name)) {
      if (!own(colors, name) || typeof options.colors[name] !== 'string' || !options.colors[name]) throw styleError('invalid basicStyle color ' + name);
      colors[name] = options.colors[name];
    }
  }
  var bold = theme === 'contrast';
  var layers = [
    { id: 'landcover', sourceLayer: 'landcover', type: 'fill', paint: { color: colors.landcover } },
    { id: 'water', sourceLayer: 'water', type: 'fill', paint: { color: colors.water } },
    // Keep overview maps quiet. Source tiles may still contain dense local
    // geometry at a low z, but buildings and minor streets only become
    // useful once they have enough screen space to be legible.
    { id: 'buildings', sourceLayer: 'building', type: 'fill', minzoom: 13, paint: { color: colors.building, opacity: 0.82, outlineColor: colors.buildingOutline, outlineWidth: 0.5 } },
    { id: 'roads-major', sourceLayer: 'transportation', type: 'line', minzoom: 6, filter: ['in', 'class', 'motorway', 'trunk', 'primary'], paint: { color: colors.majorRoad, width: bold ? 3.4 : 2.6 }, layout: { 'line-cap': 'round', 'line-join': 'round' } },
    // A useful overview needs connector roads, not every drawable way.
    // In particular, a broad "not major" filter pulls dense footways,
    // paths, tracks and service spurs into the Canvas pass. Those belong in
    // an explicit outdoor/detail style, not in the fast base preset.
    { id: 'roads-secondary', sourceLayer: 'transportation', type: 'line', minzoom: 10, filter: ['in', 'class', 'secondary', 'tertiary'], paint: { color: colors.secondaryRoad, width: bold ? 2.4 : 1.6 }, layout: { 'line-cap': 'round', 'line-join': 'round' } },
    { id: 'roads-local', sourceLayer: 'transportation', type: 'line', minzoom: 13, filter: ['in', 'class', 'residential', 'unclassified', 'minor', 'living_street', 'service'], paint: { color: colors.localRoad, width: bold ? 1.8 : 1.2 }, layout: { 'line-cap': 'round', 'line-join': 'round' } }
  ];
  if (theme === 'outdoor') layers.push({ id: 'outdoor-paths', sourceLayer: 'transportation', type: 'line', minzoom: 15,
    filter: ['in', 'class', 'path', 'footway', 'pedestrian', 'track', 'cycleway'],
    paint: { color: colors.path, width: 1.2 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
  return layers;
}

function sourceLayerOf(style) {
  return style.sourceLayer == null ? style['source-layer'] : style.sourceLayer;
}
function styleZoomVisible(style, zoom) {
  return !(style.minzoom != null && zoom < +style.minzoom) &&
    !(style.maxzoom != null && zoom >= +style.maxzoom);
}

// Declarative styles are evaluated into per-tile buckets, so keep a
// private snapshot: later edits go through setStyle()/setPaintProperty().
function cloneStyleValue(value, depth) {
  if (depth > 32) throw styleError('style is nested too deeply');
  var result;
  if (Array.isArray(value)) {
    result = [];
    for (var i = 0; i < value.length; i++) result.push(cloneStyleValue(value[i], depth + 1));
    return result;
  }
  if (!value || typeof value !== 'object') return value;
  result = {};
  for (var key in value) if (own(value, key)) result[key] = cloneStyleValue(value[key], depth + 1);
  return result;
}

// Application themes often resend freshly allocated expressions. Compare
// their JSON structure, rather than invalidating tile buckets by identity.
function sameStyleValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  var keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (var i = 0; i < keys.length; i++) if (!own(b, keys[i]) || !sameStyleValue(a[keys[i]], b[keys[i]])) return false;
  return true;
}

// Accepts a function style, a layer array, a compact profile ({ layers })
// or a MapLibre style (version 8). For a MapLibre style, only background
// layers and layers of the selected vector source are rendered here; the
// others are listed in the report so an application can route them to
// microMap.geojson. `strict: false` skips unsupported properties instead
// of throwing, and lists them in the report too.
function normalizeStyle(style, options) {
  options = options || {};
  if (style == null) style = basicStyle();
  if (typeof style === 'function') return style;
  var v8 = !!style && !Array.isArray(style) && style.version === 8;
  var layers = Array.isArray(style) ? style : style && Array.isArray(style.layers) ? style.layers : null;
  if (!layers) throw styleError('style must be a function, layer array, { layers } or a MapLibre style');
  if (layers.length > 1024) throw styleError('style has too many layers');
  layers = cloneStyleValue(layers, 0);
  var sourceID = options.source || null;
  if (v8 && !sourceID && style.sources) {
    for (var id in style.sources) {
      if (own(style.sources, id) && style.sources[id] && style.sources[id].type === 'vector') { sourceID = id; break; }
    }
  }
  var report = { source: sourceID, approximated: [], ignored: [], skippedLayers: [] };
  if (v8 && style.glyphs) report.approximated.push('glyphs (browser fonts are used)');

  var compiled = [];
  // GeoJSON sources render through the same pipeline, interleaved with
  // the vector layers and sharing label placement; so do further vector
  // sources, each with its own tiles.
  var geojson = Object.create(null);
  var rasters = Object.create(null);
  var vectors = Object.create(null);
  for (var i = 0; i < layers.length; i++) {
    var layer = layers[i];
    var layerV8 = v8 || !!(layer && layer.source);
    var spec = v8 && layer && layer.source && style.sources && own(style.sources, layer.source) ? style.sources[layer.source] : null;
    var isGeoJSON = !!(spec && spec.type === 'geojson');
    var isRaster = !!(spec && ((spec.type === 'raster' && layer.type === 'raster') || (spec.type === 'raster-dem' && demLayer(layer.type))));
    var isVector = !!(spec && spec.type === 'vector');
    if (v8 && layer && layer.type !== 'background' && !isGeoJSON && !isRaster && !isVector) {
      // Terrain, image, video and canvas sources.
      report.skippedLayers.push(layer.id);
      continue;
    }
    if (!v8 && layerV8 && layer && layer.type !== 'background' && sourceID && layer.source !== sourceID) {
      report.skippedLayers.push(layer.id);
      continue;
    }
    if (isVector && layer.source !== sourceID) vectors[layer.source] = spec;
    var entry = compileLayer(layer, compiled.length, layerV8, options.strict !== false, report);
    if (isGeoJSON) {
      entry.geojson = layer.source;
      geojson[layer.source] = spec;
    }
    if (isRaster) {
      entry.raster = layer.source;
      rasters[layer.source] = spec;
    }
    compiled.push(entry);
  }
  // Attribution HTML of every source this layer renders.
  report.attributions = {};
  [sourceID].concat(Object.keys(geojson), Object.keys(rasters), Object.keys(vectors)).forEach(function (id) {
    var value = v8 && id && own(style.sources, id) && style.sources[id].attribution;
    if (typeof value === 'string' && value) report.attributions[id] = value;
  });
  compiled.report = report;
  compiled.sprite = v8 && style.sprite ? style.sprite : null;
  compiled.maplibre = v8;
  compiled.geojson = geojson;
  compiled.rasters = rasters;
  compiled.vectors = vectors;
  return compiled;
}

export { numberOr, evaluate, cloneStyleValue, evalContext, passesFilter, callbackInstructions, rasterLayer, normalizeStyle, sameStyleValue, layerInstruction, typeMatches, layerText, cleanLabelText, styleZoomVisible, textStyle, compileLayer, demLayer, basicStyle };
