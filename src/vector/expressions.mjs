import { clamp, root, own } from './util.mjs';
import { prop, hasProp } from './decoder.mjs';

// ---- Style expressions ---------------------------------------------------
// A compiled subset of the MapLibre style specification. Every value is
// compiled once into a closure plus its dependencies (camera zoom and the
// feature properties it reads). Buckets use those dependencies to group
// features that always evaluate alike, so a data-driven, zoom-interpolated
// road width still draws from a few cached paths per tile.
var GEOMETRY_TYPES = [null, 'Point', 'LineString', 'Polygon'];
var EMPTY_CONTEXT = { zoom: 0, feature: null };

function styleError(message) {
  return new Error('microMap.vector: ' + message);
}

function constantNode(value) {
  return { fn: function () { return value; }, zoom: false, props: [], constant: true, value: value };
}

function combine(fn, children, zoom, name) {
  var props = [];
  for (var i = 0; i < children.length; i++) {
    zoom = zoom || children[i].zoom;
    for (var p = 0; p < children[i].props.length; p++) {
      if (props.indexOf(children[i].props[p]) < 0) props.push(children[i].props[p]);
    }
  }
  if (name != null && props.indexOf(name) < 0) props.push(name);
  // Fold constant sub-expressions at compile time.
  if (!zoom && !props.length) return constantNode(fn(EMPTY_CONTEXT));
  return { fn: fn, zoom: !!zoom, props: props, constant: false };
}

function compileAll(values, depth, scope) {
  var result = [];
  for (var i = 0; i < values.length; i++) result.push(compileExpression(values[i], depth, scope));
  return result;
}

function number(value) {
  return typeof value === 'number' ? value : null;
}

function toNumber(value) {
  if (value === null || value === false) return 0;
  if (value === true) return 1;
  if (typeof value === 'bigint') return Number(value);
  value = typeof value === 'string' && value.trim() ? +value : value;
  return typeof value === 'number' && !isNaN(value) ? value : null;
}

function toText(value) {
  if (value == null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function arithmetic(reduce) {
  return function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      var values = [];
      for (var i = 0; i < args.length; i++) {
        var value = number(args[i].fn(ctx));
        if (value === null) return null;
        values.push(value);
      }
      return reduce(values);
    }, args);
  };
}

function comparison(test) {
  return function (expression, depth, scope) {
    if (expression.length < 3 || expression.length > 4) throw styleError(expression[0] + ' needs two values');
    var left = compileExpression(expression[1], depth, scope);
    var right = compileExpression(expression[2], depth, scope);
    return combine(function (ctx) { return test(left.fn(ctx), right.fn(ctx)); }, [left, right]);
  };
}

function ordered(test) {
  return comparison(function (a, b) {
    return typeof a === typeof b && (typeof a === 'number' || typeof a === 'string') && test(a, b);
  });
}

function assertion(type) {
  return function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      for (var i = 0; i < args.length; i++) {
        var value = args[i].fn(ctx);
        if (typeof value === type) return value;
      }
      return null;
    }, args);
  };
}

function unary(transform) {
  return function (expression, depth, scope) {
    var arg = compileExpression(expression[1], depth, scope);
    return combine(function (ctx) { return transform(arg.fn(ctx)); }, [arg]);
  };
}

function mathUnary(transform) {
  return unary(function (value) { return typeof value === 'number' ? transform(value) : null; });
}

var colorCache = new Map();
// CSS named colours (MapLibre styles use them, e.g. its default heatmap).
var NAMED_COLORS = null;
var NAMED_COLOR_TABLE = 'aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,blanchedalmond:ffebcd,blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed,cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9,darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f,darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969,dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700,goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0,khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff,lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa,lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6,magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371,mediumslateblue:7b68ee,mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1,moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6,palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd,powderblue:b0e0e6,purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460,seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa,springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff,whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32';

function namedColor(name) {
  if (!NAMED_COLORS) {
    NAMED_COLORS = Object.create(null);
    NAMED_COLOR_TABLE.split(',').forEach(function (entry) {
      var parts = entry.split(':');
      NAMED_COLORS[parts[0]] = parts[1];
    });
  }
  return NAMED_COLORS[name] || null;
}

// Parses CSS colors for interpolation; Canvas itself receives the source
// strings unchanged whenever no interpolation is needed.
function parseColor(value) {
  if (typeof value !== 'string') return null;
  var cached = colorCache.get(value);
  if (cached !== undefined) return cached;
  var text = value.trim().toLowerCase();
  var result = null;
  var match;
  if (text === 'transparent') result = [0, 0, 0, 0];
  else if (/^[a-z]+$/.test(text) && namedColor(text)) text = '#' + namedColor(text);
  if (result) { /* transparent */ }
  else if ((match = /^#([0-9a-f]{3,8})$/.exec(text)) && match[1].length !== 5 && match[1].length !== 7) {
    var hex = match[1];
    var short = hex.length < 5;
    var channel = function (index) {
      return short ? parseInt(hex[index] + hex[index], 16) : parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    };
    result = [channel(0), channel(1), channel(2), hex.length === 4 || hex.length === 8 ? channel(3) / 255 : 1];
  } else if ((match = /^(rgb|hsl)a?\(([^)]*)\)$/.exec(text))) {
    var parts = match[2].split(/[\s,\/]+/).filter(Boolean).map(function (part) {
      return part.slice(-1) === '%' ? parseFloat(part) / 100 * (match[1] === 'rgb' ? 255 : 1) : parseFloat(part);
    });
    if (parts.length >= 3 && parts.every(isFinite)) {
      var alpha = parts.length > 3 ? clamp(parts[3] > 1 && /%\s*\)?$/.test(match[2]) ? parts[3] / 255 : parts[3], 0, 1) : 1;
      if (match[1] === 'rgb') result = [parts[0], parts[1], parts[2], alpha];
      else {
        var h = ((parts[0] % 360) + 360) % 360 / 360;
        var s = clamp(parts[1], 0, 1);
        var l = clamp(parts[2], 0, 1);
        var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        var p = 2 * l - q;
        var hue = function (t) {
          t = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
          return 255 * (t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p);
        };
        result = [hue(h + 1 / 3), hue(h), hue(h - 1 / 3), alpha];
      }
    }
  }
  if (colorCache.size > 512) colorCache.clear();
  colorCache.set(value, result);
  return result;
}

function interpolateValue(a, b, t) {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.map(function (value, index) { return interpolateValue(value, b[index], t); });
  }
  var from = parseColor(a);
  var to = parseColor(b);
  if (from && to) {
    return 'rgba(' + Math.round(from[0] + (to[0] - from[0]) * t) + ',' + Math.round(from[1] + (to[1] - from[1]) * t) + ',' +
      Math.round(from[2] + (to[2] - from[2]) * t) + ',' + +(from[3] + (to[3] - from[3]) * t).toFixed(3) + ')';
  }
  return t < 0.5 ? a : b;
}

function stopsOf(expression, first, depth, scope) {
  var stops = [];
  var outputs = [];
  for (var i = first; i < expression.length; i += 2) {
    if (typeof expression[i] !== 'number' || (stops.length && expression[i] <= stops[stops.length - 1])) {
      throw styleError(expression[0] + ' stops must be ascending numbers');
    }
    stops.push(expression[i]);
    outputs.push(compileExpression(expression[i + 1], depth, scope));
  }
  if (!stops.length) throw styleError(expression[0] + ' needs at least one stop');
  return { stops: stops, outputs: outputs };
}

function stopIndex(stops, value) {
  var index = 0;
  while (index + 1 < stops.length && stops[index + 1] <= value) index++;
  return index;
}

var OPERATORS = {
  literal: function (expression) { return constantNode(expression[1]); },
  get: function (expression, depth, scope) {
    if (expression.length === 3) {
      var key = compileExpression(expression[1], depth, scope);
      var object = compileExpression(expression[2], depth, scope);
      return combine(function (ctx) {
        var target = object.fn(ctx);
        var value = target && typeof target === 'object' ? target[toText(key.fn(ctx))] : undefined;
        return value === undefined ? null : value;
      }, [key, object]);
    }
    if (expression.length !== 2 || typeof expression[1] !== 'string') throw styleError('get needs one literal property name');
    var name = expression[1];
    return combine(function (ctx) {
      var value = prop(ctx.feature, name);
      return value === undefined ? null : value;
    }, [], false, name);
  },
  has: function (expression) {
    if (expression.length !== 2 || typeof expression[1] !== 'string') throw styleError('has needs one literal property name');
    var name = expression[1];
    return combine(function (ctx) { return hasProp(ctx.feature, name); }, [], false, name);
  },
  id: function () { return combine(function (ctx) { return ctx.feature.id == null ? null : ctx.feature.id; }, [], false, '$id'); },
  // A feature's state from setFeatureState(); features group by state.
  'feature-state': function (expression, depth, scope) {
    var key = compileExpression(expression[1], depth, scope);
    return combine(function (ctx) {
      var state = ctx.feature && ctx.feature._state;
      var value = state ? state[toText(key.fn(ctx))] : undefined;
      return value === undefined ? null : value;
    }, [key], false, '$state');
  },
  'geometry-type': function () { return combine(function (ctx) { return GEOMETRY_TYPES[ctx.feature.type]; }, [], false, '$type'); },
  zoom: function () { return combine(function (ctx) { return ctx.zoom; }, [], true); },
  // `let` bindings are pure, so `var` can substitute the bound expression.
  let: function (expression, depth, scope) {
    var inner = Object.create(scope || null);
    for (var i = 1; i < expression.length - 1; i += 2) {
      if (typeof expression[i] !== 'string') throw styleError('let needs variable names');
      inner[expression[i]] = compileExpression(expression[i + 1], depth, scope);
    }
    return compileExpression(expression[expression.length - 1], depth, inner);
  },
  var: function (expression, depth, scope) {
    if (!scope || !(expression[1] in scope)) throw styleError('unknown variable ' + String(expression[1]));
    return scope[expression[1]];
  },
  coalesce: function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      for (var i = 0; i < args.length; i++) {
        var value = args[i].fn(ctx);
        if (value != null) return value;
      }
      return null;
    }, args);
  },
  case: function (expression, depth, scope) {
    if (expression.length < 4 || expression.length % 2) throw styleError('case needs condition/output pairs and a fallback');
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      for (var i = 0; i < args.length - 1; i += 2) if (args[i].fn(ctx) === true) return args[i + 1].fn(ctx);
      return args[args.length - 1].fn(ctx);
    }, args);
  },
  match: function (expression, depth, scope) {
    if (expression.length < 5 || !(expression.length % 2)) throw styleError('match needs label/output pairs and a fallback');
    var input = compileExpression(expression[1], depth, scope);
    var outputs = [];
    var table = new Map();
    for (var i = 2; i < expression.length - 1; i += 2) {
      var labels = Array.isArray(expression[i]) ? expression[i] : [expression[i]];
      var index = outputs.push(compileExpression(expression[i + 1], depth, scope)) - 1;
      for (var l = 0; l < labels.length; l++) {
        if (typeof labels[l] !== 'string' && typeof labels[l] !== 'number') throw styleError('match labels must be strings or numbers');
        if (!table.has(labels[l])) table.set(labels[l], index);
      }
    }
    var fallback = compileExpression(expression[expression.length - 1], depth, scope);
    return combine(function (ctx) {
      var index = table.get(input.fn(ctx));
      return (index === undefined ? fallback : outputs[index]).fn(ctx);
    }, [input, fallback].concat(outputs));
  },
  interpolate: function (expression, depth, scope) {
    var curve = expression[1];
    var base = 1;
    if (!Array.isArray(curve)) throw styleError('interpolate needs an interpolation type');
    if (curve[0] === 'exponential') base = +curve[1];
    else if (curve[0] !== 'linear' && curve[0] !== 'cubic-bezier') throw styleError('unsupported interpolation ' + String(curve[0]));
    if (!(base > 0)) throw styleError('exponential interpolation needs a positive base');
    var input = compileExpression(expression[2], depth, scope);
    var table = stopsOf(expression, 3, depth, scope);
    var stops = table.stops;
    var outputs = table.outputs;
    var node = combine(function (ctx) {
      var value = input.fn(ctx);
      if (typeof value !== 'number') return null;
      var index = stopIndex(stops, value);
      if (value <= stops[0] || index === stops.length - 1) return outputs[index].fn(ctx);
      var range = stops[index + 1] - stops[index];
      var progress = value - stops[index];
      var t = base === 1 ? progress / range : (Math.pow(base, progress) - 1) / (Math.pow(base, range) - 1);
      return interpolateValue(outputs[index].fn(ctx), outputs[index + 1].fn(ctx), t);
    }, [input].concat(outputs));
    // Colour reliefs sample the curve at its stops.
    node.curve = { input: input, stops: stops, step: false };
    return node;
  },
  step: function (expression, depth, scope) {
    var input = compileExpression(expression[1], depth, scope);
    var first = compileExpression(expression[2], depth, scope);
    var table = stopsOf(expression, 3, depth, scope);
    var node = combine(function (ctx) {
      var value = input.fn(ctx);
      if (typeof value !== 'number' || value < table.stops[0]) return first.fn(ctx);
      return table.outputs[stopIndex(table.stops, value)].fn(ctx);
    }, [input, first].concat(table.outputs));
    node.curve = { input: input, stops: table.stops, step: true };
    return node;
  },
  '==': comparison(function (a, b) { return a === b; }),
  '!=': comparison(function (a, b) { return a !== b; }),
  '<': ordered(function (a, b) { return a < b; }),
  '<=': ordered(function (a, b) { return a <= b; }),
  '>': ordered(function (a, b) { return a > b; }),
  '>=': ordered(function (a, b) { return a >= b; }),
  '!': function (expression, depth, scope) {
    var arg = compileCondition(expression[1], depth, scope);
    return combine(function (ctx) { return arg.fn(ctx) !== true; }, [arg]);
  },
  all: function (expression, depth, scope) {
    var args = [];
    for (var i = 1; i < expression.length; i++) args.push(compileCondition(expression[i], depth, scope));
    return combine(function (ctx) {
      for (var i = 0; i < args.length; i++) if (args[i].fn(ctx) !== true) return false;
      return true;
    }, args);
  },
  any: function (expression, depth, scope) {
    var args = [];
    for (var i = 1; i < expression.length; i++) args.push(compileCondition(expression[i], depth, scope));
    return combine(function (ctx) {
      for (var i = 0; i < args.length; i++) if (args[i].fn(ctx) === true) return true;
      return false;
    }, args);
  },
  in: function (expression, depth, scope) {
    var needle = compileExpression(expression[1], depth, scope);
    var haystack = compileExpression(expression[2], depth, scope);
    return combine(function (ctx) {
      var list = haystack.fn(ctx);
      var value = needle.fn(ctx);
      if (Array.isArray(list)) return list.indexOf(value) >= 0;
      return typeof list === 'string' && list.indexOf(toText(value)) >= 0;
    }, [needle, haystack]);
  },
  number: assertion('number'),
  string: assertion('string'),
  boolean: assertion('boolean'),
  'to-number': function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      for (var i = 0; i < args.length; i++) {
        var value = toNumber(args[i].fn(ctx));
        if (value !== null) return value;
      }
      return null;
    }, args);
  },
  'to-string': unary(toText),
  // A resolved image is its name here; the renderer looks it up.
  image: unary(toText),
  'to-boolean': unary(function (value) { return !!value && value === value; }),
  'to-color': unary(function (value) { return typeof value === 'string' ? value : null; }),
  concat: function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      var text = '';
      for (var i = 0; i < args.length; i++) text += toText(args[i].fn(ctx));
      return text;
    }, args);
  },
  upcase: unary(function (value) { return toText(value).toUpperCase(); }),
  downcase: unary(function (value) { return toText(value).toLowerCase(); }),
  length: unary(function (value) { return value != null && typeof value.length === 'number' ? value.length : null; }),
  '+': arithmetic(function (values) { return values.reduce(function (sum, value) { return sum + value; }, 0); }),
  '*': arithmetic(function (values) { return values.reduce(function (product, value) { return product * value; }, 1); }),
  '-': arithmetic(function (values) { return values.length === 1 ? -values[0] : values[0] - values[1]; }),
  '/': arithmetic(function (values) { return values[0] / values[1]; }),
  '%': arithmetic(function (values) { return values[0] % values[1]; }),
  '^': arithmetic(function (values) { return Math.pow(values[0], values[1]); }),
  min: arithmetic(function (values) { return Math.min.apply(Math, values); }),
  max: arithmetic(function (values) { return Math.max.apply(Math, values); }),
  round: mathUnary(function (value) { return value < 0 ? -Math.round(-value) : Math.round(value); }),
  floor: mathUnary(Math.floor),
  ceil: mathUnary(Math.ceil),
  abs: mathUnary(Math.abs),
  sqrt: mathUnary(Math.sqrt),
  ln: mathUnary(Math.log),
  log10: mathUnary(function (value) { return Math.log(value) / Math.LN10; }),
  log2: mathUnary(function (value) { return Math.log(value) / Math.LN2; }),
  pi: function () { return constantNode(Math.PI); },
  e: function () { return constantNode(Math.E); },
  sin: mathUnary(Math.sin),
  cos: mathUnary(Math.cos),
  tan: mathUnary(Math.tan),
  asin: mathUnary(Math.asin),
  acos: mathUnary(Math.acos),
  atan: mathUnary(Math.atan),
  rgb: colorExpression(false),
  rgba: colorExpression(true),
  'to-rgba': unary(function (value) {
    var rgba = parseColor(value);
    return rgba ? rgba.slice() : null;
  }),
  at: function (expression, depth, scope) {
    var index = compileExpression(expression[1], depth, scope);
    var list = compileExpression(expression[2], depth, scope);
    return combine(function (ctx) {
      var array = list.fn(ctx);
      var i = index.fn(ctx);
      return Array.isArray(array) && typeof i === 'number' && i >= 0 && i < array.length ? array[Math.floor(i)] : null;
    }, [index, list]);
  },
  'index-of': function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      var haystack = args[1].fn(ctx);
      var from = args[2] ? toNumber(args[2].fn(ctx)) || 0 : 0;
      if (Array.isArray(haystack)) return haystack.indexOf(args[0].fn(ctx), from);
      return typeof haystack === 'string' ? haystack.indexOf(toText(args[0].fn(ctx)), from) : -1;
    }, args);
  },
  slice: function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      var input = args[0].fn(ctx);
      if (!Array.isArray(input) && typeof input !== 'string') return null;
      var start = toNumber(args[1].fn(ctx)) || 0;
      return args[2] ? input.slice(start, toNumber(args[2].fn(ctx))) : input.slice(start);
    }, args);
  },
  array: function (expression, depth, scope) {
    var value = compileExpression(expression[expression.length - 1], depth, scope);
    return combine(function (ctx) {
      var result = value.fn(ctx);
      return Array.isArray(result) ? result : null;
    }, [value]);
  },
  object: assertion('object'),
  typeof: unary(function (value) {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'string' && parseColor(value)) return 'string';
    return typeof value;
  }),
  properties: function () {
    return combine(function (ctx) { return ctx.feature && ctx.feature.properties ? ctx.feature.properties : {}; }, [], false, '$properties');
  },
  // Rich text: sections keep their text; fonts, scales and colours of
  // individual sections are approximated by the layer's own.
  format: function (expression, depth, scope) {
    var parts = [];
    for (var i = 1; i < expression.length; i++) {
      var item = expression[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) continue;
      parts.push(compileExpression(item, depth, scope));
    }
    return combine(function (ctx) {
      var text = '';
      for (var p = 0; p < parts.length; p++) text += toText(parts[p].fn(ctx));
      return text;
    }, parts);
  },
  'number-format': function (expression, depth, scope) {
    var value = compileExpression(expression[1], depth, scope);
    var settings = expression[2] && typeof expression[2] === 'object' ? expression[2] : {};
    var locale = typeof settings.locale === 'string' ? settings.locale : undefined;
    var format = {};
    if (typeof settings.currency === 'string') { format.style = 'currency'; format.currency = settings.currency; }
    if (typeof settings['min-fraction-digits'] === 'number') format.minimumFractionDigits = settings['min-fraction-digits'];
    if (typeof settings['max-fraction-digits'] === 'number') format.maximumFractionDigits = settings['max-fraction-digits'];
    return combine(function (ctx) {
      var number = toNumber(value.fn(ctx));
      if (number === null) return null;
      try { return new Intl.NumberFormat(locale, format).format(number); } catch (error) { return String(number); }
    }, [value]);
  },
  'interpolate-hcl': function (expression, depth, scope) { return OPERATORS.interpolate(expression, depth, scope); },
  'interpolate-lab': function (expression, depth, scope) { return OPERATORS.interpolate(expression, depth, scope); },
  collator: function () { return constantNode({ collator: true }); },
  'resolved-locale': function () {
    return constantNode(root.navigator && root.navigator.language ? root.navigator.language : 'en');
  },
  'is-supported-script': function () { return constantNode(true); },
  // Contexts this renderer does not evaluate per pixel.
  'line-progress': function () { return constantNode(0); },
  accumulated: function () { return constantNode(null); },
  // The density a heatmap colours; '$density' keeps it from being folded.
  'heatmap-density': function () { return combine(function (ctx) { return ctx.heatmapDensity || 0; }, [], false, '$density'); },
  // The elevation a colour relief colours (likewise kept unfolded).
  elevation: function () { return combine(function (ctx) { return ctx.elevation || 0; }, [], false, '$elevation'); },
  'global-state': function () { return constantNode(null); }
};

function colorExpression(alpha) {
  return function (expression, depth, scope) {
    var args = compileAll(expression.slice(1), depth, scope);
    return combine(function (ctx) {
      var values = [];
      for (var i = 0; i < args.length; i++) {
        var value = number(args[i].fn(ctx));
        if (value === null) return null;
        values.push(value);
      }
      var a = alpha && values.length > 3 ? clamp(values[3], 0, 1) : 1;
      return 'rgba(' + Math.round(clamp(values[0], 0, 255)) + ',' + Math.round(clamp(values[1], 0, 255)) + ',' + Math.round(clamp(values[2], 0, 255)) + ',' + a + ')';
    }, args);
  };
}

function isExpression(value) {
  return Array.isArray(value) && typeof value[0] === 'string' && own(OPERATORS, value[0]);
}

function compileExpression(value, depth, scope) {
  depth = (depth || 0) + 1;
  if (depth > 64) throw styleError('expression is nested too deeply');
  if (!Array.isArray(value)) {
    if (value && typeof value === 'object') throw styleError('object values need a literal expression');
    return constantNode(value);
  }
  if (!isExpression(value)) throw styleError('unsupported expression ' + String(value[0]));
  return OPERATORS[value[0]](value, depth, scope);
}

// MapLibre's rule for telling expression filters from legacy filters.
function isExpressionFilter(filter) {
  if (filter === true || filter === false) return true;
  if (!Array.isArray(filter) || !filter.length) return false;
  switch (filter[0]) {
    case 'has': return filter.length >= 2 && filter[1] !== '$id' && filter[1] !== '$type';
    case 'in': return filter.length >= 3 && (typeof filter[1] !== 'string' || Array.isArray(filter[2]));
    case '!in': case '!has': case 'none': return false;
    case '==': case '!=': case '>': case '>=': case '<': case '<=':
      return filter.length !== 3 || Array.isArray(filter[1]) || Array.isArray(filter[2]);
    case 'any': case 'all':
      for (var i = 1; i < filter.length; i++) if (!isExpressionFilter(filter[i]) && typeof filter[i] !== 'boolean') return false;
      return true;
    default: return true;
  }
}

function legacyGetter(key) {
  if (typeof key !== 'string') throw styleError('legacy filters need a property name');
  return compileExpression(key === '$type' ? ['geometry-type'] : key === '$id' ? ['id'] : ['get', key]);
}

function compileLegacyFilter(filter, depth, scope) {
  var operator = filter[0];
  var i;
  var args = [];
  if (operator === 'all' || operator === 'any' || operator === 'none') {
    for (i = 1; i < filter.length; i++) args.push(compileCondition(filter[i], depth, scope));
    return combine(function (ctx) {
      for (var i = 0; i < args.length; i++) {
        var passed = args[i].fn(ctx) === true;
        if (operator === 'all' ? !passed : passed) return operator === 'any';
      }
      return operator !== 'any';
    }, args);
  }
  var getter = legacyGetter(filter[1]);
  if (operator === 'has' || operator === '!has') {
    var key = filter[1];
    var present = key === '$type' ? constantNode(true) : key === '$id' ? getter : compileExpression(['has', key]);
    return combine(function (ctx) { return (key === '$id' ? present.fn(ctx) != null : present.fn(ctx) === true) === (operator === 'has'); }, [present]);
  }
  if (operator === 'in' || operator === '!in') {
    var values = filter.slice(2);
    return combine(function (ctx) { return (values.indexOf(getter.fn(ctx)) >= 0) === (operator === 'in'); }, [getter]);
  }
  if (filter.length !== 3) throw styleError('unsupported filter ' + String(operator));
  var expected = filter[2];
  var test = operator === '==' ? function (value) { return value === expected; }
    : operator === '!=' ? function (value) { return value !== expected; }
      : /^[<>]=?$/.test(operator) ? function (value) {
        return typeof value === typeof expected && legacyCompare(operator, value, expected);
      } : null;
  if (!test) throw styleError('unsupported filter operator ' + String(operator));
  return combine(function (ctx) { return test(getter.fn(ctx)); }, [getter]);
}

function legacyCompare(operator, a, b) {
  if (typeof a !== 'number' && typeof a !== 'string') return false;
  return operator === '<' ? a < b : operator === '<=' ? a <= b : operator === '>' ? a > b : a >= b;
}

function compileCondition(filter, depth, scope) {
  if (filter === true || filter === false) return constantNode(filter);
  if (!Array.isArray(filter) || !filter.length) throw styleError('filter must be an array');
  return isExpressionFilter(filter) ? compileExpression(filter, depth, scope) : compileLegacyFilter(filter, depth, scope);
}

// Legacy property functions ({ stops, base, property, type }).
// Legacy "{name}" tokens in text-field and icon-image strings.
function tokenExpression(value) {
  if (typeof value !== 'string' || !/\{[^}]+\}/.test(value)) return value;
  var parts = ['concat'];
  value.replace(/\{([^}]+)\}|([^{]+)/g, function (whole, token, text) {
    parts.push(token ? ['coalesce', ['get', token], ''] : text);
    return whole;
  });
  return parts;
}

function functionExpression(value, tokens) {
  var type = value.type;
  // Like MapLibre, functions with values that cannot be interpolated
  // (strings other than colours, booleans) default to intervals.
  if (!type) {
    var smooth = (value.stops || []).every(function (stop) {
      var output = Array.isArray(stop) ? stop[1] : null;
      return typeof output === 'number' || (typeof output === 'string' && !!parseColor(output)) ||
        (Array.isArray(output) && output.every(function (entry) { return typeof entry === 'number'; }));
    });
    type = smooth ? 'exponential' : 'interval';
  }
  var input = value.property ? ['get', value.property] : ['zoom'];
  var stops = value.stops || [];
  var result;
  var i;
  if (type === 'identity') return value.property ? ['coalesce', input, value['default'] == null ? null : ['literal', value['default']]] : ['literal', value['default']];
  if (!Array.isArray(stops) || !stops.length || stops.some(function (stop) { return !Array.isArray(stop) || stop.length !== 2 || (stop[0] && typeof stop[0] === 'object'); })) {
    throw styleError('unsupported property function');
  }
  var output = function (stop) { return Array.isArray(stop[1]) ? ['literal', stop[1]] : tokens ? tokenExpression(stop[1]) : stop[1]; };
  var fallback = value['default'] == null ? null : (Array.isArray(value['default']) ? ['literal', value['default']] : value['default']);
  if (type === 'categorical') {
    result = ['match', input];
    for (i = 0; i < stops.length; i++) result.push(stops[i][0], output(stops[i]));
    result.push(fallback);
    return result;
  }
  if (type === 'interval') {
    result = ['step', input, output(stops[0])];
    for (i = 1; i < stops.length; i++) result.push(stops[i][0], output(stops[i]));
    return result;
  }
  result = ['interpolate', value.base && value.base !== 1 ? ['exponential', value.base] : ['linear'], input];
  for (i = 0; i < stops.length; i++) result.push(stops[i][0], output(stops[i]));
  return result;
}

// Array-valued properties accept bare arrays as literals.
var ARRAY_PROPERTIES = { 'text-font': true, 'text-offset': true, 'line-dasharray': true, 'text-variable-anchor': true, 'icon-offset': true, 'icon-text-fit-padding': true, 'fill-translate': true, 'line-translate': true };

function compileProperty(name, value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (!Array.isArray(value.stops) && value.type !== 'identity') throw styleError('object values need a literal expression (' + name + ')');
    value = functionExpression(value, name === 'text-field' || name === 'icon-image');
  }
  if (Array.isArray(value) && ARRAY_PROPERTIES[name] && !isExpression(value)) return constantNode(value);
  if (name === 'text-field' || name === 'icon-image') value = tokenExpression(value);
  return compileExpression(value);
}

export { styleError, compileCondition, compileProperty, toNumber, parseColor, compileExpression, GEOMETRY_TYPES, number, isExpression, constantNode };
