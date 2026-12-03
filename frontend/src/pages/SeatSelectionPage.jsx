import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Result, Skeleton, message } from 'antd';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { createBooking, getShowtimeSeats } from '../api/bookingApi';
import { BookingSummary } from '../components/seat-map/BookingSummary';
import { SeatMap } from '../components/seat-map/SeatMap';
import '../components/seat-map/SeatMap.css';
import { useAuth } from '../contexts/AuthContext';
import {
  getCurrentAuthSessionGen,
  getLastAuthInvalidation,
  invalidateAuthSession,
  readAuthSession,
} from '../utils/authStorage';
import { formatVietnamDateTime } from '../utils/dateTime';
import {
  extractApiErrorMessage,
  isNetworkOrTimeoutError,
} from '../utils/errorHelpers';
import { isRequestCanceled } from '../utils/movieHelpers';
import {
  MAX_SEATS_PER_BOOKING,
  formatSeatCode,
  groupSeatsByRow,
} from '../utils/seatHelpers';

const POLL_INTERVAL_MS = 15000;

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

function SeatSelectionContent({ showtimeId }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [messageApi, contextHolder] = message.useMessage();

  const showtimeMeta = location.state?.showtimeMeta ?? null;
  const backUrl = showtimeMeta?.movieSlug
    ? `/movies/${encodeURIComponent(showtimeMeta.movieSlug)}`
    : '/';

  const [seatMap, setSeatMap] = useState(null);
  const [selectedSeatIds, setSelectedSeatIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [pollWarning, setPollWarning] = useState(null);
  const [bookingNotice, setBookingNotice] = useState(null);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const isMountedRef = useRef(true);
  const activeShowtimeIdRef = useRef(showtimeId);
  const seatMapRef = useRef(seatMap);
  const notFoundRef = useRef(notFound);
  const selectedSeatIdsRef = useRef(selectedSeatIds);
  const submittingRef = useRef(submitting);
  const requestSeqRef = useRef(0);
  const activeFetchControllerRef = useRef(null);
  const activeFetchModeRef = useRef(null);
  const postSeqRef = useRef(0);
  const activePostControllerRef = useRef(null);
  const pollTimerRef = useRef(null);
  const fetchSeatMapRef = useRef(null);
  const scheduleNextPollRef = useRef(null);

  useEffect(() => {
    activeShowtimeIdRef.current = showtimeId;
  }, [showtimeId]);

  useEffect(() => {
    seatMapRef.current = seatMap;
  }, [seatMap]);

  useEffect(() => {
    notFoundRef.current = notFound;
  }, [notFound]);

  useEffect(() => {
    selectedSeatIdsRef.current = selectedSeatIds;
  }, [selectedSeatIds]);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  const clearPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  /**
   * Đối chiếu danh sách ghế đang chọn với dữ liệu sơ đồ mới nhất từ backend.
   * Chỉ giữ ghế còn Available; bỏ chọn ghế Held, Sold hoặc không còn tồn tại.
   */
  const reconcileSelectedSeats = useCallback((nextSeatMap) => {
    const seats = Array.isArray(nextSeatMap?.seats) ? nextSeatMap.seats : [];
    const seatById = new Map(seats.map((seat) => [seat.id, seat]));

    const currentSelected = selectedSeatIdsRef.current;
    if (currentSelected.length === 0) {
      return [];
    }

    const kept = [];
    const removedCodes = [];

    currentSelected.forEach((seatId) => {
      const seat = seatById.get(seatId);
      if (seat && seat.status === 'Available') {
        kept.push(seatId);
      } else {
        removedCodes.push(seat ? formatSeatCode(seat) : `#${seatId}`);
      }
    });

    if (removedCodes.length > 0) {
      selectedSeatIdsRef.current = kept;
      setSelectedSeatIds(kept);
    }

    return removedCodes;
  }, []);

  /**
   * Lên lịch polling duy nhất sau mỗi 15 giây khi trang còn mở, tab đang hiển thị và suất chiếu hợp lệ.
   */
  const scheduleNextPoll = useCallback(() => {
    clearPollTimer();
    if (
      !isMountedRef.current ||
      document.visibilityState === 'hidden' ||
      notFoundRef.current
    ) {
      return;
    }

    pollTimerRef.current = window.setTimeout(async () => {
      if (
        !isMountedRef.current ||
        document.visibilityState === 'hidden' ||
        notFoundRef.current
      ) {
        return;
      }

      // Không gửi polling khi đang submit hoặc đang phục hồi 409; lên lịch lại sau khi xong
      if (submittingRef.current) {
        scheduleNextPollRef.current?.();
        return;
      }

      if (fetchSeatMapRef.current) {
        setIsRefreshing(true);
        await fetchSeatMapRef.current({ mode: 'poll' });
      }
    }, POLL_INTERVAL_MS);
  }, [clearPollTimer]);

  useEffect(() => {
    scheduleNextPollRef.current = scheduleNextPoll;
  }, [scheduleNextPoll]);

  /**
   * Tải sơ đồ ghế dùng chung cho:
   * - mode='initial': tải lại khi người dùng bấm Thử lại.
   * - mode='poll': polling định kỳ hoặc làm mới khi quay lại tab (bị chặn nếu đang submit).
   * - mode='recovery': GET phục hồi bắt buộc sau HTTP 409 hoặc người dùng bấm làm mới/tải lại sau lỗi 409.
   */
  const fetchSeatMap = useCallback(
    async ({ mode = 'poll' } = {}) => {
      // Polling định kỳ không được chạy song song khi đang submit hoặc phục hồi 409
      if (mode !== 'recovery' && submittingRef.current) {
        return { ok: false, skipped: true };
      }

      if (activeFetchControllerRef.current) {
        activeFetchControllerRef.current.abort();
      }

      const controller = new AbortController();
      activeFetchControllerRef.current = controller;
      activeFetchModeRef.current = mode;

      const capturedShowtimeId = showtimeId;
      const requestSeq = requestSeqRef.current + 1;
      requestSeqRef.current = requestSeq;

      try {
        const data = await getShowtimeSeats(capturedShowtimeId, {
          signal: controller.signal,
        });

        if (
          !isMountedRef.current ||
          controller.signal.aborted ||
          requestSeq !== requestSeqRef.current ||
          activeShowtimeIdRef.current !== capturedShowtimeId
        ) {
          return { ok: false, stale: true };
        }

        seatMapRef.current = data;
        notFoundRef.current = false;
        setSeatMap(data);
        setLoading(false);
        setLoadError(null);
        setNotFound(false);
        setPollWarning(null);
        setRecoveryFailed(false);

        const removedCodes = reconcileSelectedSeats(data);
        let clearedRecoveryNotice = false;
        setBookingNotice((prev) => {
          if (prev?.kind === 'recovery_failed') {
            clearedRecoveryNotice = true;
            if (removedCodes.length > 0) {
              return {
                kind: 'conflict_updated',
                type: 'warning',
                message: `Sơ đồ ghế đã được đồng bộ lại. Các ghế không còn trống (${removedCodes.join(', ')}) đã được tự động bỏ chọn.`,
              };
            }
            return null;
          }
          // Giữ nguyên các thông báo POST quan trọng khác (như timeout chưa xác định kết quả)
          return prev;
        });

        if (mode === 'poll' && removedCodes.length > 0 && !clearedRecoveryNotice) {
          messageApi.warning(
            `Ghế ${removedCodes.join(', ')} không còn trống và đã được bỏ chọn.`
          );
        }

        if (!submittingRef.current) {
          scheduleNextPollRef.current?.();
        }

        return { ok: true, data, removedCodes };
      } catch (error) {
        if (
          !isMountedRef.current ||
          isRequestCanceled(error, controller.signal) ||
          requestSeq !== requestSeqRef.current ||
          activeShowtimeIdRef.current !== capturedShowtimeId
        ) {
          return { ok: false, stale: true };
        }

        if (error?.response?.status === 404) {
          seatMapRef.current = null;
          notFoundRef.current = true;
          clearPollTimer();
          setNotFound(true);
          setSeatMap(null);
          setLoading(false);
          return { ok: false, notFound: true };
        }

        const msg = extractApiErrorMessage(
          error,
          'Không thể tải sơ đồ ghế. Vui lòng thử lại.'
        );

        // Nếu chưa từng có seatMap (lỗi tải đầu hoặc visibilitychange hủy tải đầu),
        // luôn kết thúc loading để hiển thị màn hình lỗi thay vì kẹt Skeleton.
        if (mode === 'initial' || !seatMapRef.current) {
          setLoadError(msg);
          setLoading(false);
        } else if (mode === 'poll') {
          setPollWarning(
            'Không thể làm mới sơ đồ ghế tự động. Bạn đang xem dữ liệu gần nhất.'
          );
          if (!submittingRef.current) {
            scheduleNextPollRef.current?.();
          }
        } else if (mode === 'recovery') {
          setRecoveryFailed(true);
        }

        return { ok: false, error: msg };
      } finally {
        if (activeFetchControllerRef.current === controller) {
          activeFetchControllerRef.current = null;
          activeFetchModeRef.current = null;
        }
        if (isMountedRef.current && requestSeq === requestSeqRef.current) {
          setIsRefreshing(false);
        }
      }
    },
    [showtimeId, reconcileSelectedSeats, clearPollTimer, messageApi]
  );

  useEffect(() => {
    fetchSeatMapRef.current = fetchSeatMap;
  }, [fetchSeatMap]);

  // Vòng đời mount/unmount: tải sơ đồ ban đầu, lắng nghe visibilitychange, dọn timer và abort cả GET/POST
  useEffect(() => {
    isMountedRef.current = true;
    const capturedShowtimeId = showtimeId;

    const handleVisibilityChange = async () => {
      if (!isMountedRef.current) {
        return;
      }

      if (document.visibilityState === 'hidden') {
        clearPollTimer();
        // Chỉ hủy GET polling/initial đang chạy ở nền, không hủy GET recovery 409 bắt buộc
        if (
          activeFetchControllerRef.current &&
          activeFetchModeRef.current !== 'recovery'
        ) {
          activeFetchControllerRef.current.abort();
        }
        return;
      }

      if (!submittingRef.current && !notFoundRef.current && fetchSeatMapRef.current) {
        setIsRefreshing(true);
        await fetchSeatMapRef.current({ mode: 'poll' });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
    }

    const initialController = new AbortController();
    activeFetchControllerRef.current = initialController;
    activeFetchModeRef.current = 'initial';
    const initialSeq = requestSeqRef.current + 1;
    requestSeqRef.current = initialSeq;

    getShowtimeSeats(capturedShowtimeId, { signal: initialController.signal })
      .then((data) => {
        if (
          !isMountedRef.current ||
          initialController.signal.aborted ||
          initialSeq !== requestSeqRef.current ||
          activeShowtimeIdRef.current !== capturedShowtimeId
        ) {
          return;
        }

        seatMapRef.current = data;
        notFoundRef.current = false;
        setSeatMap(data);
        setLoading(false);
        setPollWarning(null);
        setLoadError(null);
        setNotFound(false);
        setRecoveryFailed(false);
        reconcileSelectedSeats(data);
        scheduleNextPoll();
      })
      .catch((error) => {
        if (
          !isMountedRef.current ||
          isRequestCanceled(error, initialController.signal) ||
          initialSeq !== requestSeqRef.current ||
          activeShowtimeIdRef.current !== capturedShowtimeId
        ) {
          return;
        }

        if (error?.response?.status === 404) {
          seatMapRef.current = null;
          notFoundRef.current = true;
          clearPollTimer();
          setNotFound(true);
          setSeatMap(null);
          setLoading(false);
          return;
        }

        setLoadError(
          extractApiErrorMessage(
            error,
            'Không thể tải sơ đồ ghế. Vui lòng thử lại.'
          )
        );
        setLoading(false);
      })
      .finally(() => {
        if (activeFetchControllerRef.current === initialController) {
          activeFetchControllerRef.current = null;
          activeFetchModeRef.current = null;
        }
      });

    return () => {
      isMountedRef.current = false;
      clearPollTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      if (activeFetchControllerRef.current) {
        activeFetchControllerRef.current.abort();
        activeFetchControllerRef.current = null;
        activeFetchModeRef.current = null;
      }

      // Vô hiệu hóa POST cũ khi unmount hoặc đổi showtimeId
      postSeqRef.current += 1;
      if (activePostControllerRef.current) {
        activePostControllerRef.current.abort();
        activePostControllerRef.current = null;
      }
      submittingRef.current = false;
    };
  }, [showtimeId, reconcileSelectedSeats, clearPollTimer, scheduleNextPoll]);

  const seatList = seatMap?.seats;

  const rows = useMemo(() => groupSeatsByRow(seatList), [seatList]);

  // Suy ra danh sách ghế đã chọn và tổng tiền trực tiếp từ seatMap + selectedSeatIds
  const selectedSeats = useMemo(() => {
    if (!Array.isArray(seatList) || selectedSeatIds.length === 0) {
      return [];
    }
    const seatById = new Map(seatList.map((seat) => [seat.id, seat]));
    return selectedSeatIds.map((id) => seatById.get(id)).filter(Boolean);
  }, [seatList, selectedSeatIds]);

  const totalAmount = useMemo(
    () =>
      selectedSeats.reduce(
        (sum, seat) =>
          sum +
          (typeof seat.price === 'number' && Number.isFinite(seat.price)
            ? seat.price
            : 0),
        0
      ),
    [selectedSeats]
  );

  const handleManualRetry = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    setNotFound(false);
    fetchSeatMap({ mode: 'initial' });
  }, [fetchSeatMap]);

  const handleManualRefresh = useCallback(() => {
    if (submittingRef.current) {
      return;
    }
    setIsRefreshing(true);
    fetchSeatMap({ mode: 'recovery' }).then((result) => {
      if (result?.ok) {
        setBookingNotice((prev) =>
          prev?.kind === 'recovery_failed' || prev?.kind === 'conflict_updated'
            ? null
            : prev
        );
      }
    });
  }, [fetchSeatMap]);

  const handleRecoveryRetry = useCallback(async () => {
    if (submittingRef.current) {
      return;
    }
    setIsRefreshing(true);
    const result = await fetchSeatMap({ mode: 'recovery' });
    if (!isMountedRef.current) {
      return;
    }

    if (result?.ok) {
      if (result.removedCodes.length > 0) {
        setBookingNotice({
          kind: 'conflict_updated',
          type: 'warning',
          message: `Sơ đồ đã được đồng bộ. Đã bỏ chọn các ghế không còn trống: ${result.removedCodes.join(', ')}.`,
        });
      } else {
        setBookingNotice((prev) =>
          prev?.kind === 'recovery_failed' || prev?.kind === 'conflict_updated'
            ? null
            : prev
        );
      }
    }
  }, [fetchSeatMap]);

  // Tách hoàn toàn side-effect messageApi.warning ra khỏi state updater để StrictMode không bắn 2 lần
  const handleToggleSeat = useCallback(
    (seat) => {
      if (!seat || seat.status !== 'Available' || submittingRef.current) {
        return;
      }

      const current = selectedSeatIdsRef.current;
      const alreadySelected = current.includes(seat.id);

      if (!alreadySelected && current.length >= MAX_SEATS_PER_BOOKING) {
        messageApi.warning(
          `Bạn chỉ có thể chọn tối đa ${MAX_SEATS_PER_BOOKING} ghế cho mỗi đơn đặt vé.`
        );
        return;
      }

      setBookingNotice((prev) =>
        prev?.kind === 'uncertain_timeout' ? prev : null
      );
      const nextSelected = alreadySelected
        ? current.filter((id) => id !== seat.id)
        : [...current, seat.id];

      selectedSeatIdsRef.current = nextSelected;
      setSelectedSeatIds(nextSelected);
    },
    [messageApi]
  );

  const handleRemoveSeat = useCallback((seatId) => {
    if (submittingRef.current) {
      return;
    }
    setBookingNotice((prev) =>
      prev?.kind === 'uncertain_timeout' ? prev : null
    );
    const nextSelected = selectedSeatIdsRef.current.filter((id) => id !== seatId);
    selectedSeatIdsRef.current = nextSelected;
    setSelectedSeatIds(nextSelected);
  }, []);

  const handleClearAll = useCallback(() => {
    if (submittingRef.current) {
      return;
    }
    setBookingNotice((prev) =>
      prev?.kind === 'uncertain_timeout' ? prev : null
    );
    selectedSeatIdsRef.current = [];
    setSelectedSeatIds([]);
  }, []);

  /**
   * Xử lý tạo đơn đặt vé (POST /api/bookings).
   * Không tự động retry POST; bảo vệ ngữ cảnh (mount, showtimeId, postSeq, sessionGen)
   * và giữ khóa submit cho tới khi GET phục hồi 409 hoàn tất.
   */
  const handleSubmitBooking = async () => {
    const currentSelected = selectedSeatIdsRef.current;
    if (
      submittingRef.current ||
      currentSelected.length === 0 ||
      recoveryFailed
    ) {
      return;
    }

    // Khách chưa đăng nhập -> chuyển tới login với redirect về đúng suất chiếu
    if (!isAuthenticated) {
      const currentPath = `${location.pathname}${location.search}`;
      navigate(`/login?redirect=${encodeURIComponent(currentPath)}`, {
        state: {
          authNotice: 'Vui lòng đăng nhập để tiến hành giữ ghế và đặt vé.',
        },
      });
      return;
    }

    const capturedShowtimeId = showtimeId;
    const capturedSessionGen = getCurrentAuthSessionGen();
    const capturedPostSeq = postSeqRef.current + 1;
    postSeqRef.current = capturedPostSeq;

    const postController = new AbortController();
    activePostControllerRef.current = postController;

    const isCurrentPostContext = () =>
      isMountedRef.current &&
      activeShowtimeIdRef.current === capturedShowtimeId &&
      postSeqRef.current === capturedPostSeq;

    submittingRef.current = true;
    setSubmitting(true);
    setBookingNotice(null);
    clearPollTimer();

    // Hủy mọi GET polling đang chạy để tránh xung đột dữ liệu trong quá trình đặt vé
    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
      activeFetchControllerRef.current = null;
      activeFetchModeRef.current = null;
    }

    try {
      const createdBooking = await createBooking(
        {
          showtimeId: capturedShowtimeId,
          seatIds: currentSelected,
        },
        { signal: postController.signal }
      );

      if (!isCurrentPostContext()) {
        return;
      }

      // Xác minh phiên gửi request còn hiệu lực thực tế (kể cả khi đã hết hạn trước lúc timer chạy)
      const activeSession =
        getCurrentAuthSessionGen() === capturedSessionGen
          ? readAuthSession()
          : null;

      if (
        !activeSession ||
        getCurrentAuthSessionGen() !== capturedSessionGen
      ) {
        const lastInv = getLastAuthInvalidation();
        if (
          lastInv &&
          lastInv.reason === 'expired' &&
          lastInv.fromGen === capturedSessionGen &&
          lastInv.atGen === getCurrentAuthSessionGen()
        ) {
          setBookingNotice({
            kind: 'expired_in_flight',
            type: 'warning',
            message:
              'Đơn đặt vé đã được tạo nhưng phiên đăng nhập của bạn đã hết hạn. Vui lòng đăng nhập lại để kiểm tra chi tiết đơn hàng.',
          });
        }
        return;
      }

      navigate(`/bookings/${createdBooking.id}`);
    } catch (error) {
      if (
        !isCurrentPostContext() ||
        isRequestCanceled(error, postController.signal)
      ) {
        return;
      }

      const status = error?.response?.status;

      if (status === 401) {
        const currentGen = getCurrentAuthSessionGen();
        const lastInv = getLastAuthInvalidation();
        const interceptorMatchedSession =
          Boolean(error?._invalidationReason) &&
          error._invalidatedSessionFromGen === capturedSessionGen &&
          currentGen === error._invalidatedSessionToGen;
        const expiredInFlight = Boolean(
          lastInv &&
            lastInv.reason === 'expired' &&
            lastInv.fromGen === capturedSessionGen &&
            lastInv.atGen === currentGen
        );
        const stillSameUninvalidatedSession =
          currentGen === capturedSessionGen;

        if (
          interceptorMatchedSession ||
          expiredInFlight ||
          stillSameUninvalidatedSession
        ) {
          if (stillSameUninvalidatedSession) {
            invalidateAuthSession({
              reason: 'unauthorized',
              expectedGen: capturedSessionGen,
            });
          }
          const currentPath = `${location.pathname}${location.search}`;
          navigate(`/login?redirect=${encodeURIComponent(currentPath)}`, {
            state: {
              authNotice:
                'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để đặt vé.',
            },
          });
        }
        return;
      }

      // Response từ phiên cũ không được cập nhật giao diện khi người dùng đã đổi phiên
      if (getCurrentAuthSessionGen() !== capturedSessionGen) {
        return;
      }

      if (status === 409) {
        // Giữ submittingRef = true trong suốt GET phục hồi bắt buộc sau 409
        setIsRefreshing(true);
        const recoveryResult = await fetchSeatMap({ mode: 'recovery' });

        if (
          !isCurrentPostContext() ||
          getCurrentAuthSessionGen() !== capturedSessionGen
        ) {
          return;
        }

        if (recoveryResult?.ok) {
          const { removedCodes } = recoveryResult;
          const rawConflictIds = error?.response?.data?.seatIds;
          const hasConflictHint =
            Array.isArray(rawConflictIds) && rawConflictIds.length > 0;

          if (removedCodes.length > 0) {
            setBookingNotice({
              kind: 'conflict_updated',
              type: 'error',
              message: `Ghế không còn trống (${removedCodes.join(', ')}) đã được tự động bỏ chọn theo sơ đồ mới nhất. Các ghế còn trống khác vẫn được giữ lại.`,
            });
          } else if (hasConflictHint) {
            setBookingNotice({
              kind: 'conflict_updated',
              type: 'warning',
              message:
                'Sơ đồ ghế đã được cập nhật mới nhất sau xung đột. Các ghế bạn chọn hiện vẫn còn trống — vui lòng kiểm tra lại trước khi đặt vé.',
            });
          } else {
            setBookingNotice({
              kind: 'conflict_updated',
              type: 'warning',
              message:
                'Sơ đồ ghế vừa thay đổi và đã được cập nhật mới nhất. Vui lòng kiểm tra lại lựa chọn của bạn.',
            });
          }
        } else {
          setRecoveryFailed(true);
          setBookingNotice({
            kind: 'recovery_failed',
            type: 'error',
            message:
              'Xảy ra xung đột ghế nhưng không thể tải lại sơ đồ ghế mới nhất. Dữ liệu hiện tại chưa được xác minh; vui lòng bấm "Tải lại sơ đồ ghế" trước khi đặt vé lại.',
          });
        }
        return;
      }

      if (isNetworkOrTimeoutError(error)) {
        setBookingNotice({
          kind: 'uncertain_timeout',
          type: 'warning',
          message:
            'Chưa xác định được kết quả đặt vé do mất kết nối. Đơn có thể đã được tạo. Vui lòng kiểm tra trước khi thực hiện đặt vé lại.',
        });
        return;
      }

      setBookingNotice({
        kind: 'error',
        type: 'error',
        message: extractApiErrorMessage(
          error,
          'Không thể tạo đơn đặt vé. Vui lòng kiểm tra lại và thử lại.'
        ),
      });
    } finally {
      if (activePostControllerRef.current === postController) {
        activePostControllerRef.current = null;
      }
      if (isCurrentPostContext()) {
        submittingRef.current = false;
        setSubmitting(false);
        scheduleNextPollRef.current?.();
      }
    }
  };

  if (loading) {
    return (
      <div className="mb-seat-page">
        <div className="mb-detail-nav">
          <Link to={backUrl} className="mb-back-link">
            <BackArrowIcon />
            <span>Quay lại</span>
          </Link>
        </div>

        <section className="mb-surface mb-seat-page__header" aria-busy="true">
          <Skeleton active paragraph={{ rows: 2 }} />
        </section>

        <div className="mb-seat-page__layout">
          <section className="mb-surface mb-seat-map-card" aria-busy="true">
            <Skeleton active paragraph={{ rows: 8 }} />
          </section>
          <aside className="mb-surface mb-booking-summary" aria-busy="true">
            <Skeleton active paragraph={{ rows: 6 }} />
          </aside>
        </div>
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="mb-seat-page">
        <div className="mb-state-box mb-surface">
          <Result
            status="404"
            title="Không tìm thấy suất chiếu"
            subTitle="Suất chiếu bạn chọn không tồn tại hoặc đã bị hủy."
            extra={
              <Link to="/" className="mb-btn mb-btn--primary mb-btn--lg">
                Về danh sách phim
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  if (loadError || !seatMap) {
    return (
      <div className="mb-seat-page">
        <div className="mb-detail-nav">
          <Link to={backUrl} className="mb-back-link">
            <BackArrowIcon />
            <span>Quay lại</span>
          </Link>
        </div>

        <div className="mb-state-box mb-surface" role="alert">
          <Alert
            type="error"
            showIcon
            title="Không thể tải sơ đồ ghế"
            description={loadError || 'Đã xảy ra lỗi ngoài ý muốn.'}
            action={
              <Button type="primary" onClick={handleManualRetry}>
                Thử lại
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mb-seat-page">
      {contextHolder}

      <div className="mb-detail-nav">
        <Link to={backUrl} className="mb-back-link">
          <BackArrowIcon />
          <span>
            {showtimeMeta?.movieSlug
              ? 'Quay lại chi tiết phim'
              : 'Quay lại trang chủ'}
          </span>
        </Link>
      </div>

      <header className="mb-surface mb-seat-page__header">
        <div className="mb-seat-page__heading-group">
          <h1 className="mb-seat-page__title">{seatMap.movieTitle}</h1>
          <p className="mb-seat-page__meta">
            Suất chiếu: {formatVietnamDateTime(seatMap.startTime)}
            {showtimeMeta?.cinemaName ? ` · ${showtimeMeta.cinemaName}` : ''}
            {showtimeMeta?.roomNumber
              ? ` · Phòng ${showtimeMeta.roomNumber}`
              : ''}
          </p>
        </div>

        <div className="mb-seat-page__refresh-status">
          <span className="mb-seat-page__sync-note" aria-live="polite">
            {isRefreshing
              ? 'Đang cập nhật sơ đồ...'
              : 'Tự động làm mới mỗi 15 giây'}
          </span>
          <Button
            size="small"
            onClick={handleManualRefresh}
            loading={isRefreshing}
            disabled={submitting}
          >
            Làm mới
          </Button>
        </div>
      </header>

      {pollWarning && (
        <Alert
          type="warning"
          showIcon
          title={pollWarning}
          action={
            <Button
              size="small"
              onClick={handleManualRefresh}
              loading={isRefreshing}
              disabled={submitting}
            >
              Thử cập nhật
            </Button>
          }
        />
      )}

      {bookingNotice && (
        <div role="alert" aria-live="assertive">
          <Alert
            type={bookingNotice.type}
            showIcon
            closable={!recoveryFailed}
            onClose={() => setBookingNotice(null)}
            title="Thông báo đặt vé"
            description={bookingNotice.message}
            action={
              recoveryFailed ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={handleRecoveryRetry}
                  loading={isRefreshing}
                  disabled={submitting}
                >
                  Tải lại sơ đồ ghế
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      <div className="mb-seat-page__layout">
        <SeatMap
          rows={rows}
          selectedSeatIds={selectedSeatIds}
          submitting={submitting}
          onToggleSeat={handleToggleSeat}
        />

        <BookingSummary
          movieTitle={seatMap.movieTitle}
          startTime={seatMap.startTime}
          showtimeMeta={showtimeMeta}
          selectedSeats={selectedSeats}
          totalAmount={totalAmount}
          isAuthenticated={isAuthenticated}
          submitting={submitting}
          disableSubmit={recoveryFailed}
          onRemoveSeat={handleRemoveSeat}
          onClearAll={handleClearAll}
          onSubmitBooking={handleSubmitBooking}
        />
      </div>
    </div>
  );
}

/**
 * Trang chọn ghế (/showtimes/:id/seats) có kiểm tra tham số :id hợp lệ
 * và reset sạch state khi chuyển sang suất chiếu khác.
 */
export function SeatSelectionPage() {
  const { id } = useParams();
  const isValidId =
    typeof id === 'string' && /^\d+$/.test(id) && Number(id) > 0;

  if (!isValidId) {
    return (
      <div className="mb-seat-page">
        <div className="mb-state-box mb-surface">
          <Result
            status="404"
            title="Suất chiếu không hợp lệ"
            subTitle="Đường dẫn suất chiếu không đúng định dạng hoặc không tồn tại."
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

  return <SeatSelectionContent key={id} showtimeId={Number(id)} />;
}
