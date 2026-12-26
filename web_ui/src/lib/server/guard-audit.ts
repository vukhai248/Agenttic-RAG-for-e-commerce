import 'server-only';
import { NextResponse } from 'next/server';

const DEFAULT_AIG_URL = 'http://127.0.0.1:8091';
const DEFAULT_TIMEOUT_MS = 5000;

const UNAVAILABLE_MESSAGE =
  'Không thể kết nối dịch vụ AI-Guardrails để đọc nhật ký kiểm duyệt.';
const CONFIG_ERROR_MESSAGE =
  'Cấu hình địa chỉ dịch vụ AI-Guardrails không hợp lệ.';
const AUDIT_DISABLED_MESSAGE =
  'Nhật ký kiểm duyệt AI-Guardrails đang bị tắt trên dịch vụ sidecar.';
const AUTH_ERROR_MESSAGE =
  'Không thể xác thực với dịch vụ AI-Guardrails.';
const NOT_FOUND_MESSAGE = 'Không tìm thấy quyết định kiểm duyệt.';
const BAD_REQUEST_MESSAGE = 'Tham số yêu cầu không hợp lệ.';
const UPSTREAM_ERROR_MESSAGE =
  'Dịch vụ AI-Guardrails trả về lỗi khi xử lý yêu cầu.';

export const VALID_ACTIONS = new Set(['allow', 'mask', 'block', 'review']);
export const VALID_STATIONS = new Set(['input', 'context', 'output']);
export const VALID_REVIEW_STATUSES = new Set([
  'all',
  'pending',
  'approved',
  'rejected',
]);
export const VALID_VERDICTS = new Set(['approve', 'reject']);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const DECISION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface GuardAuditProxyOptions {
  method?: 'GET' | 'POST';
  searchParams?: URLSearchParams;
  body?: unknown;
}

export function guardErrorResponse(
  code: string,
  status: number,
  message: string
): NextResponse {
  return NextResponse.json({ error: { code, message } }, { status });
}

export function isValidIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function parseBoundedInt(
  raw: string | null,
  defaultValue: number,
  min: number,
  max?: number
): number | null {
  if (raw === null) {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return defaultValue;
  }
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < min) {
    return null;
  }
  if (max !== undefined && value > max) {
    return null;
  }
  return value;
}

export function isValidDecisionId(value: unknown): value is string {
  return typeof value === 'string' && DECISION_ID_RE.test(value);
}

function resolveBaseUrl(): string | null {
  const raw = (process.env.AIG_URL || DEFAULT_AIG_URL).trim();
  if (!raw.startsWith('http://') && !raw.startsWith('https://')) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.search || parsed.hash) {
      return null;
    }
    return raw.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function resolveTimeoutMs(): number {
  const raw = process.env.AIG_TIMEOUT_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return DEFAULT_TIMEOUT_MS;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_TIMEOUT_MS;
}

async function mapUpstreamError(response: Response): Promise<NextResponse> {
  const { status } = response;
  if (status === 401 || status === 403) {
    return guardErrorResponse('GUARD_AUDIT_AUTH_ERROR', 502, AUTH_ERROR_MESSAGE);
  }
  if (status === 404) {
    return guardErrorResponse('NOT_FOUND', 404, NOT_FOUND_MESSAGE);
  }
  if (status === 400 || status === 422) {
    return guardErrorResponse('BAD_REQUEST', 400, BAD_REQUEST_MESSAGE);
  }
  if (status === 503) {
    let detail = '';
    try {
      const payload: unknown = await response.json();
      if (
        payload &&
        typeof payload === 'object' &&
        'detail' in payload &&
        typeof (payload as { detail?: unknown }).detail === 'string'
      ) {
        detail = (payload as { detail: string }).detail;
      }
    } catch {
      // Upstream 503 response may not contain JSON.
    }
    if (detail.toLowerCase().includes('audit disabled')) {
      return guardErrorResponse('AUDIT_DISABLED', 503, AUDIT_DISABLED_MESSAGE);
    }
    return guardErrorResponse(
      'GUARD_AUDIT_UNAVAILABLE',
      503,
      UNAVAILABLE_MESSAGE
    );
  }
  return guardErrorResponse('GUARD_AUDIT_ERROR', 502, UPSTREAM_ERROR_MESSAGE);
}

export async function proxyGuardAudit(
  path: string,
  options: GuardAuditProxyOptions = {}
): Promise<NextResponse> {
  const baseUrl = resolveBaseUrl();
  if (!baseUrl) {
    return guardErrorResponse(
      'GUARD_AUDIT_UNAVAILABLE',
      503,
      CONFIG_ERROR_MESSAGE
    );
  }

  const method = options.method ?? 'GET';
  const query = options.searchParams?.toString() ?? '';
  const targetUrl = `${baseUrl}${path}${query ? `?${query}` : ''}`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const apiKey = process.env.AIG_KEY?.trim();
  if (apiKey) {
    headers['X-AIG-Key'] = apiKey;
  }

  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(targetUrl, {
      method,
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(resolveTimeoutMs()),
    });
  } catch {
    return guardErrorResponse(
      'GUARD_AUDIT_UNAVAILABLE',
      503,
      UNAVAILABLE_MESSAGE
    );
  }

  if (!response.ok) {
    return mapUpstreamError(response);
  }

  try {
    const data: unknown = await response.json();
    return NextResponse.json(data, { status: response.status });
  } catch {
    return guardErrorResponse('GUARD_AUDIT_ERROR', 502, UPSTREAM_ERROR_MESSAGE);
  }
}
