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

// Dữ liệu tóm tắt cho trang "Đơn của tôi"
public record BookingSummaryDto(
    int Id,
    string BookingCode,
    string MovieTitle,
    string CinemaName,
    DateTime StartTime,
    BookingStatus Status,
    decimal TotalAmount,
    int SeatCount,
    DateTime BookingTime
);

// Dữ liệu chi tiết của một đơn hàng
public record BookingDetailDto(
    int Id,
    string BookingCode,
    int ShowtimeId,
    BookingStatus Status,
    DateTime ExpiresAt,
    DateTime ServerTime,
    string MovieTitle,
    string CinemaName,
    string RoomName,
    DateTime StartTime,
    decimal TotalAmount,
    IReadOnlyList<BookedSeatDto> Seats
);
