import type { NextFunction, Request, Response } from 'express';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  request_id: string;
}

export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly title: string;
  public readonly type: string;

  constructor(options: {
    status: number;
    code: string;
    title: string;
    detail: string;
    type?: string;
  }) {
    super(options.detail);
    this.name = 'AppError';
    this.status = options.status;
    this.code = options.code;
    this.title = options.title;
    this.type = options.type ?? `https://reconly.dev/problems/${options.code.toLowerCase()}`;
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(
    new AppError({
      status: 404,
      code: 'NOT_FOUND',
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
    };
    res.status(err.status).type('application/problem+json').json(body);
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    const body: ProblemDetails = {
      type: 'https://reconly.dev/problems/invalid_json',
      title: 'Bad Request',
      status: 400,
      detail: 'Malformed JSON request body',
      code: 'INVALID_JSON',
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
    code: 'INTERNAL_ERROR',
    request_id: requestId,
  };
  res.status(500).type('application/problem+json').json(body);
}

