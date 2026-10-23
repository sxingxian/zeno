export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly body: Record<string, unknown>,
  ) {
    super(code);
  }
}

export interface ApiClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  del<T>(path: string, body?: unknown): Promise<T>;
  upload<T>(path: string, form: FormData): Promise<T>;
  /** PUT a file as the raw request body (e.g. a profile picture). */
  putFile<T>(path: string, file: Blob): Promise<T>;
  download(path: string): Promise<Blob>;
}

/**
 * Small fetch wrapper for the Zeno API. Tokens go in the Authorization header
 * (never cookies), so the API needs no CSRF protection and no credentials mode.
 */
export function createApi(
  baseUrl: string,
  getToken: () => Promise<string | null>,
  /** Extra headers for some requests (e.g. the device hint on scans). */
  headersFor?: (path: string) => Record<string, string>,
): ApiClient {
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    isForm = false,
    raw = false,
  ): Promise<T> {
    const token = await getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const isFile = body instanceof Blob;
    if (isFile) headers['Content-Type'] = (body as Blob).type || 'application/octet-stream';
    else if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    if (headersFor) Object.assign(headers, headersFor(path));
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body:
        body === undefined ? undefined : isForm || isFile ? (body as FormData | Blob) : JSON.stringify(body),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok) {
      let payload: Record<string, unknown> = {};
      try {
        payload = (await res.json()) as Record<string, unknown>;
      } catch {
        /* non-JSON error */
      }
      throw new ApiRequestError(res.status, String(payload.error ?? 'request_failed'), payload);
    }
    if (raw) return (await res.blob()) as T;
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  return {
    get: (p) => request('GET', p),
    post: (p, b) => request('POST', p, b ?? {}),
    put: (p, b) => request('PUT', p, b ?? {}),
    patch: (p, b) => request('PATCH', p, b ?? {}),
    del: (p, b) => request('DELETE', p, b),
    upload: (p, f) => request('POST', p, f, true),
    putFile: (p, f) => request('PUT', p, f),
    download: (p) => request('GET', p, undefined, false, true),
  };
}
