import { Button } from 'antd';
import { formatVietnamDateTime } from '../../utils/dateTime';
import {
  formatSeatCode,
  formatSeatPriceVnd,
  getSeatTypeLabel,
  MAX_SEATS_PER_BOOKING,
} from '../../utils/seatHelpers';

/**
 * Panel tóm tắt thông tin suất chiếu, ghế đang chọn, tổng tiền và nút Đặt vé.
 */
export function BookingSummary({
  movieTitle,
  startTime,
  showtimeMeta,
  selectedSeats,
  totalAmount,
  isAuthenticated,
  submitting,
  disableSubmit = false,
  onRemoveSeat,
  onClearAll,
  onSubmitBooking,
}) {
  const hasSelection = selectedSeats.length > 0;

  return (
    <aside
      className="mb-booking-summary mb-surface"
      aria-labelledby="booking-summary-heading"
    >
      <div className="mb-booking-summary__header">
        <h2 id="booking-summary-heading" className="mb-booking-summary__title">
          Thông tin đặt vé
        </h2>
        <span className="mb-booking-summary__count">
          {selectedSeats.length}/{MAX_SEATS_PER_BOOKING} ghế
        </span>
      </div>

      <dl className="mb-booking-summary__meta">
        <div className="mb-booking-summary__meta-row">
          <dt>Phim</dt>
          <dd>{movieTitle || 'Đang cập nhật'}</dd>
        </div>

        <div className="mb-booking-summary__meta-row">
          <dt>Suất chiếu</dt>
          <dd>{formatVietnamDateTime(startTime)}</dd>
        </div>

        {showtimeMeta?.cinemaName && (
          <div className="mb-booking-summary__meta-row">
            <dt>Rạp</dt>
            <dd>{showtimeMeta.cinemaName}</dd>
          </div>
        )}

        {showtimeMeta?.roomNumber && (
          <div className="mb-booking-summary__meta-row">
            <dt>Phòng chiếu</dt>
            <dd>Phòng {showtimeMeta.roomNumber}</dd>
          </div>
        )}
      </dl>

      <div className="mb-booking-summary__seats-section">
        <div className="mb-booking-summary__seats-header">
          <h3 className="mb-booking-summary__seats-title">Ghế đã chọn</h3>
          {hasSelection && (
            <button
              type="button"
              className="mb-booking-summary__clear-btn"
              disabled={submitting}
              onClick={onClearAll}
            >
              Bỏ chọn tất cả
            </button>
          )}
        </div>

        {!hasSelection ? (
          <p className="mb-booking-summary__empty">
            Chưa chọn ghế nào. Vui lòng chọn ít nhất 1 ghế còn trống trên sơ đồ.
          </p>
        ) : (
          <ul className="mb-booking-summary__seat-list">
            {selectedSeats.map((seat) => {
              const code = formatSeatCode(seat);
              return (
                <li key={seat.id} className="mb-booking-summary__seat-item">
                  <div className="mb-booking-summary__seat-info">
                    <span className="mb-booking-summary__seat-code">
                      Ghế {code}
                    </span>
                    <span className="mb-booking-summary__seat-type">
                      {getSeatTypeLabel(seat.type)}
                    </span>
                  </div>

                  <div className="mb-booking-summary__seat-actions">
                    <span className="mb-booking-summary__seat-price">
                      {formatSeatPriceVnd(seat.price)}
                    </span>
                    <button
                      type="button"
                      className="mb-booking-summary__remove-btn"
                      aria-label={`Bỏ chọn ghế ${code}`}
                      disabled={submitting}
                      onClick={() => onRemoveSeat(seat.id)}
                    >
                      ×
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mb-booking-summary__total-box">
        <span className="mb-booking-summary__total-label">Tổng tạm tính</span>
        <strong className="mb-booking-summary__total-value">
          {formatSeatPriceVnd(totalAmount)}
        </strong>
      </div>

      {!isAuthenticated && (
        <p className="mb-booking-summary__auth-hint">
          Bạn chưa đăng nhập. Khi nhấn Đặt vé, hệ thống sẽ chuyển sang trang đăng nhập và đưa bạn trở lại suất chiếu này.
        </p>
      )}

      <div className="mb-booking-summary__cta-wrap">
        <Button
          type="primary"
          size="large"
          loading={submitting}
          disabled={!hasSelection || submitting || disableSubmit}
          onClick={onSubmitBooking}
          className="mb-booking-summary__cta"
        >
          {submitting
            ? 'Đang tạo đơn giữ ghế...'
            : isAuthenticated
              ? 'Đặt vé'
              : 'Đăng nhập để đặt vé'}
        </Button>
      </div>
    </aside>
  );
}
