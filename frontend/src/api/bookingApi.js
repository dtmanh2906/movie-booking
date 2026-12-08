import axiosClient from './axiosClient';

export async function getMyBookings(page = 1, options = {}) {
  const response = await axiosClient.get('/api/bookings/my', {
    params: { page, pageSize: 50 },
    signal: options.signal,
  });
  return response.data;
}

export async function createBookingPayment(bookingId, options = {}) {
  const response = await axiosClient.post(
    `/api/bookings/${encodeURIComponent(bookingId)}/pay`,
    undefined,
    { signal: options.signal }
  );
  return response.data;
}

/**
 * Lấy sơ đồ ghế của một suất chiếu.
 * Khớp hợp đồng Backend: GET /api/showtimes/{showtimeId}/seats -> SeatMapDto
 * @param {number|string} showtimeId
 * @param {object} [options]
 */
export async function getShowtimeSeats(showtimeId, options = {}) {
  const response = await axiosClient.get(
    `/api/showtimes/${encodeURIComponent(showtimeId)}/seats`,
    {
      signal: options.signal,
    }
  );
  return response.data;
}

/**
 * Tạo đơn đặt vé và giữ ghế trong 10 phút.
 * Khớp hợp đồng Backend: POST /api/bookings -> BookingDto (HTTP 201)
 * Lưu ý: không gửi userId, totalAmount hoặc seatPrice từ client.
 * @param {{ showtimeId: number, seatIds: number[] }} payload
 * @param {object} [options]
 */
export async function createBooking(payload, options = {}) {
  const response = await axiosClient.post(
    '/api/bookings',
    {
      showtimeId: payload.showtimeId,
      seatIds: payload.seatIds,
    },
    {
      signal: options.signal,
    }
  );
  return response.data;
}

/**
 * Lấy chi tiết đơn đặt vé thuộc người dùng hiện tại.
 * Khớp hợp đồng Backend: GET /api/bookings/{id} -> BookingDetailDto
 * @param {number|string} bookingId
 * @param {object} [options]
 */
export async function getBookingDetail(bookingId, options = {}) {
  const response = await axiosClient.get(
    `/api/bookings/${encodeURIComponent(bookingId)}`,
    {
      signal: options.signal,
    }
  );
  return response.data;
}

/**
 * Hủy đơn đặt vé đang ở trạng thái Pending của người dùng hiện tại.
 * Khớp hợp đồng Backend: POST /api/bookings/{id}/cancel -> HTTP 204 No Content
 * @param {number|string} bookingId
 * @param {object} [options]
 */
export async function cancelBooking(bookingId, options = {}) {
  const response = await axiosClient.post(
    `/api/bookings/${encodeURIComponent(bookingId)}/cancel`,
    null,
    {
      signal: options.signal,
    }
  );
  return response.data;
}
