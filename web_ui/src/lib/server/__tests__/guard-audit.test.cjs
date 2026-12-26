const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loader } = require('./load-ts.cjs');

const helperPath = path.resolve(__dirname, '../guard-audit.ts');
const reviewsRoutePath = path.resolve(__dirname, '../../../app/api/admin/guard-reviews/route.ts');
const detailRoutePath = path.resolve(__dirname, '../../../app/api/admin/guard-reviews/[decisionId]/route.ts');
const statsRoutePath = path.resolve(__dirname, '../../../app/api/admin/guard-stats/route.ts');

const envKeys = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'AIG_URL',
  'AIG_KEY',
  'AIG_TIMEOUT_MS',
];

function manageEnv(t, overrides = {}) {
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  for (const k of envKeys) delete process.env[k];
  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) process.env[k] = v;
  }
  t.after(() => {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

function mockFetch(t, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => {
    globalThis.fetch = original;
  });
}

function createAuthedLoader(role = 'admin', user = { id: 'u-1', email: 'admin@shop.local' }) {
  return loader({
    '@supabase/supabase-js': {
      createClient: (_url, key) => {
        if (key === 'service') {
          return {
            from(table) {
              assert.equal(table, 'user_roles');
              return {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({ data: { role }, error: null }),
                  }),
                }),
              };
            },
          };
        }
        return {
          auth: {
            getUser: async () => ({ data: { user }, error: null }),
          },
        };
      },
    },
  });
}

function authReq(url, init = {}) {
  return new Request(url, {
    ...init,
    headers: {
      Authorization: 'Bearer test-token',
      ...(init.headers || {}),
    },
  });
}

const supabaseEnv = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://offline.supabase.invalid',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
};

test('lazy import creates 0 Supabase clients; missing auth returns 401; customer returns 403', async (t) => {
  manageEnv(t);
  let creates = 0;
  const load = loader({
    '@supabase/supabase-js': {
      createClient: () => {
        creates++;
        throw Error('must not construct');
      },
    },
  });

  load(helperPath);
  const reviewsRoute = load(reviewsRoutePath);
  const detailRoute = load(detailRoutePath);
  const statsRoute = load(statsRoutePath);
  assert.equal(creates, 0);

  const ctx = { params: Promise.resolve({ decisionId: 'dec_123' }) };
  assert.equal((await reviewsRoute.GET(new Request('http://localhost/api/admin/guard-reviews'))).status, 401);
  assert.equal((await detailRoute.GET(new Request('http://localhost/api/admin/guard-reviews/dec_123'), ctx)).status, 401);
  assert.equal((await detailRoute.POST(new Request('http://localhost/api/admin/guard-reviews/dec_123', { method: 'POST', body: '{}' }), ctx)).status, 401);
  assert.equal((await statsRoute.GET(new Request('http://localhost/api/admin/guard-stats'))).status, 401);
  assert.equal(creates, 0);

  manageEnv(t, supabaseEnv);
  const loadCustomer = createAuthedLoader('customer', {
    id: 'cust-1',
    email: 'cust@shop.local',
    user_metadata: { role: 'admin' },
  });
  let fetched = false;
  mockFetch(t, async () => {
    fetched = true;
    throw Error('must not call upstream');
  });

  assert.equal((await loadCustomer(reviewsRoutePath).GET(authReq('http://localhost/api/admin/guard-reviews'))).status, 403);
  assert.equal((await loadCustomer(detailRoutePath).GET(authReq('http://localhost/api/admin/guard-reviews/dec_123'), ctx)).status, 403);
  assert.equal((await loadCustomer(detailRoutePath).POST(authReq('http://localhost/api/admin/guard-reviews/dec_123', { method: 'POST', body: JSON.stringify({ verdict: 'approve' }) }), ctx)).status, 403);
  assert.equal((await loadCustomer(statsRoutePath).GET(authReq('http://localhost/api/admin/guard-stats'))).status, 403);
  assert.equal(fetched, false);
});

test('proxies GET list, stats, and detail with X-AIG-Key and sanitized query params', async (t) => {
  manageEnv(t, {
    ...supabaseEnv,
    AIG_URL: 'http://127.0.0.1:8091///',
    AIG_KEY: 'super-secret-aig-key',
  });
  const calls = [];
  mockFetch(t, async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true, path: new URL(url).pathname }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const load = createAuthedLoader('staff');
  const reviewsRoute = load(reviewsRoutePath);
  const statsRoute = load(statsRoutePath);
  const detailRoute = load(detailRoutePath);

  const longQ = `  ${'a'.repeat(250)}  `;
  const listRes = await reviewsRoute.GET(
    authReq(
      `http://localhost/api/admin/guard-reviews?action=review&station=input&review_status=pending&q=${encodeURIComponent(longQ)}&date_from=2026-12-01&date_to=2026-12-26&limit=20&offset=40&extra=dropme`
    )
  );
  assert.equal(listRes.status, 200);
  assert.equal(calls.length, 1);
  const listUrl = new URL(calls[0].url);
  assert.equal(listUrl.origin, 'http://127.0.0.1:8091');
  assert.equal(listUrl.pathname, '/v1/audit/decisions');
  assert.equal(listUrl.searchParams.get('action'), 'review');
  assert.equal(listUrl.searchParams.get('station'), 'input');
  assert.equal(listUrl.searchParams.get('review_status'), 'pending');
  assert.equal(listUrl.searchParams.get('q').length, 200);
  assert.equal(listUrl.searchParams.get('date_from'), '2026-12-01');
  assert.equal(listUrl.searchParams.get('date_to'), '2026-12-26');
  assert.equal(listUrl.searchParams.get('limit'), '20');
  assert.equal(listUrl.searchParams.get('offset'), '40');
  assert.equal(listUrl.searchParams.has('extra'), false);
  assert.equal(calls[0].init.headers['X-AIG-Key'], 'super-secret-aig-key');

  const statsRes = await statsRoute.GET(
    authReq('http://localhost/api/admin/guard-stats?days=30&station=output&date_from=2026-11-27&date_to=2026-12-26&ignored=1')
  );
  assert.equal(statsRes.status, 200);
  const statsUrl = new URL(calls[1].url);
  assert.equal(statsUrl.pathname, '/v1/audit/stats');
  assert.equal(statsUrl.searchParams.get('days'), '30');
  assert.equal(statsUrl.searchParams.get('station'), 'output');
  assert.equal(statsUrl.searchParams.get('date_from'), '2026-11-27');
  assert.equal(statsUrl.searchParams.get('date_to'), '2026-12-26');
  assert.equal(statsUrl.searchParams.has('ignored'), false);
  assert.equal(calls[1].init.headers['X-AIG-Key'], 'super-secret-aig-key');

  const detailRes = await detailRoute.GET(
    authReq('http://localhost/api/admin/guard-reviews/dec_abc-123'),
    { params: Promise.resolve({ decisionId: 'dec_abc-123' }) }
  );
  assert.equal(detailRes.status, 200);
  assert.equal(calls[2].url, 'http://127.0.0.1:8091/v1/audit/decisions/dec_abc-123');
  assert.equal(calls[2].init.headers['X-AIG-Key'], 'super-secret-aig-key');
});

test('omits X-AIG-Key when AIG_KEY is unset', async (t) => {
  manageEnv(t, { ...supabaseEnv, AIG_URL: 'http://127.0.0.1:8091' });
  let capturedHeaders;
  mockFetch(t, async (_url, init) => {
    capturedHeaders = init.headers;
    return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200 });
  });

  const load = createAuthedLoader('admin');
  const res = await load(reviewsRoutePath).GET(authReq('http://localhost/api/admin/guard-reviews'));
  assert.equal(res.status, 200);
  assert.equal('X-AIG-Key' in capturedHeaders, false);
});

test('rejects invalid action, date_from, decisionId, verdict, and bounds with 400 without calling fetch', async (t) => {
  manageEnv(t, supabaseEnv);
  let called = false;
  mockFetch(t, async () => {
    called = true;
    throw Error('must not call upstream');
  });

  const load = createAuthedLoader('admin');
  const reviewsRoute = load(reviewsRoutePath);
  const statsRoute = load(statsRoutePath);
  const detailRoute = load(detailRoutePath);

  const badCases = [
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?action=drop')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?station=invalid')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?review_status=unknown')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?date_from=2026-13-01')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?date_from=26-12-01')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?date_to=2026-02-31')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?limit=201')),
    await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews?offset=-1')),
    await statsRoute.GET(authReq('http://localhost/api/admin/guard-stats?days=366')),
    await statsRoute.GET(authReq('http://localhost/api/admin/guard-stats?date_from=bad-date')),
    await detailRoute.GET(authReq('http://localhost/api/admin/guard-reviews/bad'), {
      params: Promise.resolve({ decisionId: '../secret' }),
    }),
    await detailRoute.POST(
      authReq('http://localhost/api/admin/guard-reviews/dec_1', {
        method: 'POST',
        body: '{not-json',
      }),
      { params: Promise.resolve({ decisionId: 'dec_1' }) }
    ),
    await detailRoute.POST(
      authReq('http://localhost/api/admin/guard-reviews/dec_1', {
        method: 'POST',
        body: JSON.stringify({ verdict: 'maybe' }),
      }),
      { params: Promise.resolve({ decisionId: 'dec_1' }) }
    ),
    await detailRoute.POST(
      authReq('http://localhost/api/admin/guard-reviews/dec_1', {
        method: 'POST',
        body: JSON.stringify({ verdict: 'approve', note: 'x'.repeat(1001) }),
      }),
      { params: Promise.resolve({ decisionId: 'dec_1' }) }
    ),
  ];

  for (const res of badCases) {
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, 'BAD_REQUEST');
  }
  assert.equal(called, false);
});

test('POST review ignores forged body.reviewer and uses authenticated email or id fallback', async (t) => {
  manageEnv(t, {
    ...supabaseEnv,
    AIG_URL: 'http://127.0.0.1:8091',
    AIG_KEY: 'top-secret-key',
  });
  const sentBodies = [];
  mockFetch(t, async (url, init) => {
    sentBodies.push({ url: String(url), method: init.method, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: 'dec_1', review_status: 'approved' }), { status: 200 });
  });

  const loadWithEmail = createAuthedLoader('admin', { id: 'uid-99', email: 'real-admin@shop.local' });
  const res1 = await loadWithEmail(detailRoutePath).POST(
    authReq('http://localhost/api/admin/guard-reviews/dec_1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewer: 'spoofed@attacker.local',
        verdict: 'approve',
        note: 'False positive',
        extra: 'ignore-me',
      }),
    }),
    { params: Promise.resolve({ decisionId: 'dec_1' }) }
  );
  assert.equal(res1.status, 200);
  assert.deepEqual(sentBodies[0], {
    url: 'http://127.0.0.1:8091/v1/audit/decisions/dec_1/review',
    method: 'POST',
    body: {
      reviewer: 'real-admin@shop.local',
      verdict: 'approve',
      note: 'False positive',
    },
  });

  const loadWithoutEmail = createAuthedLoader('staff', { id: 'staff-uid-42', email: '' });
  const res2 = await loadWithoutEmail(detailRoutePath).POST(
    authReq('http://localhost/api/admin/guard-reviews/dec_2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewer: 'forged@evil.local',
        verdict: 'reject',
      }),
    }),
    { params: Promise.resolve({ decisionId: 'dec_2' }) }
  );
  assert.equal(res2.status, 200);
  assert.deepEqual(sentBodies[1], {
    url: 'http://127.0.0.1:8091/v1/audit/decisions/dec_2/review',
    method: 'POST',
    body: {
      reviewer: 'staff-uid-42',
      verdict: 'reject',
      note: '',
    },
  });
});

test('maps sidecar unreachable, invalid URL, and upstream 503/401/403/404/422/500 safely without leaking secrets', async (t) => {
  const secretKey = 'AIG_SECRET_DO_NOT_LEAK';
  const internalUrl = 'http://127.0.0.1:18091';

  manageEnv(t, {
    ...supabaseEnv,
    AIG_URL: internalUrl,
    AIG_KEY: secretKey,
  });

  const load = createAuthedLoader('admin');
  const reviewsRoute = load(reviewsRoutePath);
  const detailRoute = load(detailRoutePath);

  mockFetch(t, async () => {
    throw new TypeError(`connect ECONNREFUSED ${internalUrl} key=${secretKey}`);
  });
  const downRes = await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews'));
  assert.equal(downRes.status, 503);
  const downBody = await downRes.json();
  assert.equal(downBody.error.code, 'GUARD_AUDIT_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(downBody), /AIG_SECRET_DO_NOT_LEAK|18091|ECONNREFUSED/);

  const statusCases = [
    { upstream: 503, payload: { detail: 'audit disabled' }, status: 503, code: 'AUDIT_DISABLED' },
    { upstream: 503, payload: { detail: 'busy' }, status: 503, code: 'GUARD_AUDIT_UNAVAILABLE' },
    { upstream: 401, payload: { detail: `bad key ${secretKey}` }, status: 502, code: 'GUARD_AUDIT_AUTH_ERROR' },
    { upstream: 403, payload: { detail: `forbidden ${secretKey}` }, status: 502, code: 'GUARD_AUDIT_AUTH_ERROR' },
    { upstream: 404, payload: { detail: 'missing' }, status: 404, code: 'NOT_FOUND' },
    { upstream: 422, payload: { detail: 'validation error' }, status: 400, code: 'BAD_REQUEST' },
    { upstream: 500, payload: { detail: `traceback ${secretKey}` }, status: 502, code: 'GUARD_AUDIT_ERROR' },
  ];

  for (const item of statusCases) {
    mockFetch(t, async () => new Response(JSON.stringify(item.payload), { status: item.upstream }));
    const res = await detailRoute.GET(
      authReq('http://localhost/api/admin/guard-reviews/dec_1'),
      { params: Promise.resolve({ decisionId: 'dec_1' }) }
    );
    assert.equal(res.status, item.status);
    const body = await res.json();
    assert.equal(body.error.code, item.code);
    assert.doesNotMatch(JSON.stringify(body), /AIG_SECRET_DO_NOT_LEAK|18091|traceback/);
  }

  manageEnv(t, {
    ...supabaseEnv,
    AIG_URL: 'ftp://internal-bad-url.local:9999',
    AIG_KEY: secretKey,
  });
  let called = false;
  mockFetch(t, async () => {
    called = true;
    throw Error('must not call');
  });
  const badUrlRes = await reviewsRoute.GET(authReq('http://localhost/api/admin/guard-reviews'));
  assert.equal(badUrlRes.status, 503);
  const badUrlBody = await badUrlRes.json();
  assert.equal(badUrlBody.error.code, 'GUARD_AUDIT_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(badUrlBody), /internal-bad-url|9999|AIG_SECRET_DO_NOT_LEAK/);
  assert.equal(called, false);
});
