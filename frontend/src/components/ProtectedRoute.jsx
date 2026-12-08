import { Link, Navigate, useLocation } from 'react-router-dom';
import { Result, Spin } from 'antd';
import { useAuth } from '../contexts/AuthContext';
import { hasUserRole } from '../utils/adminHelpers';
import { sanitizeRedirectPath } from '../utils/redirect';

/**
 * Bảo vệ các route yêu cầu đăng nhập (ví dụ: /bookings/:id, /my-tickets, /admin/*).
 * Nếu chưa xác thực, chuyển hướng về /login kèm tham số redirect nội bộ an toàn.
 * Kiểm tra vai trò ở frontend chỉ để dẫn đường UI; API backend luôn là nơi thực thi phân quyền thật.
 */
export function ProtectedRoute({
  children,
  requiredRole,
  unauthorizedRedirectTo = null,
  unauthorizedNotice = 'Bạn không có quyền truy cập trang này.',
}) {
  const { isAuthenticated, isInitializing, user, accessToken } = useAuth();
  const location = useLocation();

  // Chờ khởi tạo phiên nếu AuthContext đang xác thực bất đồng bộ để tránh chuyển hướng sớm
  if (isInitializing) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 16px' }} aria-busy="true">
        <Spin size="large" />
      </div>
    );
  }

  if (!isAuthenticated) {
    const requestedPath = `${location.pathname}${location.search}${location.hash}`;
    const safeRedirect = sanitizeRedirectPath(requestedPath, '/');
    const loginTarget =
      safeRedirect && safeRedirect !== '/'
        ? `/login?redirect=${encodeURIComponent(safeRedirect)}`
        : '/login';

    return <Navigate to={loginTarget} replace />;
  }

  // Kiểm tra vai trò theo user.roles trong AuthContext (và claim role trong JWT nếu cần).
  if (requiredRole && !hasUserRole(user, requiredRole, accessToken)) {
    if (unauthorizedRedirectTo) {
      return (
        <Navigate
          to={unauthorizedRedirectTo}
          replace
          state={{ accessDeniedNotice: unauthorizedNotice }}
        />
      );
    }

    const roleLabel = { Admin: 'quản trị viên', Customer: 'khách hàng' }[requiredRole];
    return <Result status="403" title="Không có quyền truy cập"
      subTitle={roleLabel ? `Trang này dành cho tài khoản ${roleLabel}.` : 'Vai trò hiện tại không có quyền truy cập trang này.'}
      extra={<Link to="/" className="mb-btn mb-btn--primary">Về trang chủ</Link>} />;
  }
  return children;
}
