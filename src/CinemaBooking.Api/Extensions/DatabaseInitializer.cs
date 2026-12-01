using CinemaBooking.Api.Auth;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.EntityFrameworkCore;

namespace CinemaBooking.Api.Extensions;

public static class DatabaseInitializer
{
    public static async Task InitializeDatabaseAsync(
        this WebApplication app)
    {
        // Tạo scope riêng để khởi tạo database
        using var scope = app.Services.CreateScope();

        var services = scope.ServiceProvider;

        // Lấy DbContext từ Dependency Injection
        var db = services.GetRequiredService<AppDbContext>();

        // Chỉ tự động migrate trong môi trường kiểm thử
        if (app.Environment.IsEnvironment("Testing"))
        {
            await db.Database.MigrateAsync();
        }

        // Tạo dữ liệu mẫu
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