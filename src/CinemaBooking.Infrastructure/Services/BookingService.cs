using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Data.SqlClient;
using CinemaBooking.Application.Common;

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

        var strategy = _db.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync<BookingDto>(async () =>
        {
            _db.ChangeTracker.Clear();
            await using var tx = await _db.Database.BeginTransactionAsync(ct);
            await ShowtimeTransactionLock.AcquireAsync(_db, request.ShowtimeId, exclusive: false, ct);
            // Đọc lại trạng thái/lịch/giá sau khi lấy khóa, kể cả mỗi lần execution strategy thử lại.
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


    public async Task<PagedResult<BookingSummaryDto>> GetMyBookingsAsync(
        int userId,
        int page,
        int pageSize,
        CancellationToken ct = default)
    {
        // 1. Chuẩn hóa tham số phân trang
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 50);

        // 2. Chỉ truy vấn đơn thuộc người dùng hiện tại
        var query = _db.Bookings
            .AsNoTracking()
            .Where(b => b.UserId == userId);

        // 3. Đếm tổng số đơn của người dùng
        var totalCount = await query.CountAsync(ct);

        var result = new PagedResult<BookingSummaryDto>
        {
            Page = page,
            PageSize = pageSize,
            TotalCount = totalCount
        };

        // Tránh tràn số khi người dùng truyền page quá lớn
        var offset = ((long)page - 1) * pageSize;

        if (offset >= totalCount)
        {
            return result;
        }

        // 4. Phân trang và chỉ lấy dữ liệu cần thiết
        var bookings = await query
            .OrderByDescending(b => b.BookingTime)
            .ThenByDescending(b => b.Id)
            .Skip((int)offset)
            .Take(pageSize)
            .Select(b => new
            {
                b.Id,
                b.BookingCode,
                MovieTitle = b.Showtime.Movie.Title,
                CinemaName = b.Showtime.Room.Cinema.Name,
                b.Showtime.StartTime,
                b.Status,
                b.ExpiresAt,
                b.TotalAmount,
                SeatCount = b.BookingDetails.Count(),
                b.BookingTime
            })
            .ToListAsync(ct);

        var now = _clock.GetUtcNow().UtcDateTime;

        // 5. Chuyển dữ liệu sang DTO
        result.Items = bookings
            .Select(b => new BookingSummaryDto(
                b.Id,
                b.BookingCode,
                b.MovieTitle,
                b.CinemaName,
                EnsureUtc(b.StartTime),
                GetEffectiveStatus(b.Status, b.ExpiresAt, now),
                b.TotalAmount,
                b.SeatCount,
                EnsureUtc(b.BookingTime)))
            .ToList();

        return result;
    }


    public async Task<BookingDetailDto> GetBookingDetailAsync(
        int userId,
        int bookingId,
        CancellationToken ct = default)
    {
        // Chỉ lấy đơn thuộc người dùng hiện tại
        var booking = await _db.Bookings
            .AsNoTracking()
            .Where(b =>
                b.Id == bookingId &&
                b.UserId == userId)
            .Select(b => new
            {
                b.Id,
                b.BookingCode,
                b.Status,
                b.ExpiresAt,
                b.ShowtimeId,

                MovieTitle = b.Showtime.Movie.Title,
                CinemaName = b.Showtime.Room.Cinema.Name,
                RoomName = b.Showtime.Room.RoomNumber,

                b.Showtime.StartTime,
                b.TotalAmount,

                Seats = b.BookingDetails
                    .OrderBy(d => d.Seat.SeatRow)
                    .ThenBy(d => d.Seat.SeatNumber)
                    .Select(d => new BookedSeatDto(
                        d.SeatId,
                        d.Seat.SeatRow,
                        d.Seat.SeatNumber,
                        d.SeatPrice))
                    .ToList()
            })
            .FirstOrDefaultAsync(ct);

        // Không tồn tại hoặc không phải chủ đơn
        if (booking is null)
        {
            throw new BookingNotFoundException();
        }

        var now = _clock.GetUtcNow().UtcDateTime;

        return new BookingDetailDto(
            booking.Id,
            booking.BookingCode,
            booking.ShowtimeId,
            GetEffectiveStatus(
                booking.Status,
                booking.ExpiresAt,
                now),
            EnsureUtc(booking.ExpiresAt),
            now,
            booking.MovieTitle,
            booking.CinemaName,
            booking.RoomName,
            EnsureUtc(booking.StartTime),
            booking.TotalAmount,
            booking.Seats
        );
    }

    public async Task CancelAsync(
        int userId,
        int bookingId,
        CancellationToken ct = default)
    {
        var strategy = _db.Database.CreateExecutionStrategy();

        await strategy.ExecuteAsync(async () =>
        {
            await using var tx =
                await _db.Database.BeginTransactionAsync(ct);

            var now = _clock.GetUtcNow().UtcDateTime;

            // Kiểm tra và cập nhật trong cùng một câu UPDATE
            var affected = await _db.Bookings
                .Where(b =>
                    b.Id == bookingId &&
                    b.UserId == userId &&
                    b.Status == BookingStatus.Pending &&
                    b.ExpiresAt > now)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(
                            b => b.Status,
                            BookingStatus.Cancelled)
                        .SetProperty(
                            b => b.CancelledAt,
                            (DateTime?)now),
                    ct);

            // Không có đơn nào được cập nhật
            if (affected == 0)
            {
                var isOwner = await _db.Bookings
                    .AnyAsync(b =>
                        b.Id == bookingId &&
                        b.UserId == userId,
                        ct);

                if (!isOwner)
                {
                    throw new BookingNotFoundException();
                }

                throw new BookingStateException(
                    "Đơn không còn ở trạng thái có thể hủy.");
            }

            // Nhả toàn bộ ghế của đơn vừa hủy
            await _db.BookingDetails
                .Where(d =>
                    d.BookingId == bookingId &&
                    d.IsActive)
                .ExecuteUpdateAsync(
                    setters => setters.SetProperty(
                        d => d.IsActive,
                        false),
                    ct);

            // Chỉ commit khi cả hai thao tác thành công
            await tx.CommitAsync(ct);
        });
    }

    private static BookingStatus GetEffectiveStatus(
        BookingStatus status,
        DateTime expiresAt,
        DateTime now)
    {
        if (status == BookingStatus.Pending &&
            expiresAt <= now)
        {
            return BookingStatus.Expired;
        }

        return status;
    }

    // Gắn lại thông tin UTC cho dữ liệu đọc từ SQL Server
    private static DateTime EnsureUtc(DateTime value)
    {
        return DateTime.SpecifyKind(
            value,
            DateTimeKind.Utc);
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
