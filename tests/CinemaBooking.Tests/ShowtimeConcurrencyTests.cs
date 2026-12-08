using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class ShowtimeConcurrencyTests(ApiFactory factory, ITestOutputHelper output)
{
    [Theory]
    [InlineData("cancel", true)]
    [InlineData("cancel", false)]
    [InlineData("update", true)]
    [InlineData("update", false)]
    public async Task AdminAndBooking_OverlapAtSqlLock_KeepConsistentState(string operation, bool adminFirst)
    {
        var data = await AdminTestData.CreateAsync(factory);
        var gate = new ShowtimeLockGate(data.Showtime.Id, adminFirst ? "Exclusive" : "Shared");
        using var api = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddDbContext<AppDbContext>((provider, options) => options.UseSqlServer(
                provider.GetRequiredService<IConfiguration>().GetConnectionString("DefaultConnection"),
                sql => sql.EnableRetryOnFailure()).AddInterceptors(gate))));
        using var admin = AdminTestData.CreateClient(api);
        using var customer = AdminTestData.CreateClient(api);
        await AdminTestData.AuthenticateAsync(api, admin, "Admin");
        await AdminTestData.AuthenticateAsync(api, customer, "Customer");
        var newStart = data.Showtime.StartTime.AddDays(1);
        Task<HttpResponseMessage> AdminRequest() => operation == "cancel"
            ? admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}")
            : admin.PutAsJsonAsync($"/api/admin/showtimes/{data.Showtime.Id}", new { startTime = newStart });
        Task<HttpResponseMessage> BookingRequest() => customer.PostAsJsonAsync("/api/bookings", new
        {
            showtimeId = data.Showtime.Id, seatIds = new[] { data.Seat.Id }
        });

        Task<HttpResponseMessage>? first = null;
        Task<HttpResponseMessage>? second = null;
        try
        {
            first = adminFirst ? AdminRequest() : BookingRequest();
            await gate.Held.Task.WaitAsync(TimeSpan.FromSeconds(10));
            second = adminFirst ? BookingRequest() : AdminRequest();
            await gate.Competing.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.False(first.IsCompleted);
            Assert.False(second.IsCompleted);
            // Kiểm tra ngay trên SQL Server, từ connection/transaction thứ ba:
            // APPLOCK_TEST=0 chứng minh khóa đầu đã được cấp và khóa đối nghịch chưa thể được cấp.
            Assert.Equal(0, await CanAcquireAsync(api.Services, gate.Resource, adminFirst ? "Shared" : "Exclusive"));
            Assert.False(gate.CompetingAcquired.Task.IsCompleted);
            output.WriteLine($"{operation}, adminFirst={adminFirst}: holder đã giữ khóa tại SQL, contender đã tới lệnh khóa; APPLOCK_TEST=0.");
            gate.Release.TrySetResult();
            var firstResponse = await first;
            var secondResponse = await second;
            await gate.CompetingAcquired.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var adminResponse = adminFirst ? firstResponse : secondResponse;
            var bookingResponse = adminFirst ? secondResponse : firstResponse;

            if (operation == "cancel" && adminFirst)
            {
                Assert.Equal(HttpStatusCode.NoContent, adminResponse.StatusCode);
                Assert.Equal(HttpStatusCode.BadRequest, bookingResponse.StatusCode);
            }
            else
            {
                Assert.Equal(HttpStatusCode.Created, bookingResponse.StatusCode);
                Assert.Equal(adminFirst ? HttpStatusCode.OK : HttpStatusCode.Conflict, adminResponse.StatusCode);
            }
            using var scope = api.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var showtime = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == data.Showtime.Id);
            var cancelled = operation == "cancel" && adminFirst;
            Assert.Equal(cancelled, showtime.IsCancelled);
            Assert.Equal(cancelled ? 0 : 1, await db.Bookings.CountAsync(b => b.ShowtimeId == showtime.Id));
            Assert.Equal(cancelled ? 0 : 1, await db.BookingDetails.CountAsync(d => d.ShowtimeId == showtime.Id && d.IsActive));
            Assert.Equal(operation == "update" && adminFirst ? newStart : data.Showtime.StartTime, showtime.StartTime);
            Assert.Equal(showtime.StartTime.AddMinutes(100), showtime.EndTime);
            Assert.Equal(data.Room.Id, showtime.RoomId);
            Assert.Equal(1, await CanAcquireAsync(api.Services, gate.Resource, "Exclusive"));
        }
        finally
        {
            gate.Release.TrySetResult();
            if (first is not null) (await first).Dispose();
            if (second is not null) (await second).Dispose();
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CancelAndPaymentCreation_WithActiveHold_OverlapAtSqlLock_Cancel409AndPay200(bool adminFirst)
    {
        var data = await AdminTestData.CreateAsync(factory);
        var gate = new ShowtimeLockGate(data.Showtime.Id, adminFirst ? "Exclusive" : "Shared");
        using var api = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddDbContext<AppDbContext>((provider, options) => options.UseSqlServer(
                provider.GetRequiredService<IConfiguration>().GetConnectionString("DefaultConnection"),
                sql => sql.EnableRetryOnFailure()).AddInterceptors(gate))));
        using var admin = AdminTestData.CreateClient(api);
        using var customer = AdminTestData.CreateClient(api);
        await AdminTestData.AuthenticateAsync(api, admin, "Admin");
        var userId = await AdminTestData.AuthenticateAsync(api, customer, "Customer");
        // Vòng đời thật: Booking Pending còn hạn phải giữ detail active.
        int bookingId;
        using (var scope = factory.Services.CreateScope())
            bookingId = (await scope.ServiceProvider.GetRequiredService<IBookingService>()
                .CreateAsync(userId, new CreateBookingRequest(data.Showtime.Id, [data.Seat.Id]))).Id;
        Task<HttpResponseMessage> Cancel() => admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
        Task<HttpResponseMessage> Pay() => customer.PostAsync($"/api/bookings/{bookingId}/pay", null);
        Task<HttpResponseMessage>? first = null;
        Task<HttpResponseMessage>? second = null;
        try
        {
            first = adminFirst ? Cancel() : Pay();
            await gate.Held.Task.WaitAsync(TimeSpan.FromSeconds(10));
            second = adminFirst ? Pay() : Cancel();
            await gate.Competing.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(0, await CanAcquireAsync(api.Services, gate.Resource, adminFirst ? "Shared" : "Exclusive"));
            Assert.False(first.IsCompleted);
            Assert.False(second.IsCompleted);
            Assert.False(gate.CompetingAcquired.Task.IsCompleted);
            gate.Release.TrySetResult();
            var firstResponse = await first;
            var secondResponse = await second;
            var cancelResponse = adminFirst ? firstResponse : secondResponse;
            var payResponse = adminFirst ? secondResponse : firstResponse;
            Assert.Equal(HttpStatusCode.Conflict, cancelResponse.StatusCode);
            Assert.Equal(HttpStatusCode.OK, payResponse.StatusCode);
            using var scope = api.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            Assert.True(await db.Showtimes.AnyAsync(s => s.Id == data.Showtime.Id && !s.IsCancelled));
            var payments = await db.Payments.AsNoTracking().Where(p => p.BookingId == bookingId).ToListAsync();
            Assert.Equal(PaymentStatus.Pending, Assert.Single(payments).PaymentStatus);
            Assert.True(await db.BookingDetails.AnyAsync(d => d.BookingId == bookingId && d.IsActive));
            Assert.Equal(1, await CanAcquireAsync(api.Services, gate.Resource, "Exclusive"));
            output.WriteLine($"cancel/payment, adminFirst={adminFirst}: APPLOCK_TEST=0 khi chồng lấn; Payment count={payments.Count}.");
        }
        finally
        {
            gate.Release.TrySetResult();
            if (first is not null) (await first).Dispose();
            if (second is not null) (await second).Dispose();
        }
    }

    [Fact]
    public async Task ExpiryDuringPaymentLock_ReleasesHold_ThenCancel204AndPay409WithoutPayment()
    {
        var data = await AdminTestData.CreateAsync(factory);
        var gate = new ShowtimeLockGate(data.Showtime.Id, "Shared");
        using var api = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddDbContext<AppDbContext>((provider, options) => options.UseSqlServer(
                provider.GetRequiredService<IConfiguration>().GetConnectionString("DefaultConnection"),
                sql => sql.EnableRetryOnFailure()).AddInterceptors(gate))));
        using var admin = AdminTestData.CreateClient(api);
        using var customer = AdminTestData.CreateClient(api);
        await AdminTestData.AuthenticateAsync(api, admin, "Admin");
        var userId = await AdminTestData.AuthenticateAsync(api, customer, "Customer");
        int bookingId;
        using (var scope = factory.Services.CreateScope())
            bookingId = (await scope.ServiceProvider.GetRequiredService<IBookingService>()
                .CreateAsync(userId, new CreateBookingRequest(data.Showtime.Id, [data.Seat.Id]))).Id;
        Task<HttpResponseMessage>? pay = null;
        Task<HttpResponseMessage>? cancel = null;
        try
        {
            pay = customer.PostAsync($"/api/bookings/{bookingId}/pay", null);
            await gate.Held.Task.WaitAsync(TimeSpan.FromSeconds(10));
            // Expiry service thật chuyển trạng thái trước, sau đó mới nhả detail.
            using (var scope = factory.Services.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
                var expiresAt = await db.Bookings.Where(b => b.Id == bookingId).Select(b => b.ExpiresAt).SingleAsync();
                var expiry = new CinemaBooking.Infrastructure.Services.BookingExpiryService(db,
                    new AfterExpiryTimeProvider(new DateTimeOffset(DateTime.SpecifyKind(expiresAt, DateTimeKind.Utc)).AddSeconds(1)));
                await expiry.ReleaseExpiredAsync();
            }
            cancel = admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
            await gate.Competing.Task.WaitAsync(TimeSpan.FromSeconds(10));
            Assert.Equal(0, await CanAcquireAsync(api.Services, gate.Resource, "Exclusive"));
            Assert.False(cancel.IsCompleted);
            gate.Release.TrySetResult();
            Assert.Equal(HttpStatusCode.Conflict, (await pay).StatusCode);
            Assert.Equal(HttpStatusCode.NoContent, (await cancel).StatusCode);
            using var verifyScope = factory.Services.CreateScope();
            var verifyDb = verifyScope.ServiceProvider.GetRequiredService<AppDbContext>();
            Assert.Equal(BookingStatus.Expired, (await verifyDb.Bookings.AsNoTracking().SingleAsync(b => b.Id == bookingId)).Status);
            Assert.False(await verifyDb.BookingDetails.AnyAsync(d => d.BookingId == bookingId && d.IsActive));
            Assert.False(await verifyDb.Payments.AnyAsync(p => p.BookingId == bookingId));
            Assert.True(await verifyDb.Showtimes.AnyAsync(s => s.Id == data.Showtime.Id && s.IsCancelled));
        }
        finally
        {
            gate.Release.TrySetResult();
            if (pay is not null) (await pay).Dispose();
            if (cancel is not null) (await cancel).Dispose();
        }
    }

    private sealed class AfterExpiryTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private static async Task<int> CanAcquireAsync(IServiceProvider services, string resource, string mode)
    {
        using var scope = services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            return await db.Database.SqlQuery<int>($"""
                SELECT APPLOCK_TEST(N'public', {resource}, {mode}, N'Transaction') AS [Value]
                """).SingleAsync();
        });
    }

    private sealed class ShowtimeLockGate(int showtimeId, string firstMode) : DbCommandInterceptor
    {
        private int _paused;
        public string Resource => $"CinemaBooking:Showtime:{showtimeId}";
        public TaskCompletionSource Held { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Competing { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource CompetingAcquired { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        private string? Mode(DbCommand command)
        {
            if (!command.CommandText.Contains("sys.sp_getapplock", StringComparison.Ordinal)
                || !command.Parameters.Cast<DbParameter>().Any(p => Equals(p.Value, Resource))) return null;
            Assert.NotNull(command.Transaction);
            return command.Parameters.Cast<DbParameter>().Select(p => p.Value as string)
                .Single(v => v is "Shared" or "Exclusive");
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            var mode = Mode(command);
            if (mode is not null && mode != firstMode && Held.Task.IsCompleted) Competing.TrySetResult();
            return ValueTask.FromResult(result);
        }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command,
            CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            var mode = Mode(command);
            if (mode is null) return result;
            if (mode == firstMode && Interlocked.Exchange(ref _paused, 1) == 0)
            {
                // Lệnh SQL đã chạy, khóa transaction đang được giữ; chưa cho service đọc suất.
                Held.TrySetResult();
                await Release.Task.WaitAsync(TimeSpan.FromSeconds(20), cancellationToken);
            }
            else if (mode != firstMode) CompetingAcquired.TrySetResult();
            return result;
        }
    }
}
