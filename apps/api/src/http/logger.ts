import pino, { type Logger } from 'pino';

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'api' },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Never log authorization headers, cookies, or request bodies.
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', 'req.body'],
      remove: true,
    },
  });
}

