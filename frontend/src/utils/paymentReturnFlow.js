import { isValidBookingId } from './paymentHelpers.js';

// Return không xác nhận vé. Chỉ kết quả GET đơn chính chủ với Paid mới xác nhận thành công.
export function startPaymentReturnCheck({
  originalSearch, isAuthenticated, isSessionCurrent, onState, verifyReturn, getBooking,
  subscribeSession = () => () => {}, onVerificationSettled = () => {}, verificationCache = {},
}) {
  const controller = new AbortController();
  let pollTimer;
  let deadlineTimer;
  let stopped = false;
  let disposed = false;
  let booking = null;
  const isCurrent = () => !stopped && !controller.signal.aborted && isSessionCurrent();
  const finish = (phase, detail = booking) => {
    if (!isCurrent()) return;
    stopped = true;
    clearTimeout(pollTimer);
    clearTimeout(deadlineTimer);
    onState({ phase, booking: detail });
  };
  // 401 có thể vô hiệu hóa phiên trước khi Promise bị reject. Chuyển sang auth ngay,
  // không remount rồi gọi lại Return và không giữ dữ liệu của phiên cũ.
  const unsubscribe = subscribeSession(() => {
    if (disposed || isSessionCurrent()) return;
    stopped = true;
    clearTimeout(pollTimer);
    clearTimeout(deadlineTimer);
    controller.abort();
    onState({ phase: 'auth', booking: null });
  });

  const run = async () => {
    if (!isSessionCurrent()) {
      onVerificationSettled();
      onState({ phase: 'auth', booking: null });
      return;
    }
    onState({ phase: 'verifying', booking: null });
    if (!originalSearch || originalSearch === '?') {
      finish('invalid');
      return;
    }
    try {
      let result;
      try {
        result = verificationCache.result ?? await verifyReturn(originalSearch, { signal: controller.signal });
        if (!disposed && !controller.signal.aborted) verificationCache.result = result;
      } finally {
        // Query chỉ còn trong bộ nhớ của trang; cleanup URL không thay thế context xác minh.
        if (!disposed) onVerificationSettled();
      }
      if (!isCurrent()) return;
      if (result?.verified !== true || typeof result.success !== 'boolean' ||
        !isValidBookingId(result.bookingId)) {
        finish('invalid');
        return;
      }
      if (!isAuthenticated) {
        finish('auth');
        return;
      }
      const deadline = Date.now() + 30000;
      deadlineTimer = setTimeout(() => {
        finish('processing-timeout');
        controller.abort();
      }, 30000);
      const poll = async () => {
        if (!isCurrent()) return;
        if (Date.now() >= deadline) {
          finish('processing-timeout');
          return;
        }
        try {
          const detail = await getBooking(result.bookingId, { signal: controller.signal });
          if (!isCurrent()) return;
          if (detail?.id !== result.bookingId) {
            finish('invalid', null);
            return;
          }
          booking = detail;
          if (detail.status === 'Paid') {
            finish('paid');
          } else if (detail.status === 'Expired' || detail.status === 'Cancelled') {
            finish(result.success ? 'unconfirmed' : 'unsuccessful');
          } else if (detail.status !== 'Pending') {
            finish('invalid', null);
          } else if (!result.success) {
            finish('unsuccessful');
          } else {
            onState({ phase: 'processing', booking });
            // Chỉ lên lịch sau khi GET hoàn tất, không có request chồng nhau.
            pollTimer = setTimeout(poll, Math.min(2000, Math.max(0, deadline - Date.now())));
          }
        } catch (error) {
          const status = error?.response?.status;
          if (!disposed && status === 401) {
            stopped = true;
            clearTimeout(pollTimer);
            clearTimeout(deadlineTimer);
            onState({ phase: 'auth', booking: null });
            return;
          }
          if (!isCurrent()) return;
          finish(status === 404 || status === 403 ? 'not-found' : 'network', null);
        }
      };
      await poll();
    } catch (error) {
      if (!isCurrent()) return;
      finish(error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT'
        ? 'verification-timeout' : 'network', null);
    }
  };
  void run();
  return () => {
    disposed = true;
    unsubscribe();
    stopped = true;
    controller.abort();
    clearTimeout(pollTimer);
    clearTimeout(deadlineTimer);
  };
}
