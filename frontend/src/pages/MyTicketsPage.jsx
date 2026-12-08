import { useEffect, useState } from 'react';
import { Alert, Button, Empty, Pagination, Skeleton } from 'antd';
import { Link } from 'react-router-dom';
import { getMyBookings } from '../api/bookingApi';
import { useAuth } from '../contexts/AuthContext';
import { getCurrentAuthSessionGen } from '../utils/authStorage';
import { formatVietnamDateTime } from '../utils/dateTime';
import { formatSeatPriceVnd } from '../utils/seatHelpers';
import { groupTickets, ticketPageRecovery } from '../utils/ticketHelpers';
import './BookingDetailPage.css';
import './CustomerPages.css';

const STATUS = {
  Paid: ['Đã thanh toán', 'paid', 'M5 12l4 4L19 6'],
  Pending: ['Chờ thanh toán', 'pending', 'M12 7v5l3 2'],
  Cancelled: ['Đã hủy', 'cancelled', 'M8 8l8 8M16 8l-8 8'],
  Expired: ['Đã hết hạn', 'expired', 'M8 8l8 8M16 8l-8 8'],
};

function TicketCard({ booking }) {
  const [label, statusClass, iconPath] = STATUS[booking.status] || ['Không xác định', 'cancelled', 'M12 8v5M12 16h.01'];
  return (
    <article className={`mb-surface mb-ticket${booking.status === 'Paid' ? ' mb-ticket--paid' : ''}`}>
      <div className="mb-ticket__body">
        <span className={`mb-booking-status mb-booking-status--${statusClass}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="10" /><path d={iconPath} />
          </svg>{label}
        </span>
        <h3>{booking.movieTitle}</h3>
        <p>{booking.cinemaName}</p>
        <p>{Number.isFinite(Date.parse(booking.startTime)) ? formatVietnamDateTime(booking.startTime) : 'Chưa có giờ chiếu hợp lệ'}</p>
        <p>{booking.seatCount} ghế · {formatSeatPriceVnd(booking.totalAmount)}</p>
      </div>
      <div className="mb-ticket__stub">
        <span>Mã đặt vé</span>
        <strong>{booking.bookingCode}</strong>
        <Link to={`/bookings/${booking.id}`} className="mb-btn mb-btn--secondary"
          aria-label={`Xem chi tiết đơn ${booking.bookingCode}`}>Xem chi tiết</Link>
      </div>
    </article>
  );
}

function MyTicketsContent({ sessionGen }) {
  const [request, setRequest] = useState({ page: 1, attempt: 0 });
  const [state, setState] = useState({ request: null, data: null, error: false });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && getCurrentAuthSessionGen() === sessionGen;
    getMyBookings(request.page, { signal: controller.signal }).then((data) => {
      if (!isCurrent()) return;
      if (!Array.isArray(data?.items)) throw new Error('Dữ liệu vé không hợp lệ.');
      const recoveryPage = ticketPageRecovery(data, request.page);
      if (recoveryPage !== null) {
        setRequest({ page: recoveryPage, attempt: 0 });
        return;
      }
      setState({ request, data, error: false });
    }).catch(() => {
      if (isCurrent()) setState({ request, data: null, error: true });
    });
    return () => controller.abort();
  }, [request, sessionGen]);
  const loading = state.request !== request;
  const items = state.data?.items || [];
  const groups = groupTickets(items, now);
  return (
    <div className="mb-customer-page">
      <h1>Vé của tôi</h1>
      <p className="mb-customer-intro">Xem vé đã xác nhận và theo dõi các đơn đặt vé của bạn.</p>
      {loading ? <div className="mb-surface mb-customer-panel" aria-busy="true"><Skeleton active paragraph={{ rows: 6 }} /></div>
        : state.error ? <Alert type="error" showIcon title="Không thể tải vé của bạn"
          description="Vui lòng kiểm tra kết nối và thử lại."
          action={<Button onClick={() => setRequest((prev) => ({ ...prev, attempt: prev.attempt + 1 }))}>Thử lại</Button>} />
          : items.length === 0 ? <div className="mb-surface mb-customer-panel"><Empty description={state.data?.totalCount > 0
            ? 'Trang này chưa có dữ liệu vé. Vui lòng tải lại hoặc chọn trang khác.' : 'Bạn chưa có đơn đặt vé nào.'} />
            {state.data?.totalCount > 0 && <Button onClick={() => setRequest((prev) => ({ page: 1, attempt: prev.attempt + 1 }))}>Tải lại vé</Button>}
            <Link to="/" className="mb-btn mb-btn--primary">Khám phá phim</Link></div>
            : groups.map(([key, title, bookings]) => bookings.length > 0 && (
              <section key={key} className="mb-ticket-group" aria-labelledby={`tickets-${key}`}>
                <h2 id={`tickets-${key}`}>{title} <span>({bookings.length})</span></h2>
                <div className="mb-ticket-list">{bookings.map((booking) => <TicketCard key={booking.id} booking={booking} />)}</div>
              </section>
            ))}
      {!loading && state.data && (state.data.totalCount > 50 || request.page > 1) && (
        <div className="mb-ticket-pagination">
          <p>Các nhóm vé bên trên thuộc trang {request.page}. Tổng cộng {state.data.totalCount} đơn.</p>
          <Pagination current={request.page} pageSize={50} total={state.data.totalCount} showSizeChanger={false}
            onChange={(page) => setRequest({ page, attempt: 0 })} />
        </div>
      )}
    </div>
  );
}

export function MyTicketsPage() {
  const { sessionGen } = useAuth();
  return <MyTicketsContent key={sessionGen} sessionGen={sessionGen} />;
}
