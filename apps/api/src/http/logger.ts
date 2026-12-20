import pino, { type DestinationStream, type Logger } from 'pino';

    export function createLogger(level: string, destination ?: DestinationStream): Logger {
    const options: pino.LoggerOptions = {
      level,
      base: { service: 'api' },
      timestamp: pino.stdTimeFunctions.isoTime,
      // Never log cookies, authorization headers, passwords, or tokens.
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'req.body',
          'res.headers["set-cookie"]',
          'set-cookie',
          'password',
          '*.password',
          'token',
          '*.token',
          'csrfToken',
          '*.csrfToken',
          'csrf_token',
          '*.csrf_token',
        ],
        censor: '[REDACTED]',
      },
};

return destination ? pino(options, destination) : pino(options);
}
