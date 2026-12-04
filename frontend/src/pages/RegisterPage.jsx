import { useRef, useState } from 'react';
import { Alert, Button, Form, Input } from 'antd';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { extractApiErrorMessages } from '../utils/errorHelpers';
import { sanitizeRedirectPath } from '../utils/redirect';
import './AuthPages.css';

/**
 * Trang đăng ký (/register).
 * Trường xác nhận mật khẩu chỉ kiểm tra ở frontend, không gửi về backend.
 * Đăng ký thành công tự động lưu JWT và đăng nhập người dùng.
 */
export function RegisterPage() {
  const { isAuthenticated, register } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const rawRedirect = searchParams.get('redirect');
  const safeRedirect = sanitizeRedirectPath(rawRedirect, '/');
  const hasExplicitRedirect = Boolean(rawRedirect && safeRedirect !== '/');

  const [submitting, setSubmitting] = useState(false);
  const [errorMessages, setErrorMessages] = useState([]);
  const errorBoxRef = useRef(null);

  if (isAuthenticated) {
    return <Navigate to={safeRedirect} replace />;
  }

  const loginHref = hasExplicitRedirect
    ? `/login?redirect=${encodeURIComponent(safeRedirect)}`
    : '/login';

  const handleSubmit = async (values) => {
    if (submitting) {
      return;
    }

    setSubmitting(true);
    setErrorMessages([]);

    try {
      await register({
        fullName: values.fullName.trim(),
        email: values.email.trim(),
        password: values.password,
      });
      navigate(safeRedirect, { replace: true });
    } catch (error) {
      const messages = extractApiErrorMessages(
        error,
        'Đăng ký thất bại. Vui lòng kiểm tra lại thông tin.'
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
      <section className="mb-auth-card mb-surface" aria-labelledby="register-heading">
        <div className="mb-auth-card__header">
          <h1 id="register-heading" className="mb-auth-card__title">
            Đăng ký tài khoản
          </h1>
          <p className="mb-auth-card__subtitle">
            Tạo tài khoản MovieBooking để giữ ghế nhanh chóng và theo dõi đơn đặt vé.
          </p>
        </div>

        {errorMessages.length > 0 && (
          <div ref={errorBoxRef} tabIndex={-1} role="alert" aria-live="assertive">
            <Alert
              type="error"
              showIcon
              title="Không thể hoàn tất đăng ký"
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
            name="fullName"
            label="Họ và tên"
            rules={[
              {
                required: true,
                whitespace: true,
                message: 'Vui lòng nhập họ và tên.',
              },
              { max: 100, message: 'Họ và tên không vượt quá 100 ký tự.' },
            ]}
          >
            <Input
              placeholder="Nguyễn Văn A"
              autoComplete="name"
              maxLength={100}
              size="large"
            />
          </Form.Item>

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
            extra="Từ 8–100 ký tự, gồm chữ hoa, chữ thường, chữ số và ký tự đặc biệt."
            rules={[
              { required: true, message: 'Vui lòng nhập mật khẩu.' },
              { min: 8, message: 'Mật khẩu phải có ít nhất 8 ký tự.' },
              { max: 100, message: 'Mật khẩu không vượt quá 100 ký tự.' },
            ]}
          >
            <Input.Password
              placeholder="Tạo mật khẩu mạnh"
              autoComplete="new-password"
              maxLength={100}
              size="large"
            />
          </Form.Item>

          <Form.Item
            name="confirmPassword"
            label="Xác nhận mật khẩu"
            dependencies={['password']}
            rules={[
              { required: true, message: 'Vui lòng nhập lại mật khẩu.' },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('password') === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error('Mật khẩu xác nhận không khớp.')
                  );
                },
              }),
            ]}
          >
            <Input.Password
              placeholder="Nhập lại mật khẩu"
              autoComplete="new-password"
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
              {submitting ? 'Đang tạo tài khoản...' : 'Đăng ký'}
            </Button>
          </Form.Item>
        </Form>

        <div className="mb-auth-card__footer">
          <span>Đã có tài khoản?</span>
          <Link to={loginHref} className="mb-auth-card__link">
            Đăng nhập
          </Link>
        </div>
      </section>
    </div>
  );
}
