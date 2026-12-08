using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class OpenApiSecurityTests(ApiFactory factory)
{
    [Fact]
    public async Task Document_DefinesHttpBearerJwtSchemeWithoutGlobalRequirement()
    {
        using var json = await GenerateDocumentAsync(factory);
        var root = json.RootElement;
        var scheme = root.GetProperty("components").GetProperty("securitySchemes").GetProperty("Bearer");

        Assert.Equal("http", scheme.GetProperty("type").GetString());
        Assert.Equal("bearer", scheme.GetProperty("scheme").GetString());
        Assert.Equal("JWT", scheme.GetProperty("bearerFormat").GetString());
        Assert.False(root.TryGetProperty("security", out var security) && security.GetArrayLength() > 0);
    }

    [Fact]
    public async Task Document_RequiresBearerForProtectedOperationsOnly()
    {
        using var json = await GenerateDocumentAsync(factory);
        var paths = json.RootElement.GetProperty("paths");

        (string Path, string Method)[] protectedOperations =
        [
            ("/api/bookings", "post"),
            ("/api/bookings/my", "get"),
            ("/api/bookings/{id}", "get"),
            ("/api/bookings/{id}/cancel", "post"),
            ("/api/bookings/{id}/pay", "post"),
            ("/api/auth/me", "get"),
            ("/api/auth/admin-check", "get")
        ];
        foreach (var (path, method) in protectedOperations)
        {
            AssertBearerRequirement(paths.GetProperty(path).GetProperty(method));
        }

        (string Path, string Method)[] publicOperations =
        [
            ("/api/auth/register", "post"),
            ("/api/auth/login", "post"),
            ("/api/movies", "get"),
            ("/api/movies/{slug}", "get"),
            ("/api/movies/{slug}/showtimes", "get"),
            ("/api/genres", "get"),
            ("/api/cinemas", "get"),
            ("/api/showtimes/{showtimeId}/seats", "get"),
            ("/api/payments/vnpay-ipn", "get"),
            ("/api/payments/vnpay-return", "get")
        ];
        foreach (var (path, method) in publicOperations)
        {
            AssertNoSecurityRequirement(paths.GetProperty(path).GetProperty(method));
        }
    }

    [Fact]
    public async Task Document_AllowAnonymousOverridesControllerAuthorize()
    {
        // Controller mẫu chỉ được nạp trong host test này, không thêm endpoint vào API thật.
        using var anonymousFactory = factory.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services => services.AddControllers()
                .AddApplicationPart(typeof(OpenApiAuthorizationProbeController).Assembly)));
        using var client = anonymousFactory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"),
            AllowAutoRedirect = false
        });

        using var json = await GenerateDocumentAsync(anonymousFactory);
        var paths = json.RootElement.GetProperty("paths");
        AssertBearerRequirement(paths.GetProperty("/qa-openapi/protected").GetProperty("get"));
        AssertNoSecurityRequirement(paths.GetProperty("/qa-openapi/anonymous").GetProperty("get"));
        AssertBearerRequirement(paths.GetProperty("/qa-fallback").GetProperty("get"));

        using var protectedResponse = await client.GetAsync("/qa-openapi/protected");
        using var anonymousResponse = await client.GetAsync("/qa-openapi/anonymous");
        Assert.Equal(HttpStatusCode.Unauthorized, protectedResponse.StatusCode);
        Assert.Equal(HttpStatusCode.OK, anonymousResponse.StatusCode);
    }

    private static async Task<JsonDocument> GenerateDocumentAsync(WebApplicationFactory<Program> api)
    {
        // Dùng provider v1 thật để chạy đúng các transformer đăng ký trong Program.
        using var scope = api.Services.CreateScope();
        var provider = scope.ServiceProvider.GetRequiredKeyedService<IOpenApiDocumentProvider>("v1");
        var document = await provider.GetOpenApiDocumentAsync(CancellationToken.None);
        using var text = new StringWriter();
        document.SerializeAsV31(new OpenApiJsonWriter(text));
        return JsonDocument.Parse(text.ToString());
    }

    private static void AssertBearerRequirement(JsonElement operation)
    {
        var requirement = Assert.Single(operation.GetProperty("security").EnumerateArray());
        var scheme = Assert.Single(requirement.EnumerateObject());
        Assert.Equal("Bearer", scheme.Name);
        Assert.Equal(0, scheme.Value.GetArrayLength());
    }

    private static void AssertNoSecurityRequirement(JsonElement operation)
        => Assert.False(operation.TryGetProperty("security", out var security)
            && security.GetArrayLength() > 0);
}

[ApiController]
[Authorize]
[Route("qa-openapi")]
public class OpenApiAuthorizationProbeController : ControllerBase
{
    [HttpGet("protected")]
    public IActionResult Protected() => Ok();

    [AllowAnonymous]
    [HttpGet("anonymous")]
    public IActionResult Anonymous() => Ok();
}
