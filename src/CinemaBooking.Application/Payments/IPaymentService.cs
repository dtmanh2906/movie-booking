namespace CinemaBooking.Application.Payments;

public interface IPaymentService
{
    Task<PaymentLinkDto> CreateAsync(
        int bookingId, int userId, string clientIp, CancellationToken ct = default);

    Task<PaymentIpnDto> HandleIpnAsync(
        IReadOnlyDictionary<string, string> query, CancellationToken ct = default);

    Task<PaymentReturnDto> GetReturnAsync(
        IReadOnlyDictionary<string, string> query, CancellationToken ct = default);
}
