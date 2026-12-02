namespace CinemaBooking.Application.Bookings;

public interface IBookingExpiryService
{
    Task<int> ReleaseExpiredAsync(CancellationToken ct = default);
}
