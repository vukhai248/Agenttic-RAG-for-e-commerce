import { requireRole } from '@/lib/server/auth';
import {
  VALID_ACTIONS,
  VALID_REVIEW_STATUSES,
  VALID_STATIONS,
  guardErrorResponse,
  isValidIsoDate,
  parseBoundedInt,
  proxyGuardAudit,
} from '@/lib/server/guard-audit';

export async function GET(request: Request) {
  try {
    const authResult = await requireRole(request, ['admin', 'staff']);
    if (authResult.errorResponse) {
      return authResult.errorResponse;
    }

    const { searchParams } = new URL(request.url);
    const params = new URLSearchParams();

    const action = searchParams.get('action')?.trim();
    if (action) {
      if (!VALID_ACTIONS.has(action)) {
        return guardErrorResponse(
          'BAD_REQUEST',
          400,
          'Giá trị action không hợp lệ.'
        );
      }
      params.set('action', action);
    }

    const station = searchParams.get('station')?.trim();
    if (station) {
      if (!VALID_STATIONS.has(station)) {
        return guardErrorResponse(
          'BAD_REQUEST',
          400,
          'Giá trị station không hợp lệ.'
        );
      }
      params.set('station', station);
    }

    const reviewStatus = searchParams.get('review_status')?.trim();
    if (reviewStatus) {
      if (!VALID_REVIEW_STATUSES.has(reviewStatus)) {
        return guardErrorResponse(
          'BAD_REQUEST',
          400,
          'Giá trị review_status không hợp lệ.'
        );
      }
      params.set('review_status', reviewStatus);
    }

    const qRaw = searchParams.get('q');
    if (qRaw !== null) {
      const q = qRaw.trim().slice(0, 200);
      if (q) {
        params.set('q', q);
      }
    }

    const dateFrom = searchParams.get('date_from')?.trim();
    if (dateFrom) {
      if (!isValidIsoDate(dateFrom)) {
        return guardErrorResponse(
          'BAD_REQUEST',
          400,
          'Định dạng date_from không hợp lệ (YYYY-MM-DD).'
        );
      }
      params.set('date_from', dateFrom);
    }

    const dateTo = searchParams.get('date_to')?.trim();
    if (dateTo) {
      if (!isValidIsoDate(dateTo)) {
        return guardErrorResponse(
          'BAD_REQUEST',
          400,
          'Định dạng date_to không hợp lệ (YYYY-MM-DD).'
        );
      }
      params.set('date_to', dateTo);
    }

    const limit = parseBoundedInt(searchParams.get('limit'), 50, 1, 200);
    if (limit === null) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Giá trị limit phải là số nguyên từ 1 đến 200.'
      );
    }
    params.set('limit', String(limit));

    const offset = parseBoundedInt(searchParams.get('offset'), 0, 0);
    if (offset === null) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Giá trị offset phải là số nguyên lớn hơn hoặc bằng 0.'
      );
    }
    params.set('offset', String(offset));

    return proxyGuardAudit('/v1/audit/decisions', { searchParams: params });
  } catch {
    return guardErrorResponse(
      'INTERNAL_ERROR',
      500,
      'Lỗi hệ thống khi tải danh sách kiểm duyệt.'
    );
  }
}
