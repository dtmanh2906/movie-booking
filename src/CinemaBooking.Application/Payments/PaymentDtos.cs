using System.Text.Json.Serialization;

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

public record PaymentIpnDto(
    [property: JsonPropertyName("RspCode")] string RspCode,
    [property: JsonPropertyName("Message")] string Message);

public record PaymentReturnDto(bool Verified, bool Success, int? BookingId, string Message);
