import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Result, Skeleton, message } from 'antd';
import { Link, useParams } from 'react-router-dom';
import { cancelBooking, getBookingDetail } from '../api/bookingApi';
import { useCountdown } from '../hooks/useCountdown';
import {
  getCurrentAuthSessionGen,
  invalidateAuthSession,
  readAuthSession,
} from '../utils/authStorage';
import { formatVietnamDateTime } from '../utils/dateTime';
import { extractApiErrorMessage } from '../utils/errorHelpers';
import { isRequestCanceled } from '../utils/movieHelpers';
import { formatSeatCode, formatSeatPriceVnd } from '../utils/seatHelpers';
import './BookingDetailPage.css';

const MAX_TIMEOUT_MS = 2147483647;

const BOOKING_STATUS_META = new Map([
  ['Pending', { label: 'Chờ thanh toán', className: 'pending' }],
  ['Paid', { label: 'Đã thanh toán', className: 'paid' }],
  ['Cancelled', { label: 'Đã hủy', className: 'cancelled' }],
  ['Expired', { label: 'Đã hết hạn', className: 'expired' }],
]);

function BackArrowIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function WarningAlertIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

/**
 * Ưu tiên để interceptor tập trung của axiosClient xử lý 401.
 * Chỉ fallback vô hiệu hóa phiên nếu 401 thuộc đúng phiên hiện hành
 * (khớp _authSessionGen và _authToken gắn trên request), tuyệt đối không làm mất phiên mới.
 */
function handleUnauthorizedError(error, capturedSessionGen) {
  if (error?._sessionInvalidatedByInterceptor) {
    return;
  }

  const currentGen = getCurrentAuthSessionGen();
  if (currentGen !== capturedSessionGen) {
    return;
  }

  const reqGen = error?.config?._authSessionGen;
  const reqToken = error?.config?._authToken;
  const currentSession = readAuthSession({ notify: false });

  if (
    typeof reqGen === 'number' &&
    typeof reqToken === 'string' &&
    reqGen === currentGen &&
    currentSession?.accessToken === reqToken
  ) {
    invalidateAuthSession({
      reason: 'unauthorized',
      expectedGen: reqGen,
      expectedToken: reqToken,
    });
  }
}

function BookingDetailContent({ bookingId }) {
  const [messageApi, messageContextHolder] = message.useMessage();
  const [reloadSeq, setReloadSeq] = useState(0);
  const [state, setState] = useState({
    loading: true,
    booking: null,
    syncVersion: 0,
    errorStatus: null,
    errorMessage: null,
  });

  const [isSyncingStatus, setIsSyncingStatus] = useState(false);
  const [syncError, setSyncError] = useState(null);

  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState(null);

  const [liveShowtimePassed, setLiveShowtimePassed] = useState({
    token: '',
    passed: false,
  });

  const isMountedRef = useRef(true);
  const activeBookingIdRef = useRef(bookingId);
  const fetchSeqRef = useRef(0);
  const activeFetchControllerRef = useRef(null);
  const syncInFlightRef = useRef(false);
  const cancelSeqRef = useRef(0);
  const cancellingRef = useRef(false);
  const activeCancelControllerRef = useRef(null);

  useEffect(() => {
    activeBookingIdRef.current = bookingId;
  }, [bookingId]);

  // Theo dõi vòng đời mount/unmount để hủy mọi request đang chạy và chặn setState sau unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      fetchSeqRef.current += 1;
      cancelSeqRef.current += 1;
      syncInFlightRef.current = false;
      cancellingRef.current = false;
      if (activeFetchControllerRef.current) {
        activeFetchControllerRef.current.abort();
        activeFetchControllerRef.current = null;
      }
      if (activeCancelControllerRef.current) {
        activeCancelControllerRef.current.abort();
        activeCancelControllerRef.current = null;
      }
    };
  }, []);

  // Tải chi tiết đơn ban đầu hoặc khi người dùng bấm "Thử lại" từ màn hình lỗi toàn trang
  useEffect(() => {
    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
    }

    const controller = new AbortController();
    activeFetchControllerRef.current = controller;
    const seq = fetchSeqRef.current + 1;
    fetchSeqRef.current = seq;
    const capturedBookingId = bookingId;
    const capturedSessionGen = getCurrentAuthSessionGen();

    getBookingDetail(capturedBookingId, { signal: controller.signal })
      .then((data) => {
        if (
          !isMountedRef.current ||
          controller.signal.aborted ||
          seq !== fetchSeqRef.current ||
          activeBookingIdRef.current !== capturedBookingId ||
          getCurrentAuthSessionGen() !== capturedSessionGen
        ) {
          return;
        }

        setState((prev) => ({
          loading: false,
          booking: data,
          syncVersion: prev.syncVersion + 1,
          errorStatus: null,
          errorMessage: null,
        }));
        setIsSyncingStatus(false);
        setSyncError(null);
      })
      .catch((error) => {
        if (
          !isMountedRef.current ||
          isRequestCanceled(error, controller.signal) ||
          seq !== fetchSeqRef.current ||
          activeBookingIdRef.current !== capturedBookingId
        ) {
          return;
        }

        const status = error?.response?.status ?? null;
        if (status === 401) {
          handleUnauthorizedError(error, capturedSessionGen);
          return;
        }

        if (getCurrentAuthSessionGen() !== capturedSessionGen) {
          return;
        }

        setState((prev) => ({
          loading: false,
          booking: null,
          syncVersion: prev.syncVersion,
          errorStatus: status,
          errorMessage: extractApiErrorMessage(
            error,
            'Không thể tải chi tiết đơn đặt vé. Vui lòng thử lại.'
          ),
        }));
      })
      .finally(() => {
        if (activeFetchControllerRef.current === controller) {
          activeFetchControllerRef.current = null;
        }
      });

    return () => {
      fetchSeqRef.current += 1;
      controller.abort();
    };
  }, [bookingId, reloadSeq]);

  /**
   * Đồng bộ lại trạng thái đơn từ Backend (GET /api/bookings/{id}).
   * Truyền { force: true } sau khi POST cancel trả 204/409 hoặc khi người dùng bấm thử lại
   * để đảm bảo hủy GET cũ và luôn lấy dữ liệu mới nhất.
   */
  const syncBookingFromServer = useCallback(
    async ({ force = false } = {}) => {
      if (!isMountedRef.current) {
        return;
      }

      if (!force && (syncInFlightRef.current || cancellingRef.current)) {
        return;
      }

      if (activeFetchControllerRef.current) {
        activeFetchControllerRef.current.abort();
        activeFetchControllerRef.current = null;
      }

      const controller = new AbortController();
      activeFetchControllerRef.current = controller;
      const seq = fetchSeqRef.current + 1;
      fetchSeqRef.current = seq;
      const capturedBookingId = bookingId;
      const capturedSessionGen = getCurrentAuthSessionGen();

      syncInFlightRef.current = true;
      setIsSyncingStatus(true);
      setSyncError(null);

      try {
        const data = await getBookingDetail(capturedBookingId, {
          signal: controller.signal,
        });

        if (
          !isMountedRef.current ||
          controller.signal.aborted ||
          seq !== fetchSeqRef.current ||
          activeBookingIdRef.current !== capturedBookingId ||
          getCurrentAuthSessionGen() !== capturedSessionGen
        ) {
          return;
        }

        setState((prev) => ({
          loading: false,
          booking: data,
          syncVersion: prev.syncVersion + 1,
          errorStatus: null,
          errorMessage: null,
        }));
        setSyncError(null);

        // Đóng hộp thoại xác nhận hủy nếu đơn không còn Pending (ví dụ đã Expired trên server)
        if (data?.status !== 'Pending') {
          setCancelModalOpen(false);
          setCancelError(null);
        }
      } catch (error) {
        if (
          !isMountedRef.current ||
          isRequestCanceled(error, controller.signal) ||
          seq !== fetchSeqRef.current ||
          activeBookingIdRef.current !== capturedBookingId
        ) {
          return;
        }

        const status = error?.response?.status ?? null;

        if (status === 401) {
          handleUnauthorizedError(error, capturedSessionGen);
          return;
        }

        if (getCurrentAuthSessionGen() !== capturedSessionGen) {
          return;
        }

        if (status === 404 || status === 403) {
          setCancelModalOpen(false);
          setState((prev) => ({
            loading: false,
            booking: null,
            syncVersion: prev.syncVersion,
            errorStatus: status,
            errorMessage: extractApiErrorMessage(error),
          }));
          return;
        }

        setSyncError(
          extractApiErrorMessage(
            error,
            'Không thể kiểm tra lại trạng thái đơn từ máy chủ. Vui lòng thử lại.'
          )
        );
      } finally {
        if (activeFetchControllerRef.current === controller) {
          activeFetchControllerRef.current = null;
        }
        // Chỉ request GET mới nhất mới được giải phóng khóa đồng bộ
        if (seq === fetchSeqRef.current) {
          syncInFlightRef.current = false;
          if (isMountedRef.current) {
            setIsSyncingStatus(false);
          }
        }
      }
    },
    [bookingId]
  );

  const handleCountdownExpire = useCallback(() => {
    if (cancellingRef.current || syncInFlightRef.current) {
      return;
    }
    syncBookingFromServer();
  }, [syncBookingFromServer]);

  const handleManualSyncRetry = useCallback(() => {
    syncBookingFromServer({ force: true });
  }, [syncBookingFromServer]);

  const handleInitialRetry = useCallback(() => {
    setState((prev) => ({
      ...prev,
      loading: true,
      errorStatus: null,
      errorMessage: null,
    }));
    setReloadSeq((prev) => prev + 1);
  }, []);

  const booking = state.booking;
  const isPending = booking?.status === 'Pending';

  const countdown = useCountdown({
    expiresAt: booking?.expiresAt,
    serverTime: booking?.serverTime,
    onExpire: handleCountdownExpire,
    enabled: Boolean(isPending),
    syncKey: state.syncVersion,
    scopeKey: bookingId,
  });

  // Kiểm tra suất chiếu đã bắt đầu/đã qua hay chưa dựa trên startTime và serverTime
  const startTimeMs = booking?.startTime ? Date.parse(booking.startTime) : NaN;
  const serverTimeMs = booking?.serverTime
    ? Date.parse(booking.serverTime)
    : NaN;
  const showtimeToken = booking
    ? `${booking.startTime || ''}|${booking.serverTime || ''}|${state.syncVersion}`
    : '';
  const initialShowtimePassed =
    !Number.isFinite(startTimeMs) ||
    (Number.isFinite(serverTimeMs) && startTimeMs <= serverTimeMs);

  // Lập lịch kiểm tra suất chiếu tới giờ bắt đầu, kiểm tra lại startTime thực tế khi vượt mốc 2147483647 ms
  useEffect(() => {
    if (!booking || initialShowtimePassed || !Number.isFinite(startTimeMs)) {
      return undefined;
    }

    const offset = Number.isFinite(serverTimeMs)
      ? serverTimeMs - Date.now()
      : 0;
    let timerId = null;
    let cancelled = false;

    const scheduleCheck = () => {
      if (cancelled || !isMountedRef.current) {
        return;
      }

      const remainingUntilStartMs = startTimeMs - (Date.now() + offset);
      const delayMs =
        remainingUntilStartMs <= 0
          ? 0
          : Math.min(remainingUntilStartMs, MAX_TIMEOUT_MS);

      timerId = window.setTimeout(() => {
        if (cancelled || !isMountedRef.current) {
          return;
        }

        if (Date.now() + offset >= startTimeMs) {
          setLiveShowtimePassed({
            token: showtimeToken,
            passed: true,
          });
        } else {
          scheduleCheck();
        }
      }, delayMs);
    };

    scheduleCheck();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [
    booking,
    initialShowtimePassed,
    startTimeMs,
    serverTimeMs,
    showtimeToken,
  ]);

  const isShowtimePast =
    initialShowtimePassed ||
    (liveShowtimePassed.token === showtimeToken && liveShowtimePassed.passed);

  const handleOpenCancelModal = useCallback(() => {
    if (cancellingRef.current || syncInFlightRef.current) {
      return;
    }
    setCancelError(null);
    setCancelModalOpen(true);
  }, []);

  const handleCloseCancelModal = useCallback(() => {
    if (cancellingRef.current) {
      return;
    }
    setCancelModalOpen(false);
    setCancelError(null);
  }, []);

  /**
   * Xử lý xác nhận hủy đơn (POST /api/bookings/{id}/cancel).
   * Vô hiệu hóa/hủy GET cũ trước khi gửi POST và luôn buộc GET mới sau 204/409 để lấy trạng thái thật.
   */
  const handleConfirmCancel = useCallback(async () => {
    if (
      cancellingRef.current ||
      syncInFlightRef.current ||
      !isMountedRef.current
    ) {
      return;
    }

    // Vô hiệu hóa mọi GET cũ đang chạy để response cũ không ghi đè dữ liệu sau khi hủy
    fetchSeqRef.current += 1;
    syncInFlightRef.current = false;
    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
      activeFetchControllerRef.current = null;
    }
    setIsSyncingStatus(false);

    const cancelSeq = cancelSeqRef.current + 1;
    cancelSeqRef.current = cancelSeq;
    cancellingRef.current = true;
    setIsCancelling(true);
    setCancelError(null);

    const controller = new AbortController();
    activeCancelControllerRef.current = controller;
    const capturedBookingId = bookingId;
    const capturedSessionGen = getCurrentAuthSessionGen();

    try {
      await cancelBooking(capturedBookingId, { signal: controller.signal });

      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        cancelSeq !== cancelSeqRef.current ||
        activeBookingIdRef.current !== capturedBookingId ||
        getCurrentAuthSessionGen() !== capturedSessionGen
      ) {
        return;
      }

      setCancelModalOpen(false);
      setCancelError(null);
      messageApi.success('Đã hủy đơn đặt vé thành công.');
      await syncBookingFromServer({ force: true });
    } catch (error) {
      if (
        !isMountedRef.current ||
        isRequestCanceled(error, controller.signal) ||
        cancelSeq !== cancelSeqRef.current ||
        activeBookingIdRef.current !== capturedBookingId
      ) {
        return;
      }

      const status = error?.response?.status ?? null;

      if (status === 401) {
        setCancelModalOpen(false);
        handleUnauthorizedError(error, capturedSessionGen);
        return;
      }

      if (getCurrentAuthSessionGen() !== capturedSessionGen) {
        return;
      }

      if (status === 404) {
        setCancelModalOpen(false);
        setCancelError(null);
        setState((prev) => ({
          loading: false,
          booking: null,
          syncVersion: prev.syncVersion,
          errorStatus: 404,
          errorMessage: extractApiErrorMessage(error),
        }));
        return;
      }

      if (status === 409) {
        setCancelModalOpen(false);
        setCancelError(null);
        messageApi.warning(
          extractApiErrorMessage(
            error,
            'Đơn đặt vé không còn ở trạng thái có thể hủy. Đang cập nhật trạng thái mới nhất.'
          )
        );
        await syncBookingFromServer({ force: true });
        return;
      }

      setCancelError(
        extractApiErrorMessage(
          error,
          'Không thể hủy đơn đặt vé. Vui lòng thử lại.'
        )
      );
    } finally {
      if (activeCancelControllerRef.current === controller) {
        activeCancelControllerRef.current = null;
      }
      if (cancelSeq === cancelSeqRef.current) {
        cancellingRef.current = false;
        if (isMountedRef.current) {
          setIsCancelling(false);
        }
      }
    }
  }, [bookingId, messageApi, syncBookingFromServer]);

  if (state.loading) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-detail-nav">
          <Link to="/" className="mb-back-link">
            <BackArrowIcon />
            <span>Về trang chủ</span>
          </Link>
        </div>

        <section className="mb-surface mb-booking-card" aria-busy="true">
          <Skeleton active paragraph={{ rows: 7 }} />
        </section>
      </div>
    );
  }

  if (state.errorStatus === 404) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-state-box mb-surface">
          <Result
            status="404"
            title="Không tìm thấy đơn đặt vé"
            subTitle="Đơn đặt vé không tồn tại hoặc không thuộc tài khoản của bạn."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về trang chủ
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (state.errorStatus === 403) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-state-box mb-surface">
          <Result
            status="403"
            title="Không có quyền truy cập"
            subTitle="Bạn không có quyền xem thông tin đơn đặt vé này."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về trang chủ
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (state.errorMessage || !booking) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-detail-nav">
          <Link to="/" className="mb-back-link">
            <BackArrowIcon />
            <span>Về trang chủ</span>
          </Link>
        </div>

        <div className="mb-state-box mb-surface" role="alert">
          <Alert
            type="error"
            showIcon
            title="Không thể tải chi tiết đơn đặt vé"
            description={state.errorMessage || 'Đã xảy ra lỗi ngoài ý muốn.'}
            action={
              <Button type="primary" onClick={handleInitialRetry}>
                Thử lại
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const statusMeta = BOOKING_STATUS_META.get(booking.status) ?? {
    label: booking.status || 'Không xác định',
    className: 'cancelled',
  };
  const seats = Array.isArray(booking.seats) ? booking.seats : [];
  const isCancelledOrExpired =
    booking.status === 'Cancelled' || booking.status === 'Expired';

  // Chỉ sử dụng showtimeId nếu API trả về hợp lệ, tuyệt đối không suy đoán từ bookingId/seatId
  const reliableShowtimeId =
    Number.isInteger(booking.showtimeId) && booking.showtimeId > 0
      ? booking.showtimeId
      : null;

  return (
    <div className="mb-booking-detail">
      {messageContextHolder}

      <div className="mb-detail-nav">
        <Link to="/" className="mb-back-link">
          <BackArrowIcon />
          <span>Về danh sách phim</span>
        </Link>
      </div>

      <section
        className="mb-surface mb-booking-card"
        aria-labelledby="booking-detail-code"
      >
        <div className="mb-booking-card__top">
          <div>
            <span className="mb-booking-card__code-label">Mã đặt vé</span>
            <h1 id="booking-detail-code" className="mb-booking-card__code">
              {booking.bookingCode}
            </h1>
          </div>

          <span
            className={`mb-booking-status mb-booking-status--${statusMeta.className}`}
          >
            {statusMeta.label}
          </span>
        </div>

        {/* Vùng đếm ngược khi đơn đang Pending */}
        {isPending && (
          <div className="mb-booking-pending-section">
            {/* Thông báo cho trình đọc màn hình chỉ tại mốc 5 phút và 1 phút */}
            <div className="sr-only" aria-live="polite" aria-atomic="true">
              {countdown.liveAnnouncement}
            </div>

            {!countdown.isValid ? (
              <Alert
                type="warning"
                showIcon
                title="Không xác định được thời gian giữ ghế còn lại"
                description="Dữ liệu thời gian từ máy chủ không hợp lệ. Bạn vẫn có thể kiểm tra lại trạng thái đơn bên dưới."
                action={
                  <Button
                    onClick={handleManualSyncRetry}
                    loading={isSyncingStatus}
                  >
                    Kiểm tra lại
                  </Button>
                }
              />
            ) : (
              <div
                className={
                  countdown.isWarning || countdown.isExpired
                    ? 'mb-countdown mb-countdown--warning'
                    : 'mb-countdown'
                }
              >
                <div className="mb-countdown__left">
                  <span className="mb-countdown__icon" aria-hidden="true">
                    {countdown.isWarning || countdown.isExpired ? (
                      <WarningAlertIcon />
                    ) : (
                      <ClockIcon />
                    )}
                  </span>

                  <div className="mb-countdown__text">
                    <span className="mb-countdown__label">
                      {isSyncingStatus
                        ? 'Đang xác nhận trạng thái đơn...'
                        : countdown.isExpired
                          ? 'Đang chờ xác minh trạng thái đơn'
                          : countdown.isWarning
                            ? 'Sắp hết thời gian giữ ghế!'
                            : 'Thời gian giữ ghế còn lại'}
                    </span>
                    <span className="mb-countdown__hint">
                      {countdown.isExpired
                        ? 'Thời gian giữ ghế đã chạm mốc 00:00. Hệ thống đang chờ máy chủ xác nhận.'
                        : `Giữ ghế đến ${formatVietnamDateTime(booking.expiresAt)}`}
                    </span>
                  </div>
                </div>

                <time
                  className="mb-countdown__timer"
                  dateTime={`PT${countdown.remainingSeconds}S`}
                  aria-label={`Thời gian giữ ghế còn lại ${countdown.formatted}`}
                >
                  {countdown.formatted}
                </time>
              </div>
            )}

            {syncError && (
              <div role="alert">
                <Alert
                  type="error"
                  showIcon
                  title="Không thể đồng bộ trạng thái đơn"
                  description={syncError}
                  action={
                    <Button
                      type="primary"
                      size="small"
                      onClick={handleManualSyncRetry}
                      loading={isSyncingStatus}
                    >
                      Thử lại
                    </Button>
                  }
                />
              </div>
            )}

            {!syncError &&
              countdown.isValid &&
              countdown.isExpired &&
              !isSyncingStatus && (
                <Alert
                  type="warning"
                  showIcon
                  title="Đang chờ xác minh trạng thái từ máy chủ"
                  description="Thời gian giữ ghế đã kết thúc nhưng máy chủ vẫn ghi nhận đơn ở trạng thái chờ. Bạn có thể bấm thử lại để kiểm tra trạng thái mới nhất."
                  action={
                    <Button size="small" onClick={handleManualSyncRetry}>
                      Thử lại
                    </Button>
                  }
                />
              )}
          </div>
        )}

        {booking.status === 'Expired' && (
          <Alert
            type="warning"
            showIcon
            title="Đã hết hạn"
            description="Đơn đặt vé đã hết thời gian giữ ghế (10 phút) và các ghế đã được nhả lại."
          />
        )}

        {booking.status === 'Cancelled' && (
          <Alert
            type="info"
            showIcon
            title="Đơn đặt vé đã bị hủy"
            description="Đơn đặt vé này đã được hủy và các ghế đã được nhả."
          />
        )}

        {booking.status === 'Paid' && (
          <Alert
            type="success"
            showIcon
            title="Đã thanh toán"
            description="Đơn đặt vé của bạn đã được thanh toán thành công."
          />
        )}

        <dl className="mb-booking-info-grid">
          <div className="mb-booking-info-item">
            <dt>Phim</dt>
            <dd>{booking.movieTitle}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Rạp chiếu</dt>
            <dd>{booking.cinemaName}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Phòng chiếu</dt>
            <dd>Phòng {booking.roomName}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Ngày giờ chiếu</dt>
            <dd>{formatVietnamDateTime(booking.startTime)}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Thời điểm hết hạn giữ ghế</dt>
            <dd>{formatVietnamDateTime(booking.expiresAt)}</dd>
          </div>

          <div className="mb-booking-info-item">
            <dt>Trạng thái đơn</dt>
            <dd>{statusMeta.label}</dd>
          </div>
        </dl>

        <div className="mb-booking-seats">
          <h2 className="mb-booking-seats__title">
            Danh sách ghế ({seats.length} ghế)
          </h2>

          <ul className="mb-booking-seats__list">
            {seats.map((seat) => (
              <li key={seat.seatId} className="mb-booking-seats__item">
                <span className="mb-booking-seats__label">
                  Ghế {formatSeatCode(seat)}
                </span>
                <span className="mb-booking-seats__price">
                  {formatSeatPriceVnd(seat.price)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mb-booking-total">
          <span className="mb-booking-total__label">Tổng tiền thanh toán</span>
          <strong className="mb-booking-total__value">
            {formatSeatPriceVnd(booking.totalAmount)}
          </strong>
        </div>

        {/* Ghi chú khi đơn Cancelled/Expired không thể điều hướng thẳng về sơ đồ ghế */}
        {isCancelledOrExpired && (
          <div className="mb-booking-reselect-note">
            {isShowtimePast ? (
              <Alert
                type="info"
                showIcon
                title="Suất chiếu đã qua"
                description="Suất chiếu này đã bắt đầu hoặc đã kết thúc nên không thể chọn lại ghế."
              />
            ) : !reliableShowtimeId ? (
              <Alert
                type="info"
                showIcon
                title="Chưa có liên kết trực tiếp tới suất chiếu"
                description="Dữ liệu chi tiết đơn hiện chưa bao gồm mã suất chiếu. Vui lòng quay về danh sách phim để chọn lại suất chiếu và ghế ngồi."
              />
            ) : null}
          </div>
        )}

        <div className="mb-booking-actions">
          {isPending && (
            <>
              <div className="mb-booking-pay-wrap">
                <Button type="primary" size="large" disabled>
                  Thanh toán
                </Button>
                <span className="mb-booking-soon-badge">Sắp có</span>
              </div>

              <Button
                danger
                size="large"
                onClick={handleOpenCancelModal}
                disabled={isCancelling || isSyncingStatus}
              >
                Hủy đơn
              </Button>
            </>
          )}

          {isCancelledOrExpired && !isShowtimePast && reliableShowtimeId && (
            <Link
              to={`/showtimes/${reliableShowtimeId}/seats`}
              className="mb-btn mb-btn--primary"
            >
              Chọn lại ghế
            </Link>
          )}

          {isCancelledOrExpired && !isShowtimePast && !reliableShowtimeId && (
            <Link to="/" className="mb-btn mb-btn--primary">
              Về danh sách phim để chọn lại
            </Link>
          )}

          {isCancelledOrExpired && isShowtimePast && (
            <Link to="/" className="mb-btn mb-btn--primary">
              Về danh sách phim
            </Link>
          )}

          {(!isCancelledOrExpired || (!isShowtimePast && reliableShowtimeId)) && (
            <Link to="/" className="mb-btn mb-btn--secondary">
              Khám phá phim khác
            </Link>
          )}
        </div>
      </section>

      <Modal
        title="Xác nhận hủy đơn đặt vé"
        open={cancelModalOpen}
        onCancel={handleCloseCancelModal}
        maskClosable={!isCancelling}
        closable={!isCancelling}
        keyboard={!isCancelling}
        footer={[
          <Button
            key="keep"
            onClick={handleCloseCancelModal}
            disabled={isCancelling}
          >
            Giữ lại đơn
          </Button>,
          <Button
            key="confirm"
            type="primary"
            danger
            loading={isCancelling}
            disabled={isCancelling || isSyncingStatus}
            onClick={handleConfirmCancel}
          >
            Xác nhận hủy đơn
          </Button>,
        ]}
      >
        <div className="mb-cancel-modal-body">
          <p className="mb-cancel-modal-body__text">
            Bạn có chắc muốn hủy đơn <strong>{booking.bookingCode}</strong> không?
            Các ghế đang giữ sẽ được nhả ngay lập tức để người khác có thể đặt.
          </p>

          {cancelError && (
            <Alert type="error" showIcon title={cancelError} />
          )}
        </div>
      </Modal>
    </div>
  );
}

/**
 * Trang chi tiết đơn đặt vé (/bookings/:id) — yêu cầu đăng nhập qua ProtectedRoute.
 * Hoạt động độc lập khi F5 hoặc truy cập trực tiếp bằng URL.
 */
export function BookingDetailPage() {
  const { id } = useParams();
  const isValidId = typeof id === 'string' && /^\d+$/.test(id) && Number(id) > 0;

  if (!isValidId) {
    return (
      <div className="mb-booking-detail">
        <div className="mb-state-box mb-surface">
          <Result
            status="404"
            title="Mã đơn đặt vé không hợp lệ"
            subTitle="Đường dẫn đơn đặt vé không đúng định dạng hoặc không tồn tại."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về trang chủ
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  return <BookingDetailContent key={id} bookingId={Number(id)} />;
}
