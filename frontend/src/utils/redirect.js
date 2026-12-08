const INTERNAL_ORIGIN = 'https://moviebooking.local';

function hasControlCharsOrBackslash(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
}

function isAuthLoopPath(pathname) {
  const normalized = pathname.replace(/\/+$/, '').toLowerCase();
  return (
    normalized === '/login' ||
    normalized === '/register' ||
    normalized.startsWith('/login/') ||
    normalized.startsWith('/register/')
  );
}

/**
 * Kiểm tra đường dẫn chuyển hướng nội bộ trước và sau chuẩn hóa để chống Open Redirect
 * và tránh vòng lặp về trang đăng nhập/đăng ký (kể cả biến thể mã hóa hoặc dấu gạch chéo).
 */
export function sanitizeRedirectPath(rawRedirect, fallback = '/') {
  if (typeof rawRedirect !== 'string' || hasControlCharsOrBackslash(rawRedirect)) {
    return fallback;
  }

  const trimmed = rawRedirect.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\')
  ) {
    return fallback;
  }

  let parsed;
  try {
    parsed = new URL(trimmed, INTERNAL_ORIGIN);
  } catch {
    return fallback;
  }

  if (parsed.origin !== INTERNAL_ORIGIN) {
    return fallback;
  }

  // Kiểm tra sau khi chuẩn hóa dot-segments (/x/..//evil.example -> //evil.example)
  if (
    !parsed.pathname.startsWith('/') ||
    parsed.pathname.startsWith('//') ||
    hasControlCharsOrBackslash(parsed.pathname)
  ) {
    return fallback;
  }

  // Giải mã pathname để chặn các biến thể như /%6cogin hoặc /%2f/evil.example
  let decodedPathname;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return fallback;
  }

  if (
    hasControlCharsOrBackslash(decodedPathname) ||
    decodedPathname.startsWith('//') ||
    /%2f|%5c/i.test(parsed.pathname)
  ) {
    return fallback;
  }

  if (isAuthLoopPath(parsed.pathname) || isAuthLoopPath(decodedPathname)) {
    return fallback;
  }

  // Không chuyển query có chữ ký thanh toán sang route đăng nhập/đăng ký.
  if (decodedPathname.replace(/\/+$/, '').toLowerCase() === '/payment/result') {
    return '/my-tickets';
  }

  const finalPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  if (
    !finalPath.startsWith('/') ||
    finalPath.startsWith('//') ||
    hasControlCharsOrBackslash(finalPath)
  ) {
    return fallback;
  }

  return finalPath;
}
