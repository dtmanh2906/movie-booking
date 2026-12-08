import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { ConfigProvider } from 'antd';
import viVN from 'antd/locale/vi_VN';
import { getAntdTheme } from './themeConfig';
import { readThemePreference } from '../utils/themePreference';

const THEME_STORAGE_KEY = 'theme';

const ThemeContext = createContext(null);

function detectSystemTheme() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInitialTheme() {
  try {
    return readThemePreference(localStorage);
  } catch {
    // Bỏ qua lỗi đọc localStorage ở trình duyệt chế độ riêng tư
  }

  return 'system';
}

function persistUserTheme(mode) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Không làm gián đoạn giao diện nếu trình duyệt chặn ghi localStorage
  }
}

export function ThemeProvider({ children }) {
  const [themePreference, setThemeModeState] = useState(getInitialTheme);
  const subscribe = useCallback((onChange) => {
    if (themePreference !== 'system' || typeof window.matchMedia !== 'function') return () => {};
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [themePreference]);
  const systemTheme = useSyncExternalStore(subscribe, detectSystemTheme, () => 'light');
  const themeMode = themePreference === 'system' ? systemTheme : themePreference;

  // Chỉ đồng bộ DOM theo state, không tự ý ghi System Theme vào localStorage
  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', themeMode);
    document.documentElement.style.colorScheme = themeMode;
  }, [themeMode]);

  const setThemeMode = (nextMode) => {
    if (!['light', 'dark', 'system'].includes(nextMode)) {
      return;
    }
    persistUserTheme(nextMode);
    setThemeModeState(nextMode);
  };

  const toggleTheme = () => {
    const nextMode = themeMode === 'dark' ? 'light' : 'dark';
    persistUserTheme(nextMode);
    setThemeModeState(nextMode);
  };

  return (
    <ThemeContext.Provider value={{ themeMode, themePreference, setThemeMode, toggleTheme }}>
      <ConfigProvider locale={viVN} theme={getAntdTheme(themeMode)}>{children}</ConfigProvider>
    </ThemeContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme phải được sử dụng bên trong ThemeProvider.');
  }
  return context;
}
