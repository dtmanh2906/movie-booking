import axios from 'axios';
import {
  getCurrentAuthSessionGen,
  getLastAuthInvalidation,
  invalidateAuthSession,
  readAuthSession,
} from '../utils/authStorage';

// Chuẩn hóa base URL từ biến môi trường Vite: bỏ khoảng trắng và dấu '/' cuối.
// Khi VITE_API_URL rỗng (ví dụ chạy trong Docker sau Nginx), trả '' để Axios gọi tương đối /api/... cùng origin.
export function normalizeApiBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return '';
  }

  return rawUrl.trim().replace(/\/+$/, '');
}

// Đọc URL API từ biến môi trường Vite (không viết cứng địa chỉ máy chủ trong code)
const apiBaseUrl = normalizeApiBaseUrl(import.meta.env.VITE_API_URL);

if (import.meta.env.DEV && !apiBaseUrl) {
  console.warn(
    'VITE_API_URL đang rỗng — request /api sẽ đi theo đường dẫn tương đối cùng origin (qua Vite proxy về http://localhost:5080 khi dev). Hãy cấu hình .env nếu API chạy ở cổng khác.'
  );
}

// Axios instance dùng chung cho toàn bộ ứng dụng.
const axiosClient = axios.create({
  baseURL: apiBaseUrl,
  timeout: 15000,
  headers: {
    Accept: 'application/json',
  },
});

let unauthorizedHandler = null;

/**
 * Đăng ký callback bổ sung khi gặp lỗi 401 vô hiệu hóa phiên hiện hành.
 * Trả về hàm hủy đăng ký để dọn sạch trong cleanup của AuthProvider.
 */
export function registerUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
  return () => {
    if (unauthorizedHandler === handler) {
      unauthorizedHandler = null;
    }
  };
}

function getApiOrigin() {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return apiBaseUrl
      ? new URL(apiBaseUrl, window.location.origin).origin
      : window.location.origin;
  } catch {
    return null;
  }
}

/**
 * Chỉ gắn Bearer token cho các request hướng về API của dự án,
 * tuyệt đối không gửi JWT tới URL bên thứ ba.
 */
function isProjectApiRequest(config) {
  const url = config?.url;
  if (typeof url !== 'string' || !url.trim()) {
    return false;
  }

  const trimmed = url.trim();
  if (trimmed.startsWith('//')) {
    return false;
  }

  const apiOrigin = getApiOrigin();
  if (!apiOrigin) {
    return !/^https?:/i.test(trimmed);
  }

  try {
    const baseForResolve = apiBaseUrl || window.location.origin;
    const resolved = new URL(trimmed, baseForResolve);
    return resolved.origin === apiOrigin;
  } catch {
    return false;
  }
}

/**
 * Nhận diện endpoint login/register để không coi 401 sai mật khẩu là JWT hết hạn.
 */
function isCredentialAuthEndpoint(config) {
  const url = typeof config?.url === 'string' ? config.url : '';
  const cleanPath = url.split('?')[0].toLowerCase();
  return (
    cleanPath.endsWith('/api/auth/login') ||
    cleanPath.endsWith('/api/auth/register')
  );
}

// Đăng ký duy nhất 1 lần ở module level để tránh lặp interceptor khi StrictMode re-mount
axiosClient.interceptors.request.use(
  (config) => {
    if (!isProjectApiRequest(config)) {
      return config;
    }

    const session = readAuthSession();
    const sessionGen = getCurrentAuthSessionGen();
    if (session?.accessToken) {
      config.headers = config.headers || {};
      config.headers.Authorization = `Bearer ${session.accessToken}`;
      config._authSessionGen = sessionGen;
      config._authToken = session.accessToken;
    }

    return config;
  },
  (error) => Promise.reject(error)
);

axiosClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const config = error?.config;

    // Chỉ xử lý 401 trên request có gắn JWT của dự án (không phải login/register)
    if (
      status === 401 &&
      config &&
      isProjectApiRequest(config) &&
      !isCredentialAuthEndpoint(config) &&
      typeof config._authSessionGen === 'number' &&
      typeof config._authToken === 'string'
    ) {
      const currentSession = readAuthSession();
      const currentGen = getCurrentAuthSessionGen();

      if (
        config._authSessionGen === currentGen &&
        Boolean(currentSession?.accessToken) &&
        currentSession.accessToken === config._authToken
      ) {
        // Phiên vẫn đang active trên client nhưng server từ chối 401 -> vô hiệu hóa tập trung
        const result = invalidateAuthSession({
          reason: 'unauthorized',
          expectedGen: currentGen,
          expectedToken: config._authToken,
        });
        error._sessionInvalidatedByInterceptor = result.invalidated;
        error._invalidatedSessionFromGen = config._authSessionGen;
        error._invalidatedSessionToGen = result.sessionGen;
        error._invalidationReason = 'unauthorized';
        error._invalidatedToGen = result.sessionGen;
        if (result.invalidated && unauthorizedHandler) {
          unauthorizedHandler(result.sessionGen);
        }
      } else {
        // Kiểm tra trường hợp phiên gửi request đã hết hạn (do readAuthSession vừa phát hiện
        // hoặc do timer hết hạn chạy trước) và chưa có phiên mới thay thế.
        const lastInv = getLastAuthInvalidation();
        if (
          lastInv &&
          lastInv.reason === 'expired' &&
          lastInv.fromGen === config._authSessionGen &&
          lastInv.atGen === currentGen &&
          lastInv.token === config._authToken
        ) {
          error._sessionInvalidatedByInterceptor = true;
          error._invalidatedSessionFromGen = lastInv.fromGen;
          error._invalidatedSessionToGen = lastInv.atGen;
          error._invalidationReason = 'expired';
          error._invalidatedToGen = lastInv.atGen;
          if (unauthorizedHandler) {
            unauthorizedHandler(lastInv.atGen);
          }
        }
      }
    }

    return Promise.reject(error);
  }
);

export default axiosClient;
