const VIETNAM_TIME_ZONE = 'Asia/Ho_Chi_Minh';
export const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

const vnDatePartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: VIETNAM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const vnDateTimeInputFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: VIETNAM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  hourCycle: 'h23',
});

const vnWeekdayShortFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VIETNAM_TIME_ZONE,
  weekday: 'short',
});

const vnDayMonthFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VIETNAM_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
});

const vnTimeFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VIETNAM_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const vnDateTimeFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VIETNAM_TIME_ZONE,
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const vndFormatter = new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
  maximumFractionDigits: 0,
});

/**
 * Lấy chuỗi YYYY-MM-DD hiện tại theo múi giờ Asia/Ho_Chi_Minh (không dùng toISOString).
 */
export function getTodayVietnamDateString(now = new Date()) {
  const parts = vnDatePartsFormatter.formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (!year || !month || !day) {
    throw new Error('Không thể xác định ngày hiện tại theo múi giờ Việt Nam.');
  }

  return `${year}-${month}-${day}`;
}

/**
 * Lấy chuỗi YYYY-MM-DD theo múi giờ Việt Nam (GMT+7) cộng thêm offsetDays ngày,
 * không phụ thuộc múi giờ của thiết bị chạy trình duyệt.
 */
export function getVietnamDateStringWithOffset(offsetDays = 0, now = new Date()) {
  const todayStr = getTodayVietnamDateString(now);
  const [year, month, day] = todayStr.split('-').map(Number);
  const safeOffset = Number.isFinite(offsetDays) ? Math.trunc(offsetDays) : 0;
  // Dùng 12:00 UTC để cộng trừ ngày lịch an toàn, không bị lệch biên múi giờ
  const shiftedNoonUtc = new Date(Date.UTC(year, month - 1, day + safeOffset, 12, 0, 0));
  return getTodayVietnamDateString(shiftedNoonUtc);
}

/**
 * Định dạng một mốc thời gian (Date/timestamp) sang chuỗi YYYY-MM-DDTHH:mm
 * theo múi giờ Việt Nam (GMT+7) cho input datetime-local.
 */
export function formatDateToVietnamDateTimeInput(date) {
  const target = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(target.getTime())) {
    return '';
  }

  const parts = vnDateTimeInputFormatter.formatToParts(target);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  const rawHour = parts.find((p) => p.type === 'hour')?.value;
  const minute = parts.find((p) => p.type === 'minute')?.value;

  if (!year || !month || !day || !rawHour || !minute) {
    return '';
  }

  const hour = rawHour === '24' ? '00' : rawHour;
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

/**
 * Sinh danh sách `count` ngày liên tiếp (mặc định 7 ngày) bắt đầu từ hôm nay
 * theo múi giờ Asia/Ho_Chi_Minh.
 */
export function getNextVietnamDays(count = 7, now = new Date()) {
  const todayStr = getTodayVietnamDateString(now);
  const [year, month, day] = todayStr.split('-').map(Number);
  const result = [];

  for (let offset = 0; offset < count; offset += 1) {
    // Dùng Date.UTC ở 12:00 trưa để tránh dịch ngày khi đổi sang giờ Việt Nam (+07:00)
    const utcNoon = new Date(Date.UTC(year, month - 1, day + offset, 12, 0, 0));
    const dateValue = getTodayVietnamDateString(utcNoon);

    result.push({
      value: dateValue,
      weekdayLabel: offset === 0 ? 'Hôm nay' : vnWeekdayShortFormatter.format(utcNoon),
      dayMonthLabel: vnDayMonthFormatter.format(utcNoon),
      isToday: offset === 0,
    });
  }

  return result;
}

/**
 * Định dạng thời điểm UTC từ Backend sang giờ Việt Nam (HH:mm).
 * Không tự cộng thêm 7 giờ thủ công vì Intl.DateTimeFormat đã xử lý múi giờ.
 */
export function formatVietnamTime(utcDateString) {
  if (!utcDateString) {
    return '--:--';
  }

  const parsed = new Date(utcDateString);
  if (Number.isNaN(parsed.getTime())) {
    return '--:--';
  }

  return vnTimeFormatter.format(parsed);
}

/**
 * Định dạng thời điểm UTC từ Backend sang ngày và giờ Việt Nam đầy đủ.
 */
export function formatVietnamDateTime(utcDateString) {
  if (!utcDateString) {
    return 'Chưa cập nhật';
  }

  const parsed = new Date(utcDateString);
  if (Number.isNaN(parsed.getTime())) {
    return 'Chưa cập nhật';
  }

  return vnDateTimeFormatter.format(parsed);
}

/**
 * Định dạng chuỗi DateOnly (YYYY-MM-DD) sang dd/MM/yyyy mà không bị lệch múi giờ.
 */
export function formatDateOnlyVi(dateOnlyString) {
  if (!dateOnlyString || typeof dateOnlyString !== 'string') {
    return 'Chưa cập nhật';
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnlyString.trim());
  if (!match) {
    return dateOnlyString;
  }

  const [, year, month, day] = match;
  return `${day}/${month}/${year}`;
}

/**
 * Định dạng giá vé sang tiền tệ VND (ví dụ: 90.000 ₫).
 * Dùng Number.isFinite để từ chối NaN, Infinity và -Infinity.
 */
export function formatVndCurrency(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    return 'Liên hệ';
  }

  return vndFormatter.format(amount);
}
