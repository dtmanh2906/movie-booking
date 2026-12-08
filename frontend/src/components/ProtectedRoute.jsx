import { Link, Navigate, useLocation } from 'react-router-dom';
import { Result } from 'antd';
import { useAuth } from '../contexts/AuthContext';
import { sanitizeRedirectPath } from '../utils/redirect';

/**
 * Bảo vệ các route yêu cầu đăng nhập (ví dụ: /bookings/:id).
 * Nếu chưa xác thực, chuyển hướng về /login kèm tham số redirect nội bộ an toàn.
 */
export function ProtectedRoute({ children, requiredRole }) {
  const { isAuthenticated, user } = useAuth();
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

  // Kiểm tra vai trò ở UI để dẫn đường; API vẫn là nơi thực thi phân quyền.
  if (requiredRole && !user?.roles?.includes(requiredRole)) {
    const roleLabel = { Admin: 'quản trị viên', Customer: 'khách hàng' }[requiredRole];
    return <Result status="403" title="Không có quyền truy cập"
      subTitle={roleLabel ? `Trang này dành cho tài khoản ${roleLabel}.` : 'Vai trò hiện tại không có quyền truy cập trang này.'}
      extra={<Link to="/" className="mb-btn mb-btn--primary">Về trang chủ</Link>} />;
  }
  return children;
}
