namespace CinemaBooking.Application.Bookings;

public static class BookingRules
{
    public const int MaxSeatsPerBooking = 8;

    public static readonly TimeSpan HoldDuration
        = TimeSpan.FromMinutes(10);
}