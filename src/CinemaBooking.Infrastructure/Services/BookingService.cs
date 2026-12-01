using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Data.SqlClient;

namespace CinemaBooking.Infrastructure.Services;

public class BookingService : IBookingService
{
    private const string SeatIndexName =
        "UX_BookingDetails_Showtime_Seat_Active";

    private readonly AppDbContext _db;
    private readonly TimeProvider _clock;

    public BookingService(
        AppDbContext db,
        TimeProvider clock)
    {
        _db = db;
        _clock = clock;
    }

    public async Task<BookingDto> CreateAsync(
        int userId,
        CreateBookingRequest request,
        CancellationToken ct = default)
    {
        // 1. Kiểm tra số lượng ghế đầu vào
        if (request.SeatIds is null ||
            request.SeatIds.Count == 0 ||
            request.SeatIds.Count > BookingRules.MaxSeatsPerBooking)
        {
            throw new BookingRuleException(
                $"Mỗi đơn đặt từ 1 đến " +
                $"{BookingRules.MaxSeatsPerBooking} ghế.");
        }

        // Loại bỏ ID trùng và sắp xếp tăng dần
        var seatIds = request.SeatIds
            .Distinct()
            .OrderBy(x => x)
            .ToList();

        var now = _clock.GetUtcNow().UtcDateTime;

        // 2. Kiểm tra suất chiếu
        var showtime = await _db.Showtimes
            .AsNoTracking()
            .Where(s => s.Id == request.ShowtimeId)
            .Select(s => new
            {
                s.Id,
                s.RoomId,
                s.TicketPrice,
                s.StartTime,
                s.IsCancelled
            })
            .FirstOrDefaultAsync(ct)
            ?? throw new BookingRuleException(
                "Suất chiếu không tồn tại.");

        if (showtime.IsCancelled ||
            showtime.StartTime <= now)
        {
            throw new BookingRuleException(
                "Suất chiếu đã hủy hoặc đã bắt đầu.");
        }

        // 3. Kiểm tra ghế thuộc phòng chiếu
        var seats = await _db.Seats
            .AsNoTracking()
            .Where(s =>
                seatIds.Contains(s.Id) &&
                s.RoomId == showtime.RoomId &&
                s.IsActive)
            .Select(s => new
            {
                s.Id,
                s.SeatRow,
                s.SeatNumber,
                s.ExtraPrice
            })
            .ToListAsync(ct);

        if (seats.Count != seatIds.Count)
        {
            throw new BookingRuleException(
                "Có ghế không hợp lệ cho suất chiếu này.");
        }

        // 4. Tạo Execution Strategy
        var strategy = _db.Database.CreateExecutionStrategy();

        return await strategy.ExecuteAsync<BookingDto>(async () =>
        {
            // Xóa trạng thái theo dõi từ lần thực thi trước
            _db.ChangeTracker.Clear();

            // Bắt đầu transaction
            await using var tx =
                await _db.Database.BeginTransactionAsync(ct);

            // 4a. Tìm những đơn Pending đã hết hạn
            // đang giữ các ghế mà khách hàng muốn đặt
            var expiredIds = await _db.BookingDetails
                .Where(d =>
                    d.ShowtimeId == showtime.Id &&
                    d.IsActive &&
                    seatIds.Contains(d.SeatId) &&
                    d.Booking.Status == BookingStatus.Pending &&
                    d.Booking.ExpiresAt <= now)
                .Select(d => d.BookingId)
                .Distinct()
                .ToListAsync(ct);

            if (expiredIds.Count > 0)
            {
                // Chuyển các đơn quá hạn sang Expired
                await _db.Bookings
                    .Where(b =>
                        expiredIds.Contains(b.Id) &&
                        b.Status == BookingStatus.Pending &&
                        b.ExpiresAt <= now)
                    .ExecuteUpdateAsync(
                        setters => setters.SetProperty(
                            b => b.Status,
                            BookingStatus.Expired),
                        ct);

                // Nhả toàn bộ ghế thuộc đơn đã Expired
                await _db.BookingDetails
                    .Where(d =>
                        expiredIds.Contains(d.BookingId) &&
                        d.IsActive &&
                        d.Booking.Status == BookingStatus.Expired)
                    .ExecuteUpdateAsync(
                        setters => setters.SetProperty(
                            d => d.IsActive,
                            false),
                        ct);
            }

            // 4b. Kiểm tra các ghế còn đang bị giữ
            var taken = await _db.BookingDetails
                .Where(d =>
                    d.ShowtimeId == showtime.Id &&
                    d.IsActive &&
                    seatIds.Contains(d.SeatId))
                .Select(d => d.SeatId)
                .ToListAsync(ct);

            if (taken.Count > 0)
            {
                throw new SeatsUnavailableException(taken);
            }

            // 4c. Tạo đơn đặt vé
            var booking = new Booking
            {
                BookingCode = "BK" + Guid.NewGuid()
                    .ToString("N")[..8].ToUpperInvariant(),

                UserId = userId,
                ShowtimeId = showtime.Id,

                BookingTime = now,
                ExpiresAt = now.Add(BookingRules.HoldDuration),

                Status = BookingStatus.Pending
            };

            // Tạo chi tiết cho từng ghế
            foreach (var seat in seats.OrderBy(s => s.Id))
            {
                booking.BookingDetails.Add(new BookingDetail
                {
                    ShowtimeId = showtime.Id,
                    SeatId = seat.Id,

                    // Chốt giá tại thời điểm đặt vé
                    SeatPrice = showtime.TicketPrice
                        + seat.ExtraPrice,

                    IsActive = true
                });
            }

            // Tính tổng tiền từ các chi tiết đặt vé
            booking.TotalAmount = booking.BookingDetails
                .Sum(d => d.SeatPrice);

            // Đưa Booking và các BookingDetail vào ChangeTracker
            _db.Bookings.Add(booking);

            // 4d. Lưu dữ liệu và commit transaction
            try
            {
                await _db.SaveChangesAsync(ct);
                await tx.CommitAsync(ct);
            }
            catch (DbUpdateException ex) when (IsSeatConflict(ex))
            {
                throw new SeatsUnavailableException(seatIds);
            }

            // 5. Trả DTO thay vì trả Entity
            return new BookingDto(
                booking.Id,
                booking.BookingCode,
                booking.ShowtimeId,
                booking.Status,
                booking.ExpiresAt,
                booking.TotalAmount,

                seats.OrderBy(s => s.Id)
                    .Select(s => new BookedSeatDto(
                        s.Id,
                        s.SeatRow.ToString(),
                        s.SeatNumber,
                        showtime.TicketPrice + s.ExtraPrice))
                    .ToList()
            );
        });
    }
    private static bool IsSeatConflict(DbUpdateException ex)
    {
        return ex.InnerException is SqlException sqlEx
            && (sqlEx.Number is 2601 or 2627)
            && sqlEx.Message.Contains(
                SeatIndexName,
                StringComparison.OrdinalIgnoreCase);
    }
}