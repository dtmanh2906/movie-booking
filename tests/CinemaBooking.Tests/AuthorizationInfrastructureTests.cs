using System.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class AuthorizationInfrastructureTests(ApiFactory factory, ITestOutputHelper output)
{
    [Fact]
    public async Task FallbackPolicy_ProtectsUnmarkedEndpointWithRealJwt()
    {
        using var probe = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddControllers().AddApplicationPart(typeof(FallbackProbeController).Assembly)));
        using var client = AdminTestData.CreateClient(probe);
        using var anonymous = await client.GetAsync("/qa-fallback");
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        await AdminTestData.AuthenticateAsync(probe, client, "Customer");
        using var authenticated = await client.GetAsync("/qa-fallback");
        Assert.Equal(HttpStatusCode.OK, authenticated.StatusCode);
    }

    [Theory]
    [InlineData("Development", true)]
    [InlineData("Testing", false)]
    [InlineData("Production", false)]
    public async Task InfrastructureRoutes_KeepEnvironmentLimitsAndExplicitAnonymousMetadata(string environment, bool exposed)
    {
        // Khởi tạo fixture trước: host Development dùng DB test đã migrate, không đọc cấu hình dev.
        _ = factory.Services;
        using var api = new EnvironmentApiFactory(environment);
        using var client = AdminTestData.CreateClient(api);
        var endpoints = api.Services.GetRequiredService<EndpointDataSource>().Endpoints.Cast<RouteEndpoint>().ToArray();
        var infrastructure = endpoints.Where(e => e.Metadata.GetMetadata<Microsoft.AspNetCore.Mvc.Controllers.ControllerActionDescriptor>() is null).ToArray();
        var health = Assert.Single(infrastructure, e => e.RoutePattern.RawText == "/health");
        Assert.NotNull(health.Metadata.GetMetadata<IAllowAnonymous>());
        using var healthResponse = await client.GetAsync("/health");
        Assert.Equal(HttpStatusCode.OK, healthResponse.StatusCode);
        Assert.Equal("Healthy", await healthResponse.Content.ReadAsStringAsync());
        // Request sai method đi qua fallback JWT; dùng token để kiểm tra chính xác HTTP 405.
        using var methodClient = AdminTestData.CreateClient(api);
        await AdminTestData.AuthenticateAsync(api, methodClient, "Customer");
        using var healthPost = await methodClient.PostAsync("/health", null);
        Assert.Equal(HttpStatusCode.MethodNotAllowed, healthPost.StatusCode);
        infrastructure = infrastructure.Where(e => e != health).ToArray();
        if (exposed)
        {
            Assert.NotEmpty(infrastructure);
            foreach (var endpoint in infrastructure)
            {
                var route = endpoint.RoutePattern.RawText?.TrimStart('/') ?? "";
                output.WriteLine($"{environment}: {string.Join(',', endpoint.Metadata.GetRequiredMetadata<HttpMethodMetadata>().HttpMethods)} {route}");
                // Chỉ hai nhóm hạ tầng được công khai có chủ đích, chỉ trong Development.
                Assert.True(route.StartsWith("openapi/", StringComparison.Ordinal)
                    || route.StartsWith("scalar", StringComparison.Ordinal), $"Ngoại lệ hạ tầng chưa duyệt: {route}");
                Assert.NotNull(endpoint.Metadata.GetMetadata<IAllowAnonymous>());
            }
            using var openapi = await client.GetAsync("/openapi/v1.json");
            using var scalar = await client.GetAsync("/scalar/v1");
            Assert.Equal(HttpStatusCode.OK, openapi.StatusCode);
            Assert.Equal(HttpStatusCode.OK, scalar.StatusCode);
        }
        else
        {
            Assert.Empty(infrastructure);
            // JWT giúp phân biệt route không tồn tại (404) với fallback chặn request (401).
            await AdminTestData.AuthenticateAsync(api, client, "Customer");
            foreach (var route in new[] { "/openapi/v1.json", "/scalar/v1" })
            {
                using var response = await client.GetAsync(route);
                Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            }
        }
    }

    private sealed class EnvironmentApiFactory(string environment) : ApiFactory
    {
        protected override string HostEnvironment => environment;
    }
}

// Chỉ được nạp bởi host probe; cố ý thiếu metadata để kiểm tra fallback thật.
[ApiController]
[Route("qa-fallback")]
public class FallbackProbeController : ControllerBase
{
    [HttpGet]
    public IActionResult Get() => Ok();
}
