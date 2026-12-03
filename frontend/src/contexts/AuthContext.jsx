import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  getMe,
  login as loginApi,
  register as registerApi,
} from '../api/authApi';
import {
  clearAuthSession,
  getCurrentAuthSessionGen,
  invalidateAuthSession,
  isAuthSessionExpired,
  readAuthSession,
  subscribeAuthSession,
  writeAuthSession,
} from '../utils/authStorage';
import { isRequestCanceled } from '../utils/movieHelpers';

const AuthContext = createContext(null);
const MAX_TIMEOUT_MS = 2147483647;

/**
 * AuthProvider đồng bộ trực tiếp với nguồn trạng thái tập trung trong authStorage,
 * bảo đảm mọi đường dẫn logout / expiry / 401 luôn nhất quán với Axios.
 */
export function AuthProvider({ children }) {
  const [authState, setAuthState] = useState(() => ({
    session: readAuthSession({ notify: false }),
    sessionGen: getCurrentAuthSessionGen(),
  }));

  const authStateRef = useRef(authState);
  useEffect(() => {
    authStateRef.current = authState;
  }, [authState]);

  const logout = useCallback(() => {
    return clearAuthSession();
  }, []);

  // Lắng nghe mọi thay đổi từ authStorage (login, logout, expiry trong readAuthSession, 401 interceptor)
  useEffect(() => {
    const unsubscribe = subscribeAuthSession((snapshot) => {
      setAuthState({
        session: snapshot.session,
        sessionGen: snapshot.sessionGen,
      });
    });

    // Đồng bộ nếu một child effect đã thay đổi trạng thái phiên trước khi AuthProvider effect chạy
    const latestGen = getCurrentAuthSessionGen();
    if (latestGen !== authStateRef.current.sessionGen) {
      const latestSession = readAuthSession({ notify: false });
      const syncedGen = getCurrentAuthSessionGen();
      queueMicrotask(() => {
        if (getCurrentAuthSessionGen() === syncedGen) {
          setAuthState({
            session: latestSession,
            sessionGen: syncedGen,
          });
        }
      });
    }

    return unsubscribe;
  }, []);

  const activeAccessToken = authState.session?.accessToken ?? null;
  const activeExpiresAt = authState.session?.expiresAt ?? null;
  const activeSessionGen = authState.sessionGen;

  // Tự động vô hiệu hóa phiên khi token chạm mốc expiresAt từ backend (đúng thế hệ & token)
  useEffect(() => {
    if (!activeExpiresAt || !activeAccessToken) {
      return undefined;
    }

    const expiresMs = Date.parse(activeExpiresAt);
    const remainingMs = Number.isNaN(expiresMs) ? 0 : expiresMs - Date.now();
    const timeoutMs =
      remainingMs <= 0 ? 0 : Math.min(remainingMs, MAX_TIMEOUT_MS);

    const timerId = window.setTimeout(() => {
      if (
        getCurrentAuthSessionGen() === activeSessionGen &&
        isAuthSessionExpired(activeExpiresAt)
      ) {
        invalidateAuthSession({
          reason: 'expired',
          expectedGen: activeSessionGen,
          expectedToken: activeAccessToken,
        });
      }
    }, timeoutMs);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [activeExpiresAt, activeAccessToken, activeSessionGen]);

  // Đồng bộ thông tin người dùng với GET /api/auth/me khi khôi phục/thay đổi phiên
  useEffect(() => {
    if (!activeAccessToken) {
      return undefined;
    }

    const controller = new AbortController();
    const tokenAtStart = activeAccessToken;
    const genAtStart = activeSessionGen;

    getMe({ signal: controller.signal })
      .then((userDto) => {
        if (controller.signal.aborted || !userDto) {
          return;
        }

        // Chỉ cập nhật nếu vẫn đang giữ đúng thế hệ phiên và token lúc gửi yêu cầu
        const current = authStateRef.current;
        if (
          !current.session ||
          current.sessionGen !== genAtStart ||
          getCurrentAuthSessionGen() !== genAtStart ||
          current.session.accessToken !== tokenAtStart
        ) {
          return;
        }

        writeAuthSession(
          {
            accessToken: current.session.accessToken,
            expiresAt: current.session.expiresAt,
            user: userDto,
          },
          { preserveGeneration: true }
        );
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal)) {
          return;
        }
        // Lỗi 401 đúng phiên đã được interceptor vô hiệu hóa và đồng bộ qua subscribeAuthSession
      });

    return () => {
      controller.abort();
    };
  }, [activeAccessToken, activeSessionGen]);

  const login = useCallback(async (credentials) => {
    const authResponse = await loginApi(credentials);
    const writeResult = writeAuthSession(authResponse);
    if (!writeResult.ok) {
      const err = new Error(writeResult.error);
      err.userMessage = writeResult.error;
      throw err;
    }
    return writeResult.session;
  }, []);

  const register = useCallback(async (payload) => {
    const authResponse = await registerApi(payload);
    const writeResult = writeAuthSession(authResponse);
    if (!writeResult.ok) {
      const err = new Error(writeResult.error);
      err.userMessage = writeResult.error;
      throw err;
    }
    return writeResult.session;
  }, []);

  const { session, sessionGen } = authState;
  const isAuthenticated = Boolean(
    session?.accessToken &&
      session?.user &&
      !isAuthSessionExpired(session?.expiresAt)
  );

  const value = useMemo(
    () => ({
      user: isAuthenticated ? session.user : null,
      accessToken: isAuthenticated ? session.accessToken : null,
      expiresAt: isAuthenticated ? session.expiresAt : null,
      sessionGen,
      isAuthenticated,
      isInitializing: false,
      login,
      register,
      logout,
    }),
    [isAuthenticated, session, sessionGen, login, register, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth phải được sử dụng bên trong AuthProvider.');
  }
  return context;
}
