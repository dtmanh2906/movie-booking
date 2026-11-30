namespace CinemaBooking.Application.Seats;

public interface ISeatMapService
{
    Task<SeatMapDto> GetAsync(
        int showtimeId,
        CancellationToken ct = default);
}