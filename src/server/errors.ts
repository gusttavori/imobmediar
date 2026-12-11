import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import { ZodError } from 'zod';
import { DomainRuleError } from '../lib/domain-rules.ts';
import { FileValidationError } from '../lib/file-security.ts';

export function attachRequestId(req: Request, res: Response, next: NextFunction): void {
  const requestId = crypto.randomUUID();
  (req as Request & { requestId?: string }).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function sendError(
  req: Request,
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: Array<{ field?: string; issue: string }>
): void {
  const requestId = (req as Request & { requestId?: string }).requestId ?? crypto.randomUUID();
  res.status(statusCode).json({
    error: {
      code,
      message,
      ...(details && details.length > 0 ? { details } : {}),
      request_id: requestId,
    },
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof DomainRuleError) {
    sendError(req, res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  if (err instanceof FileValidationError) {
    sendError(req, res, err.statusCode, err.code, err.message);
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      issue: issue.message,
    }));
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Não foi possível validar os dados enviados.', details);
    return;
  }

  const bodyErr = err as { type?: string; status?: number; statusCode?: number };
  if (bodyErr?.type === 'entity.too.large' || bodyErr?.status === 413 || bodyErr?.statusCode === 413) {
    sendError(req, res, 413, 'PAYLOAD_TOO_LARGE', 'O tamanho da requisição excede o limite permitido.');
    return;
  }

  if (err instanceof SyntaxError && (bodyErr?.status === 400 || bodyErr?.statusCode === 400)) {
    sendError(req, res, 400, 'VALIDATION_ERROR', 'Corpo JSON malformado.');
    return;
  }

  const pgCode = (err as { code?: string })?.code;
  if (pgCode === '23505') {
    sendError(req, res, 409, 'DUPLICATE_RESOURCE', 'Já existe um registro com este identificador ou valor único.');
    return;
  }
  if (pgCode === '23503') {
    sendError(req, res, 422, 'VALIDATION_ERROR', 'Referência inválida ou pertencente a outra organização.');
    return;
  }

  console.error('Unhandled API error:', err);
  sendError(req, res, 500, 'INTERNAL_ERROR', 'Erro interno ao processar a solicitação.');
}

export function parsePagination(query: Request['query']): {
  page: number;
  limit: number;
  offset: number;
  search: string;
  order: 'asc' | 'desc';
  sort: string;
} {
  const rawPage = Number(query.page ?? 1);
  const rawLimit = Number(query.limit ?? 20);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 20;
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
  const order = query.order === 'asc' ? 'asc' : 'desc';
  const sort = typeof query.sort === 'string' ? query.sort.trim() : 'created_at';
  return { page, limit, offset: (page - 1) * limit, search, order, sort };
}

export function sendPaginated<T>(
  res: Response,
  data: T[],
  total: number,
  page: number,
  limit: number
): void {
  res.json({
    data,
    pagination: {
      page,
      limit,
      total,
      total_pages: total === 0 ? 0 : Math.ceil(total / limit),
    },
  });
}
