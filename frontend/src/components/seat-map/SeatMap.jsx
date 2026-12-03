import { Empty } from 'antd';
import { SeatLegend } from './SeatLegend';
import { SeatRow } from './SeatRow';

/**
 * Sơ đồ ghế phòng chiếu gồm hướng màn hình phía trên, vùng cuộn ngang nội bộ
 * cho các phòng lớn trên màn hình nhỏ và chú giải phân biệt không chỉ bằng màu.
 */
export function SeatMap({
  rows,
  selectedSeatIds,
  submitting = false,
  onToggleSeat,
}) {
  const selectedSeatIdSet = new Set(selectedSeatIds);

  if (!Array.isArray(rows) || rows.length === 0) {
    return (
      <div className="mb-seat-map-card mb-surface">
        <Empty
          description="Suất chiếu này chưa có danh sách ghế."
          image={Empty.PRESENTED_IMAGE_SIMPLE}
        />
      </div>
    );
  }

  return (
    <section
      className="mb-seat-map-card mb-surface"
      aria-labelledby="seat-map-heading"
    >
      <div className="mb-seat-map__top">
        <h2 id="seat-map-heading" className="mb-seat-map__title">
          Chọn ghế của bạn
        </h2>
        <p className="mb-seat-map__hint">
          Tối đa 8 ghế cho mỗi đơn. Chọn ghế trên sơ đồ bên dưới để xem tổng tiền.
        </p>
      </div>

      <div className="mb-screen-indicator" aria-hidden="true">
        <div className="mb-screen-indicator__arc" />
        <span className="mb-screen-indicator__label">MÀN HÌNH CHIẾU</span>
      </div>

      <div
        className="mb-seat-map__scroll"
        role="region"
        aria-label="Sơ đồ ghế phòng chiếu"
      >
        <div className="mb-seat-map__grid">
          {rows.map((group) => (
            <SeatRow
              key={group.row}
              row={group.row}
              seats={group.seats}
              selectedSeatIdSet={selectedSeatIdSet}
              disabled={submitting}
              onToggleSeat={onToggleSeat}
            />
          ))}
        </div>
      </div>

      <SeatLegend />
    </section>
  );
}
