using System.Collections.Concurrent;
using System.Data.Common;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Application.Payments;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class PaymentCallbackTests(ApiFactory baseFactory) : IAsyncLifetime
{
    // Chỉ là cấu hình test của ApiFactory, không dùng secret môi trường development.
    private const string TestSigningKey = "unit-test-only-vnpay-signing-key";
    private readonly TestClock _clock = new();
    private readonly CallbackCommands _commands = new();
    private readonly ReviewLogs _logs = new();
    private WebApplicationFactory<Program> _factory = null!;
    private HttpClient _client = null!;

    public Task InitializeAsync()
    {
        _factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(_clock);
            services.AddSingleton<ILoggerProvider>(_logs);
            // Chạy callback thật với retry bật để kiểm tra transaction nằm trong execution strategy.
            services.AddDbContext<AppDbContext>((provider, options) => options.UseSqlServer(
                provider.GetRequiredService<IConfiguration>().GetConnectionString("DefaultConnection"),
                sql => sql.EnableRetryOnFailure()).AddInterceptors(_commands));
        }));
        _client = _factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false
        });
        return Task.CompletedTask;
    }

    public async Task DisposeAsync()
    {
        _commands.Release.TrySetResult();
        _client.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task Ipn_Success_CommitsPaymentBookingAndKeepsSeats()
    {
        var data = await ArrangeAsync();
        var query = Callback(data.Payment);
        // Trường lạ đã ký không được lưu vào RawCallback.
        query["vnp_UntrustedExtra"] = new string('x', 2500);
        await IpnAsync(query, "00");
        var saved = await SnapshotAsync(data.Booking.Id);
        var payment = Assert.Single(saved.Payments);
        Assert.Equal(PaymentStatus.Success, payment.PaymentStatus);
        Assert.Equal("123456789", payment.TransactionId);
        Assert.Equal("00", payment.ResponseCode);
        Assert.Equal(_clock.Now.UtcDateTime, payment.PaidAt);
        Assert.Equal(DateTimeKind.Utc, payment.PaidAt!.Value.Kind);
        Assert.Equal(payment.PaidAt, saved.Booking.PaidAt);
        Assert.Equal(BookingStatus.Paid, saved.Booking.Status);
        Assert.All(saved.Details, d => Assert.True(d.IsActive));
        Assert.NotEqual(data.Booking.RowVersion, saved.Booking.RowVersion);
        Assert.NotNull(payment.RawCallback);
        Assert.InRange(payment.RawCallback.Length, 1, 2000);
        Assert.DoesNotContain("vnp_SecureHash", payment.RawCallback);
        Assert.DoesNotContain("UntrustedExtra", payment.RawCallback);
        Assert.False(payment.RawCallback.Contains(TestSigningKey, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("signature", "97")]
    [InlineData("merchant", "97")]
    [InlineData("amount", "04")]
    [InlineData("reference", "01")]
    public async Task Ipn_InvalidCallback_DoesNotWrite(string change, string code)
    {
        var data = await ArrangeAsync();
        var before = await SnapshotAsync(data.Booking.Id);
        var query = Callback(data.Payment);
        if (change == "merchant") query["vnp_TmnCode"] = "OTHER123";
        if (change == "amount") query["vnp_Amount"] = "100";
        if (change == "reference") query["vnp_TxnRef"] = Guid.NewGuid().ToString("N");
        await IpnAsync(query, code, corruptSignature: change == "signature");
        AssertUnchanged(before, await SnapshotAsync(data.Booking.Id));
    }

    [Fact]
    public async Task Ipn_Duplicate_PreservesPaidAtAndChecksAmountBeforeProcessedStatus()
    {
        var data = await ArrangeAsync();
        await IpnAsync(Callback(data.Payment), "00");
        var before = await SnapshotAsync(data.Booking.Id);
        _clock.Now = _clock.Now.AddMinutes(1);
        await IpnAsync(Callback(data.Payment), "02");
        var wrongAmount = Callback(data.Payment);
        wrongAmount["vnp_Amount"] = "100";
        await IpnAsync(wrongAmount, "04");
        AssertUnchanged(before, await SnapshotAsync(data.Booking.Id));
    }

    [Theory]
    [InlineData("24", "02")]
    [InlineData("00", "02")]
    [InlineData("24", "00")]
    public async Task Ipn_Failure_LeavesBookingAndAllowsNewPayment(string responseCode, string status)
    {
        var data = await ArrangeAsync();
        var before = await SnapshotAsync(data.Booking.Id);
        var query = Callback(data.Payment);
        query["vnp_ResponseCode"] = responseCode;
        query["vnp_TransactionStatus"] = status;
        await IpnAsync(query, "00");
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(PaymentStatus.Failed, Assert.Single(saved.Payments).PaymentStatus);
        Assert.Null(saved.Payments[0].PaidAt);
        Assert.Equal(responseCode, saved.Payments[0].ResponseCode);
        Assert.Equal(BookingStatus.Pending, saved.Booking.Status);
        Assert.Null(saved.Booking.PaidAt);
        Assert.Equal(before.Booking.RowVersion, saved.Booking.RowVersion);
        Assert.All(saved.Details, d => Assert.True(d.IsActive));
        using var scope = _factory.Services.CreateScope();
        var next = await scope.ServiceProvider.GetRequiredService<IPaymentService>()
            .CreateAsync(data.Booking.Id, data.Booking.UserId, "127.0.0.1");
        Assert.NotEqual(data.Payment.TxnRef, next.TxnRef);
    }

    [Theory]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Cancelled)]
    public async Task Ipn_TerminalBooking_RecordsMoneyWithoutReclaimingSeats(BookingStatus status)
    {
        var data = await ArrangeAsync();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            await db.Bookings.Where(b => b.Id == data.Booking.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(b => b.Status, status));
            await db.BookingDetails.Where(d => d.BookingId == data.Booking.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(d => d.IsActive, false));
        }
        var before = await SnapshotAsync(data.Booking.Id);
        await IpnAsync(Callback(data.Payment), "00");
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(PaymentStatus.Success, Assert.Single(saved.Payments).PaymentStatus);
        Assert.Equal(status, saved.Booking.Status);
        Assert.Equal(before.Booking.RowVersion, saved.Booking.RowVersion);
        Assert.Null(saved.Booking.PaidAt);
        Assert.All(saved.Details, d => Assert.False(d.IsActive));
        Assert.Single(_logs.Warnings);
    }

    [Fact]
    public async Task Ipn_OverduePendingWithAllSeatsActive_CanBecomePaid()
    {
        var data = await ArrangeAsync();
        _clock.Now = new DateTimeOffset(data.Booking.ExpiresAt).AddSeconds(1);
        await IpnAsync(Callback(data.Payment), "00");
        await ExpireAsync();
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(BookingStatus.Paid, saved.Booking.Status);
        Assert.All(saved.Details, d => Assert.True(d.IsActive));
    }

    [Fact]
    public async Task Ipn_PartiallyReleasedSeats_DoesNotConfirmBooking()
    {
        var data = await ArrangeAsync();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var firstId = await db.BookingDetails.Where(d => d.BookingId == data.Booking.Id).MinAsync(d => d.Id);
            await db.BookingDetails.Where(d => d.Id == firstId)
                .ExecuteUpdateAsync(s => s.SetProperty(d => d.IsActive, false));
        }
        await IpnAsync(Callback(data.Payment), "00");
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(PaymentStatus.Success, saved.Payments[0].PaymentStatus);
        Assert.Equal(BookingStatus.Pending, saved.Booking.Status);
        Assert.Null(saved.Booking.PaidAt);
        Assert.Single(saved.Details, d => !d.IsActive);
        Assert.Single(_logs.Warnings);
    }

    [Fact]
    public async Task Ipn_TenConcurrentCallbacks_ExactlyOneCommits()
    {
        var data = await ArrangeAsync();
        var url = SignedUrl("vnpay-ipn", Callback(data.Payment));
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tasks = Enumerable.Range(0, 10).Select(async _ =>
        {
            await start.Task;
            using var response = await _client.GetAsync(url);
            return await ReadIpnAsync(response);
        }).ToArray();
        start.SetResult();
        var codes = await Task.WhenAll(tasks);
        Assert.Equal(1, codes.Count(c => c == "00"));
        Assert.Equal(9, codes.Count(c => c == "02"));
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(PaymentStatus.Success, Assert.Single(saved.Payments).PaymentStatus);
        Assert.Equal(BookingStatus.Paid, saved.Booking.Status);
        Assert.Equal(saved.Payments[0].PaidAt, saved.Booking.PaidAt);
        Assert.All(saved.Details, d => Assert.True(d.IsActive));
    }

    [Fact]
    public async Task Return_VerifiesAndResolvesActualBooking_WithoutWriting()
    {
        var data = await ArrangeAsync();
        var before = await SnapshotAsync(data.Booking.Id);
        var url = SignedUrl("vnpay-return", Callback(data.Payment));
        foreach (var valid in new[] { true, false })
        {
            using var response = await _client.GetAsync(valid ? url : url.Replace("vnp_Amount=", "vnp_Amount=9", StringComparison.Ordinal));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal(new[] { "bookingId", "message", "success", "verified" },
                json.RootElement.EnumerateObject().Select(p => p.Name).Order().ToArray());
            var result = await response.Content.ReadFromJsonAsync<PaymentReturnDto>();
            Assert.NotNull(result);
            Assert.Equal(valid, result.Verified);
            Assert.Equal(valid, result.Success);
            Assert.Equal(valid ? data.Booking.Id : (int?)null, result.BookingId);
            AssertUnchanged(before, await SnapshotAsync(data.Booking.Id));
        }
        var missing = Callback(data.Payment);
        missing["vnp_TxnRef"] = Guid.NewGuid().ToString("N");
        using var notFound = await _client.GetAsync(SignedUrl("vnpay-return", missing));
        var unknown = await notFound.Content.ReadFromJsonAsync<PaymentReturnDto>();
        Assert.True(unknown!.Verified);
        Assert.False(unknown.Success);
        Assert.Null(unknown.BookingId);
        AssertUnchanged(before, await SnapshotAsync(data.Booking.Id));
    }

    [Fact]
    public async Task Callback_DuplicateQueryKeys_AreRejectedWithoutWriting()
    {
        var data = await ArrangeAsync();
        var before = await SnapshotAsync(data.Booking.Id);
        foreach (var endpoint in new[] { "vnpay-ipn", "vnpay-return" })
        {
            var url = SignedUrl(endpoint, Callback(data.Payment)) + "&VNP_AMOUNT=1";
            using var response = await _client.GetAsync(url);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            if (endpoint == "vnpay-ipn") Assert.Equal("97", await ReadIpnAsync(response));
            else Assert.False((await response.Content.ReadFromJsonAsync<PaymentReturnDto>())!.Verified);
        }
        AssertUnchanged(before, await SnapshotAsync(data.Booking.Id));
    }

    [Fact]
    public async Task Ipn_ErrorAfterBookingUpdate_RollsBackBothAndReturns99()
    {
        var data = await ArrangeAsync();
        var before = await SnapshotAsync(data.Booking.Id);
        _commands.ThrowAfterPaid = true;
        await IpnAsync(Callback(data.Payment), "99");
        AssertUnchanged(before, await SnapshotAsync(data.Booking.Id));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Ipn_WinsAgainstExpiryOrCancel_PaidSeatsRemainActive(bool cancel)
    {
        var data = await ArrangeAsync();
        if (!cancel) _clock.Now = new DateTimeOffset(data.Booking.ExpiresAt).AddSeconds(1);
        _commands.PauseAfter = "Paid";
        var ipn = IpnAsync(Callback(data.Payment), "00");
        await _commands.Paused.Task.WaitAsync(TimeSpan.FromSeconds(15));
        var competing = cancel ? CancelAsync(data.Booking) : ExpireAsync();
        await _commands.Competing.Task.WaitAsync(TimeSpan.FromSeconds(15));
        _commands.Release.SetResult();
        if (cancel) await Assert.ThrowsAsync<BookingStateException>(() => competing);
        else await competing;
        await ipn;
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(BookingStatus.Paid, saved.Booking.Status);
        Assert.All(saved.Details, d => Assert.True(d.IsActive));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExpiryOrCancel_WinsAgainstIpn_DoesNotReclaimSeats(bool cancel)
    {
        var data = await ArrangeAsync();
        if (!cancel) _clock.Now = new DateTimeOffset(data.Booking.ExpiresAt).AddSeconds(1);
        _commands.PauseAfter = cancel ? "Cancelled" : "Expired";
        var competing = cancel ? CancelAsync(data.Booking) : ExpireAsync();
        await _commands.Paused.Task.WaitAsync(TimeSpan.FromSeconds(15));
        var ipn = IpnAsync(Callback(data.Payment), "00");
        await _commands.Competing.Task.WaitAsync(TimeSpan.FromSeconds(15));
        _commands.Release.SetResult();
        await Task.WhenAll(competing, ipn);
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(cancel ? BookingStatus.Cancelled : BookingStatus.Expired, saved.Booking.Status);
        Assert.Equal(PaymentStatus.Success, saved.Payments[0].PaymentStatus);
        Assert.Null(saved.Booking.PaidAt);
        Assert.All(saved.Details, d => Assert.False(d.IsActive));
        Assert.Single(_logs.Warnings);
    }

    [Fact]
    public async Task Ipn_AnotherTxnRefForPaidBooking_RecordsExtraMoneyAndWarnsOnce()
    {
        var data = await ArrangeAsync();
        await IpnAsync(Callback(data.Payment), "00");
        var before = await SnapshotAsync(data.Booking.Id);
        // Index chỉ cho một Pending/booking. Mô phỏng INSERT từ request tạo payment
        // đã đọc Pending trước khi IPN đầu commit, rồi INSERT sau khi index được nhả.
        Payment second = new()
        {
            BookingId = data.Booking.Id, Amount = data.Payment.Amount, PaymentMethod = "VnPay",
            TxnRef = Guid.NewGuid().ToString("N"), CreatedAt = _clock.Now.UtcDateTime
        };
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            db.Payments.Add(second);
            await db.SaveChangesAsync();
        }
        _clock.Now = _clock.Now.AddSeconds(2);
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task SendAsync(Payment payment, string expected)
        {
            await start.Task;
            await IpnAsync(Callback(payment), expected);
        }
        var repeated = SendAsync(data.Payment, "02");
        var extra = SendAsync(second, "00");
        start.SetResult();
        await Task.WhenAll(repeated, extra);
        await IpnAsync(Callback(second), "02");
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(2, saved.Payments.Count);
        Assert.All(saved.Payments, p => Assert.Equal(PaymentStatus.Success, p.PaymentStatus));
        Assert.Equal(before.Booking.PaidAt, saved.Booking.PaidAt);
        Assert.Equal(before.Booking.RowVersion, saved.Booking.RowVersion);
        Assert.All(saved.Details, d => Assert.True(d.IsActive));
        Assert.Single(_logs.Warnings);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Ipn_ValidCallbackForCancelledShowtime_RecordsMoneyAndWarnsWithoutReclaimingSeats(bool active)
    {
        var data = await ArrangeAsync();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            // Mô phỏng dữ liệu cũ/ghi ngoài service; không dùng Admin để vượt quy tắc mới.
            await db.Showtimes.Where(s => s.Id == data.Booking.ShowtimeId)
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.IsCancelled, true));
            if (!active)
            {
                await db.Bookings.Where(b => b.Id == data.Booking.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(b => b.Status, BookingStatus.Expired));
                await db.BookingDetails.Where(d => d.BookingId == data.Booking.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(d => d.IsActive, false));
            }
        }
        await IpnAsync(Callback(data.Payment), "00");
        var saved = await SnapshotAsync(data.Booking.Id);
        Assert.Equal(PaymentStatus.Success, Assert.Single(saved.Payments).PaymentStatus);
        Assert.Equal(active ? BookingStatus.Paid : BookingStatus.Expired, saved.Booking.Status);
        Assert.All(saved.Details, d => Assert.Equal(active, d.IsActive));
        Assert.Single(_logs.Warnings);
        await IpnAsync(Callback(data.Payment), "02");
        AssertUnchanged(saved, await SnapshotAsync(data.Booking.Id));
        Assert.Single(_logs.Warnings);
        using var verifyScope = _factory.Services.CreateScope();
        Assert.True(await verifyScope.ServiceProvider.GetRequiredService<AppDbContext>().Showtimes
            .AnyAsync(s => s.Id == data.Booking.ShowtimeId && s.IsCancelled));
    }

    private async Task<(Booking Booking, Payment Payment)> ArrangeAsync()
    {
        var userId = (await baseFactory.CreateUsersAsync(1))[0];
        var (showtimeId, seats) = await baseFactory.CreateShowtimeAsync();
        using var scope = _factory.Services.CreateScope();
        var booking = await scope.ServiceProvider.GetRequiredService<IBookingService>()
            .CreateAsync(userId, new CreateBookingRequest(showtimeId, seats.Take(2).ToList()));
        await scope.ServiceProvider.GetRequiredService<IPaymentService>()
            .CreateAsync(booking.Id, userId, "127.0.0.1");
        var snapshot = await SnapshotAsync(booking.Id);
        return (snapshot.Booking, Assert.Single(snapshot.Payments));
    }

    private async Task<State> SnapshotAsync(int bookingId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return new State(await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == bookingId),
            await db.Payments.AsNoTracking().Where(p => p.BookingId == bookingId).OrderBy(p => p.Id).ToListAsync(),
            await db.BookingDetails.AsNoTracking().Where(d => d.BookingId == bookingId).OrderBy(d => d.Id).ToListAsync());
    }

    private sealed record State(Booking Booking, List<Payment> Payments, List<BookingDetail> Details);

    private static void AssertUnchanged(State before, State after)
        => Assert.Equal(JsonSerializer.Serialize(before), JsonSerializer.Serialize(after));

    private async Task ExpireAsync()
    {
        using var scope = _factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<IBookingExpiryService>().ReleaseExpiredAsync();
    }

    private async Task CancelAsync(Booking booking)
    {
        using var scope = _factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<IBookingService>().CancelAsync(booking.UserId, booking.Id);
    }

    private async Task IpnAsync(Dictionary<string, string> query, string expected, bool corruptSignature = false)
    {
        var url = SignedUrl("vnpay-ipn", query);
        if (corruptSignature) url = url[..^128] + new string('0', 128);
        using var response = await _client.GetAsync(url);
        Assert.Equal(expected, await ReadIpnAsync(response));
    }

    private static async Task<string> ReadIpnAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var json = document.RootElement;
        Assert.Equal(new[] { "Message", "RspCode" }, json.EnumerateObject().Select(p => p.Name).Order().ToArray());
        var code = json.GetProperty("RspCode").GetString()!;
        var messages = new Dictionary<string, string>
        {
            ["00"] = "Confirm Success", ["01"] = "Order not found", ["02"] = "Order already confirmed",
            ["04"] = "Invalid amount", ["97"] = "Invalid signature", ["99"] = "Unknown error"
        };
        Assert.Equal(messages[code], json.GetProperty("Message").GetString());
        return code;
    }

    private static Dictionary<string, string> Callback(Payment payment) => new(StringComparer.Ordinal)
    {
        ["vnp_TmnCode"] = "TESTCODE", ["vnp_TxnRef"] = payment.TxnRef,
        ["vnp_Amount"] = (payment.Amount * 100m).ToString("0", CultureInfo.InvariantCulture),
        ["vnp_ResponseCode"] = "00", ["vnp_TransactionStatus"] = "00",
        ["vnp_TransactionNo"] = "123456789", ["vnp_BankCode"] = "NCB",
        ["vnp_OrderInfo"] = "Thanh toan don hang test", ["vnp_PayDate"] = "20261207120000"
    };

    // Ký độc lập với production gateway, dùng HMAC trực tiếp và form URL encoding.
    private static string SignedUrl(string endpoint, Dictionary<string, string> query)
    {
        var raw = string.Join("&", query.OrderBy(p => p.Key, StringComparer.Ordinal)
            .Select(p => p.Key + "=" + WebUtility.UrlEncode(p.Value)));
        var hash = HMACSHA512.HashData(Encoding.UTF8.GetBytes(TestSigningKey), Encoding.UTF8.GetBytes(raw));
        return "/api/payments/" + endpoint + "?" + raw + "&vnp_SecureHash=" + Convert.ToHexStringLower(hash);
    }

    private sealed class TestClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        public override DateTimeOffset GetUtcNow() => Now;
    }

    // Giữ câu UPDATE sau khi SQL đã thực thi để tái hiện lịch xen kẽ thật,
    // không dùng chung DbContext giữa các tác vụ và không dựa vào Task.Delay.
    private sealed class CallbackCommands : DbCommandInterceptor
    {
        public string? PauseAfter { get; set; }
        public bool ThrowAfterPaid { get; set; }
        public TaskCompletionSource Paused { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Competing { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        private static bool IsBookingUpdate(DbCommand command)
            => command.CommandText.StartsWith("UPDATE ", StringComparison.Ordinal)
                && command.CommandText.Contains("[Bookings]", StringComparison.Ordinal)
                && command.CommandText.Split("WHERE", 2, StringSplitOptions.None)[0]
                    .Contains("[Status]", StringComparison.Ordinal);

        private static bool SetsStatus(DbCommand command, string status)
            => IsBookingUpdate(command) && command.Parameters.Cast<DbParameter>()
                .Any(p => string.Equals(Convert.ToString(p.Value, CultureInfo.InvariantCulture), status, StringComparison.Ordinal));

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (PauseAfter is not null && Paused.Task.IsCompleted && IsBookingUpdate(command)
                && !SetsStatus(command, PauseAfter)) Competing.TrySetResult();
            return ValueTask.FromResult(result);
        }

        public override async ValueTask<int> NonQueryExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            int result, CancellationToken cancellationToken = default)
        {
            if (!IsBookingUpdate(command)) return result;
            if (ThrowAfterPaid && SetsStatus(command, "Paid"))
                throw new InvalidOperationException("Injected callback transaction failure");
            if (PauseAfter is not null && SetsStatus(command, PauseAfter))
            {
                Paused.TrySetResult();
                await Release.Task.WaitAsync(TimeSpan.FromSeconds(20), cancellationToken);
            }
            return result;
        }
    }

    private sealed class ReviewLogs : ILoggerProvider
    {
        public ConcurrentQueue<string> Warnings { get; } = new();
        public ILogger CreateLogger(string categoryName) => new ReviewLogger(this, categoryName);
        public void Dispose() { }

        private sealed class ReviewLogger(ReviewLogs owner, string category) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Warning;
            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
                Func<TState, Exception?, string> formatter)
            {
                if (logLevel == LogLevel.Warning && category.EndsWith(".PaymentService", StringComparison.Ordinal))
                    owner.Warnings.Enqueue(formatter(state, exception));
            }
        }
    }
}
