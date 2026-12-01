using FluentValidation;

namespace CinemaBooking.Application.Bookings;

public class CreateBookingRequestValidator
    : AbstractValidator<CreateBookingRequest>
{
    public CreateBookingRequestValidator()
    {
        // Kiểm tra ID suất chiếu
        RuleFor(x => x.ShowtimeId)
            .GreaterThan(0)
            .WithMessage("Suất chiếu không hợp lệ.");

        // Kiểm tra danh sách ghế
        RuleFor(x => x.SeatIds)
            .Cascade(CascadeMode.Stop)
            .NotEmpty()
            .WithMessage("Vui lòng chọn ít nhất một ghế.")
            .Must(ids =>
                ids.Count <= BookingRules.MaxSeatsPerBooking)
            .WithMessage(
                $"Mỗi đơn tối đa " +
                $"{BookingRules.MaxSeatsPerBooking} ghế.");

        // Kiểm tra từng ID ghế
        RuleForEach(x => x.SeatIds)
            .GreaterThan(0)
            .WithMessage("ID ghế phải lớn hơn 0.");
    }
}