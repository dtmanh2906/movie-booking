using CinemaBooking.Domain.Enums;

namespace CinemaBooking.Application.Bookings;

public record CreateBookingRequest(
    int ShowtimeId,
    List<int> SeatIds
);

public record BookedSeatDto(
    int SeatId,
    string Row,
    int Number,
    decimal Price
);

public record BookingDto(
    int Id,
    string BookingCode,
    int ShowtimeId,
    BookingStatus Status,
    DateTime ExpiresAt,
    decimal TotalAmount,
    IReadOnlyList<BookedSeatDto> Seats
);