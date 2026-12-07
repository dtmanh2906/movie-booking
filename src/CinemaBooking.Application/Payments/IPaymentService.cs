namespace CinemaBooking.Application.Payments;

public interface IPaymentService
{
    Task<PaymentLinkDto> CreateAsync(
        int bookingId, int userId, string clientIp, CancellationToken ct = default);
}
