import { requireRole } from '@/lib/server/auth';
import {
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

    const days = parseBoundedInt(searchParams.get('days'), 14, 1, 365);
    if (days === null) {
      return guardErrorResponse(
        'BAD_REQUEST',
        400,
        'Giá trị days phải là số nguyên từ 1 đến 365.'
      );
    }
    params.set('days', String(days));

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

    return proxyGuardAudit('/v1/audit/stats', { searchParams: params });
  } catch {
    return guardErrorResponse(
      'INTERNAL_ERROR',
      500,
      'Lỗi hệ thống khi tải thống kê kiểm duyệt.'
    );
  }
}
