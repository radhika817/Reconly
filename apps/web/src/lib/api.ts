import { problemDetailsSchema, type ProblemDetails } from '@reconly/shared';
import type { ZodType } from 'zod';

const API_BASE_PATH = '/api/v1';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string;
  readonly requestId: string;
  readonly retryAfterSeconds?: number;
  readonly errors?: Array<{ field: string; message: string }>;

  constructor(params: {
    status: number;
    code: string;
    title: string;
    detail: string;
    requestId: string;
    retryAfterSeconds?: number;
    errors?: Array<{ field: string; message: string }>;
  }) {
    super(params.detail || params.title);
    this.name = 'ApiError';
    this.status = params.status;
    this.code = params.code;
    this.title = params.title;
    this.detail = params.detail;
    this.requestId = params.requestId;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.errors = params.errors;
  }
}

export class NetworkError extends Error {
  constructor(message = 'Cannot reach the server. Check your connection and try again.') {
    super(message);
    this.name = 'NetworkError';
  }
}

let inMemoryCsrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds);
  }
  const targetDate = Date.parse(headerValue);
  if (!Number.isNaN(targetDate)) {
    return Math.max(0, Math.ceil((targetDate - Date.now()) / 1000));
  }
  return undefined;
}

export interface ApiFetchOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  schema?: ZodType<T>;
  skipUnauthorizedHandler?: boolean;
  signal?: AbortSignal;
}

export async function apiFetch<T = void>(
  path: string,
  options: ApiFetchOptions<T> = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };

  if (options.body !== undefined && !isFormData) {
    headers['Content-Type'] = 'application/json';
  }

  if (MUTATING_METHODS.has(method) && inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_PATH}${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body:
        options.body === undefined
          ? undefined
          : isFormData
            ? (options.body as FormData)
            : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch {
    throw new NetworkError();
  }

  if (!response.ok) {
    const rawJson: unknown = await response.json().catch(() => null);
    const parsedProblem = problemDetailsSchema.safeParse(rawJson);
    const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'));

    const problem: ProblemDetails = parsedProblem.success
      ? parsedProblem.data
      : {
          type: 'about:blank',
          title: response.statusText || 'Request failed',
          status: response.status,
          detail: `Request failed with status ${response.status}`,
          code: 'http_error',
          request_id: response.headers.get('x-request-id') ?? 'unknown',
        };

    if (response.status === 401 && !options.skipUnauthorizedHandler && unauthorizedHandler) {
      unauthorizedHandler();
    }

    throw new ApiError({
      status: problem.status,
      code: problem.code,
      title: problem.title,
      detail: problem.detail,
      requestId: problem.request_id,
      retryAfterSeconds,
      errors: problem.errors,
    });
  }

  if (response.status === 204 || !options.schema) {
    return undefined as T;
  }

  const json: unknown = await response.json();
  return options.schema.parse(json);
}

