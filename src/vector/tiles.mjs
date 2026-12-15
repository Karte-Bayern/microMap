import { root } from './util.mjs';
import { styleError } from './expressions.mjs';

function templateUrl(source, z, x, y, subdomains, tms) {
  var count = Math.pow(2, z);
  if (typeof source === 'function') return source(z, x, tms ? count - y - 1 : y);
  var domain = subdomains.charAt(((x + y) % subdomains.length + subdomains.length) % subdomains.length);
  return source
    .split('{z}').join(z)
    .split('{x}').join(x)
    .split('{y}').join(tms ? count - y - 1 : y)
    .split('{-y}').join(count - y - 1)
    .split('{s}').join(domain);
}

function vectorTileJSONTemplate(tilejson, base) {
  var template = tilejson && tilejson.tiles && tilejson.tiles[0];
  if (typeof template !== 'string' || !template) throw invalidTileJSON('TileJSON has no tile template');
  if (template.indexOf('{z}') < 0 || template.indexOf('{x}') < 0 || (template.indexOf('{y}') < 0 && template.indexOf('{-y}') < 0)) {
    throw invalidTileJSON('TileJSON tile template must contain {z}, {x} and {y}');
  }
  var pathname = template.split('?')[0];
  var filename = pathname.slice(pathname.lastIndexOf('/') + 1);
  var dot = filename.lastIndexOf('.');
  var extension = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
  var format = tilejson.format == null ? '' : String(tilejson.format).toLowerCase();
  var isMVTFormat = format === 'mvt' || format === 'pbf';
  var isMVTExtension = extension === 'mvt' || extension === 'pbf';
  var isRasterExtension = /^(png|jpg|jpeg|webp|avif|gif)$/.test(extension);
  if ((!format && !isMVTExtension) || (format && !isMVTFormat) || (isMVTFormat && isRasterExtension)) {
    throw invalidTileJSON('TileJSON must describe MVT/PBF tiles');
  }
  if (typeof root.URL === 'function') {
    try {
      var documentURL = root.location && root.location.href ? new root.URL(base, root.location.href).href : base;
      template = new root.URL(template, documentURL).href.replace(/%7B(z|x|y|-y|s)%7D/gi, '{$1}');
    } catch (error) {}
  }
  return template;
}

function invalidTileJSON(message) {
  var error = styleError(message);
  error.permanent = true;
  return error;
}

export { templateUrl, vectorTileJSONTemplate };
