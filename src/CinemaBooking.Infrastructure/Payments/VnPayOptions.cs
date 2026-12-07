namespace CinemaBooking.Infrastructure.Payments;

public class VnPayOptions
{
    public const string SectionName = "Payment:VnPay";

    public string TmnCode { get; set; } = string.Empty;
    public string HashSecret { get; set; } = string.Empty;
    public string PayUrl { get; set; } = string.Empty;
    public string ReturnUrl { get; set; } = string.Empty;
}
