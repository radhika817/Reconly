import {
  aiMessagesListResponseSchema,
  aiSseAnswerPayloadSchema,
  aiSseErrorPayloadSchema,
  aiSseStartedPayloadSchema,
  aiSseWorkingPayloadSchema,
  askAiMessageResponseSchema,
  problemDetailsSchema,
  type AiMessageItem,
  type AiMessagesListResponse,
} from '@reconly/shared';
import { ApiError, NetworkError, apiFetch, getCsrfToken } from '../../lib/api';

export async function listAiMessages(
  orgId: string,
  exceptionId: string,
  params: { cursor?: string; limit?: number } = {},
): Promise<AiMessagesListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  const qs = search.toString();
  return apiFetch(
    `/orgs/${orgId}/exceptions/${exceptionId}/ai/messages${qs ? `?${qs}` : ''}`,
    { schema: aiMessagesListResponseSchema },
  );
}

export interface SendAiMessageOptions {
  idempotencyKey: string;
  onStarted?: (messageId: string) => void;
  onWorking?: (elapsedSeconds: number) => void;
  signal?: AbortSignal;
}

export async function sendAiMessage(
  orgId: string,
  exceptionId: string,
  body: { question: string; sessionId?: string },
  options: SendAiMessageOptions,
): Promise<AiMessageItem> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream, application/json',
    'Content-Type': 'application/json',
    'Idempotency-Key': options.idempotencyKey,
  };
  const csrf = getCsrfToken();
  if (csrf) {
    headers['X-CSRF-Token'] = csrf;
  }

  let res: Response;
  try {
    res = await fetch(`/api/v1/orgs/${orgId}/exceptions/${exceptionId}/ai/messages`, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new NetworkError();
  }

  if (!res.ok) {
    let parsedProblem = null;
    try {
      const json = await res.json();
      const checked = problemDetailsSchema.safeParse(json);
      if (checked.success) parsedProblem = checked.data;
    } catch {
      parsedProblem = null;
    }
    throw new ApiError({
      status: res.status,
      code: parsedProblem?.code ?? `http_${res.status}`,
      title: parsedProblem?.title ?? res.statusText,
      detail: parsedProblem?.detail ?? 'Request failed',
      requestId: parsedProblem?.request_id ?? res.headers.get('x-request-id') ?? 'unknown',
    });
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream') || !res.body) {
    const json = await res.json();
    const parsed = askAiMessageResponseSchema.parse(json);
    return parsed.assistantMessage;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const lines = block.split('\n');
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataStr += line.slice(5).trim();
        }
      }

      if (dataStr) {
        const parsedData = JSON.parse(dataStr) as unknown;
        if (currentEvent === 'started') {
          const ev = aiSseStartedPayloadSchema.parse(parsedData);
          options.onStarted?.(ev.messageId);
        } else if (currentEvent === 'working') {
          const ev = aiSseWorkingPayloadSchema.parse(parsedData);
          options.onWorking?.(ev.elapsedSeconds);
        } else if (currentEvent === 'answer') {
          const ev = aiSseAnswerPayloadSchema.parse(parsedData);
          return ev.assistantMessage;
        } else if (currentEvent === 'error') {
          const ev = aiSseErrorPayloadSchema.parse(parsedData);
          throw new ApiError({
            status: ev.code === 'ai_unavailable' ? 503 : 500,
            code: ev.code,
            title: 'AI Unavailable',
            detail: ev.message,
            requestId: ev.requestId,
          });
        }
      }
      currentEvent = '';
      idx = buffer.indexOf('\n\n');
    }
  }

  throw new NetworkError('Stream ended before receiving an answer');
}

