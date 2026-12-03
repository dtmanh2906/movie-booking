export const MAX_SEATS_PER_BOOKING = 8;

const SEAT_TYPE_LABELS = new Map([
  ['Standard', 'Ghế thường'],
  ['VIP', 'Ghế VIP'],
  ['Couple', 'Ghế đôi'],
]);

const SEAT_STATUS_LABELS = new Map([
  ['Available', 'Còn trống'],
  ['Held', 'Đang được giữ'],
  ['Sold', 'Đã bán'],
]);

/**
 * Định dạng giá tiền bằng Intl.NumberFormat locale vi-VN (không tự tính lại phụ phí).
 */
export function formatSeatPriceVnd(price) {
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    return '0 ₫';
  }
  return new Intl.NumberFormat('vi-VN', {
    style: 'currency',
    currency: 'VND',
    maximumFractionDigits: 0,
  }).format(price);
}

/**
 * Lấy nhãn tiếng Việt cho loại ghế từ backend (Standard, VIP, Couple).
 */
export function getSeatTypeLabel(type) {
  return SEAT_TYPE_LABELS.get(type) ?? 'Ghế thường';
}

/**
 * Lấy nhãn tiếng Việt cho trạng thái ghế.
 */
export function getSeatStatusLabel(status, isSelected = false) {
  if (isSelected && status === 'Available') {
    return 'Đang chọn';
  }
  return SEAT_STATUS_LABELS.get(status) ?? 'Không khả dụng';
}

/**
 * Mã ghế dễ đọc cho người dùng (ví dụ: A1, H4).
 */
export function formatSeatCode(seat) {
  if (!seat) {
    return '';
  }
  const row = seat.row ?? '';
  const number = seat.number ?? '';
  return `${row}${number}`;
}

/**
 * Tạo chuỗi aria-label đầy đủ ngữ cảnh cho mỗi nút ghế.
 * Ví dụ: "Ghế A1, ghế thường, 110.000 đồng, còn trống".
 */
export function buildSeatAriaLabel(seat, isSelected) {
  const code = formatSeatCode(seat);
  const typeLabel = getSeatTypeLabel(seat.type).toLowerCase();
  const priceText =
    typeof seat.price === 'number' && Number.isFinite(seat.price)
      ? `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(seat.price)} đồng`
      : 'chưa rõ giá';
  const statusLabel = getSeatStatusLabel(seat.status, isSelected).toLowerCase();

  return `Ghế ${code}, ${typeLabel}, ${priceText}, ${statusLabel}`;
}

/**
 * Nhóm danh sách ghế bất kỳ từ API theo hàng (row) và sắp xếp theo số ghế (number) tăng dần.
 * Không hardcode số hàng hay số ghế để thích ứng với mọi phòng chiếu.
 */
export function groupSeatsByRow(seats = []) {
  if (!Array.isArray(seats) || seats.length === 0) {
    return [];
  }

  const rowMap = new Map();

  seats.forEach((seat) => {
    const rowKey = String(seat.row ?? '').trim() || '?';
    if (!rowMap.has(rowKey)) {
      rowMap.set(rowKey, []);
    }
    rowMap.get(rowKey).push(seat);
  });

  const sortedRows = Array.from(rowMap.keys()).sort((a, b) =>
    a.localeCompare(b, 'vi', { numeric: true })
  );

  return sortedRows.map((row) => ({
    row,
    seats: [...rowMap.get(row)].sort(
      (a, b) => Number(a.number) - Number(b.number)
    ),
  }));
}
