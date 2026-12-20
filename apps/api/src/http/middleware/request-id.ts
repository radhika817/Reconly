import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';

declare module 'express-serve-static-core' {
  interface Request {
    requestId: string;
    log: Logger;
  }
}

const REQUEST_ID_HEADER = 'x-request-id';
const MAX_REQUEST_ID_LENGTH = 128;

export function requestIdMiddleware(baseLogger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header(REQUEST_ID_HEADER)?.trim();
    const requestId =
      incoming && incoming.length > 0 && incoming.length <= MAX_REQUEST_ID_LENGTH
        ? incoming
        : randomUUID();

    req.requestId = requestId;
    req.log = baseLogger.child({ request_id: requestId });
    res.setHeader('X-Request-Id', requestId);

    const startTime = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startTime) / 1_000_000;
      req.log.info(
        {
          method: req.method,
          path: req.originalUrl,
          status_code: res.statusCode,
          duration_ms: Math.round(durationMs * 100) / 100,
        },
        'http_request',
      );
    });

    next();
  };
}

