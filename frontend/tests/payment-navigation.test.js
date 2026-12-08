import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPaymentOperation, recoverPaymentOperation, settlePaymentOperation,
} from '../src/utils/paymentHelpers.js';

test('10 giây chỉ hiện trạng thái chậm, không nhả khóa hoặc cho POST/cancel mới', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const operation = createPaymentOperation(() => 120000, () => true);
  const paymentRef = { current: operation };
  let phase = 'navigating';
  let slowCalls = 0;
  operation.redirect(() => {}, () => { phase = 'slow'; slowCalls += 1; });
  t.mock.timers.tick(9999);
  assert.equal(phase, 'navigating');
  t.mock.timers.tick(1);
  assert.equal(phase, 'slow');
  t.mock.timers.tick(60000);
  await settlePaymentOperation({
    operation, paymentRef, redirected: true, isScopeCurrent: () => true,
    onRelease: () => assert.fail('Timeout cannot release actions'), needsSync: () => true,
    synchronize: () => assert.fail('No automatic recovery GET'),
  });
  assert.equal(paymentRef.current, operation);
  assert.equal(operation.signal.aborted, false);
  assert.equal(slowCalls, 1);
  operation.abort();
});

test('Phục hồi rõ ràng: giữ khóa qua GET, chặn nhấn lặp và response POST cũ', async () => {
  const operation = createPaymentOperation(() => 120000, () => true);
  operation.redirect(() => {}, () => {});
  const paymentRef = { current: operation };
  const phases = [];
  let resolve;
  let stops = 0;
  let syncs = 0;
  const options = {
    operation, paymentRef,
    stopNavigation: () => { stops += 1; },
    synchronize: (current) => {
      assert.equal(current, operation);
      assert.equal(paymentRef.current, operation);
      syncs += 1;
      return new Promise((done) => { resolve = done; });
    },
    onState: (phase) => phases.push(phase),
  };
  const recovery = recoverPaymentOperation(options);
  assert.equal(await recoverPaymentOperation(options), false);
  assert.equal(stops, 1);
  assert.equal(syncs, 1);
  assert.equal(operation.signal.aborted, true);
  assert.deepEqual(phases, ['recovering']);
  assert.equal(operation.isCurrent(), false);
  // Kể cả finally của POST cũ cũng không được nhả khóa của GET phục hồi.
  await settlePaymentOperation({
    operation, paymentRef, redirected: false, isScopeCurrent: () => true,
    onRelease: () => assert.fail('Still recovering'), needsSync: () => true,
    synchronize: () => assert.fail('Only one recovery GET'),
  });
  assert.equal(paymentRef.current, operation);
  resolve(true);
  assert.equal(await recovery, true);
  assert.equal(paymentRef.current, null);
  assert.deepEqual(phases, ['recovering', 'idle']);
  assert.equal(await recoverPaymentOperation(options), false);
});

for (const outcome of ['false', 'throw']) {
  test(`GET phục hồi ${outcome}: giữ khóa, báo lỗi và cho thử lại an toàn`, async () => {
    const operation = createPaymentOperation(() => 120000, () => true);
    operation.redirect(() => {}, () => {});
    const paymentRef = { current: operation };
    const phases = [];
    const options = {
      operation, paymentRef, stopNavigation: () => {}, onState: (phase) => phases.push(phase),
      synchronize: async () => {
        if (outcome === 'throw') throw new Error('Offline');
        return false;
      },
    };
    assert.equal(await recoverPaymentOperation(options), false);
    assert.equal(paymentRef.current, operation);
    assert.deepEqual(phases, ['recovering', 'error']);
    assert.equal(await recoverPaymentOperation({ ...options, synchronize: async () => true }), true);
    assert.equal(paymentRef.current, null);
    assert.deepEqual(phases, ['recovering', 'error', 'recovering', 'idle']);
  });
}

test('window.stop không khả dụng/thất bại vẫn phải đồng bộ, không coi là đã hủy giao dịch', async () => {
  const operation = createPaymentOperation(() => 120000, () => true);
  operation.redirect(() => {}, () => {});
  const paymentRef = { current: operation };
  let syncs = 0;
  assert.equal(await recoverPaymentOperation({
    operation, paymentRef, stopNavigation: () => { throw new Error('Unsupported'); }, onState: () => {},
    synchronize: async () => { syncs += 1; return true; },
  }), true);
  assert.equal(syncs, 1);
  assert.equal(paymentRef.current, null);
});

test('recover bỏ qua scope cũ trước khi gọi callback hoặc window.stop', async () => {
  let current = true;
  const operation = createPaymentOperation(() => 120000, () => current);
  operation.redirect(() => {}, () => {});
  current = false;
  assert.equal(await operation.recover(() => assert.fail('Stale callback')), false);
  assert.equal(await recoverPaymentOperation({
    operation, paymentRef: { current: operation },
    stopNavigation: () => assert.fail('Stale window.stop'), synchronize: () => assert.fail('Stale GET'),
    onState: () => assert.fail('Stale state'),
  }), false);
  operation.abort();
});

test('Phục hồi thao tác đã bị thay thế không được dừng điều hướng hoặc nhả khóa mới', async () => {
  const previous = createPaymentOperation(() => 120000, () => true);
  previous.redirect(() => {}, () => {});
  const current = createPaymentOperation(() => 120000, () => true);
  const paymentRef = { current };
  assert.equal(await recoverPaymentOperation({
    operation: previous, paymentRef,
    stopNavigation: () => assert.fail('Do not stop new navigation'),
    synchronize: () => assert.fail('Do not synchronize stale operation'),
    onState: () => assert.fail('Do not release current lock'),
  }), false);
  assert.equal(paymentRef.current, current);
  previous.abort();
  current.abort();
});

test('Đổi scope khi GET phục hồi đang chờ không mở khóa hoặc cập nhật phiên mới', async () => {
  let current = true;
  let resolve;
  const operation = createPaymentOperation(() => 120000, () => current);
  operation.redirect(() => {}, () => {});
  const paymentRef = { current: operation };
  const phases = [];
  const recovery = recoverPaymentOperation({
    operation, paymentRef, stopNavigation: () => {}, onState: (phase) => phases.push(phase),
    synchronize: () => new Promise((done) => { resolve = done; }),
  });
  current = false;
  resolve(true);
  assert.equal(await recovery, false);
  assert.equal(paymentRef.current, operation);
  assert.deepEqual(phases, ['recovering']);
  operation.abort();
});

test('Chỉ bfcache phục hồi hợp lệ mới được phục hồi POST trước khi redirect', async () => {
  const operation = createPaymentOperation(() => 120000, () => true);
  const paymentRef = { current: operation };
  let syncs = 0;
  const options = { operation, paymentRef, stopNavigation: () => {}, onState: () => {},
    synchronize: async () => { syncs += 1; return true; } };
  assert.equal(await recoverPaymentOperation(options), false);
  assert.equal(syncs, 0);
  assert.equal(await recoverPaymentOperation({ ...options, restored: true }), true);
  assert.equal(syncs, 1);
  assert.equal(paymentRef.current, null);
});

test('Dọn timer khi unmount hoặc bắt đầu phục hồi; timer không thay thế trạng thái GET', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let slow = 0;
  const disposed = createPaymentOperation(() => 120000, () => true);
  disposed.redirect(() => {}, () => { slow += 1; });
  disposed.abort();
  t.mock.timers.tick(10000);
  assert.equal(slow, 0);
  const operation = createPaymentOperation(() => 120000, () => true);
  operation.redirect(() => {}, () => { slow += 1; });
  const paymentRef = { current: operation };
  let resolve;
  const recovery = recoverPaymentOperation({
    operation, paymentRef, stopNavigation: () => {}, onState: () => {},
    synchronize: () => new Promise((done) => { resolve = done; }),
  });
  t.mock.timers.tick(10000);
  assert.equal(slow, 0);
  assert.equal(paymentRef.current, operation);
  resolve(true);
  await recovery;
});

test('Expiry sau khi redirect không tự mở khóa và vẫn cho phục hồi GET hết hạn', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let remaining = 120000;
  const operation = createPaymentOperation(() => remaining, () => true);
  operation.redirect(() => {}, () => {});
  const paymentRef = { current: operation };
  remaining = 0;
  t.mock.timers.tick(10000);
  assert.equal(operation.isCurrent(), false);
  assert.equal(paymentRef.current, operation);
  assert.equal(await recoverPaymentOperation({ operation, paymentRef, stopNavigation: () => {},
    synchronize: async () => true, onState: () => {} }), true);
  assert.equal(paymentRef.current, null);
});
