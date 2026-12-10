using CinemaBooking.Domain.Entities;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace CinemaBooking.Api.Extensions;

public static class DatabaseInitializer
{
    public static async Task InitializeDatabaseAsync(
        this WebApplication app)
    {
        // Testing luôn migrate/seed như trước; Production chỉ chạy khi bật cờ rõ ràng.
        var isTesting = app.Environment.IsEnvironment("Testing");
        var autoMigrate = isTesting || app.Configuration.GetValue<bool>("Database:AutoMigrate");
        var seed = isTesting || app.Configuration.GetValue<bool>("Database:Seed");

        if (!autoMigrate && !seed)
            return;

        // Tạo scope riêng để khởi tạo database
        using var scope = app.Services.CreateScope();

        var services = scope.ServiceProvider;

        // Lấy DbContext từ Dependency Injection
        var db = services.GetRequiredService<AppDbContext>();

        if (autoMigrate)
        {
            await db.Database.MigrateAsync();
        }

        if (!seed)
            return;

        // Seeder kiểm tra khóa dữ liệu đã có để chạy lại không tạo bản ghi trùng.
        await DbSeeder.SeedAsync(db);

        // Khởi tạo Role và tài khoản Admin
        await IdentitySeeder.SeedAsync(
            services.GetRequiredService<
                RoleManager<IdentityRole<int>>>(),

            services.GetRequiredService<UserManager<User>>(),

            "admin@cinema.local",

            app.Configuration["Seed:AdminPassword"]
        );
    }
}
