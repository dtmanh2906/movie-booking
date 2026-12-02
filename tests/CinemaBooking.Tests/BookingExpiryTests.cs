using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using CinemaBooking.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class BookingExpiryTests : IAsyncLifetime
{
    private readonly ApiFactory _factory;
    private readonly DateTimeOffset _now = TimeProvider.System.GetUtcNow();
    private IServiceScope? _scope;
    private IDbContextTransaction? _transaction;
    private AppDbContext _db = null!;
    private IBookingExpiryService _service = null!;
    private int _userId;
    private int _showtimeId;
    private List<int> _seatIds = [];

    public BookingExpiryTests(ApiFactory factory)
    {
        _factory = factory;
    }

    public async Task InitializeAsync()
    {
        _userId = Assert.Single(await _factory.CreateUsersAsync(1));
        (_showtimeId, _seatIds) = await _factory.CreateShowtimeAsync();
        _scope = _factory.Services.CreateScope();
        _db = _scope.ServiceProvider.GetRequiredService<AppDbContext>();
        _transaction = await _db.Database.BeginTransactionAsync();
        _service = new BookingExpiryService(_db, new FixedTimeProvider(_now));

        // Service quét toàn bộ database: xử lý hold cũ trước khi tạo đơn cần test.
        // Đồng hồ cố định ngăn đơn khác hết hạn thêm giữa hai lần gọi.
        // Mọi thay đổi trong transaction đều rollback, kể cả dữ liệu cũ.
        await _service.ReleaseExpiredAsync();
    }

    public async Task DisposeAsync()
    {
        try
        {
            if (_transaction is not null)
            {
                await _transaction.RollbackAsync();
            }
        }
        finally
        {
            if (_transaction is not null)
            {
                await _transaction.DisposeAsync();
            }

            _scope?.Dispose();
        }
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(0)]
    public async Task ReleaseExpired_PendingAtOrPastExpiry_ExpiresAndReleasesAllSeats(
        int secondsUntilExpiry)
    {
        var bookingId = await CreateBookingAsync(BookingStatus.Pending, secondsUntilExpiry);

        var count = await _service.ReleaseExpiredAsync();

        Assert.Equal(1, count);
        await AssertBookingAsync(bookingId, BookingStatus.Expired, false);
    }

    [Fact]
    public async Task ReleaseExpired_PendingBeforeExpiry_KeepsHold()
    {
        var bookingId = await CreateBookingAsync(BookingStatus.Pending, 60);

        var count = await _service.ReleaseExpiredAsync();

        Assert.Equal(0, count);
        await AssertBookingAsync(bookingId, BookingStatus.Pending, true);
    }

    [Fact]
    public async Task ReleaseExpired_PaidWithPastExpiry_KeepsPaidSeats()
    {
        var bookingId = await CreateBookingAsync(BookingStatus.Paid, -60);

        var count = await _service.ReleaseExpiredAsync();

        Assert.Equal(0, count);
        await AssertBookingAsync(bookingId, BookingStatus.Paid, true);
    }

    [Fact]
    public async Task ReleaseExpired_CalledTwice_IsIdempotent()
    {
        var bookingId = await CreateBookingAsync(BookingStatus.Pending, -60);

        var firstCount = await _service.ReleaseExpiredAsync();
        await AssertBookingAsync(bookingId, BookingStatus.Expired, false);
        var secondCount = await _service.ReleaseExpiredAsync();

        Assert.Equal(1, firstCount);
        Assert.Equal(0, secondCount);
        await AssertBookingAsync(bookingId, BookingStatus.Expired, false);
    }

    [Theory]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Cancelled)]
    public async Task ReleaseExpired_TerminalBookingWithActiveSeats_SelfHeals(
        BookingStatus status)
    {
        var bookingId = await CreateBookingAsync(status, -60);
        await AssertBookingAsync(bookingId, status, true);

        var count = await _service.ReleaseExpiredAsync();

        Assert.Equal(0, count);
        await AssertBookingAsync(bookingId, status, false);
    }

    private async Task<int> CreateBookingAsync(BookingStatus status, int secondsUntilExpiry)
    {
        var showtime = await _db.Showtimes.AsNoTracking()
            .SingleAsync(s => s.Id == _showtimeId);
        var seats = await _db.Seats.AsNoTracking()
            .Where(s => _seatIds.Contains(s.Id)).ToListAsync();
        var expiresAt = _now.UtcDateTime.AddSeconds(secondsUntilExpiry);
        var booking = new Booking
        {
            BookingCode = "EX" + Guid.NewGuid().ToString("N")[..18].ToUpperInvariant(),
            UserId = _userId,
            ShowtimeId = _showtimeId,
            BookingTime = expiresAt.Subtract(BookingRules.HoldDuration),
            ExpiresAt = expiresAt,
            Status = status,
            PaidAt = status == BookingStatus.Paid ? _now.UtcDateTime : null,
            CancelledAt = status == BookingStatus.Cancelled ? _now.UtcDateTime : null,
            BookingDetails = seats.Select(s => new BookingDetail
            {
                ShowtimeId = _showtimeId,
                SeatId = s.Id,
                SeatPrice = showtime.TicketPrice + s.ExtraPrice,
                IsActive = true
            }).ToList()
        };
        booking.TotalAmount = booking.BookingDetails.Sum(d => d.SeatPrice);
        _db.Bookings.Add(booking);
        await _db.SaveChangesAsync();
        return booking.Id;
    }

    private async Task AssertBookingAsync(int bookingId, BookingStatus status, bool active)
    {
        // ExecuteUpdate bỏ qua ChangeTracker; đọc lại database trong transaction.
        var booking = await _db.Bookings.AsNoTracking()
            .Include(b => b.BookingDetails).SingleAsync(b => b.Id == bookingId);
        Assert.Equal(status, booking.Status);
        Assert.Equal(_seatIds.Count, booking.BookingDetails.Count);
        Assert.All(booking.BookingDetails, d => Assert.Equal(active, d.IsActive));
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
