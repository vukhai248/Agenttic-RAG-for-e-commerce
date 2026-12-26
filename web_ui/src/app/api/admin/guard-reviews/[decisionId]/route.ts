import { requireRole } from '@/lib/server/auth';
import {
  VALID_VERDICTS,
  guardErrorResponse,
  isValidDecisionId,
  proxyGuardAudit,
} from '@/lib/server/guard-audit';

type RouteContext = {
  params: Promise<{ decisionId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  try {
    const authResult = await requireRole(request, ['admin', 'staff']);
    if (authResult.errorResponse) {
      return authResult.errorResponse;
    }

    const { decisionId } = await context.params;
    if (!isValidDecisionId(decisionId)) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Mã quyết định không hợp lệ.'
      );
    }

    return proxyGuardAudit(
      `/v1/audit/decisions/${encodeURIComponent(decisionId)}`
    );
  } catch {
    return guardErrorResponse(
      'INTERNAL_ERROR',
      500,
      'Lỗi hệ thống khi tải chi tiết quyết định.'
    );
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const authResult = await requireRole(request, ['admin', 'staff']);
    if (authResult.errorResponse) {
      return authResult.errorResponse;
    }

    const { decisionId } = await context.params;
    if (!isValidDecisionId(decisionId)) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Mã quyết định không hợp lệ.'
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Dữ liệu JSON không hợp lệ.'
      );
    }

    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Nội dung yêu cầu không hợp lệ.'
      );
    }

    const body = rawBody as Record<string, unknown>;
    const verdict = body.verdict;
    if (typeof verdict !== 'string' || !VALID_VERDICTS.has(verdict)) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Giá trị verdict phải là approve hoặc reject.'
      );
    }

    const rawNote = body.note;
    if (rawNote !== undefined && typeof rawNote !== 'string') {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Ghi chú kiểm duyệt phải là chuỗi văn bản.'
      );
    }
    const note = rawNote ?? '';
    if (note.length > 1000) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Ghi chú kiểm duyệt tối đa 1000 ký tự.'
      );
    }

    const reviewer = (authResult.user.email || authResult.user.id || '')
      .trim()
      .slice(0, 200);
    if (!reviewer) {
      return guardErrorResponse(
        'INTERNAL_ERROR',
        500,
        'Không thể xác định người kiểm duyệt.'
      );
    }

    return proxyGuardAudit(
      `/v1/audit/decisions/${encodeURIComponent(decisionId)}/review`,
      {
        method: 'POST',
        body: { reviewer, verdict, note },
      }
    );
  } catch {
    return guardErrorResponse(
      'INTERNAL_ERROR',
      500,
      'Lỗi hệ thống khi gửi kết quả kiểm duyệt.'
    );
  }
}
