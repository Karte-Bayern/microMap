import { prepareGeoJSON, prepareWith } from './worker.mjs';
import { cloneStyleValue } from './style.mjs';
import { styleError } from './expressions.mjs';
import { root } from './util.mjs';

// Virtual tiles may outlive removeSource followed by addSource with the
// same id. Never let a replacement reuse a previous snapshot's revision.
let revision = 0;

// Keep the synchronous API for edits. URL sources and explicit asynchronous
// replacements publish the complete projection, index and clusters at once.
export function geoJSONSource(settings, maxFeatures, maxCoordinates, notify) {
  const { clusterRadius, clusterMaxZoom, clusterMinPoints, clusterProperties } = settings;
  const cluster = settings.cluster && cloneStyleValue({ clusterRadius, clusterMaxZoom, clusterMinPoints, clusterProperties }, 0);
  const promoteId = typeof settings.promoteId === 'string' ? settings.promoteId : null;
  const entry = { promoteId, version: 0 };
  let ticket;
  function job(data, text) {
    return { data, text, cluster, promoteId, maxFeatures, maxCoordinates };
  }
  function cancel() {
    if (ticket && ticket.abort) ticket.abort();
    ticket = null;
    entry.loading = false;
  }
  function publish(result, url) {
    cancel();
    Object.assign(entry, result);
    entry.version = ++revision;
    entry.url = url;
  }
  function snapshot(data) {
    return cloneStyleValue(data == null ? { type: 'FeatureCollection', features: [] } : data, 0);
  }
  entry.set = data => publish(prepareGeoJSON(job(snapshot(data))));
  entry.cancel = cancel;
  entry.load = async (data, pool, fetchData) => {
    cancel();
    const task = ticket = root.AbortController ? new root.AbortController() : {};
    entry.loading = true;
    try {
      const url = fetchData && data;
      if (fetchData) {
        // Defer even a synchronous network failure until listeners can subscribe.
        await Promise.resolve();
        if (task !== ticket) return false;
        const response = await fetchData(url, task);
        if (task !== ticket) return false;
        if (!response || response.ok === false) throw styleError('GeoJSON request failed' + (response && response.status ? ' (' + response.status + ')' : ''));
        data = await (pool && response.text ? response.text() : response.json());
      } else data = snapshot(data);
      if (task !== ticket) return false;
      const next = await prepareWith(pool, job(data, typeof data === 'string'));
      if (task !== ticket) return false;
      publish(next, url);
    } catch (error) {
      if (task !== ticket) return false;
      cancel();
      notify(error);
      throw error;
    }
    notify();
    return true;
  };
  return entry;
}
