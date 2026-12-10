import {
  VIETNAM_UTC_OFFSET_MS,
  formatDateToVietnamDateTimeInput,
  getVietnamDateStringWithOffset,
} from './dateTime.js';
import { extractApiErrorMessage } from './errorHelpers.js';
import {
  MAX_MOVIE_URL_LENGTH,
  hasUnsafeUrlCharacters,
  isValidImageUrl,
} from './movieHelpers.js';

export {
  MAX_MOVIE_URL_LENGTH,
  formatDateToVietnamDateTimeInput,
  getVietnamDateStringWithOffset,
};

export const ADMIN_MOVIES_DEFAULT_PAGE_SIZE = 10;
export const ADMIN_MOVIES_MAX_PAGE_SIZE = 50;
export const MIN_MOVIE_DURATION = 1;
export const MAX_MOVIE_DURATION = 500;
export const MAX_TICKET_PRICE = 999999999999;

const STRICT_POSITIVE_INTEGER_REGEX = /^\d+$/;

/**
 * Phân tích giá trị số nguyên dương nghiêm ngặt (không tự làm tròn, không ép giá trị biên,
 * từ chối số âm, số thập phân như 0.5 / 80000.5 / 1.5, ký hiệu khoa học hoặc chuỗi không phải chữ số).
 */
export function parseStrictPositiveInteger(value, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (value === null || value === undefined) {
    return null;
  }

  let parsed;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return null;
    }
    parsed = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || !STRICT_POSITIVE_INTEGER_REGEX.test(trimmed)) {
      return null;
    }
    parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      return null;
    }
  } else {
    return null;
  }

  if (parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

/**
 * Kiểm tra thời lượng phim đúng hợp đồng UpsertMovieRequestValidator: số nguyên từ 1 đến 500 phút.
 */
export function isValidMovieDuration(value) {
  return parseStrictPositiveInteger(value, MIN_MOVIE_DURATION, MAX_MOVIE_DURATION) !== null;
}

export const ALLOWED_AGE_RATINGS = ['P', 'K', 'T13', 'T16', 'T18'];

export const AGE_RATING_OPTIONS = [
  { value: 'P', label: 'P — Mọi lứa tuổi' },
  { value: 'K', label: 'K — Dưới 13 tuổi có người bảo hộ' },
  { value: 'T13', label: 'T13 — Từ 13 tuổi trở lên' },
  { value: 'T16', label: 'T16 — Từ 16 tuổi trở lên' },
  { value: 'T18', label: 'T18 — Từ 18 tuổi trở lên' },
];

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATETIME_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Chuẩn hóa danh sách vai trò từ chuỗi đơn hoặc mảng chuỗi, loại bỏ rỗng/khoảng trắng thừa và trùng lặp.
 */
export function normalizeRoleList(rawRoles) {
  if (typeof rawRoles === 'string') {
    const trimmed = rawRoles.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(rawRoles)) {
    return [];
  }
  return Array.from(
    new Set(
      rawRoles
        .filter((item) => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

/**
 * Giải mã payload JWT (base64url) chỉ để đọc claim role hỗ trợ dẫn đường UI.
 * Nếu token sai định dạng hoặc đã hết hạn (claim exp <= nowMs) sẽ trả mảng rỗng.
 * Lưu ý bảo mật: không xác minh chữ ký và tuyệt đối không thay thế [Authorize] ở backend.
 */
export function decodeJwtRoleClaims(accessToken, nowMs = Date.now()) {
  if (typeof accessToken !== 'string') {
    return [];
  }

  const trimmedToken = accessToken.trim();
  const parts = trimmedToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return [];
  }

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    let jsonText;
    if (typeof globalThis.atob === 'function') {
      const binary = globalThis.atob(padded);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      jsonText = new TextDecoder().decode(bytes);
    } else if (typeof globalThis.Buffer === 'function') {
      jsonText = globalThis.Buffer.from(padded, 'base64').toString('utf8');
    } else {
      return [];
    }

    const payload = JSON.parse(jsonText);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return [];
    }

    // Không chấp nhận claim vai trò từ token đã hết hạn hoặc exp không hợp lệ
    if ('exp' in payload) {
      if (
        typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.exp) ||
        payload.exp * 1000 <= nowMs
      ) {
        return [];
      }
    }

    return normalizeRoleList(payload.role);
  } catch {
    return [];
  }
}

/**
 * Lấy danh sách vai trò hiệu lực ở tầng UI từ AuthContext (user.roles và JWT claim role).
 * - Không công nhận vai trò nếu không có đối tượng user hợp lệ.
 * - Khi có accessToken, đối chiếu chéo với claim role trong JWT (chưa hết hạn):
 *   nếu user.roles và JWT không nhất quán sẽ không cấp quyền Admin một cách lạc quan.
 * - Chỉ dùng để dẫn đường giao diện; phân quyền thật luôn do ASP.NET Core [Authorize] thực thi.
 */
export function getUserRoles(user, accessToken = null, nowMs = Date.now()) {
  if (!user || typeof user !== 'object') {
    return [];
  }

  const userRoles = normalizeRoleList(user.roles);

  if (accessToken === null || accessToken === undefined) {
    return userRoles;
  }

  const jwtRoles = decodeJwtRoleClaims(accessToken, nowMs);
  if (jwtRoles.length === 0) {
    return [];
  }

  // Chỉ giữ các vai trò đồng thời có mặt trong cả user.roles và JWT để tránh lệch trạng thái
  return userRoles.filter((role) => jwtRoles.includes(role));
}

/**
 * Kiểm tra người dùng có đúng vai trò yêu cầu (Admin / Customer) ở tầng giao diện.
 */
export function hasUserRole(user, requiredRole, accessToken = null, nowMs = Date.now()) {
  if (typeof requiredRole !== 'string' || !requiredRole.trim()) {
    return false;
  }
  const normalizedTarget = requiredRole.trim();
  return getUserRoles(user, accessToken, nowMs).includes(normalizedTarget);
}

export function isAdminUser(user, accessToken = null, nowMs = Date.now()) {
  return hasUserRole(user, 'Admin', accessToken, nowMs);
}

export function isCustomerUser(user, accessToken = null, nowMs = Date.now()) {
  return hasUserRole(user, 'Customer', accessToken, nowMs);
}

/**
 * Giới hạn pageSize gửi lên GET /api/admin/movies trong khoảng 1..50 đúng với backend.
 */
export function clampAdminPageSize(pageSize, fallback = ADMIN_MOVIES_DEFAULT_PAGE_SIZE) {
  const num = Number(pageSize);
  if (!Number.isFinite(num) || num < 1) {
    return fallback;
  }
  return Math.min(Math.trunc(num), ADMIN_MOVIES_MAX_PAGE_SIZE);
}

/**
 * Chuẩn hóa kết quả PagedResult<MovieDto> từ GET /api/admin/movies.
 */
export function normalizeAdminMoviesPage(data, fallbackPage = 1, fallbackPageSize = ADMIN_MOVIES_DEFAULT_PAGE_SIZE) {
  const pageSize = clampAdminPageSize(data?.pageSize ?? fallbackPageSize);
  const page =
    typeof data?.page === 'number' && Number.isInteger(data.page) && data.page >= 1
      ? data.page
      : fallbackPage;
  const totalCount =
    typeof data?.totalCount === 'number' && Number.isFinite(data.totalCount) && data.totalCount >= 0
      ? data.totalCount
      : 0;
  const totalPages =
    typeof data?.totalPages === 'number' && Number.isFinite(data.totalPages) && data.totalPages >= 0
      ? data.totalPages
      : pageSize > 0
        ? Math.ceil(totalCount / pageSize)
        : 0;

  return {
    items: Array.isArray(data?.items) ? data.items : [],
    page,
    pageSize,
    totalCount,
    totalPages,
  };
}

/**
 * Tính trang cần quay về nếu trang hiện tại rỗng nhưng tổng số bản ghi > 0.
 */
export function getAdminPageRecovery(pagedResult, requestedPage) {
  if (!pagedResult || requestedPage <= 1) {
    return null;
  }
  if (pagedResult.items.length > 0) {
    return null;
  }
  if (pagedResult.totalCount <= 0) {
    return 1;
  }
  const lastValidPage = Math.max(1, Math.ceil(pagedResult.totalCount / pagedResult.pageSize));
  return requestedPage > lastValidPage ? lastValidPage : null;
}

/**
 * Kiểm tra chuỗi DateOnly hợp lệ đúng định dạng YYYY-MM-DD (ngày lịch tồn tại, không dùng toISOString).
 */
export function isValidDateOnlyString(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  const match = DATE_ONLY_REGEX.exec(trimmed);
  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Từ chối default(DateOnly) của .NET (0001-01-01) và ngày ngoài phạm vi lịch
  if (
    (year === 1 && month === 1 && day === 1) ||
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }

  // Dùng Date.UTC để xác minh ngày lịch thật (ví dụ từ chối 2026-02-30), không chuyển đổi múi giờ
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Chuẩn hóa chuỗi ngày phát hành thành YYYY-MM-DD thuần mà không gọi toISOString() để tránh lệch ngày.
 */
export function formatDateOnlyValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    if (match && isValidDateOnlyString(match[1])) {
      return match[1];
    }
    return '';
  }

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = String(value.getFullYear()).padStart(4, '0');
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  return '';
}

/**
 * Kiểm tra PosterUrl / BannerUrl tùy chọn (dùng chung logic an toàn với movieHelpers.js
 * và đồng bộ quy tắc đường dẫn ảnh nội bộ với UpsertMovieRequestValidator):
 * - Cho phép null, rỗng hoặc chỉ khoảng trắng thường (vẫn từ chối ký tự điều khiển như \t, \r, \n).
 * - Giữ giới hạn tối đa 255 ký tự.
 * - Chấp nhận đường dẫn ảnh nội bộ an toàn bắt đầu bằng '/' (ví dụ /posters/filename.svg)
 *   hoặc URL tuyệt đối hợp lệ (https://, hoặc http:// chỉ trên localhost/127.0.0.1/[::1]).
 */
export function isValidOptionalImageUrl(value) {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value !== 'string') {
    return false;
  }
  // Kiểm tra ký tự điều khiển/backslash trước khi trim để không bỏ lọt \t hoặc \n ở hai đầu
  if (hasUnsafeUrlCharacters(value)) {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return true;
  }
  if (trimmed.length > MAX_MOVIE_URL_LENGTH) {
    return false;
  }
  return isValidImageUrl(value, { maxLength: MAX_MOVIE_URL_LENGTH });
}

/**
 * Kiểm tra TrailerUrl tùy chọn đúng quy tắc UpsertMovieRequestValidator:
 * chỉ chấp nhận rỗng hoặc URL http/https tuyệt đối (không chấp nhận đường dẫn tương đối bắt đầu bằng '/').
 */
export function isValidOptionalHttpUrl(value) {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return true;
  }
  if (trimmed.length > MAX_MOVIE_URL_LENGTH) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function cleanOptionalText(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Ánh xạ dữ liệu từ form phim sang đúng hợp đồng UpsertMovieRequest của backend.
 * Đảm bảo DateOnly giữ nguyên YYYY-MM-DD và chỉ gửi đúng 14 trường hợp lệ.
 */
export function buildUpsertMovieRequest(values) {
  const duration = parseStrictPositiveInteger(
    values?.duration,
    MIN_MOVIE_DURATION,
    MAX_MOVIE_DURATION
  );
  if (duration === null) {
    throw new Error('Thời lượng phải là số nguyên từ 1 đến 500 phút.');
  }

  const genreIds = Array.isArray(values?.genreIds)
    ? Array.from(
        new Set(
          values.genreIds
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
        )
      )
    : [];

  return {
    title: typeof values?.title === 'string' ? values.title.trim() : '',
    description: cleanOptionalText(values?.description),
    director: cleanOptionalText(values?.director),
    actors: typeof values?.actors === 'string' ? values.actors.trim() : '',
    duration,
    releaseDate: formatDateOnlyValue(values?.releaseDate),
    movieFormat: typeof values?.movieFormat === 'string' ? values.movieFormat.trim() : '',
    language: typeof values?.language === 'string' ? values.language.trim() : '',
    ageRating: typeof values?.ageRating === 'string' ? values.ageRating.trim() : 'P',
    bannerUrl: cleanOptionalText(values?.bannerUrl),
    posterUrl: cleanOptionalText(values?.posterUrl),
    trailerUrl: cleanOptionalText(values?.trailerUrl),
    isShowing: Boolean(values?.isShowing),
    genreIds,
  };
}

/**
 * Ánh xạ đầy đủ MovieDto sang UpsertMovieRequest (bao gồm genreIds),
 * dùng khi mở form sửa hoặc khi hiện lại phim bằng PUT /api/admin/movies/{id}.
 * Không gửi nguyên MovieDto (loại bỏ id, slug, genres) và không gửi thiếu trường.
 */
export function mapMovieDtoToUpsertRequest(movieDto, overrides = {}) {
  if (!movieDto || typeof movieDto !== 'object') {
    throw new Error('Dữ liệu phim không hợp lệ để ánh xạ sang UpsertMovieRequest.');
  }

  const genreIdsFromDto = Array.isArray(movieDto.genres)
    ? movieDto.genres
        .map((genre) => Number(genre?.id))
        .filter((id) => Number.isInteger(id) && id > 0)
    : [];

  const merged = {
    title: movieDto.title ?? '',
    description: movieDto.description ?? null,
    director: movieDto.director ?? null,
    actors: movieDto.actors ?? '',
    duration: movieDto.duration,
    releaseDate: movieDto.releaseDate,
    movieFormat: movieDto.movieFormat ?? '',
    language: movieDto.language ?? '',
    ageRating: movieDto.ageRating ?? 'P',
    bannerUrl: movieDto.bannerUrl ?? null,
    posterUrl: movieDto.posterUrl ?? null,
    trailerUrl: movieDto.trailerUrl ?? null,
    isShowing: Boolean(movieDto.isShowing),
    genreIds: genreIdsFromDto,
    ...overrides,
  };

  return buildUpsertMovieRequest(merged);
}

/**
 * Thực thi luồng hiện lại phim: luôn GET bản ghi mới nhất, ánh xạ đầy đủ sang UpsertMovieRequest
 * với isShowing = true rồi gọi PUT /api/admin/movies/{id}.
 */
export async function showMovieAgainWithFullPut(
  movieId,
  { getMovieById, updateMovie, signal }
) {
  const latestMovie = await getMovieById(movieId, { signal });
  const requestPayload = mapMovieDtoToUpsertRequest(latestMovie, {
    isShowing: true,
  });

  if (requestPayload.genreIds.length === 0) {
    const err = new Error('Phim chưa có thể loại hợp lệ nên không thể hiện lại. Vui lòng cập nhật thể loại trước.');
    err.userMessage = err.message;
    throw err;
  }

  return updateMovie(movieId, requestPayload, { signal });
}

/**
 * Chuyển chuỗi ngày YYYY-MM-DD theo múi giờ Việt Nam (GMT+7) sang mốc đầu ngày UTC ISO 8601
 * (00:00:00.000 GMT+7 -> Z), không phụ thuộc múi giờ của thiết bị.
 * Ví dụ: 2026-12-20 -> 2026-12-19T17:00:00.000Z.
 */
export function buildVietnamDayStartUtcIso(dateStr) {
  if (!isValidDateOnlyString(dateStr)) {
    return null;
  }
  const [year, month, day] = dateStr.trim().split('-').map(Number);
  const utcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - VIETNAM_UTC_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

/**
 * Chuyển chuỗi ngày YYYY-MM-DD theo múi giờ Việt Nam (GMT+7) sang mốc cuối ngày UTC ISO 8601
 * (23:59:59.999 GMT+7 -> Z), không phụ thuộc múi giờ của thiết bị.
 * Ví dụ: 2026-12-20 -> 2026-12-20T16:59:59.999Z.
 */
export function buildVietnamDayEndUtcIso(dateStr) {
  if (!isValidDateOnlyString(dateStr)) {
    return null;
  }
  const [year, month, day] = dateStr.trim().split('-').map(Number);
  const utcMs = Date.UTC(year, month - 1, day, 23, 59, 59, 999) - VIETNAM_UTC_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

/**
 * Phân tích chuỗi datetime-local (YYYY-MM-DDTHH:mm) theo múi giờ Việt Nam (GMT+7)
 * thành đối tượng Date (mốc thời gian UTC tuyệt đối), không phụ thuộc múi giờ thiết bị.
 */
export function parseVietnamDateTimeInput(vietnamDateTimeStr) {
  if (typeof vietnamDateTimeStr !== 'string') {
    return null;
  }
  const match = LOCAL_DATETIME_REGEX.exec(vietnamDateTimeStr.trim());
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  // Xác minh ngày lịch hợp lệ bằng UTC thuần (từ chối ngày không tồn tại như 2026-02-30)
  const wallClockUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const probe = new Date(wallClockUtcMs);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== minute ||
    probe.getUTCSeconds() !== second
  ) {
    return null;
  }

  return new Date(wallClockUtcMs - VIETNAM_UTC_OFFSET_MS);
}

/**
 * Chuyển chuỗi datetime-local theo giờ Việt Nam (GMT+7) sang UTC ISO 8601 (hậu tố Z).
 * Ví dụ: 2026-12-20T19:00 -> 2026-12-20T12:00:00.000Z.
 */
export function vietnamDateTimeInputToUtcIso(vietnamDateTimeStr) {
  const parsed = parseVietnamDateTimeInput(vietnamDateTimeStr);
  if (!parsed) {
    return null;
  }
  return parsed.toISOString();
}

/**
 * Tạo giá trị giờ bắt đầu mặc định (sau hiện tại 2 giờ, làm tròn về đầu giờ) theo GMT+7.
 */
export function getSuggestedVietnamStartTimeInput(now = new Date()) {
  const target = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const formatted = formatDateToVietnamDateTimeInput(target);
  return formatted ? `${formatted.slice(0, 13)}:00` : '';
}

/**
 * Kiểm tra giá vé đúng hợp đồng CreateShowtimeRequestValidator: số nguyên dương, tối đa 12 chữ số.
 */
export function isValidTicketPrice(value) {
  return parseStrictPositiveInteger(value, 1, MAX_TICKET_PRICE) !== null;
}

/**
 * Xây dựng payload CreateShowtimeRequest đúng hợp đồng: chỉ movieId, roomId, startTime (UTC ISO), ticketPrice.
 * Giờ đầu vào luôn được diễn giải theo GMT+7 và quy đổi sang UTC ISO có Z; tuyệt đối không gắn endTime.
 */
export function buildCreateShowtimeRequest(values) {
  const startTimeIso = vietnamDateTimeInputToUtcIso(values?.startTime);
  if (!startTimeIso) {
    throw new Error('Thời gian bắt đầu không hợp lệ.');
  }

  const ticketPrice = parseStrictPositiveInteger(values?.ticketPrice, 1, MAX_TICKET_PRICE);
  if (ticketPrice === null) {
    throw new Error('Giá vé phải là số nguyên dương, tối đa 12 chữ số.');
  }

  return {
    movieId: Number(values?.movieId),
    roomId: Number(values?.roomId),
    startTime: startTimeIso,
    ticketPrice,
  };
}

/**
 * Ánh xạ ValidationProblemDetails.errors từ ASP.NET Core sang danh sách field errors của Ant Design Form.
 * Hỗ trợ khớp tên trường không phân biệt chữ hoa/thường (ví dụ Title -> title, GenreIds -> genreIds).
 */
export function mapValidationProblemToFormFields(error, fieldNames = []) {
  const errorsObj = error?.response?.data?.errors;
  if (!errorsObj || typeof errorsObj !== 'object' || Array.isArray(errorsObj)) {
    return { fieldErrors: [], unmappedMessages: [] };
  }

  const normalizedMap = new Map(
    fieldNames.map((name) => [name.toLowerCase(), name])
  );

  const fieldErrorsMap = new Map();
  const unmappedMessages = [];

  Object.entries(errorsObj).forEach(([rawKey, rawValue]) => {
    const messages = Array.isArray(rawValue)
      ? rawValue.filter((msg) => typeof msg === 'string' && msg.trim()).map((msg) => msg.trim())
      : typeof rawValue === 'string' && rawValue.trim()
        ? [rawValue.trim()]
        : [];

    if (messages.length === 0) {
      return;
    }

    // Hỗ trợ khóa ASP.NET Core có tiền tố "$." và chỉ số mảng như "GenreIds[0]" hoặc "$.genreIds[0]"
    const cleanKey = rawKey
      .replace(/^\$\./, '')
      .split('.')[0]
      .replace(/\[\d+\]$/, '')
      .toLowerCase();
    const matchedField = normalizedMap.get(cleanKey);

    if (matchedField) {
      const existing = fieldErrorsMap.get(matchedField) || [];
      fieldErrorsMap.set(matchedField, Array.from(new Set([...existing, ...messages])));
    } else {
      unmappedMessages.push(...messages);
    }
  });

  const fieldErrors = Array.from(fieldErrorsMap.entries()).map(([name, errors]) => ({
    name,
    errors,
  }));

  return {
    fieldErrors,
    unmappedMessages: Array.from(new Set(unmappedMessages)),
  };
}

/**
 * Chuẩn hóa thông báo lỗi cho thao tác Admin theo mã trạng thái HTTP (400/401/403/404/409).
 * 403 luôn trả thông báo rõ ràng "Bạn không có quyền..." và không kích hoạt đăng xuất.
 */
export function formatAdminErrorMessage(error, fallbackMessage) {
  const status = error?.response?.status;
  if (status === 403) {
    return 'Bạn không có quyền thực hiện thao tác này.';
  }
  if (status === 401) {
    return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
  }
  return extractApiErrorMessage(error, fallbackMessage);
}

/**
 * Bộ khóa chống gửi submit hai lần đồng bộ (ngăn double-click hoặc nhấn Enter liên tiếp).
 */
export function createSubmitLock() {
  let locked = false;

  return {
    isLocked() {
      return locked;
    },
    async run(task) {
      if (locked) {
        return { skipped: true, value: undefined };
      }
      locked = true;
      try {
        const value = await task();
        return { skipped: false, value };
      } finally {
        locked = false;
      }
    },
  };
}

/**
 * Bộ điều phối thao tác bất đồng bộ có khóa đồng bộ trước await đầu tiên và định danh sở hữu (token + controller):
 * - runLocked: chạy mutation hoặc tải thêm; bỏ qua ngay lập tức nếu đang có thao tác chạy (không abort mutation đang chạy).
 * - runRead: chạy thao tác đọc (ví dụ GET chi tiết phim trước khi mở Drawer sửa); có thể hủy bằng cancelReadAndInvalidate.
 * - cancelReadAndInvalidate: hủy thao tác đọc cũ khi người dùng đổi ý định (bấm Thêm phim mới), nhưng từ chối hủy mutation.
 * - Chỉ request đang là chủ sở hữu hiện tại mới được giải phóng khóa hoặc chạy onFinally, tránh request cũ mở khóa sớm.
 */
export function createOperationCoordinator() {
  let currentToken = 0;
  let activeController = null;
  let activeKind = null;

  const runWithKind = async (kind, task, { onStart, onFinally } = {}) => {
    if (activeController !== null) {
      return { skipped: true, value: undefined };
    }

    const token = currentToken + 1;
    currentToken = token;
    const controller = new AbortController();
    activeController = controller;
    activeKind = kind;
    onStart?.(token, controller);

    const isCurrent = () =>
      token === currentToken &&
      activeController === controller &&
      !controller.signal.aborted;

    try {
      const value = await task({
        signal: controller.signal,
        token,
        isCurrent,
      });
      return { skipped: false, value };
    } finally {
      if (activeController === controller && currentToken === token) {
        activeController = null;
        activeKind = null;
        onFinally?.(token, controller);
      }
    }
  };

  return {
    isBusy() {
      return activeController !== null;
    },
    getActiveKind() {
      return activeKind;
    },
    runLocked(task, hooks) {
      return runWithKind('mutation', task, hooks);
    },
    runRead(task, hooks) {
      return runWithKind('read', task, hooks);
    },
    cancelReadAndInvalidate() {
      if (activeKind === 'mutation') {
        return false;
      }
      currentToken += 1;
      if (activeController) {
        const prev = activeController;
        activeController = null;
        activeKind = null;
        prev.abort();
      }
      return true;
    },
    abortAll() {
      currentToken += 1;
      if (activeController) {
        const prev = activeController;
        activeController = null;
        activeKind = null;
        prev.abort();
      }
    },
  };
}

/**
 * Giải quyết danh sách phòng chiếu và trạng thái lỗi theo request key hiện tại.
 * Khi đang chuyển rạp (settledKey !== currentKey), tuyệt đối không hiển thị phòng cũ hoặc lỗi cũ của rạp trước.
 */
export function resolveCurrentRoomsView(roomsState, currentKey) {
  const isSettled = Boolean(currentKey) && roomsState?.settledKey === currentKey;
  return {
    loading: !isSettled,
    items: isSettled && Array.isArray(roomsState?.items) ? roomsState.items : [],
    error: isSettled ? (roomsState?.error ?? null) : null,
  };
}

/**
 * Tạo patch bộ lọc khi đổi rạp chiếu: luôn đặt roomId về undefined để tránh gửi cặp cinemaId/roomId không tương thích.
 */
export function buildCinemaFilterChangePatch(nextCinemaId) {
  return {
    cinemaId: nextCinemaId ?? undefined,
    roomId: undefined,
  };
}
