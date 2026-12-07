using CinemaBooking.Infrastructure.Payments;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace CinemaBooking.Tests;

public class VnPayOptionsTests
{
    [Theory]
    [InlineData("TmnCode", "")]
    [InlineData("TmnCode", "YOURCODE")]
    [InlineData("TmnCode", "DEMOV210")]
    [InlineData("TmnCode", "<TMNCODE>")]
    [InlineData("HashSecret", "")]
    [InlineData("HashSecret", "change_me")]
    [InlineData("HashSecret", "your_hash_secret")]
    [InlineData("HashSecret", "REPLACE_ME")]
    [InlineData("PayUrl", "relative")]
    [InlineData("PayUrl", "ftp://example.com/pay")]
    [InlineData("PayUrl", "https://example.com/pay?extra=1")]
    [InlineData("ReturnUrl", "invalid")]
    [InlineData("ReturnUrl", "javascript:alert(1)")]
    public async Task InvalidOptions_FailOnStart_WithKeyName(string key, string value)
    {
        var config = Configuration();
        config[$"Payment:VnPay:{key}"] = value;
        using var host = CreateHost(config);
        var error = await Assert.ThrowsAsync<OptionsValidationException>(() => host.StartAsync());
        Assert.Contains("Payment:VnPay:" + key, error.Message);
    }

    [Theory]
    [InlineData("Fake")]
    [InlineData("Unknown")]
    [InlineData("")]
    public async Task UnsupportedProvider_FailsWithoutFallback(string provider)
    {
        var config = Configuration();
        config["Payment:Provider"] = provider;
        using var host = CreateHost(config);
        var error = await Assert.ThrowsAsync<OptionsValidationException>(() => host.StartAsync());
        Assert.Contains("Payment:Provider", error.Message);
    }

    [Fact]
    public async Task DefaultProvider_IsVnPay_AndErrorsDoNotExposeSecret()
    {
        var config = Configuration();
        using (var host = CreateHost(config))
        {
            await host.StartAsync();
            await host.StopAsync();
        }
        var secret = "placeholder-private-value-must-not-appear";
        config["Payment:VnPay:HashSecret"] = secret;
        using var invalid = CreateHost(config);
        var error = await Assert.ThrowsAsync<OptionsValidationException>(() => invalid.StartAsync());
        Assert.DoesNotContain(secret, error.Message);
    }

    private static IConfigurationRoot Configuration() => new ConfigurationBuilder().AddInMemoryCollection(
        new Dictionary<string, string?>
        {
            ["Payment:VnPay:TmnCode"] = "TESTCODE",
            ["Payment:VnPay:HashSecret"] = "unit-test-only-vnpay-signing-key",
            ["Payment:VnPay:PayUrl"] = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html",
            ["Payment:VnPay:ReturnUrl"] = "http://localhost:5173/payment/result"
        }).Build();

    private static IHost CreateHost(IConfiguration configuration) => new HostBuilder()
        .ConfigureServices(services =>
        {
            services.AddSingleton(configuration);
            services.AddSingleton<IValidateOptions<VnPayOptions>, VnPayOptionsValidator>();
            services.AddOptions<VnPayOptions>()
                .Bind(configuration.GetSection(VnPayOptions.SectionName)).ValidateOnStart();
        }).Build();
}
