# microMap release history

## 0.3.1

- Bound vector cache entries independently of bytes. Discard unused synthetic tiles and allow evicted empty tiles to be fetched again. The current view stays protected.
- Query the text and icons that survived collision handling in the last frame. Hit regions use padded placement bounds.
- Track loading per source, pass the previous style to `transformStyle` and enforce minimum pitch throughout the camera lifecycle.
- Retry failed PMTiles directory reads on the next access while preserving shared in-flight requests and archive consistency.
- Compress the standalone vector script with Terser during development builds. The 64 KiB gzip limit and dependency-free runtime remain unchanged.
