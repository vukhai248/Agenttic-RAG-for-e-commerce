'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  Shield,
  RefreshCw,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  EyeOff,
  Ban,
  Clock,
  Search,
  ChevronLeft,
  ChevronRight,
  Info,
  X,
  Lock,
  History,
  FileWarning,
} from 'lucide-react';

type GuardAction = 'allow' | 'mask' | 'block' | 'review';
type GuardStation = 'input' | 'context' | 'output';
type GuardRisk = 'low' | 'medium' | 'high';
type ReviewVerdict = 'approve' | 'reject';
type ReviewStatus = 'pending' | 'approved' | 'rejected';
type ReviewFilterStatus = 'all' | 'pending' | 'approved' | 'rejected';
type StatsDays = 7 | 14 | 30;
type QueueTab = 'pending' | 'review_all' | 'approved' | 'rejected' | 'all_decisions';

interface GuardFinding {
  detector: string;
  kind: string;
  severity: string;
  score?: number | null;
  span?: unknown;
  evidence: string;
  technique?: string | null;
}

interface GuardReviewEntry {
  reviewer: string;
  verdict: ReviewVerdict;
  note: string;
  ts: string;
}

interface DecisionItem {
  id: string;
  ts: string;
  station: GuardStation | string;
  source: string;
  session_ref: string | null;
  user_ref_hash: string | null;
  arm: string | null;
  action: GuardAction;
  risk: GuardRisk | string;
  reasons: string[];
  findings: GuardFinding[];
  text_redacted: string;
  latency_ms: number;
  degraded: boolean;
  config_version: string;
  latest_review: GuardReviewEntry | null;
  review_count: number;
  review_status: ReviewStatus;
}

interface DecisionDetail extends DecisionItem {
  reviews: GuardReviewEntry[];
}

interface ActionTotals {
  allow: number;
  mask: number;
  block: number;
  review: number;
  total: number;
}

interface DailyStatsRow extends ActionTotals {
  date: string;
}

interface GuardStatsResponse {
  date_from: string;
  date_to: string;
  latest_date: string | null;
  by_day: DailyStatsRow[];
  totals: ActionTotals;
  overall_totals: ActionTotals;
  by_station: {
    input: ActionTotals;
    context: ActionTotals;
    output: ActionTotals;
  };
  pending_reviews: number;
  reviewed_counts: {
    approve: number;
    reject: number;
  };
}

interface DecisionListResponse {
  items: DecisionItem[];
  total: number;
  limit: number;
  offset: number;
}

const PAGE_SIZE = 20;

const ACTION_META: Record<
  GuardAction,
  { label: string; badgeClass: string; barClass: string; dotClass: string }
> = {
  allow: {
    label: 'Cho phép',
    badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20',
    barClass: 'bg-emerald-500',
    dotClass: 'bg-emerald-500',
  },
  mask: {
    label: 'Đã che',
    badgeClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20',
    barClass: 'bg-sky-500',
    dotClass: 'bg-sky-500',
  },
  block: {
    label: 'Đã chặn',
    badgeClass: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20',
    barClass: 'bg-rose-500',
    dotClass: 'bg-rose-500',
  },
  review: {
    label: 'Xem xét',
    badgeClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20',
    barClass: 'bg-amber-500',
    dotClass: 'bg-amber-500',
  },
};

const STATION_LABELS: Record<string, string> = {
  input: 'input',
  context: 'context',
  output: 'output',
};

const QUEUE_TABS: Array<{
  key: QueueTab;
  label: string;
  action: GuardAction | '';
  reviewStatus: ReviewFilterStatus;
}> = [
  { key: 'pending', label: 'Chờ kiểm duyệt', action: 'review', reviewStatus: 'pending' },
  { key: 'review_all', label: 'Tất cả ca review', action: 'review', reviewStatus: 'all' },
  { key: 'approved', label: 'Đã duyệt', action: 'review', reviewStatus: 'approved' },
  { key: 'rejected', label: 'Từ chối', action: 'review', reviewStatus: 'rejected' },
  { key: 'all_decisions', label: 'Tất cả quyết định', action: '', reviewStatus: 'all' },
];

function extractApiError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object') {
    const obj = payload as { error?: unknown; message?: unknown };
    if (obj.error && typeof obj.error === 'object') {
      const errObj = obj.error as { message?: unknown };
      if (typeof errObj.message === 'string' && errObj.message.trim()) {
        return errObj.message.trim();
      }
    }
    if (typeof obj.error === 'string' && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.message === 'string' && obj.message.trim()) {
      return obj.message.trim();
    }
  }
  return fallback;
}

function formatDateTime(ts: string | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatShortDate(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatSpan(span: unknown): string | null {
  if (span === null || span === undefined) return null;
  if (typeof span === 'string' || typeof span === 'number') return String(span);
  if (Array.isArray(span)) return `[${span.join(', ')}]`;
  try {
    return JSON.stringify(span);
  } catch {
    return null;
  }
}

function renderActionBadge(action: GuardAction | string) {
  const meta = ACTION_META[action as GuardAction];
  if (!meta) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-muted text-muted-foreground">
        {action}
      </span>
    );
  }
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold whitespace-nowrap ${meta.badgeClass}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
      <span>{meta.label}</span>
    </span>
  );
}

function renderRiskBadge(risk: string) {
  const normalized = risk.toLowerCase();
  if (normalized === 'high') {
    return (
      <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-destructive/10 text-destructive whitespace-nowrap">
        Cao
      </span>
    );
  }
  if (normalized === 'medium') {
    return (
      <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 whitespace-nowrap">
        Trung bình
      </span>
    );
  }
  return (
    <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
      Thấp
    </span>
  );
}

function renderReviewStatusBadge(status: ReviewStatus | string) {
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 whitespace-nowrap">
        Đã chấp thuận
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 whitespace-nowrap">
        Từ chối
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 whitespace-nowrap">
      Chờ duyệt
    </span>
  );
}

export default function AdminGuardReviewPanel() {
  // Stats state
  const [statsDays, setStatsDays] = useState<StatsDays>(14);
  const [statsStation, setStatsStation] = useState<GuardStation | ''>('');
  const [stats, setStats] = useState<GuardStatsResponse | null>(null);
  const [isStatsLoading, setIsStatsLoading] = useState<boolean>(false);
  const [statsError, setStatsError] = useState<string | null>(null);

  // Queue list state
  const [activeTab, setActiveTab] = useState<QueueTab>('pending');
  const [actionFilter, setActionFilter] = useState<GuardAction | ''>('review');
  const [reviewStatusFilter, setReviewStatusFilter] = useState<ReviewFilterStatus>('pending');
  const [stationFilter, setStationFilter] = useState<GuardStation | ''>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [offset, setOffset] = useState<number>(0);

  const [items, setItems] = useState<DecisionItem[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [isListLoading, setIsListLoading] = useState<boolean>(false);
  const [listError, setListError] = useState<string | null>(null);

  // Selected detail & human review form state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<DecisionDetail | null>(null);
  const [isDetailLoading, setIsDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [note, setNote] = useState<string>('');
  const [submittingVerdict, setSubmittingVerdict] = useState<ReviewVerdict | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Sequence guards to avoid stale responses overwriting newer state
  const statsReqRef = useRef(0);
  const listReqRef = useRef(0);
  const detailReqRef = useRef(0);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const trimmed = searchInput.trim();
      setSearchQuery((prev) => {
        if (prev !== trimmed) {
          setOffset(0);
        }
        return trimmed;
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const getAuthToken = useCallback(async (): Promise<{ token: string | null; error: string | null }> => {
    if (!isSupabaseConfigured) {
      return {
        token: null,
        error:
          'Chưa cấu hình Supabase (NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY). Không thể xác thực để tải dữ liệu AI-Guardrails.',
      };
    }
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token ?? null;
      if (!token) {
        return {
          token: null,
          error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
        };
      }
      return { token, error: null };
    } catch {
      return {
        token: null,
        error: 'Không thể lấy phiên đăng nhập hiện tại. Vui lòng thử lại.',
      };
    }
  }, []);

  const fetchStats = useCallback(async () => {
    const reqId = ++statsReqRef.current;
    setIsStatsLoading(true);
    setStatsError(null);

    const { token, error } = await getAuthToken();
    if (reqId !== statsReqRef.current) return;
    if (!token) {
      setStats(null);
      setStatsError(error);
      setIsStatsLoading(false);
      return;
    }

    try {
      const params = new URLSearchParams({ days: String(statsDays) });
      if (statsStation) {
        params.set('station', statsStation);
      }
      const res = await fetch(`/api/admin/guard-stats?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (reqId !== statsReqRef.current) return;
      if (!res.ok) {
        setStats(null);
        setStatsError(
          extractApiError(data, `Không thể tải thống kê AI-Guardrails (HTTP ${res.status}).`)
        );
        return;
      }
      setStats(data as GuardStatsResponse);
    } catch {
      if (reqId !== statsReqRef.current) return;
      setStats(null);
      setStatsError('Không thể kết nối API thống kê AI-Guardrails. Vui lòng kiểm tra máy chủ.');
    } finally {
      if (reqId === statsReqRef.current) {
        setIsStatsLoading(false);
      }
    }
  }, [getAuthToken, statsDays, statsStation]);

  const fetchList = useCallback(async () => {
    const reqId = ++listReqRef.current;
    setIsListLoading(true);
    setListError(null);

    const { token, error } = await getAuthToken();
    if (reqId !== listReqRef.current) return;
    if (!token) {
      setItems([]);
      setTotal(0);
      setListError(error);
      setIsListLoading(false);
      return;
    }

    try {
      const params = new URLSearchParams({
        action: actionFilter,
        station: stationFilter,
        review_status: reviewStatusFilter,
        q: searchQuery,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      const res = await fetch(`/api/admin/guard-reviews?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (reqId !== listReqRef.current) return;
      if (!res.ok) {
        setItems([]);
        setTotal(0);
        setListError(
          extractApiError(data, `Không thể tải hàng đợi kiểm duyệt (HTTP ${res.status}).`)
        );
        return;
      }
      const parsed = data as DecisionListResponse;
      setItems(Array.isArray(parsed.items) ? parsed.items : []);
      setTotal(typeof parsed.total === 'number' ? parsed.total : 0);
    } catch {
      if (reqId !== listReqRef.current) return;
      setItems([]);
      setTotal(0);
      setListError('Không thể kết nối API kiểm duyệt AI-Guardrails. Vui lòng kiểm tra máy chủ.');
    } finally {
      if (reqId === listReqRef.current) {
        setIsListLoading(false);
      }
    }
  }, [actionFilter, getAuthToken, offset, reviewStatusFilter, searchQuery, stationFilter]);

  const fetchDetail = useCallback(
    async (decisionId: string) => {
      const reqId = ++detailReqRef.current;
      setIsDetailLoading(true);
      setDetailError(null);

      const { token, error } = await getAuthToken();
      if (reqId !== detailReqRef.current) return;
      if (!token) {
        setSelectedDetail(null);
        setDetailError(error);
        setIsDetailLoading(false);
        return;
      }

      try {
        const res = await fetch(
          `/api/admin/guard-reviews/${encodeURIComponent(decisionId)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
          }
        );
        let data: unknown = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (reqId !== detailReqRef.current) return;
        if (!res.ok) {
          setSelectedDetail(null);
          setDetailError(
            extractApiError(data, `Không thể tải chi tiết quyết định (HTTP ${res.status}).`)
          );
          return;
        }
        setSelectedDetail(data as DecisionDetail);
      } catch {
        if (reqId !== detailReqRef.current) return;
        setSelectedDetail(null);
        setDetailError('Không thể kết nối API chi tiết quyết định.');
      } finally {
        if (reqId === detailReqRef.current) {
          setIsDetailLoading(false);
        }
      }
    },
    [getAuthToken]
  );

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        void fetchStats();
      }
    });
    return () => {
      active = false;
    };
  }, [fetchStats]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        void fetchList();
      }
    });
    return () => {
      active = false;
    };
  }, [fetchList]);

  useEffect(() => {
    if (!selectedId) {
      detailReqRef.current += 1;
      return;
    }
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        void fetchDetail(selectedId);
      }
    });
    return () => {
      active = false;
    };
  }, [fetchDetail, selectedId]);

  const handleRefreshAll = () => {
    fetchStats();
    fetchList();
    if (selectedId) {
      fetchDetail(selectedId);
    }
  };

  const handleTabChange = (tab: QueueTab) => {
    const def = QUEUE_TABS.find((t) => t.key === tab);
    if (!def) return;
    setActiveTab(tab);
    setActionFilter(def.action);
    setReviewStatusFilter(def.reviewStatus);
    setOffset(0);
  };

  const handleActionSelectChange = (value: GuardAction | '') => {
    setActionFilter(value);
    setOffset(0);
    if (value !== 'review') {
      setActiveTab('all_decisions');
      setReviewStatusFilter('all');
    } else if (activeTab === 'all_decisions') {
      setActiveTab('review_all');
    }
  };

  const handleCloseDetail = () => {
    detailReqRef.current += 1;
    setSelectedId(null);
    setSelectedDetail(null);
    setDetailError(null);
    setIsDetailLoading(false);
    setNote('');
    setReviewFeedback(null);
  };

  const handleSelectRow = (id: string) => {
    if (id === selectedId) return;
    setSelectedId(id);
    setSelectedDetail(null);
    setDetailError(null);
    setNote('');
    setReviewFeedback(null);
  };

  const handleSubmitReview = async (verdict: ReviewVerdict) => {
    if (!selectedId || submittingVerdict !== null) return;
    setSubmittingVerdict(verdict);
    setReviewFeedback(null);

    const { token, error } = await getAuthToken();
    if (!token) {
      setReviewFeedback({
        type: 'error',
        message: error || 'Không thể xác thực để gửi kết quả kiểm duyệt.',
      });
      setSubmittingVerdict(null);
      return;
    }

    try {
      const res = await fetch(
        `/api/admin/guard-reviews/${encodeURIComponent(selectedId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            verdict,
            note: note.trim(),
          }),
        }
      );
      let data: unknown = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok) {
        setReviewFeedback({
          type: 'error',
          message: extractApiError(
            data,
            `Gửi kết quả kiểm duyệt thất bại (HTTP ${res.status}).`
          ),
        });
        return;
      }
      setSelectedDetail(data as DecisionDetail);
      setNote('');
      setReviewFeedback({
        type: 'success',
        message:
          verdict === 'approve'
            ? 'Đã lưu kiểm duyệt: Chấp thuận (An toàn).'
            : 'Đã lưu kiểm duyệt: Xác nhận vi phạm (Reject).',
      });
      await Promise.all([fetchList(), fetchStats()]);
    } catch {
      setReviewFeedback({
        type: 'error',
        message: 'Lỗi kết nối khi gửi kết quả kiểm duyệt. Vui lòng thử lại.',
      });
    } finally {
      setSubmittingVerdict(null);
    }
  };

  const combinedError = statsError || listError;
  const isRefreshing = isStatsLoading || isListLoading;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + items.length, total);
  const canPrev = offset > 0 && !isListLoading;
  const canNext = offset + PAGE_SIZE < total && !isListLoading;
  const hasHistoricalOnlyData =
    stats !== null && stats.totals.total === 0 && stats.overall_totals.total > 0;

  return (
    <div className="space-y-6" data-testid="panel-guard-reviews">
      {/* 1. HEADER */}
      <div className="border-b border-border pb-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2">
            <Shield className="w-5 h-5 text-primary" />
            <span>Xem xét &amp; Thống kê AI-Guardrails</span>
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Theo dõi phân bố quyết định 4 mức (allow / mask / block / review) và kiểm duyệt thủ công hàng đợi audit SQLite đã che PII.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefreshAll}
          disabled={isRefreshing}
          className="flex items-center gap-1.5 h-9 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors cursor-pointer disabled:opacity-50"
          data-testid="guard-reviews-refresh-btn"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>Làm mới</span>
        </button>
      </div>

      {/* 2. OFFLINE / ERROR BANNER */}
      {combinedError && (
        <div
          className="rounded-2xl border border-destructive/30 bg-destructive/10 p-4 flex items-start gap-3 text-xs"
          role="alert"
        >
          <AlertTriangle className="w-4 h-4 text-destructive flex-shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold text-destructive">{combinedError}</p>
            <p className="text-muted-foreground">
              Gợi ý: Kiểm tra tiến trình <code className="px-1 py-0.5 rounded bg-background border border-border font-mono text-[11px]">ai-guardrails serve</code> đang chạy và cấu hình <code className="px-1 py-0.5 rounded bg-background border border-border font-mono text-[11px]">AIG_URL</code> (cùng <code className="px-1 py-0.5 rounded bg-background border border-border font-mono text-[11px]">AIG_KEY</code> nếu bật xác thực). Không hiển thị dữ liệu giả lập.
            </p>
          </div>
        </div>
      )}

      {/* 3. KPI CARDS (5 COMPACT CARDS) */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
          {/* allow */}
          <div className="rounded-2xl border border-border bg-card/45 p-4 flex items-center justify-between shadow-sm">
            <div className="space-y-0.5 min-w-0">
              <span className="text-[11px] font-semibold text-muted-foreground block">
                Cho phép (allow)
              </span>
              <span className="text-lg font-black text-emerald-600 dark:text-emerald-400 block">
                {stats ? stats.totals.allow.toLocaleString('vi-VN') : '—'}
              </span>
              {stats && stats.overall_totals.allow !== stats.totals.allow && (
                <span className="text-[10px] text-muted-foreground block">
                  Toàn thời gian: {stats.overall_totals.allow.toLocaleString('vi-VN')}
                </span>
              )}
            </div>
            <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex-shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>

          {/* mask */}
          <div className="rounded-2xl border border-border bg-card/45 p-4 flex items-center justify-between shadow-sm">
            <div className="space-y-0.5 min-w-0">
              <span className="text-[11px] font-semibold text-muted-foreground block">
                Đã che (mask)
              </span>
              <span className="text-lg font-black text-sky-600 dark:text-sky-400 block">
                {stats ? stats.totals.mask.toLocaleString('vi-VN') : '—'}
              </span>
              {stats && stats.overall_totals.mask !== stats.totals.mask && (
                <span className="text-[10px] text-muted-foreground block">
                  Toàn thời gian: {stats.overall_totals.mask.toLocaleString('vi-VN')}
                </span>
              )}
            </div>
            <div className="p-2.5 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex-shrink-0">
              <EyeOff className="w-5 h-5" />
            </div>
          </div>

          {/* block */}
          <div className="rounded-2xl border border-border bg-card/45 p-4 flex items-center justify-between shadow-sm">
            <div className="space-y-0.5 min-w-0">
              <span className="text-[11px] font-semibold text-muted-foreground block">
                Đã chặn (block)
              </span>
              <span className="text-lg font-black text-rose-600 dark:text-rose-400 block">
                {stats ? stats.totals.block.toLocaleString('vi-VN') : '—'}
              </span>
              {stats && stats.overall_totals.block !== stats.totals.block && (
                <span className="text-[10px] text-muted-foreground block">
                  Toàn thời gian: {stats.overall_totals.block.toLocaleString('vi-VN')}
                </span>
              )}
            </div>
            <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex-shrink-0">
              <Ban className="w-5 h-5" />
            </div>
          </div>

          {/* review */}
          <div className="rounded-2xl border border-border bg-card/45 p-4 flex items-center justify-between shadow-sm">
            <div className="space-y-0.5 min-w-0">
              <span className="text-[11px] font-semibold text-muted-foreground block">
                Xem xét (review)
              </span>
              <span className="text-lg font-black text-amber-600 dark:text-amber-400 block">
                {stats ? stats.totals.review.toLocaleString('vi-VN') : '—'}
              </span>
              {stats && stats.overall_totals.review !== stats.totals.review && (
                <span className="text-[10px] text-muted-foreground block">
                  Toàn thời gian: {stats.overall_totals.review.toLocaleString('vi-VN')}
                </span>
              )}
            </div>
            <div className="p-2.5 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex-shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
          </div>

          {/* pending_reviews */}
          <div className="rounded-2xl border border-amber-500/35 bg-amber-500/5 p-4 flex items-center justify-between shadow-sm col-span-2 md:col-span-1">
            <div className="space-y-0.5 min-w-0">
              <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 block">
                Chờ kiểm duyệt
              </span>
              <span className="text-lg font-black text-foreground block">
                {stats ? stats.pending_reviews.toLocaleString('vi-VN') : '—'}
              </span>
              {stats && (
                <span className="text-[10px] text-muted-foreground block">
                  Đã duyệt: {stats.reviewed_counts.approve} · Từ chối: {stats.reviewed_counts.reject}
                </span>
              )}
            </div>
            <div className="p-2.5 rounded-xl bg-primary/10 text-primary flex-shrink-0">
              <Clock className="w-5 h-5" />
            </div>
          </div>
        </div>

        {hasHistoricalOnlyData && (
          <div className="flex items-center gap-2 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
            <Info className="w-3.5 h-3.5 flex-shrink-0" />
            <span>
              Trong {statsDays} ngày gần đây ({formatShortDate(stats.date_from)} – {formatShortDate(stats.date_to)}) chưa có bản ghi. Dữ liệu mới nhất vào ngày{' '}
              <strong>{stats.latest_date ? formatShortDate(stats.latest_date) : '—'}</strong> (tổng toàn thời gian: {stats.overall_totals.total.toLocaleString('vi-VN')} quyết định).
            </span>
          </div>
        )}
      </div>

      {/* 4. DAILY 4-LEVEL STATISTICS TABLE */}
      <div className="rounded-2xl border border-border bg-card/40 p-5 space-y-4 shadow-sm">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-border/60 pb-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-bold text-foreground">
              Thống kê quyết định theo ngày
            </h2>
            <p className="text-[11px] text-muted-foreground">
              {stats
                ? `Kỳ ${formatShortDate(stats.date_from)} – ${formatShortDate(stats.date_to)} · Tổng trong kỳ: ${stats.totals.total.toLocaleString('vi-VN')} · Toàn thời gian: ${stats.overall_totals.total.toLocaleString('vi-VN')}`
                : 'Phân bố allow / mask / block / review theo từng ngày UTC'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-border bg-background p-0.5 text-xs">
              {([7, 14, 30] as StatsDays[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setStatsDays(d)}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-all cursor-pointer ${
                    statsDays === d
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {d} ngày
                </button>
              ))}
            </div>

            <select
              value={statsStation}
              onChange={(e) => setStatsStation(e.target.value as GuardStation | '')}
              className="h-8 px-2.5 rounded-lg border border-border bg-background text-foreground text-xs focus:outline-none focus:border-primary cursor-pointer"
              aria-label="Lọc trạm thống kê"
            >
              <option value="">Tất cả trạm</option>
              <option value="input">input</option>
              <option value="context">context</option>
              <option value="output">output</option>
            </select>
          </div>
        </div>

        {/* Station summary chips + legend */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
            {(['allow', 'mask', 'block', 'review'] as GuardAction[]).map((key) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-sm ${ACTION_META[key].barClass}`} />
                <span>{ACTION_META[key].label} ({key})</span>
              </span>
            ))}
          </div>

          {stats && (
            <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-muted-foreground">
              {(['input', 'context', 'output'] as GuardStation[]).map((st) => (
                <span
                  key={st}
                  className="px-2 py-0.5 rounded-md border border-border bg-background"
                >
                  {st}: {stats.by_station[st]?.total ?? 0}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border overflow-hidden overflow-x-auto bg-background/40">
          {isStatsLoading && !stats ? (
            <div className="p-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>Đang tải thống kê theo ngày...</span>
            </div>
          ) : stats && stats.by_day.length > 0 ? (
            <table className="w-full text-xs min-w-[680px]" data-testid="guard-stats-table">
              <thead className="bg-muted/50 text-muted-foreground uppercase text-[11px]">
                <tr>
                  <th className="text-left font-semibold px-4 py-2.5">Ngày</th>
                  <th className="text-right font-semibold px-3 py-2.5 text-emerald-600 dark:text-emerald-400">Cho phép</th>
                  <th className="text-right font-semibold px-3 py-2.5 text-sky-600 dark:text-sky-400">Đã che</th>
                  <th className="text-right font-semibold px-3 py-2.5 text-rose-600 dark:text-rose-400">Đã chặn</th>
                  <th className="text-right font-semibold px-3 py-2.5 text-amber-600 dark:text-amber-400">Xem xét</th>
                  <th className="text-right font-semibold px-3 py-2.5">Tổng</th>
                  <th className="text-left font-semibold px-4 py-2.5 w-[220px]">Phân bố</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {stats.by_day.map((row) => {
                  const denom = row.total > 0 ? row.total : 1;
                  const pAllow = (row.allow / denom) * 100;
                  const pMask = (row.mask / denom) * 100;
                  const pBlock = (row.block / denom) * 100;
                  const pReview = (row.review / denom) * 100;
                  return (
                    <tr key={row.date} className="hover:bg-muted/25 transition-colors">
                      <td className="px-4 py-2.5 font-mono font-semibold text-foreground whitespace-nowrap">
                        {row.date}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">
                        {row.allow}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-sky-600 dark:text-sky-400 font-medium">
                        {row.mask}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-rose-600 dark:text-rose-400 font-medium">
                        {row.block}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-amber-600 dark:text-amber-400 font-medium">
                        {row.review}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-bold text-foreground">
                        {row.total}
                      </td>
                      <td className="px-4 py-2.5">
                        <div
                          className="h-2.5 w-full min-w-[140px] rounded-full overflow-hidden bg-muted flex"
                          title={`allow: ${row.allow} · mask: ${row.mask} · block: ${row.block} · review: ${row.review}`}
                        >
                          {row.allow > 0 && (
                            <div
                              className="h-full bg-emerald-500 transition-all"
                              style={{ width: `${pAllow}%` }}
                            />
                          )}
                          {row.mask > 0 && (
                            <div
                              className="h-full bg-sky-500 transition-all"
                              style={{ width: `${pMask}%` }}
                            />
                          )}
                          {row.block > 0 && (
                            <div
                              className="h-full bg-rose-500 transition-all"
                              style={{ width: `${pBlock}%` }}
                            />
                          )}
                          {row.review > 0 && (
                            <div
                              className="h-full bg-amber-500 transition-all"
                              style={{ width: `${pReview}%` }}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-muted/35 border-t border-border font-bold">
                <tr>
                  <td className="px-4 py-2.5 text-foreground">Tổng ({statsDays} ngày)</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                    {stats.totals.allow}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-sky-600 dark:text-sky-400">
                    {stats.totals.mask}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-rose-600 dark:text-rose-400">
                    {stats.totals.block}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-amber-600 dark:text-amber-400">
                    {stats.totals.review}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-foreground">
                    {stats.totals.total}
                  </td>
                  <td className="px-4 py-2.5">
                    {stats.totals.total > 0 ? (
                      <div className="h-2.5 w-full min-w-[140px] rounded-full overflow-hidden bg-muted flex">
                        <div className="h-full bg-emerald-500" style={{ width: `${(stats.totals.allow / stats.totals.total) * 100}%` }} />
                        <div className="h-full bg-sky-500" style={{ width: `${(stats.totals.mask / stats.totals.total) * 100}%` }} />
                        <div className="h-full bg-rose-500" style={{ width: `${(stats.totals.block / stats.totals.total) * 100}%` }} />
                        <div className="h-full bg-amber-500" style={{ width: `${(stats.totals.review / stats.totals.total) * 100}%` }} />
                      </div>
                    ) : (
                      <span className="text-[11px] text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          ) : (
            <div className="p-8 text-center text-xs text-muted-foreground space-y-1" data-testid="guard-stats-table">
              <Info className="w-6 h-6 mx-auto opacity-40 text-primary" />
              <p className="font-semibold">
                {statsError
                  ? 'Không có dữ liệu thống kê do lỗi kết nối.'
                  : `Không có bản ghi quyết định nào trong ${statsDays} ngày gần đây.`}
              </p>
              {stats?.latest_date && (
                <p className="text-[11px] opacity-80">
                  Ngày gần nhất có dữ liệu: <span className="font-mono font-semibold">{stats.latest_date}</span> (tổng toàn thời gian: {stats.overall_totals.total.toLocaleString('vi-VN')}).
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 5. REVIEW QUEUE & DECISION LOG (SPLIT VIEW) */}
      <div className="space-y-4">
        <div className="flex flex-col gap-3">
          {/* Quick filter tabs */}
          <div className="flex flex-wrap gap-1.5 border-b border-border pb-3">
            {QUEUE_TABS.map((tab) => {
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => handleTabChange(tab.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer border ${
                    isActive
                      ? 'bg-primary text-primary-foreground border-primary shadow-sm shadow-primary/15'
                      : 'bg-card border-border text-muted-foreground hover:text-foreground hover:bg-muted/50'
                  }`}
                >
                  {tab.label}
                  {tab.key === 'pending' && stats ? ` (${stats.pending_reviews})` : ''}
                </button>
              );
            })}
          </div>

          {/* Extra filters */}
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                placeholder="Tìm theo mã quyết định, văn bản đã che, session ref, source, lý do..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="w-full h-10 pl-9 pr-8 rounded-xl border border-border bg-card text-foreground text-xs focus:outline-none focus:border-primary"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setSearchQuery('');
                    setOffset(0);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                  aria-label="Xóa từ khóa tìm kiếm"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={actionFilter}
              onChange={(e) => handleActionSelectChange(e.target.value as GuardAction | '')}
              className="h-10 px-3 rounded-xl border border-border bg-card text-foreground text-xs focus:outline-none focus:border-primary cursor-pointer"
              aria-label="Lọc hành động"
            >
              <option value="">Tất cả hành động</option>
              <option value="allow">Cho phép (allow)</option>
              <option value="mask">Đã che (mask)</option>
              <option value="block">Đã chặn (block)</option>
              <option value="review">Xem xét (review)</option>
            </select>

            <select
              value={stationFilter}
              onChange={(e) => {
                setStationFilter(e.target.value as GuardStation | '');
                setOffset(0);
              }}
              className="h-10 px-3 rounded-xl border border-border bg-card text-foreground text-xs focus:outline-none focus:border-primary cursor-pointer"
              aria-label="Lọc trạm"
            >
              <option value="">Tất cả trạm</option>
              <option value="input">input</option>
              <option value="context">context</option>
              <option value="output">output</option>
            </select>
          </div>
        </div>

        {/* Split view grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* LEFT: TABLE */}
          <div className="lg:col-span-2 space-y-3 min-w-0">
            <div className="rounded-2xl border border-border overflow-hidden overflow-x-auto bg-card/10">
              {isListLoading ? (
                <div className="p-12 flex flex-col items-center justify-center gap-2 text-muted-foreground text-xs">
                  <Loader2 className="w-6 h-6 animate-spin text-primary" />
                  <span>Đang tải danh sách quyết định AI-Guardrails...</span>
                </div>
              ) : items.length === 0 ? (
                <div
                  className="p-12 text-center text-muted-foreground text-xs space-y-1"
                  data-testid="guard-reviews-table"
                >
                  <Shield className="w-8 h-8 opacity-30 mx-auto text-primary" />
                  <p className="font-semibold">
                    {listError ? 'Không thể tải danh sách do lỗi kết nối.' : 'Không có quyết định nào phù hợp'}
                  </p>
                  {!listError && (
                    <p className="text-[11px] opacity-75">
                      Thử chuyển sang tab &ldquo;Tất cả ca review&rdquo; hoặc &ldquo;Tất cả quyết định&rdquo; hoặc nới bộ lọc tìm kiếm.
                    </p>
                  )}
                </div>
              ) : (
                <table className="w-full text-xs min-w-[740px]" data-testid="guard-reviews-table">
                  <thead className="bg-muted/50 text-muted-foreground uppercase text-[11px]">
                    <tr>
                      <th className="text-left font-semibold px-3.5 py-3">Mã quyết định</th>
                      <th className="text-left font-semibold px-3 py-3">Trạm</th>
                      <th className="text-left font-semibold px-3 py-3">Hành động</th>
                      <th className="text-left font-semibold px-3 py-3">Rủi ro</th>
                      <th className="text-left font-semibold px-3 py-3">Trạng thái duyệt</th>
                      <th className="text-left font-semibold px-3 py-3">Văn bản đã che</th>
                      <th className="text-right font-semibold px-3.5 py-3">Thời gian</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {items.map((item) => {
                      const isSelected = item.id === selectedId;
                      return (
                        <tr
                          key={item.id}
                          onClick={() => handleSelectRow(item.id)}
                          className={`hover:bg-muted/30 transition-colors cursor-pointer ${
                            isSelected ? 'bg-primary/10 border-l-2 border-l-primary' : ''
                          }`}
                        >
                          <td className="px-3.5 py-3 whitespace-nowrap">
                            <span
                              className="font-mono text-[11px] font-semibold text-primary"
                              title={item.id}
                            >
                              {item.id.length > 10 ? `${item.id.slice(0, 10)}…` : item.id}
                            </span>
                            {item.degraded && (
                              <span className="block text-[9px] text-amber-600 dark:text-amber-400 font-bold uppercase">
                                degraded
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded bg-muted text-foreground font-mono text-[10px]">
                              {STATION_LABELS[item.station] || item.station}
                            </span>
                          </td>
                          <td className="px-3 py-3">{renderActionBadge(item.action)}</td>
                          <td className="px-3 py-3">{renderRiskBadge(item.risk)}</td>
                          <td className="px-3 py-3">
                            {renderReviewStatusBadge(item.review_status)}
                            {item.review_count > 0 && (
                              <span className="block text-[10px] text-muted-foreground mt-0.5">
                                {item.review_count} lượt
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 max-w-[230px]">
                            <p className="line-clamp-2 text-foreground leading-relaxed">
                              {item.text_redacted || '—'}
                            </p>
                          </td>
                          <td className="px-3.5 py-3 text-right text-muted-foreground text-[11px] whitespace-nowrap">
                            {formatDateTime(item.ts)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Pagination */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-muted-foreground px-1">
              <span>
                Hiển thị <strong className="text-foreground">{rangeStart}</strong>–
                <strong className="text-foreground">{rangeEnd}</strong> / tổng{' '}
                <strong className="text-foreground">{total}</strong> bản ghi
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                  disabled={!canPrev}
                  className="flex items-center gap-1 h-8 px-3 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Trước</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
                  disabled={!canNext}
                  className="flex items-center gap-1 h-8 px-3 rounded-lg border border-border bg-card hover:bg-muted text-foreground font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <span>Sau</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* RIGHT: STICKY DETAIL PANEL */}
          <div className="rounded-2xl border border-border bg-card p-4 space-y-4 sticky top-6 shadow-sm max-h-[calc(100vh-110px)] overflow-y-auto">
            <div className="flex justify-between items-start gap-2 border-b border-border pb-2.5">
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                  <span>Chi tiết quyết định</span>
                </h3>
                <p className="text-[10px] font-mono text-muted-foreground break-all mt-0.5">
                  {selectedId || 'Chưa chọn bản ghi'}
                </p>
              </div>
              {selectedId && (
                <button
                  type="button"
                  onClick={handleCloseDetail}
                  className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
                  aria-label="Đóng chi tiết quyết định"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {!selectedId ? (
              <div className="py-12 text-center text-muted-foreground text-xs space-y-1">
                <Info className="w-6 h-6 opacity-40 mx-auto text-primary" />
                <p className="font-medium">Chưa chọn quyết định</p>
                <p className="text-[11px] opacity-75 max-w-[220px] mx-auto">
                  Bấm vào bất kỳ dòng nào ở bảng bên trái để xem bằng chứng, văn bản đã che PII và thực hiện kiểm duyệt.
                </p>
              </div>
            ) : isDetailLoading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-5 h-5 animate-spin text-primary" />
                <span>Đang tải chi tiết quyết định...</span>
              </div>
            ) : detailError ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive space-y-1">
                <p className="font-bold">{detailError}</p>
              </div>
            ) : selectedDetail ? (
              <div className="space-y-4 text-xs">
                {/* Badges row */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {renderActionBadge(selectedDetail.action)}
                  {renderRiskBadge(selectedDetail.risk)}
                  {renderReviewStatusBadge(selectedDetail.review_status)}
                  {selectedDetail.degraded && (
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                      Degraded
                    </span>
                  )}
                </div>

                {/* Metadata grid */}
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/25 p-3 text-[11px]">
                  <div className="col-span-2">
                    <span className="text-muted-foreground block text-[10px]">Mã quyết định (id)</span>
                    <span className="font-mono font-semibold text-foreground break-all">{selectedDetail.id}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Thời gian (ts)</span>
                    <span className="text-foreground">{formatDateTime(selectedDetail.ts)}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Trạm (station)</span>
                    <span className="font-mono text-foreground">{selectedDetail.station}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Nguồn (source)</span>
                    <span className="font-mono text-foreground break-all">{selectedDetail.source || '—'}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Độ trễ (latency_ms)</span>
                    <span className="font-mono text-foreground">{selectedDetail.latency_ms} ms</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Degraded</span>
                    <span className="text-foreground">{selectedDetail.degraded ? 'Có' : 'Không'}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground block text-[10px]">Phiên bản config</span>
                    <span className="font-mono text-foreground break-all">{selectedDetail.config_version || '—'}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-muted-foreground block text-[10px]">Session ref</span>
                    <span className="font-mono text-foreground break-all">{selectedDetail.session_ref || '—'}</span>
                  </div>
                  {selectedDetail.arm && (
                    <div>
                      <span className="text-muted-foreground block text-[10px]">Arm</span>
                      <span className="font-mono text-foreground">{selectedDetail.arm}</span>
                    </div>
                  )}
                </div>

                {/* Reasons */}
                <div className="space-y-1.5">
                  <h4 className="font-bold text-foreground text-[11px] flex items-center gap-1.5">
                    <Info className="w-3.5 h-3.5 text-primary" />
                    <span>Lý do ({selectedDetail.reasons.length})</span>
                  </h4>
                  {selectedDetail.reasons.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic">Không có lý do ghi nhận.</p>
                  ) : (
                    <ul className="space-y-1 list-disc list-inside text-[11px] text-foreground bg-muted/20 border border-border rounded-xl p-2.5">
                      {selectedDetail.reasons.map((r, idx) => (
                        <li key={idx} className="leading-relaxed break-words">
                          {r}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Findings */}
                <div className="space-y-1.5">
                  <h4 className="font-bold text-foreground text-[11px] flex items-center gap-1.5">
                    <FileWarning className="w-3.5 h-3.5 text-amber-500" />
                    <span>Bằng chứng ({selectedDetail.findings.length})</span>
                  </h4>
                  {selectedDetail.findings.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic">Không có bằng chứng detector nào.</p>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {selectedDetail.findings.map((f, idx) => {
                        const spanLabel = formatSpan(f.span);
                        return (
                          <div
                            key={idx}
                            className="rounded-xl border border-border bg-muted/20 p-2.5 space-y-1 text-[11px]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="font-mono font-bold text-foreground">
                                {f.detector} · {f.kind}
                              </span>
                              <div className="flex items-center gap-1">
                                {renderRiskBadge(f.severity)}
                                {typeof f.score === 'number' && (
                                  <span className="px-1.5 py-0.5 rounded bg-background border border-border font-mono text-[10px] text-muted-foreground">
                                    score: {f.score.toFixed(2)}
                                  </span>
                                )}
                              </div>
                            </div>
                            {(f.technique || spanLabel) && (
                              <div className="flex flex-wrap gap-2 text-[10px] font-mono text-muted-foreground">
                                {f.technique && <span>technique: {f.technique}</span>}
                                {spanLabel && <span>span: {spanLabel}</span>}
                              </div>
                            )}
                            <p className="text-foreground break-words leading-relaxed font-mono text-[10px] bg-background/70 border border-border/60 rounded-lg p-1.5">
                              {f.evidence || '—'}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Redacted text */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h4 className="font-bold text-foreground text-[11px]">Văn bản đã che PII</h4>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20 text-[10px] font-semibold">
                      <Lock className="w-2.5 h-2.5" />
                      <span>Đã che PII không hoàn nguyên</span>
                    </span>
                  </div>
                  <pre className="whitespace-pre-wrap break-words rounded-xl border border-border bg-muted/40 p-3 font-mono text-[11px] text-foreground leading-relaxed max-h-48 overflow-y-auto">
                    {selectedDetail.text_redacted || '—'}
                  </pre>
                </div>

                {/* Human Review Form */}
                <div className="space-y-2.5 border-t border-border pt-3">
                  <h4 className="font-bold text-foreground text-xs">
                    Kiểm duyệt của con người
                  </h4>

                  <div className="space-y-1">
                    <textarea
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={1000}
                      rows={3}
                      disabled={submittingVerdict !== null}
                      placeholder="Nhập ghi chú kiểm duyệt (tùy chọn, tối đa 1000 ký tự)..."
                      className="w-full rounded-xl border border-border bg-background text-foreground p-2.5 text-xs focus:outline-none focus:border-primary resize-y disabled:opacity-50"
                    />
                    <div className="flex justify-end text-[10px] text-muted-foreground tabular-nums">
                      {note.length}/1000 ký tự
                    </div>
                  </div>

                  {reviewFeedback && (
                    <div
                      className={`rounded-xl border px-3 py-2 text-[11px] flex items-center gap-2 ${
                        reviewFeedback.type === 'success'
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                          : 'bg-destructive/10 border-destructive/30 text-destructive'
                      }`}
                    >
                      {reviewFeedback.type === 'success' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                      )}
                      <span>{reviewFeedback.message}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={submittingVerdict !== null}
                      onClick={() => handleSubmitReview('approve')}
                      data-testid="guard-review-submit-approve"
                      className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {submittingVerdict === 'approve' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      <span>Chấp thuận (An toàn)</span>
                    </button>

                    <button
                      type="button"
                      disabled={submittingVerdict !== null}
                      onClick={() => handleSubmitReview('reject')}
                      data-testid="guard-review-submit-reject"
                      className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {submittingVerdict === 'reject' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5" />
                      )}
                      <span>Xác nhận vi phạm (Reject)</span>
                    </button>
                  </div>
                </div>

                {/* Review History */}
                <div className="space-y-2 border-t border-border pt-3">
                  <h4 className="font-bold text-foreground text-[11px] flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-primary" />
                    <span>Lịch sử kiểm duyệt ({selectedDetail.reviews.length})</span>
                  </h4>
                  {selectedDetail.reviews.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic">
                      Chưa có lượt kiểm duyệt nào cho quyết định này.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                      {selectedDetail.reviews.map((rv, idx) => (
                        <div
                          key={`${rv.ts}-${rv.reviewer}-${idx}`}
                          className="rounded-xl border border-border bg-muted/20 p-2.5 space-y-1 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold text-foreground break-all">
                              {rv.reviewer}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                rv.verdict === 'approve'
                                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {rv.verdict === 'approve' ? 'Chấp thuận' : 'Từ chối'}
                            </span>
                          </div>
                          <span className="block text-[10px] text-muted-foreground">
                            {formatDateTime(rv.ts)}
                          </span>
                          {rv.note && (
                            <p className="text-foreground whitespace-pre-wrap break-words leading-relaxed pt-1 border-t border-border/40">
                              {rv.note}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
