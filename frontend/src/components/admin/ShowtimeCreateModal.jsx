import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Form, Input, Modal, Select } from 'antd';
import { createAdminShowtime, getAdminRooms } from '../../api/adminApi';
import {
  buildCreateShowtimeRequest,
  createSubmitLock,
  formatAdminErrorMessage,
  formatDateToVietnamDateTimeInput,
  getSuggestedVietnamStartTimeInput,
  isValidTicketPrice,
  mapValidationProblemToFormFields,
  parseVietnamDateTimeInput,
  resolveCurrentRoomsView,
} from '../../utils/adminHelpers';
import { isRequestCanceled } from '../../utils/movieHelpers';
import { AdminMovieSelect } from './AdminMovieSelect';

const SHOWTIME_FORM_FIELDS = ['movieId', 'roomId', 'startTime', 'ticketPrice'];

/**
 * Modal tạo suất chiếu mới cho Admin.
 * Gửi đúng CreateShowtimeRequest { movieId, roomId, startTime (UTC ISO), ticketPrice }.
 * Tuyệt đối không gửi endTime vì backend tự tính từ thời lượng phim.
 */
export function ShowtimeCreateModal({
  open,
  cinemas,
  cinemasLoading,
  onClose,
  onCreated,
}) {
  const [form] = Form.useForm();
  const submitLockRef = useRef(createSubmitLock());
  const submitAbortRef = useRef(null);
  const alertRef = useRef(null);

  const [selectedCinemaId, setSelectedCinemaId] = useState(null);
  const [roomsRetryCount, setRoomsRetryCount] = useState(0);
  const [roomsFetch, setRoomsFetch] = useState({
    settledKey: '',
    items: [],
    error: null,
  });
  const [submitting, setSubmitting] = useState(false);
  const [formErrors, setFormErrors] = useState([]);

  const activeCinemas = useMemo(
    () => (Array.isArray(cinemas) ? cinemas.filter((c) => Boolean(c.isActive)) : []),
    [cinemas]
  );

  const currentRoomsKey =
    open && selectedCinemaId ? `${selectedCinemaId}|${roomsRetryCount}` : '';
  const currentRoomsView = resolveCurrentRoomsView(roomsFetch, currentRoomsKey);
  const roomsLoading = Boolean(currentRoomsKey) && currentRoomsView.loading;
  const roomsError = currentRoomsKey ? currentRoomsView.error : null;

  const activeRooms = useMemo(() => {
    if (!currentRoomsKey || currentRoomsView.loading) {
      return [];
    }
    return currentRoomsView.items.filter((r) => Boolean(r.isActive));
  }, [currentRoomsKey, currentRoomsView]);

  useEffect(() => {
    return () => {
      submitAbortRef.current?.abort();
    };
  }, []);

  // Khởi tạo giá trị mặc định cho form khi mở Modal
  useEffect(() => {
    if (!open) {
      return;
    }

    form.resetFields();
    form.setFieldsValue({
      startTime: getSuggestedVietnamStartTimeInput(),
      ticketPrice: '90000',
    });
  }, [open, form]);

  // Tải danh sách phòng thuộc rạp đã chọn (chỉ hiển thị phòng đang hoạt động, chặn response cũ)
  useEffect(() => {
    if (!open || !selectedCinemaId) {
      return undefined;
    }

    const targetCinemaId = selectedCinemaId;
    const targetKey = `${targetCinemaId}|${roomsRetryCount}`;
    const controller = new AbortController();
    let active = true;

    getAdminRooms({ cinemaId: targetCinemaId }, { signal: controller.signal })
      .then((data) => {
        if (!active || controller.signal.aborted) {
          return;
        }
        setRoomsFetch({
          settledKey: targetKey,
          items: Array.isArray(data) ? data : [],
          error: null,
        });
      })
      .catch((error) => {
        if (isRequestCanceled(error, controller.signal) || !active) {
          return;
        }
        setRoomsFetch({
          settledKey: targetKey,
          items: [],
          error: formatAdminErrorMessage(
            error,
            'Không thể tải danh sách phòng của rạp đã chọn.'
          ),
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [open, selectedCinemaId, roomsRetryCount]);

  const resetModalState = () => {
    setFormErrors([]);
    setSelectedCinemaId(null);
    setRoomsRetryCount(0);
    setRoomsFetch({ settledKey: '', items: [], error: null });
  };

  const handleCinemaChange = (nextCinemaId) => {
    const normalized = nextCinemaId ?? null;
    setSelectedCinemaId(normalized);
    setRoomsRetryCount(0);
    if (!normalized) {
      setRoomsFetch({ settledKey: '', items: [], error: null });
    }
    // Đổi rạp bắt buộc reset phòng chiếu đã chọn
    form.setFieldValue('roomId', undefined);
  };

  const handleCancel = () => {
    if (submitting || submitLockRef.current.isLocked()) {
      return;
    }
    resetModalState();
    onClose();
  };

  const handleFinish = async (values) => {
    await submitLockRef.current.run(async () => {
      const controller = new AbortController();
      submitAbortRef.current = controller;
      setSubmitting(true);
      setFormErrors([]);

      try {
        const payload = buildCreateShowtimeRequest(values);
        const created = await createAdminShowtime(payload, {
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          return;
        }

        resetModalState();
        onCreated(created);
      } catch (error) {
        if (isRequestCanceled(error, controller.signal)) {
          return;
        }

        const status = error?.response?.status;
        const { fieldErrors, unmappedMessages } = mapValidationProblemToFormFields(
          error,
          SHOWTIME_FORM_FIELDS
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
              'Không thể tạo suất chiếu. Vui lòng kiểm tra lại thông tin.'
            ),
          ]);
        }

        window.requestAnimationFrame(() => {
          alertRef.current?.focus();
        });
      } finally {
        if (submitAbortRef.current === controller) {
          submitAbortRef.current = null;
          setSubmitting(false);
        }
      }
    });
  };

  return (
    <Modal
      title="Tạo suất chiếu mới"
      open={open}
      onCancel={handleCancel}
      afterOpenChange={(visible) => {
        if (!visible) {
          resetModalState();
        }
      }}
      destroyOnHidden
      mask={{ closable: !submitting }}
      keyboard={!submitting}
      width={600}
      footer={[
        <Button key="cancel" onClick={handleCancel} disabled={submitting}>
          Hủy
        </Button>,
        <Button
          key="submit"
          type="primary"
          loading={submitting}
          disabled={submitting}
          onClick={() => form.submit()}
        >
          Tạo suất chiếu
        </Button>,
      ]}
    >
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
            title="Không thể tạo suất chiếu"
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

      {roomsError && (
        <Alert
          type="warning"
          showIcon
          className="mb-admin-form-alert"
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

      <Form
        form={form}
        layout="vertical"
        onFinish={handleFinish}
        disabled={submitting}
        scrollToFirstError
      >
        <Form.Item
          name="movieId"
          label="Phim đang hiển thị"
          rules={[
            {
              required: true,
              message: 'Vui lòng chọn phim đang hiển thị.',
            },
          ]}
        >
          <AdminMovieSelect
            onlyShowing
            allowClear
            placeholder="Tìm và chọn phim đang hiển thị..."
            ariaLabel="Chọn phim đang hiển thị"
          />
        </Form.Item>

        <div className="mb-admin-form-grid">
          <Form.Item
            name="cinemaId"
            label="Rạp chiếu đang hoạt động"
            rules={[
              {
                required: true,
                message: 'Vui lòng chọn rạp chiếu đang hoạt động.',
              },
            ]}
          >
            <Select
              placeholder="Chọn rạp chiếu"
              loading={cinemasLoading}
              showSearch
              optionFilterProp="label"
              onChange={handleCinemaChange}
              options={activeCinemas.map((cinema) => ({
                value: cinema.id,
                label: `${cinema.name} (${cinema.city})`,
              }))}
              notFoundContent="Không có rạp đang hoạt động."
            />
          </Form.Item>

          <Form.Item
            name="roomId"
            label="Phòng chiếu đang hoạt động"
            rules={[
              {
                required: true,
                message: 'Vui lòng chọn phòng chiếu.',
              },
            ]}
          >
            <Select
              placeholder={
                !selectedCinemaId
                  ? 'Chọn rạp chiếu trước'
                  : roomsLoading
                    ? 'Đang tải phòng...'
                    : 'Chọn phòng chiếu'
              }
              disabled={!selectedCinemaId || roomsLoading}
              loading={roomsLoading}
              showSearch
              optionFilterProp="label"
              options={activeRooms.map((room) => ({
                value: room.id,
                label: `${room.roomNumber} (${room.rowCount * room.seatsPerRow} ghế)`,
              }))}
              notFoundContent={
                selectedCinemaId
                  ? 'Rạp này chưa có phòng đang hoạt động.'
                  : 'Vui lòng chọn rạp trước.'
              }
            />
          </Form.Item>

          <Form.Item
            name="startTime"
            label="Ngày và giờ bắt đầu (GMT+7)"
            rules={[
              {
                validator: (_, value) => {
                  const parsed = parseVietnamDateTimeInput(value);
                  if (!parsed) {
                    return Promise.reject(
                      new Error('Vui lòng chọn ngày và giờ bắt đầu hợp lệ theo GMT+7.')
                    );
                  }
                  if (parsed.getTime() <= Date.now()) {
                    return Promise.reject(
                      new Error('Thời gian bắt đầu phải ở tương lai.')
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input
              type="datetime-local"
              min={formatDateToVietnamDateTimeInput(new Date())}
            />
          </Form.Item>

          <Form.Item
            name="ticketPrice"
            label="Giá vé cơ bản (VND)"
            validateTrigger={['onChange', 'onBlur']}
            rules={[
              {
                validator: (_, value) => {
                  const isEmpty =
                    value === null ||
                    value === undefined ||
                    (typeof value === 'string' && value.trim() === '');
                  if (isEmpty) {
                    return Promise.reject(new Error('Vui lòng nhập giá vé cơ bản.'));
                  }
                  if (!isValidTicketPrice(value)) {
                    return Promise.reject(
                      new Error('Giá vé phải là số nguyên dương, tối đa 12 chữ số.')
                    );
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            {/* Dùng Input dạng văn bản số (inputMode="numeric") để giữ nguyên giá trị người dùng nhập,
                tránh InputNumber tự động ép biên (0 -> 1) hoặc làm tròn thập phân (80000.5 -> 80001) khi blur/submit. */}
            <Input
              inputMode="numeric"
              autoComplete="off"
              placeholder="Ví dụ: 90000"
              suffix="VND"
            />
          </Form.Item>
        </div>

        <p className="mb-admin-helper-note">
          Giờ bắt đầu được nhập theo múi giờ Việt Nam (GMT+7) và tự động quy đổi sang UTC khi gửi lên máy chủ. Giờ kết thúc do hệ thống tự tính theo thời lượng phim.
        </p>
      </Form>
    </Modal>
  );
}
