using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using CinemaBooking.Application.Auth;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Application.Common;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using CinemaBooking.Infrastructure.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class BookingTimeAndConcurrencyTests : IAsyncLifetime
{
    private readonly ApiFactory _baseFactory;
    private readonly MutableTimeProvider _clock = new(TrimToMilliseconds(DateTimeOffset.UtcNow));
    private WebApplicationFactory<Program> _factory = null!;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    public BookingTimeAndConcurrencyTests(ApiFactory baseFactory)
    {
        _baseFactory = baseFactory;
    }

    public Task InitializeAsync()
    {
        // Thay thế TimeProvider trong DI bằng đồng hồ kiểm soát được cho test thời gian UTC.
        _factory = _baseFactory.WithWebHostBuilder(builder =>
        {
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<TimeProvider>();
                services.AddSingleton<TimeProvider>(_clock);
            });
        });

        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        await _factory.DisposeAsync();
    }

    // TIME-01, TIME-02, TIME-03, TIME-04, TIME-05, TIME-06, TIME-07, CAN-07
    [Fact]
    public async Task EffectiveStatusAndUtc_BeforeAndAfterExpiry_BehavesCorrectlyWithoutMutatingDb()
    {
        // Arrange: Đặt đồng hồ cố định tại T0 và tạo đơn bằng HTTP
        var t0 = TrimToMilliseconds(DateTimeOffset.UtcNow);
        _clock.SetUtcNow(t0);

        using var client = CreateClient();
        await CreateCustomerAsync(client);
        var (showtimeId, seatIds) = await _baseFactory.CreateShowtimeAsync();

        BookingDto created;
        using (var createResp = await client.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[0]])))
        {
            Assert.Equal(HttpStatusCode.Created, createResp.StatusCode);
            created = (await createResp.Content.ReadFromJsonAsync<BookingDto>(JsonOptions))!;
        }

        // Assert TIME-01, TIME-05, TIME-06, TIME-07 khi còn hạn tại T0
        using (var detailResp = await client.GetAsync($"/api/bookings/{created.Id}"))
        {
            Assert.Equal(HttpStatusCode.OK, detailResp.StatusCode);
            var rawJson = await detailResp.Content.ReadAsStringAsync();
            var root = JsonDocument.Parse(rawJson).RootElement;

            Assert.Equal(showtimeId, root.GetProperty("showtimeId").GetInt32());
            AssertUtcZSuffix(root.GetProperty("expiresAt").GetString());
            AssertUtcZSuffix(root.GetProperty("serverTime").GetString());
            AssertUtcZSuffix(root.GetProperty("startTime").GetString());

            var detail = JsonSerializer.Deserialize<BookingDetailDto>(rawJson, JsonOptions)!;
            Assert.Equal(BookingStatus.Pending, detail.Status);
            Assert.Equal(showtimeId, detail.ShowtimeId);
            Assert.Equal(DateTimeKind.Utc, detail.ExpiresAt.Kind);
            Assert.Equal(DateTimeKind.Utc, detail.ServerTime.Kind);
            Assert.Equal(DateTimeKind.Utc, detail.StartTime.Kind);
            Assert.Equal(t0.UtcDateTime, detail.ServerTime);
            Assert.Equal(t0.UtcDateTime.Add(BookingRules.HoldDuration), detail.ExpiresAt);
        }

        using (var listResp = await client.GetAsync("/api/bookings/my?page=1&pageSize=10"))
        {
            Assert.Equal(HttpStatusCode.OK, listResp.StatusCode);
            var rawJson = await listResp.Content.ReadAsStringAsync();
            var root = JsonDocument.Parse(rawJson).RootElement;
            var firstItem = root.GetProperty("items")[0];

            AssertUtcZSuffix(firstItem.GetProperty("startTime").GetString());
            AssertUtcZSuffix(firstItem.GetProperty("bookingTime").GetString());

            var paged = JsonSerializer.Deserialize<PagedResult<BookingSummaryDto>>(rawJson, JsonOptions)!;
            var summary = Assert.Single(paged.Items, x => x.Id == created.Id);
            Assert.Equal(BookingStatus.Pending, summary.Status);
            Assert.Equal(DateTimeKind.Utc, summary.StartTime.Kind);
            Assert.Equal(DateTimeKind.Utc, summary.BookingTime.Kind);
        }

        // Act: Tua đồng hồ đúng tới mốc hết hạn (ExpiresAt == now) để kiểm tra ranh giới không sleep
        var expiredTime = t0.Add(BookingRules.HoldDuration);
        _clock.SetUtcNow(expiredTime);

        // Assert TIME-02: GET /my hiển thị Expired dù BackgroundService chưa quét
        using (var expiredListResp = await client.GetAsync("/api/bookings/my?page=1&pageSize=10"))
        {
            Assert.Equal(HttpStatusCode.OK, expiredListResp.StatusCode);
            var paged = await expiredListResp.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
            Assert.NotNull(paged);
            var summary = Assert.Single(paged.Items, x => x.Id == created.Id);
            Assert.Equal(BookingStatus.Expired, summary.Status);
        }

        // Assert TIME-03, TIME-05, TIME-06, TIME-07: GET /{id} hiển thị Expired và ServerTime khớp TimeProvider
        using (var expiredDetailResp = await client.GetAsync($"/api/bookings/{created.Id}"))
        {
            Assert.Equal(HttpStatusCode.OK, expiredDetailResp.StatusCode);
            var rawJson = await expiredDetailResp.Content.ReadAsStringAsync();
            var root = JsonDocument.Parse(rawJson).RootElement;
            Assert.Equal(showtimeId, root.GetProperty("showtimeId").GetInt32());
            AssertUtcZSuffix(root.GetProperty("expiresAt").GetString());
            AssertUtcZSuffix(root.GetProperty("serverTime").GetString());
            AssertUtcZSuffix(root.GetProperty("startTime").GetString());

            var detail = JsonSerializer.Deserialize<BookingDetailDto>(rawJson, JsonOptions)!;
            Assert.Equal(BookingStatus.Expired, detail.Status);
            Assert.Equal(showtimeId, detail.ShowtimeId);
            Assert.Equal(expiredTime.UtcDateTime, detail.ServerTime);
        }

        // Assert TIME-04: Truy vấn đọc không tự ghi đè trạng thái trong DB
        using (var dbScope = _factory.Services.CreateScope())
        {
            var db = dbScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var saved = await db.Bookings
                .AsNoTracking()
                .Include(b => b.BookingDetails)
                .SingleAsync(b => b.Id == created.Id);
            Assert.Equal(BookingStatus.Pending, saved.Status);
            Assert.All(saved.BookingDetails, d => Assert.True(d.IsActive));
        }

        // Assert CAN-07: Hủy đơn Pending đã quá/đúng ExpiresAt trả 409 và không chuyển sang Cancelled
        using (var cancelExpiredResp = await client.PostAsync($"/api/bookings/{created.Id}/cancel", content: null))
        {
            Assert.Equal(HttpStatusCode.Conflict, cancelExpiredResp.StatusCode);
        }

        using (var verifyScope = _factory.Services.CreateScope())
        {
            var db = verifyScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var saved = await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == created.Id);
            Assert.Equal(BookingStatus.Pending, saved.Status);
            Assert.Null(saved.CancelledAt);
        }
    }

    // CON-02: Cạnh tranh giữa CancelAsync và BookingExpiryService.ReleaseExpiredAsync
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Concurrency_CancelVsBookingExpiryService_PreservesConsistentTerminalStateAndReleasesSeat(
        bool withUnrelatedExpiringBooking)
    {
        // Arrange
        var t0 = TrimToMilliseconds(DateTimeOffset.UtcNow);
        _clock.SetUtcNow(t0);

        using var clientA = CreateClient();
        using var clientB = CreateClient();
        var customerA = await CreateCustomerAsync(clientA);
        await CreateCustomerAsync(clientB);
        var (showtimeId, seatIds) = await _baseFactory.CreateShowtimeAsync();

        BookingDto booking;
        using (var createResp = await clientA.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[0]])))
        {
            Assert.Equal(HttpStatusCode.Created, createResp.StatusCode);
            booking = (await createResp.Content.ReadFromJsonAsync<BookingDto>(JsonOptions))!;
        }

        BookingDto? unrelatedBooking = null;
        if (withUnrelatedExpiringBooking)
        {
            // Đơn khác còn hạn tại mốc cancel (+5m), nhưng hết hạn tại mốc expiry (+11m).
            // Worker phải xử lý cả đơn này mà không làm sai assertion của booking đang race.
            using var unrelatedResp = await clientB.PostAsJsonAsync(
                "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[1]]));
            Assert.Equal(HttpStatusCode.Created, unrelatedResp.StatusCode);
            unrelatedBooking = await unrelatedResp.Content.ReadFromJsonAsync<BookingDto>(JsonOptions);
            Assert.NotNull(unrelatedBooking);
        }

        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        async Task<bool> RunCancelAsync()
        {
            using var scope = _factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var service = new BookingService(db, new FixedTimeProvider(t0.AddMinutes(5)));
            await start.Task;

            try
            {
                await service.CancelAsync(customerA.User.Id, booking.Id);
                return true;
            }
            catch (BookingStateException)
            {
                return false;
            }
        }

        async Task RunExpiryAsync()
        {
            using var scope = _factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var expiryService = new BookingExpiryService(db, new FixedTimeProvider(t0.AddMinutes(11)));
            await start.Task;
            await expiryService.ReleaseExpiredAsync();
        }

        // Act
        var cancelTask = RunCancelAsync();
        var expiryTask = RunExpiryAsync();
        start.SetResult();
        await Task.WhenAll(cancelTask, expiryTask);

        var cancelWon = await cancelTask;

        // Assert: Trạng thái cuối cùng phải nhất quán tuyệt đối theo bên thắng cuộc
        using (var verifyScope = _factory.Services.CreateScope())
        {
            var db = verifyScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var saved = await db.Bookings
                .AsNoTracking()
                .Include(b => b.BookingDetails)
                .SingleAsync(b => b.Id == booking.Id);

            if (cancelWon)
            {
                Assert.Equal(BookingStatus.Cancelled, saved.Status);
                Assert.Equal(t0.AddMinutes(5).UtcDateTime, saved.CancelledAt);
            }
            else
            {
                Assert.Equal(BookingStatus.Expired, saved.Status);
                Assert.Null(saved.CancelledAt);
            }

            AssertReleasedSeatHistory(saved, booking);

            if (unrelatedBooking is not null)
            {
                var unrelated = await db.Bookings
                    .AsNoTracking()
                    .Include(b => b.BookingDetails)
                    .SingleAsync(b => b.Id == unrelatedBooking.Id);
                Assert.Equal(BookingStatus.Expired, unrelated.Status);
                Assert.Null(unrelated.CancelledAt);
                AssertReleasedSeatHistory(unrelated, unrelatedBooking);
            }
        }

        // Đặt lại ghế bằng khách khác vẫn phải thành công (201)
        using var rebookResp = await clientB.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[0]]));
        Assert.Equal(HttpStatusCode.Created, rebookResp.StatusCode);
    }

    private static void AssertReleasedSeatHistory(
        CinemaBooking.Domain.Entities.Booking saved, BookingDto original)
    {
        Assert.Equal(original.Id, saved.Id);
        Assert.Equal(original.TotalAmount, saved.TotalAmount);
        Assert.Equal(original.Seats.Count, saved.BookingDetails.Count);
        foreach (var seat in original.Seats)
        {
            var detail = Assert.Single(saved.BookingDetails, d => d.SeatId == seat.SeatId);
            Assert.Equal(original.Id, detail.BookingId);
            Assert.Equal(original.ShowtimeId, detail.ShowtimeId);
            Assert.Equal(seat.Price, detail.SeatPrice);
            Assert.False(detail.IsActive);
        }
    }

    private HttpClient CreateClient()
        => _factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"),
            AllowAutoRedirect = false
        });

    private static async Task<AuthResponse> CreateCustomerAsync(HttpClient client)
    {
        var email = $"booking-time-{Guid.NewGuid():N}@cinema.local";
        var password = $"Test@{Guid.NewGuid():N}aA1!";

        using var registration = await client.PostAsJsonAsync("/api/auth/register", new RegisterRequest
        {
            Email = email,
            Password = password,
            FullName = "Khach kiem thu TimeProvider"
        });
        Assert.Equal(HttpStatusCode.OK, registration.StatusCode);

        using var login = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest
        {
            Email = email,
            Password = password
        });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var customer = await login.Content.ReadFromJsonAsync<AuthResponse>();
        Assert.NotNull(customer);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", customer.AccessToken);
        return customer;
    }

    private static void AssertUtcZSuffix(string? isoString)
    {
        Assert.False(string.IsNullOrWhiteSpace(isoString));
        Assert.EndsWith("Z", isoString, StringComparison.Ordinal);
    }

    private static DateTimeOffset TrimToMilliseconds(DateTimeOffset value)
    {
        var utc = value.ToUniversalTime();
        var trimmedTicks = utc.Ticks - (utc.Ticks % TimeSpan.TicksPerMillisecond);
        return new DateTimeOffset(trimmedTicks, TimeSpan.Zero);
    }

    private sealed class MutableTimeProvider(DateTimeOffset initialUtcNow) : TimeProvider
    {
        private long _utcTicks = initialUtcNow.ToUniversalTime().Ticks;

        public override DateTimeOffset GetUtcNow()
            => new(Interlocked.Read(ref _utcTicks), TimeSpan.Zero);

        public void SetUtcNow(DateTimeOffset value)
            => Interlocked.Exchange(ref _utcTicks, value.ToUniversalTime().Ticks);
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
