import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { test } from 'node:test';
import {
  ADMIN_MOVIES_MAX_PAGE_SIZE,
  buildCinemaFilterChangePatch,
  buildCreateShowtimeRequest,
  buildUpsertMovieRequest,
  buildVietnamDayEndUtcIso,
  buildVietnamDayStartUtcIso,
  clampAdminPageSize,
  createOperationCoordinator,
  createSubmitLock,
  decodeJwtRoleClaims,
  formatAdminErrorMessage,
  formatDateOnlyValue,
  formatDateToVietnamDateTimeInput,
  getAdminPageRecovery,
  getSuggestedVietnamStartTimeInput,
  getUserRoles,
  getVietnamDateStringWithOffset,
  hasUserRole,
  isAdminUser,
  isCustomerUser,
  isValidDateOnlyString,
  isValidMovieDuration,
  isValidOptionalHttpUrl,
  isValidTicketPrice,
  mapMovieDtoToUpsertRequest,
  mapValidationProblemToFormFields,
  normalizeAdminMoviesPage,
  normalizeRoleList,
  parseStrictPositiveInteger,
  parseVietnamDateTimeInput,
  resolveCurrentRoomsView,
  showMovieAgainWithFullPut,
  vietnamDateTimeInputToUtcIso,
} from '../src/utils/adminHelpers.js';
import { formatDateOnlyVi } from '../src/utils/dateTime.js';

function toBase64Url(jsonText) {
  const bytes = new TextEncoder().encode(jsonText);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return globalThis.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createUnsignedTestJwt(payload) {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = toBase64Url(JSON.stringify(payload));
  return `${header}.${body}.signature`;
}

// 1. Phân quyền Admin/Customer và các edge case (null, rỗng, khoảng trắng, JWT hết hạn, role không nhất quán)
test('Phân biệt vai trò Admin/Customer và xử lý role null, rỗng, khoảng trắng, JWT hết hạn, không nhất quán', () => {
  const nowMs = Date.parse('2026-12-20T12:00:00.000Z');
  const futureExp = Math.floor(nowMs / 1000) + 3600;
  const expiredExp = Math.floor(nowMs / 1000) - 60;

  const adminUser = { id: 1, fullName: 'Quản trị', email: 'admin@cinema.local', roles: ['Admin'] };
  const customerUser = { id: 2, fullName: 'Khách hàng', email: 'customer@cinema.local', roles: ['Customer'] };
  const dualUser = { id: 3, fullName: 'Kiêm nhiệm', email: 'both@cinema.local', roles: ['Customer', 'Admin'] };

  const adminToken = createUnsignedTestJwt({ sub: '1', role: 'Admin', exp: futureExp });
  const multiRoleToken = createUnsignedTestJwt({ sub: '3', role: ['Customer', 'Admin'], exp: futureExp });
  const customerToken = createUnsignedTestJwt({ sub: '2', role: 'Customer', exp: futureExp });
  const expiredAdminToken = createUnsignedTestJwt({ sub: '1', role: 'Admin', exp: expiredExp });

  // Chuẩn hóa role dạng chuỗi / mảng / khoảng trắng
  assert.deepEqual(normalizeRoleList('  Admin  '), ['Admin']);
  assert.deepEqual(normalizeRoleList(['  Admin ', '', '   ', 'Admin', 123, null]), ['Admin']);
  assert.deepEqual(normalizeRoleList(null), []);

  // Kiểm tra đúng phiên hợp lệ (khớp cả user.roles và JWT)
  assert.equal(isAdminUser(adminUser, adminToken, nowMs), true);
  assert.equal(isCustomerUser(adminUser, adminToken, nowMs), false);
  assert.equal(isAdminUser(customerUser, customerToken, nowMs), false);
  assert.equal(isCustomerUser(customerUser, customerToken, nowMs), true);
  assert.equal(isAdminUser(dualUser, multiRoleToken, nowMs), true);
  assert.equal(isCustomerUser(dualUser, multiRoleToken, nowMs), true);

  // Hỗ trợ role có khoảng trắng thừa trong user.roles và JWT
  const paddedAdminUser = { id: 1, roles: ['  Admin  '] };
  const paddedAdminToken = createUnsignedTestJwt({ sub: '1', role: '  Admin  ', exp: futureExp });
  assert.equal(isAdminUser(paddedAdminUser, paddedAdminToken, nowMs), true);

  // Không công nhận Admin nếu thiếu user hợp lệ (kể cả có token)
  assert.equal(isAdminUser(null, adminToken, nowMs), false);
  assert.equal(isAdminUser(undefined, adminToken, nowMs), false);
  assert.equal(hasUserRole(adminUser, '', adminToken, nowMs), false);
  assert.equal(hasUserRole(adminUser, '   ', adminToken, nowMs), false);

  // Role rỗng hoặc chỉ có khoảng trắng không được nâng quyền Admin lạc quan
  assert.equal(isAdminUser({ id: 1, roles: [] }, adminToken, nowMs), false);
  assert.equal(isAdminUser({ id: 1, roles: ['   '] }, adminToken, nowMs), false);

  // JWT hết hạn hoặc hỏng luôn trả mảng role rỗng và từ chối quyền Admin
  assert.deepEqual(decodeJwtRoleClaims(expiredAdminToken, nowMs), []);
  assert.equal(isAdminUser(adminUser, expiredAdminToken, nowMs), false);
  assert.deepEqual(decodeJwtRoleClaims('invalid-token', nowMs), []);
  assert.deepEqual(decodeJwtRoleClaims('a.b', nowMs), []);
  assert.equal(isAdminUser(adminUser, 'invalid-token', nowMs), false);

  // Không nhất quán giữa user.roles và JWT role -> không hiển thị quyền Admin lạc quan
  assert.equal(isAdminUser(adminUser, customerToken, nowMs), false);
  assert.equal(isAdminUser(customerUser, adminToken, nowMs), false);
  assert.deepEqual(getUserRoles(adminUser, customerToken, nowMs), []);
});

// 2. Quy đổi GMT+7 sang UTC với expected value cố định và bộ lọc đầu/cuối ngày GMT+7
test('Quy đổi GMT+7 sang UTC cố định: startTime, đầu ngày/cuối ngày GMT+7, không chứa endTime', () => {
  assert.equal(vietnamDateTimeInputToUtcIso('2026-12-20T19:00'), '2026-12-20T12:00:00.000Z');
  assert.equal(buildVietnamDayStartUtcIso('2026-12-20'), '2026-12-19T17:00:00.000Z');
  assert.equal(buildVietnamDayEndUtcIso('2026-12-20'), '2026-12-20T16:59:59.999Z');
  assert.equal(
    getVietnamDateStringWithOffset(0, new Date('2026-12-20T17:30:00.000Z')),
    '2026-12-21'
  );
  assert.equal(
    formatDateToVietnamDateTimeInput(new Date('2026-12-20T12:00:00.000Z')),
    '2026-12-20T19:00'
  );
  assert.equal(
    getSuggestedVietnamStartTimeInput(new Date('2026-12-20T15:45:00.000Z')),
    '2026-12-21T00:00'
  );

  // Kiểm tra mốc tương lai theo thời điểm UTC tuyệt đối
  const parsed = parseVietnamDateTimeInput('2026-12-20T19:00');
  assert.equal(parsed.getTime(), Date.parse('2026-12-20T12:00:00.000Z'));
  assert.equal(parsed.getTime() > Date.parse('2026-12-20T11:59:59.999Z'), true);
  assert.equal(parsed.getTime() <= Date.parse('2026-12-20T12:00:00.000Z'), true);

  const payload = buildCreateShowtimeRequest({
    movieId: 5,
    cinemaId: 2,
    roomId: 8,
    startTime: '2026-12-20T19:00',
    endTime: '2026-12-20T21:30',
    ticketPrice: 95000,
  });

  assert.deepEqual(Object.keys(payload).sort(), ['movieId', 'roomId', 'startTime', 'ticketPrice']);
  assert.equal('endTime' in payload, false);
  assert.equal('cinemaId' in payload, false);
  assert.equal(payload.startTime, '2026-12-20T12:00:00.000Z');
  assert.equal(payload.ticketPrice, 95000);
});

// 3. Chạy kiểm thử thời gian dưới 3 timezone khác nhau (UTC, America/New_York, Asia/Ho_Chi_Minh)
test('Quy đổi GMT+7 và DateOnly cho kết quả giống hệt nhau dưới 3 múi giờ: UTC, America/New_York, Asia/Ho_Chi_Minh', () => {
  const helpersUrl = new URL('../src/utils/adminHelpers.js', import.meta.url).href;
  const dateTimeUrl = new URL('../src/utils/dateTime.js', import.meta.url).href;

  const probeScript = `
    import assert from 'node:assert/strict';
    import {
      buildVietnamDayStartUtcIso,
      buildVietnamDayEndUtcIso,
      vietnamDateTimeInputToUtcIso,
      formatDateToVietnamDateTimeInput,
      getVietnamDateStringWithOffset,
      getSuggestedVietnamStartTimeInput,
      formatDateOnlyValue,
    } from ${JSON.stringify(helpersUrl)};
    import { formatDateOnlyVi } from ${JSON.stringify(dateTimeUrl)};

    // Xác minh tiến trình con thực sự chạy dưới đúng offset múi giờ của TZ thử nghiệm
    const probeOffset = new Date('2026-12-20T12:00:00.000Z').getTimezoneOffset();
    assert.equal(
      probeOffset,
      Number(process.env.EXPECTED_OFFSET_MIN),
      'Offset múi giờ không khớp cho TZ=' + process.env.TZ
    );

    assert.equal(vietnamDateTimeInputToUtcIso('2026-12-20T19:00'), '2026-12-20T12:00:00.000Z');
    assert.equal(buildVietnamDayStartUtcIso('2026-12-20'), '2026-12-19T17:00:00.000Z');
    assert.equal(buildVietnamDayEndUtcIso('2026-12-20'), '2026-12-20T16:59:59.999Z');

    // 17:30Z ngày 20/12 là 00:30 ngày 21/12 theo GMT+7 trên mọi múi giờ thiết bị
    const instant = new Date('2026-12-20T17:30:00.000Z');
    assert.equal(getVietnamDateStringWithOffset(0, instant), '2026-12-21');
    assert.equal(getVietnamDateStringWithOffset(14, instant), '2027-01-04');
    assert.equal(formatDateToVietnamDateTimeInput(new Date('2026-12-20T12:00:00.000Z')), '2026-12-20T19:00');
    assert.equal(getSuggestedVietnamStartTimeInput(new Date('2026-12-20T15:45:00.000Z')), '2026-12-21T00:00');

    // DateOnly không bao giờ bị dịch ngày theo múi giờ thiết bị
    assert.equal(formatDateOnlyValue('2026-12-20'), '2026-12-20');
    assert.equal(formatDateOnlyVi('2026-12-20'), '20/12/2026');
  `;

  const tzCases = [
    { tz: 'UTC', expectedOffsetMin: 0 },
    { tz: 'America/New_York', expectedOffsetMin: 300 },
    { tz: 'Asia/Ho_Chi_Minh', expectedOffsetMin: -420 },
  ];

  for (const { tz, expectedOffsetMin } of tzCases) {
    execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      env: {
        ...process.env,
        TZ: tz,
        EXPECTED_OFFSET_MIN: String(expectedOffsetMin),
      },
      stdio: 'pipe',
    });
  }
});

// 4. Ánh xạ MovieDto sang UpsertMovieRequest
test('Ánh xạ đầy đủ MovieDto sang UpsertMovieRequest: đủ 14 trường, có genreIds, loại id/slug/genres', () => {
  const movieDto = {
    id: 42,
    title: '  Hành Trình Điện Ảnh  ',
    slug: 'hanh-trinh-dien-anh',
    description: '  Mô tả chi tiết  ',
    director: '  Nguyễn Văn A  ',
    actors: '  Diễn viên 1, Diễn viên 2  ',
    duration: 128,
    releaseDate: '2026-12-25',
    movieFormat: ' IMAX ',
    language: ' Tiếng Việt ',
    ageRating: 'T13',
    bannerUrl: 'https://cdn.example.com/banner.jpg',
    posterUrl: '   ',
    trailerUrl: null,
    isShowing: false,
    genres: [
      { id: 3, name: 'Action' },
      { id: 7, name: 'Sci-Fi' },
    ],
  };

  const payload = mapMovieDtoToUpsertRequest(movieDto);

  assert.deepEqual(Object.keys(payload).sort(), [
    'actors',
    'ageRating',
    'bannerUrl',
    'description',
    'director',
    'duration',
    'genreIds',
    'isShowing',
    'language',
    'movieFormat',
    'posterUrl',
    'releaseDate',
    'title',
    'trailerUrl',
  ]);
  assert.equal('id' in payload, false);
  assert.equal('slug' in payload, false);
  assert.equal('genres' in payload, false);
  assert.equal(payload.title, 'Hành Trình Điện Ảnh');
  assert.equal(payload.posterUrl, null);
  assert.deepEqual(payload.genreIds, [3, 7]);
});

// 5. Hiện lại phim bằng full PUT (GET bản mới nhất -> ánh xạ đầy đủ -> PUT)
test('Hiện lại phim luôn GET bản mới nhất rồi PUT đầy đủ UpsertMovieRequest với isShowing = true', async () => {
  const calls = [];
  const latestDto = {
    id: 15,
    title: 'Phim Đã Ẩn Mới Nhất',
    slug: 'phim-da-an-moi-nhat',
    description: 'Bản cập nhật mới từ server',
    director: 'Đạo diễn X',
    actors: 'Diễn viên Y',
    duration: 115,
    releaseDate: '2026-11-20',
    movieFormat: '2D',
    language: 'Tiếng Việt',
    ageRating: 'T16',
    bannerUrl: null,
    posterUrl: 'https://cdn.example.com/p15.jpg',
    trailerUrl: null,
    isShowing: false,
    genres: [{ id: 1, name: 'Drama' }, { id: 4, name: 'Thriller' }],
  };

  const result = await showMovieAgainWithFullPut(15, {
    getMovieById: async (id) => {
      calls.push(['GET', id]);
      return latestDto;
    },
    updateMovie: async (id, payload) => {
      calls.push(['PUT', id, payload]);
      return { ...latestDto, isShowing: true };
    },
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ['GET', 15]);
  assert.equal(calls[1][0], 'PUT');
  assert.equal(calls[1][2].isShowing, true);
  assert.deepEqual(calls[1][2].genreIds, [1, 4]);
  assert.equal(result.isShowing, true);
});

test('Hiện lại phim từ chối gọi PUT nếu bản ghi mới nhất thiếu thể loại hợp lệ', async () => {
  let putCalled = false;
  await assert.rejects(
    () =>
      showMovieAgainWithFullPut(99, {
        getMovieById: async () => ({
          id: 99,
          title: 'Phim thiếu thể loại',
          duration: 100,
          releaseDate: '2026-12-01',
          movieFormat: '2D',
          language: 'Tiếng Việt',
          ageRating: 'P',
          isShowing: false,
          genres: [],
        }),
        updateMovie: async () => {
          putCalled = true;
        },
      }),
    /thể loại/
  );
  assert.equal(putCalled, false);
});

// 6. DateOnly và validation giá vé / URL
test('DateOnly giữ nguyên ngày YYYY-MM-DD không lệch múi giờ và từ chối ngày không hợp lệ', () => {
  assert.equal(isValidDateOnlyString('2026-01-01'), true);
  assert.equal(isValidDateOnlyString('2024-02-29'), true);
  assert.equal(isValidDateOnlyString('2026-02-29'), false);
  assert.equal(isValidDateOnlyString('2026-02-30'), false);
  assert.equal(isValidDateOnlyString('0001-01-01'), false);
  assert.equal(isValidDateOnlyString('20/12/2026'), false);

  const earlyMorningLocal = new Date(2026, 11, 8, 0, 5, 0);
  assert.equal(formatDateOnlyValue(earlyMorningLocal), '2026-12-08');
  assert.equal(formatDateOnlyValue('2026-12-08'), '2026-12-08');
  assert.equal(formatDateOnlyVi('2026-12-08'), '08/12/2026');

  const req = buildUpsertMovieRequest({
    title: 'Test DateOnly',
    duration: 100,
    releaseDate: '2026-01-01',
    movieFormat: '2D',
    language: 'Tiếng Việt',
    ageRating: 'P',
    genreIds: [1],
    isShowing: true,
  });
  assert.equal(req.releaseDate, '2026-01-01');
});

test('Validate giá vé nguyên dương tối đa 12 chữ số, URL HTTP/HTTPS và từ chối ngày/giờ lỗi', () => {
  assert.equal(isValidTicketPrice(1), true);
  assert.equal(isValidTicketPrice(90000), true);
  assert.equal(isValidTicketPrice(999999999999), true);
  assert.equal(isValidTicketPrice(0), false);
  assert.equal(isValidTicketPrice(-50000), false);
  assert.equal(isValidTicketPrice(90000.5), false);
  assert.equal(isValidTicketPrice(1000000000000), false);
  assert.equal(isValidTicketPrice(''), false);

  assert.equal(isValidOptionalHttpUrl(''), true);
  assert.equal(isValidOptionalHttpUrl(null), true);
  assert.equal(isValidOptionalHttpUrl('https://cdn.example.com/poster.png'), true);
  assert.equal(isValidOptionalHttpUrl('http://localhost:5080/poster.png'), true);
  assert.equal(isValidOptionalHttpUrl('javascript:alert(1)'), false);
  assert.equal(isValidOptionalHttpUrl('ftp://example.com/a.jpg'), false);
  assert.equal(isValidOptionalHttpUrl('/relative/path.jpg'), false);

  assert.equal(buildVietnamDayStartUtcIso('2026-02-30'), null);
  assert.equal(buildVietnamDayEndUtcIso('invalid'), null);
  assert.equal(vietnamDateTimeInputToUtcIso('2026-02-30T10:00'), null);
  assert.equal(vietnamDateTimeInputToUtcIso('2026-12-20T25:00'), null);
  assert.equal(vietnamDateTimeInputToUtcIso(''), null);
});

// 7. Phân trang danh sách phim
test('Phân trang danh sách phim giới hạn pageSize <= 50 và phục hồi trang vượt phạm vi', () => {
  assert.equal(clampAdminPageSize(10), 10);
  assert.equal(clampAdminPageSize(50), 50);
  assert.equal(clampAdminPageSize(100), ADMIN_MOVIES_MAX_PAGE_SIZE);
  assert.equal(clampAdminPageSize(0), 10);
  assert.equal(clampAdminPageSize(-5), 10);

  const normalized = normalizeAdminMoviesPage(
    { items: [{ id: 1 }], page: 2, pageSize: 200, totalCount: 55 },
    2,
    10
  );
  assert.equal(normalized.page, 2);
  assert.equal(normalized.pageSize, 50);
  assert.equal(normalized.totalPages, 2);

  assert.equal(getAdminPageRecovery({ items: [], totalCount: 25, pageSize: 10 }, 4), 3);
  assert.equal(getAdminPageRecovery({ items: [], totalCount: 0, pageSize: 10 }, 2), 1);
  assert.equal(getAdminPageRecovery({ items: [{ id: 1 }], totalCount: 25, pageSize: 10 }, 2), null);
});

// 8. Ánh xạ lỗi 409, 403, 401 và ValidationProblemDetails (kể cả $. và GenreIds[0])
test('Xử lý lỗi 409/403/401 và ánh xạ ValidationProblemDetails gồm tiền tố $. và khóa mảng GenreIds[0]', () => {
  const conflictError = {
    response: {
      status: 409,
      data: {
        status: 409,
        title: 'Dữ liệu bị xung đột.',
        detail: 'Không thể hủy suất chiếu khi còn đơn đặt vé đang giữ ghế hoặc đã thanh toán.',
      },
    },
  };
  assert.equal(
    formatAdminErrorMessage(conflictError, 'Fallback'),
    'Không thể hủy suất chiếu khi còn đơn đặt vé đang giữ ghế hoặc đã thanh toán.'
  );
  assert.match(formatAdminErrorMessage({ response: { status: 403, data: {} } }, 'Fallback'), /Bạn không có quyền/);
  assert.match(formatAdminErrorMessage({ response: { status: 401, data: {} } }, 'Fallback'), /hết hạn/);

  const validationError = {
    response: {
      status: 400,
      data: {
        errors: {
          Title: ['Tên phim không được để trống.'],
          '$.startTime': ['Thời gian phải có Z hoặc offset.'],
          'GenreIds[0]': ['Thể loại không hợp lệ.'],
          '$.genreIds[1]': ['ID thể loại phải lớn hơn 0.'],
          UnknownField: ['Lỗi chung ngoài form.'],
        },
      },
    },
  };
  const mapped = mapValidationProblemToFormFields(validationError, [
    'title',
    'startTime',
    'genreIds',
  ]);

  assert.deepEqual(mapped.fieldErrors, [
    { name: 'title', errors: ['Tên phim không được để trống.'] },
    { name: 'startTime', errors: ['Thời gian phải có Z hoặc offset.'] },
    {
      name: 'genreIds',
      errors: ['Thể loại không hợp lệ.', 'ID thể loại phải lớn hơn 0.'],
    },
  ]);
  assert.deepEqual(mapped.unmappedMessages, ['Lỗi chung ngoài form.']);
});

// 9. createSubmitLock: chặn double-submit và luôn giải phóng khóa khi task reject/throw
test('createSubmitLock chặn double-submit và giải phóng khóa kể cả khi task reject hoặc throw', async () => {
  const lock = createSubmitLock();
  let executions = 0;
  let releaseFirst;

  const firstPromise = lock.run(
    () =>
      new Promise((resolve) => {
        executions += 1;
        releaseFirst = () => resolve('ok');
      })
  );

  assert.equal(lock.isLocked(), true);
  const duplicate = await lock.run(async () => {
    executions += 1;
    return 'dup';
  });
  assert.equal(duplicate.skipped, true);
  assert.equal(executions, 1);

  releaseFirst();
  const firstResult = await firstPromise;
  assert.equal(firstResult.value, 'ok');
  assert.equal(lock.isLocked(), false);

  // Task reject (Promise.reject) -> khóa vẫn phải được giải phóng trong finally
  await assert.rejects(
    () =>
      lock.run(async () => {
        executions += 1;
        throw new Error('API 500');
      }),
    /API 500/
  );
  assert.equal(lock.isLocked(), false);

  // Task throw đồng bộ -> khóa vẫn phải được giải phóng
  await assert.rejects(
    () =>
      lock.run(() => {
        executions += 1;
        throw new Error('Sync failure');
      }),
    /Sync failure/
  );
  assert.equal(lock.isLocked(), false);

  // Sau khi lỗi, lần gọi tiếp theo vẫn chạy bình thường
  const afterError = await lock.run(async () => {
    executions += 1;
    return 'recovered';
  });
  assert.equal(afterError.skipped, false);
  assert.equal(afterError.value, 'recovered');
  assert.equal(executions, 4);
});

// 10. createOperationCoordinator: chống thao tác trùng lặp và request cũ không mở khóa request mới
test('createOperationCoordinator chặn double-submit mutation, không abort mutation đang chạy và request cũ không mở khóa request mới', async () => {
  const coordinator = createOperationCoordinator();
  let calls = 0;
  let abortedFirst = false;
  let finishFirst;
  let loadingCount = 0;

  // Mutation 1 đang chạy
  const p1 = coordinator.runLocked(
    async ({ signal }) => {
      calls += 1;
      signal.addEventListener('abort', () => {
        abortedFirst = true;
      });
      await new Promise((resolve) => {
        finishFirst = resolve;
      });
      return 'done-1';
    },
    {
      onStart: () => {
        loadingCount += 1;
      },
      onFinally: () => {
        loadingCount -= 1;
      },
    }
  );

  assert.equal(coordinator.isBusy(), true);
  assert.equal(loadingCount, 1);

  // Mutation 2 bấm đúp cùng lúc -> phải bị skip, KHÔNG abort mutation 1
  const p2 = await coordinator.runLocked(async () => {
    calls += 1;
    return 'done-2';
  });
  assert.equal(p2.skipped, true);
  assert.equal(calls, 1);
  assert.equal(abortedFirst, false);

  // cancelReadAndInvalidate không được phép hủy mutation đang chạy
  assert.equal(coordinator.cancelReadAndInvalidate(), false);
  assert.equal(abortedFirst, false);

  finishFirst();
  await p1;
  assert.equal(coordinator.isBusy(), false);
  assert.equal(loadingCount, 0);

  // Kiểm tra request cũ bị hủy không mở khóa hoặc chạy onFinally lên request mới
  let resolveOld;
  let resolveNew;
  let activeOwner = null;
  let oldFinallyCalled = false;
  let newFinallyCalled = false;

  const oldRead = coordinator.runRead(
    async () => {
      await new Promise((resolve) => {
        resolveOld = resolve;
      });
    },
    {
      onStart: () => {
        activeOwner = 'old';
      },
      onFinally: () => {
        oldFinallyCalled = true;
        activeOwner = null;
      },
    }
  );

  // Hủy read cũ và khởi chạy mutation mới
  assert.equal(coordinator.cancelReadAndInvalidate(), true);
  const newMutation = coordinator.runLocked(
    async () => {
      await new Promise((resolve) => {
        resolveNew = resolve;
      });
    },
    {
      onStart: () => {
        activeOwner = 'new';
      },
      onFinally: () => {
        newFinallyCalled = true;
        activeOwner = null;
      },
    }
  );

  // Khi request cũ kết thúc sau đó: KHÔNG được mở khóa request mới và KHÔNG gọi onFinally đè activeOwner
  resolveOld();
  await oldRead;
  assert.equal(oldFinallyCalled, false);
  assert.equal(coordinator.isBusy(), true);
  assert.equal(activeOwner, 'new');

  // Chỉ khi request mới hoàn tất thì khóa mới được giải phóng
  resolveNew();
  await newMutation;
  assert.equal(newFinallyCalled, true);
  assert.equal(coordinator.isBusy(), false);
  assert.equal(activeOwner, null);
});

// 11. Race condition giữa Sửa phim (GET đang chạy) và bấm Thêm phim mới
test('Race condition Create vs Edit Movie: GET sửa phim cũ bị hủy không được ghi đè Drawer tạo mới', async () => {
  const coordinator = createOperationCoordinator();
  let resolveEditGet;
  let editSignalAborted = false;
  let drawerState = { open: false, mode: 'create', movie: null };

  // Bước 1 & 2: Người dùng bấm Sửa phim #5, GET chi tiết phim đang pending
  const editPromise = coordinator.runRead(async ({ signal, isCurrent }) => {
    signal.addEventListener('abort', () => {
      editSignalAborted = true;
    });
    const movie = await new Promise((resolve) => {
      resolveEditGet = () => resolve({ id: 5, title: 'Phim cũ #5' });
    });
    if (!isCurrent()) {
      return;
    }
    drawerState = { open: true, mode: 'edit', movie };
  });

  // Bước 3: Trước khi GET #5 xong, người dùng bấm "+ Thêm phim mới"
  assert.equal(drawerState.open, false);
  const canOpenCreate = coordinator.cancelReadAndInvalidate();
  assert.equal(canOpenCreate, true);
  assert.equal(editSignalAborted, true);
  drawerState = { open: true, mode: 'create', movie: null };

  // Bước 4: GET #5 trả kết quả muộn -> tuyệt đối không ghi đè Drawer create thành edit
  resolveEditGet();
  await editPromise;

  assert.deepEqual(drawerState, { open: true, mode: 'create', movie: null });
});

// 12. Stale room response và room options khi đổi rạp chiếu
test('Đổi rạp reset roomId ngay lập tức và resolveCurrentRoomsView chặn phòng cũ/lỗi cũ của rạp trước', () => {
  assert.deepEqual(buildCinemaFilterChangePatch(2), { cinemaId: 2, roomId: undefined });
  assert.deepEqual(buildCinemaFilterChangePatch(null), { cinemaId: undefined, roomId: undefined });

  // Rạp 1 đã tải xong 2 phòng
  const roomsAfterCinema1 = {
    settledKey: '1|1|0',
    items: [
      { id: 101, cinemaId: 1, roomNumber: 'Phòng A1', isActive: true },
      { id: 102, cinemaId: 1, roomNumber: 'Phòng A2', isActive: true },
    ],
    error: null,
  };
  const viewCinema1 = resolveCurrentRoomsView(roomsAfterCinema1, '1|1|0');
  assert.equal(viewCinema1.loading, false);
  assert.equal(viewCinema1.items.length, 2);
  assert.equal(viewCinema1.error, null);

  // Chuyển sang Rạp 2 (key mới '1|2|0') nhưng request Rạp 2 chưa về -> phải ẩn hoàn toàn phòng Rạp 1
  const viewWhileSwitching = resolveCurrentRoomsView(roomsAfterCinema1, '1|2|0');
  assert.equal(viewWhileSwitching.loading, true);
  assert.deepEqual(viewWhileSwitching.items, []);
  assert.equal(viewWhileSwitching.error, null);

  // Nếu Rạp 2 trả lỗi -> hiển thị đúng lỗi của Rạp 2
  const roomsCinema2Error = {
    settledKey: '1|2|0',
    items: [],
    error: 'Không thể tải danh sách phòng chiếu.',
  };
  const viewCinema2Error = resolveCurrentRoomsView(roomsCinema2Error, '1|2|0');
  assert.equal(viewCinema2Error.loading, false);
  assert.equal(viewCinema2Error.error, 'Không thể tải danh sách phòng chiếu.');

  // Khi người dùng bấm Thử lại (retry=1 -> key '1|2|1') hoặc chuyển sang Rạp 3 ('1|3|0'): lỗi cũ biến mất ngay
  const viewRetry = resolveCurrentRoomsView(roomsCinema2Error, '1|2|1');
  assert.equal(viewRetry.loading, true);
  assert.equal(viewRetry.error, null);
  assert.deepEqual(viewRetry.items, []);

  const viewCinema3 = resolveCurrentRoomsView(roomsCinema2Error, '1|3|0');
  assert.equal(viewCinema3.loading, true);
  assert.equal(viewCinema3.error, null);
});

// 13. axiosClient thực tế nhận 403 KHÔNG hủy phiên (khác 401 vô hiệu hóa phiên)
test('axiosClient thực tế: nhận 403 giữ nguyên phiên Customer, nhận 401 vô hiệu hóa phiên tập trung', () => {
  const axiosClientUrl = new URL('../src/api/axiosClient.js', import.meta.url).href;
  const authStorageUrl = new URL('../src/utils/authStorage.js', import.meta.url).href;

  const runnerScript = `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';

    // Bổ sung import.meta.env và resolve import không đuôi .js cho axiosClient.js trên Node test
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
            .replaceAll('import.meta.env.VITE_API_URL', JSON.stringify('http://localhost:5080'))
            .replaceAll('import.meta.env.DEV', 'false');
          return { ...result, source: patched };
        }
        return result;
      },
    });

    // Giả lập window + sessionStorage trong bộ nhớ cho authStorage.js
    const store = new Map();
    globalThis.window = {
      location: { origin: 'http://localhost:5173' },
      sessionStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
      },
    };

    const { default: axiosClient, registerUnauthorizedHandler } = await import(${JSON.stringify(axiosClientUrl)});
    const {
      writeAuthSession,
      readAuthSession,
      getCurrentAuthSessionGen,
    } = await import(${JSON.stringify(authStorageUrl)});

    const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
    const customerToken = 'header.payload.customer-sig';
    const writeRes = writeAuthSession({
      accessToken: customerToken,
      expiresAt: futureIso,
      user: { id: 2, fullName: 'Customer', email: 'c@example.com', roles: ['Customer'] },
    });
    assert.equal(writeRes.ok, true);

    const genBefore = getCurrentAuthSessionGen();
    let unauthorizedCalls = 0;
    const unregister = registerUnauthorizedHandler(() => {
      unauthorizedCalls += 1;
    });

    // 1. Gọi API Admin bằng phiên Customer và nhận HTTP 403 -> KHÔNG được đăng xuất / hủy phiên
    let seenAuthHeader403 = null;
    await assert.rejects(
      () =>
        axiosClient.get('/api/admin/movies', {
          adapter: async (config) => {
            seenAuthHeader403 = config.headers?.Authorization;
            const err = new Error('Forbidden');
            err.config = config;
            err.response = { status: 403, data: { title: 'Forbidden' } };
            throw err;
          },
        }),
      (err) => err?.response?.status === 403
    );

    assert.equal(seenAuthHeader403, 'Bearer ' + customerToken);
    assert.equal(readAuthSession()?.accessToken, customerToken);
    assert.equal(getCurrentAuthSessionGen(), genBefore);
    assert.equal(unauthorizedCalls, 0);

    // 2. Gọi API nhận HTTP 401 -> PHẢI vô hiệu hóa phiên và gọi unauthorizedHandler
    await assert.rejects(
      () =>
        axiosClient.get('/api/admin/movies', {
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

// 14. Giá trị biên giá vé suất chiếu (1..999999999999, không tự ép/làm tròn)
test('Biên giá vé suất chiếu: từ chối rỗng/-1/0/0.5/80000.5/1000000000000, chấp nhận 1/80000/999999999999', () => {
  const invalidPrices = [
    '',
    '   ',
    null,
    undefined,
    '-1',
    -1,
    '0',
    0,
    '0.5',
    0.5,
    '80000.5',
    80000.5,
    '80000.0',
    '1e5',
    '1000000000000',
    1000000000000,
    'abc',
  ];
  for (const raw of invalidPrices) {
    assert.equal(isValidTicketPrice(raw), false, `Phải từ chối giá vé: ${String(raw)}`);
    assert.throws(
      () =>
        buildCreateShowtimeRequest({
          movieId: 1,
          roomId: 1,
          startTime: '2026-12-25T19:00',
          ticketPrice: raw,
        }),
      /Giá vé/
    );
  }

  for (const [raw, expected] of [
    ['1', 1],
    [1, 1],
    ['80000', 80000],
    [80000, 80000],
    ['999999999999', 999999999999],
    [999999999999, 999999999999],
  ]) {
    assert.equal(isValidTicketPrice(raw), true, `Phải chấp nhận giá vé: ${String(raw)}`);
    const payload = buildCreateShowtimeRequest({
      movieId: 1,
      roomId: 2,
      startTime: '2026-12-25T19:00',
      ticketPrice: raw,
    });
    assert.equal(payload.ticketPrice, expected);
  }
});

// 15. Giá trị biên thời lượng phim (1..500 phút, không tự ép/làm tròn)
test('Biên thời lượng phim: từ chối rỗng/-1/0/1.5/501, chấp nhận 1/120/500 và parseStrictPositiveInteger', () => {
  const invalidDurations = ['', '   ', null, undefined, '-1', -1, '0', 0, '1.5', 1.5, '501', 501, '120.0', 'abc'];
  for (const raw of invalidDurations) {
    assert.equal(isValidMovieDuration(raw), false, `Phải từ chối thời lượng: ${String(raw)}`);
    assert.throws(
      () =>
        buildUpsertMovieRequest({
          title: 'Test Movie',
          duration: raw,
          releaseDate: '2026-12-25',
          movieFormat: '2D',
          language: 'Tiếng Việt',
          ageRating: 'P',
          genreIds: [1],
          isShowing: true,
        }),
      /Thời lượng/
    );
  }

  for (const [raw, expected] of [
    ['1', 1],
    [1, 1],
    ['120', 120],
    [120, 120],
    ['500', 500],
    [500, 500],
  ]) {
    assert.equal(isValidMovieDuration(raw), true, `Phải chấp nhận thời lượng: ${String(raw)}`);
    assert.equal(parseStrictPositiveInteger(raw, 1, 500), expected);
    const req = buildUpsertMovieRequest({
      title: 'Test Movie',
      duration: raw,
      releaseDate: '2026-12-25',
      movieFormat: '2D',
      language: 'Tiếng Việt',
      ageRating: 'P',
      genreIds: [1],
      isShowing: true,
    });
    assert.equal(req.duration, expected);
  }
});

// 16. Đảm bảo tương phản Sidebar Admin (default/hover/selected/selected+hover) >= 4.5:1 ở cả Dark và Light Mode
test('Tương phản menu Sidebar Admin đạt >= 4.5:1 ở cả Dark và Light Mode', () => {
  const tokensCss = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
  const adminCss = readFileSync(new URL('../src/layouts/AdminLayout.css', import.meta.url), 'utf8');

  const rgb = (hex) => [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  const luminance = (color) =>
    color
      .map((c) => c / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  assert.match(adminCss, /\.mb-admin-menu\.ant-menu \.ant-menu-item-selected[\s\S]*var\(--spotlight-bg\)/);
  assert.match(adminCss, /\.mb-admin-menu\.ant-menu \.ant-menu-item-selected[\s\S]*var\(--spotlight-text\)/);

  for (const mode of ['dark', 'light']) {
    const block = tokensCss.match(new RegExp(`:root\\[data-theme='${mode}'\\]\\s*\\{([\\s\\S]*?)\\}`))[1];
    const tokens = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));

    // Default item: --color-text-secondary trên --color-bg-surface
    assert.ok(ratio(rgb(tokens['color-text-secondary']), rgb(tokens['color-bg-surface'])) >= 4.5, `${mode} default`);
    // Hover item: --color-text-primary trên --color-bg-elevated
    assert.ok(ratio(rgb(tokens['color-text-primary']), rgb(tokens['color-bg-elevated'])) >= 4.5, `${mode} hover`);
    // Selected & Selected+Hover item: --spotlight-text trên --spotlight-bg
    assert.ok(ratio(rgb(tokens['spotlight-text']), rgb(tokens['spotlight-bg'])) >= 4.5, `${mode} selected`);
  }
});
