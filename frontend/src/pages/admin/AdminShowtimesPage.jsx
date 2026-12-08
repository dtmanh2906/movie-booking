import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Select,
  Table,
  Tag,
  message,
} from 'antd';
import {
  cancelAdminShowtime,
  getAdminCinemas,
  getAdminRooms,
  getAdminShowtimes,
} from '../../api/adminApi';
import { AdminMovieSelect } from '../../components/admin/AdminMovieSelect';
import { ShowtimeCreateModal } from '../../components/admin/ShowtimeCreateModal';
import { useAuth } from '../../contexts/AuthContext';
import {
  buildCinemaFilterChangePatch,
  buildVietnamDayEndUtcIso,
  buildVietnamDayStartUtcIso,
  createOperationCoordinator,
  formatAdminErrorMessage,
  getVietnamDateStringWithOffset,
  resolveCurrentRoomsView,
} from '../../utils/adminHelpers';
import { getCurrentAuthSessionGen } from '../../utils/authStorage';
import {
  formatVietnamDateTime,
  formatVndCurrency,
} from '../../utils/dateTime';
import { isRequestCanceled } from '../../utils/movieHelpers';
import './AdminPages.css';

function createDefaultFilters() {
  return {
    movieId: undefined,
    cinemaId: undefined,
    roomId: undefined,
    fromDate: getVietnamDateStringWithOffset(0),
    toDate: getVietnamDateStringWithOffset(14),
    revision: 1,
  };
}

function ShowtimeStatusIcon({ type }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {type === 'cancelled' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m15 9-6 6" />
          <path d="m9 9 6 6" />
        </>
      ) : type === 'ended' ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      ) : (
        <path d="M20 6 9 17l-5-5" />
      )}
    </svg>
  );
}

/**
 * Trang Quản lý suất chiếu (/admin/showtimes):
 * - Lọc server-side theo phim, rạp, phòng, khoảng ngày (UTC ISO).
 * - Phân trang client-side (API không hỗ trợ page/pageSize).
 * - Hiển thị cả suất đã hủy; không hiển thị nút hủy cho suất đã hủy.
 * - Tạo suất chiếu mới và hủy suất chiếu theo phương án B (xử lý 409 rõ ràng).
 */
export function AdminShowtimesPage() {
  const { sessionGen } = useAuth();
  const [messageApi, contextHolder] = message.useMessage();

  const [filters, setFilters] = useState(createDefaultFilters);
  const [tablePage, setTablePage] = useState({ current: 1, pageSize: 10 });

  const [showtimesState, setShowtimesState] = useState({
    settledRevision: 0,
    items: [],
    error: null,
  });

  const [cinemasState, setCinemasState] = useState({
    loading: true,
    items: [],
    error: null,
  });

  const [roomsRetryCount, setRoomsRetryCount] = useState(0);
  const [roomsState, setRoomsState] = useState({
    settledKey: '',
    items: [],
    error: null,
  });

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancellingId, setCancellingId] = useState(null);
  const [cancelBusinessError, setCancelBusinessError] = useState(null);

  const cancelCoordinatorRef = useRef(createOperationCoordinator());
  const [nowTimestamp, setNowTimestamp] = useState(Date.now);

  useEffect(() => {
    const cancelCoordinator = cancelCoordinatorRef.current;
    const timer = window.setInterval(() => setNowTimestamp(Date.now()), 60000);
    return () => {
      window.clearInterval(timer);
      cancelCoordinator.abortAll();
    };
  }, []);

  const invalidDateRange = Boolean(
    filters.fromDate && filters.toDate && filters.fromDate > filters.toDate
  );

  // Tải danh sách rạp chiếu (GET /api/admin/cinemas)
  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    getAdminCinemas({ signal: controller.signal })
      .then((data) => {
        if (!active || controller.signal.aborted || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setCinemasState({
          loading: false,
          items: Array.isArray(data) ? data : [],
          error: null,
        });
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !active || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setCinemasState({
          loading: false,
          items: [],
          error: formatAdminErrorMessage(error, 'Không thể tải danh sách rạp chiếu.'),
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [sessionGen]);

  const roomsRequestKey = `${sessionGen}|${filters.cinemaId ?? 'all'}|${roomsRetryCount}`;
  const currentRoomsView = resolveCurrentRoomsView(roomsState, roomsRequestKey);
  const roomsLoading = currentRoomsView.loading;
  const roomsError = currentRoomsView.error;

  // Tải danh sách phòng cho bộ lọc (lọc theo cinemaId nếu đã chọn rạp; bỏ qua response cũ)
  useEffect(() => {
    const targetKey = `${sessionGen}|${filters.cinemaId ?? 'all'}|${roomsRetryCount}`;
    const controller = new AbortController();
    let active = true;

    getAdminRooms(
      { cinemaId: filters.cinemaId },
      { signal: controller.signal }
    )
      .then((data) => {
        if (!active || controller.signal.aborted || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setRoomsState({
          settledKey: targetKey,
          items: Array.isArray(data) ? data : [],
          error: null,
        });
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !active || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setRoomsState({
          settledKey: targetKey,
          items: [],
          error: formatAdminErrorMessage(error, 'Không thể tải danh sách phòng chiếu.'),
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [filters.cinemaId, sessionGen, roomsRetryCount]);

  // Tải danh sách suất chiếu từ GET /api/admin/showtimes (chuyển from/to theo GMT+7 sang UTC ISO)
  useEffect(() => {
    if (invalidDateRange) {
      return undefined;
    }

    const activeRevision = filters.revision;
    const controller = new AbortController();
    let active = true;

    const fromUtc = filters.fromDate
      ? buildVietnamDayStartUtcIso(filters.fromDate)
      : undefined;
    const toUtc = filters.toDate
      ? buildVietnamDayEndUtcIso(filters.toDate)
      : undefined;

    getAdminShowtimes(
      {
        movieId: filters.movieId,
        cinemaId: filters.cinemaId,
        roomId: filters.roomId,
        from: fromUtc,
        to: toUtc,
      },
      { signal: controller.signal }
    )
      .then((data) => {
        if (!active || controller.signal.aborted || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setShowtimesState((prev) =>
          activeRevision < prev.settledRevision
            ? prev
            : {
                settledRevision: activeRevision,
                items: Array.isArray(data) ? data : [],
                error: null,
              }
        );
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !active || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setShowtimesState((prev) =>
          activeRevision < prev.settledRevision
            ? prev
            : {
                settledRevision: activeRevision,
                items: [],
                error: formatAdminErrorMessage(
                  error,
                  'Không thể tải danh sách suất chiếu. Vui lòng thử lại.'
                ),
              }
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [filters, invalidDateRange, sessionGen]);

  const showtimesLoading =
    !invalidDateRange && showtimesState.settledRevision !== filters.revision;
  const showtimesError =
    !showtimesLoading && showtimesState.settledRevision === filters.revision
      ? showtimesState.error
      : null;

  const reloadShowtimes = () => {
    setFilters((prev) => ({
      ...prev,
      revision: prev.revision + 1,
    }));
  };

  const updateFilter = (patch) => {
    setTablePage((prev) => ({ ...prev, current: 1 }));
    setFilters((prev) => ({
      ...prev,
      ...patch,
      revision: prev.revision + 1,
    }));
  };

  const handleCinemaFilterChange = (nextCinemaId) => {
    // Đổi rạp phải reset phòng ngay lập tức để không bao giờ gửi cặp cinemaId/roomId không tương thích
    updateFilter(buildCinemaFilterChangePatch(nextCinemaId));
  };

  const handleResetFilters = () => {
    setTablePage((prev) => ({ ...prev, current: 1 }));
    setFilters((prev) => ({
      ...createDefaultFilters(),
      revision: prev.revision + 1,
    }));
  };

  // Khóa đồng bộ qua coordinator trước await đầu tiên; không abort mutation đang chạy và chỉ owner được reset state
  const handleConfirmCancelShowtime = async () => {
    const target = cancelTarget;
    if (!target) {
      return;
    }

    await cancelCoordinatorRef.current.runLocked(
      async ({ signal, isCurrent }) => {
        try {
          await cancelAdminShowtime(target.id, { signal });

          if (!isCurrent() || getCurrentAuthSessionGen() !== sessionGen) {
            return;
          }

          messageApi.success(
            `Đã hủy suất chiếu "${target.movieTitle}" lúc ${formatVietnamDateTime(target.startTime)}.`
          );
          setCancelTarget(null);
          reloadShowtimes();
        } catch (error) {
          if (isRequestCanceled(error, signal) || !isCurrent()) {
            return;
          }

          const status = error?.response?.status;
          const errorMsg = formatAdminErrorMessage(
            error,
            'Không thể hủy suất chiếu. Vui lòng thử lại.'
          );

          // 409 Conflict: hiển thị nguyên thông báo nghiệp vụ từ backend và giữ nguyên dữ liệu (không giả lập hủy)
          if (status === 409) {
            setCancelBusinessError({
              showtimeLabel: `${target.movieTitle} — ${formatVietnamDateTime(target.startTime)}`,
              message: errorMsg,
            });
            setCancelTarget(null);
            messageApi.error(errorMsg);
          } else {
            messageApi.error(errorMsg);
            if (status === 404) {
              setCancelTarget(null);
              reloadShowtimes();
            }
          }
        }
      },
      {
        onStart: () => {
          setCancellingId(target.id);
          setCancelBusinessError(null);
        },
        onFinally: () => {
          setCancellingId(null);
        },
      }
    );
  };

  const handleShowtimeCreated = (created) => {
    setCreateModalOpen(false);
    messageApi.success(
      `Đã tạo suất chiếu "${created?.movieTitle || ''}" lúc ${formatVietnamDateTime(created?.startTime)}.`
    );
    reloadShowtimes();
  };

  const cinemaNameById = useMemo(
    () => new Map(cinemasState.items.map((cinema) => [cinema.id, cinema.name])),
    [cinemasState.items]
  );

  const roomOptions = useMemo(
    () =>
      currentRoomsView.items.map((room) => {
        const cinemaLabel =
          !filters.cinemaId && cinemaNameById.has(room.cinemaId)
            ? ` — ${cinemaNameById.get(room.cinemaId)}`
            : '';
        const inactiveLabel = !room.isActive ? ' [Ngừng hoạt động]' : '';
        return {
          value: room.id,
          label: `${room.roomNumber}${cinemaLabel}${inactiveLabel}`,
        };
      }),
    [currentRoomsView.items, filters.cinemaId, cinemaNameById]
  );

  const columns = [
    {
      title: 'Phim',
      dataIndex: 'movieTitle',
      key: 'movieTitle',
      width: 220,
      render: (title) => (
        <span className="mb-admin-movie-cell__title">{title}</span>
      ),
    },
    {
      title: 'Rạp',
      dataIndex: 'cinemaName',
      key: 'cinemaName',
      width: 180,
    },
    {
      title: 'Phòng',
      dataIndex: 'roomNumber',
      key: 'roomNumber',
      width: 110,
      render: (roomNumber) => <Tag>{roomNumber}</Tag>,
    },
    {
      title: 'Giờ bắt đầu',
      dataIndex: 'startTime',
      key: 'startTime',
      width: 185,
      render: (startTime) => formatVietnamDateTime(startTime),
    },
    {
      title: 'Giờ kết thúc',
      dataIndex: 'endTime',
      key: 'endTime',
      width: 185,
      render: (endTime) => formatVietnamDateTime(endTime),
    },
    {
      title: 'Giá vé',
      dataIndex: 'ticketPrice',
      key: 'ticketPrice',
      width: 130,
      align: 'right',
      render: (price) => <strong>{formatVndCurrency(price)}</strong>,
    },
    {
      title: 'Trạng thái',
      dataIndex: 'isCancelled',
      key: 'status',
      width: 135,
      render: (isCancelled, record) => {
        if (isCancelled) {
          return (
            <Tag color="red" className="mb-admin-status-tag">
              <ShowtimeStatusIcon type="cancelled" />
              <span>Đã hủy</span>
            </Tag>
          );
        }
        const endMs = Date.parse(record.endTime);
        if (Number.isFinite(endMs) && endMs <= nowTimestamp) {
          return (
            <Tag color="default" className="mb-admin-status-tag">
              <ShowtimeStatusIcon type="ended" />
              <span>Đã chiếu</span>
            </Tag>
          );
        }
        return (
          <Tag color="green" className="mb-admin-status-tag">
            <ShowtimeStatusIcon type="active" />
            <span>Đang mở</span>
          </Tag>
        );
      },
    },
    {
      title: 'Thao tác',
      key: 'actions',
      width: 120,
      render: (_, record) => {
        // Không hiển thị thao tác hủy cho suất đã hủy (và không có chức năng khôi phục)
        if (record.isCancelled) {
          return <span aria-label="Suất đã hủy">—</span>;
        }

        return (
          <Button
            size="small"
            danger
            loading={cancellingId === record.id}
            disabled={cancellingId !== null && cancellingId !== record.id}
            onClick={() => {
              setCancelBusinessError(null);
              setCancelTarget(record);
            }}
          >
            Hủy suất
          </Button>
        );
      },
    },
  ];

  return (
    <div className="mb-admin-page">
      {contextHolder}

      <div className="mb-admin-page__header">
        <div>
          <h1 className="mb-admin-page__title">Quản lý suất chiếu</h1>
          <p className="mb-admin-page__subtitle">
            {showtimesLoading
              ? 'Đang tải danh sách suất chiếu...'
              : invalidDateRange
                ? 'Khoảng ngày lọc chưa hợp lệ'
                : showtimesError
                  ? 'Không thể tải danh sách suất chiếu'
                  : `Tìm thấy ${showtimesState.items.length} suất chiếu (bao gồm suất đã hủy)`}
          </p>
        </div>

        <div className="mb-admin-page__actions">
          <Button
            onClick={reloadShowtimes}
            disabled={showtimesLoading || invalidDateRange}
          >
            Làm mới
          </Button>
          <Button type="primary" onClick={() => setCreateModalOpen(true)}>
            + Tạo suất chiếu
          </Button>
        </div>
      </div>

      {cancelBusinessError && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setCancelBusinessError(null)}
          title={`Không thể hủy suất chiếu: ${cancelBusinessError.showtimeLabel}`}
          description={cancelBusinessError.message}
        />
      )}

      {cinemasState.error && (
        <Alert type="warning" showIcon title={cinemasState.error} />
      )}

      {roomsError && (
        <Alert
          type="warning"
          showIcon
          title={roomsError}
          action={
            <Button
              size="small"
              onClick={() => setRoomsRetryCount((count) => count + 1)}
              disabled={roomsLoading}
            >
              Thử lại
            </Button>
          }
        />
      )}

      <section
        className="mb-surface mb-admin-toolbar"
        aria-label="Bộ lọc suất chiếu"
      >
        <div className="mb-admin-toolbar__row">
          <div className="mb-admin-toolbar__field mb-admin-toolbar__field--select">
            <label htmlFor="showtime-filter-movie" className="mb-admin-toolbar__label">
              Phim
            </label>
            <AdminMovieSelect
              id="showtime-filter-movie"
              value={filters.movieId}
              onChange={(movieId) => updateFilter({ movieId })}
              placeholder="Tất cả phim"
              ariaLabel="Lọc theo phim"
            />
          </div>

          <div className="mb-admin-toolbar__field mb-admin-toolbar__field--select">
            <label htmlFor="showtime-filter-cinema" className="mb-admin-toolbar__label">
              Rạp chiếu
            </label>
            <Select
              id="showtime-filter-cinema"
              value={filters.cinemaId}
              onChange={handleCinemaFilterChange}
              allowClear
              showSearch
              optionFilterProp="label"
              loading={cinemasState.loading}
              placeholder="Tất cả rạp"
              options={cinemasState.items.map((cinema) => ({
                value: cinema.id,
                label: `${cinema.name}${!cinema.isActive ? ' [Ngừng hoạt động]' : ''}`,
              }))}
            />
          </div>

          <div className="mb-admin-toolbar__field mb-admin-toolbar__field--select">
            <label htmlFor="showtime-filter-room" className="mb-admin-toolbar__label">
              Phòng chiếu
            </label>
            <Select
              id="showtime-filter-room"
              value={filters.roomId}
              onChange={(roomId) => updateFilter({ roomId: roomId ?? undefined })}
              allowClear
              showSearch
              optionFilterProp="label"
              loading={roomsLoading}
              disabled={roomsLoading}
              placeholder={roomsLoading ? 'Đang tải phòng...' : 'Tất cả phòng'}
              options={roomOptions}
            />
          </div>

          <div className="mb-admin-toolbar__field mb-admin-toolbar__field--date">
            <label htmlFor="showtime-filter-from" className="mb-admin-toolbar__label">
              Từ ngày (GMT+7)
            </label>
            <Input
              id="showtime-filter-from"
              type="date"
              value={filters.fromDate}
              onChange={(event) => updateFilter({ fromDate: event.target.value })}
            />
          </div>

          <div className="mb-admin-toolbar__field mb-admin-toolbar__field--date">
            <label htmlFor="showtime-filter-to" className="mb-admin-toolbar__label">
              Đến ngày (GMT+7)
            </label>
            <Input
              id="showtime-filter-to"
              type="date"
              value={filters.toDate}
              onChange={(event) => updateFilter({ toDate: event.target.value })}
            />
          </div>

          <div className="mb-admin-toolbar__buttons">
            <Button onClick={handleResetFilters}>Đặt lại bộ lọc</Button>
          </div>
        </div>

        {invalidDateRange && (
          <Alert
            type="error"
            showIcon
            title="Ngày bắt đầu lọc phải nhỏ hơn hoặc bằng ngày kết thúc."
          />
        )}
      </section>

      <div className="mb-surface mb-admin-table-card">
        {showtimesError ? (
          <div className="mb-admin-state-box" role="alert">
            <Alert
              type="error"
              showIcon
              title="Không thể tải danh sách suất chiếu"
              description={showtimesError}
              action={
                <Button type="primary" onClick={reloadShowtimes}>
                  Thử lại
                </Button>
              }
            />
          </div>
        ) : (
          <div className="mb-admin-table-wrap">
            <Table
              rowKey="id"
              columns={columns}
              dataSource={invalidDateRange ? [] : showtimesState.items}
              loading={showtimesLoading}
              scroll={{ x: 1180 }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="Không có suất chiếu nào trong khoảng lọc hiện tại."
                  >
                    <Button type="primary" onClick={() => setCreateModalOpen(true)}>
                      Tạo suất chiếu mới
                    </Button>
                  </Empty>
                ),
              }}
              pagination={{
                current: tablePage.current,
                pageSize: tablePage.pageSize,
                showSizeChanger: true,
                pageSizeOptions: ['10', '20', '50'],
                onChange: (current, pageSize) => setTablePage({ current, pageSize }),
                showTotal: (total, range) =>
                  total > 0
                    ? `Hiển thị ${range[0]}–${range[1]} trên ${total} suất chiếu`
                    : '0 suất chiếu',
              }}
            />
          </div>
        )}
        <p className="mb-admin-table-footer-note">
          Mọi thời gian lọc, tạo mới và hiển thị lịch chiếu đều áp dụng thống nhất theo múi giờ Việt Nam (GMT+7). Mặc định hiển thị lịch chiếu trong 14 ngày tính từ hôm nay.
        </p>
      </div>

      <ShowtimeCreateModal
        open={createModalOpen}
        cinemas={cinemasState.items}
        cinemasLoading={cinemasState.loading}
        onClose={() => setCreateModalOpen(false)}
        onCreated={handleShowtimeCreated}
      />

      <Modal
        title="Xác nhận hủy suất chiếu"
        open={Boolean(cancelTarget)}
        onCancel={() => {
          if (cancellingId === null && !cancelCoordinatorRef.current.isBusy()) {
            setCancelTarget(null);
          }
        }}
        mask={{ closable: cancellingId === null }}
        keyboard={cancellingId === null}
        footer={[
          <Button
            key="back"
            onClick={() => setCancelTarget(null)}
            disabled={cancellingId !== null}
          >
            Đóng
          </Button>,
          <Button
            key="confirm"
            type="primary"
            danger
            loading={cancellingId !== null}
            disabled={cancellingId !== null}
            onClick={handleConfirmCancelShowtime}
          >
            Xác nhận hủy suất
          </Button>,
        ]}
      >
        {cancelTarget && (
          <div>
            <p>
              Bạn có chắc chắn muốn hủy suất chiếu{' '}
              <strong>{cancelTarget.movieTitle}</strong> tại{' '}
              <strong>
                {cancelTarget.cinemaName} — {cancelTarget.roomNumber}
              </strong>{' '}
              vào lúc <strong>{formatVietnamDateTime(cancelTarget.startTime)}</strong>?
            </p>
            <Alert
              type="warning"
              showIcon
              title="Lưu ý nghiệp vụ hủy suất chiếu"
              description="Suất đã hủy không thể khôi phục. Nếu vẫn còn đơn đặt vé đang giữ ghế hoặc đã thanh toán, hệ thống sẽ từ chối hủy (HTTP 409) và không tự động hủy đơn hay hoàn tiền."
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
