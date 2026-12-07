namespace CinemaBooking.Application.Payments;

public record PaymentRequest(
    string TxnRef,
    decimal AmountVnd,
    string BookingCode,
    string ClientIp,
    DateTime CreatedUtc,
    DateTime ExpireUtc);

public record GatewayCallback(
    string TxnRef,
    decimal AmountVnd,
    string ResponseCode,
    string? TransactionStatus,
    string? TransactionNo,
    string Raw)
{
    public bool IsSuccess => ResponseCode == "00" && TransactionStatus == "00";
}

public record PaymentLinkDto(string PaymentUrl, string TxnRef, DateTime ExpiresAt);
