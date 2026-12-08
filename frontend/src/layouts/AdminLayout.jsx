import { useMemo, useState, useSyncExternalStore } from 'react';
import { Button, ConfigProvider, Drawer, Layout, Menu, Tag, Tooltip, message } from 'antd';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { ThemeToggle } from '../components/ThemeToggle';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../styles/ThemeContext';
import './AdminLayout.css';

const { Header, Sider, Content } = Layout;

const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

function subscribeDesktopMedia(callback) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mediaQuery.addEventListener('change', callback);
  return () => mediaQuery.removeEventListener('change', callback);
}

function getIsDesktopSnapshot() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function FilmIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M7 3v18" />
      <path d="M17 3v18" />
      <path d="M3 8h4" />
      <path d="M3 16h4" />
      <path d="M17 8h4" />
      <path d="M17 16h4" />
      <path d="M3 12h18" />
    </svg>
  );
}

function CalendarClockIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M16 2v4" />
      <path d="M8 2v4" />
      <path d="M3 10h18" />
      <path d="M12 14v3l2 1" />
    </svg>
  );
}

function SidebarToggleIcon({ collapsed }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
      {collapsed ? <path d="m14 9 3 3-3 3" /> : <path d="m16 9-3 3 3 3" />}
    </svg>
  );
}

function StorefrontIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

const ADMIN_MENU_ITEMS = [
  {
    key: '/admin/movies',
    icon: <FilmIcon />,
    label: 'Quản lý phim',
  },
  {
    key: '/admin/showtimes',
    icon: <CalendarClockIcon />,
    label: 'Quản lý suất chiếu',
  },
];

/**
 * Khung giao diện quản trị (AdminLayout):
 * Sidebar thu gọn được trên Desktop, Drawer trên Tablet/Mobile,
 * Header hiển thị tài khoản Admin, chuyển sáng/tối, nút về trang khách và đăng xuất.
 */
export function AdminLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { themeMode } = useTheme();
  const [messageApi, contextHolder] = message.useMessage();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  // Giới hạn token Menu trong phạm vi AdminLayout để giữ tương phản >= 4.5:1 cả Sáng/Tối
  // (chữ/icon selected dùng --spotlight-text trên --spotlight-bg thay vì đỏ #E50914 trên nền đỏ sẫm).
  const adminMenuTheme = useMemo(() => {
    const isDark = themeMode === 'dark';
    return {
      components: {
        Menu: {
          itemColor: isDark ? '#D1D5DB' : '#374151',
          itemHoverColor: isDark ? '#F5F5F5' : '#111318',
          itemHoverBg: isDark ? '#252833' : '#EEF1F7',
          itemActiveBg: isDark ? '#252833' : '#EEF1F7',
          itemSelectedColor: isDark ? '#FFD6D9' : '#99050D',
          itemSelectedBg: isDark ? '#3D1218' : '#FDECEE',
        },
      },
    };
  }, [themeMode]);

  const isDesktop = useSyncExternalStore(
    subscribeDesktopMedia,
    getIsDesktopSnapshot,
    () => true
  );

  const selectedKey = location.pathname.startsWith('/admin/showtimes')
    ? '/admin/showtimes'
    : location.pathname.startsWith('/admin/movies')
      ? '/admin/movies'
      : '';

  const pageTitle =
    selectedKey === '/admin/showtimes'
      ? 'Quản lý suất chiếu'
      : selectedKey === '/admin/movies'
        ? 'Quản lý phim'
        : 'Khu vực quản trị';

  const displayName = user?.fullName || user?.email || 'Quản trị viên';
  const displayEmail = user?.email || '';

  const handleMenuClick = ({ key }) => {
    navigate(key);
    if (!isDesktop) {
      setMobileDrawerOpen(false);
    }
  };

  const handleToggleSidebar = () => {
    if (isDesktop) {
      setCollapsed((prev) => !prev);
    } else {
      setMobileDrawerOpen((prev) => !prev);
    }
  };

  const handleLogout = () => {
    const result = logout();
    if (result && !result.storageCleared && result.warning) {
      messageApi.warning(result.warning);
    }
  };

  const sidebarContent = (
    <div className="mb-admin-sider__inner">
      <div className="mb-admin-sider__brand">
        <Link
          to="/admin/movies"
          className="mb-admin-sider__brand-link"
          aria-label="Trang quản trị MovieBooking"
          onClick={() => setMobileDrawerOpen(false)}
        >
          {collapsed && isDesktop ? (
            <span className="mb-admin-sider__monogram" aria-hidden="true">
              MB
            </span>
          ) : (
            <div className="mb-admin-sider__brand-stack">
              <BrandLogo compact />
              <span className="mb-admin-sider__badge">QUẢN TRỊ VIÊN</span>
            </div>
          )}
        </Link>
      </div>

      <ConfigProvider theme={adminMenuTheme}>
        <Menu
          mode="inline"
          selectedKeys={selectedKey ? [selectedKey] : []}
          items={ADMIN_MENU_ITEMS}
          onClick={handleMenuClick}
          className="mb-admin-menu"
          aria-label="Điều hướng quản trị"
        />
      </ConfigProvider>
    </div>
  );

  return (
    <Layout className="mb-admin-layout">
      {contextHolder}
      <a href="#admin-main-content" className="skip-link">
        Chuyển tới nội dung quản trị
      </a>

      {isDesktop ? (
        <Sider
          collapsible
          collapsed={collapsed}
          onCollapse={setCollapsed}
          trigger={null}
          width={248}
          collapsedWidth={76}
          className="mb-admin-sider"
        >
          {sidebarContent}
        </Sider>
      ) : (
        <Drawer
          placement="left"
          open={mobileDrawerOpen}
          onClose={() => setMobileDrawerOpen(false)}
          size={260}
          styles={{ body: { padding: 0 } }}
          title="Menu quản trị"
          className="mb-admin-drawer"
        >
          {sidebarContent}
        </Drawer>
      )}

      <Layout className="mb-admin-main-shell">
        <Header className="mb-admin-header">
          <div className="mb-admin-header__left">
            <Tooltip
              title={
                isDesktop
                  ? collapsed
                    ? 'Mở rộng thanh bên'
                    : 'Thu gọn thanh bên'
                  : 'Mở menu điều hướng'
              }
            >
              <Button
                type="default"
                onClick={handleToggleSidebar}
                icon={<SidebarToggleIcon collapsed={isDesktop ? collapsed : true} />}
                aria-label={
                  isDesktop
                    ? collapsed
                      ? 'Mở rộng thanh bên'
                      : 'Thu gọn thanh bên'
                    : 'Mở menu quản trị'
                }
                aria-expanded={isDesktop ? !collapsed : mobileDrawerOpen}
                className="mb-admin-header__toggle"
              />
            </Tooltip>

            <div className="mb-admin-header__heading">
              <span className="mb-admin-header__eyebrow">MovieBooking Admin</span>
              <span className="mb-admin-header__title">{pageTitle}</span>
            </div>
          </div>

          <div className="mb-admin-header__right">
            <Link
              to="/"
              className="mb-btn mb-btn--secondary mb-admin-header__customer-link"
              aria-label="Về trang khách hàng"
            >
              <StorefrontIcon />
              <span>Trang khách hàng</span>
            </Link>

            <ThemeToggle />

            <div className="mb-admin-account" title={displayEmail || displayName}>
              <div className="mb-admin-account__meta">
                <span className="mb-admin-account__name">{displayName}</span>
                {displayEmail && displayEmail !== displayName && (
                  <span className="mb-admin-account__email">{displayEmail}</span>
                )}
              </div>
              <Tag color="red" className="mb-admin-account__role">
                Admin
              </Tag>
            </div>

            <Button
              type="default"
              onClick={handleLogout}
              className="mb-admin-header__logout"
            >
              Đăng xuất
            </Button>
          </div>
        </Header>

        <Content id="admin-main-content" className="mb-admin-content" tabIndex={-1}>
          <div className="mb-admin-content__inner">
            <Outlet />
          </div>
        </Content>
      </Layout>
    </Layout>
  );
}
