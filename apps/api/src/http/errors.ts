import type { NextFunction, Request, Response } from 'express';

export interface FieldError {
  field: string;
  message: string;
  code?: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  request_id: string;
  errors?: FieldError[];
}

export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly title: string;
  public readonly type: string;
  public readonly errors?: FieldError[];

  constructor(options: {
    status: number;
    code: string;
    title: string;
    detail: string;
    type?: string;
    errors?: FieldError[];
  }) {
    super(options.detail);
    this.name = 'AppError';
    this.status = options.status;
    this.code = options.code;
    this.title = options.title;
    this.type = options.type ?? `https://reconly.dev/problems/${options.code.toLowerCase()}`;
    this.errors = options.errors;
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(
    new AppError({
      status: 404,
      code: 'not_found',
      title: 'Not Found',
      detail: `Route ${req.method} ${req.path} not found`,
    }),
  );
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.requestId ?? 'unknown';

  if (err instanceof AppError) {
    const body: ProblemDetails = {
      type: err.type,
      title: err.title,
      status: err.status,
      detail: err.message,
      code: err.code,
      request_id: requestId,
      ...(err.errors ? { errors: err.errors } : {}),
    };
    res.status(err.status).type('application/problem+json').json(body);
    return;
  }

  if (
    typeof err === 'object' &&
    err !== null &&
    ((err as { type?: string }).type === 'entity.too.large' ||
      (err as { status?: number }).status === 413)
  ) {
    const body: ProblemDetails = {
      type: 'https://reconly.dev/problems/payload_too_large',
      title: 'Payload Too Large',
      status: 413,
      detail: 'Request body exceeds maximum allowed size',
      code: 'payload_too_large',
      request_id: requestId,
    };
    res.status(413).type('application/problem+json').json(body);
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    const body: ProblemDetails = {
      type: 'https://reconly.dev/problems/invalid_json',
      title: 'Bad Request',
      status: 400,
      detail: 'Malformed JSON request body',
      code: 'invalid_json',
      request_id: requestId,
    };
    res.status(400).type('application/problem+json').json(body);
    return;
  }

  if (req.log) {
    req.log.error({ err }, 'Unhandled request error');
  }

  const body: ProblemDetails = {
    type: 'https://reconly.dev/problems/internal_error',
    title: 'Internal Server Error',
    status: 500,
    detail: 'An unexpected error occurred',
    code: 'internal_error',
    request_id: requestId,
  };
  res.status(500).type('application/problem+json').json(body);
}
