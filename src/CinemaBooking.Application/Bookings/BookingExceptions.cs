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

// Đơn không tồn tại hoặc không thuộc người gọi: HTTP 404
public class BookingNotFoundException : Exception
{
    public BookingNotFoundException()
        : base("Không tìm thấy đơn hàng.")
    {
    }
}

// Trạng thái đơn không cho phép thực hiện thao tác: HTTP 409
public class BookingStateException : Exception
{
    public BookingStateException(string message)
        : base(message)
    {
    }
}
