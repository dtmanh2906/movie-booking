import { useEffect, useRef, useState } from 'react';

/**
 * Chuyển đổi chuỗi ISO / Date / timestamp sang mili-giây hợp lệ, hoặc NaN nếu không hợp lệ.
 */
function parseTimestampMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : NaN;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }

  if (typeof value !== 'string' || !value.trim()) {
    return NaN;
  }

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Định dạng số giây không âm sang chuỗi mm:ss.
 */
export function formatCountdownMmSs(totalSeconds) {
  const safeSeconds =
    typeof totalSeconds === 'number' && Number.isFinite(totalSeconds)
      ? Math.max(0, Math.floor(totalSeconds))
      : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Custom hook đếm ngược đồng bộ theo thời gian máy chủ (expiresAt & serverTime).
 * Hỗ trợ cả chữ ký đối số vị trí (expiresAt, serverTime, onExpire)
 * lẫn object ({ expiresAt, serverTime, onExpire, enabled, syncKey, scopeKey }).
 *
 * - Tính offset = Date.parse(serverTime) - Date.now() một lần mỗi lần đồng bộ dữ liệu.
 * - Mỗi giây tính thời gian còn lại theo mốc hết hạn tuyệt đối, không trừ dần state.
 * - Không tạo lại timer khi callback onExpire thay đổi.
 * - Đối chiếu một lần với backend khi Pending nhưng thời gian ban đầu bằng 0 (chống lặp StrictMode/resync).
 * - Phát aria-live một lần khi mở trang dưới/bằng 60s (> 0) hoặc khi chạm mốc 5 phút / 1 phút.
 */
export function useCountdown(expiresAtOrOptions, serverTimeArg, onExpireArg) {
  const isOptionsObject =
    expiresAtOrOptions !== null &&
    typeof expiresAtOrOptions === 'object' &&
    !Array.isArray(expiresAtOrOptions) &&
    !(expiresAtOrOptions instanceof Date);

  const expiresAt = isOptionsObject
    ? expiresAtOrOptions.expiresAt
    : expiresAtOrOptions;
  const serverTime = isOptionsObject
    ? expiresAtOrOptions.serverTime
    : serverTimeArg;
  const onExpire = isOptionsObject ? expiresAtOrOptions.onExpire : onExpireArg;
  const enabled = isOptionsObject ? expiresAtOrOptions.enabled !== false : true;
  const syncKey = isOptionsObject ? (expiresAtOrOptions.syncKey ?? 0) : 0;
  const scopeKey = isOptionsObject ? String(expiresAtOrOptions.scopeKey ?? '') : '';

  const expiresAtMs = parseTimestampMs(expiresAt);
  const serverTimeMs = parseTimestampMs(serverTime);
  const isValid =
    enabled && Number.isFinite(expiresAtMs) && Number.isFinite(serverTimeMs);

  // Tại thời điểm đồng bộ dữ liệu: Date.now() + offset === serverTimeMs (thuần khiết khi render)
  const initialRemainingSeconds = isValid
    ? Math.max(0, Math.ceil((expiresAtMs - serverTimeMs) / 1000))
    : 0;

  const activeSyncToken = isValid
    ? `${scopeKey}|${expiresAtMs}|${serverTimeMs}|${syncKey}`
    : 'disabled-or-invalid';

  // Khóa theo booking + expiresAt (không phụ thuộc serverTime hay syncVersion) để chống lặp khi resync
  const milestoneScopeKey = isValid ? `${scopeKey}|${expiresAtMs}` : '';

  const [tickState, setTickState] = useState({
    syncToken: activeSyncToken,
    seconds: initialRemainingSeconds,
  });

  const [announcementState, setAnnouncementState] = useState({
    scope: milestoneScopeKey,
    message: '',
  });

  // Giữ tham chiếu callback mới nhất để không phải hủy/tạo lại interval khi callback đổi
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  // Guard chống gọi lặp onExpire khi Pending + remaining = 0 trong StrictMode hoặc resync cùng expiresAt
  const zeroExpireTriggeredRef = useRef('');
  // Guard chống lặp aria-live tại mốc 5 phút và 1 phút cho cùng (booking, expiresAt)
  const announcedMilestonesRef = useRef({
    scope: '',
    fiveMin: false,
    oneMin: false,
  });

  useEffect(() => {
    if (!isValid) {
      return undefined;
    }

    if (announcedMilestonesRef.current.scope !== milestoneScopeKey) {
      announcedMilestonesRef.current = {
        scope: milestoneScopeKey,
        fiveMin: initialRemainingSeconds < 300,
        oneMin: false,
      };
    }

    // Trường hợp dữ liệu ban đầu Pending nhưng đã hết hạn (remainingSeconds === 0):
    // Đối chiếu một lần với backend qua setTimeout(0) để StrictMode không bắn 2 lần
    // và không lặp lại khi server trả về cùng expiresAt.
    if (initialRemainingSeconds <= 0) {
      if (zeroExpireTriggeredRef.current === milestoneScopeKey) {
        return undefined;
      }

      const syncTimerId = window.setTimeout(() => {
        if (zeroExpireTriggeredRef.current === milestoneScopeKey) {
          return;
        }
        zeroExpireTriggeredRef.current = milestoneScopeKey;
        onExpireRef.current?.();
      }, 0);

      return () => {
        window.clearTimeout(syncTimerId);
      };
    }

    let initialLiveTimerId = null;

    // Khi mở trang với thời gian còn lại <= 60s và > 0: phát thông báo aria-live đúng một lần
    if (
      initialRemainingSeconds <= 60 &&
      !announcedMilestonesRef.current.oneMin
    ) {
      const initialSecondsAtMount = initialRemainingSeconds;
      initialLiveTimerId = window.setTimeout(() => {
        if (announcedMilestonesRef.current.scope !== milestoneScopeKey) {
          announcedMilestonesRef.current = {
            scope: milestoneScopeKey,
            fiveMin: true,
            oneMin: false,
          };
        }
        if (announcedMilestonesRef.current.oneMin) {
          return;
        }
        announcedMilestonesRef.current.oneMin = true;
        announcedMilestonesRef.current.fiveMin = true;
        setAnnouncementState({
          scope: milestoneScopeKey,
          message:
            initialSecondsAtMount === 60
              ? 'Cảnh báo: Chỉ còn 1 phút để hoàn tất thanh toán trước khi ghế được nhả.'
              : 'Cảnh báo: Chỉ còn dưới 1 phút để hoàn tất thanh toán trước khi ghế được nhả.',
        });
      }, 0);
    }

    // Tính chênh lệch đồng hồ server - client đúng một lần cho mỗi lần đồng bộ dữ liệu
    const offset = serverTimeMs - Date.now();
    let expiredCalled = false;

    const intervalId = window.setInterval(() => {
      const remainingMs = expiresAtMs - (Date.now() + offset);
      const nextSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

      setTickState({
        syncToken: activeSyncToken,
        seconds: nextSeconds,
      });

      if (announcedMilestonesRef.current.scope !== milestoneScopeKey) {
        announcedMilestonesRef.current = {
          scope: milestoneScopeKey,
          fiveMin: false,
          oneMin: false,
        };
      }

      if (
        !announcedMilestonesRef.current.oneMin &&
        nextSeconds <= 60 &&
        nextSeconds > 0
      ) {
        announcedMilestonesRef.current.oneMin = true;
        announcedMilestonesRef.current.fiveMin = true;
        setAnnouncementState({
          scope: milestoneScopeKey,
          message:
            nextSeconds === 60
              ? 'Cảnh báo: Chỉ còn 1 phút để hoàn tất thanh toán trước khi ghế được nhả.'
              : 'Cảnh báo: Chỉ còn dưới 1 phút để hoàn tất thanh toán trước khi ghế được nhả.',
        });
      } else if (
        !announcedMilestonesRef.current.fiveMin &&
        nextSeconds <= 300 &&
        nextSeconds > 60
      ) {
        announcedMilestonesRef.current.fiveMin = true;
        setAnnouncementState({
          scope: milestoneScopeKey,
          message: 'Còn 5 phút để hoàn tất thanh toán trước khi ghế được nhả.',
        });
      }

      if (nextSeconds <= 0 && !expiredCalled) {
        expiredCalled = true;
        window.clearInterval(intervalId);
        if (zeroExpireTriggeredRef.current !== milestoneScopeKey) {
          zeroExpireTriggeredRef.current = milestoneScopeKey;
          onExpireRef.current?.();
        }
      }
    }, 1000);

    return () => {
      if (initialLiveTimerId !== null) {
        window.clearTimeout(initialLiveTimerId);
      }
      window.clearInterval(intervalId);
    };
  }, [
    isValid,
    expiresAtMs,
    serverTimeMs,
    initialRemainingSeconds,
    activeSyncToken,
    milestoneScopeKey,
  ]);

  const remainingSeconds = !isValid
    ? 0
    : tickState.syncToken === activeSyncToken
      ? tickState.seconds
      : initialRemainingSeconds;

  const liveAnnouncement =
    isValid && announcementState.scope === milestoneScopeKey
      ? announcementState.message
      : '';

  return {
    remainingSeconds,
    formatted: formatCountdownMmSs(remainingSeconds),
    isWarning: isValid && remainingSeconds > 0 && remainingSeconds < 60,
    isExpired: isValid && remainingSeconds <= 0,
    isValid,
    liveAnnouncement,
  };
}
