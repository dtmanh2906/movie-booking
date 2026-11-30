using CinemaBooking.Domain.Enums;

namespace CinemaBooking.Application.Seats;

public enum SeatAvailability
{
    Available,
    Held,
    Sold
}

public record SeatMapItemDto(
    int Id,
    string Row,
    int Number,
    SeatType Type,
    decimal Price,
    SeatAvailability Status
);

public record SeatMapDto(
    int ShowtimeId,
    string MovieTitle,
    DateTime StartTime,
    IReadOnlyList<SeatMapItemDto> Seats
);