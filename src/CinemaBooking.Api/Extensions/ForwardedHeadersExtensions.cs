using System.Net;
using Microsoft.AspNetCore.HttpOverrides;

namespace CinemaBooking.Api.Extensions;

public static class ForwardedHeadersExtensions
{
    public static IServiceCollection AddTrustedForwardedHeaders(
        this IServiceCollection services, IConfiguration configuration)
    {
        var proxies = configuration.GetSection("ForwardedHeaders:KnownProxies")
            .Get<string[]>() ?? [];
        var addresses = proxies.Select(value =>
        {
            if (!IPAddress.TryParse(value, out var address))
                throw new InvalidOperationException("ForwardedHeaders:KnownProxies phải chứa địa chỉ IP hợp lệ.");
            return address;
        }).ToArray();

        services.Configure<ForwardedHeadersOptions>(options =>
        {
            // Chỉ tin proxy đã cấu hình; danh sách rỗng nghĩa là không xử lý header.
            options.ForwardedHeaders = addresses.Length == 0
                ? ForwardedHeaders.None
                : ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            options.ForwardLimit = 1;
            options.KnownProxies.Clear();
            options.KnownIPNetworks.Clear();
            foreach (var address in addresses)
                options.KnownProxies.Add(address);
        });

        return services;
    }
}
