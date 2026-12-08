using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.OpenApi;

namespace CinemaBooking.Api.Auth;

public sealed class BearerSecurityTransformer(IAuthorizationPolicyProvider policies) :
    IOpenApiDocumentTransformer, IOpenApiOperationTransformer
{
    public Task TransformAsync(
        OpenApiDocument document,
        OpenApiDocumentTransformerContext context,
        CancellationToken cancellationToken)
    {
        document.Components ??= new OpenApiComponents();
        document.Components.SecuritySchemes ??= new Dictionary<string, IOpenApiSecurityScheme>();
        document.Components.SecuritySchemes[JwtBearerDefaults.AuthenticationScheme] =
            new OpenApiSecurityScheme
            {
                Type = SecuritySchemeType.Http,
                Scheme = "bearer",
                BearerFormat = "JWT"
            };

        return Task.CompletedTask;
    }

    public async Task TransformAsync(
        OpenApiOperation operation,
        OpenApiOperationTransformerContext context,
        CancellationToken cancellationToken)
    {
        var metadata = context.Description.ActionDescriptor.EndpointMetadata;

        // AllowAnonymous được ưu tiên, kể cả khi controller có Authorize.
        if (metadata.OfType<IAllowAnonymous>().Any())
        {
            return;
        }

        // Tài liệu cũng phải mô tả endpoint được bảo vệ bởi FallbackPolicy.
        if (!metadata.OfType<IAuthorizeData>().Any()
            && await policies.GetFallbackPolicyAsync() is null)
            return;

        // Chỉ mô tả JWT cho operation cần đăng nhập, không đặt security toàn tài liệu.
        operation.Security ??= [];
        operation.Security.Add(new OpenApiSecurityRequirement
        {
            [new OpenApiSecuritySchemeReference(
                JwtBearerDefaults.AuthenticationScheme, context.Document)] = []
        });

    }
}
