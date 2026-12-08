export function readThemePreference(storage) {
  try {
    const current = storage.getItem('theme');
    if (['light', 'dark', 'system'].includes(current)) return current;
    const previous = storage.getItem('moviebooking-theme');
    if (['light', 'dark'].includes(previous)) return previous;
  } catch {
    // Storage có thể bị chặn; giao diện vẫn theo hệ thống.
  }
  return 'system';
}
