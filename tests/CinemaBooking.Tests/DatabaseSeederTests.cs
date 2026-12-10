using CinemaBooking.Domain.Entities;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class DatabaseSeederTests(ApiFactory factory)
{
    [Fact]
    public async Task RepeatedSeed_KeepsRowCountsAndExistingAdminPassword()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal("CinemaBookingTest", db.Database.GetDbConnection().Database);
        await using var transaction = await db.Database.BeginTransactionAsync();
        var userManager = scope.ServiceProvider.GetRequiredService<UserManager<User>>();
        var roleManager = scope.ServiceProvider.GetRequiredService<RoleManager<IdentityRole<int>>>();
        var admin = await userManager.FindByEmailAsync("admin@cinema.local");
        Assert.NotNull(admin);
        var passwordHash = admin.PasswordHash;
        var before = await CountsAsync(db);

        for (var i = 0; i < 2; i++)
        {
            await DbSeeder.SeedAsync(db);
            await IdentitySeeder.SeedAsync(roleManager, userManager, "admin@cinema.local", "Unused@" + Guid.NewGuid().ToString("N"));
        }

        Assert.Equal(before, await CountsAsync(db));
        Assert.True(passwordHash == (await userManager.FindByEmailAsync("admin@cinema.local"))?.PasswordHash);
        await transaction.RollbackAsync();
    }

    private static async Task<int[]> CountsAsync(AppDbContext db) =>
    [
        await db.Genres.CountAsync(), await db.Cinemas.CountAsync(),
        await db.Rooms.CountAsync(), await db.Seats.CountAsync(),
        await db.Movies.CountAsync(), await db.Showtimes.CountAsync(),
        await db.Movies.SelectMany(m => m.Genres).CountAsync(),
        await db.Users.CountAsync(), await db.Roles.CountAsync(), await db.UserRoles.CountAsync()
    ];
}
