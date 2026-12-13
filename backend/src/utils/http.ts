/** Small fetch wrappers with timeouts, user-agent, retries and readable errors. */

const DEFAULT_UA =
  'GudaiDarriOps/1.0 (+self-hosted situational awareness; contact: ops@localhost)';

export interface FetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Total attempts, including the first. Default 2. */
  attempts?: number;
  /** Base backoff between attempts, milliseconds. Default 700. */
  retryDelayMs?: number;
  /** Defaults to GET. */
  method?: 'GET' | 'POST';
  body?: string;
}

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Retry transient upstream failures only: throttling, 5xx, network, timeout. */
function isRetryable(err: unknown): boolean {
  if (err instanceof HttpError) {
    return err.status === 429 || err.status === 408 || err.status >= 500;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return true;
    return /fetch failed|network|ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(
      err.message
    );
  }
  return false;
}

async function fetchTextOnce(url: string, options: FetchOptions): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 15000
  );
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      method: options.method ?? 'GET',
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: controller.signal,
      headers: {
        'user-agent': DEFAULT_UA,
        accept: 'text/html,application/xhtml+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-AU,en;q=0.9',
        ...options.headers,
      },
    });
    if (!res.ok) {
      throw new HttpError(
        res.status,
        `HTTP ${res.status} ${res.statusText} from ${describeUrl(url)}`
      );
    }
    return await res.text();
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Timeout after ${options.timeoutMs ?? 15000}ms: ${describeUrl(url)}`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const attempts = Math.max(1, options.attempts ?? 2);
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetchTextOnce(url, options);
    } catch (err) {
      lastError = err;
      if (attempt >= attempts || !isRetryable(err)) break;
      await sleep((options.retryDelayMs ?? 700) * attempt);
    }
  }

  throw lastError;
}

export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const text = await fetchText(url, {
    ...options,
    headers: { accept: 'application/json', ...options.headers },
  });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Invalid JSON from ${describeUrl(url)}`);
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
