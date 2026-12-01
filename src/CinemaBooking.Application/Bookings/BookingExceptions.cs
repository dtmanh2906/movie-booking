namespace CinemaBooking.Application.Bookings;

// Vi phạm quy tắc nghiệp vụ: HTTP 400
public class BookingRuleException : Exception
{
    public BookingRuleException(string message)
        : base(message)
    {
    }
}

// Ghế đã bị giữ hoặc mua: HTTP 409
public class SeatsUnavailableException : Exception
{
    public IReadOnlyList<int> SeatIds { get; }

    public SeatsUnavailableException(
        IReadOnlyList<int> seatIds)
        : base("Một hoặc nhiều ghế không còn trống.")
    {
        SeatIds = seatIds;
    }
}