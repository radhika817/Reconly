import { createHash, randomUUID } from 'node:crypto';
import {
  canonicalFieldCatalogue,
  checkImportMappingRequestSchema,
  getImportMappingResponseSchema,
  getImportPreviewResponseSchema,
  getImportValidationResponseSchema,
  importBatchSchema,
  importBatchesListResponseSchema,
  mappingCheckSchema,
  putImportMappingRequestSchema,
  putImportMappingResponseSchema,
  triggerImportCommitResponseSchema,
  triggerImportPreviewResponseSchema,
  triggerImportValidationResponseSchema,
  uploadImportResponseSchema,
  type PutImportMappingResponse,
  type TenantContext,
  type TriggerImportCommitResponse,
  type TriggerImportPreviewResponse,
  type TriggerImportValidationResponse,
  type UploadImportResponse,
} from '@reconly/shared';
import Busboy from 'busboy';
import { Router, type Request, type RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import {
  ConcurrentIdempotencyConflictError,
  canonicalJson,
  resolveConcurrentIdempotencyReplay,
  validateIdempotencyKey,
  withIdempotency,
} from '../../http/middleware/idempotency.js';
import type { LocalFileStore } from '../../storage/file-store.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { requirePermission } from '../auth/auth.middleware.js';
import { createJobRegistry } from '../jobs/jobs.registry.js';
import { enqueueJob } from '../jobs/jobs.service.js';
import { sourcesRepo } from '../sources/sources.repo.js';
import { importsRepo } from './imports.repo.js';
import { runMappingCheck } from './mapping/mapping-check.js';
import {
  mappingRepo,
  validateProfileAgainstBatchPreview,
} from './mapping/mapping.repo.js';
import { suggestMapping } from './mapping/suggest.js';
import {
  SNIFF_BYTES,
  createIncrementalHasher,
  sanitizeDisplayFilename,
  sniffUploadHeader,
  validateDeclaredFileType,
} from './upload-validation.js';

export const IMPORT_UPLOAD_RATE_LIMIT_MAX = 20;
export const IMPORT_UPLOAD_RATE_LIMIT_WINDOW_MS = 60 * 60_000;
export const MAPPING_CHECK_RATE_LIMIT_MAX = 60;
export const MAPPING_CHECK_RATE_LIMIT_WINDOW_MS = 60_000;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface StreamedUploadResult {
  sourceId: string;
  tempPath: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
}

async function streamMultipartUpload(params: {
  req: Request;
  pool: Pool;
  tenant: TenantContext;
  fileStore: LocalFileStore;
  maxUploadBytes: number;
  maxUploadLinesHard: number;
}): Promise<StreamedUploadResult> {
  const { req, pool, tenant, fileStore, maxUploadBytes, maxUploadLinesHard } = params;

  const contentType = req.header('content-type') ?? '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new AppError({
      status: 422,
      code: 'validation_failed',
      title: 'Validation Failed',
      detail: 'Content-Type must be multipart/form-data',
    });
  }

  let tempPath: string | null = null;
  let aborted = false;

  const cleanupTemp = async () => {
    if (tempPath) {
      const target = tempPath;
      tempPath = null;
      await fileStore.deletePath(target).catch(() => undefined);
    }
  };

  return new Promise<StreamedUploadResult>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      aborted = true;
      req.unpipe(bb);
      void cleanupTemp().finally(() => {
        reject(err);
      });
    };

    const bb = Busboy({
      headers: req.headers,
      limits: {
        files: 2,
        fields: 10,
        fieldSize: 1024,
      },
    });

    let sourceId: string | null = null;
    let fileCount = 0;
    let fileDonePromise: Promise<Omit<StreamedUploadResult, 'sourceId'>> | null = null;

    req.on('aborted', () => {
      fail(
        new AppError({
          status: 400,
          code: 'upload_aborted',
          title: 'Bad Request',
          detail: 'Upload stream was aborted by client',
        }),
      );
    });

    bb.on('field', (name, value) => {
      if (name === 'sourceId') {
        sourceId = value.trim();
      }
    });

    bb.on('file', (fieldName, fileStream, info) => {
      fileCount += 1;
      if (fileCount > 1) {
        fileStream.resume();
        fail(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Only a single file part is allowed',
          }),
        );
        return;
      }

      if (fieldName !== 'file') {
        fileStream.resume();
        fail(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'File must be uploaded in the "file" field',
          }),
        );
        return;
      }

      if (!sourceId) {
        fileStream.resume();
        fail(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'sourceId field must precede the file part',
          }),
        );
        return;
      }

      const currentSourceId = sourceId;
      if (!UUID_REGEX.test(currentSourceId)) {
        fileStream.resume();
        fail(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'sourceId must be a valid UUID',
          }),
        );
        return;
      }

      const safeFilename = sanitizeDisplayFilename(info.filename);
      try {
        validateDeclaredFileType(info.mimeType, safeFilename);
      } catch (err) {
        fileStream.resume();
        fail(err);
        return;
      }

      // Pause file stream while verifying sourceId belongs to this organization
      fileStream.pause();

      fileDonePromise = (async () => {
        const source = await sourcesRepo.findById(pool, tenant, currentSourceId);
        if (!source) {
          fileStream.resume();
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Data source not found',
          });
        }

        const temp = await fileStore.createTempFile();
        tempPath = temp.tempPath;
        const hasher = createIncrementalHasher();
        const headerChunks: Buffer[] = [];
        let headerLen = 0;
        let headerSniffed = false;

        return await new Promise<Omit<StreamedUploadResult, 'sourceId'>>(
          (resFile, rejFile) => {
            let fileSettled = false;
            const rejectFile = (err: unknown) => {
              if (fileSettled) return;
              fileSettled = true;
              fileStream.unpipe();
              fileStream.destroy();
              temp.writeStream.destroy();
              rejFile(err);
            };

            temp.writeStream.on('error', rejectFile);
            fileStream.on('error', rejectFile);

            fileStream.on('data', (chunk: Buffer) => {
              if (aborted || fileSettled) {
                return;
              }
              hasher.update(chunk);

              if (hasher.byteCount > maxUploadBytes) {
                rejectFile(
                  new AppError({
                    status: 413,
                    code: 'payload_too_large',
                    title: 'Payload Too Large',
                    detail: `Upload exceeds maximum size of ${maxUploadBytes} bytes`,
                  }),
                );
                return;
              }

              if (hasher.lineCount > maxUploadLinesHard) {
                rejectFile(
                  new AppError({
                    status: 422,
                    code: 'too_many_lines',
                    title: 'Unprocessable Content',
                    detail: `Upload exceeds maximum hard bound of ${maxUploadLinesHard} lines`,
                  }),
                );
                return;
              }

              if (!headerSniffed) {
                headerChunks.push(chunk);
                headerLen += chunk.length;
                if (headerLen >= SNIFF_BYTES) {
                  try {
                    sniffUploadHeader(Buffer.concat(headerChunks, headerLen));
                    headerSniffed = true;
                  } catch (err) {
                    rejectFile(err);
                    return;
                  }
                }
              }

              if (!temp.writeStream.write(chunk)) {
                fileStream.pause();
                temp.writeStream.once('drain', () => {
                  if (!aborted && !fileSettled) {
                    fileStream.resume();
                  }
                });
              }
            });

            fileStream.on('end', () => {
              if (aborted || fileSettled) {
                return;
              }
              if (hasher.byteCount === 0) {
                rejectFile(
                  new AppError({
                    status: 422,
                    code: 'empty_file',
                    title: 'Unprocessable Content',
                    detail: 'Uploaded file is empty',
                  }),
                );
                return;
              }

              if (!headerSniffed && headerLen > 0) {
                try {
                  sniffUploadHeader(Buffer.concat(headerChunks, headerLen));
                  headerSniffed = true;
                } catch (err) {
                  rejectFile(err);
                  return;
                }
              }

              temp.writeStream.end(() => {
                if (fileSettled) return;
                fileSettled = true;
                resFile({
                  tempPath: temp.tempPath,
                  filename: safeFilename,
                  sizeBytes: hasher.byteCount,
                  sha256: hasher.digestHex(),
                });
              });
            });

            fileStream.resume();
          },
        );
      })();

      fileDonePromise.catch(fail);
    });

    bb.on('error', fail);

    bb.on('finish', () => {
      if (settled) return;
      if (!sourceId) {
        fail(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'sourceId field is required',
          }),
        );
        return;
      }
      if (!fileDonePromise) {
        fail(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'file part is required',
          }),
        );
        return;
      }

      fileDonePromise
        .then((fileRes) => {
          if (settled) return;
          settled = true;
          resolve({
            sourceId: sourceId!,
            ...fileRes,
          });
        })
        .catch(fail);
    });

    req.pipe(bb);
  });
}

export function createImportsRouter(deps: {
  pool: Pool;
  csrfMiddleware: RequestHandler;
  fileStore: LocalFileStore;
  maxUploadBytes: number;
  maxUploadLinesHard: number;
  boss?: PgBoss;
  disableRateLimit?: boolean;
}): Router {
  const router = Router();
  const jobRegistry = createJobRegistry({ includeSystemTestJobs: false });

  const uploadRateLimiter: RequestHandler = deps.disableRateLimit
    ? (_req, _res, next) => next()
    : rateLimit({
        windowMs: IMPORT_UPLOAD_RATE_LIMIT_WINDOW_MS,
        limit: IMPORT_UPLOAD_RATE_LIMIT_MAX,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: (req) => `${req.tenant?.userId ?? 'anon'}:${ipKeyGenerator(req.ip ?? '127.0.0.1')}`,
        handler: (_req, _res, next) => {
          next(
            new AppError({
              status: 429,
              code: 'too_many_attempts',
              title: 'Too Many Requests',
              detail: 'Upload rate limit exceeded. Please try again later.',
            }),
          );
        },
      });

  const mappingCheckRateLimiter: RequestHandler = deps.disableRateLimit
    ? (_req, _res, next) => next()
    : rateLimit({
        windowMs: MAPPING_CHECK_RATE_LIMIT_WINDOW_MS,
        limit: MAPPING_CHECK_RATE_LIMIT_MAX,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: (req) => `${req.tenant?.userId ?? ipKeyGenerator(req.ip ?? '127.0.0.1')}`,
        handler: (_req, _res, next) => {
          next(
            new AppError({
              status: 429,
              code: 'too_many_attempts',
              title: 'Too Many Requests',
              detail: 'Mapping check rate limit exceeded. Please try again shortly.',
            }),
          );
        },
      });

  router.get('/', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const sourceId = typeof req.query.sourceId === 'string' ? req.query.sourceId : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;

      if (sourceId && !UUID_REGEX.test(sourceId)) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'sourceId filter must be a valid UUID',
        });
      }

      const data = await importsRepo.list(deps.pool, tenant, {
        sourceId,
        status,
        cursor: req.query.cursor,
        limit: req.query.limit,
      });
      res.status(200).json(importBatchesListResponseSchema.parse(data));
    } catch (err) {
      next(err);
    }
  });

  router.get('/:batchId', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      const batch = await importsRepo.getById(deps.pool, tenant, batchId);
      if (!batch) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      res.status(200).json(importBatchSchema.parse(batch));
    } catch (err) {
      next(err);
    }
  });

  router.get('/:batchId/preview', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      const previewRes = await importsRepo.getPreviewById(deps.pool, tenant, batchId);
      if (!previewRes) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      res.status(200).json(getImportPreviewResponseSchema.parse(previewRes));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:batchId/preview',
    deps.csrfMiddleware,
    requirePermission('imports.upload_commit'),
    async (req, res, next) => {
      const tenant = req.tenant!;
      const rawIdempotencyKey = req.header('idempotency-key');
      if (rawIdempotencyKey !== undefined) {
        try {
          validateIdempotencyKey(rawIdempotencyKey);
        } catch (err) {
          next(err);
          return;
        }
      }

      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        next(
          new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Import batch not found',
          }),
        );
        return;
      }

      const runTrigger = async (): Promise<{
        status: number;
        body: TriggerImportPreviewResponse;
        replayed: boolean;
      }> => {
        return withTenant(deps.pool, tenant, async (client) => {
          const doEnqueue = async (): Promise<{
            status: number;
            body: TriggerImportPreviewResponse;
          }> => {
            const batch = await importsRepo.getForPreviewEnqueue(client, batchId);
            if (!batch) {
              throw new AppError({
                status: 404,
                code: 'not_found',
                title: 'Not Found',
                detail: 'Import batch not found',
              });
            }

            if (
              batch.status !== 'uploaded' &&
              batch.status !== 'previewed' &&
              batch.status !== 'failed'
            ) {
              throw new AppError({
                status: 409,
                code: 'import_state_invalid',
                title: 'Conflict',
                detail: `Cannot preview import batch in status "${batch.status}"`,
              });
            }

            if (!deps.boss) {
              throw new Error('Job queue client is not configured');
            }

            const job = await enqueueJob(client, tenant, {
              type: 'imports.preview',
              payload: { batchId },
              requestId: req.requestId,
              boss: deps.boss,
              registry: jobRegistry,
            });

            return {
              status: 202,
              body: triggerImportPreviewResponseSchema.parse({ jobId: job.id }),
            };
          };

          if (rawIdempotencyKey !== undefined) {
            const requestHash = createHash('sha256').update(batchId, 'utf8').digest('hex');
            return withIdempotency(
              client,
              tenant,
              {
                route: 'POST /api/v1/orgs/:orgId/imports/:batchId/preview',
                key: rawIdempotencyKey,
                requestHash,
              },
              doEnqueue,
            );
          }

          const result = await doEnqueue();
          return { ...result, replayed: false };
        });
      };

      try {
        let outcome: Awaited<ReturnType<typeof runTrigger>>;
        try {
          outcome = await runTrigger();
        } catch (err) {
          if (err instanceof ConcurrentIdempotencyConflictError) {
            const replay = await resolveConcurrentIdempotencyReplay(deps.pool, tenant, err);
            if (replay) {
              res.setHeader('Idempotent-Replayed', 'true');
              res.status(replay.status).json(replay.body);
              return;
            }
          }
          throw err;
        }

        if (outcome.replayed) {
          res.setHeader('Idempotent-Replayed', 'true');
        }
        res.status(outcome.status).json(outcome.body);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/:batchId/mapping', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      const ctx = await mappingRepo.getBatchMappingContext(deps.pool, tenant, batchId);
      if (!ctx) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      if (ctx.status === 'uploaded' || ctx.status === 'failed' || !ctx.preview) {
        throw new AppError({
          status: 409,
          code: 'import_state_invalid',
          title: 'Conflict',
          detail: `Mapping is unavailable while batch is in status "${ctx.status}"`,
        });
      }

      const fieldCatalogue = canonicalFieldCatalogue(ctx.sourceKind);

      let origin: 'batch' | 'saved' | 'suggested' | null = null;
      let profile = null;
      let profileVersion: number | null = null;
      let needsConfirmation: string[] = [];
      let fieldConfidence: Record<string, 'high' | 'medium' | 'low'> = {};
      let notes: string[] = [];

      if (ctx.mappingSnapshot) {
        origin = 'batch';
        profile = ctx.mappingSnapshot;
      } else if (ctx.savedLatest) {
        origin = 'saved';
        profile = ctx.savedLatest.config;
        profileVersion = ctx.savedLatest.version;
      } else {
        const suggestion = suggestMapping(ctx.sourceKind, ctx.preview, ctx.orgDefaults);
        origin = 'suggested';
        profile = suggestion.profile;
        needsConfirmation = suggestion.needsConfirmation;
        fieldConfidence = suggestion.fieldConfidence;
        notes = suggestion.notes;
      }

      const check = profile
        ? runMappingCheck(profile, ctx.preview, ctx.orgDefaults)
        : null;

      res.status(200).json(
        getImportMappingResponseSchema.parse({
          status: ctx.status,
          fieldCatalogue,
          current: {
            origin,
            profile,
            profileVersion,
            needsConfirmation,
            fieldConfidence,
            notes,
          },
          check,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:batchId/mapping/check',
    deps.csrfMiddleware,
    requirePermission('mappings.edit'),
    mappingCheckRateLimiter,
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
        if (!UUID_REGEX.test(batchId)) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Import batch not found',
          });
        }

        const parsedBody = checkImportMappingRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Mapping profile validation failed',
            errors: parsedBody.error.issues.map((issue) => ({
              field: issue.path.join('.') || 'body',
              code: 'validation_failed',
              message: issue.message,
            })),
          });
        }

        const ctx = await mappingRepo.getBatchMappingContext(deps.pool, tenant, batchId);
        if (!ctx) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Import batch not found',
          });
        }

        if (
          ctx.status !== 'previewed' &&
          ctx.status !== 'mapped' &&
          ctx.status !== 'validated'
        ) {
          throw new AppError({
            status: 409,
            code: 'import_state_invalid',
            title: 'Conflict',
            detail: `Cannot check mapping while batch is in status "${ctx.status}"`,
          });
        }

        if (!ctx.preview) {
          throw new AppError({
            status: 409,
            code: 'import_state_invalid',
            title: 'Conflict',
            detail: 'Batch preview is not available',
          });
        }

        validateProfileAgainstBatchPreview(
          parsedBody.data.profile,
          ctx.sourceKind,
          ctx.preview,
        );

        const check = runMappingCheck(
          parsedBody.data.profile,
          ctx.preview,
          ctx.orgDefaults,
        );
        res.status(200).json(mappingCheckSchema.parse(check));
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/:batchId/mapping',
    deps.csrfMiddleware,
    requirePermission('mappings.edit'),
    async (req, res, next) => {
      const tenant = req.tenant!;
      const rawIdempotencyKey = req.header('idempotency-key');
      if (rawIdempotencyKey !== undefined) {
        try {
          validateIdempotencyKey(rawIdempotencyKey);
        } catch (err) {
          next(err);
          return;
        }
      }

      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        next(
          new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Import batch not found',
          }),
        );
        return;
      }

      const rawIfMatch = req.header('if-match');
      if (rawIfMatch === undefined || rawIfMatch.trim().length === 0) {
        next(
          new AppError({
            status: 428,
            code: 'precondition_required',
            title: 'Precondition Required',
            detail: 'If-Match header with batch version is required',
          }),
        );
        return;
      }

      const cleanedIfMatch = rawIfMatch.trim().replace(/^W\//i, '').replace(/^"(.*)"$/, '$1');
      if (!/^[1-9]\d*$/.test(cleanedIfMatch)) {
        next(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'If-Match header must be a positive integer batch version',
          }),
        );
        return;
      }
      const expectedVersion = Number.parseInt(cleanedIfMatch, 10);

      const parsedBody = putImportMappingRequestSchema.safeParse(req.body);
      if (!parsedBody.success) {
        next(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Mapping profile validation failed',
            errors: parsedBody.error.issues.map((issue) => ({
              field: issue.path.join('.') || 'body',
              code: 'validation_failed',
              message: issue.message,
            })),
          }),
        );
        return;
      }

      const runPut = async (): Promise<{
        status: number;
        body: PutImportMappingResponse;
        replayed: boolean;
      }> => {
        return withTenant(deps.pool, tenant, async (client) => {
          const doApply = async (): Promise<{
            status: number;
            body: PutImportMappingResponse;
          }> => {
            const applied = await mappingRepo.applyBatchMapping(client, tenant, {
              batchId,
              expectedVersion,
              profile: parsedBody.data.profile,
              saveAsProfile: parsedBody.data.saveAsProfile,
              requestId: req.requestId,
            });

            // Read updated batch inside the same transaction so uncommitted version+1 is visible
            const batchInTx = await client.query<{
              id: string;
              source_id: string;
              source_name: string;
              kind: 'gateway' | 'bank';
              original_filename: string;
              size_bytes: string | number;
              file_sha256: string;
              status: 'uploaded' | 'previewed' | 'mapped' | 'validated' | 'committed' | 'failed' | 'cancelled';
              row_count: string | number | null;
              error_count: string | number | null;
              failure_code: string | null;
              failure_message: string | null;
              mapping_profile_id: string | null;
              mapped_at: Date | null;
              uploaded_by: string;
              uploader_email: string;
              uploader_display_name: string;
              created_at: Date;
              updated_at: Date;
              version: number;
            }>(
              `SELECT ib.id, ib.source_id, ds.name AS source_name, ds.kind,
                      ib.original_filename, ib.size_bytes, ib.file_sha256, ib.status,
                      ib.row_count, ib.error_count, ib.failure_code, ib.failure_message,
                      ib.mapping_profile_id, ib.mapped_at,
                      ib.uploaded_by, u.email AS uploader_email, u.display_name AS uploader_display_name,
                      ib.created_at, ib.updated_at, ib.version
               FROM import_batches ib
               INNER JOIN data_sources ds ON ds.id = ib.source_id AND ds.org_id = ib.org_id
               INNER JOIN users u ON u.id = ib.uploaded_by
               WHERE ib.id = $1`,
              [batchId],
            );
            const r = batchInTx.rows[0] ?? null;
            if (!r) {
              throw new Error('Updated batch not found in transaction');
            }

            const batchObj = {
              id: r.id,
              sourceId: r.source_id,
              sourceName: r.source_name,
              kind: r.kind,
              filename: r.original_filename,
              sizeBytes: Number(r.size_bytes),
              sha256: r.file_sha256,
              status: r.status,
              rowCount: r.row_count === null ? null : Number(r.row_count),
              errorCount: r.error_count === null ? null : Number(r.error_count),
              failure:
                r.failure_code !== null || r.failure_message !== null
                  ? {
                      code: r.failure_code ?? 'import_failed',
                      message: r.failure_message ?? 'Import processing failed',
                    }
                  : null,
              mappingProfileId: r.mapping_profile_id,
              mappedAt: r.mapped_at ? r.mapped_at.toISOString() : null,
              validationReport: null,
              validatedAt: null,
              validRowCount: null,
              duplicateRowCount: null,
              committedAt: null,
              committedRowCount: null,
              skippedExistingCount: null,
              skippedRejectedCount: null,
              uploadedBy: {
                id: r.uploaded_by,
                email: r.uploader_email,
                displayName: r.uploader_display_name,
              },
              createdAt: r.created_at.toISOString(),
              updatedAt: r.updated_at.toISOString(),
              version: r.version,
            };

            const check = runMappingCheck(
              parsedBody.data.profile,
              applied.preview,
              applied.orgDefaults,
            );

            return {
              status: 200,
              body: putImportMappingResponseSchema.parse({
                batch: batchObj,
                profileId: applied.profileId,
                profileVersion: applied.profileVersion,
                check,
              }),
            };
          };

          if (rawIdempotencyKey !== undefined) {
            const requestHash = createHash('sha256')
              .update(`${batchId}:${expectedVersion}:${canonicalJson(parsedBody.data)}`, 'utf8')
              .digest('hex');
            return withIdempotency(
              client,
              tenant,
              {
                route: 'PUT /api/v1/orgs/:orgId/imports/:batchId/mapping',
                key: rawIdempotencyKey,
                requestHash,
              },
              doApply,
            );
          }

          const resApply = await doApply();
          return { ...resApply, replayed: false };
        });
      };

      try {
        let outcome: Awaited<ReturnType<typeof runPut>>;
        try {
          outcome = await runPut();
        } catch (err) {
          if (err instanceof ConcurrentIdempotencyConflictError) {
            const replay = await resolveConcurrentIdempotencyReplay(deps.pool, tenant, err);
            if (replay) {
              res.setHeader('Idempotent-Replayed', 'true');
              res.status(replay.status).json(replay.body);
              return;
            }
          }
          throw err;
        }

        if (outcome.replayed) {
          res.setHeader('Idempotent-Replayed', 'true');
        }
        res.status(outcome.status).json(outcome.body);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/:batchId/validation', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      const validationRes = await importsRepo.getValidationById(deps.pool, tenant, batchId);
      if (!validationRes) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Import batch not found',
        });
      }

      res.status(200).json(getImportValidationResponseSchema.parse(validationRes));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:batchId/validate',
    deps.csrfMiddleware,
    requirePermission('imports.upload_commit'),
    async (req, res, next) => {
      const tenant = req.tenant!;
      const rawIdempotencyKey = req.header('idempotency-key');
      if (rawIdempotencyKey !== undefined) {
        try {
          validateIdempotencyKey(rawIdempotencyKey);
        } catch (err) {
          next(err);
          return;
        }
      }

      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        next(
          new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Import batch not found',
          }),
        );
        return;
      }

      const runTrigger = async (): Promise<{
        status: number;
        body: TriggerImportValidationResponse;
        replayed: boolean;
      }> => {
        return withTenant(deps.pool, tenant, async (client) => {
          const doEnqueue = async (): Promise<{
            status: number;
            body: TriggerImportValidationResponse;
          }> => {
            const batch = await importsRepo.getForPreviewEnqueue(client, batchId);
            if (!batch) {
              throw new AppError({
                status: 404,
                code: 'not_found',
                title: 'Not Found',
                detail: 'Import batch not found',
              });
            }

            if (batch.status !== 'mapped' && batch.status !== 'validated') {
              throw new AppError({
                status: 409,
                code: 'import_state_invalid',
                title: 'Conflict',
                detail: `Cannot validate import batch in status "${batch.status}"`,
              });
            }

            if (!deps.boss) {
              throw new Error('Job queue client is not configured');
            }

            const job = await enqueueJob(client, tenant, {
              type: 'imports.validate',
              payload: { batchId },
              requestId: req.requestId,
              boss: deps.boss,
              registry: jobRegistry,
            });

            return {
              status: 202,
              body: triggerImportValidationResponseSchema.parse({ jobId: job.id }),
            };
          };

          if (rawIdempotencyKey !== undefined) {
            const requestHash = createHash('sha256').update(batchId, 'utf8').digest('hex');
            return withIdempotency(
              client,
              tenant,
              {
                route: 'POST /api/v1/orgs/:orgId/imports/:batchId/validate',
                key: rawIdempotencyKey,
                requestHash,
              },
              doEnqueue,
            );
          }

          const result = await doEnqueue();
          return { ...result, replayed: false };
        });
      };

      try {
        let outcome: Awaited<ReturnType<typeof runTrigger>>;
        try {
          outcome = await runTrigger();
        } catch (err) {
          if (err instanceof ConcurrentIdempotencyConflictError) {
            const replay = await resolveConcurrentIdempotencyReplay(deps.pool, tenant, err);
            if (replay) {
              res.setHeader('Idempotent-Replayed', 'true');
              res.status(replay.status).json(replay.body);
              return;
            }
          }
          throw err;
        }

        if (outcome.replayed) {
          res.setHeader('Idempotent-Replayed', 'true');
        }
        res.status(outcome.status).json(outcome.body);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/',
    deps.csrfMiddleware,
    requirePermission('imports.upload_commit'),
    uploadRateLimiter,
    async (req, res, next) => {
      const tenant = req.tenant!;
      const rawIdempotencyKey = req.header('idempotency-key');
      if (rawIdempotencyKey !== undefined) {
        try {
          validateIdempotencyKey(rawIdempotencyKey);
        } catch (err) {
          next(err);
          return;
        }
      }

      let storedKey: string | null = null;
      try {
        const uploaded = await streamMultipartUpload({
          req,
          pool: deps.pool,
          tenant,
          fileStore: deps.fileStore,
          maxUploadBytes: deps.maxUploadBytes,
          maxUploadLinesHard: deps.maxUploadLinesHard,
        });

        const candidateKey = `imports/${tenant.orgId}/${randomUUID()}`;
        await deps.fileStore.promoteTempFile(uploaded.tempPath, candidateKey);
        storedKey = candidateKey;

        const runUploadTx = async (): Promise<{
          status: number;
          body: UploadImportResponse;
          replayed: boolean;
          duplicate: boolean;
        }> => {
          return withTenant(deps.pool, tenant, async (client) => {
            const doInsert = async (): Promise<{
              status: number;
              body: UploadImportResponse;
              duplicate: boolean;
            }> => {
              const { inserted, batch } = await importsRepo.insertOrGetBySha256(
                client,
                tenant,
                {
                  sourceId: uploaded.sourceId,
                  fileSha256: uploaded.sha256,
                  storageKey: candidateKey,
                  originalFilename: uploaded.filename,
                  sizeBytes: uploaded.sizeBytes,
                },
              );

              if (inserted) {
                await writeAuditEvent(client, tenant, {
                  action: 'import.uploaded',
                  entityType: 'import_batch',
                  entityId: batch.id,
                  after: {
                    sourceId: uploaded.sourceId,
                    sha256: uploaded.sha256,
                    sizeBytes: uploaded.sizeBytes,
                  },
                  requestId: req.requestId,
                });

                if (!deps.boss) {
                  throw new Error('Job queue client is not configured');
                }

                const job = await enqueueJob(client, tenant, {
                  type: 'imports.preview',
                  payload: { batchId: batch.id },
                  requestId: req.requestId,
                  boss: deps.boss,
                  registry: jobRegistry,
                });

                return {
                  status: 201,
                  body: uploadImportResponseSchema.parse({
                    batch,
                    duplicate: false,
                    jobId: job.id,
                  }),
                  duplicate: false,
                };
              }

              return {
                status: 200,
                body: uploadImportResponseSchema.parse({
                  batch,
                  duplicate: true,
                  jobId: null,
                }),
                duplicate: true,
              };
            };

            if (rawIdempotencyKey !== undefined) {
              const requestHash = createHash('sha256')
                .update(`${uploaded.sourceId}:${uploaded.sha256}`, 'utf8')
                .digest('hex');

              const outcome = await withIdempotency(
                client,
                tenant,
                {
                  route: 'POST /api/v1/orgs/:orgId/imports',
                  key: rawIdempotencyKey,
                  requestHash,
                },
                doInsert,
              );
              return {
                status: outcome.status,
                body: outcome.body,
                replayed: outcome.replayed,
                duplicate: outcome.body.duplicate,
              };
            }

            const resInsert = await doInsert();
            return {
              ...resInsert,
              replayed: resInsert.duplicate,
            };
          });
        };

        let txResult: Awaited<ReturnType<typeof runUploadTx>>;
        try {
          txResult = await runUploadTx();
        } catch (err) {
          if (err instanceof ConcurrentIdempotencyConflictError) {
            await deps.fileStore.delete(candidateKey).catch(() => undefined);
            storedKey = null;
            const replay = await resolveConcurrentIdempotencyReplay(deps.pool, tenant, err);
            if (replay) {
              res.setHeader('Idempotent-Replayed', 'true');
              res.status(replay.status).json(replay.body);
              return;
            }
          }
          throw err;
        }

        if (txResult.duplicate || txResult.replayed) {
          // Existing batch keeps its original stored file; delete the newly promoted duplicate
          await deps.fileStore.delete(candidateKey).catch(() => undefined);
          storedKey = null;
          res.setHeader('Idempotent-Replayed', 'true');
        }

        res.status(txResult.status).json(txResult.body);
      } catch (err) {
        if (storedKey) {
          await deps.fileStore.delete(storedKey).catch(() => undefined);
        }
        next(err);
      }
    },
  );

  router.post(
    '/:batchId/commit',
    deps.csrfMiddleware,
    requirePermission('imports.upload_commit'),
    async (req, res, next) => {
      const tenant = req.tenant!;
      const rawIdempotencyKey = req.header('idempotency-key');
      if (rawIdempotencyKey !== undefined) {
        try {
          validateIdempotencyKey(rawIdempotencyKey);
        } catch (err) {
          next(err);
          return;
        }
      }

      const batchId = typeof req.params.batchId === 'string' ? req.params.batchId : '';
      if (!UUID_REGEX.test(batchId)) {
        next(
          new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Import batch not found',
          }),
        );
        return;
      }

      const rawIfMatch = req.header('if-match');
      if (rawIfMatch === undefined || rawIfMatch.trim().length === 0) {
        next(
          new AppError({
            status: 428,
            code: 'precondition_required',
            title: 'Precondition Required',
            detail: 'If-Match header with batch version is required',
          }),
        );
        return;
      }

      const cleanedIfMatch = rawIfMatch.trim().replace(/^W\//i, '').replace(/^"(.*)"$/, '$1');
      if (!/^[1-9]\d*$/.test(cleanedIfMatch)) {
        next(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'If-Match header must be a positive integer batch version',
          }),
        );
        return;
      }
      const expectedVersion = Number.parseInt(cleanedIfMatch, 10);

      const runTrigger = async (): Promise<{
        status: number;
        body: TriggerImportCommitResponse;
        replayed: boolean;
      }> => {
        return withTenant(deps.pool, tenant, async (client) => {
          const doEnqueue = async (): Promise<{
            status: number;
            body: TriggerImportCommitResponse;
          }> => {
            const batch = await importsRepo.getForPreviewEnqueue(client, batchId);
            if (!batch) {
              throw new AppError({
                status: 404,
                code: 'not_found',
                title: 'Not Found',
                detail: 'Import batch not found',
              });
            }

            if (batch.status !== 'validated') {
              throw new AppError({
                status: 409,
                code: 'import_state_invalid',
                title: 'Conflict',
                detail: `Cannot commit import batch in status "${batch.status}"`,
              });
            }

            if (batch.version !== expectedVersion) {
              throw new AppError({
                status: 409,
                code: 'version_conflict',
                title: 'Conflict',
                detail: `Batch version conflict: expected ${expectedVersion}, current ${batch.version}`,
              });
            }

            if (!deps.boss) {
              throw new Error('Job queue client is not configured');
            }

            const job = await enqueueJob(client, tenant, {
              type: 'imports.commit',
              payload: { batchId },
              requestId: req.requestId,
              boss: deps.boss,
              registry: jobRegistry,
            });

            return {
              status: 202,
              body: triggerImportCommitResponseSchema.parse({ jobId: job.id }),
            };
          };

          if (rawIdempotencyKey !== undefined) {
            const requestHash = createHash('sha256')
              .update(`${batchId}:${expectedVersion}`, 'utf8')
              .digest('hex');
            return withIdempotency(
              client,
              tenant,
              {
                route: 'POST /api/v1/orgs/:orgId/imports/:batchId/commit',
                key: rawIdempotencyKey,
                requestHash,
              },
              doEnqueue,
            );
          }

          const result = await doEnqueue();
          return { ...result, replayed: false };
        });
      };

      try {
        let outcome: Awaited<ReturnType<typeof runTrigger>>;
        try {
          outcome = await runTrigger();
        } catch (err) {
          if (err instanceof ConcurrentIdempotencyConflictError) {
            const replay = await resolveConcurrentIdempotencyReplay(deps.pool, tenant, err);
            if (replay) {
              res.setHeader('Idempotent-Replayed', 'true');
              res.status(replay.status).json(replay.body);
              return;
            }
          }
          throw err;
        }

        if (outcome.replayed) {
          res.setHeader('Idempotent-Replayed', 'true');
        }
        res.status(outcome.status).json(outcome.body);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
