namespace CinemaBooking.Application.Bookings;

public interface IBookingService
{
    Task<BookingDto> CreateAsync(
        int userId,
        CreateBookingRequest request,
        CancellationToken ct = default);
}