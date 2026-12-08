export function isValidBookingId(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

export const PAYMENT_TIME_NOTICE = 'Chỉ có thể thanh toán khi đơn còn hơn 60 giây giữ ghế. Vui lòng chọn lại ghế sau khi đơn hết hạn.';

export function canPayBooking(status, remainingMs) {
  return status === 'Pending' && Number.isFinite(remainingMs) && remainingMs > 60000;
}

export function paymentConflictMessage(booking, remainingMs) {
  if (booking.status === 'Paid') return null;
  if (booking.status === 'Expired') return 'Đơn đã hết hạn. Vui lòng chọn lại ghế.';
  if (booking.status === 'Cancelled') return 'Đơn đã được hủy, không thể thanh toán.';
  return canPayBooking(booking.status, remainingMs)
    ? 'Máy chủ chưa cho phép thanh toán đơn này. Vui lòng kiểm tra và thử lại.'
    : PAYMENT_TIME_NOTICE;
}

// Dùng khoảng thời gian trôi qua từ lúc nhận DTO, không phụ thuộc độ lệch đồng hồ máy khách.
export function createBookingClock(booking, now = () => performance.now()) {
  const receivedAt = now();
  const duration = Date.parse(booking?.expiresAt) - Date.parse(booking?.serverTime);
  return () => duration - (now() - receivedAt);
}

// Timeout chỉ thông báo chậm. Khóa chỉ được phục hồi theo yêu cầu hoặc pageshow từ bfcache.
export function createPaymentOperation(remainingMs, isScopeCurrent) {
  const controller = new AbortController();
  let navigationTimer;
  let navigating = false;
  let disposed = false;
  let recovering = false;
  let recovered = false;
  const operation = {
    signal: controller.signal,
    isNavigating: () => navigating,
    isScopeCurrent: () => !disposed && isScopeCurrent(),
    isCurrent: () => !controller.signal.aborted && operation.isScopeCurrent() && remainingMs() > 0,
    abort: () => { disposed = true; clearTimeout(navigationTimer); controller.abort(); },
    redirect: (action, onSlowNavigation) => {
      if (navigating || !operation.isCurrent()) return false;
      action();
      navigating = true;
      navigationTimer = setTimeout(() => {
        if (operation.isScopeCurrent() && !recovering && !recovered) onSlowNavigation();
      }, 10000);
      return true;
    },
    recover: async (onRecover, { restored = false } = {}) => {
      if ((!navigating && !restored) || recovering || recovered || !operation.isScopeCurrent()) return false;
      recovering = true;
      navigating = true;
      clearTimeout(navigationTimer);
      // Vô hiệu hóa response cũ nhưng giữ khóa trong suốt GET phục hồi, kể cả khi GET lỗi.
      controller.abort();
      try {
        const success = await onRecover();
        recovered = success === true && operation.isScopeCurrent();
        return recovered;
      } finally {
        recovering = false;
      }
    },
  };
  return operation;
}

export function recoverPaymentOperation({
  operation, paymentRef, stopNavigation, synchronize, onState, restored = false,
}) {
  if (!operation || paymentRef.current !== operation) return Promise.resolve(false);
  return operation.recover(async () => {
    onState('recovering');
    try {
      // window.stop chỉ là best effort, không chứng minh điều hướng/server đã dừng hoàn toàn.
      try { stopNavigation(); } catch { /* Vẫn phải GET trạng thái chính chủ. */ }
      const success = await synchronize(operation);
      if (paymentRef.current !== operation || !operation.isScopeCurrent()) return false;
      if (success !== true) {
        onState('error');
        return false;
      }
      paymentRef.current = null;
      onState('idle');
      return true;
    } catch {
      if (paymentRef.current === operation && operation.isScopeCurrent()) onState('error');
      return false;
    }
  }, { restored });
}

export async function settlePaymentOperation({
  operation, paymentRef, redirected, isScopeCurrent, onRelease, needsSync, synchronize,
}) {
  if (redirected || operation.isNavigating() || paymentRef.current !== operation) return;
  operation.abort();
  // Giải phóng khóa trước GET bắt buộc; nếu giữ khóa thì đồng bộ sẽ bị hoãn mãi.
  paymentRef.current = null;
  if (!isScopeCurrent()) return;
  onRelease();
  if (needsSync()) await synchronize();
}

export function validatePaymentUrl(value) {
  if (typeof value !== 'string' || !value || value !== value.trim()) {
    throw new Error('Đường dẫn thanh toán không hợp lệ. Vui lòng thử lại sau.');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Đường dẫn thanh toán không hợp lệ. Vui lòng thử lại sau.');
  }
  if (
    url.protocol !== 'https:' || url.hostname !== 'sandbox.vnpayment.vn' ||
    url.username || url.password || url.port || url.hash
  ) {
    throw new Error('Đường dẫn thanh toán không hợp lệ. Vui lòng thử lại sau.');
  }
  return value;
}
