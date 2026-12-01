using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class BookingConstraintTests
{
    private const string SeatIndexName = "UX_BookingDetails_Showtime_Seat_Active";
    private readonly ApiFactory _factory;
    private readonly ITestOutputHelper _output;

    public BookingConstraintTests(ApiFactory factory, ITestOutputHelper output)
    {
        _factory = factory;
        _output = output;
    }

    [Fact]
    public async Task FilteredUniqueIndex_DuplicateActiveSeat_IsRejected()
    {
        // Arrange: Helper có scope riêng; suất chiếu và hai Customer được giữ lại.
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var userIds = await _factory.CreateUsersAsync(2);
        var seatId = seatIds[0];
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            try
            {
                var showtime = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == showtimeId);
                var seat = await db.Seats.AsNoTracking().SingleAsync(s => s.Id == seatId);
                var seatPrice = showtime.TicketPrice + seat.ExtraPrice;
                var firstBooking = CreateBooking(userIds[0], showtimeId, seatPrice, BookingStatus.Pending);
                var secondBooking = CreateBooking(userIds[1], showtimeId, seatPrice, BookingStatus.Pending);
                db.Bookings.AddRange(firstBooking, secondBooking);
                await db.SaveChangesAsync();

                db.BookingDetails.Add(new BookingDetail
                {
                    BookingId = firstBooking.Id,
                    ShowtimeId = showtimeId,
                    SeatId = seatId,
                    SeatPrice = seatPrice,
                    IsActive = true
                });
                await db.SaveChangesAsync();

                // Act: Ghi trực tiếp SQL Server, bỏ qua toàn bộ BookingService.
                db.BookingDetails.Add(new BookingDetail
                {
                    BookingId = secondBooking.Id,
                    ShowtimeId = showtimeId,
                    SeatId = seatId,
                    SeatPrice = seatPrice,
                    IsActive = true
                });
                var exception = await Assert.ThrowsAsync<DbUpdateException>(
                    () => db.SaveChangesAsync());

                // Assert: Phải đúng lỗi trùng ghế, không chấp nhận lỗi FK hoặc index khác.
                var sqlException = Assert.IsType<SqlException>(exception.InnerException);
                Assert.Contains(sqlException.Number, new[] { 2601, 2627 });
                Assert.Contains(SeatIndexName, sqlException.Message, StringComparison.OrdinalIgnoreCase);
                _output.WriteLine($"SQL Error {sqlException.Number}: {sqlException.Message}");
            }
            finally
            {
                // Luôn hoàn tác cả hai Booking và detail đầu tiên, kể cả khi assertion thất bại.
                await transaction.RollbackAsync();
            }
        }

        await AssertBookingsRolledBackAsync(showtimeId);
    }

    [Fact]
    public async Task FilteredUniqueIndex_InactiveSeat_AllowsNewActiveBooking()
    {
        // Arrange: Dữ liệu từ helper ở ngoài transaction, không tái sử dụng suất chiếu cũ.
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var userIds = await _factory.CreateUsersAsync(2);
        var seatId = seatIds[0];
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();

        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            try
            {
                var showtime = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == showtimeId);
                var seat = await db.Seats.AsNoTracking().SingleAsync(s => s.Id == seatId);
                var seatPrice = showtime.TicketPrice + seat.ExtraPrice;
                var oldBooking = CreateBooking(userIds[0], showtimeId, seatPrice, BookingStatus.Expired);
                var oldDetail = new BookingDetail
                {
                    ShowtimeId = showtimeId,
                    SeatId = seatId,
                    SeatPrice = seatPrice,
                    IsActive = false
                };
                oldBooking.BookingDetails.Add(oldDetail);
                db.Bookings.Add(oldBooking);
                await db.SaveChangesAsync();

                // Act: Index có điều kiện phải cho phép thêm ghế active cạnh lịch sử inactive.
                var newBooking = CreateBooking(userIds[1], showtimeId, seatPrice, BookingStatus.Pending);
                newBooking.BookingDetails.Add(new BookingDetail
                {
                    ShowtimeId = showtimeId,
                    SeatId = seatId,
                    SeatPrice = seatPrice,
                    IsActive = true
                });
                db.Bookings.Add(newBooking);
                await db.SaveChangesAsync();

                // Assert: Đọc database trong transaction, không dựa vào ChangeTracker.
                var details = await db.BookingDetails.AsNoTracking()
                    .Where(d => d.ShowtimeId == showtimeId && d.SeatId == seatId)
                    .ToListAsync();
                Assert.Equal(2, details.Count);
                var inactiveDetail = Assert.Single(details, d => !d.IsActive);
                var activeDetail = Assert.Single(details, d => d.IsActive);
                Assert.Equal(oldDetail.Id, inactiveDetail.Id);
                Assert.Equal(oldBooking.Id, inactiveDetail.BookingId);
                Assert.Equal(newBooking.Id, activeDetail.BookingId);
                Assert.Equal(seatPrice, inactiveDetail.SeatPrice);
                Assert.Equal(seatPrice, activeDetail.SeatPrice);

                var bookings = await db.Bookings.AsNoTracking()
                    .Where(b => b.ShowtimeId == showtimeId).ToListAsync();
                Assert.Equal(2, bookings.Count);
                var savedOldBooking = Assert.Single(bookings, b => b.Id == oldBooking.Id);
                Assert.Equal(BookingStatus.Expired, savedOldBooking.Status);
                Assert.Equal(userIds[0], savedOldBooking.UserId);
                Assert.Equal(oldBooking.BookingCode, savedOldBooking.BookingCode);
                Assert.Equal(oldBooking.BookingTime, savedOldBooking.BookingTime);
                Assert.Equal(oldBooking.ExpiresAt, savedOldBooking.ExpiresAt);
                Assert.Equal(oldBooking.TotalAmount, savedOldBooking.TotalAmount);
                var savedNewBooking = Assert.Single(bookings, b => b.Id == newBooking.Id);
                Assert.Equal(BookingStatus.Pending, savedNewBooking.Status);
                Assert.Equal(userIds[1], savedNewBooking.UserId);
                _output.WriteLine("Lưu thành công: 2 detail cùng ghế/suất chiếu, 1 inactive và 1 active; lịch sử đơn Expired còn nguyên.");
            }
            finally
            {
                // Không commit dữ liệu ràng buộc; rollback chạy cả khi assertion thất bại.
                await transaction.RollbackAsync();
            }
        }

        await AssertBookingsRolledBackAsync(showtimeId);
    }

    private static Booking CreateBooking(
        int userId, int showtimeId, decimal seatPrice, BookingStatus status)
    {
        var bookingTime = DateTime.UtcNow;
        if (status == BookingStatus.Expired)
        {
            bookingTime = bookingTime.Subtract(BookingRules.HoldDuration).AddMinutes(-1);
        }

        return new Booking
        {
            BookingCode = "CT" + Guid.NewGuid().ToString("N")[..18].ToUpperInvariant(),
            UserId = userId,
            ShowtimeId = showtimeId,
            BookingTime = bookingTime,
            ExpiresAt = bookingTime.Add(BookingRules.HoldDuration),
            TotalAmount = seatPrice,
            Status = status
        };
    }

    private async Task AssertBookingsRolledBackAsync(int showtimeId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Bookings.AsNoTracking().AnyAsync(b => b.ShowtimeId == showtimeId));
        Assert.False(await db.BookingDetails.AsNoTracking().AnyAsync(d => d.ShowtimeId == showtimeId));
        _output.WriteLine($"Rollback đã xác nhận trong scope mới: ShowtimeId={showtimeId}, không còn Booking/BookingDetail; helper giữ lại 1 suất chiếu và 2 Customer.");
    }
}
