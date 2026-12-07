using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;

namespace CinemaBooking.Infrastructure.Payments;

public class VnPayOptionsValidator(IConfiguration configuration) : IValidateOptions<VnPayOptions>
{
    public ValidateOptionsResult Validate(string? name, VnPayOptions options)
    {
        var errors = new List<string>();
        if (!string.Equals(configuration["Payment:Provider"] ?? "VnPay", "VnPay", StringComparison.Ordinal))
            errors.Add("Payment:Provider chưa được hỗ trợ; hiện chỉ hỗ trợ VnPay.");

        if (IsPlaceholder(options.TmnCode)
            || options.TmnCode.Length != 8 || !options.TmnCode.All(char.IsAsciiLetterOrDigit))
            errors.Add("Payment:VnPay:TmnCode phải là mã thật gồm 8 chữ hoặc số, không dùng placeholder.");

        if (IsPlaceholder(options.HashSecret))
            errors.Add("Thiếu Payment:VnPay:HashSecret hoặc đang dùng placeholder.");

        if (!IsHttpUrl(options.PayUrl) || options.PayUrl.Contains('?') || options.PayUrl.Contains('#'))
            errors.Add("Payment:VnPay:PayUrl phải là URL HTTP/HTTPS hợp lệ, không chứa query hoặc fragment.");

        if (!IsHttpUrl(options.ReturnUrl) || options.ReturnUrl.Length is < 10 or > 255
            || options.ReturnUrl.Contains('#'))
            errors.Add("Payment:VnPay:ReturnUrl phải là URL HTTP/HTTPS hợp lệ, dài 10–255 ký tự, không có fragment.");

        // Chỉ báo tên khóa; không đưa giá trị cấu hình bí mật vào lỗi hoặc log.
        return errors.Count == 0 ? ValidateOptionsResult.Success : ValidateOptionsResult.Fail(errors);
    }

    private static bool IsHttpUrl(string value)
        => Uri.TryCreate(value, UriKind.Absolute, out var uri)
            && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
            && !string.IsNullOrEmpty(uri.Host) && string.IsNullOrEmpty(uri.UserInfo);

    private static bool IsPlaceholder(string value)
    {
        if (string.IsNullOrWhiteSpace(value)) return true;
        var normalized = value.Trim().Replace("_", "").Replace("-", "").Replace(" ", "").ToLowerInvariant();
        return value != value.Trim() || value.Contains('<') || value.Contains('>')
            || normalized.Contains("placeholder") || normalized.Contains("changeme")
            || normalized.Contains("replace") || normalized.StartsWith("your")
            || normalized is "tmncode" or "hashsecret" or "secret" or "demo" or "test"
            || normalized.All(c => c == 'x') || normalized == "demov210";
    }
}
