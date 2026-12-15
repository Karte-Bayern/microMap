/** A persistent, opt-in cache for public map resources. */
declare function offline(options?: offline.Options): offline.Cache;
declare namespace offline {
  type Mode = 'cache-first' | 'network-first' | 'offline-only';
  interface Options {
    /** Separate storage namespace, default "default". */
    name?: string;
    mode?: Mode;
    /** Maximum stored response body bytes, default 64 MiB. */
    maxBytes?: number;
    /** Maximum number of responses, default 2000. */
    maxEntries?: number;
    /** Maximum lifetime in milliseconds, default 24 hours. */
    maxAge?: number;
    /** Exact origins, default [location.origin]. */
    origins?: string[];
    /** Restrict public paths or explicitly select URLs with query strings. */
    allow?: (url: URL, request: Request) => boolean;
    fetch?: typeof fetch;
    onError?: (error: Error) => void;
  }
  interface Stats {
    mode: Mode;
    available: boolean;
    entries: number;
    bytes: number;
    hits: number;
    misses: number;
    writes: number;
    evictions: number;
    expired: number;
    errors: number;
    network: number;
    bypassed: number;
    lastError: Error | null;
  }
  interface Cache {
    fetch: typeof fetch;
    tile(url: string | URL | Request, init?: RequestInit): Promise<Blob>;
    /** Load an image, revoke its temporary URL on completion and return a cancellation function. */
    image(image: HTMLImageElement, url: string | URL | Request, init?: RequestInit): () => void;
    setMode(mode: Mode): this;
    stats(): Promise<Stats>;
    delete(url: string | URL): Promise<boolean>;
    clear(): Promise<boolean>;
    close(): Promise<void>;
  }
}
export = offline;
