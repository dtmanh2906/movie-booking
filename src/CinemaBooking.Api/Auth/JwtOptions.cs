using System.Text;

namespace CinemaBooking.Api.Auth;

public class JwtOptions
{
    public const string SectionName = "Jwt";

    public string Issuer { get; set; } = string.Empty;

    public string Audience { get; set; } = string.Empty;

    public string Key { get; set; } = string.Empty;

    public int ExpiresMinutes { get; set; } = 60;

    public void ValidateSigningKey()
    {
        // Chặn cả placeholder cũ dù đủ độ dài HS256; lỗi không chứa giá trị khóa.
        if (string.IsNullOrWhiteSpace(Key)
            || Encoding.UTF8.GetByteCount(Key) < 32
            || string.Equals(Key.Trim(),
                "REPLACE_WITH_RANDOM_JWT_SECRET_AT_LEAST_32_CHARACTERS",
                StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                "Thiếu Jwt:Key, khóa JWT quá ngắn hoặc đang dùng placeholder.");
        }
    }
}
