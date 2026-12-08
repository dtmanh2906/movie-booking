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
public class ShowtimeAdminTests(ApiFactory factory)
{
    [Theory]
    [InlineData(BookingStatus.Pending)]
    [InlineData(BookingStatus.Paid)]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Cancelled)]
    public async Task UpdateTime_WithActiveDetail_Returns409AndPreservesSchedule(BookingStatus status)
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var client = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, client, "Admin");
        await data.AddBookingAsync(factory, userId, status, true);
        using var response = await client.PutAsJsonAsync($"/api/admin/showtimes/{data.Showtime.Id}", new
        {
            startTime = data.Showtime.StartTime.AddDays(1), ticketPrice = 99000
        });
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Contains("BookingDetail", problem.GetProperty("detail").GetString());
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var saved = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == data.Showtime.Id);
        Assert.Equal(data.Showtime.StartTime, saved.StartTime);
        Assert.Equal(data.Showtime.EndTime, saved.EndTime);
        Assert.Equal(data.Showtime.RoomId, saved.RoomId);
        Assert.Equal(data.Showtime.TicketPrice, saved.TicketPrice);
    }

    [Theory]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Cancelled)]
    public async Task UpdateTime_WithOnlyInactiveHistory_SucceedsAndRecalculatesEnd(BookingStatus status)
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var client = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, client, "Admin");
        await data.AddBookingAsync(factory, userId, status, false);
        var start = data.Showtime.StartTime.AddDays(1);
        using var response = await client.PutAsJsonAsync($"/api/admin/showtimes/{data.Showtime.Id}", new { startTime = start });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(start, json.GetProperty("startTime").GetDateTime());
        Assert.Equal(start.AddMinutes(100), json.GetProperty("endTime").GetDateTime());
    }

    [Fact]
    public async Task UpdatePrice_WithActiveDetail_IgnoresRoomAndEndFieldsAndPreservesBookedPrice()
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var client = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, client, "Admin");
        var bookingId = await data.AddBookingAsync(factory, userId, BookingStatus.Paid, true);
        using var response = await client.PutAsJsonAsync($"/api/admin/showtimes/{data.Showtime.Id}", new
        {
            ticketPrice = 99000, startTime = data.Showtime.StartTime,
            roomId = data.EmptyRoom.Id, endTime = data.Showtime.EndTime.AddHours(2)
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var saved = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == data.Showtime.Id);
        Assert.Equal(99000, saved.TicketPrice);
        Assert.Equal(data.Room.Id, saved.RoomId);
        Assert.Equal(data.Showtime.StartTime, saved.StartTime);
        Assert.Equal(data.Showtime.EndTime, saved.EndTime);
        var booking = await db.Bookings.AsNoTracking().Include(b => b.BookingDetails).SingleAsync(b => b.Id == bookingId);
        Assert.Equal(80000, booking.TotalAmount);
        Assert.Equal(80000, Assert.Single(booking.BookingDetails).SeatPrice);
        Assert.True(booking.BookingDetails.Single().IsActive);
    }

    [Theory]
    [InlineData(BookingStatus.Pending)]
    [InlineData(BookingStatus.Paid)]
    [InlineData(BookingStatus.Expired)]
    [InlineData(BookingStatus.Cancelled)]
    public async Task Cancel_WithActiveDetail_Returns409WithoutChangingBookingDetailOrPayment(BookingStatus status)
    {
        var data = await AdminTestData.CreateAsync(factory);
        using var admin = AdminTestData.CreateClient(factory);
        var userId = await AdminTestData.AuthenticateAsync(factory, admin, "Admin");
        var bookingId = await data.AddBookingAsync(factory, userId, status, true);
        int paymentId;
        using (var paymentScope = factory.Services.CreateScope())
        {
            var paymentDb = paymentScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var payment = new Payment
            {
                BookingId = bookingId, TxnRef = Guid.NewGuid().ToString("N"), PaymentMethod = "VnPay", Amount = 80000,
                PaymentStatus = status == BookingStatus.Paid ? PaymentStatus.Success : PaymentStatus.Pending
            };
            paymentDb.Payments.Add(payment);
            await paymentDb.SaveChangesAsync();
            paymentId = payment.Id;
        }
        var snapshot = await SnapshotBookingAsync(bookingId);
        using var anonymous = AdminTestData.CreateClient(factory);
        var publicPath = $"/api/movies/{data.Showtime.Movie.Slug}/showtimes";
        using var before = await anonymous.GetAsync(publicPath);
        Assert.Equal(HttpStatusCode.OK, before.StatusCode);
        var visible = await before.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Contains(visible.EnumerateArray(), s => s.GetProperty("id").GetInt32() == data.Showtime.Id);

        using var response = await admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Không thể hủy suất chiếu khi còn đơn đặt vé đang giữ ghế hoặc đã thanh toán.",
            problem.GetProperty("detail").GetString());
        using var repeated = await admin.DeleteAsync($"/api/admin/showtimes/{data.Showtime.Id}");
        Assert.Equal(HttpStatusCode.Conflict, repeated.StatusCode);
        using var after = await anonymous.GetAsync(publicPath);
        Assert.Equal(HttpStatusCode.OK, after.StatusCode);
        var hidden = await after.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Contains(hidden.EnumerateArray(), s => s.GetProperty("id").GetInt32() == data.Showtime.Id);
        using var seats = await anonymous.GetAsync($"/api/showtimes/{data.Showtime.Id}/seats");
        Assert.Equal(HttpStatusCode.OK, seats.StatusCode);
        Assert.Equal(snapshot, await SnapshotBookingAsync(bookingId));

        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.True(await db.Showtimes.AnyAsync(s => s.Id == data.Showtime.Id && !s.IsCancelled));
        var booking = await db.Bookings.AsNoTracking().Include(b => b.BookingDetails).SingleAsync(b => b.Id == bookingId);
        Assert.Equal(status, booking.Status);
        Assert.True(Assert.Single(booking.BookingDetails).IsActive);
        Assert.Equal(80000, booking.TotalAmount);
        var paymentAfter = await db.Payments.AsNoTracking().SingleAsync(p => p.Id == paymentId);
        Assert.Equal(status == BookingStatus.Paid ? PaymentStatus.Success : PaymentStatus.Pending, paymentAfter.PaymentStatus);
        Assert.Equal(80000, paymentAfter.Amount);
    }

    private async Task<string> SnapshotBookingAsync(int bookingId)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        // Các entity không nạp navigation: so sánh cả RowVersion/thời gian và tất cả trường payment/detail.
        var booking = await db.Bookings.AsNoTracking().SingleAsync(b => b.Id == bookingId);
        var details = await db.BookingDetails.AsNoTracking().Where(d => d.BookingId == bookingId).OrderBy(d => d.Id).ToListAsync();
        var payments = await db.Payments.AsNoTracking().Where(p => p.BookingId == bookingId).OrderBy(p => p.Id).ToListAsync();
        return JsonSerializer.Serialize(new { booking, details, payments });
    }
}
