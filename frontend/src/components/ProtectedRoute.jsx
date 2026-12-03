import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { sanitizeRedirectPath } from '../utils/redirect';

/**
 * Bảo vệ các route yêu cầu đăng nhập (ví dụ: /bookings/:id).
 * Nếu chưa xác thực, chuyển hướng về /login kèm tham số redirect nội bộ an toàn.
 */
export function ProtectedRoute({ children }) {
  const { isAuthenticated } = useAuth();
  const location = useLocation();

  if (!isAuthenticated) {
    const requestedPath = `${location.pathname}${location.search}${location.hash}`;
    const safeRedirect = sanitizeRedirectPath(requestedPath, '/');
    const loginTarget =
      safeRedirect && safeRedirect !== '/'
        ? `/login?redirect=${encodeURIComponent(safeRedirect)}`
        : '/login';

    return <Navigate to={loginTarget} replace />;
  }

  return children;
}
