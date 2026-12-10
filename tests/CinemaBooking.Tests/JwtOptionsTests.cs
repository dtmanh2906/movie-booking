using CinemaBooking.Api.Auth;

namespace CinemaBooking.Tests;

public class JwtOptionsTests
{
    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("short")]
    [InlineData("1234567890123456789012345678901")]
    [InlineData("REPLACE_WITH_RANDOM_JWT_SECRET_AT_LEAST_32_CHARACTERS")]
    [InlineData(" replace_with_random_jwt_secret_at_least_32_characters ")]
    public void InvalidOrPlaceholderKey_IsRejectedWithoutLoggingItsValue(string key)
    {
        var options = new JwtOptions { Key = key };
        var error = Assert.Throws<InvalidOperationException>(() => options.ValidateSigningKey());
        Assert.Contains("Jwt:Key", error.Message);
        if (!string.IsNullOrWhiteSpace(key))
            Assert.DoesNotContain(key, error.Message);
    }

    [Theory]
    [InlineData("12345678901234567890123456789012")]
    [InlineData("éééééééééééééééé")]
    public void KeyAt32Utf8Bytes_IsAccepted(string key)
    {
        new JwtOptions { Key = key }.ValidateSigningKey();
    }
}
