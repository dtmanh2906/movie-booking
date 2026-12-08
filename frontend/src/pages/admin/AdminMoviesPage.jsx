import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  Popconfirm,
  Table,
  Tag,
  message,
} from 'antd';
import {
  getAdminGenres,
  getAdminMovieById,
  getAdminMovies,
  hideAdminMovie,
  updateAdminMovie,
} from '../../api/adminApi';
import { MovieFormDrawer } from '../../components/admin/MovieFormDrawer';
import { useAuth } from '../../contexts/AuthContext';
import {
  ADMIN_MOVIES_DEFAULT_PAGE_SIZE,
  clampAdminPageSize,
  createOperationCoordinator,
  formatAdminErrorMessage,
  getAdminPageRecovery,
  normalizeAdminMoviesPage,
  showMovieAgainWithFullPut,
} from '../../utils/adminHelpers';
import { getCurrentAuthSessionGen } from '../../utils/authStorage';
import { formatDateOnlyVi } from '../../utils/dateTime';
import {
  getAgeRatingMeta,
  isRequestCanceled,
  normalizeSafeImageUrl,
  translateGenreName,
} from '../../utils/movieHelpers';
import './AdminPages.css';

const EMPTY_MOVIES_PAGE = {
  items: [],
  page: 1,
  pageSize: ADMIN_MOVIES_DEFAULT_PAGE_SIZE,
  totalCount: 0,
  totalPages: 0,
};

function PosterThumb({ src, title }) {
  const safeUrl = normalizeSafeImageUrl(src);
  const [failedSrc, setFailedSrc] = useState(null);

  if (!safeUrl || failedSrc === safeUrl) {
    return (
      <div className="mb-admin-poster-thumb" aria-hidden="true">
        <span className="mb-admin-poster-thumb__fallback">Phim</span>
      </div>
    );
  }

  return (
    <div className="mb-admin-poster-thumb">
      <img
        src={safeUrl}
        alt={`Poster ${title || 'phim'}`}
        loading="lazy"
        className="mb-admin-poster-thumb__img"
        onError={() => setFailedSrc(safeUrl)}
      />
    </div>
  );
}

function StatusIcon({ visible }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {visible ? (
        <path d="M20 6 9 17l-5-5" />
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M5 5l14 14" />
        </>
      )}
    </svg>
  );
}

/**
 * Trang Quản lý phim (/admin/movies):
 * Phân trang server-side (tối đa 50/trang), tìm kiếm debounce, thêm/sửa phim, ẩn/hiện lại phim.
 */
export function AdminMoviesPage() {
  const { sessionGen } = useAuth();
  const [messageApi, contextHolder] = message.useMessage();

  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState({
    page: 1,
    pageSize: ADMIN_MOVIES_DEFAULT_PAGE_SIZE,
    keyword: '',
    revision: 1,
  });

  const [moviesState, setMoviesState] = useState({
    settledRevision: 0,
    result: EMPTY_MOVIES_PAGE,
    error: null,
  });

  const [genresRevision, setGenresRevision] = useState(1);
  const [genresState, setGenresState] = useState({
    settledRevision: 0,
    items: [],
    error: null,
  });

  const [drawerState, setDrawerState] = useState({
    open: false,
    mode: 'create',
    movie: null,
  });

  const [loadingEditId, setLoadingEditId] = useState(null);
  const [togglingMovieId, setTogglingMovieId] = useState(null);
  const actionCoordinatorRef = useRef(createOperationCoordinator());

  const moviesLoading = moviesState.settledRevision !== query.revision;
  const moviesError =
    !moviesLoading && moviesState.settledRevision === query.revision
      ? moviesState.error
      : null;
  const moviesResult = moviesState.result;

  const genresLoading = genresState.settledRevision !== genresRevision;
  const genresError =
    !genresLoading && genresState.settledRevision === genresRevision
      ? genresState.error
      : null;

  useEffect(() => {
    const actionCoordinator = actionCoordinatorRef.current;
    return () => {
      actionCoordinator.abortAll();
    };
  }, []);

  // Debounce từ khóa tìm kiếm 350ms và luôn reset về trang 1 khi keyword thay đổi
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === query.keyword) {
      return undefined;
    }

    const timerId = window.setTimeout(() => {
      setQuery((prev) =>
        prev.keyword === trimmed
          ? prev
          : {
              ...prev,
              keyword: trimmed,
              page: 1,
              revision: prev.revision + 1,
            }
      );
    }, 350);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [searchInput, query.keyword]);

  // Tải danh sách thể loại từ GET /api/admin/genres
  useEffect(() => {
    const activeRevision = genresRevision;
    const controller = new AbortController();
    let active = true;

    getAdminGenres({ signal: controller.signal })
      .then((data) => {
        if (!active || controller.signal.aborted || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setGenresState((prev) =>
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
        setGenresState((prev) =>
          activeRevision < prev.settledRevision
            ? prev
            : {
                ...prev,
                settledRevision: activeRevision,
                error: formatAdminErrorMessage(
                  error,
                  'Không thể tải danh sách thể loại.'
                ),
              }
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [genresRevision, sessionGen]);

  // Tải danh sách phim phân trang server-side từ GET /api/admin/movies (bỏ qua kết quả request cũ)
  useEffect(() => {
    const { page, pageSize, keyword, revision: activeRevision } = query;
    const controller = new AbortController();
    let active = true;

    getAdminMovies(
      { page, pageSize, keyword },
      { signal: controller.signal }
    )
      .then((data) => {
        if (!active || controller.signal.aborted || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }

        const normalized = normalizeAdminMoviesPage(data, page, pageSize);
        const recoveryPage = getAdminPageRecovery(normalized, page);
        if (recoveryPage !== null) {
          setQuery((prev) => ({
            ...prev,
            page: recoveryPage,
            revision: prev.revision + 1,
          }));
          return;
        }

        setMoviesState((prev) =>
          activeRevision < prev.settledRevision
            ? prev
            : {
                settledRevision: activeRevision,
                result: normalized,
                error: null,
              }
        );
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !active || getCurrentAuthSessionGen() !== sessionGen) {
          return;
        }
        setMoviesState((prev) =>
          activeRevision < prev.settledRevision
            ? prev
            : {
                settledRevision: activeRevision,
                result: EMPTY_MOVIES_PAGE,
                error: formatAdminErrorMessage(
                  error,
                  'Không thể tải danh sách phim. Vui lòng thử lại.'
                ),
              }
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [query, sessionGen]);

  const reloadMovies = () => {
    setQuery((prev) => ({
      ...prev,
      revision: prev.revision + 1,
    }));
  };

  const handleSearchSubmit = (event) => {
    event.preventDefault();
    const trimmed = searchInput.trim();
    setQuery((prev) => ({
      ...prev,
      keyword: trimmed,
      page: 1,
      revision: prev.revision + 1,
    }));
  };

  const handleResetSearch = () => {
    setSearchInput('');
    setQuery((prev) => ({
      ...prev,
      keyword: '',
      page: 1,
      revision: prev.revision + 1,
    }));
  };

  const handleTableChange = (pagination) => {
    const nextPageSize = clampAdminPageSize(pagination.pageSize, query.pageSize);
    const sizeChanged = nextPageSize !== query.pageSize;
    const nextPage = sizeChanged ? 1 : pagination.current || 1;

    setQuery((prev) => ({
      ...prev,
      page: nextPage,
      pageSize: nextPageSize,
      revision: prev.revision + 1,
    }));
  };

  // Mở form thêm mới: hủy mọi yêu cầu GET sửa phim đang dở (không hủy mutation đang chạy) để tránh ghi đè Drawer
  const handleOpenCreate = () => {
    if (!actionCoordinatorRef.current.cancelReadAndInvalidate()) {
      return;
    }
    setLoadingEditId(null);
    setDrawerState({
      open: true,
      mode: 'create',
      movie: null,
    });
  };

  // Mở form sửa phim: dùng coordinator (runRead) để gắn request identity, tránh kết quả cũ ghi đè Drawer tạo mới
  const handleOpenEdit = async (movieId) => {
    await actionCoordinatorRef.current.runRead(
      async ({ signal, isCurrent }) => {
        try {
          const latestMovie = await getAdminMovieById(movieId, { signal });
          if (!isCurrent() || getCurrentAuthSessionGen() !== sessionGen) {
            return;
          }
          setDrawerState({
            open: true,
            mode: 'edit',
            movie: latestMovie,
          });
        } catch (error) {
          if (isRequestCanceled(error, signal) || !isCurrent()) {
            return;
          }
          messageApi.error(
            formatAdminErrorMessage(error, 'Không thể tải thông tin chi tiết phim.')
          );
          if (error?.response?.status === 404) {
            reloadMovies();
          }
        }
      },
      {
        onStart: () => {
          setLoadingEditId(movieId);
        },
        onFinally: () => {
          setLoadingEditId(null);
        },
      }
    );
  };

  // Ẩn phim: khóa đồng bộ qua coordinator trước await đầu tiên, không abort mutation đang chạy
  const handleHideMovie = async (movie) => {
    await actionCoordinatorRef.current.runLocked(
      async ({ signal, isCurrent }) => {
        try {
          await hideAdminMovie(movie.id, { signal });
          if (!isCurrent() || getCurrentAuthSessionGen() !== sessionGen) {
            return;
          }
          messageApi.success(`Đã ẩn phim "${movie.title}".`);
          reloadMovies();
        } catch (error) {
          if (isRequestCanceled(error, signal) || !isCurrent()) {
            return;
          }
          messageApi.error(
            formatAdminErrorMessage(error, 'Không thể ẩn phim. Vui lòng thử lại.')
          );
          if (error?.response?.status === 404 || error?.response?.status === 409) {
            reloadMovies();
          }
        }
      },
      {
        onStart: () => {
          setTogglingMovieId(movie.id);
        },
        onFinally: () => {
          setTogglingMovieId(null);
        },
      }
    );
  };

  // Hiện lại phim: khóa đồng bộ, luôn GET bản mới nhất, ánh xạ đầy đủ sang UpsertMovieRequest (gồm genreIds) rồi PUT
  const handleShowMovie = async (movie) => {
    await actionCoordinatorRef.current.runLocked(
      async ({ signal, isCurrent }) => {
        try {
          await showMovieAgainWithFullPut(movie.id, {
            getMovieById: getAdminMovieById,
            updateMovie: updateAdminMovie,
            signal,
          });
          if (!isCurrent() || getCurrentAuthSessionGen() !== sessionGen) {
            return;
          }
          messageApi.success(`Đã hiện lại phim "${movie.title}".`);
          reloadMovies();
        } catch (error) {
          if (isRequestCanceled(error, signal) || !isCurrent()) {
            return;
          }
          messageApi.error(
            formatAdminErrorMessage(error, 'Không thể hiện lại phim. Vui lòng thử lại.')
          );
          if (error?.response?.status === 404 || error?.response?.status === 409) {
            reloadMovies();
          }
        }
      },
      {
        onStart: () => {
          setTogglingMovieId(movie.id);
        },
        onFinally: () => {
          setTogglingMovieId(null);
        },
      }
    );
  };

  const handleMovieSaved = (savedMovie, savedMode) => {
    setDrawerState({ open: false, mode: 'create', movie: null });
    messageApi.success(
      savedMode === 'edit'
        ? `Đã cập nhật phim "${savedMovie?.title || ''}".`
        : `Đã thêm phim "${savedMovie?.title || ''}".`
    );
    if (savedMode === 'create') {
      setQuery((prev) => ({
        ...prev,
        page: 1,
        revision: prev.revision + 1,
      }));
    } else {
      reloadMovies();
    }
  };

  const columns = [
    {
      title: 'Poster',
      dataIndex: 'posterUrl',
      key: 'poster',
      width: 72,
      render: (posterUrl, record) => (
        <PosterThumb src={posterUrl} title={record.title} />
      ),
    },
    {
      title: 'Tên phim',
      dataIndex: 'title',
      key: 'title',
      width: 240,
      render: (title, record) => (
        <div className="mb-admin-movie-cell">
          <span className="mb-admin-movie-cell__title">{title}</span>
          <span className="mb-admin-movie-cell__meta">
            {record.language || 'Chưa cập nhật'}
            {record.director ? ` · Đạo diễn: ${record.director}` : ''}
          </span>
        </div>
      ),
    },
    {
      title: 'Thể loại',
      dataIndex: 'genres',
      key: 'genres',
      width: 200,
      render: (genres) =>
        Array.isArray(genres) && genres.length > 0 ? (
          <div className="mb-admin-genres-cell">
            {genres.map((genre) => (
              <Tag key={genre.id}>{translateGenreName(genre.name)}</Tag>
            ))}
          </div>
        ) : (
          <span>—</span>
        ),
    },
    {
      title: 'Thời lượng',
      dataIndex: 'duration',
      key: 'duration',
      width: 110,
      render: (duration) => `${duration} phút`,
    },
    {
      title: 'Ngày phát hành',
      dataIndex: 'releaseDate',
      key: 'releaseDate',
      width: 130,
      render: (releaseDate) => formatDateOnlyVi(releaseDate),
    },
    {
      title: 'Định dạng',
      dataIndex: 'movieFormat',
      key: 'movieFormat',
      width: 100,
      render: (format) => <Tag>{format || '—'}</Tag>,
    },
    {
      title: 'Độ tuổi',
      dataIndex: 'ageRating',
      key: 'ageRating',
      width: 100,
      render: (ageRating) => {
        const meta = getAgeRatingMeta(ageRating);
        const colorMap = {
          safe: 'green',
          info: 'blue',
          caution: 'gold',
          warning: 'orange',
          restricted: 'red',
          neutral: 'default',
        };
        return (
          <Tag color={colorMap[meta.tone] || 'default'} title={meta.label}>
            {meta.badgeText}
          </Tag>
        );
      },
    },
    {
      title: 'Trạng thái',
      dataIndex: 'isShowing',
      key: 'isShowing',
      width: 145,
      render: (isShowing) =>
        isShowing ? (
          <Tag color="green" className="mb-admin-status-tag">
            <StatusIcon visible />
            <span>Đang hiển thị</span>
          </Tag>
        ) : (
          <Tag color="default" className="mb-admin-status-tag">
            <StatusIcon visible={false} />
            <span>Đã ẩn</span>
          </Tag>
        ),
    },
    {
      title: 'Thao tác',
      key: 'actions',
      width: 180,
      render: (_, record) => {
        const isRowBusy =
          loadingEditId === record.id || togglingMovieId === record.id;
        const anyRowBusy = loadingEditId !== null || togglingMovieId !== null;

        return (
          <div className="mb-admin-row-actions">
            <Button
              size="small"
              onClick={() => handleOpenEdit(record.id)}
              loading={loadingEditId === record.id}
              disabled={anyRowBusy && loadingEditId !== record.id}
            >
              Sửa
            </Button>

            {record.isShowing ? (
              <Popconfirm
                title="Ẩn phim này?"
                description="Phim sẽ không còn hiển thị trên trang khách hàng và không thể tạo suất chiếu mới."
                okText="Ẩn phim"
                cancelText="Hủy"
                okButtonProps={{ danger: true }}
                onConfirm={() => handleHideMovie(record)}
                disabled={anyRowBusy}
              >
                <Button
                  size="small"
                  danger
                  loading={togglingMovieId === record.id}
                  disabled={anyRowBusy && !isRowBusy}
                >
                  Ẩn
                </Button>
              </Popconfirm>
            ) : (
              <Popconfirm
                title="Hiện lại phim này?"
                description="Hệ thống sẽ tải dữ liệu mới nhất của phim và bật lại trạng thái hiển thị."
                okText="Hiện lại"
                cancelText="Hủy"
                onConfirm={() => handleShowMovie(record)}
                disabled={anyRowBusy}
              >
                <Button
                  size="small"
                  type="default"
                  className="mb-admin-action-show"
                  loading={togglingMovieId === record.id}
                  disabled={anyRowBusy && !isRowBusy}
                >
                  Hiện lại
                </Button>
              </Popconfirm>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="mb-admin-page">
      {contextHolder}

      <div className="mb-admin-page__header">
        <div>
          <h1 className="mb-admin-page__title">Quản lý phim</h1>
          <p className="mb-admin-page__subtitle">
            {moviesLoading
              ? 'Đang tải danh sách phim...'
              : moviesError
                ? 'Không thể tải dữ liệu phim'
                : `Tổng cộng ${moviesResult.totalCount} phim trong hệ thống`}
          </p>
        </div>

        <div className="mb-admin-page__actions">
          <Button onClick={reloadMovies} disabled={moviesLoading}>
            Làm mới
          </Button>
          <Button
            type="primary"
            onClick={handleOpenCreate}
            disabled={togglingMovieId !== null}
          >
            + Thêm phim mới
          </Button>
        </div>
      </div>

      <form
        className="mb-surface mb-admin-toolbar"
        onSubmit={handleSearchSubmit}
        role="search"
        aria-label="Tìm kiếm phim quản trị"
      >
        <div className="mb-admin-toolbar__row">
          <div className="mb-admin-toolbar__field mb-admin-toolbar__field--search">
            <label htmlFor="admin-movie-search" className="mb-admin-toolbar__label">
              Tìm theo tên phim
            </label>
            <div className="mb-admin-toolbar__search-group">
              <Input
                id="admin-movie-search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Nhập từ khóa tên phim..."
                allowClear
                maxLength={200}
              />
              <Button type="primary" htmlType="submit">
                Tìm
              </Button>
            </div>
          </div>

          {Boolean(query.keyword) && (
            <div className="mb-admin-toolbar__buttons">
              <Button onClick={handleResetSearch}>Xóa từ khóa</Button>
            </div>
          )}
        </div>
      </form>

      <div className="mb-surface mb-admin-table-card">
        {moviesError ? (
          <div className="mb-admin-state-box" role="alert">
            <Alert
              type="error"
              showIcon
              title="Không thể tải danh sách phim"
              description={moviesError}
              action={
                <Button type="primary" onClick={reloadMovies}>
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
              dataSource={moviesResult.items}
              loading={moviesLoading}
              scroll={{ x: 1120 }}
              onChange={handleTableChange}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      query.keyword
                        ? `Không tìm thấy phim nào khớp từ khóa "${query.keyword}".`
                        : 'Chưa có phim nào trong hệ thống.'
                    }
                  >
                    {query.keyword ? (
                      <Button onClick={handleResetSearch}>Xóa từ khóa</Button>
                    ) : (
                      <Button type="primary" onClick={handleOpenCreate}>
                        Thêm phim đầu tiên
                      </Button>
                    )}
                  </Empty>
                ),
              }}
              pagination={{
                current: query.page,
                pageSize: query.pageSize,
                total: moviesResult.totalCount,
                showSizeChanger: true,
                pageSizeOptions: ['10', '20', '50'],
                showTotal: (total, range) =>
                  total > 0
                    ? `Hiển thị ${range[0]}–${range[1]} trên ${total} phim`
                    : '0 phim',
              }}
            />
          </div>
        )}
      </div>

      <MovieFormDrawer
        open={drawerState.open}
        mode={drawerState.mode}
        initialMovie={drawerState.movie}
        genres={genresState.items}
        genresLoading={genresLoading}
        genresError={genresError}
        onReloadGenres={() => setGenresRevision((r) => r + 1)}
        onClose={() => {
          actionCoordinatorRef.current.cancelReadAndInvalidate();
          setLoadingEditId(null);
          setDrawerState({ open: false, mode: 'create', movie: null });
        }}
        onSaved={handleMovieSaved}
      />
    </div>
  );
}
