import { useRef, useState } from 'react';
import { Alert, Button, Form, Input } from 'antd';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { extractApiErrorMessages } from '../utils/errorHelpers';
import { sanitizeRedirectPath } from '../utils/redirect';
import './AuthPages.css';

/**
 * Trang đăng nhập (/login) hỗ trợ tham số redirect nội bộ an toàn
 * và hiển thị thông báo lỗi tiếng Việt từ backend.
 */
export function LoginPage() {
  const { isAuthenticated, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const rawRedirect = searchParams.get('redirect');
  const safeRedirect = sanitizeRedirectPath(rawRedirect, '/');
  const hasExplicitRedirect = Boolean(rawRedirect && safeRedirect !== '/');

  const [submitting, setSubmitting] = useState(false);
  const [errorMessages, setErrorMessages] = useState([]);
  const errorBoxRef = useRef(null);

  const authNotice =
    typeof location.state?.authNotice === 'string'
      ? location.state.authNotice
      : null;

  if (isAuthenticated) {
    return <Navigate to={safeRedirect} replace />;
  }

  const registerHref = hasExplicitRedirect
    ? `/register?redirect=${encodeURIComponent(safeRedirect)}`
    : '/register';

  const handleSubmit = async (values) => {
    if (submitting) {
      return;
    }

    setSubmitting(true);
    setErrorMessages([]);

    try {
      await login({
        email: values.email.trim(),
        password: values.password,
      });
      navigate(safeRedirect, { replace: true });
    } catch (error) {
      const messages = extractApiErrorMessages(
        error,
        'Đăng nhập thất bại. Vui lòng kiểm tra lại thông tin.'
      );
      setErrorMessages(messages);
      window.requestAnimationFrame(() => {
        errorBoxRef.current?.focus();
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mb-auth-shell">
      <section className="mb-auth-card mb-surface" aria-labelledby="login-heading">
        <div className="mb-auth-card__header">
          <h1 id="login-heading" className="mb-auth-card__title">
            Đăng nhập
          </h1>
          <p className="mb-auth-card__subtitle">
            Đăng nhập tài khoản MovieBooking để đặt vé và xem chi tiết đơn hàng của bạn.
          </p>
        </div>

        {authNotice && errorMessages.length === 0 && (
          <Alert type="info" showIcon title={authNotice} />
        )}

        {errorMessages.length > 0 && (
          <div ref={errorBoxRef} tabIndex={-1} role="alert" aria-live="assertive">
            <Alert
              type="error"
              showIcon
              title="Không thể đăng nhập"
              description={
                errorMessages.length === 1 ? (
                  errorMessages[0]
                ) : (
                  <ul className="mb-auth-error-list">
                    {errorMessages.map((msg) => (
                      <li key={msg}>{msg}</li>
                    ))}
                  </ul>
                )
              }
            />
          </div>
        )}

        <Form
          layout="vertical"
          onFinish={handleSubmit}
          className="mb-auth-form"
          requiredMark={false}
          disabled={submitting}
        >
          <Form.Item
            name="email"
            label="Email"
            rules={[
              { required: true, message: 'Vui lòng nhập email.' },
              { type: 'email', message: 'Email không đúng định dạng.' },
              { max: 100, message: 'Email không vượt quá 100 ký tự.' },
            ]}
          >
            <Input
              type="email"
              placeholder="name@example.com"
              autoComplete="email"
              maxLength={100}
              size="large"
            />
          </Form.Item>

          <Form.Item
            name="password"
            label="Mật khẩu"
            rules={[{ required: true, message: 'Vui lòng nhập mật khẩu.' }]}
          >
            <Input.Password
              placeholder="Nhập mật khẩu của bạn"
              autoComplete="current-password"
              maxLength={100}
              size="large"
            />
          </Form.Item>

          <Form.Item className="mb-auth-submit-item">
            <Button
              type="primary"
              htmlType="submit"
              loading={submitting}
              className="mb-auth-submit-btn"
              size="large"
            >
              {submitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
            </Button>
          </Form.Item>
        </Form>

        <div className="mb-auth-card__footer">
          <span>Chưa có tài khoản?</span>
          <Link to={registerHref} className="mb-auth-card__link">
            Đăng ký ngay
          </Link>
        </div>
      </section>
    </div>
  );
}
