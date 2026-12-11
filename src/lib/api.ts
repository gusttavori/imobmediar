export class ApiError extends Error {
  status: number;
  code: string;
  details?: Array<{ field?: string; issue: string }>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Array<{ field?: string; issue: string }>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type TokenGetter = () => Promise<string | null>;

let tokenGetter: TokenGetter = async () => null;

export function registerTokenGetter(fn: TokenGetter) {
  tokenGetter = fn;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    idempotent?: boolean;
    idempotencyKey?: string;
  } = {}
): Promise<T> {
  const token = await tokenGetter();
  const headers: Record<string, string> = {};

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  } else if (options.idempotent) {
    headers['Idempotency-Key'] = crypto.randomUUID();
  }

  const res = await fetch(`/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const contentType = res.headers.get('content-type') ?? '';
  const payload = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    const errObj = payload?.error;
    throw new ApiError(
      res.status,
      errObj?.code ?? 'API_ERROR',
      errObj?.message ?? 'Não foi possível concluir a operação.',
      errObj?.details
    );
  }

  return payload as T;
}

export function formatBRL(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return '—';
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatDateBR(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR').format(d);
}

export function formatDateTimeBR(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(d);
}

export const LABELS = {
  propertyStatus: {
    draft: 'Rascunho',
    available: 'Disponível',
    reserved: 'Reservado',
    negotiating: 'Em negociação',
    sold: 'Vendido',
    rented: 'Alugado',
    inactive: 'Inativo',
    archived: 'Arquivado',
  } as Record<string, string>,
  propertyPurpose: {
    sale: 'Venda',
    rent: 'Locação',
    sale_and_rent: 'Venda e Locação',
  } as Record<string, string>,
  propertyType: {
    apartment: 'Apartamento',
    house: 'Casa',
    commercial: 'Comercial',
    land: 'Terreno',
    penthouse: 'Cobertura',
    rural: 'Rural',
  } as Record<string, string>,
  leadStatus: {
    new: 'Novo',
    contacted: 'Contatado',
    qualified: 'Qualificado',
    converted: 'Convertido',
    discarded: 'Descartado',
  } as Record<string, string>,
  priority: {
    low: 'Baixa',
    normal: 'Normal',
    high: 'Alta',
    urgent: 'Urgente',
  } as Record<string, string>,
  operationType: {
    buy: 'Compra',
    sell: 'Captação/Venda',
    rent: 'Locação',
    general: 'Geral',
  } as Record<string, string>,
  commissionStatus: {
    pending: 'Pendente',
    approved: 'Aprovada',
    paid: 'Paga',
    cancelled: 'Cancelada',
  } as Record<string, string>,
  proposalStatus: {
    draft: 'Rascunho',
    sent: 'Enviada',
    countered: 'Contraproposta',
    accepted: 'Aceita',
    rejected: 'Recusada',
    expired: 'Expirada',
    cancelled: 'Cancelada',
  } as Record<string, string>,
};
