import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  Select,
  Space,
  Switch,
} from 'antd';
import { createAdminMovie, updateAdminMovie } from '../../api/adminApi';
import {
  AGE_RATING_OPTIONS,
  ALLOWED_AGE_RATINGS,
  MAX_MOVIE_URL_LENGTH,
  buildUpsertMovieRequest,
  createSubmitLock,
  formatAdminErrorMessage,
  isValidDateOnlyString,
  isValidMovieDuration,
  isValidOptionalHttpUrl,
  isValidOptionalImageUrl,
  mapMovieDtoToUpsertRequest,
  mapValidationProblemToFormFields,
} from '../../utils/adminHelpers';
import { getTodayVietnamDateString } from '../../utils/dateTime';
import {
  hasUnsafeUrlCharacters,
  isRequestCanceled,
  normalizeSafeImageUrl,
  translateGenreName,
} from '../../utils/movieHelpers';

const MOVIE_FORM_FIELDS = [
  'title',
  'description',
  'director',
  'actors',
  'duration',
  'releaseDate',
  'movieFormat',
  'language',
  'ageRating',
  'genreIds',
  'bannerUrl',
  'posterUrl',
  'trailerUrl',
  'isShowing',
];

function createDefaultMovieFormValues() {
  return {
    title: '',
    description: '',
    director: '',
    actors: '',
    duration: '120',
    releaseDate: getTodayVietnamDateString(),
    movieFormat: '2D',
    language: 'Tiếng Việt',
    ageRating: 'P',
    genreIds: [],
    bannerUrl: '',
    posterUrl: '',
    trailerUrl: '',
    isShowing: true,
  };
}

function ImageUrlPreview({ url, label, variant }) {
  const safeUrl = normalizeSafeImageUrl(url, { maxLength: MAX_MOVIE_URL_LENGTH });
  const [failedSrc, setFailedSrc] = useState(null);

  if (!safeUrl) {
    return null;
  }

  const failed = failedSrc === safeUrl;

  return (
    <div className={`mb-admin-image-preview mb-admin-image-preview--${variant}`}>
      {failed ? (
        <span className="mb-admin-image-preview__fallback">
          Không tải được ảnh xem trước {label.toLowerCase()}.
        </span>
      ) : (
        <img
          src={safeUrl}
          alt={`Xem trước ${label.toLowerCase()}`}
          className="mb-admin-image-preview__img"
          onError={() => setFailedSrc(safeUrl)}
        />
      )}
    </div>
  );
}

/**
 * Drawer thêm mới / chỉnh sửa phim cho Admin.
 * Khớp đầy đủ 14 trường UpsertMovieRequest và quy tắc UpsertMovieRequestValidator.
 */
export function MovieFormDrawer({
  open,
  mode,
  initialMovie,
  genres,
  genresLoading,
  genresError,
  onReloadGenres,
  onClose,
  onSaved,
}) {
  const [form] = Form.useForm();
  const watchedPosterUrl = Form.useWatch('posterUrl', form);
  const watchedBannerUrl = Form.useWatch('bannerUrl', form);
  const submitLockRef = useRef(createSubmitLock());
  const abortControllerRef = useRef(null);
  const alertRef = useRef(null);
  const initializedSessionRef = useRef(null);

  const [submitting, setSubmitting] = useState(false);
  const [formErrors, setFormErrors] = useState([]);

  const isEditMode = mode === 'edit' && Boolean(initialMovie?.id);

  // Hủy request đang chạy nếu component bị unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Khởi tạo dữ liệu form chỉ khi mở phiên mới hoặc đổi bản ghi edit (reset sạch lỗi cũ nhưng không xóa nhầm dữ liệu đang gõ)
  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }

    const sessionKey = isEditMode
      ? `edit:${initialMovie.id}`
      : 'create';

    if (initializedSessionRef.current === sessionKey) {
      return;
    }
    initializedSessionRef.current = sessionKey;

    if (isEditMode && initialMovie) {
      const mapped = mapMovieDtoToUpsertRequest(initialMovie);
      form.resetFields();
      form.setFieldsValue({
        ...mapped,
        duration: String(mapped.duration),
        description: mapped.description ?? '',
        director: mapped.director ?? '',
        bannerUrl: mapped.bannerUrl ?? '',
        posterUrl: mapped.posterUrl ?? '',
        trailerUrl: mapped.trailerUrl ?? '',
      });
    } else {
      form.resetFields();
      form.setFieldsValue(createDefaultMovieFormValues());
    }
  }, [open, isEditMode, initialMovie, form]);

  const handleCancel = () => {
    if (submitting || submitLockRef.current.isLocked()) {
      return;
    }
    setFormErrors([]);
    onClose();
  };

  const handleFinish = async (values) => {
    const lockResult = await submitLockRef.current.run(async () => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setSubmitting(true);
      setFormErrors([]);

      try {
        const payload = buildUpsertMovieRequest(values);
        const savedMovie = isEditMode
          ? await updateAdminMovie(initialMovie.id, payload, {
              signal: controller.signal,
            })
          : await createAdminMovie(payload, { signal: controller.signal });

        if (controller.signal.aborted) {
          return;
        }

        onSaved(savedMovie, isEditMode ? 'edit' : 'create');
        setFormErrors([]);
      } catch (error) {
        if (isRequestCanceled(error, controller.signal)) {
          return;
        }

        const status = error?.response?.status;
        const { fieldErrors, unmappedMessages } = mapValidationProblemToFormFields(
          error,
          MOVIE_FORM_FIELDS
        );

        if (fieldErrors.length > 0) {
          form.setFields(fieldErrors);
        }

        if (unmappedMessages.length > 0) {
          setFormErrors(unmappedMessages);
        } else if (fieldErrors.length > 0 && status === 400) {
          setFormErrors(['Vui lòng kiểm tra lại các trường thông tin được đánh dấu lỗi.']);
        } else {
          setFormErrors([
            formatAdminErrorMessage(
              error,
              isEditMode
                ? 'Không thể cập nhật thông tin phim. Vui lòng thử lại.'
                : 'Không thể thêm phim mới. Vui lòng thử lại.'
            ),
          ]);
        }

        window.requestAnimationFrame(() => {
          alertRef.current?.focus();
        });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          setSubmitting(false);
        }
      }
    });

    return lockResult;
  };

  const genreOptions = (Array.isArray(genres) ? genres : []).map((genre) => ({
    value: genre.id,
    label: translateGenreName(genre.name),
  }));

  // Kiểm tra PosterUrl / BannerUrl trên chuỗi gốc trước khi trim để không bỏ lọt ký tự điều khiển ở hai đầu.
  const validateOptionalImageUrl = (label) => (_, value) => {
    if (value === null || value === undefined || value === '') {
      return Promise.resolve();
    }
    const raw = String(value);
    if (hasUnsafeUrlCharacters(raw)) {
      return Promise.reject(
        new Error(`${label} chứa ký tự không hợp lệ.`)
      );
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return Promise.resolve();
    }
    if (trimmed.length > MAX_MOVIE_URL_LENGTH) {
      return Promise.reject(
        new Error(`${label} tối đa ${MAX_MOVIE_URL_LENGTH} ký tự.`)
      );
    }
    if (!isValidOptionalImageUrl(raw)) {
      return Promise.reject(
        new Error(
          `${label} phải là URL https hợp lệ (hoặc http trên localhost) hay đường dẫn ảnh nội bộ an toàn bắt đầu bằng / (ví dụ /posters/ten-phim.svg).`
        )
      );
    }
    return Promise.resolve();
  };

  // Giữ nguyên validation riêng cho TrailerUrl: chỉ chấp nhận URL http/https tuyệt đối, không cho đường dẫn tương đối.
  const validateOptionalTrailerUrl = (_, value) => {
    if (!value || !String(value).trim()) {
      return Promise.resolve();
    }
    const trimmed = String(value).trim();
    if (trimmed.length > MAX_MOVIE_URL_LENGTH) {
      return Promise.reject(
        new Error(`Trailer tối đa ${MAX_MOVIE_URL_LENGTH} ký tự.`)
      );
    }
    if (!isValidOptionalHttpUrl(trimmed)) {
      return Promise.reject(
        new Error('Trailer phải là đường dẫn http hoặc https hợp lệ.')
      );
    }
    return Promise.resolve();
  };

  return (
    <Drawer
      title={isEditMode ? `Chỉnh sửa phim #${initialMovie.id}` : 'Thêm phim mới'}
      open={open}
      onClose={handleCancel}
      size={640}
      afterOpenChange={(visible) => {
        if (!visible) {
          setFormErrors([]);
        }
      }}
      destroyOnHidden
      mask={{ closable: !submitting }}
      keyboard={!submitting}
      extra={
        <Space>
          <Button onClick={handleCancel} disabled={submitting}>
            Hủy
          </Button>
          <Button
            type="primary"
            loading={submitting}
            disabled={submitting}
            onClick={() => form.submit()}
          >
            {isEditMode ? 'Lưu thay đổi' : 'Thêm phim'}
          </Button>
        </Space>
      }
    >
      {genresError && (
        <Alert
          type="warning"
          showIcon
          className="mb-admin-form-alert"
          title={genresError}
          action={
            <Button size="small" onClick={onReloadGenres} disabled={genresLoading}>
              Tải lại thể loại
            </Button>
          }
        />
      )}

      {formErrors.length > 0 && (
        <div
          ref={alertRef}
          tabIndex={-1}
          role="alert"
          aria-live="assertive"
          className="mb-admin-form-alert"
        >
          <Alert
            type="error"
            showIcon
            title="Không thể lưu thông tin phim"
            description={
              formErrors.length === 1 ? (
                formErrors[0]
              ) : (
                <ul className="mb-admin-error-list">
                  {formErrors.map((msg) => (
                    <li key={msg}>{msg}</li>
                  ))}
                </ul>
              )
            }
          />
        </div>
      )}

      <Form
        form={form}
        layout="vertical"
        onFinish={handleFinish}
        disabled={submitting}
        scrollToFirstError
      >
        <div className="mb-admin-form-grid">
          <Form.Item
            name="title"
            label="Tên phim"
            className="mb-admin-form-grid__full"
            rules={[
              {
                validator: (_, value) => {
                  const trimmed = typeof value === 'string' ? value.trim() : '';
                  if (!trimmed) {
                    return Promise.reject(new Error('Tên phim không được để trống.'));
                  }
                  if (trimmed.length > 200) {
                    return Promise.reject(new Error('Tên phim tối đa 200 ký tự.'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input
              placeholder="Nhập tên phim (tối đa 200 ký tự)"
              maxLength={200}
              showCount
            />
          </Form.Item>

          <Form.Item
            name="genreIds"
            label="Thể loại"
            className="mb-admin-form-grid__full"
            rules={[
              {
                validator: (_, value) => {
                  if (!Array.isArray(value) || value.length === 0) {
                    return Promise.reject(
                      new Error('Phải chọn ít nhất một thể loại.')
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Select
              mode="multiple"
              placeholder="Chọn một hoặc nhiều thể loại"
              options={genreOptions}
              loading={genresLoading}
              optionFilterProp="label"
              showSearch
              allowClear
            />
          </Form.Item>

          <Form.Item
            name="duration"
            label="Thời lượng (phút)"
            validateTrigger={['onChange', 'onBlur']}
            rules={[
              {
                validator: (_, value) => {
                  const isEmpty =
                    value === null ||
                    value === undefined ||
                    (typeof value === 'string' && value.trim() === '');
                  if (isEmpty) {
                    return Promise.reject(new Error('Vui lòng nhập thời lượng phim.'));
                  }
                  if (!isValidMovieDuration(value)) {
                    return Promise.reject(
                      new Error('Thời lượng phải là số nguyên từ 1 đến 500 phút.')
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            {/* Giữ nguyên giá trị người dùng nhập để validation báo lỗi thay vì tự động ép 0 -> 1, 501 -> 500 hoặc làm tròn 1.5 -> 2. */}
            <Input
              inputMode="numeric"
              autoComplete="off"
              placeholder="1 - 500"
            />
          </Form.Item>

          <Form.Item
            name="releaseDate"
            label="Ngày phát hành"
            rules={[
              {
                validator: (_, value) => {
                  if (!isValidDateOnlyString(value)) {
                    return Promise.reject(
                      new Error('Ngày khởi chiếu không hợp lệ (định dạng YYYY-MM-DD).')
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input type="date" />
          </Form.Item>

          <Form.Item
            name="movieFormat"
            label="Định dạng"
            rules={[
              {
                validator: (_, value) => {
                  const trimmed = typeof value === 'string' ? value.trim() : '';
                  if (!trimmed) {
                    return Promise.reject(new Error('Định dạng không được để trống.'));
                  }
                  if (trimmed.length > 50) {
                    return Promise.reject(new Error('Định dạng tối đa 50 ký tự.'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input placeholder="Ví dụ: 2D, 3D, IMAX" maxLength={50} />
          </Form.Item>

          <Form.Item
            name="language"
            label="Ngôn ngữ"
            rules={[
              {
                validator: (_, value) => {
                  const trimmed = typeof value === 'string' ? value.trim() : '';
                  if (!trimmed) {
                    return Promise.reject(new Error('Ngôn ngữ không được để trống.'));
                  }
                  if (trimmed.length > 50) {
                    return Promise.reject(new Error('Ngôn ngữ tối đa 50 ký tự.'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input placeholder="Ví dụ: Tiếng Việt, Tiếng Anh - Phụ đề Việt" maxLength={50} />
          </Form.Item>

          <Form.Item
            name="ageRating"
            label="Phân loại độ tuổi"
            rules={[
              {
                validator: (_, value) => {
                  if (!ALLOWED_AGE_RATINGS.includes(value)) {
                    return Promise.reject(new Error('Nhãn độ tuổi không hợp lệ.'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Select options={AGE_RATING_OPTIONS} placeholder="Chọn nhãn độ tuổi" />
          </Form.Item>

          <Form.Item
            name="isShowing"
            label="Trạng thái hiển thị"
            valuePropName="checked"
          >
            <Switch checkedChildren="Đang hiển thị" unCheckedChildren="Đã ẩn" />
          </Form.Item>

          <Form.Item
            name="director"
            label="Đạo diễn"
            rules={[
              {
                validator: (_, value) => {
                  if (typeof value === 'string' && value.trim().length > 100) {
                    return Promise.reject(new Error('Tên đạo diễn tối đa 100 ký tự.'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input placeholder="Tên đạo diễn (tùy chọn)" maxLength={100} />
          </Form.Item>

          <Form.Item
            name="actors"
            label="Diễn viên"
            rules={[
              {
                validator: (_, value) => {
                  if (typeof value === 'string' && value.trim().length > 500) {
                    return Promise.reject(
                      new Error('Danh sách diễn viên tối đa 500 ký tự.')
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input placeholder="Danh sách diễn viên (tùy chọn)" maxLength={500} />
          </Form.Item>

          <Form.Item
            name="description"
            label="Mô tả nội dung"
            className="mb-admin-form-grid__full"
            rules={[
              {
                validator: (_, value) => {
                  if (typeof value === 'string' && value.trim().length > 2000) {
                    return Promise.reject(new Error('Mô tả tối đa 2000 ký tự.'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input.TextArea
              rows={4}
              placeholder="Tóm tắt nội dung phim (tối đa 2000 ký tự)"
              maxLength={2000}
              showCount
            />
          </Form.Item>

          <Form.Item
            name="posterUrl"
            label="Poster URL"
            className="mb-admin-form-grid__full"
            extra="Hỗ trợ đường dẫn ảnh nội bộ bắt đầu bằng / (ví dụ /posters/hanh-trinh-sao-bac.svg) hoặc URL https:// (tối đa 255 ký tự)."
            rules={[{ validator: validateOptionalImageUrl('Poster') }]}
          >
            <Input
              placeholder="/posters/ten-phim.svg hoặc https://example.com/poster.jpg (tùy chọn)"
              maxLength={MAX_MOVIE_URL_LENGTH}
            />
          </Form.Item>
          <div className="mb-admin-form-grid__full">
            <ImageUrlPreview url={watchedPosterUrl} label="Poster" variant="poster" />
          </div>

          <Form.Item
            name="bannerUrl"
            label="Banner URL"
            className="mb-admin-form-grid__full"
            extra="Hỗ trợ đường dẫn ảnh nội bộ bắt đầu bằng / hoặc URL https:// (tối đa 255 ký tự)."
            rules={[{ validator: validateOptionalImageUrl('Banner') }]}
          >
            <Input
              placeholder="/posters/ten-phim-banner.svg hoặc https://example.com/banner.jpg (tùy chọn)"
              maxLength={MAX_MOVIE_URL_LENGTH}
            />
          </Form.Item>
          <div className="mb-admin-form-grid__full">
            <ImageUrlPreview url={watchedBannerUrl} label="Banner" variant="banner" />
          </div>

          <Form.Item
            name="trailerUrl"
            label="Trailer URL"
            className="mb-admin-form-grid__full"
            rules={[{ validator: validateOptionalTrailerUrl }]}
          >
            <Input
              placeholder="https://www.youtube.com/watch?v=... (tùy chọn)"
              maxLength={MAX_MOVIE_URL_LENGTH}
            />
          </Form.Item>
        </div>
      </Form>
    </Drawer>
  );
}
