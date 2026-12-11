/** Small fetch wrappers with timeouts, user-agent and readable errors. */

const DEFAULT_UA =
  'GudaiDarriOps/1.0 (+self-hosted situational awareness; contact: ops@localhost)';

export interface FetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
}

function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}

export async function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 15000
  );
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': DEFAULT_UA,
        accept: 'text/html,application/xhtml+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-AU,en;q=0.9',
        ...options.headers,
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} from ${describeUrl(url)}`);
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
