// Lưu phiên xác thực trong sessionStorage (không dùng localStorage cho JWT, không lưu mật khẩu)
export const AUTH_STORAGE_KEY = 'moviebooking_auth_session';

// Trạng thái phiên tập trung trong bộ nhớ cho lần chạy hiện tại:
// giúp đồng bộ tức thì giữa authStorage, Axios interceptor và AuthContext,
// kể cả khi trình duyệt chặn hoặc làm lỗi thao tác xóa/đọc sessionStorage.
let authSessionGeneration = 1;
let inMemorySession = null;
let lastInvalidation = null;
const invalidatedTokens = new Set();
const sessionListeners = new Set();

function notifySessionListeners(snapshot) {
  sessionListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // Không để lỗi ở một subscriber làm gián đoạn quá trình đồng bộ phiên
    }
  });
}

/**
 * Đăng ký lắng nghe mọi thay đổi/vô hiệu hóa phiên từ authStorage.
 */
export function subscribeAuthSession(listener) {
  if (typeof listener !== 'function') {
    return () => {};
  }
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

/**
 * Lấy thế hệ phiên xác thực hiện hành.
 */
export function getCurrentAuthSessionGen() {
  return authSessionGeneration;
}

/**
 * Lấy thông tin lần vô hiệu hóa phiên gần nhất (logout / expired / unauthorized).
 */
export function getLastAuthInvalidation() {
  return lastInvalidation;
}

/**
 * Truy cập window.sessionStorage bên trong try/catch để tránh crash SecurityError
 * khi trình duyệt chặn storage.
 */
function getSafeSessionStorage() {
  try {
    if (typeof window === 'undefined') {
      return null;
    }
    return window.sessionStorage || null;
  } catch {
    return null;
  }
}

/**
 * Kiểm tra thời điểm hết hạn token (UTC ISO từ backend).
 */
export function isAuthSessionExpired(expiresAt) {
  if (typeof expiresAt !== 'string' || !expiresAt.trim()) {
    return true;
  }

  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) {
    return true;
  }

  return expiresMs <= Date.now();
}

function normalizeStoredUser(user) {
  if (!user || typeof user !== 'object') {
    return null;
  }

  const email = typeof user.email === 'string' ? user.email.trim() : '';
  const fullName =
    typeof user.fullName === 'string' ? user.fullName.trim() : '';

  if (!email && !fullName) {
    return null;
  }

  return {
    id: typeof user.id === 'number' ? user.id : null,
    fullName,
    email,
    roles: Array.isArray(user.roles)
      ? user.roles.filter((role) => typeof role === 'string')
      : [],
  };
}

function parseSessionPayload(raw) {
  if (typeof raw !== 'string' || !raw) {
    return { valid: false, expired: false, session: null, token: null };
  }

  try {
    const parsed = JSON.parse(raw);
    const accessToken =
      typeof parsed?.accessToken === 'string' ? parsed.accessToken.trim() : '';
    const expiresAt =
      typeof parsed?.expiresAt === 'string' ? parsed.expiresAt.trim() : '';
    const user = normalizeStoredUser(parsed?.user);

    if (!accessToken || !user) {
      return { valid: false, expired: false, session: null, token: accessToken || null };
    }

    if (isAuthSessionExpired(expiresAt)) {
      return { valid: false, expired: true, session: null, token: accessToken };
    }

    return {
      valid: true,
      expired: false,
      session: { accessToken, expiresAt, user },
      token: accessToken,
    };
  } catch {
    return { valid: false, expired: false, session: null, token: null };
  }
}

function tryRemoveStorageItem(storage) {
  if (!storage) {
    return false;
  }

  try {
    storage.removeItem(AUTH_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Vô hiệu hóa phiên hiện hành một cách tập trung và idempotent.
 * - Vô hiệu hóa token trong bộ nhớ ngay cả khi removeItem thất bại.
 * - Đồng bộ AuthContext qua sessionListeners.
 */
export function invalidateAuthSession({
  reason = 'logout',
  expectedGen,
  expectedToken,
  notify = true,
} = {}) {
  if (typeof expectedGen === 'number' && expectedGen !== authSessionGeneration) {
    return {
      invalidated: false,
      sessionGen: authSessionGeneration,
      storageCleared: true,
      warning: null,
    };
  }

  const currentToken = inMemorySession?.accessToken ?? null;
  if (expectedToken && currentToken && currentToken !== expectedToken) {
    return {
      invalidated: false,
      sessionGen: authSessionGeneration,
      storageCleared: true,
      warning: null,
    };
  }

  const tokenToBlacklist = currentToken || expectedToken || null;
  if (tokenToBlacklist) {
    invalidatedTokens.add(tokenToBlacklist);
  }

  const fromGen = authSessionGeneration;
  authSessionGeneration += 1;
  inMemorySession = null;

  lastInvalidation = {
    reason,
    fromGen,
    atGen: authSessionGeneration,
    token: tokenToBlacklist,
  };

  const storage = getSafeSessionStorage();
  const storageCleared = tryRemoveStorageItem(storage);
  const warning =
    !storageCleared && storage
      ? 'Đã đăng xuất khỏi phiên hiện tại, nhưng trình duyệt không cho phép xóa dữ liệu khỏi sessionStorage.'
      : null;

  if (notify) {
    notifySessionListeners({
      session: null,
      sessionGen: authSessionGeneration,
      reason,
      fromGen,
      storageCleared,
      warning,
    });
  }

  return {
    invalidated: true,
    sessionGen: authSessionGeneration,
    storageCleared,
    warning,
  };
}

/**
 * Đọc và xác thực phiên đăng nhập từ sessionStorage.
 * Không chấp nhận token đã bị vô hiệu hóa trong bộ nhớ và đồng bộ ngay khi phát hiện hết hạn/lỗi.
 */
export function readAuthSession(options = {}) {
  const { notify = true } = options;
  const storage = getSafeSessionStorage();

  if (!storage) {
    if (inMemorySession) {
      invalidateAuthSession({
        reason: 'storage_error',
        expectedGen: authSessionGeneration,
        notify,
      });
    }
    return null;
  }

  let raw;
  try {
    raw = storage.getItem(AUTH_STORAGE_KEY);
  } catch {
    if (inMemorySession) {
      invalidateAuthSession({
        reason: 'storage_error',
        expectedGen: authSessionGeneration,
        notify,
      });
    }
    return null;
  }

  if (!raw) {
    if (inMemorySession) {
      invalidateAuthSession({
        reason: 'logout',
        expectedGen: authSessionGeneration,
        notify,
      });
    }
    return null;
  }

  const parsed = parseSessionPayload(raw);

  // Chặn tuyệt đối token đã bị logout/vô hiệu hóa nếu removeItem trước đó thất bại
  if (parsed.token && invalidatedTokens.has(parsed.token)) {
    tryRemoveStorageItem(storage);
    return null;
  }

  if (!parsed.valid) {
    if (parsed.expired) {
      invalidateAuthSession({
        reason: 'expired',
        expectedGen: inMemorySession ? authSessionGeneration : undefined,
        expectedToken: parsed.token || undefined,
        notify,
      });
    } else {
      invalidateAuthSession({
        reason: 'corrupted',
        notify,
      });
    }
    return null;
  }

  inMemorySession = parsed.session;
  return parsed.session;
}

/**
 * Lưu thông tin phiên đăng nhập vào sessionStorage và xác minh đọc lại ngay sau khi ghi.
 * Trả về { ok: true, session, sessionGen } hoặc { ok: false, error } nếu ghi/đọc xác minh thất bại.
 */
export function writeAuthSession(authResponse, options = {}) {
  const { preserveGeneration = false } = options;
  const accessToken =
    typeof authResponse?.accessToken === 'string'
      ? authResponse.accessToken.trim()
      : '';
  const expiresAt =
    typeof authResponse?.expiresAt === 'string'
      ? authResponse.expiresAt.trim()
      : '';
  const user = normalizeStoredUser(authResponse?.user);

  if (!accessToken || !user || isAuthSessionExpired(expiresAt)) {
    return {
      ok: false,
      session: null,
      sessionGen: authSessionGeneration,
      error: 'Phản hồi xác thực từ máy chủ không hợp lệ hoặc đã hết hạn.',
    };
  }

  const storage = getSafeSessionStorage();
  if (!storage) {
    return {
      ok: false,
      session: null,
      sessionGen: authSessionGeneration,
      error:
        'Trình duyệt đang chặn sessionStorage nên không thể lưu phiên đăng nhập.',
    };
  }

  const payload = {
    accessToken,
    expiresAt,
    user,
  };
  const serialized = JSON.stringify(payload);

  try {
    storage.setItem(AUTH_STORAGE_KEY, serialized);
  } catch {
    return {
      ok: false,
      session: null,
      sessionGen: authSessionGeneration,
      error:
        'Không thể lưu phiên đăng nhập do trình duyệt chặn hoặc đầy sessionStorage.',
    };
  }

  // Xác minh có thể đọc lại được đúng token từ sessionStorage để Axios và AuthContext không lệch nhau.
  // Nếu xác minh thất bại (kể cả khi removeItem lỗi), vô hiệu hóa token vừa ghi trong bộ nhớ.
  const handleWriteVerificationFailure = (errorMessage) => {
    invalidatedTokens.add(accessToken);
    tryRemoveStorageItem(storage);

    if (inMemorySession) {
      invalidateAuthSession({
        reason: 'storage_error',
        expectedGen: authSessionGeneration,
        expectedToken: inMemorySession.accessToken,
      });
    }

    return {
      ok: false,
      session: null,
      sessionGen: authSessionGeneration,
      error: errorMessage,
    };
  };

  let readBackRaw;
  try {
    readBackRaw = storage.getItem(AUTH_STORAGE_KEY);
  } catch {
    return handleWriteVerificationFailure(
      'Không thể xác minh phiên đăng nhập vừa lưu do trình duyệt chặn đọc sessionStorage.'
    );
  }

  const verified = parseSessionPayload(readBackRaw);
  if (!verified.valid || verified.session?.accessToken !== accessToken) {
    if (verified.token && verified.token !== inMemorySession?.accessToken) {
      invalidatedTokens.add(verified.token);
    }
    return handleWriteVerificationFailure(
      'Dữ liệu phiên đăng nhập trong sessionStorage không thể xác minh sau khi lưu.'
    );
  }

  invalidatedTokens.delete(accessToken);
  inMemorySession = verified.session;

  if (!preserveGeneration) {
    authSessionGeneration += 1;
    lastInvalidation = null;
  }

  notifySessionListeners({
    session: inMemorySession,
    sessionGen: authSessionGeneration,
    reason: 'login',
    fromGen: authSessionGeneration,
    storageCleared: true,
    warning: null,
  });

  return {
    ok: true,
    session: inMemorySession,
    sessionGen: authSessionGeneration,
    error: null,
  };
}

/**
 * Xóa phiên đăng nhập và vô hiệu hóa token trong bộ nhớ.
 */
export function clearAuthSession() {
  return invalidateAuthSession({ reason: 'logout' });
}
