using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using System.Security.Cryptography;
using System.Text;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Constants;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

public class ApiFactory : WebApplicationFactory<Program>
{
    // Host phụ chỉ thay môi trường để kiểm tra giới hạn Scalar/OpenAPI; guard DB vẫn áp dụng.
    protected virtual string HostEnvironment => "Testing";

    private readonly string _jwtKey =
        Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

    // Chỉ trả kết quả so khớp để assertion không làm lộ khóa khi thất bại.
    internal bool MatchesSigningKey(byte[] key)
        => CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(_jwtKey), key);

    protected override IHost CreateHost(IHostBuilder builder)
    {
        // Đọc cấu hình của project test
        var config = new ConfigurationBuilder()
            .AddUserSecrets<ApiFactory>(optional: true)
            .AddEnvironmentVariables()
            .Build();

        var connectionString =
            config["TEST_DB_CONNECTION"]
            ?? config.GetConnectionString("Test")
            ?? throw new InvalidOperationException(
                "Thiếu ConnectionStrings:Test.");

        // Kiểm tra database trước khi khởi động API
        var sql = new SqlConnectionStringBuilder(connectionString);

        if (!string.Equals(
            sql.InitialCatalog,
            "CinemaBookingTest",
            StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                "Database test không hợp lệ.");
        }

        // Chỉ sử dụng SQL Server local
        string[] localServers =
        [
            "localhost,1433",
            "127.0.0.1,1433",
            "tcp:127.0.0.1,1433"
        ];

        if (!localServers.Contains(
            sql.DataSource,
            StringComparer.OrdinalIgnoreCase)
            || !string.IsNullOrEmpty(sql.FailoverPartner)
            || !string.IsNullOrEmpty(sql.AttachDBFilename))
        {
            throw new InvalidOperationException(
                "Test chỉ được kết nối SQL Server local.");
        }

        // Chỉ chuẩn hóa sau khi kiểm tra đích, tránh localhost chọn IPv6.
        sql.DataSource = "tcp:127.0.0.1,1433";

        builder.UseEnvironment(HostEnvironment);

        // Truyền cấu hình trước khi Program.cs đọc chúng
        builder.ConfigureHostConfiguration(configuration =>
        {
            configuration.AddInMemoryCollection(
                new Dictionary<string, string?>
                {
                    ["ConnectionStrings:DefaultConnection"]
                                = sql.ConnectionString,

                    ["Jwt:Key"]
                        = _jwtKey,

                    ["Jwt:Issuer"] = "CinemaBookingTest",

                    ["Jwt:Audience"] = "CinemaBookingTest",

                    // Tránh worker tự quét trong khi các test đang sắp xếp dữ liệu.
                    ["Booking:ExpiryScanSeconds"] = "3600",

                    ["Payment:Provider"] = "VnPay",
                    ["Payment:VnPay:TmnCode"] = "TESTCODE",
                    ["Payment:VnPay:HashSecret"] = "unit-test-only-vnpay-signing-key",
                    ["Payment:VnPay:PayUrl"] = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html",
                    ["Payment:VnPay:ReturnUrl"] = "http://localhost:5173/payment/result",

                    ["Seed:AdminPassword"] = "Test@" + Guid.NewGuid().ToString("N") + "aA1!"
                });
        });

        return base.CreateHost(builder);
    }

    public async Task<(int ShowtimeId, List<int> SeatIds)>
    CreateShowtimeAsync()
    {
        using var scope = Services.CreateScope();

        var db = scope.ServiceProvider
            .GetRequiredService<AppDbContext>();

        // Chỉ dùng suất chiếu cũ làm mẫu; luôn tạo bản ghi mới cho từng test.
        var template = await db.Showtimes
            .AsNoTracking()
            .Where(s => s.Movie.IsShowing && s.Room.IsActive && s.Room.Cinema.IsActive)
            .OrderBy(s => s.Id)
            .FirstAsync();

        // Lấy 3 ghế đang hoạt động trong cùng phòng
        var seatIds = await db.Seats
            .AsNoTracking()
            .Where(s =>
                s.RoomId == template.RoomId &&
                s.IsActive)
            .OrderBy(s => s.Id)
            .Select(s => s.Id)
            .Take(3)
            .ToListAsync();

        if (seatIds.Count < 3)
        {
            throw new InvalidOperationException(
                "Không đủ ghế để thực hiện kiểm thử.");
        }

        // Tránh tạo suất chiếu trùng thời gian trong cùng phòng
        var latestEnd = await db.Showtimes
            .Where(s => s.RoomId == template.RoomId)
            .MaxAsync(s => s.EndTime);

        var startTime = DateTime.UtcNow.AddDays(2);

        if (startTime <= latestEnd)
        {
            startTime = DateTime.SpecifyKind(
                latestEnd, DateTimeKind.Utc).AddHours(1);
        }

        // Tạo suất chiếu riêng cho bài test
        var showtime = new Showtime
        {
            MovieId = template.MovieId,
            RoomId = template.RoomId,
            StartTime = startTime,
            EndTime = startTime.Add(
                template.EndTime - template.StartTime),
            TicketPrice = template.TicketPrice,
            IsCancelled = false
        };

        db.Showtimes.Add(showtime);

        await db.SaveChangesAsync();

        return (showtime.Id, seatIds);
    }

    public async Task<List<int>> CreateUsersAsync(int count)
    {
        if (count <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(count));
        }

        using var scope = Services.CreateScope();
        var userManager = scope.ServiceProvider
            .GetRequiredService<UserManager<User>>();
        var userIds = new List<int>();

        for (var i = 0; i < count; i++)
        {
            var email = $"booking-test-{Guid.NewGuid():N}@cinema.local";
            var user = new User
            {
                UserName = email,
                Email = email,
                FullName = $"Khách kiểm thử {i + 1}",
                IsActive = true,
                CreatedAt = DateTime.UtcNow
            };

            // Gọi service trực tiếp nên không cần mật khẩu hoặc đăng nhập JWT.
            var createResult = await userManager.CreateAsync(user);
            if (!createResult.Succeeded)
            {
                throw new InvalidOperationException(
                    "Không tạo được Customer kiểm thử: " +
                    string.Join("; ", createResult.Errors.Select(e => e.Description)));
            }

            var roleResult = await userManager.AddToRoleAsync(user, Roles.Customer);
            if (!roleResult.Succeeded)
            {
                throw new InvalidOperationException(
                    "Không gán được vai trò Customer kiểm thử: " +
                    string.Join("; ", roleResult.Errors.Select(e => e.Description)));
            }

            userIds.Add(user.Id);
        }

        return userIds;
    }
}
