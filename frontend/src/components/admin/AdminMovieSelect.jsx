import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Select } from 'antd';
import { getAdminMovies } from '../../api/adminApi';
import {
  ADMIN_MOVIES_MAX_PAGE_SIZE,
  createOperationCoordinator,
  formatAdminErrorMessage,
  normalizeAdminMoviesPage,
} from '../../utils/adminHelpers';
import { isRequestCanceled } from '../../utils/movieHelpers';

/**
 * Dropdown chọn phim cho Admin:
 * Hỗ trợ tìm kiếm server-side có debounce và tải thêm trang (vì API giới hạn tối đa 50 phim/trang).
 */
export function AdminMovieSelect({
  id,
  value,
  onChange,
  onlyShowing = false,
  placeholder = 'Chọn hoặc tìm phim...',
  allowClear = true,
  disabled = false,
  ariaLabel = 'Chọn phim',
}) {
  const [searchInput, setSearchInput] = useState('');
  const [queryState, setQueryState] = useState({ keyword: '', revision: 1 });
  const [fetchState, setFetchState] = useState({
    settledRevision: 0,
    movies: [],
    page: 0,
    totalPages: 0,
    totalCount: 0,
    errorText: null,
  });
  const [selectedSnapshot, setSelectedSnapshot] = useState(null);
  const [loadMoreRevision, setLoadMoreRevision] = useState(null);

  const loadMoreCoordinatorRef = useRef(createOperationCoordinator());
  const activeRevisionRef = useRef(queryState.revision);

  useEffect(() => {
    activeRevisionRef.current = queryState.revision;
  }, [queryState.revision]);

  useEffect(() => {
    const loadMoreCoordinator = loadMoreCoordinatorRef.current;
    return () => {
      loadMoreCoordinator.abortAll();
    };
  }, []);

  // Debounce từ khóa tìm kiếm server-side (300ms)
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === queryState.keyword) {
      return undefined;
    }

    const timerId = window.setTimeout(() => {
      setQueryState((prev) =>
        prev.keyword === trimmed
          ? prev
          : { keyword: trimmed, revision: prev.revision + 1 }
      );
    }, 300);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [searchInput, queryState.keyword]);

  // Tải trang 1 mỗi khi từ khóa thay đổi (bỏ qua response cũ bằng revision + AbortController)
  useEffect(() => {
    loadMoreCoordinatorRef.current.abortAll();
    const { keyword, revision } = queryState;
    const controller = new AbortController();
    let active = true;

    getAdminMovies(
      {
        page: 1,
        pageSize: ADMIN_MOVIES_MAX_PAGE_SIZE,
        keyword,
      },
      { signal: controller.signal }
    )
      .then((data) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        const normalized = normalizeAdminMoviesPage(
          data,
          1,
          ADMIN_MOVIES_MAX_PAGE_SIZE
        );
        setFetchState((prev) =>
          revision < prev.settledRevision
            ? prev
            : {
                settledRevision: revision,
                movies: normalized.items,
                page: normalized.page,
                totalPages: normalized.totalPages,
                totalCount: normalized.totalCount,
                errorText: null,
              }
        );
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !active) {
          return;
        }
        setFetchState((prev) =>
          revision < prev.settledRevision
            ? prev
            : {
                ...prev,
                settledRevision: revision,
                errorText: formatAdminErrorMessage(
                  error,
                  'Không thể tải danh sách phim.'
                ),
              }
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [queryState]);

  const loading = fetchState.settledRevision !== queryState.revision;
  const loadingMore = loadMoreRevision === queryState.revision;
  const { movies, page, totalPages, totalCount, errorText } = fetchState;

  // Khóa đồng bộ khi tải thêm trang: không gửi trùng trang và chỉ request hiện tại mới được reset loadingMore
  const handleLoadMore = async () => {
    if (loading || page >= totalPages) {
      return;
    }

    const nextPage = page + 1;
    const revisionAtStart = activeRevisionRef.current;

    await loadMoreCoordinatorRef.current.runLocked(
      async ({ signal, isCurrent }) => {
        try {
          const data = await getAdminMovies(
            {
              page: nextPage,
              pageSize: ADMIN_MOVIES_MAX_PAGE_SIZE,
              keyword: queryState.keyword,
            },
            { signal }
          );
          if (!isCurrent() || activeRevisionRef.current !== revisionAtStart) {
            return;
          }
          const normalized = normalizeAdminMoviesPage(
            data,
            nextPage,
            ADMIN_MOVIES_MAX_PAGE_SIZE
          );
          setFetchState((prev) => {
            if (prev.settledRevision !== revisionAtStart || prev.page >= normalized.page) {
              return prev;
            }
            const map = new Map(prev.movies.map((m) => [m.id, m]));
            normalized.items.forEach((m) => map.set(m.id, m));
            return {
              ...prev,
              movies: Array.from(map.values()),
              page: normalized.page,
              totalPages: normalized.totalPages,
              totalCount: normalized.totalCount,
              errorText: null,
            };
          });
        } catch (error) {
          if (
            isRequestCanceled(error, signal) ||
            !isCurrent() ||
            activeRevisionRef.current !== revisionAtStart
          ) {
            return;
          }
          setFetchState((prev) => ({
            ...prev,
            errorText: formatAdminErrorMessage(error, 'Không thể tải thêm phim.'),
          }));
        }
      },
      {
        onStart: () => {
          setLoadMoreRevision(revisionAtStart);
        },
        onFinally: () => {
          setLoadMoreRevision((prev) => (prev === revisionAtStart ? null : prev));
        },
      }
    );
  };

  const options = useMemo(() => {
    const filtered = onlyShowing
      ? movies.filter((movie) => Boolean(movie.isShowing))
      : movies;

    const merged = new Map();
    if (
      selectedSnapshot &&
      value === selectedSnapshot.id &&
      (!onlyShowing || selectedSnapshot.isShowing)
    ) {
      merged.set(selectedSnapshot.id, selectedSnapshot);
    }
    filtered.forEach((movie) => merged.set(movie.id, movie));

    return Array.from(merged.values()).map((movie) => {
      const statusSuffix = !onlyShowing && !movie.isShowing ? ' [Đã ẩn]' : '';
      return {
        value: movie.id,
        label: `${movie.title} (${movie.duration} phút)${statusSuffix}`,
        movie,
      };
    });
  }, [movies, onlyShowing, selectedSnapshot, value]);

  const hasMore = !loading && page < totalPages;

  const handleChange = (nextValue, option) => {
    if (nextValue === undefined || nextValue === null) {
      setSelectedSnapshot(null);
      onChange?.(undefined);
      return;
    }
    if (option && !Array.isArray(option) && option.movie) {
      setSelectedSnapshot(option.movie);
    }
    onChange?.(nextValue);
  };

  return (
    <Select
      id={id}
      value={value}
      onChange={handleChange}
      showSearch={{
        filterOption: false,
        onSearch: (text) => setSearchInput(text),
      }}
      onClear={() => {
        setSearchInput('');
        setSelectedSnapshot(null);
      }}
      options={options}
      loading={loading || loadingMore}
      allowClear={allowClear}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      notFoundContent={
        errorText
          ? errorText
          : loading
            ? 'Đang tìm phim...'
            : onlyShowing
              ? 'Không tìm thấy phim đang hiển thị phù hợp.'
              : 'Không tìm thấy phim phù hợp.'
      }
      popupRender={(menu) => (
        <>
          {menu}
          {(hasMore || errorText) && (
            <div className="mb-admin-select-footer">
              <span className="mb-admin-select-footer__hint">
                {errorText
                  ? errorText
                  : `Đã tải ${movies.length}/${totalCount} phim`}
              </span>
              {hasMore && (
                <Button
                  type="link"
                  size="small"
                  loading={loadingMore}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={handleLoadMore}
                >
                  Tải thêm phim
                </Button>
              )}
            </div>
          )}
        </>
      )}
    />
  );
}
