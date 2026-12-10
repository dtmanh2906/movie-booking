using System.Net;
using CinemaBooking.Api.Extensions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

public class ForwardedHeadersTests
{
    [Theory]
    [InlineData("172.30.19.10", "172.30.19.10", "203.0.113.7", "https")]
    [InlineData("172.30.19.10", "172.30.19.11", "172.30.19.11", "http")]
    [InlineData("172.30.19.10", "127.0.0.1", "127.0.0.1", "http")]
    [InlineData(null, "172.30.19.10", "172.30.19.10", "http")]
    [InlineData(null, "127.0.0.1", "127.0.0.1", "http")]
    public async Task Headers_OnlyApplyFromExplicitlyTrustedProxy(
        string? trustedProxy, string remoteIp, string expectedIp, string expectedScheme)
    {
        var settings = new Dictionary<string, string?>();
        if (trustedProxy is not null)
            settings["ForwardedHeaders:KnownProxies:0"] = trustedProxy;
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddTrustedForwardedHeaders(configuration);
        using var provider = services.BuildServiceProvider();
        var app = new ApplicationBuilder(provider);
        app.UseForwardedHeaders();
        app.Run(_ => Task.CompletedTask);
        var context = new DefaultHttpContext();
        context.Connection.RemoteIpAddress = IPAddress.Parse(remoteIp);
        context.Request.Scheme = "http";
        // Giới hạn một hop: không tin địa chỉ đầu chuỗi do client tự chèn.
        context.Request.Headers["X-Forwarded-For"] = "198.51.100.8, 203.0.113.7";
        context.Request.Headers["X-Forwarded-Proto"] = "http, https";

        await app.Build()(context);

        Assert.Equal(expectedIp, context.Connection.RemoteIpAddress?.ToString());
        Assert.Equal(expectedScheme, context.Request.Scheme);
    }

    [Fact]
    public void InvalidProxy_FailsWithoutEchoingConfigurationValue()
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["ForwardedHeaders:KnownProxies:0"] = "invalid-proxy-value" }).Build();
        var error = Assert.Throws<InvalidOperationException>(() =>
            new ServiceCollection().AddTrustedForwardedHeaders(configuration));
        Assert.DoesNotContain("invalid-proxy-value", error.Message);
    }
}
