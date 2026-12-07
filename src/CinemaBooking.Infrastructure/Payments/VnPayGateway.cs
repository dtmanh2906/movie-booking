using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using CinemaBooking.Application.Payments;
using Microsoft.Extensions.Options;

namespace CinemaBooking.Infrastructure.Payments;

public class VnPayGateway(IOptions<VnPayOptions> options) : IPaymentGateway
{
    private readonly VnPayOptions _options = options.Value;
    public string Name => "VnPay";

    public string CreatePaymentUrl(PaymentRequest request)
    {
        // VNPay giới hạn số tiền đã nhân 100 trong 12 chữ số; DB lưu VND nguyên.
        if (request.AmountVnd < 5_000m || request.AmountVnd > 9_999_999_999m
            || decimal.Truncate(request.AmountVnd) != request.AmountVnd)
            throw new ArgumentException("Số tiền không hợp lệ cho VNPay.", nameof(request));
        if (!IsAlphaNumeric(request.TxnRef, 1, 64)
            || !IsAlphaNumeric(request.BookingCode, 1, 20)
            || !IPAddress.TryParse(request.ClientIp, out _)
            || request.CreatedUtc.Kind != DateTimeKind.Utc || request.ExpireUtc.Kind != DateTimeKind.Utc
            || request.ExpireUtc <= request.CreatedUtc)
            throw new ArgumentException("Dữ liệu tạo URL VNPay không hợp lệ.", nameof(request));

        var parameters = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["vnp_Version"] = "2.1.0",
            ["vnp_Command"] = "pay",
            ["vnp_TmnCode"] = _options.TmnCode,
            ["vnp_Amount"] = (request.AmountVnd * 100m).ToString("0", CultureInfo.InvariantCulture),
            ["vnp_CreateDate"] = FormatDate(request.CreatedUtc),
            ["vnp_ExpireDate"] = FormatDate(request.ExpireUtc),
            ["vnp_CurrCode"] = "VND",
            ["vnp_IpAddr"] = request.ClientIp,
            ["vnp_Locale"] = "vn",
            ["vnp_OrderInfo"] = $"Thanh toan don hang {request.BookingCode}",
            ["vnp_OrderType"] = "other",
            ["vnp_ReturnUrl"] = _options.ReturnUrl,
            ["vnp_TxnRef"] = request.TxnRef
        };

        // Ký và gửi đúng một chuỗi đã encode, không encode thêm lần nữa khi dựng URL.
        var signData = BuildSignData(parameters);
        return $"{_options.PayUrl}?{signData}&vnp_SecureHash={Convert.ToHexStringLower(Hmac(signData))}";
    }

    public GatewayCallback? VerifyCallback(IReadOnlyDictionary<string, string> query)
    {
        var values = query.ToDictionary(x => x.Key, x => x.Value, StringComparer.Ordinal);
        if (!values.TryGetValue("vnp_SecureHash", out var hex) || hex is null || hex.Length != 128)
            return null;

        byte[] signature;
        try { signature = Convert.FromHexString(hex); }
        catch (FormatException) { return null; }

        // Theo mẫu VNPay: chỉ ký khóa vnp_, bỏ hash/hash type và giá trị rỗng.
        var parameters = values.Where(x => x.Key.StartsWith("vnp_", StringComparison.Ordinal)
            && x.Key is not "vnp_SecureHash" and not "vnp_SecureHashType"
            && !string.IsNullOrEmpty(x.Value)).ToDictionary(x => x.Key, x => x.Value, StringComparer.Ordinal);
        var raw = BuildSignData(parameters);
        if (!CryptographicOperations.FixedTimeEquals(signature, Hmac(raw))) return null;

        string Get(string key) => parameters.GetValueOrDefault(key, string.Empty);
        var amountText = Get("vnp_Amount");
        if (Get("vnp_TmnCode") != _options.TmnCode
            || !IsAlphaNumeric(Get("vnp_TxnRef"), 1, 64)
            || !IsDigits(amountText, 1, 12)
            || !decimal.TryParse(amountText, NumberStyles.None, CultureInfo.InvariantCulture, out var amount)
            || amount <= 0 || amount % 100m != 0
            || !IsDigits(Get("vnp_ResponseCode"), 2, 2)
            || !IsDigits(Get("vnp_TransactionStatus"), 2, 2)
            || !IsDigits(Get("vnp_TransactionNo"), 1, 15)
            || !IsAlphaNumeric(Get("vnp_BankCode"), 3, 20)
            || Get("vnp_OrderInfo").Length is < 1 or > 255)
            return null;

        var payDate = Get("vnp_PayDate");
        if (payDate.Length > 0 && !DateTime.TryParseExact(payDate, "yyyyMMddHHmmss",
            CultureInfo.InvariantCulture, DateTimeStyles.None, out _)) return null;

        return new GatewayCallback(Get("vnp_TxnRef"), amount / 100m, Get("vnp_ResponseCode"),
            Get("vnp_TransactionStatus"), Get("vnp_TransactionNo"), raw);
    }

    private static string FormatDate(DateTime utc)
        => new DateTimeOffset(utc).ToOffset(TimeSpan.FromHours(7))
            .ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture);

    private static string BuildSignData(IEnumerable<KeyValuePair<string, string>> parameters)
        => string.Join("&", parameters.OrderBy(x => x.Key, StringComparer.Ordinal)
            .Select(x => $"{x.Key}={WebUtility.UrlEncode(x.Value)}"));

    private byte[] Hmac(string data)
        => HMACSHA512.HashData(Encoding.UTF8.GetBytes(_options.HashSecret), Encoding.UTF8.GetBytes(data));

    private static bool IsAlphaNumeric(string value, int min, int max)
        => value.Length >= min && value.Length <= max && value.All(char.IsAsciiLetterOrDigit);

    private static bool IsDigits(string value, int min, int max)
        => value.Length >= min && value.Length <= max && value.All(char.IsAsciiDigit);
}
