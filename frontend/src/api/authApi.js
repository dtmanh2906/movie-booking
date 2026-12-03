import axiosClient from './axiosClient';

/**
 * Đăng ký tài khoản mới.
 * Khớp hợp đồng Backend: POST /api/auth/register -> AuthResponse
 * @param {{ fullName: string, email: string, password: string }} payload
 * @param {object} [options]
 */
export async function register(payload, options = {}) {
  const response = await axiosClient.post(
    '/api/auth/register',
    {
      fullName: payload.fullName,
      email: payload.email,
      password: payload.password,
    },
    { signal: options.signal }
  );
  return response.data;
}

/**
 * Đăng nhập bằng email và mật khẩu.
 * Khớp hợp đồng Backend: POST /api/auth/login -> AuthResponse
 * @param {{ email: string, password: string }} payload
 * @param {object} [options]
 */
export async function login(payload, options = {}) {
  const response = await axiosClient.post(
    '/api/auth/login',
    {
      email: payload.email,
      password: payload.password,
    },
    { signal: options.signal }
  );
  return response.data;
}

/**
 * Lấy thông tin người dùng hiện tại từ JWT hợp lệ.
 * Khớp hợp đồng Backend: GET /api/auth/me -> UserDto
 * @param {object} [options]
 */
export async function getMe(options = {}) {
  const response = await axiosClient.get('/api/auth/me', {
    signal: options.signal,
  });
  return response.data;
}
