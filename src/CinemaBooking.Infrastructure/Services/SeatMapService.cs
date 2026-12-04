using CinemaBooking.Application.Exceptions;
using CinemaBooking.Application.Seats;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace CinemaBooking.Infrastructure.Services;

public class SeatMapService : ISeatMapService
{
    private readonly AppDbContext _db;
    private readonly TimeProvider _clock;

    public SeatMapService(
        AppDbContext db,
        TimeProvider clock)
    {
        _db = db;
        _clock = clock;
    }

    public async Task<SeatMapDto> GetAsync(
        int showtimeId,
        CancellationToken ct = default)
    {
        var now = _clock.GetUtcNow().UtcDateTime;

        // 1. Kiểm tra suất chiếu tồn tại và chưa bị hủy
        var showtime = await _db.Showtimes
            .AsNoTracking()
            .Where(s => s.Id == showtimeId
                && !s.IsCancelled)
            .Select(s => new
            {
                s.Id,
                s.RoomId,
                s.TicketPrice,
                s.StartTime,
                MovieTitle = s.Movie.Title
            })
            .FirstOrDefaultAsync(ct);

        if (showtime is null)
        {
            throw new NotFoundException(
                "Không tìm thấy suất chiếu.");
        }

        // 2. Lấy những ghế đang bị chiếm
        var taken = await _db.BookingDetails
            .AsNoTracking()
            .Where(d =>
                d.ShowtimeId == showtimeId
                && d.IsActive
                && (
                    d.Booking.Status == BookingStatus.Paid
                    || (
                        d.Booking.Status == BookingStatus.Pending
                        && d.Booking.ExpiresAt > now
                    )
                ))
            .Select(d => new
            {
                d.SeatId,
                d.Booking.Status
            })
            .ToDictionaryAsync(
                x => x.SeatId,
                x => x.Status,
                ct);

        // 3. Lấy các ghế đang hoạt động trong phòng
        var seats = await _db.Seats
            .AsNoTracking()
            .Where(s => s.RoomId == showtime.RoomId
                && s.IsActive)
            .OrderBy(s => s.SeatRow)
            .ThenBy(s => s.SeatNumber)
            .Select(s => new
            {
                s.Id,
                s.SeatRow,
                s.SeatNumber,
                s.SeatType,
                s.ExtraPrice
            })
            .ToListAsync(ct);

        // 4. Tính trạng thái và giá của từng ghế
        var items = seats.Select(s =>
        {
            var status = SeatAvailability.Available;

            if (taken.TryGetValue(s.Id, out var bookingStatus))
            {
                status = bookingStatus == BookingStatus.Paid
                    ? SeatAvailability.Sold
                    : SeatAvailability.Held;
            }

            return new SeatMapItemDto(
                s.Id,
                s.SeatRow,
                s.SeatNumber,
                s.SeatType,
                showtime.TicketPrice + s.ExtraPrice,
                status
            );
        }).ToList();

        return new SeatMapDto(
            showtime.Id,
            showtime.MovieTitle,
            DateTime.SpecifyKind(
                showtime.StartTime, DateTimeKind.Utc),
            items
        );
    }
}