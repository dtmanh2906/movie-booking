using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class PublicAuthorizationRegressionTests(ApiFactory factory)
{
    [Theory]
    [InlineData("/api/movies")]
    [InlineData("/api/movies/{slug}")]
    [InlineData("/api/movies/{slug}/showtimes")]
    [InlineData("/api/genres")]
    [InlineData("/api/cinemas")]
    [InlineData("/api/showtimes/{id}/seats")]
    [InlineData("/api/payments/vnpay-ipn")]
    [InlineData("/api/payments/vnpay-return")]
    public async Task PublicEndpoint_WithoutToken_KeepsContract(string route)
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var client = AdminTestData.CreateClient(factory);
        var path = route.Replace("{slug}", data.Showtime.Movie.Slug).Replace("{id}", data.Showtime.Id.ToString());
        using var response = await client.GetAsync(path);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        if (route.EndsWith("vnpay-ipn"))
            Assert.Equal("97", body.GetProperty("RspCode").GetString());
        if (route.EndsWith("vnpay-return"))
        {
            Assert.False(body.GetProperty("verified").GetBoolean());
            Assert.False(body.GetProperty("success").GetBoolean());
        }
    }

    [Fact]
    public async Task Booking_ConcurrentHttpRequestsForSameSeat_ExactlyOne201AndOthers409()
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var client = AdminTestData.CreateClient(factory);
        await AdminTestData.AuthenticateAsync(factory, client, "Customer");
        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => client.PostAsJsonAsync("/api/bookings", new
        {
            showtimeId = data.Showtime.Id, seatIds = new[] { data.Seat.Id }
        })));
        try
        {
            Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Created);
            Assert.Equal(4, responses.Count(r => r.StatusCode == HttpStatusCode.Conflict));
            using var scope = factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            Assert.Equal(1, await db.Bookings.CountAsync(b => b.ShowtimeId == data.Showtime.Id));
            Assert.Equal(1, await db.BookingDetails.CountAsync(d => d.ShowtimeId == data.Showtime.Id && d.IsActive));
        }
        finally
        {
            foreach (var response in responses) response.Dispose();
        }
    }
}
