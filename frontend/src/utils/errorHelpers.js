/**
 * Nhận diện lỗi do mất kết nối mạng hoặc hết thời gian chờ (chưa nhận phản hồi HTTP).
 */
export function isNetworkOrTimeoutError(error) {
  return Boolean(error && !error.response && error.code !== 'ERR_CANCELED');
}

/**
 * Chuẩn hóa thông báo lỗi trả về từ Backend (Auth { errors: [] },
 * Validation { errors: { field: [] } }, hoặc ProblemDetails { detail, title }).
 */
export function extractApiErrorMessages(
  error,
  fallback = 'Đã xảy ra lỗi ngoài ý muốn. Vui lòng thử lại.'
) {
  if (!error) {
    return [fallback];
  }

  if (typeof error.userMessage === 'string' && error.userMessage.trim()) {
    return [error.userMessage.trim()];
  }

  if (!error.response) {
    if (error.code === 'ECONNABORTED') {
      return ['Hết thời gian chờ phản hồi từ máy chủ. Vui lòng thử lại.'];
    }
    return ['Không thể kết nối tới máy chủ. Vui lòng kiểm tra kết nối mạng.'];
  }

  const { status, data } = error.response;

  if (status >= 500) {
    return ['Hệ thống đang gặp sự cố tạm thời. Vui lòng thử lại sau.'];
  }

  const messages = [];

  // Dạng 1: AuthController trả { errors: ["..."] }
  if (Array.isArray(data?.errors)) {
    data.errors.forEach((item) => {
      if (typeof item === 'string' && item.trim()) {
        messages.push(item.trim());
      }
    });
  } else if (data?.errors && typeof data.errors === 'object') {
    // Dạng 2: ASP.NET Core ValidationProblemDetails trả { errors: { Field: ["..."] } }
    Object.values(data.errors).forEach((fieldErrors) => {
      if (Array.isArray(fieldErrors)) {
        fieldErrors.forEach((msg) => {
          if (typeof msg === 'string' && msg.trim()) {
            messages.push(msg.trim());
          }
        });
      } else if (typeof fieldErrors === 'string' && fieldErrors.trim()) {
        messages.push(fieldErrors.trim());
      }
    });
  }

  if (messages.length > 0) {
    return Array.from(new Set(messages));
  }

  // Dạng 3: ProblemDetails chuẩn { detail, title }
  if (typeof data?.detail === 'string' && data.detail.trim()) {
    return [data.detail.trim()];
  }

  if (typeof data?.title === 'string' && data.title.trim()) {
    return [data.title.trim()];
  }

  if (status === 401) {
    return ['Phiên đăng nhập đã hết hạn hoặc không hợp lệ.'];
  }

  if (status === 403) {
    return ['Bạn không có quyền thực hiện thao tác này.'];
  }

  if (status === 404) {
    return ['Không tìm thấy dữ liệu yêu cầu.'];
  }

  if (status === 409) {
    return ['Dữ liệu đã thay đổi hoặc xảy ra xung đột. Vui lòng kiểm tra lại.'];
  }

  return [fallback];
}

/**
 * Lấy thông báo lỗi gộp thành một chuỗi gọn để hiển thị trong Alert/message.
 */
export function extractApiErrorMessage(
  error,
  fallback = 'Đã xảy ra lỗi ngoài ý muốn. Vui lòng thử lại.'
) {
  return extractApiErrorMessages(error, fallback)[0];
}
