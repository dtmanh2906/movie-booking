using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Scalar.AspNetCore;
using Microsoft.Extensions.DependencyInjection;
using CinemaBooking.Domain.Entities;
using Microsoft.AspNetCore.Identity;
using CinemaBooking.Api.Auth;
using CinemaBooking.Application.Auth;
using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using System.Text.Json.Serialization;
using CinemaBooking.Api.Errors;
using CinemaBooking.Api.Filters;
using CinemaBooking.Application.Genres;
using CinemaBooking.Application.Movies;
using CinemaBooking.Infrastructure.Services;
using FluentValidation;
using CinemaBooking.Application.Cinemas;
using CinemaBooking.Application.Rooms;
using CinemaBooking.Application.Showtimes;
using CinemaBooking.Application.PublicCatalog;
using CinemaBooking.Application.Seats;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Api.Extensions;
using CinemaBooking.Api.BackgroundServices;
using Microsoft.Data.SqlClient;
using CinemaBooking.Application.Payments;
using CinemaBooking.Infrastructure.Payments;
using Microsoft.Extensions.Options;
using Microsoft.AspNetCore.Authorization;

var builder = WebApplication.CreateBuilder(args);

var connectionString = builder.Configuration
    .GetConnectionString("DefaultConnection")
    ?? throw new InvalidOperationException(
        "Connection string 'DefaultConnection' was not found.");

// Bảo vệ database khi chạy kiểm thử
if (builder.Environment.IsEnvironment("Testing"))
{
    var connectionBuilder =
        new SqlConnectionStringBuilder(connectionString);

    if (!string.Equals(
        connectionBuilder.InitialCatalog,
        "CinemaBookingTest",
        StringComparison.OrdinalIgnoreCase))
    {
        throw new InvalidOperationException(
            "Môi trường Testing chỉ được sử dụng CinemaBookingTest.");
    }

    // Chặn cả đích dự phòng để migration kiểm thử không chạm SQL Server khác.
    string[] localServers =
    [
        "localhost,1433",
        "127.0.0.1,1433",
        "tcp:127.0.0.1,1433"
    ];

    if (!localServers.Contains(
        connectionBuilder.DataSource,
        StringComparer.OrdinalIgnoreCase)
        || !string.IsNullOrEmpty(connectionBuilder.FailoverPartner)
        || !string.IsNullOrEmpty(connectionBuilder.AttachDBFilename))
    {
        throw new InvalidOperationException(
            "Môi trường Testing chỉ được kết nối SQL Server local.");
    }
}

builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseSqlServer(connectionString));

// Đăng ký ASP.NET Core Identity cho Web API
builder.Services.AddIdentityCore<User>(options =>
    {
        // Mỗi email chỉ được sử dụng cho một tài khoản
        options.User.RequireUniqueEmail = true;

        // Mật khẩu tối thiểu 8 ký tự
        options.Password.RequiredLength = 8;

        // Giữ các quy tắc mật khẩu mặc định khác của Identity
    })
    .AddRoles<IdentityRole<int>>()
    .AddEntityFrameworkStores<AppDbContext>();

// Add services to the container.

builder.Services.AddControllers(options =>
{
    // Kiểm tra dữ liệu trước khi chạy Controller
    options.Filters.Add<FluentValidationFilter>();
})
.AddJsonOptions(options =>
{
    // Chuyển enum AgeRating thành chuỗi như T13, T16
    options.JsonSerializerOptions.Converters.Add(
        new JsonStringEnumConverter());
});

// Learn more about configuring OpenAPI at https://aka.ms/aspnet/openapi
builder.Services.AddOpenApi(options =>
{
    options.AddDocumentTransformer<BearerSecurityTransformer>();
    options.AddOperationTransformer<BearerSecurityTransformer>();
});

// Đọc cấu hình JWT từ appsettings và User Secrets
builder.Services.Configure<JwtOptions>(
    builder.Configuration.GetSection(JwtOptions.SectionName));

// Đăng ký service xử lý đăng ký, đăng nhập
builder.Services.AddScoped<IAuthService, AuthService>();

// Đăng ký service tạo JWT
builder.Services.AddSingleton<IJwtTokenService, JwtTokenService>();

// Đăng ký các Validator trong Application
builder.Services.AddValidatorsFromAssemblyContaining<
    UpsertMovieRequestValidator>();

// Đăng ký bộ xử lý lỗi toàn cục
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<GlobalExceptionHandler>();
builder.Services.AddHealthChecks();
builder.Services.AddTrustedForwardedHeaders(builder.Configuration);

// Đăng ký Service quản lý thể loại và phim
builder.Services.AddScoped<IGenreService, GenreService>();
builder.Services.AddScoped<IMovieService, MovieService>();
builder.Services.AddScoped<ICinemaService, CinemaService>();
builder.Services.AddScoped<IRoomService, RoomService>();
builder.Services.AddScoped<IShowtimeService, ShowtimeService>();
builder.Services.AddScoped<IPublicCatalogService, PublicCatalogService>();
builder.Services.AddScoped<ISeatMapService, SeatMapService>();
builder.Services.AddScoped<IBookingService, BookingService>();
builder.Services.AddScoped<IPaymentService, PaymentService>();
builder.Services.AddSingleton<IPaymentGateway, VnPayGateway>();
builder.Services.AddSingleton<IValidateOptions<VnPayOptions>, VnPayOptionsValidator>();
builder.Services.AddOptions<VnPayOptions>()
    .Bind(builder.Configuration.GetSection(VnPayOptions.SectionName))
    .ValidateOnStart();
builder.Services.AddScoped<IBookingExpiryService, BookingExpiryService>();
builder.Services.AddHostedService<ExpiredBookingReleaser>();
builder.Services.AddSingleton(TimeProvider.System);

// Lấy cấu hình JWT
var jwt = builder.Configuration
    .GetSection(JwtOptions.SectionName)
    .Get<JwtOptions>() ?? new JwtOptions();

// Kiểm tra khóa bí mật trước khi ứng dụng chạy
jwt.ValidateSigningKey();

// Cấu hình JWT Authentication
builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        // Giữ nguyên tên claim: sub, role, name
        options.MapInboundClaims = false;

        options.TokenValidationParameters =
            new TokenValidationParameters
            {
                ValidateIssuer = true,
                ValidIssuer = jwt.Issuer,

                ValidateAudience = true,
                ValidAudience = jwt.Audience,

                ValidateIssuerSigningKey = true,
                IssuerSigningKey = new SymmetricSecurityKey(
                    Encoding.UTF8.GetBytes(jwt.Key)),

                ValidateLifetime = true,

                ClockSkew = TimeSpan.FromMinutes(1),

                NameClaimType = "name",
                RoleClaimType = "role"
            };
    });

// Mặc định yêu cầu JWT; endpoint công khai phải chủ đích khai báo AllowAnonymous.
builder.Services.AddAuthorization(options =>
{
    options.FallbackPolicy = new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()
        .Build();
});
// CORS cho ứng dụng React
const string CorsPolicy = "Frontend";

// Lấy danh sách Origin được phép từ appsettings.json
var allowedOrigins = builder.Configuration
    .GetSection("Cors:AllowedOrigins")
    .Get<string[]>() ?? Array.Empty<string>();

builder.Services.AddCors(options =>
{
    options.AddPolicy(CorsPolicy, policy =>
    {
        policy
            .WithOrigins(allowedOrigins)
            .AllowAnyHeader()
            .AllowAnyMethod();
    });
});

var app = builder.Build();

// Kiểm tra payment trước initializer để cấu hình thiếu không gây seed/migrate DB.
_ = app.Services.GetRequiredService<IOptions<VnPayOptions>>().Value;

// Xử lý exception toàn cục
app.UseExceptionHandler();
app.UseForwardedHeaders();

// Cấu hình tài liệu API
if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
    app.MapScalarApiReference().AllowAnonymous();
}

if (!app.Environment.IsDevelopment() && !app.Environment.IsEnvironment("Testing"))
{
    app.UseHttpsRedirection();
}

app.UseCors(CorsPolicy);

app.UseAuthentication();

app.UseAuthorization();

app.MapControllers();
app.MapHealthChecks("/health")
    .WithMetadata(new HttpMethodMetadata([HttpMethods.Get]))
    .AllowAnonymous();

await app.InitializeDatabaseAsync();

app.Run();

// Cho phép project test truy cập Program
public partial class Program { }
