using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Data.Common;
using CinemaBooking.Application.Auth;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Application.Payments;
using CinemaBooking.Domain.Constants;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class PaymentApiTests(ApiFactory baseFactory) : IAsyncLifetime
{
    private readonly PaymentInsertInterceptor _inserts = new();
    private readonly TestClock _clock = new();
    private WebApplicationFactory<Program> _factory = null!;

    public Task InitializeAsync()
    {
        _factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(_clock);
            services.AddDbContext<AppDbContext>(options => options.AddInterceptors(_inserts, new PaymentCommitInterceptor(_inserts)));
        }));
        return Task.CompletedTask;
    }

    public Task DisposeAsync() => _factory.DisposeAsync().AsTask();

    [Fact]
    public async Task Pay_OwnerAndRepeat_ReuseSnapshotAndDoNotChangeBooking()
    {
        var (booking, userId) = await CreateBookingAsync();
        using var client = await CreateClientAsync(userId);
        using var firstResponse = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        var first = await ReadLinkAsync(firstResponse);
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var before = await db.Payments.AsNoTracking().SingleAsync(p => p.BookingId == booking.Id);

        _clock.Now = _clock.Now.AddSeconds(5);
        // Dữ liệu giá sau đó không được ghi đè snapshot của payment đã tạo.
        await db.Bookings.Where(b => b.Id == booking.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(b => b.TotalAmount, booking.TotalAmount + 10000m));
        using var secondResponse = await client.PostAsJsonAsync($"/api/bookings/{booking.Id}/pay", new
        {
            amount = 1, userId = userId + 1, txnRef = "Attacker123"
        });
        var second = await ReadLinkAsync(secondResponse);
        Assert.Equal(first, second);
        var payment = Assert.Single(await db.Payments.AsNoTracking().Where(p => p.BookingId == booking.Id).ToListAsync());
        Assert.Equal(PaymentStatus.Pending, payment.PaymentStatus);
        Assert.Equal("VnPay", payment.PaymentMethod);
        Assert.Equal(before.CreatedAt, payment.CreatedAt);
        Assert.Equal(DateTimeKind.Utc, payment.CreatedAt.Kind);
        Assert.Equal(before.Amount, payment.Amount);
        Assert.Equal(booking.TotalAmount, payment.Amount);
        Assert.Equal(first.TxnRef, payment.TxnRef);
        Assert.InRange(payment.TxnRef.Length, 1, 64);
        Assert.All(payment.TxnRef, c => Assert.True(char.IsAsciiLetterOrDigit(c)));
        var query = QueryHelpers.ParseQuery(new Uri(first.PaymentUrl).Query);
        Assert.Equal((booking.TotalAmount * 100m).ToString("0", System.Globalization.CultureInfo.InvariantCulture), query["vnp_Amount"]);
        var saved = await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == booking.Id);
        Assert.Equal(BookingStatus.Pending, saved.Status);
        Assert.Equal(booking.ExpiresAt, saved.ExpiresAt);
        Assert.Equal(booking.ExpiresAt, first.ExpiresAt);
        Assert.Equal(DateTimeKind.Utc, first.ExpiresAt.Kind);
        Assert.Null(saved.PaidAt);
    }

    [Fact]
    public async Task Pay_TwoConcurrentInserts_BothReturnSameTxnRef_WithOnePendingPayment()
    {
        var (booking, userId) = await CreateBookingAsync();
        using var client = await CreateClientAsync(userId);
        _inserts.TargetBookingId = booking.Id;
        _inserts.ForceRace = true;

        var responses = await Task.WhenAll(
            client.PostAsync($"/api/bookings/{booking.Id}/pay", null),
            client.PostAsync($"/api/bookings/{booking.Id}/pay", null));
        try
        {
            var links = await Task.WhenAll(responses.Select(ReadLinkAsync));
            Assert.Equal(links[0], links[1]);
            Assert.Equal(2, _inserts.InsertAttempts);
            Assert.Equal(1, _inserts.PendingIndexFailures);
            using var scope = _factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var payment = Assert.Single(await db.Payments.AsNoTracking()
                .Where(p => p.BookingId == booking.Id && p.PaymentStatus == PaymentStatus.Pending).ToListAsync());
            Assert.Equal(links[0].TxnRef, payment.TxnRef);
            Assert.Equal(BookingStatus.Pending, await db.Bookings.Where(b => b.Id == booking.Id).Select(b => b.Status).SingleAsync());
        }
        finally { foreach (var response in responses) response.Dispose(); }
    }

    [Fact]
    public async Task Pay_AnotherCustomerOrMissingBooking_Returns404_WithoutCreatingPayment()
    {
        var (booking, _) = await CreateBookingAsync();
        var otherId = (await baseFactory.CreateUsersAsync(1))[0];
        using var client = await CreateClientAsync(otherId);
        foreach (var id in new[] { booking.Id, int.MaxValue })
        {
            using var response = await client.PostAsync($"/api/bookings/{id}/pay", null);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            var problem = await response.Content.ReadFromJsonAsync<ProblemDetails>();
            Assert.Equal(404, problem?.Status);
        }
        await AssertNoPaymentAsync(booking.Id);
    }

    [Fact]
    public async Task Pay_WithoutToken_Returns401()
    {
        var (booking, _) = await CreateBookingAsync();
        using var client = _factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost") });
        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        await AssertNoPaymentAsync(booking.Id);
    }

    [Theory]
    [InlineData(BookingStatus.Cancelled)]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Paid)]
    public async Task Pay_TerminalBooking_Returns409(BookingStatus status)
    {
        var (booking, userId) = await CreateBookingAsync();
        using var client = await CreateClientAsync(userId);
        // Kể cả đã có payment Pending, trạng thái đơn vẫn phải được kiểm tra mỗi lần.
        using var first = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        await ReadLinkAsync(first);
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Bookings.Where(b => b.Id == booking.Id).ExecuteUpdateAsync(s => s.SetProperty(b => b.Status, status));
        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        await AssertConflictAsync(response);
        Assert.Equal(1, await db.Payments.CountAsync(p => p.BookingId == booking.Id));
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(0)]
    [InlineData(59)]
    [InlineData(60)]
    public async Task Pay_NotMoreThan60Seconds_Returns409(int remainingSeconds)
    {
        var (booking, userId) = await CreateBookingAsync();
        _clock.Now = new DateTimeOffset(booking.ExpiresAt).AddSeconds(-remainingSeconds);
        using var client = await CreateClientAsync(userId);
        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        await AssertConflictAsync(response);
        await AssertNoPaymentAsync(booking.Id);
    }

    [Fact]
    public async Task Pay_JustOver60Seconds_Returns200()
    {
        var (booking, userId) = await CreateBookingAsync();
        _clock.Now = new DateTimeOffset(booking.ExpiresAt).AddSeconds(-60).AddMilliseconds(-1);
        using var client = await CreateClientAsync(userId);
        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        await ReadLinkAsync(response);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Pay_CancelledOrTimeElapsedAfterInsertCommit_Returns409(bool cancel)
    {
        var (booking, userId) = await CreateBookingAsync();
        using var client = await CreateClientAsync(userId);
        _inserts.TargetBookingId = booking.Id;
        _inserts.AfterInsertCommit = async () =>
        {
            if (cancel)
            {
                using var scope = _factory.Services.CreateScope();
                await scope.ServiceProvider.GetRequiredService<IBookingService>().CancelAsync(userId, booking.Id);
            }
            else _clock.Now = new DateTimeOffset(booking.ExpiresAt);
        };
        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        await AssertConflictAsync(response);
    }

    [Fact]
    public async Task Pay_TxnRefCollision_RetriesWithNewReference()
    {
        var (existingBooking, userId) = await CreateBookingAsync();
        using var client = await CreateClientAsync(userId);
        using var existingResponse = await client.PostAsync($"/api/bookings/{existingBooking.Id}/pay", null);
        var existing = await ReadLinkAsync(existingResponse);
        var (booking, _) = await CreateBookingAsync(userId);
        _inserts.TargetBookingId = booking.Id;
        _inserts.CollisionTxnRef = existing.TxnRef;
        _inserts.CollisionCount = 1;

        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        var link = await ReadLinkAsync(response);
        Assert.NotEqual(existing.TxnRef, link.TxnRef);
        Assert.Equal(2, _inserts.InsertAttempts);
    }

    [Fact]
    public async Task Pay_RepeatedTxnRefCollision_StopsAfterThreeAttempts()
    {
        var (existingBooking, userId) = await CreateBookingAsync();
        using var client = await CreateClientAsync(userId);
        using var existingResponse = await client.PostAsync($"/api/bookings/{existingBooking.Id}/pay", null);
        var existing = await ReadLinkAsync(existingResponse);
        var (booking, _) = await CreateBookingAsync(userId);
        _inserts.TargetBookingId = booking.Id;
        _inserts.CollisionTxnRef = existing.TxnRef;
        _inserts.CollisionCount = 3;
        using var response = await client.PostAsync($"/api/bookings/{booking.Id}/pay", null);
        await AssertConflictAsync(response);
        Assert.Equal(3, _inserts.InsertAttempts);
        await AssertNoPaymentAsync(booking.Id);
    }

    [Fact]
    public async Task PaymentIndex_BlocksDuplicatePending_AllowsFailedHistory()
    {
        var (booking, _) = await CreateBookingAsync();
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync();
        Payment New(PaymentStatus status) => new()
        {
            BookingId = booking.Id, PaymentMethod = "VnPay", TxnRef = Guid.NewGuid().ToString("N"),
            Amount = booking.TotalAmount, CreatedAt = _clock.Now.UtcDateTime, PaymentStatus = status
        };
        db.Payments.AddRange(New(PaymentStatus.Pending), New(PaymentStatus.Failed), New(PaymentStatus.Success));
        await db.SaveChangesAsync();
        db.Payments.Add(New(PaymentStatus.Pending));
        var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        var sql = Assert.IsType<SqlException>(error.InnerException);
        Assert.Contains(sql.Errors.Cast<SqlError>(), e => e.Number is 2601 or 2627
            && e.Message.Contains("'UX_Payments_Booking_Pending'", StringComparison.Ordinal));
        await transaction.RollbackAsync();
    }

    private async Task<(BookingDto Booking, int UserId)> CreateBookingAsync(int? existingUserId = null)
    {
        var userId = existingUserId ?? (await baseFactory.CreateUsersAsync(1))[0];
        var (showtimeId, seatIds) = await baseFactory.CreateShowtimeAsync();
        using var scope = _factory.Services.CreateScope();
        var booking = await scope.ServiceProvider.GetRequiredService<IBookingService>()
            .CreateAsync(userId, new CreateBookingRequest(showtimeId, [seatIds[0]]));
        return (booking, userId);
    }

    private async Task<HttpClient> CreateClientAsync(int userId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var user = await db.Users.AsNoTracking().SingleAsync(u => u.Id == userId);
        var (token, _) = scope.ServiceProvider.GetRequiredService<IJwtTokenService>().CreateToken(user, [Roles.Customer]);
        var client = _factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false
        });
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private static async Task<PaymentLinkDto> ReadLinkAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var link = await response.Content.ReadFromJsonAsync<PaymentLinkDto>();
        Assert.NotNull(link);
        return link;
    }

    private static async Task AssertConflictAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDetails>();
        Assert.Equal(409, problem?.Status);
    }

    private async Task AssertNoPaymentAsync(int bookingId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Payments.AnyAsync(p => p.BookingId == bookingId));
    }

    private sealed class TestClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        public override DateTimeOffset GetUtcNow() => Now;
    }

    // Chỉ dùng trong test: buộc hai request đã thấy chưa có payment cùng đi tới INSERT thật.
    private sealed class PaymentInsertInterceptor : SaveChangesInterceptor
    {
        private readonly TaskCompletionSource _bothInserting = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _attempts;
        private int _pendingFailures;
        public int TargetBookingId { get; set; }
        public bool ForceRace { get; set; }
        public string? CollisionTxnRef { get; set; }
        public int CollisionCount { get; set; }
        public Func<Task>? AfterInsertCommit { get; set; }
        public int InsertAttempts => _attempts;
        public int PendingIndexFailures => _pendingFailures;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var entry = eventData.Context!.ChangeTracker.Entries<Payment>()
                .SingleOrDefault(e => e.State == EntityState.Added && e.Entity.BookingId == TargetBookingId);
            if (entry is null) return result;
            var attempt = Interlocked.Increment(ref _attempts);
            if (CollisionTxnRef is not null && attempt <= CollisionCount) entry.Entity.TxnRef = CollisionTxnRef;
            if (ForceRace)
            {
                if (attempt == 2) _bothInserting.TrySetResult();
                await _bothInserting.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            }
            return result;
        }

        public override Task SaveChangesFailedAsync(DbContextErrorEventData eventData, CancellationToken cancellationToken = default)
        {
            if (eventData.Exception is DbUpdateException { InnerException: SqlException sql }
                && sql.Errors.Cast<SqlError>().Any(e => e.Number is 2601 or 2627
                    && e.Message.Contains("'UX_Payments_Booking_Pending'", StringComparison.Ordinal)))
                Interlocked.Increment(ref _pendingFailures);
            return Task.CompletedTask;
        }

    }

    private sealed class PaymentCommitInterceptor(PaymentInsertInterceptor inserts) : DbTransactionInterceptor
    {
        public override async Task TransactionCommittedAsync(DbTransaction transaction,
            TransactionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            // INSERT nay nằm trong transaction tường minh. Chờ commit thật để không tự gây
            // deadlock khi callback test chờ một transaction khác cập nhật Booking có FK đang bị giữ.
            if (inserts.AfterInsertCommit is not null && eventData.Context!.ChangeTracker.Entries<Payment>()
                .Any(e => e.Entity.BookingId == inserts.TargetBookingId))
            {
                var action = inserts.AfterInsertCommit;
                inserts.AfterInsertCommit = null;
                await action();
            }
        }
    }
}
