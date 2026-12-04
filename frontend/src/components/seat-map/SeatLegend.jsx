/**
 * Chú giải phân biệt trạng thái ghế và loại ghế bằng cả màu sắc lẫn ký hiệu/viền.
 */
export function SeatLegend() {
  return (
    <section className="mb-seat-legend" aria-label="Chú giải sơ đồ ghế">
      <div className="mb-seat-legend__group">
        <span className="mb-seat-legend__heading">Trạng thái:</span>
        <ul className="mb-seat-legend__list">
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--available" aria-hidden="true">
              1
            </span>
            <span>Còn trống</span>
          </li>
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--selected" aria-hidden="true">
              ✓
            </span>
            <span>Đang chọn</span>
          </li>
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--held" aria-hidden="true">
              ◷
            </span>
            <span>Đang được giữ</span>
          </li>
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--sold" aria-hidden="true">
              ×
            </span>
            <span>Đã bán</span>
          </li>
        </ul>
      </div>

      <div className="mb-seat-legend__group">
        <span className="mb-seat-legend__heading">Loại ghế:</span>
        <ul className="mb-seat-legend__list">
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--available" aria-hidden="true">
              A
            </span>
            <span>Thường</span>
          </li>
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--vip" aria-hidden="true">
              V
            </span>
            <span>VIP</span>
          </li>
          <li className="mb-seat-legend__item">
            <span className="mb-seat-sample mb-seat-sample--couple" aria-hidden="true">
              Đôi
            </span>
            <span>Ghế đôi</span>
          </li>
        </ul>
      </div>
    </section>
  );
}
