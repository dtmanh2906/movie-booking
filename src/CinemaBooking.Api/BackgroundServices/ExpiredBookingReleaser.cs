using CinemaBooking.Application.Bookings;

namespace CinemaBooking.Api.BackgroundServices;

public class ExpiredBookingReleaser : BackgroundService
{
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<ExpiredBookingReleaser> _log;
    private readonly TimeSpan _interval;

    public ExpiredBookingReleaser(
        IServiceScopeFactory scopes,
        IConfiguration cfg,
        ILogger<ExpiredBookingReleaser> log)
    {
        _scopes = scopes;
        _log = log;

        var seconds = cfg.GetValue("Booking:ExpiryScanSeconds", 30);
        _interval = TimeSpan.FromSeconds(Math.Max(1, seconds));
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(_interval);

        // Chờ lượt quét hoàn tất trước khi nhận tick tiếp theo để không chạy chồng.
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                // Worker sống suốt ứng dụng, DbContext chỉ sống trong từng scope.
                using var scope = _scopes.CreateScope();
                var service = scope.ServiceProvider
                    .GetRequiredService<IBookingExpiryService>();

                var count = await service.ReleaseExpiredAsync(stoppingToken);
                if (count > 0)
                {
                    _log.LogInformation("Đã nhả {Count} đơn hết hạn", count);
                }
            }
            catch (OperationCanceledException)
                when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _log.LogError(ex, "Quét đơn hết hạn thất bại");
            }
        }
    }
}
