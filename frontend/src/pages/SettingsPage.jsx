import { Radio } from 'antd';
import { useTheme } from '../styles/ThemeContext';
import './CustomerPages.css';

export function SettingsPage() {
  const { themePreference, themeMode, setThemeMode } = useTheme();
  return (
    <section className="mb-customer-page" aria-labelledby="settings-title">
      <h1 id="settings-title">Cài đặt</h1>
      <div className="mb-surface mb-customer-panel">
        <h2 id="theme-label">Giao diện</h2>
        <p className="mb-customer-intro">Chọn giao diện phù hợp hoặc tự động đổi theo thiết bị của bạn.</p>
        <Radio.Group className="mb-theme-options" aria-labelledby="theme-label" name="theme"
          value={themePreference} onChange={(event) => setThemeMode(event.target.value)}
          options={[{ value: 'light', label: 'Sáng' }, { value: 'dark', label: 'Tối' },
            { value: 'system', label: 'Theo hệ thống' }]} />
        <p role="status" aria-live="polite">Đang hiển thị giao diện {themeMode === 'dark' ? 'tối' : 'sáng'}.</p>
      </div>
    </section>
  );
}
