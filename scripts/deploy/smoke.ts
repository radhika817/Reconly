import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface SmokeRow {
  check: string;
  passed: boolean;
  detail: string;
}

function httpRequest(
  targetUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    insecure?: boolean;
  } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request(
      parsed,
      {
        method: options.method ?? 'GET',
        headers: options.headers,
        rejectUnauthorized: isHttps ? !options.insecure : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

function hasStackTrace(body: string): boolean {
  return /\bat\s+[^\s]+\s+\([^)]+:\d+:\d+\)/.test(body) || body.includes('node:internal/');
}

function headerStr(headers: http.IncomingHttpHeaders, name: string): string {
  const val = headers[name.toLowerCase()];
  return Array.isArray(val) ? val.join(', ') : (val ?? '');
}

async function runSmoke(baseUrl: string, insecure: boolean): Promise<SmokeRow[]> {
  const origin = new URL(baseUrl).origin;
  const isHttps = origin.startsWith('https://');
  const adminEmail = process.env.ADMIN_EMAIL ?? '';
  const adminPassword = process.env.ADMIN_PASSWORD ?? '';
  if (!adminEmail || !adminPassword) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD must be set in environment.');
  }

  const rows: SmokeRow[] = [];
  const record = (check: string, passed: boolean, detail: string) => {
    rows.push({ check, passed, detail });
  };

  // 1. Health through proxy
  const health = await httpRequest(`${origin}/api/v1/health`, { insecure });
  let healthOk = health.status === 200;
  try {
    const parsed = JSON.parse(health.body) as { checks?: { database?: string } };
    healthOk = healthOk && parsed.checks?.database === 'up';
  } catch {
    healthOk = false;
  }
  record('Proxy /api/v1/health', healthOk, `status=${health.status}`);
  record(
    'No Server header (API)',
    !health.headers['server'],
    health.headers['server'] ? `Server=${headerStr(health.headers, 'server')}` : 'absent',
  );

  // 2. SPA security headers
  const spa = await httpRequest(`${origin}/`, { insecure });
  const csp = headerStr(spa.headers, 'content-security-policy');
  const xcto = headerStr(spa.headers, 'x-content-type-options');
  const refPol = headerStr(spa.headers, 'referrer-policy');
  const xfo = headerStr(spa.headers, 'x-frame-options');
  const permPol = headerStr(spa.headers, 'permissions-policy');
  const hsts = headerStr(spa.headers, 'strict-transport-security');

  record(
    'SPA 200 + CSP/Security headers',
    spa.status === 200 &&
      csp.includes("default-src 'self'") &&
      csp.includes("font-src 'self' data:") &&
      csp.includes("frame-ancestors 'none'") &&
      xcto === 'nosniff' &&
      refPol === 'strict-origin-when-cross-origin' &&
      xfo === 'DENY' &&
      permPol.includes('camera=()') &&
      !spa.headers['server'],
    `status=${spa.status}, xcto=${xcto}, xfo=${xfo}`,
  );
  record(
    'HSTS only over HTTPS',
    isHttps ? hsts.includes('max-age=') : hsts === '',
    isHttps ? `hsts=${hsts || 'missing'}` : `http mode (hsts=${hsts || 'absent'})`,
  );

  // 3. Unauthenticated /me -> 401, no stack trace
  const unauthMe = await httpRequest(`${origin}/api/v1/me`, { insecure });
  record(
    'Unauthenticated GET /me -> 401',
    unauthMe.status === 401 && !hasStackTrace(unauthMe.body),
    `status=${unauthMe.status}`,
  );

  // 4. Admin login
  const login = await httpRequest(`${origin}/api/v1/auth/login`, {
    method: 'POST',
    insecure,
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
    },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  const setCookies = login.headers['set-cookie'] ?? [];
  const sidCookieHeader = setCookies.find((c) => c.startsWith('reconly_sid=')) ?? '';
  const cookiePair = sidCookieHeader.split(';')[0] ?? '';
  const secureFlagOk = !isHttps || /;\s*Secure\b/i.test(sidCookieHeader);
  const httpOnlyOk = /;\s*HttpOnly\b/i.test(sidCookieHeader);
  let csrfToken = '';
  let orgId = '';
  try {
    const body = JSON.parse(login.body) as {
      csrfToken?: string;
      memberships?: Array<{ orgId: string }>;
    };
    csrfToken = body.csrfToken ?? '';
    orgId = body.memberships?.[0]?.orgId ?? '';
  } catch {
    // handled below
  }
  record(
    'Admin login + cookie flags',
    login.status === 200 && Boolean(cookiePair) && Boolean(csrfToken) && secureFlagOk && httpOnlyOk,
    `status=${login.status}, secure=${secureFlagOk}, httpOnly=${httpOnlyOk}`,
  );

  // 5. Authenticated /me
  const me = await httpRequest(`${origin}/api/v1/me`, {
    insecure,
    headers: { Cookie: cookiePair },
  });
  record('Authenticated GET /me', me.status === 200, `status=${me.status}`);

  // 6. Dashboard summary (200, zero state)
  const dash = await httpRequest(`${origin}/api/v1/orgs/${orgId}/dashboard/summary`, {
    insecure,
    headers: { Cookie: cookiePair },
  });
  record('Dashboard summary (200)', dash.status === 200, `status=${dash.status}`);

  // 7. CSRF rejection when X-CSRF-Token is missing
  const csrfFail = await httpRequest(`${origin}/api/v1/orgs/${orgId}/sources`, {
    method: 'POST',
    insecure,
    headers: {
      Cookie: cookiePair,
      Origin: origin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: 'Smoke Should Fail', kind: 'gateway' }),
  });
  record(
    'Missing X-CSRF-Token rejected (403)',
    csrfFail.status === 403 && !hasStackTrace(csrfFail.body),
    `status=${csrfFail.status}`,
  );

  // 8. Oversized upload -> 413
  const boundary = '----ReconlySmokeBoundary';
  const bigChunk = Buffer.alloc(56 * 1024 * 1024, 'a');
  const preamble = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.csv"\r\nContent-Type: text/csv\r\n\r\n`,
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`);
  const payload = Buffer.concat([preamble, bigChunk, epilogue]);
  const oversized = await httpRequest(`${origin}/api/v1/orgs/${orgId}/imports`, {
    method: 'POST',
    insecure,
    headers: {
      Cookie: cookiePair,
      Origin: origin,
      'X-CSRF-Token': csrfToken,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': String(payload.length),
    },
    body: payload,
  });
  record(
    'Oversized upload rejected (413)',
    oversized.status === 413 && !hasStackTrace(oversized.body),
    `status=${oversized.status}`,
  );

  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const insecure = args.includes('--insecure');
  const baseUrl = args.find((a) => !a.startsWith('-')) ?? 'https://localhost:8443';

  runSmoke(baseUrl, insecure)
    .then((rows) => {
      console.table(
        rows.map((r) => ({
          Check: r.check,
          Result: r.passed ? 'PASS' : 'FAIL',
          Detail: r.detail,
        })),
      );
      if (rows.some((r) => !r.passed)) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}

