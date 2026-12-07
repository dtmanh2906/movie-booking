namespace CinemaBooking.Application.Payments;

public interface IPaymentGateway
{
    string Name { get; }
    string CreatePaymentUrl(PaymentRequest request);

    // Query đã URL-decode một lần; bên gọi phải từ chối khóa lặp trước khi tạo dictionary.
    GatewayCallback? VerifyCallback(IReadOnlyDictionary<string, string> query);
}
