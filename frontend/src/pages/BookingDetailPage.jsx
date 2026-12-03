import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Result, Skeleton } from 'antd';
import { Link, useParams } from 'react-router-dom';
import { getBookingDetail } from '../api/bookingApi';
import { formatVietnamDateTime } from '../utils/dateTime';
import { extractApiErrorMessage } from '../utils/errorHelpers';
import { isRequestCanceled } from '../utils/movieHelpers';
import { formatSeatCode, formatSeatPriceVnd } from '../utils/seatHelpers';
import './BookingDetailPage.css';

const BOOKING_STATUS_META = new Map([
  ['Pending', { label: 'Chờ thanh toán', className: 'pending' }],
  ['Paid', { label: 'Đã thanh toán', className: 'paid' }],
  ['Cancelled', { label: 'Đã hủy', className: 'cancelled' }],
  ['Expired', { label: 'Đã hết hạn', className: 'expired' }],
]);

function BackArrowIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

function BookingDetailContent({ bookingId }) {
  const [reloadSeq, setReloadSeq] = useState(0);
  const [state, setState] = useState({
    loading: true,
    booking: null,
    errorStatus: null,
    errorMessage: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    let isActive = true;

    getBookingDetail(bookingId, { signal: controller.signal })
      .then((data) => {
        if (!isActive || controller.signal.aborted) {
          return;
        }
        // Giữ nguyên dữ liệu BookingDetailDto (bao gồm serverTime) cho tính năng đếm ngược ngày sau
        setState({
          loading: false,
          booking: data,
          errorStatus: null,
          errorMessage: null,
        });
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !isActive) {
          return;
        }

        const status = error?.response?.status ?? null;
        setState({
          loading: false,
          booking: null,
          errorStatus: status,
          errorMessage: extractApiErrorMessage(
            error,
            'Không thể tải chi tiết đơn đặt vé. Vui lòng thử lại.'
          ),
        });
      });

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [bookingId, reloadSeq]);

  const handleRetry = useCallback(() => {
    setState((prev) => ({
      ...prev,
      loading: true,
      errorStatus: null,
      errorMessage: null,
    }));
    setReloadSeq((prev) => prev + 1);
  }, []);

  if (state.loading) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-detail-nav">
          <Link to="/" className="mb-back-link">
            <BackArrowIcon />
            <span>Về trang chủ</span>
          </Link>
        </div>

        <section className="mb-surface mb-booking-card" aria-busy="true">
          <Skeleton active paragraph={{ rows: 7 }} />
        </section>
      </div>
    );
  }

  if (state.errorStatus === 404) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-state-box mb-surface">
          <Result
            status="404"
            title="Không tìm thấy đơn đặt vé"
            subTitle="Đơn đặt vé không tồn tại hoặc không thuộc tài khoản của bạn."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về trang chủ
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (state.errorStatus === 403) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-state-box mb-surface">
          <Result
            status="403"
            title="Không có quyền truy cập"
            subTitle="Bạn không có quyền xem thông tin đơn đặt vé này."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về trang chủ
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (state.errorMessage || !state.booking) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-detail-nav">
          <Link to="/" className="mb-back-link">
            <BackArrowIcon />
            <span>Về trang chủ</span>
          </Link>
        </div>

        <div className="mb-state-box mb-surface" role="alert">
          <Alert
            type="error"
            showIcon
            title="Không thể tải chi tiết đơn đặt vé"
            description={state.errorMessage || 'Đã xảy ra lỗi ngoài ý muốn.'}
            action={
              <Button type="primary" onClick={handleRetry}>
                Thử lại
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const { booking } = state;
  const statusMeta = BOOKING_STATUS_META.get(booking.status) ?? {
    label: booking.status || 'Không xác định',
    className: 'cancelled',
  };
  const seats = Array.isArray(booking.seats) ? booking.seats : [];

  return (
    <div className="mb-booking-detail">
      <div className="mb-detail-nav">
        <Link to="/" className="mb-back-link">
          <BackArrowIcon />
          <span>Về danh sách phim</span>
        </Link>
      </div>

      <section
        className="mb-surface mb-booking-card"
        aria-labelledby="booking-detail-code"
      >
        <div className="mb-booking-card__top">
          <div>
            <span className="mb-booking-card__code-label">Mã đặt vé</span>
            <h1 id="booking-detail-code" className="mb-booking-card__code">
              {booking.bookingCode}
            </h1>
          </div>

          <span
            className={`mb-booking-status mb-booking-status--${statusMeta.className}`}
          >
            {statusMeta.label}
          </span>
        </div>

        {booking.status === 'Pending' && (
          <Alert
            type="info"
            showIcon
            title="Đơn hàng đang chờ thanh toán"
            description={`Ghế của bạn đang được giữ đến ${formatVietnamDateTime(booking.expiresAt)}. Tính năng thanh toán và đồng hồ đếm ngược sẽ được bổ sung ở giai đoạn tiếp theo.`}
          />
        )}

        <dl className="mb-booking-info-grid">
          <div className="mb-booking-info-item">
            <dt>Phim</dt>
            <dd>{booking.movieTitle}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Rạp chiếu</dt>
            <dd>{booking.cinemaName}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Phòng chiếu</dt>
            <dd>Phòng {booking.roomName}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Ngày giờ chiếu</dt>
            <dd>{formatVietnamDateTime(booking.startTime)}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Thời điểm hết hạn giữ ghế</dt>
            <dd>{formatVietnamDateTime(booking.expiresAt)}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Trạng thái đơn</dt>
            <dd>{statusMeta.label}</dd>
          </div>
        </dl>

        <div className="mb-booking-seats">
          <h2 className="mb-booking-seats__title">
            Danh sách ghế ({seats.length} ghế)
          </h2>

          <ul className="mb-booking-seats__list">
            {seats.map((seat) => (
              <li key={seat.seatId} className="mb-booking-seats__item">
                <span className="mb-booking-seats__label">
                  Ghế {formatSeatCode(seat)}
                </span>
                <span className="mb-booking-seats__price">
                  {formatSeatPriceVnd(seat.price)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mb-booking-total">
          <span className="mb-booking-total__label">Tổng tiền thanh toán</span>
          <strong className="mb-booking-total__value">
            {formatSeatPriceVnd(booking.totalAmount)}
          </strong>
        </div>

        <div className="mb-booking-actions">
          <Link to="/" className="mb-btn mb-btn--secondary">
            Khám phá phim khác
          </Link>
        </div>
      </section>
    </div>
  );
}

/**
 * Trang chi tiết đơn đặt vé (/bookings/:id) — yêu cầu đăng nhập qua ProtectedRoute.
 * Hoạt động độc lập khi F5 hoặc truy cập trực tiếp bằng URL.
 */
export function BookingDetailPage() {
  const { id } = useParams();
  const isValidId = typeof id === 'string' && /^\d+$/.test(id) && Number(id) > 0;

  if (!isValidId) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-state-box mb-surface">
          <Result
            status="404"
            title="Mã đơn đặt vé không hợp lệ"
            subTitle="Đường dẫn đơn đặt vé không đúng định dạng hoặc không tồn tại."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về trang chủ
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  return <BookingDetailContent key={id} bookingId={Number(id)} />;
}
