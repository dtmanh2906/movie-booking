import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidBookingId, validatePaymentUrl } from '../src/utils/paymentHelpers.js';
import { startPaymentReturnCheck } from '../src/utils/paymentReturnFlow.js';
import { sanitizeRedirectPath } from '../src/utils/redirect.js';

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const pending = { id: 123, status: 'Pending', bookingCode: 'TEST-BOOKING' };

test('Redirect đăng nhập không chứa query thanh toán, kể cả route viết hoa/mã hóa', () => {
  for (const path of ['/payment/result', '/PAYMENT/RESULT/', '/%70ayment/result']) {
    assert.equal(sanitizeRedirectPath(`${path}?vnp_Test=invalid`), '/my-tickets');
  }
  assert.equal(sanitizeRedirectPath('/bookings/123'), '/bookings/123');
});

function setup(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const states = [];
  const requests = [];
  const options = {
    originalSearch: '?a=%2f&b=a+b&a=duplicate',
    isAuthenticated: true,
    isSessionCurrent: () => true,
    onState: (value) => states.push(value),
    verifyReturn: async (search) => {
      requests.push(search);
      return { verified: true, success: true, bookingId: 123 };
    },
    getBooking: async (id) => { requests.push(id); return pending; },
    ...overrides,
  };
  const stop = startPaymentReturnCheck(options);
  t.after(stop);
  return { states, requests, stop, options, phase: () => states.at(-1)?.phase };
}

test('Chỉ chấp nhận HTTPS tại đúng gateway sandbox', () => {
  const valid = 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?test=1';
  assert.equal(validatePaymentUrl(valid), valid);
  for (const value of [null, '', 'javascript:alert(1)', '//sandbox.vnpayment.vn',
    'http://sandbox.vnpayment.vn', 'https://sandbox.vnpayment.vn.evil.test',
    'https://sandbox.vnpayment.vn@evil.test', 'https://user@sandbox.vnpayment.vn',
    'https://sandbox.vnpayment.vn:444', 'https://sandbox.vnpayment.vn/#fragment', ` ${valid}`]) {
    assert.throws(() => validatePaymentUrl(value));
  }
});

test('Mã đơn phải là số nguyên dương thuộc phạm vi backend', () => {
  assert.equal(isValidBookingId(123), true);
  for (const id of [null, '123', 0, -1, 1.5, NaN, Infinity, 2147483648]) {
    assert.equal(isValidBookingId(id), false);
  }
});

test('Query giữ nguyên; Return thành công vẫn chờ Paid từ API đơn', async (t) => {
  let count = 0;
  const check = setup(t, { getBooking: async () => ({ ...pending, status: ++count === 1 ? 'Pending' : 'Paid' }) });
  await flush();
  assert.equal(check.requests[0], '?a=%2f&b=a+b&a=duplicate');
  assert.equal(check.phase(), 'processing');
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(count, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(check.phase(), 'paid');
  assert.equal(check.states.at(-1).booking.bookingCode, 'TEST-BOOKING');
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(count, 2);
});

test('Sai chữ ký không yêu cầu đơn và không thể hiện thành công', async (t) => {
  const check = setup(t, { verifyReturn: async () => ({ verified: false, success: true, bookingId: 123 }) });
  await flush();
  assert.equal(check.phase(), 'invalid');
  assert.deepEqual(check.requests, []);
});

test('Không dùng bookingId lỗi để gọi API', async (t) => {
  const check = setup(t, { verifyReturn: async () => ({ verified: true, success: true, bookingId: '123' }) });
  await flush();
  assert.equal(check.phase(), 'invalid');
  assert.deepEqual(check.requests, []);
});

test('Thiếu đăng nhập chỉ xác minh Return, không yêu cầu đơn', async (t) => {
  const check = setup(t, { isAuthenticated: false });
  await flush();
  assert.equal(check.phase(), 'auth');
  assert.equal(check.requests.length, 1);
});

test('Return thất bại nhưng API xác nhận Paid vẫn là vé thành công', async (t) => {
  const check = setup(t, {
    verifyReturn: async () => ({ verified: true, success: false, bookingId: 123 }),
    getBooking: async () => ({ ...pending, status: 'Paid' }),
  });
  await flush();
  assert.equal(check.phase(), 'paid');
});

test('Return thất bại chỉ hiển thị thất bại sau khi đọc trạng thái Pending', async (t) => {
  const check = setup(t, { verifyReturn: async () => ({ verified: true, success: false, bookingId: 123 }) });
  await flush();
  assert.equal(check.phase(), 'unsuccessful');
  assert.equal(check.states.at(-1).booking.status, 'Pending');
  assert.deepEqual(check.requests, [123]);
});

for (const status of ['Expired', 'Cancelled']) {
  test(`Dừng polling khi đơn ${status}, không xác nhận vé dù gateway thành công`, async (t) => {
    let count = 0;
    const check = setup(t, { getBooking: async () => { count += 1; return { ...pending, status }; } });
    await flush();
    t.mock.timers.tick(30000);
    await flush();
    assert.equal(check.phase(), 'unconfirmed');
    assert.equal(count, 1);
  });
}

test('Hết 30 giây vẫn là đang xử lý, không phải thanh toán thất bại', async (t) => {
  const check = setup(t);
  await flush();
  for (let i = 0; i < 15; i += 1) { t.mock.timers.tick(2000); await flush(); }
  assert.equal(check.phase(), 'processing-timeout');
  assert.equal(check.requests.length, 16); // 1 Return + GET ngay lập tức và 14 lần tiếp theo.
});

test('GET chậm không bị chồng request; deadline hủy request đang chạy', async (t) => {
  let count = 0;
  let signal;
  let resolve;
  const check = setup(t, { getBooking: (_id, options) => {
    count += 1;
    signal = options.signal;
    return new Promise((done) => { resolve = done; });
  } });
  await flush();
  t.mock.timers.tick(29000);
  await flush();
  assert.equal(count, 1);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(check.phase(), 'processing-timeout');
  assert.equal(signal.aborted, true);
  resolve({ ...pending, status: 'Paid' });
  await flush();
  assert.equal(check.phase(), 'processing-timeout');
});

test('Cleanup chặn response cũ sau unmount và chu kỳ setup/cleanup mới', async (t) => {
  let resolve;
  const check = setup(t, { getBooking: () => new Promise((done) => { resolve = done; }) });
  await flush();
  check.stop();
  resolve({ ...pending, status: 'Paid' });
  await flush();
  assert.equal(check.phase(), 'verifying');
  const freshStates = [];
  const stop = startPaymentReturnCheck({ ...check.options, onState: (s) => freshStates.push(s),
    getBooking: async () => ({ ...pending, status: 'Paid' }) });
  t.after(stop);
  await flush();
  assert.equal(freshStates.at(-1).phase, 'paid');
});

test('Đổi phiên chặn dữ liệu đơn cũ', async (t) => {
  let current = true;
  let resolve;
  const check = setup(t, { isSessionCurrent: () => current,
    getBooking: () => new Promise((done) => { resolve = done; }) });
  await flush();
  current = false;
  resolve({ ...pending, status: 'Paid' });
  await flush();
  assert.equal(check.phase(), 'verifying');
});

for (const [status, phase] of [[401, 'auth'], [403, 'not-found'], [404, 'not-found'], [500, 'network']]) {
  test(`GET ${status} chuyển sang ${phase}, không giữ thông tin đơn`, async (t) => {
    const check = setup(t, { getBooking: async () => { throw { response: { status } }; } });
    await flush();
    assert.equal(check.phase(), phase);
    assert.equal(check.states.at(-1).booking, null);
  });
}

test('Timeout xác minh khác timeout chờ IPN', async (t) => {
  const check = setup(t, { verifyReturn: async () => { throw { code: 'ECONNABORTED' }; } });
  await flush();
  assert.equal(check.phase(), 'verification-timeout');
});
