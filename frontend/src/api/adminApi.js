import axiosClient from './axiosClient';
import { cleanParams } from './catalogApi';
import { clampAdminPageSize } from '../utils/adminHelpers';

/**
 * Lấy danh sách phim cho Admin có phân trang server-side và tìm kiếm theo từ khóa.
 * Khớp hợp đồng Backend: GET /api/admin/movies?page=&pageSize=&keyword= -> PagedResult<MovieDto>
 */
export async function getAdminMovies(params = {}, options = {}) {
  const safePage =
    typeof params.page === 'number' && Number.isInteger(params.page) && params.page >= 1
      ? params.page
      : 1;
  const safePageSize = clampAdminPageSize(params.pageSize);

  const response = await axiosClient.get('/api/admin/movies', {
    params: cleanParams({
      page: safePage,
      pageSize: safePageSize,
      keyword: params.keyword,
    }),
    signal: options.signal,
  });
  return response.data;
}

/**
 * Lấy thông tin chi tiết một bộ phim cho Admin (dùng trước khi sửa hoặc hiện lại phim).
 * Khớp hợp đồng Backend: GET /api/admin/movies/{id} -> MovieDto
 */
export async function getAdminMovieById(id, options = {}) {
  const response = await axiosClient.get(
    `/api/admin/movies/${encodeURIComponent(id)}`,
    {
      signal: options.signal,
    }
  );
  return response.data;
}

/**
 * Thêm mới một bộ phim.
 * Khớp hợp đồng Backend: POST /api/admin/movies -> MovieDto (HTTP 201)
 */
export async function createAdminMovie(payload, options = {}) {
  const response = await axiosClient.post('/api/admin/movies', payload, {
    signal: options.signal,
  });
  return response.data;
}

/**
 * Cập nhật toàn bộ thông tin phim (kể cả khi hiện lại phim bằng full UpsertMovieRequest).
 * Khớp hợp đồng Backend: PUT /api/admin/movies/{id} -> MovieDto (HTTP 200)
 */
export async function updateAdminMovie(id, payload, options = {}) {
  const response = await axiosClient.put(
    `/api/admin/movies/${encodeURIComponent(id)}`,
    payload,
    {
      signal: options.signal,
    }
  );
  return response.data;
}

/**
 * Ẩn phim (xóa mềm: đặt IsShowing = false).
 * Khớp hợp đồng Backend: DELETE /api/admin/movies/{id} -> HTTP 204 No Content
 */
export async function hideAdminMovie(id, options = {}) {
  await axiosClient.delete(`/api/admin/movies/${encodeURIComponent(id)}`, {
    signal: options.signal,
  });
}

/**
 * Lấy toàn bộ danh sách thể loại phục vụ form thêm/sửa phim.
 * Khớp hợp đồng Backend: GET /api/admin/genres -> IReadOnlyList<GenreDto>
 */
export async function getAdminGenres(options = {}) {
  const response = await axiosClient.get('/api/admin/genres', {
    signal: options.signal,
  });
  return response.data;
}

/**
 * Lấy danh sách tất cả rạp chiếu (bao gồm trạng thái IsActive).
 * Khớp hợp đồng Backend: GET /api/admin/cinemas -> List<CinemaDto>
 */
export async function getAdminCinemas(options = {}) {
  const response = await axiosClient.get('/api/admin/cinemas', {
    signal: options.signal,
  });
  return response.data;
}

/**
 * Lấy danh sách phòng chiếu (tùy chọn lọc theo cinemaId).
 * Khớp hợp đồng Backend: GET /api/admin/rooms?cinemaId= -> List<RoomDto>
 */
export async function getAdminRooms(params = {}, options = {}) {
  const response = await axiosClient.get('/api/admin/rooms', {
    params: cleanParams({
      cinemaId: params.cinemaId,
    }),
    signal: options.signal,
  });
  return response.data;
}

/**
 * Lấy danh sách suất chiếu có lọc server-side (API không có phân trang, không gửi page/pageSize).
 * Khớp hợp đồng Backend: GET /api/admin/showtimes?movieId=&cinemaId=&roomId=&from=&to= -> List<ShowtimeDto>
 */
export async function getAdminShowtimes(params = {}, options = {}) {
  const response = await axiosClient.get('/api/admin/showtimes', {
    params: cleanParams({
      movieId: params.movieId,
      cinemaId: params.cinemaId,
      roomId: params.roomId,
      from: params.from,
      to: params.to,
    }),
    signal: options.signal,
  });
  return response.data;
}

/**
 * Tạo suất chiếu mới. Chỉ gửi movieId, roomId, startTime (UTC ISO), ticketPrice.
 * Không gửi endTime vì backend tự tính từ thời lượng phim.
 * Khớp hợp đồng Backend: POST /api/admin/showtimes -> ShowtimeDto (HTTP 201)
 */
export async function createAdminShowtime(payload, options = {}) {
  const response = await axiosClient.post(
    '/api/admin/showtimes',
    {
      movieId: payload.movieId,
      roomId: payload.roomId,
      startTime: payload.startTime,
      ticketPrice: payload.ticketPrice,
    },
    {
      signal: options.signal,
    }
  );
  return response.data;
}

/**
 * Hủy suất chiếu theo quy tắc phương án B (trả 204 hoặc 409 nếu còn BookingDetail active).
 * Khớp hợp đồng Backend: DELETE /api/admin/showtimes/{id} -> HTTP 204 No Content
 */
export async function cancelAdminShowtime(id, options = {}) {
  await axiosClient.delete(`/api/admin/showtimes/${encodeURIComponent(id)}`, {
    signal: options.signal,
  });
}
