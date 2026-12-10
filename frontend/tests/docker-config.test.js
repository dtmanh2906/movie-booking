import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { test } from 'node:test';

const axiosClientUrl = new URL('../src/api/axiosClient.js', import.meta.url).href;
const authStorageUrl = new URL('../src/utils/authStorage.js', import.meta.url).href;

test('axiosClient với VITE_API_URL rỗng (chế độ Docker/Nginx cùng origin): giữ relative /api, gắn JWT đúng origin và bảo toàn xử lý 401/403', () => {
  const runnerScript = `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';

    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === '../utils/authStorage' && context.parentURL === ${JSON.stringify(axiosClientUrl)}) {
          return { url: ${JSON.stringify(authStorageUrl)}, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        const result = nextLoad(url, context);
        if (url === ${JSON.stringify(axiosClientUrl)}) {
          const source = typeof result.source === 'string'
            ? result.source
            : Buffer.from(result.source).toString('utf8');
          const patched = source
            .replaceAll('import.meta.env.VITE_API_URL', JSON.stringify(''))
            .replaceAll('import.meta.env.DEV', 'false');
          return { ...result, source: patched };
        }
        return result;
      },
    });

    const store = new Map();
    globalThis.window = {
      location: { origin: 'http://localhost:3000' },
      sessionStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
      },
    };

    const {
      default: axiosClient,
      normalizeApiBaseUrl,
      registerUnauthorizedHandler,
    } = await import(${JSON.stringify(axiosClientUrl)});
    const {
      writeAuthSession,
      readAuthSession,
      getCurrentAuthSessionGen,
    } = await import(${JSON.stringify(authStorageUrl)});

    assert.equal(normalizeApiBaseUrl(undefined), '');
    assert.equal(normalizeApiBaseUrl(''), '');
    assert.equal(normalizeApiBaseUrl('   '), '');
    assert.equal(normalizeApiBaseUrl('/'), '');
    assert.equal(normalizeApiBaseUrl('http://localhost:5080/'), 'http://localhost:5080');
    assert.equal(normalizeApiBaseUrl('  http://localhost:8080///  '), 'http://localhost:8080');
    assert.equal(axiosClient.defaults.baseURL, '');

    const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
    const token = 'header.payload.docker-sig';
    assert.equal(
      writeAuthSession({
        accessToken: token,
        expiresAt: futureIso,
        user: { id: 10, fullName: 'Docker User', email: 'docker@example.com', roles: ['Admin'] },
      }).ok,
      true
    );

    // 1. Request /api tương đối cùng origin -> gắn Bearer token và giữ nguyên đường dẫn + query
    let seenRelative = null;
    await axiosClient.get('/api/payments/vnpay-return?vnp_Amount=100000&a=%2f&a=dup', {
      adapter: async (config) => {
        seenRelative = {
          baseURL: config.baseURL,
          url: config.url,
          auth: config.headers?.Authorization,
        };
        return { status: 200, data: { verified: true }, headers: {}, config };
      },
    });
    assert.equal(seenRelative.baseURL, '');
    assert.equal(seenRelative.url, '/api/payments/vnpay-return?vnp_Amount=100000&a=%2f&a=dup');
    assert.equal(seenRelative.auth, 'Bearer ' + token);

    // 2. Request tới bên thứ ba -> tuyệt đối không gửi JWT
    let seenExternalAuth = null;
    await axiosClient.get('https://evil.example/api/steal', {
      adapter: async (config) => {
        seenExternalAuth = config.headers?.Authorization ?? null;
        return { status: 200, data: {}, headers: {}, config };
      },
    });
    assert.equal(seenExternalAuth, null);

    // 3. Lỗi 403 trên API admin -> giữ nguyên phiên đăng nhập
    const genBefore = getCurrentAuthSessionGen();
    let unauthorizedCalls = 0;
    const unregister = registerUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    await assert.rejects(
      () =>
        axiosClient.get('/api/admin/showtimes', {
          adapter: async (config) => {
            const err = new Error('Forbidden');
            err.config = config;
            err.response = { status: 403, data: { title: 'Forbidden' } };
            throw err;
          },
        }),
      (err) => err?.response?.status === 403
    );
    assert.equal(readAuthSession()?.accessToken, token);
    assert.equal(getCurrentAuthSessionGen(), genBefore);
    assert.equal(unauthorizedCalls, 0);

    // 4. Lỗi 401 tại /api/auth/login -> không vô hiệu hóa phiên
    await assert.rejects(
      () =>
        axiosClient.post('/api/auth/login', { email: 'a@b.c', password: 'wrong' }, {
          adapter: async (config) => {
            const err = new Error('Unauthorized');
            err.config = config;
            err.response = { status: 401, data: { title: 'Unauthorized' } };
            throw err;
          },
        }),
      (err) => err?.response?.status === 401
    );
    assert.equal(readAuthSession()?.accessToken, token);
    assert.equal(unauthorizedCalls, 0);

    // 5. Lỗi 401 trên API bảo vệ -> vô hiệu hóa phiên tập trung
    await assert.rejects(
      () =>
        axiosClient.get('/api/bookings/my', {
          adapter: async (config) => {
            const err = new Error('Unauthorized');
            err.config = config;
            err.response = { status: 401, data: { title: 'Unauthorized' } };
            throw err;
          },
        }),
      (err) => err?.response?.status === 401
    );
    assert.equal(readAuthSession(), null);
    assert.equal(getCurrentAuthSessionGen(), genBefore + 1);
    assert.equal(unauthorizedCalls, 1);
    unregister();
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', runnerScript], {
    stdio: 'pipe',
  });
});

test('Cấu hình Docker/Nginx giữ đúng hợp đồng reverse proxy, bảo mật forwarded headers và React Router fallback', () => {
  const nginxConf = readFileSync(new URL('../nginx.conf', import.meta.url), 'utf8');
  const activeNginxConf = nginxConf
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  const dockerignore = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8');

  // Nginx: cổng 80, reverse proxy /api/ -> http://api:8080 không có trailing slash
  assert.match(activeNginxConf, /listen\s+80;/);
  assert.match(activeNginxConf, /location\s+\^~\s+\/api\/\s*\{/);
  assert.match(activeNginxConf, /proxy_pass\s+http:\/\/api:8080;/);
  assert.doesNotMatch(activeNginxConf, /proxy_pass\s+http:\/\/api:8080\//);

  // P2: Access log không ghi $http_referer, $request, $request_uri hoặc $args; giữ đủ trường debug cơ bản
  const logFormatMatch = activeNginxConf.match(/log_format\s+safe_main\s+([\s\S]*?);/);
  assert.ok(logFormatMatch, 'Phải khai báo log_format safe_main');
  const logFormatBody = logFormatMatch[1];
  for (const requiredVar of ['$remote_addr', '$time_local', '$request_method', '$uri', '$status', '$body_bytes_sent']) {
    assert.ok(logFormatBody.includes(requiredVar), `log_format safe_main phải chứa ${requiredVar}`);
  }
  assert.doesNotMatch(logFormatBody, /\$http_referer\b/);
  assert.doesNotMatch(logFormatBody, /\$request_uri\b/);
  assert.doesNotMatch(logFormatBody, /\$args\b/);
  assert.doesNotMatch(logFormatBody, /\$request(?![a-zA-Z0-9_])/);
  assert.match(activeNginxConf, /access_log\s+\/var\/log\/nginx\/access\.log\s+safe_main;/);

  // P2: Referrer-Policy áp dụng ở server và được khai báo lại ở mọi location có add_header riêng
  const referrerPolicyMatches = activeNginxConf.match(/add_header\s+Referrer-Policy\s+"no-referrer"\s+always;/g) ?? [];
  assert.equal(referrerPolicyMatches.length, 4);

  // P5: Asset có content hash chỉ cache public, immutable cho phản hồi thành công (không dùng 'always' cho 404)
  const assetsBlockMatch = activeNginxConf.match(/location\s+\^~\s+\/assets\/\s*\{([\s\S]*?)\}/);
  assert.ok(assetsBlockMatch, 'Phải có location ^~ /assets/');
  const assetsBlock = assetsBlockMatch[1];
  assert.match(assetsBlock, /add_header\s+Cache-Control\s+"public,\s*max-age=31536000,\s*immutable";/);
  assert.doesNotMatch(assetsBlock, /Cache-Control[^;]*\balways\b/);
  assert.match(assetsBlock, /try_files\s+\$uri\s+=404;/);
  assert.doesNotMatch(assetsBlock, /index\.html/);

  // P5: index.html luôn no-cache
  const indexBlockMatch = activeNginxConf.match(/location\s+=\s+\/index\.html\s*\{([\s\S]*?)\}/);
  assert.ok(indexBlockMatch, 'Phải có location = /index.html');
  assert.match(indexBlockMatch[1], /add_header\s+Cache-Control\s+"no-cache"\s+always;/);

  // P6: Giữ error_log bật (không tắt bằng off hoặc /dev/null)
  assert.match(activeNginxConf, /error_log\s+\/var\/log\/nginx\/error\.log\s+warn;/);
  assert.doesNotMatch(activeNginxConf, /error_log\s+(off|\/dev\/null)/);

  // Chống giả mạo forwarded headers từ client
  assert.match(activeNginxConf, /proxy_set_header\s+Host\s+\$http_host;/);
  assert.match(activeNginxConf, /proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/);
  assert.match(activeNginxConf, /proxy_set_header\s+X-Forwarded-Proto\s+\$scheme;/);
  assert.doesNotMatch(activeNginxConf, /\$proxy_add_x_forwarded_for/);
  assert.doesNotMatch(activeNginxConf, /\$http_x_forwarded_proto/);

  // SPA fallback cho React Router (giữ nguyên query /payment/result?...)
  assert.match(activeNginxConf, /try_files\s+\$uri\s+\$uri\/\s+\/index\.html;/);

  // Dockerfile multi-stage: node:24-alpine -> nginx:alpine, ARG VITE_API_URL rỗng, non-root USER nginx
  assert.match(dockerfile, /FROM\s+node:24-alpine\s+AS\s+build/);
  assert.match(dockerfile, /COPY\s+package\.json\s+package-lock\.json\s+\.\//);
  assert.match(dockerfile, /RUN\s+npm\s+ci/);
  assert.match(dockerfile, /ARG\s+VITE_API_URL=""/);
  assert.match(dockerfile, /FROM\s+nginx:alpine\s+AS\s+runtime/);
  assert.match(dockerfile, /USER\s+nginx/);
  assert.match(dockerfile, /EXPOSE\s+80/);

  // .dockerignore loại trừ .env, node_modules, dist, .git, coverage, *.log
  for (const pattern of ['node_modules/', 'dist/', '.git/', '.env', '.env.*', '*.log', 'coverage/']) {
    assert.ok(dockerignore.includes(pattern), `.dockerignore phải loại trừ ${pattern}`);
  }
});
