using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using CinemaBooking.Application.Movies;
using CinemaBooking.Application.PublicCatalog;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class MovieImageApiTests(ApiFactory factory)
{
    [Fact]
    public async Task CreateAndUpdate_RoundTripRelativeImagesThroughAdminAndPublicDto()
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var client = AdminTestData.CreateClient(factory);
        await AdminTestData.AuthenticateAsync(factory, client, "Admin");
        var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        jsonOptions.Converters.Add(new JsonStringEnumConverter());
        var request = MovieImageUrlTests.ValidRequest();
        request.GenreIds = [data.Genre.Id];
        request.PosterUrl = "/posters/hanh-trinh-sao-bac.svg";
        request.BannerUrl = "/posters/bi-mat-nha-ga.svg";
        request.TrailerUrl = "https://example.com/trailer.mp4";
        using var createdResponse = await client.PostAsJsonAsync("/api/admin/movies", request, jsonOptions);
        Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
        var created = await createdResponse.Content.ReadFromJsonAsync<MovieDto>(jsonOptions);
        Assert.NotNull(created);
        Assert.Equal(request.PosterUrl, created.PosterUrl);
        Assert.Equal(request.BannerUrl, created.BannerUrl);

        request.PosterUrl = "/posters/ngay-hoi-robot.svg";
        request.BannerUrl = "https://cdn.example.com/custom-banner.jpg";
        using var updatedResponse = await client.PutAsJsonAsync($"/api/admin/movies/{created.Id}", request, jsonOptions);
        Assert.Equal(HttpStatusCode.OK, updatedResponse.StatusCode);
        var admin = await client.GetFromJsonAsync<MovieDto>($"/api/admin/movies/{created.Id}", jsonOptions);
        using var publicClient = AdminTestData.CreateClient(factory);
        var published = await publicClient.GetFromJsonAsync<MovieDetailDto>($"/api/movies/{created.Slug}", jsonOptions);
        Assert.NotNull(admin);
        Assert.NotNull(published);
        Assert.Equal(request.PosterUrl, admin.PosterUrl);
        Assert.Equal(request.PosterUrl, published.PosterUrl);
        Assert.Equal(request.BannerUrl, published.BannerUrl);
        Assert.Equal(request.TrailerUrl, published.TrailerUrl);
    }

    [Theory]
    [InlineData("//evil.example/poster.svg")]
    [InlineData("/posters/%2e%2e/poster.svg")]
    public async Task UnsafeImage_IsRejectedAtHttpBoundary(string image)
    {
        using var client = AdminTestData.CreateClient(factory);
        await AdminTestData.AuthenticateAsync(factory, client, "Admin");
        var request = MovieImageUrlTests.ValidRequest();
        request.PosterUrl = image;
        request.BannerUrl = image;
        using var response = await client.PostAsJsonAsync("/api/admin/movies", request);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task RepeatedSeed_DoesNotOverwriteCustomImages()
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.Equal("CinemaBookingTest", db.Database.GetDbConnection().Database);
        await using var transaction = await db.Database.BeginTransactionAsync();
        var movie = await db.Movies.SingleAsync(m => m.Slug == "hanh-trinh-sao-bac");
        movie.PosterUrl = "https://cdn.example.com/custom-poster.jpg";
        movie.BannerUrl = "/posters/custom-banner.svg";
        await db.SaveChangesAsync();
        await DbSeeder.SeedAsync(db);
        await DbSeeder.SeedAsync(db);
        await db.Entry(movie).ReloadAsync();
        Assert.Equal("https://cdn.example.com/custom-poster.jpg", movie.PosterUrl);
        Assert.Equal("/posters/custom-banner.svg", movie.BannerUrl);
        await transaction.RollbackAsync();
    }
}
