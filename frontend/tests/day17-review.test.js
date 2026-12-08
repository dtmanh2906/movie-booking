import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canPayBooking, createBookingClock, createPaymentOperation, paymentConflictMessage, settlePaymentOperation,
} from '../src/utils/paymentHelpers.js';
import { groupTickets, ticketPageRecovery } from '../src/utils/ticketHelpers.js';
import { startPaymentReturnCheck } from '../src/utils/paymentReturnFlow.js';

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

test('Mốc thanh toán: 60 giây bị chặn, chỉ >60 giây và Pending được phép', () => {
  for (const ms of [NaN, -1000, 0, 59999, 60000]) assert.equal(canPayBooking('Pending', ms), false);
  assert.equal(canPayBooking('Pending', 60001), true);
  for (const status of ['Paid', 'Expired', 'Cancelled', 'Unknown']) assert.equal(canPayBooking(status, 120000), false);
});

test('Thời gian thanh toán dựa vào serverTime và thời gian trôi qua, không dựa giờ máy', () => {
  let elapsed = 0;
  const remaining = createBookingClock({ serverTime: '2026-12-08T01:00:00Z', expiresAt: '2026-12-08T01:02:00Z' }, () => elapsed);
  assert.equal(remaining(), 120000);
  elapsed = 60000;
  assert.equal(remaining(), 60000);
  assert.equal(canPayBooking('Pending', remaining()), false);
});

test('Sau GET đối chiếu 409: Paid xóa lỗi, các trạng thái khác có thông báo cuối cùng', () => {
  assert.equal(paymentConflictMessage({ status: 'Paid' }, 0), null);
  assert.match(paymentConflictMessage({ status: 'Expired' }, 0), /hết hạn/);
  assert.match(paymentConflictMessage({ status: 'Cancelled' }, 0), /hủy/);
  assert.match(paymentConflictMessage({ status: 'Pending' }, 60000), /hơn 60 giây/);
  assert.doesNotMatch(paymentConflictMessage({ status: 'Pending' }, 120000), /Đang cập nhật/);
});

test('Response thanh toán đến sau hạn giữ ghế không được redirect', async () => {
  let remaining = 90000;
  let resolve;
  let redirected = false;
  const operation = createPaymentOperation(() => remaining, () => true);
  const response = new Promise((done) => { resolve = done; }).then(() => {
    operation.redirect(() => { redirected = true; }, () => {});
  });
  remaining = 0;
  resolve();
  await response;
  assert.equal(redirected, false);
  operation.abort();
});

test('Vô hiệu hóa thao tác lúc expiry/unmount ngăn response cũ redirect', () => {
  let redirected = false;
  const operation = createPaymentOperation(() => 120000, () => true);
  operation.abort();
  assert.equal(operation.signal.aborted, true);
  assert.equal(operation.redirect(() => { redirected = true; }, () => {}), false);
  assert.equal(redirected, false);
});

test('POST gặp expiry đồng thời: giải phóng khóa rồi GET hoãn đúng một lần, không deadlock', async () => {
  const operation = createPaymentOperation(() => 0, () => true);
  const paymentRef = { current: operation };
  operation.abort();
  let syncs = 0;
  let busy = true;
  const options = {
    operation, paymentRef, redirected: false, isScopeCurrent: () => true,
    onRelease: () => { busy = false; }, needsSync: () => true,
    synchronize: async () => {
      assert.equal(paymentRef.current, null);
      assert.equal(busy, false);
      syncs += 1;
    },
  };
  await settlePaymentOperation(options);
  await settlePaymentOperation(options);
  assert.equal(syncs, 1);
});

test('POST 409: GET bắt buộc chạy sau khi nhả khóa; Paid không giữ thông báo lỗi', async () => {
  const operation = createPaymentOperation(() => 90000, () => true);
  const paymentRef = { current: operation };
  let message = 'Lỗi cũ';
  await settlePaymentOperation({
    operation, paymentRef, redirected: false, isScopeCurrent: () => true,
    onRelease: () => {}, needsSync: () => true,
    synchronize: async () => {
      assert.equal(paymentRef.current, null);
      message = paymentConflictMessage({ status: 'Paid' }, 0);
    },
  });
  assert.equal(message, null);
});

test('Settling response cũ không nhả khóa mới và không đồng bộ vào phiên mới', async () => {
  const old = createPaymentOperation(() => 90000, () => false);
  const current = createPaymentOperation(() => 90000, () => true);
  const paymentRef = { current };
  await settlePaymentOperation({
    operation: old, paymentRef, redirected: false, isScopeCurrent: () => false,
    onRelease: () => assert.fail('Do not release new operation'), needsSync: () => true,
    synchronize: async () => assert.fail('Do not synchronize new session'),
  });
  assert.equal(paymentRef.current, current);
  old.abort();
  current.abort();
});

test('Đổi booking hoặc phiên đăng nhập chặn redirect từ thao tác cũ', () => {
  let scopeCurrent = true;
  const operation = createPaymentOperation(() => 120000, () => scopeCurrent);
  scopeCurrent = false;
  assert.equal(operation.redirect(() => assert.fail('Stale redirect'), () => {}), false);
  operation.abort();
});

test('Giữ khóa qua điều hướng, không redirect lần hai; phục hồi được yêu cầu đúng một lần', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const operation = createPaymentOperation(() => 120000, () => true);
  let redirects = 0;
  let recovered = 0;
  operation.redirect(() => { redirects += 1; }, () => { recovered += 1; });
  assert.equal(operation.isNavigating(), true);
  operation.redirect(() => { redirects += 1; }, () => { recovered += 1; });
  t.mock.timers.tick(9999);
  assert.equal(redirects, 1);
  assert.equal(recovered, 0);
  assert.equal(await operation.recover(() => { recovered += 1; return true; }), true);
  assert.equal(await operation.recover(() => { recovered += 1; return true; }), false);
  t.mock.timers.tick(10000);
  assert.equal(recovered, 1);
  assert.equal(operation.signal.aborted, true);
});

test('Timeout điều hướng chỉ báo chậm, không tự phục hồi hoặc vô hiệu hóa thao tác', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const operation = createPaymentOperation(() => 120000, () => true);
  let slow = 0;
  operation.redirect(() => {}, () => { slow += 1; });
  t.mock.timers.tick(9999);
  assert.equal(slow, 0);
  t.mock.timers.tick(1);
  assert.equal(slow, 1);
  assert.equal(operation.isCurrent(), true);
  operation.abort();
});

test('Paid thiếu/sai giờ chiếu và status lạ đều xuất hiện ở nhóm dự phòng', () => {
  const items = [
    { id: 1, status: 'Paid', startTime: 'invalid' }, { id: 2, status: 'Paid' },
    { id: 3, status: 'Paid', startTime: null }, { id: 4, status: 'NewStatus' },
    { id: 5, status: 'Paid', startTime: '2026-12-08T01:00:00Z' },
  ];
  const groups = groupTickets(items, Date.parse('2026-12-08T01:00:00Z'));
  assert.deepEqual(groups.find(([key]) => key === 'unknown')[2].map((b) => b.id), [1, 2, 3, 4]);
  assert.equal(groups.find(([key]) => key === 'upcoming')[2].length, 0);
  assert.equal(groups.find(([key]) => key === 'past')[2][0].id, 5);
  assert.equal(groups.flatMap((g) => g[2]).length, items.length);
});

test('Phục hồi trang ngoài phạm vi, trang rỗng, và dữ liệu bị xóa hết', () => {
  assert.equal(ticketPageRecovery({ totalCount: 51, items: [] }, 3), 2);
  assert.equal(ticketPageRecovery({ totalCount: 51, items: [] }, 2), 1);
  assert.equal(ticketPageRecovery({ totalCount: 0, items: [] }, 3), 1);
  assert.equal(ticketPageRecovery({ totalCount: 51, items: [] }, 1), null);
  assert.equal(ticketPageRecovery({ totalCount: 51, items: [{ id: 1 }] }, 2), null);
});

test('401 vô hiệu hóa phiên trước reject: chỉ xác minh Return một lần, trả auth', async () => {
  let sessionCurrent = true;
  let listener;
  let verifyCount = 0;
  const states = [];
  const stop = startPaymentReturnCheck({
    originalSearch: '?test=invalid', isAuthenticated: true,
    isSessionCurrent: () => sessionCurrent,
    subscribeSession: (callback) => { listener = callback; return () => { listener = null; }; },
    onState: (s) => states.push(s),
    verifyReturn: async () => { verifyCount += 1; return { verified: true, success: true, bookingId: 123 }; },
    getBooking: async () => { sessionCurrent = false; listener(); throw { response: { status: 401 } }; },
  });
  await flush();
  assert.equal(states.at(-1).phase, 'auth');
  assert.equal(states.at(-1).booking, null);
  assert.equal(verifyCount, 1);
  stop();
  assert.equal(listener, null);
});

test('Xóa URL sau xác minh lỗi mạng; retry vẫn gửi query nguyên gốc trong bộ nhớ', async () => {
  const requests = [];
  const states = [];
  let cleanCount = 0;
  const cache = {};
  const options = {
    originalSearch: '?test=%2f&duplicate=a+b&duplicate=1', isAuthenticated: true,
    isSessionCurrent: () => true, onState: (s) => states.push(s), verificationCache: cache,
    onVerificationSettled: () => { cleanCount += 1; },
    verifyReturn: async (search) => { requests.push(search); throw new Error('offline'); },
    getBooking: async () => assert.fail('No booking before verification'),
  };
  let stop = startPaymentReturnCheck(options);
  await flush();
  assert.equal(states.at(-1).phase, 'network');
  stop();
  stop = startPaymentReturnCheck(options);
  await flush();
  assert.deepEqual(requests, [options.originalSearch, options.originalSearch]);
  assert.equal(cleanCount, 2);
  stop();
});

test('Thử lại GET sau lỗi mạng dùng kết quả xác minh đã có, không gọi Return lại', async () => {
  let verifies = 0;
  const cache = {};
  const states = [];
  const options = {
    originalSearch: '?test=invalid', isAuthenticated: true, isSessionCurrent: () => true,
    verificationCache: cache, onState: (s) => states.push(s),
    verifyReturn: async () => { verifies += 1; return { verified: true, success: true, bookingId: 123 }; },
    getBooking: async () => { throw new Error('offline'); },
  };
  let stop = startPaymentReturnCheck(options);
  await flush();
  stop();
  stop = startPaymentReturnCheck({ ...options, getBooking: async () => ({ id: 123, status: 'Paid' }) });
  await flush();
  assert.equal(verifies, 1);
  assert.equal(states.at(-1).phase, 'paid');
  stop();
});

test('F5 không còn callback có trạng thái an toàn và không gọi API', async () => {
  const states = [];
  const stop = startPaymentReturnCheck({
    originalSearch: '', isAuthenticated: true, isSessionCurrent: () => true,
    onState: (s) => states.push(s), verifyReturn: async () => assert.fail('No query'),
    getBooking: async () => assert.fail('No query'),
  });
  await flush();
  assert.equal(states.at(-1).phase, 'invalid');
  stop();
});

test('401 đến sau cleanup không thể cập nhật trang hoặc phiên mới', async () => {
  let reject;
  const states = [];
  const stop = startPaymentReturnCheck({
    originalSearch: '?test=invalid', isAuthenticated: true, isSessionCurrent: () => true,
    onState: (s) => states.push(s),
    verifyReturn: async () => ({ verified: true, success: true, bookingId: 123 }),
    getBooking: () => new Promise((_resolve, fail) => { reject = fail; }),
  });
  await flush();
  stop();
  const count = states.length;
  reject({ response: { status: 401 } });
  await flush();
  assert.equal(states.length, count);
});
