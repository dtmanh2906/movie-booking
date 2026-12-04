using System.Text;
using CinemaBooking.Api.Auth;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Configuration.CommandLine;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Xunit;
using Xunit.Abstractions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class BookingConcurrencyTests
{
    private readonly ApiFactory _factory;
    private readonly ITestOutputHelper _output;

    public BookingConcurrencyTests(ApiFactory factory, ITestOutputHelper output)
    {
        _factory = factory;
        _output = output;
    }

    [Fact]
    public async Task DatabaseTest_KhoiTaoThanhCong()
    {
        // Arrange: Khởi động API và tạo scope
        using var scope = _factory.Services.CreateScope();

        var services = scope.ServiceProvider;

        var environment =
            services.GetRequiredService<IHostEnvironment>();

        var db = services.GetRequiredService<AppDbContext>();

        // Act: Kiểm tra kết nối và dữ liệu mẫu
        var canConnect = await db.Database.CanConnectAsync();

        var hasShowtimes = await db.Showtimes.AnyAsync();

        // Assert: Xác nhận kết quả
        Assert.Equal("Testing", environment.EnvironmentName);

        Assert.Equal(
            "CinemaBookingTest",
            db.Database.GetDbConnection().Database);

        Assert.True(canConnect);

        Assert.True(hasShowtimes);

        // Xác nhận migration và cả hai seeder đã hoàn tất trên database test.
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.True(await db.Genres.AnyAsync(g => g.Name == "Horror"));
        Assert.True(await db.Roles.AnyAsync(r => r.Name == "Customer"));
        Assert.True(await (
            from user in db.Users
            join userRole in db.UserRoles on user.Id equals userRole.UserId
            join role in db.Roles on userRole.RoleId equals role.Id
            where user.Email == "admin@cinema.local" && role.Name == "Admin"
            select user.Id).AnyAsync());

        // DeferredHostBuilder chuyển host configuration thành args trước entry point.
        var configuration = services.GetRequiredService<IConfiguration>();
        var providers = Assert.IsAssignableFrom<IConfigurationRoot>(configuration).Providers;
        foreach (var key in new[] { "Jwt:Issuer", "Jwt:Audience", "Jwt:Key", "ConnectionStrings:DefaultConnection" })
        {
            var winningProvider = providers.Last(p => p.TryGet(key, out _));
            Assert.IsType<CommandLineConfigurationProvider>(winningProvider);
        }

        Assert.Equal("CinemaBookingTest", configuration["Jwt:Issuer"]);
        Assert.Equal("CinemaBookingTest", configuration["Jwt:Audience"]);
        Assert.True(_factory.MatchesSigningKey(Encoding.UTF8.GetBytes(configuration["Jwt:Key"] ?? "")));

        var jwt = services.GetRequiredService<IOptions<JwtOptions>>().Value;
        Assert.Equal("CinemaBookingTest", jwt.Issuer);
        Assert.Equal("CinemaBookingTest", jwt.Audience);
        Assert.True(_factory.MatchesSigningKey(Encoding.UTF8.GetBytes(jwt.Key)));

        // Các options này dùng biến jwt và connectionString mà Program đã đọc
        // trước builder.Build(); đối chiếu chúng phát hiện cấu hình bị ghi đè sớm.
        var bearer = services.GetRequiredService<IOptionsMonitor<JwtBearerOptions>>()
            .Get(JwtBearerDefaults.AuthenticationScheme);
        var validation = bearer.TokenValidationParameters;
        Assert.Equal("CinemaBookingTest", validation.ValidIssuer);
        Assert.Equal("CinemaBookingTest", validation.ValidAudience);
        var signingKey = Assert.IsType<SymmetricSecurityKey>(validation.IssuerSigningKey);
        Assert.True(_factory.MatchesSigningKey(signingKey.Key));
        Assert.False(bearer.MapInboundClaims);
        Assert.Equal("role", validation.RoleClaimType);
        Assert.True(validation.ValidateIssuer);
        Assert.True(validation.ValidateAudience);
        Assert.True(validation.ValidateIssuerSigningKey);
        Assert.True(validation.ValidateLifetime);

        var configuredSql = new SqlConnectionStringBuilder(
            configuration.GetConnectionString("DefaultConnection"));
        Assert.Equal("tcp:127.0.0.1,1433", configuredSql.DataSource);
        Assert.Equal("CinemaBookingTest", configuredSql.InitialCatalog);
        Assert.Equal(configuredSql.DataSource, db.Database.GetDbConnection().DataSource);

        _output.WriteLine(
            "BUG-001 runtime: IConfiguration/JwtOptions/JwtBearerOptions issuer=audience=CinemaBookingTest; " +
            "signing keys match factory=True; provider=CommandLineConfigurationProvider; " +
            "environment=Testing; server=tcp:127.0.0.1,1433; database=CinemaBookingTest.");
    }

    [Fact]
    public async Task ConcurrentBooking_20UsersSameSeat_OnlyOneSucceeds()
    {
        // Arrange
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var userIds = await _factory.CreateUsersAsync(20);
        var seatId = seatIds[0];
        var start = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);

        // Act: Các tác vụ chờ cùng một cổng, không chia sẻ DbContext.
        var tasks = userIds.Select(async userId =>
        {
            await start.Task;
            return await TryBookAsync(userId, showtimeId, [seatId]);
        }).ToArray();

        start.SetResult();
        var results = await Task.WhenAll(tasks);

        // Assert: Đọc lại database để phát hiện cả đơn hoặc chi tiết dở dang.
        var winner = Assert.Single(results, r => r.BookingId.HasValue);
        Assert.Null(winner.Conflict);
        var losers = results.Where(r => r.Conflict is not null).ToList();
        Assert.Equal(19, losers.Count);
        Assert.All(losers, loser =>
        {
            Assert.Null(loser.BookingId);
            Assert.Contains(seatId, loser.Conflict!.SeatIds);
        });

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var bookings = await db.Bookings.AsNoTracking()
            .Where(b => b.ShowtimeId == showtimeId).ToListAsync();
        var details = await db.BookingDetails.AsNoTracking()
            .Where(d => d.ShowtimeId == showtimeId).ToListAsync();

        var booking = Assert.Single(bookings);
        Assert.Equal(winner.BookingId!.Value, booking.Id);
        Assert.Equal(winner.UserId, booking.UserId);
        Assert.Equal(BookingStatus.Pending, booking.Status);

        var detail = Assert.Single(details);
        Assert.Equal(booking.Id, detail.BookingId);
        Assert.Equal(seatId, detail.SeatId);
        Assert.True(detail.IsActive);
        Assert.DoesNotContain(bookings, b => losers.Any(l => l.UserId == b.UserId));
    }

    [Fact]
    public async Task ConcurrentBooking_OverlappingSeats_OnlyOneBookingCommitted()
    {
        // Arrange
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var userIds = await _factory.CreateUsersAsync(2);
        var seatA = seatIds[0];
        var seatB = seatIds[1];
        var seatC = seatIds[2];
        List<int>[] requestedSeats = [[seatA, seatB], [seatB, seatC]];
        var start = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously);

        // Act
        var tasks = userIds.Select(async (userId, index) =>
        {
            await start.Task;
            return await TryBookAsync(userId, showtimeId, requestedSeats[index]);
        }).ToArray();

        start.SetResult();
        var results = await Task.WhenAll(tasks);

        // Assert: Đơn thua phải rollback cả Booking lẫn mọi BookingDetail.
        var winner = Assert.Single(results, r => r.BookingId.HasValue);
        var loser = Assert.Single(results, r => r.Conflict is not null);
        Assert.Null(winner.Conflict);
        Assert.Null(loser.BookingId);
        Assert.Contains(seatB, loser.Conflict!.SeatIds);
        var winningSeats = requestedSeats[userIds.IndexOf(winner.UserId)];
        var losingPrivateSeat = loser.UserId == userIds[0] ? seatA : seatC;

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var bookings = await db.Bookings.AsNoTracking()
                .Where(b => b.ShowtimeId == showtimeId).ToListAsync();
            var details = await db.BookingDetails.AsNoTracking()
                .Where(d => d.ShowtimeId == showtimeId).ToListAsync();

            var booking = Assert.Single(bookings);
            Assert.Equal(winner.BookingId!.Value, booking.Id);
            Assert.Equal(winner.UserId, booking.UserId);
            Assert.Equal(BookingStatus.Pending, booking.Status);
            Assert.DoesNotContain(bookings, b => b.UserId == loser.UserId);
            Assert.Equal(2, details.Count);
            Assert.Equal(winningSeats.OrderBy(id => id), details.Select(d => d.SeatId).OrderBy(id => id));
            Assert.All(details, detail =>
            {
                Assert.Equal(booking.Id, detail.BookingId);
                Assert.True(detail.IsActive);
            });
            Assert.Single(details, d => d.SeatId == seatB && d.IsActive);
            Assert.DoesNotContain(details, d => d.SeatId == losingPrivateSeat);
        }

        // Đặt thật ghế riêng của đơn thua để kiểm chứng ghế vẫn sử dụng được.
        var retry = await TryBookAsync(loser.UserId, showtimeId, [losingPrivateSeat]);
        Assert.NotNull(retry.BookingId);
        Assert.Null(retry.Conflict);

        using var verificationScope = _factory.Services.CreateScope();
        var verificationDb = verificationScope.ServiceProvider.GetRequiredService<AppDbContext>();
        var savedBookings = await verificationDb.Bookings.AsNoTracking()
            .Where(b => b.ShowtimeId == showtimeId).ToListAsync();
        var savedDetails = await verificationDb.BookingDetails.AsNoTracking()
            .Where(d => d.ShowtimeId == showtimeId).ToListAsync();

        Assert.Equal(2, savedBookings.Count);
        var retryBooking = Assert.Single(savedBookings, b => b.Id == retry.BookingId);
        Assert.Equal(loser.UserId, retryBooking.UserId);
        Assert.Equal(BookingStatus.Pending, retryBooking.Status);
        Assert.Equal(3, savedDetails.Count);
        Assert.All(savedDetails, d => Assert.True(d.IsActive));
        var retryDetail = Assert.Single(savedDetails, d => d.BookingId == retryBooking.Id);
        Assert.Equal(losingPrivateSeat, retryDetail.SeatId);
        Assert.Single(savedDetails, d => d.SeatId == seatB && d.IsActive);
    }

    [Fact]
    public async Task ExpiredPendingBooking_SeatCanBeBookedAgain()
    {
        // Arrange: Đơn cũ giữ hai ghế để kiểm tra việc nhả toàn bộ đơn.
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var userIds = await _factory.CreateUsersAsync(2);
        var original = await TryBookAsync(userIds[0], showtimeId, [seatIds[0], seatIds[1]]);
        Assert.NotNull(original.BookingId);
        Assert.Null(original.Conflict);

        Booking originalBooking;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            originalBooking = await db.Bookings.Include(b => b.BookingDetails)
                .SingleAsync(b => b.Id == original.BookingId);
            Assert.Equal(BookingStatus.Pending, originalBooking.Status);
            Assert.Equal(2, originalBooking.BookingDetails.Count);
            Assert.All(originalBooking.BookingDetails, d => Assert.True(d.IsActive));

            // Act: Chỉ sửa hạn của đúng đơn test, không chờ 10 phút thực tế.
            originalBooking.ExpiresAt = DateTime.UtcNow.AddMinutes(-1);
            await db.SaveChangesAsync();
        }

        var replacement = await TryBookAsync(userIds[1], showtimeId, [seatIds[0]]);

        // Assert: Scope mới tránh dùng trạng thái cũ trong ChangeTracker.
        Assert.NotNull(replacement.BookingId);
        Assert.Null(replacement.Conflict);
        using var verificationScope = _factory.Services.CreateScope();
        var verificationDb = verificationScope.ServiceProvider.GetRequiredService<AppDbContext>();
        var bookings = await verificationDb.Bookings.AsNoTracking()
            .Where(b => b.ShowtimeId == showtimeId).ToListAsync();
        var details = await verificationDb.BookingDetails.AsNoTracking()
            .Where(d => d.ShowtimeId == showtimeId).ToListAsync();

        Assert.Equal(2, bookings.Count);
        var expiredBooking = Assert.Single(bookings, b => b.Id == original.BookingId);
        Assert.Equal(BookingStatus.Expired, expiredBooking.Status);
        Assert.Equal(userIds[0], expiredBooking.UserId);
        Assert.Equal(originalBooking.BookingCode, expiredBooking.BookingCode);
        Assert.Equal(originalBooking.BookingTime, expiredBooking.BookingTime);
        Assert.Equal(originalBooking.ExpiresAt, expiredBooking.ExpiresAt);
        Assert.Equal(originalBooking.TotalAmount, expiredBooking.TotalAmount);

        var pendingBooking = Assert.Single(bookings, b => b.Id == replacement.BookingId);
        Assert.Equal(BookingStatus.Pending, pendingBooking.Status);
        Assert.Equal(userIds[1], pendingBooking.UserId);
        Assert.NotEqual(expiredBooking.Id, pendingBooking.Id);

        Assert.Equal(3, details.Count);
        var oldDetails = details.Where(d => d.BookingId == expiredBooking.Id).ToList();
        Assert.Equal(2, oldDetails.Count);
        Assert.All(oldDetails, detail =>
        {
            Assert.False(detail.IsActive);
            var historicalDetail = Assert.Single(originalBooking.BookingDetails, d => d.Id == detail.Id);
            Assert.Equal(historicalDetail.SeatId, detail.SeatId);
            Assert.Equal(historicalDetail.SeatPrice, detail.SeatPrice);
        });

        var newDetail = Assert.Single(details, d => d.BookingId == pendingBooking.Id);
        Assert.Equal(seatIds[0], newDetail.SeatId);
        Assert.True(newDetail.IsActive);
        Assert.Single(details, d => d.SeatId == seatIds[0] && d.IsActive);
        Assert.DoesNotContain(details, d => d.SeatId == seatIds[1] && d.IsActive);
    }

    private async Task<BookingAttempt> TryBookAsync(
        int userId,
        int showtimeId,
        List<int> seatIds)
    {
        // Mỗi lượt đặt có scope riêng vì DbContext không hỗ trợ dùng đồng thời.
        using var scope = _factory.Services.CreateScope();
        var service = scope.ServiceProvider.GetRequiredService<IBookingService>();

        try
        {
            var booking = await service.CreateAsync(
                userId, new CreateBookingRequest(showtimeId, seatIds));
            return new BookingAttempt(userId, booking.Id, null);
        }
        catch (SeatsUnavailableException exception)
        {
            // Chỉ ghi nhận xung đột ghế; mọi lỗi bất ngờ phải làm test thất bại.
            return new BookingAttempt(userId, null, exception);
        }
    }

    private sealed record BookingAttempt(
        int UserId,
        int? BookingId,
        SeatsUnavailableException? Conflict);
}
