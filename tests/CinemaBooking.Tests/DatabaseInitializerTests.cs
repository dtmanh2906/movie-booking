using CinemaBooking.Api.Extensions;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

public class DatabaseInitializerTests
{
    [Theory]
    [InlineData("Production", null, null, false)]
    [InlineData("Production", "false", "false", false)]
    [InlineData("Production", "true", "false", true)]
    [InlineData("Production", "false", "true", true)]
    [InlineData("Development", "false", "true", true)]
    [InlineData("Development", "false", "false", false)]
    [InlineData("Testing", "false", "false", true)]
    public async Task DatabaseAccess_RequiresFlagsExceptExistingTestingBehavior(
        string environment, string? migrate, string? seed, bool shouldAccessDatabase)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { EnvironmentName = environment });
        builder.Configuration.Sources.Clear();
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Database:AutoMigrate"] = migrate, ["Database:Seed"] = seed
        });
        // Dừng ngay lúc resolve DbContext: test quyết định startup không kết nối DB thật.
        builder.Services.AddScoped<AppDbContext>(_ => throw new DatabaseAccessProbeException());
        await using var app = builder.Build();

        if (shouldAccessDatabase)
            await Assert.ThrowsAsync<DatabaseAccessProbeException>(() => app.InitializeDatabaseAsync());
        else
            await app.InitializeDatabaseAsync();
    }

    private sealed class DatabaseAccessProbeException : Exception { }
}
