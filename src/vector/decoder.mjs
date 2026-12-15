import { vectorError, root, own, positiveInteger } from './util.mjs';

var textDecoder = root.TextDecoder ? new root.TextDecoder('utf-8') : null;
function decodeText(bytes) {
  if (textDecoder) return textDecoder.decode(bytes);
  var result = '';
  for (var i = 0; i < bytes.length; i++) result += String.fromCharCode(bytes[i]);
  return result;
}

function Reader(bytes) {
  this.bytes = bytes;
  this.pos = 0;
  this.end = bytes.length;
}

Reader.prototype.varint = function () {
  // Most tags fit in one byte and common tile coordinates fit in two.
  var at = this.pos, bytes = this.bytes;
  if (at < this.end && bytes[at] < 128) return bytes[this.pos++];
  if (at + 1 < this.end && bytes[at + 1] < 128) {
    this.pos += 2;
    return (bytes[at] & 127) | (bytes[at + 1] << 7);
  }
  var value = 0;
  var multiplier = 1;
  var byte;
  for (var i = 0; i < 10; i++) {
    if (this.pos >= this.end) throw vectorError('truncated varint');
    byte = this.bytes[this.pos++];
    value += (byte & 127) * multiplier;
    if (value > 9007199254740991) {
      throw vectorError('integer exceeds the safe JavaScript range');
    }
    if (!(byte & 128)) return value;
    multiplier *= 128;
  }
  throw vectorError('invalid varint');
};

// Seven protobuf bytes carry only 49 bits. Decode common IDs and values
// exactly as Numbers. Only the eighth byte can require a BigInt accumulator.
Reader.prototype.varint64 = function () {
  if (typeof BigInt !== 'function') return this.varint();
  var value = 0, factor = 1;
  for (var i = 0; i < 7; i++) {
    if (this.pos >= this.end) throw vectorError('truncated varint');
    var byte = this.bytes[this.pos++];
    value += (byte & 127) * factor;
    if (byte < 128) return value;
    factor *= 128;
  }
  var wide = BigInt(value);
  for (; i < 10; i++) {
    if (this.pos >= this.end) throw vectorError('truncated varint');
    byte = this.bytes[this.pos++];
    wide |= BigInt(byte & 127) << BigInt(7 * i);
    if (byte < 128) return wide;
  }
  throw vectorError('invalid varint');
};

// Reads a length-delimited header and returns the field's end offset.
Reader.prototype.lengthEnd = function () {
  var length = this.varint();
  if (!isFinite(length) || length < 0 || length > this.end - this.pos) {
    throw vectorError('invalid protobuf length');
  }
  return this.pos + length;
};

Reader.prototype.bytesValue = function () {
  var end = this.lengthEnd();
  var value = this.bytes.subarray(this.pos, end);
  this.pos = end;
  return value;
};

Reader.prototype.fixed = function (length) {
  if (this.pos + length > this.end) throw vectorError('truncated fixed field');
  var value = this.bytes.subarray(this.pos, this.pos + length);
  this.pos += length;
  return value;
};

Reader.prototype.skip = function (wire) {
  if (wire === 0) this.varint();
  else if (wire === 1) this.fixed(8);
  else if (wire === 2) this.bytesValue();
  else if (wire === 5) this.fixed(4);
  else throw vectorError('unsupported protobuf wire type ' + wire);
};

// Packed varints are read through the tile's single reader with a narrowed
// end, so a value can never run past its field and no sub-reader is
// allocated per feature. `base` makes the limit aggregate across repeated
// packed fields; `bounds` checks alternating key/value tag indexes.
function readPacked(reader, target, base, limit, bounds) {
  var end = reader.lengthEnd();
  var outer = reader.end;
  reader.end = end;
  while (reader.pos < end) {
    if (target.length - base >= limit) throw vectorError('packed field is too large');
    var value = reader.varint();
    if (bounds && value >= bounds[(target.length - base) % 2]) {
      throw vectorError('feature tag index is out of bounds');
    }
    target.push(value);
  }
  reader.end = outer;
}

// A growable typed array: a layer's coordinates, tag indexes and ring
// offsets live in three compact arrays instead of one Array per vertex.
function Growable(Type) {
  this.Type = Type;
  this.array = new Type(256);
  this.length = 0;
}

Growable.prototype.push = function (value) {
  if (this.length === this.array.length) {
    var next = new this.Type(this.length * 2);
    next.set(this.array);
    this.array = next;
  }
  this.array[this.length++] = value;
};

function zigZag(value) {
  if (value <= 0xffffffff) return (value >>> 1) ^ -(value & 1);
  return value % 2 ? -(value + 1) / 2 : value / 2;
}

function safeInteger(value) {
  if (typeof value !== 'bigint') return value;
  var maximum = BigInt(9007199254740991);
  return value >= -maximum && value <= maximum ? Number(value) : value;
}

function signedInteger(reader) {
  var value = reader.varint64();
  if (typeof value !== 'bigint') return value;
  var sign = BigInt(1) << BigInt(63);
  var range = BigInt(1) << BigInt(64);
  return safeInteger(value & sign ? value - range : value);
}

function zigZagInteger(reader) {
  var value = reader.varint64();
  if (typeof value !== 'bigint') return zigZag(value);
  return safeInteger((value >> BigInt(1)) ^ -(value & BigInt(1)));
}

// Protobuf tags are field * 8 + wire type. Compare the full tag so a
// field with a mismatched wire type still follows the unknown-field path.
function decodeValue(bytes) {
  var reader = new Reader(bytes);
  var value = null;
  while (reader.pos < reader.end) {
    var tag = reader.varint();
    if (tag === 1 * 8 + 2) value = decodeText(reader.bytesValue());
    else if (tag === 2 * 8 + 5) value = new DataView(reader.fixed(4).buffer, reader.bytes.byteOffset + reader.pos - 4, 4).getFloat32(0, true);
    else if (tag === 3 * 8 + 1) value = new DataView(reader.fixed(8).buffer, reader.bytes.byteOffset + reader.pos - 8, 8).getFloat64(0, true);
    else if (tag === 4 * 8 + 0) value = signedInteger(reader);
    else if (tag === 5 * 8 + 0) value = safeInteger(reader.varint64());
    else if (tag === 6 * 8 + 0) value = zigZagInteger(reader);
    else if (tag === 7 * 8 + 0) value = !!reader.varint();
    else reader.skip(tag % 8);
  }
  return value;
}

function decodeGeometry(type, store) {
  var commands = store.commands.array;
  var length = store.commands.length;
  var x = 0;
  var y = 0;
  var index = 0;
  var open = false;
  var coords = store.coords;
  while (index < length) {
    var command = commands[index++];
    var id = command % 8;
    var count = Math.floor(command / 8);
    if (!count) throw vectorError('geometry command has no count');
    if (id === 1 || id === 2) {
      if (id === 2 && (!open || type === 1)) throw vectorError('LineTo before MoveTo');
      if (index + 2 * count > length) {
        throw vectorError('truncated ' + (id === 1 ? 'MoveTo' : 'LineTo') + ' command');
      }
      for (var i = 0; i < count; i++) {
        x += zigZag(commands[index++]);
        y += zigZag(commands[index++]);
        // Every MoveTo starts a part: a ring, a line or a single point.
        if (id === 1) store.parts.push(coords.length / 2);
        coords.push(x);
        coords.push(y);
      }
      open = true;
    } else if (id === 7) {
      if (!open || type !== 3) throw vectorError('unexpected ClosePath command');
    } else {
      throw vectorError('unsupported geometry command ' + id);
    }
  }
}

// Decoded features keep geometry and tags in their layer's shared typed
// arrays: a dense city tile needs a few MiB instead of tens of MiB of
// per-vertex Arrays. `properties` and the nested `geometry` arrays of the
// public shape are only built when a caller actually reads them.
function VectorFeature(layer, id, type, tagStart, tagEnd, partStart, partEnd) {
  this.id = id;
  this.type = type;
  this._layer = layer;
  this._tagStart = tagStart;
  this._tagEnd = tagEnd;
  this._partStart = partStart;
  this._partEnd = partEnd;
  this._properties = null;
  this._geometry = null;
}

Object.defineProperty(VectorFeature.prototype, 'properties', {
  get: function () {
    if (!this._properties) {
      var layer = this._layer;
      var properties = Object.create(null);
      for (var i = this._tagStart; i < this._tagEnd; i += 2) {
        properties[layer.keys[layer.tags[i]]] = layer.values[layer.tags[i + 1]];
      }
      this._properties = properties;
    }
    return this._properties;
  },
  set: function (value) { this._properties = value; }
});

Object.defineProperty(VectorFeature.prototype, 'geometry', {
  get: function () {
    if (!this._geometry) {
      var layer = this._layer;
      var geometry = [];
      for (var p = this._partStart; p < this._partEnd; p++) {
        var part = [];
        for (var i = layer.parts[p]; i < layer.parts[p + 1]; i++) part.push([layer.coords[2 * i], layer.coords[2 * i + 1]]);
        if (this.type === 3) part.closed = true;
        geometry.push(part);
      }
      this._geometry = geometry;
    }
    return this._geometry;
  },
  set: function (value) { this._geometry = value; }
});

VectorFeature.prototype.toJSON = function () {
  return { id: this.id, type: this.type, properties: this.properties, geometry: this.geometry };
};

// Filters and style values read single properties by comparing key indexes
// in the shared tag array, without building a properties object.
function prop(feature, key) {
  var layer = feature._layer;
  if (!layer || feature._properties || layer.duplicateKeys) return feature.properties[key];
  var index = layer.keyIndex[key];
  var value;
  if (index === undefined) return value;
  for (var i = feature._tagStart; i < feature._tagEnd; i += 2) {
    if (layer.tags[i] === index) value = layer.values[layer.tags[i + 1]];
  }
  return value;
}

// Read one tag directly, without materialising all properties on MVTs.
export function promote(feature, key) {
  const value = prop(feature, key);
  if (typeof value === 'string' || typeof value === 'bigint' || Number.isFinite(value)) feature.id = value;
}

function hasProp(feature, key) {
  var layer = feature._layer;
  if (!layer || feature._properties || layer.duplicateKeys) return own(feature.properties, key);
  var index = layer.keyIndex[key];
  if (index === undefined) return false;
  for (var i = feature._tagStart; i < feature._tagEnd; i += 2) if (layer.tags[i] === index) return true;
  return false;
}

function decodeFeature(reader, end, layer, store, limits) {
  var id = null;
  var type = 0;
  var tagStart = store.tags.length;
  var commands = store.commands;
  commands.length = 0;
  var outer = reader.end;
  reader.end = end;
  while (reader.pos < end) {
    var tag = reader.varint();
    if (tag === 1 * 8 + 0) id = safeInteger(reader.varint64());
    else if (tag === 2 * 8 + 2) readPacked(reader, store.tags, tagStart, limits.maxTags, store.bounds);
    else if (tag === 3 * 8 + 0) type = reader.varint();
    else if (tag === 4 * 8 + 2) readPacked(reader, commands, 0, limits.maxCommands);
    else reader.skip(tag % 8);
  }
  reader.end = outer;
  if (type < 1 || type > 3) throw vectorError('unsupported feature geometry type');
  if ((store.tags.length - tagStart) % 2) throw vectorError('feature tags are not pairs');
  var partStart = store.parts.length;
  decodeGeometry(type, store);
  return new VectorFeature(layer, id, type, tagStart, store.tags.length, partStart, store.parts.length);
}

function decodeLayer(reader, end, limits) {
  var name = null;
  var ranges = [];
  var keys = [];
  var values = [];
  var extent = 4096;
  var version = null;
  var outer = reader.end;
  reader.end = end;
  while (reader.pos < end) {
    var tag = reader.varint();
    if (tag === 1 * 8 + 2) name = decodeText(reader.bytesValue());
    else if (tag === 2 * 8 + 2) {
      if (ranges.length / 2 >= limits.maxFeatures) throw vectorError('tile has too many features');
      var featureEnd = reader.lengthEnd();
      // Features may precede keys/values in the message: decode them after.
      ranges.push(reader.pos, featureEnd);
      reader.pos = featureEnd;
    } else if (tag === 3 * 8 + 2) keys.push(decodeText(reader.bytesValue()));
    else if (tag === 4 * 8 + 2) values.push(decodeValue(reader.bytesValue()));
    else if (tag === 5 * 8 + 0) extent = reader.varint();
    else if (tag === 15 * 8 + 0) version = reader.varint();
    else reader.skip(tag % 8);
  }
  if (!name) throw vectorError('MVT layer has no name');
  if (version !== 2) throw vectorError('only MVT version 2 is supported');
  if (!isFinite(extent) || extent < 1) throw vectorError('invalid MVT layer extent');
  var layer = newLayer(name, extent, version, keys, values);
  // Reuse the backing buffer across features, including split command
  // fields. Float64 keeps out-of-range commands intact for validation.
  var store = { bounds: [keys.length, values.length], commands: new Growable(Float64Array),
    tags: new Growable(Uint32Array), parts: new Growable(Uint32Array), coords: new Growable(Int32Array) };
  for (var i = 0; i < ranges.length; i += 2) {
    if (limits.featureCount++ >= limits.maxFeatures) throw vectorError('tile has too many features');
    reader.pos = ranges[i];
    layer.features.push(decodeFeature(reader, ranges[i + 1], layer, store, limits));
  }
  // A final sentinel: part p always spans parts[p] .. parts[p + 1].
  store.parts.push(store.coords.length / 2);
  layer.tags = store.tags.array.slice(0, store.tags.length);
  layer.parts = store.parts.array.slice(0, store.parts.length);
  layer.coords = store.coords.array.slice(0, store.coords.length);
  reader.pos = end;
  reader.end = outer;
  return layer;
}

function newLayer(name, extent, version, keys, values) {
  var layer = {
    name: name, extent: extent, version: version, features: [], keys: keys, values: values,
    keyIndex: Object.create(null), duplicateKeys: false, tags: null, parts: null, coords: null
  };
  for (var k = 0; k < keys.length; k++) {
    if (own(layer.keyIndex, keys[k])) layer.duplicateKeys = true;
    else layer.keyIndex[keys[k]] = k;
  }
  return layer;
}
function limitsFor(options) {
  options = options || {};
  return {
    maxBytes: positiveInteger(options.maxTileBytes, 4 * 1024 * 1024, 64 * 1024 * 1024),
    maxLayers: positiveInteger(options.maxLayers, 64, 1024),
    maxFeatures: positiveInteger(options.maxFeatures, 20000, 500000),
    // Per feature. Coastlines and water at low zooms of planet tiles exceed
    // 200 000 commands; maxBytes already bounds a tile's total work.
    maxTags: positiveInteger(options.maxTags, 20000, 100000),
    maxCommands: positiveInteger(options.maxCommands, 2000000, 2000000),
    featureCount: 0
  };
}

function decodeMVT(input, options) {
  var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  var limits = limitsFor(options);
  if (bytes.length > limits.maxBytes) throw vectorError('tile exceeds maxTileBytes');
  var reader = new Reader(bytes);
  var layers = [];
  while (reader.pos < reader.end) {
    var tag = reader.varint();
    if (tag === 3 * 8 + 2) {
      if (layers.length >= limits.maxLayers) throw vectorError('tile has too many layers');
      layers.push(decodeLayer(reader, reader.lengthEnd(), limits));
    } else reader.skip(tag % 8);
  }
  return { layers: layers };
}

// Optional format add-ons can decode into a small, format-neutral tile
// shape. Keep conversion to the renderer's typed arrays here so style,
// query and worker paths continue to consume one internal representation.
function normalizeDecodedTile(value, options) {
  if (!value || !Array.isArray(value.layers)) throw vectorError('custom decoder must return { layers }');
  var limits = limitsFor(options);
  if (value.layers.length > limits.maxLayers) throw vectorError('tile has too many layers');
  var layers = [];
  for (var l = 0; l < value.layers.length; l++) {
    var source = value.layers[l];
    if (!source || typeof source.name !== 'string' || !source.name || !Array.isArray(source.features)) throw vectorError('custom decoder returned an invalid layer');
    var extent = +source.extent;
    if (!Number.isSafeInteger(extent) || extent < 1 || extent > 2147483647) throw vectorError('custom decoder returned an invalid extent');
    if (limits.featureCount + source.features.length > limits.maxFeatures) throw vectorError('tile has too many features');
    limits.featureCount += source.features.length;
    var layer = newLayer(source.name, extent, 2, [], []);
    var store = { parts: new Growable(Uint32Array), coords: new Growable(Int32Array) };
    var tagCount = 0;
    for (var f = 0; f < source.features.length; f++) {
      var item = source.features[f];
      if (!item || (item.type !== 1 && item.type !== 2 && item.type !== 3) || !Array.isArray(item.parts) || !item.parts.length) throw vectorError('custom decoder returned invalid feature geometry');
      if (item.id != null && typeof item.id !== 'string' && typeof item.id !== 'bigint' && (!Number.isSafeInteger(item.id) && !isFinite(item.id))) throw vectorError('custom decoder returned an invalid feature ID');
      var props = item.properties == null ? {} : item.properties;
      if (typeof props !== 'object' || Array.isArray(props)) throw vectorError('custom decoder returned invalid properties');
      for (var key in props) if (own(props, key) && props[key] != null) {
        var propValue = props[key];
        if (typeof propValue !== 'string' && typeof propValue !== 'boolean' && typeof propValue !== 'number') throw vectorError('custom decoder property values must be scalar');
        if (typeof propValue === 'number' && !isFinite(propValue)) throw vectorError('custom decoder returned a non-finite property');
        if ((tagCount += 2) > limits.maxTags) throw vectorError('tile has too many tags');
      }
      var partStart = store.parts.length;
      for (var p = 0; p < item.parts.length; p++) {
        var positions = item.parts[p];
        var minimum = item.type === 1 ? 1 : item.type === 2 ? 2 : 3;
        if (!Array.isArray(positions) || positions.length < minimum) throw vectorError('custom decoder returned an invalid geometry part');
        store.parts.push(store.coords.length / 2);
        for (var q = 0; q < positions.length; q++) {
          var point = positions[q];
          if (!Array.isArray(point) || point.length < 2 || !Number.isSafeInteger(point[0]) || !Number.isSafeInteger(point[1]) || point[0] < -2147483648 || point[0] > 2147483647 || point[1] < -2147483648 || point[1] > 2147483647) throw vectorError('custom decoder returned an invalid coordinate');
          store.coords.push(point[0]); store.coords.push(point[1]);
          if (store.coords.length / 2 > limits.maxCommands) throw vectorError('tile has too many coordinates');
        }
      }
      var feature = new VectorFeature(layer, item.id == null ? null : item.id, item.type, 0, 0, partStart, store.parts.length);
      feature._properties = props;
      layer.features.push(feature);
    }
    store.parts.push(store.coords.length / 2);
    layer.tags = new Uint32Array(0);
    layer.parts = store.parts.array.slice(0, store.parts.length);
    layer.coords = store.coords.array.slice(0, store.coords.length);
    layers.push(layer);
  }
  return { layers: layers };
}

export { newLayer, VectorFeature, decodeMVT, prop, hasProp, limitsFor, normalizeDecodedTile };
