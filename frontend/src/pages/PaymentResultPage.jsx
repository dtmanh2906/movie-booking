import { useEffect, useState } from 'react';
import { Button, Result, Spin } from 'antd';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { getBookingDetail } from '../api/bookingApi';
import { verifyPaymentReturn } from '../api/paymentApi';
import { useAuth } from '../contexts/AuthContext';
import { useCountdown } from '../hooks/useCountdown';
import { getCurrentAuthSessionGen, subscribeAuthSession } from '../utils/authStorage';
import { canPayBooking, isValidBookingId, PAYMENT_TIME_NOTICE } from '../utils/paymentHelpers';
import { startPaymentReturnCheck } from '../utils/paymentReturnFlow';
import './CustomerPages.css';

const PROCESSING_MESSAGE = 'Đang xử lý thanh toán. Vui lòng kiểm tra lại trong Vé của tôi sau ít phút.';

function PaymentResultContent({ entry, currentSessionGen, navigate }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ phase: 'verifying', booking: null });

  useEffect(() => {
    let stop;
    // StrictMode dọn lượt setup đầu trước khi timer bắt đầu I/O.
    const timer = window.setTimeout(() => {
      stop = startPaymentReturnCheck({
        originalSearch: entry.originalSearch,
        isAuthenticated: entry.isAuthenticated,
        isSessionCurrent: () => getCurrentAuthSessionGen() === entry.sessionGen,
        subscribeSession: subscribeAuthSession,
        onState: setState,
        verifyReturn: verifyPaymentReturn,
        getBooking: getBookingDetail,
        verificationCache: entry.verificationCache,
        onVerificationSettled: () => {
          if (entry.originalSearch) {
            navigate({ pathname: entry.pathname, search: '', hash: '' }, { replace: true, state: null });
          }
        },
      });
    }, 0);
    return () => { window.clearTimeout(timer); stop?.(); };
  }, [entry, navigate, attempt]);

  // Không cho dữ liệu đơn của phiên cũ xuất hiện trong phiên đăng nhập mới.
  const { phase, booking } = currentSessionGen === entry.sessionGen
    ? state : { phase: 'auth', booking: null };
  const countdown = useCountdown({
    expiresAt: booking?.expiresAt,
    serverTime: booking?.serverTime,
    enabled: phase === 'unsuccessful' && booking?.status === 'Pending',
    scopeKey: booking?.id,
    onExpire: () => setAttempt((value) => value + 1),
  });
  const canRetryPayment = phase === 'unsuccessful' && booking?.status === 'Pending' &&
    countdown.isValid && canPayBooking(booking.status, countdown.remainingSeconds * 1000);
  const canReselect = isValidBookingId(booking?.showtimeId) &&
    ['Expired', 'Cancelled'].includes(booking?.status) &&
    Date.parse(booking.startTime) > Date.parse(booking.serverTime);
  const messages = {
    verifying: ['Đang xác minh thanh toán', 'Vui lòng chờ trong giây lát.'],
    invalid: ['Dữ liệu thanh toán không hợp lệ', 'Không thể xác minh thông tin thanh toán. Hãy kiểm tra đơn trong Vé của tôi.'],
    processing: ['Đang xử lý thanh toán', 'Đang chờ máy chủ xác nhận vé.'],
    'processing-timeout': ['Đang xử lý thanh toán', PROCESSING_MESSAGE],
    paid: ['Thanh toán thành công', `Vé đã được xác nhận. Mã đặt vé: ${booking?.bookingCode || ''}`],
    unsuccessful: ['Thanh toán chưa thành công', booking?.status === 'Pending'
      ? 'Máy chủ chưa xác nhận thanh toán. Bạn có thể mở đơn để kiểm tra và thanh toán lại khi còn thời gian giữ ghế.'
      : 'Đơn đã hủy hoặc hết hạn. Vui lòng chọn lại ghế nếu suất chiếu còn mở.'],
    unconfirmed: ['Chưa thể xác nhận vé', 'Đơn đã hủy hoặc hết hạn nên chưa thể xác nhận vé. Vui lòng kiểm tra giao dịch và liên hệ rạp để đối soát nếu tài khoản đã bị trừ tiền.'],
    network: ['Không thể kiểm tra thanh toán', 'Hãy kiểm tra kết nối và thử lại. Bạn cũng có thể xem trạng thái trong Vé của tôi.'],
    'verification-timeout': ['Xác minh thanh toán quá thời gian chờ', 'Chưa nhận được kết quả xác minh. Vui lòng thử lại hoặc kiểm tra Vé của tôi.'],
    auth: ['Đăng nhập để kiểm tra vé', 'Phiên đăng nhập chưa có hoặc đã hết hạn. Đăng nhập rồi mở Vé của tôi để kiểm tra trạng thái.'],
    'not-found': ['Không tìm thấy đơn đặt vé', 'Đơn không tồn tại hoặc không thuộc tài khoản của bạn.'],
  };
  const [title, description] = messages[phase];
  const busy = phase === 'verifying' || phase === 'processing';
  const isError = ['invalid', 'network', 'verification-timeout', 'not-found'].includes(phase);
  const resultStatus = phase === 'paid' ? 'success' : isError ? 'error'
    : ['unsuccessful', 'unconfirmed', 'processing-timeout'].includes(phase) ? 'warning' : 'info';

  return (
    <section className="mb-customer-page mb-surface mb-payment-result" aria-labelledby="payment-result-title">
      <div role={isError ? 'alert' : 'status'} aria-live={isError ? 'assertive' : 'polite'} aria-atomic="true">
        <Result status={resultStatus}
          icon={busy ? <Spin size="large" aria-label="Đang kiểm tra" /> : undefined}
          title={<h1 id="payment-result-title">{title}</h1>} subTitle={description} />
      </div>
      {phase === 'unsuccessful' && booking?.status === 'Pending' && countdown.isValid &&
        countdown.remainingSeconds <= 60 && <p role="status">{PAYMENT_TIME_NOTICE}</p>}
      <div className="mb-customer-actions">
        {['network', 'verification-timeout'].includes(phase) && (
          <Button type="primary" onClick={() => setAttempt((value) => value + 1)}>Thử lại</Button>
        )}
        {phase === 'auth' ? (
          <Link className="mb-btn mb-btn--primary" to="/login?redirect=%2Fmy-tickets">Đăng nhập</Link>
        ) : <Link className="mb-btn mb-btn--secondary" to="/my-tickets">Vé của tôi</Link>}
        {canRetryPayment && (
          <Link className="mb-btn mb-btn--primary" to={`/bookings/${booking.id}`}>Thanh toán lại</Link>
        )}
        {booking && !canRetryPayment && (
          <Link className="mb-btn mb-btn--secondary" to={`/bookings/${booking.id}`}>Xem đơn đặt vé</Link>
        )}
        {canReselect && (
          <Link className="mb-btn mb-btn--secondary" to={`/showtimes/${booking.showtimeId}/seats`}>Chọn lại ghế</Link>
        )}
        <Link className="mb-btn mb-btn--secondary" to="/">Về trang chủ</Link>
      </div>
    </section>
  );
}

export function PaymentResultPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated, sessionGen } = useAuth();
  // Context chỉ sống trong lần mở trang. Router replace xóa URL mà không làm mất dữ liệu thử lại.
  const [entry] = useState(() => ({
    originalSearch: location.search, pathname: location.pathname,
    isAuthenticated, sessionGen, verificationCache: {},
  }));
  return <PaymentResultContent entry={entry} currentSessionGen={sessionGen} navigate={navigate} />;
}
