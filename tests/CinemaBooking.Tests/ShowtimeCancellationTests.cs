using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class ShowtimeCancellationTests(ApiFactory factory)
{
    [Theory]
    [InlineData(null)]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Cancelled)]
    public async Task Cancel_WithoutActiveDetail_SucceedsAndBlocksNewBooking(BookingStatus? history)
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var admin = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, admin, "Admin");
        int? bookingId = history.HasValue ? await data.AddBookingAsync(factory, userId, history.Value, false) : null;
        using var response = await admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        using var repeated = await admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
        Assert.Equal(HttpStatusCode.NoContent, repeated.StatusCode);
        using var anonymous = AdminTestData.CreateClient(factory);
        using var list = await anonymous.GetAsync($"/api/movies/{data.Showtime.Movie.Slug}/showtimes");
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var json = await list.Content.ReadFromJsonAsync<JsonElement>();
        Assert.DoesNotContain(json.EnumerateArray(), s => s.GetProperty("id").GetInt32() == data.Showtime.Id);
        using var seats = await anonymous.GetAsync($"/api/showtimes/{data.Showtime.Id}/seats");
        Assert.Equal(HttpStatusCode.NotFound, seats.StatusCode);
        using var create = await admin.PostAsJsonAsync("/api/bookings", new
        {
            showtimeId = data.Showtime.Id, seatIds = new[] { data.Seat.Id }
        });
        Assert.Equal(HttpStatusCode.BadRequest, create.StatusCode);
        using var edit = await admin.PutAsJsonAsync($"/api/admin/showtimes/{data.Showtime.Id}", new { ticketPrice = 90000 });
        Assert.Equal(HttpStatusCode.Conflict, edit.StatusCode);
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.True(await db.Showtimes.AnyAsync(s => s.Id == data.Showtime.Id && s.IsCancelled));
        Assert.False(await db.BookingDetails.AnyAsync(d => d.ShowtimeId == data.Showtime.Id && d.IsActive));
        Assert.Equal(history.HasValue ? 1 : 0, await db.Bookings.CountAsync(b => b.ShowtimeId == data.Showtime.Id));
        if (bookingId.HasValue)
            Assert.Equal(history, (await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == bookingId)).Status);
    }

    [Fact]
    public async Task Cancel_ExpiredHoldStillActive_Returns409WithoutReleasingIt()
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var admin = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, admin, "Admin");
        var bookingId = await data.AddBookingAsync(factory, userId, BookingStatus.Pending, true);
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Bookings.Where(b => b.Id == bookingId).ExecuteUpdateAsync(s => s.SetProperty(b => b.ExpiresAt, DateTime.UtcNow.AddMinutes(-1)));
        using var response = await admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.True(await db.BookingDetails.AnyAsync(d => d.BookingId == bookingId && d.IsActive));
        Assert.Equal(BookingStatus.Pending, (await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == bookingId)).Status);
    }

    [Fact]
    public async Task Cancel_MissingId_Returns404()
    {
        using var admin = AdminTestData.CreateClient(factory);
        await AdminTestData.AuthenticateAsync(factory, admin, "Admin");
        using var response = await admin.DeleteAsync("/api/admin/showtimes/2147483647");
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Pay_CancelledShowtime_Returns409WithoutCreatingOrChangingPayment(bool existingPayment)
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var customer = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, customer, "Customer");
        var bookingId = await data.AddBookingAsync(factory, userId, BookingStatus.Pending, true);
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        if (existingPayment)
        {
            db.Payments.Add(new Payment
            {
                BookingId = bookingId, TxnRef = Guid.NewGuid().ToString("N"), Amount = 80000, PaymentMethod = "VnPay"
            });
            await db.SaveChangesAsync();
        }
        // Mô phỏng dữ liệu cũ/bất thường; service Admin hiện không cho tạo trạng thái này.
        await db.Showtimes.Where(s => s.Id == data.Showtime.Id).ExecuteUpdateAsync(s => s.SetProperty(x => x.IsCancelled, true));
        var before = JsonSerializer.Serialize(await db.Payments.AsNoTracking().Where(p => p.BookingId == bookingId).ToListAsync());
        using var response = await customer.PostAsync($"/api/bookings/{bookingId}/pay", null);
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Không thể tạo thanh toán cho suất chiếu đã hủy.", problem.GetProperty("detail").GetString());
        Assert.Equal(before, JsonSerializer.Serialize(await db.Payments.AsNoTracking().Where(p => p.BookingId == bookingId).ToListAsync()));
        Assert.True(await db.BookingDetails.AnyAsync(d => d.BookingId == bookingId && d.IsActive));
        Assert.Equal(BookingStatus.Pending, (await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == bookingId)).Status);
    }
}
