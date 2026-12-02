using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace CinemaBooking.Infrastructure.Services;

public class BookingExpiryService : IBookingExpiryService
{
    private readonly AppDbContext _db;
    private readonly TimeProvider _clock;

    public BookingExpiryService(AppDbContext db, TimeProvider clock)
    {
        _db = db;
        _clock = clock;
    }

    public async Task<int> ReleaseExpiredAsync(CancellationToken ct = default)
    {
        var now = _clock.GetUtcNow().UtcDateTime;

        // Kiểm tra trạng thái ngay trong UPDATE để không ghi đè đơn đã Paid.
        var expired = await _db.Bookings
            .Where(b => b.Status == BookingStatus.Pending && b.ExpiresAt <= now)
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(b => b.Status, BookingStatus.Expired),
                ct);

        // Luôn nhả ghế, kể cả khi expired == 0: lượt sau tự sửa được trường hợp
        // lượt trước đã đổi trạng thái nhưng bị lỗi trước khi nhả ghế.
        // Điều kiện IsActive giúp gọi lại nhiều lần không cập nhật ghế đã nhả.
        await _db.BookingDetails
            .Where(d => d.IsActive &&
                (d.Booking.Status == BookingStatus.Expired ||
                 d.Booking.Status == BookingStatus.Cancelled))
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(d => d.IsActive, false),
                ct);

        return expired;
    }
}
