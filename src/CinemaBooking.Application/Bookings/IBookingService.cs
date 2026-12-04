
using CinemaBooking.Application.Common;

namespace CinemaBooking.Application.Bookings;

public interface IBookingService
{
    // Tạo đơn đặt vé
    Task<BookingDto> CreateAsync(
        int userId,
        CreateBookingRequest request,
        CancellationToken ct = default);

    // Lấy danh sách đơn của người dùng
    Task<PagedResult<BookingSummaryDto>> GetMyBookingsAsync(
        int userId,
        int page,
        int pageSize,
        CancellationToken ct = default);

    // Lấy chi tiết đơn hàng
    Task<BookingDetailDto> GetBookingDetailAsync(
        int userId,
        int bookingId,
        CancellationToken ct = default);

    // Hủy đơn và nhả ghế
    Task CancelAsync(
        int userId,
        int bookingId,
        CancellationToken ct = default);
}
