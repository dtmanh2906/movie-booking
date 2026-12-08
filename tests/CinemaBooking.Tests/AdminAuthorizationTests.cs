using System.Net.Http.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Infrastructure;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class AdminAuthorizationTests(ApiFactory factory, ITestOutputHelper output)
{
    [Theory]
    [MemberData(nameof(AdminEndpointCases.AuthorizationCases), MemberType = typeof(AdminEndpointCases))]
    public async Task AdminEndpoint_EnforcesRoleAndSuccessContract(string method, string route, int successCode, string role)
    {
        using var client = AdminTestData.CreateClient(factory);
        if (role != "Anonymous") await AdminTestData.AuthenticateAsync(factory, client, role);
        var data = role == "Admin" ? await AdminTestData.CreateAsync(factory) : null;
        var path = data?.Path(route, method) ?? "/" + route.Replace("{id:int}", "1")
            .Replace("{roomId:int}", "1").Replace("{seatId:int}", "1");
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (method is "POST" or "PUT") request.Content = JsonContent.Create(data?.Body(route, method) ?? new { });
        using var response = await client.SendAsync(request);
        var expected = role switch { "Anonymous" => 401, "Customer" => 403, _ => successCode };
        Assert.Equal(expected, (int)response.StatusCode);
        if (expected == 401) Assert.Contains(response.Headers.WwwAuthenticate, h => h.Scheme == "Bearer");
        if (expected == 201) Assert.NotNull(response.Headers.Location);
        if (expected == 204) Assert.Empty(await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task EndpointMetadata_IsExplicitAndEveryAdminEndpointHasHttpCoverage()
    {
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.Cast<RouteEndpoint>().ToArray();
        Assert.NotEmpty(endpoints);
        var expected = AdminEndpointCases.Endpoints().Select(row => $"{row[0]} {row[1]}").Order().ToArray();
        var actual = new List<string>();
        var policies = factory.Services.GetRequiredService<IAuthorizationPolicyProvider>();
        foreach (var endpoint in endpoints)
        {
            var route = endpoint.RoutePattern.RawText?.TrimStart('/') ?? "";
            var authorization = endpoint.Metadata.GetOrderedMetadata<IAuthorizeData>();
            var anonymous = endpoint.Metadata.GetMetadata<IAllowAnonymous>() is not null;
            output.WriteLine($"{string.Join(',', endpoint.Metadata.GetRequiredMetadata<HttpMethodMetadata>().HttpMethods)} {route}: "
                + (anonymous ? "AllowAnonymous" : "Authorize " + string.Join(';', authorization.Select(a => a.Roles ?? "authenticated"))));
            // Host Testing không map Scalar/OpenAPI; không miễn trừ controller hoặc route chưa biết.
            Assert.True(anonymous || authorization.Count > 0, $"Thiếu metadata phân quyền: {route}");
            var action = endpoint.Metadata.GetMetadata<ControllerActionDescriptor>();
            var adminController = action?.ControllerName.StartsWith("Admin", StringComparison.Ordinal) == true;
            var adminEndpoint = adminController || route.StartsWith("api/admin/", StringComparison.Ordinal)
                || route == "api/auth/admin-check"
                || authorization.Any(a => a.Roles?.Split(',').Contains("Admin") == true);
            if (!adminEndpoint) continue;

            Assert.False(anonymous, $"AllowAnonymous bỏ qua quyền Admin: {route}");
            if (adminController)
            {
                var attributes = action!.ControllerTypeInfo.GetCustomAttributes(typeof(AuthorizeAttribute), true)
                    .Cast<AuthorizeAttribute>();
                Assert.Contains(attributes, a => a.Roles == "Admin");
            }
            var policy = await AuthorizationPolicy.CombineAsync(policies, authorization);
            Assert.NotNull(policy);
            // Requirement chỉ nhận Admin, không chấp nhận Roles="Admin,Customer".
            Assert.Contains(policy.Requirements.OfType<RolesAuthorizationRequirement>(),
                r => r.AllowedRoles.SequenceEqual(new[] { "Admin" }));
            foreach (var method in endpoint.Metadata.GetRequiredMetadata<HttpMethodMetadata>().HttpMethods)
                actual.Add($"{method} {route}");
        }
        Assert.Equal(expected, actual.Order().ToArray());
    }
}
