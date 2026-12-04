using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using CinemaBooking.Application.Auth;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Domain.Constants;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class BookingApiTests
{
    private readonly ApiFactory _factory;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    public BookingApiTests(ApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task CreateBooking_WithoutJwt_Returns401AndDoesNotSaveBooking()
    {
        // Arrange
        using var client = CreateClient();
        await CreateCustomerAsync(client);
        client.DefaultRequestHeaders.Authorization = null;
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();

        // Act
        using var response = await client.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[0]]));

        // Assert
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Contains(response.Headers.WwwAuthenticate, h => h.Scheme == "Bearer");
        await AssertNoBookingAsync(showtimeId);
    }

    [Fact]
    public async Task CreateBooking_WithInvalidSignature_Returns401AndDoesNotSaveBooking()
    {
        // Arrange
        using var client = CreateClient();
        var customer = await CreateCustomerAsync(client);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();

        // Giữ nguyên claims của JWT thật, đổi một bit chữ ký để chắc chắn sai.
        var parts = customer.AccessToken.Split('.');
        var signature = Base64UrlEncoder.DecodeBytes(parts[2]);
        signature[0] ^= 1;
        parts[2] = Base64UrlEncoder.Encode(signature);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", string.Join(".", parts));

        // Act
        using var response = await client.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[0]]));

        // Assert
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Contains(response.Headers.WwwAuthenticate, h => h.Scheme == "Bearer");
        await AssertNoBookingAsync(showtimeId);
    }

    [Fact]
    public async Task CreateBooking_WithEmptySeatIds_Returns400ValidationProblemAndDoesNotSave()
    {
        // Arrange
        using var client = CreateClient();
        await CreateCustomerAsync(client);
        var (showtimeId, _) = await _factory.CreateShowtimeAsync();

        // Act
        using var response = await client.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, []));

        // Assert: Kiểm tra contract của FluentValidationFilter hiện có.
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<ValidationProblemDetails>();
        Assert.NotNull(problem);
        Assert.Equal(400, problem.Status);
        Assert.Equal("One or more validation errors occurred.", problem.Title);
        var error = Assert.Single(problem.Errors);
        Assert.Equal("SeatIds", error.Key);
        Assert.Equal("Vui lòng chọn ít nhất một ghế.", Assert.Single(error.Value));
        await AssertNoBookingAsync(showtimeId);
    }

    [Fact]
    public async Task CreateBooking_WithValidJwt_Returns201AndPersistsCorrectBooking()
    {
        // Arrange
        using var client = CreateClient();
        var customer = await CreateCustomerAsync(client);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        List<int> selectedSeats = [seatIds[0], seatIds[1]];

        // Act
        using var response = await client.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, selectedSeats));

        // Assert
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var booking = await ReadBookingAsync(response);
        await AssertSavedBookingAsync(booking, customer.User.Id, showtimeId, selectedSeats);
    }

    [Fact]
    public async Task CreateBooking_WithHeldSeat_Returns409AndDoesNotSaveLoser()
    {
        // Arrange
        using var clientA = CreateClient();
        using var clientB = CreateClient();
        var customerA = await CreateCustomerAsync(clientA);
        var customerB = await CreateCustomerAsync(clientB);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var request = new CreateBookingRequest(showtimeId, [seatIds[0]]);
        using var firstResponse = await clientA.PostAsJsonAsync("/api/bookings", request);
        Assert.Equal(HttpStatusCode.Created, firstResponse.StatusCode);
        var booking = await ReadBookingAsync(firstResponse);

        // Act
        using var response = await clientB.PostAsJsonAsync("/api/bookings", request);

        // Assert: Lỗi ghế được BookingsController chuyển thành ProblemDetails 409.
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDetails>();
        Assert.NotNull(problem);
        Assert.Equal(409, problem.Status);
        Assert.Equal("Ghế không còn trống", problem.Title);
        Assert.Equal("Một hoặc nhiều ghế không còn trống.", problem.Detail);
        Assert.True(problem.Extensions.TryGetValue("seatIds", out var value));
        var conflictingSeats = Assert.IsType<JsonElement>(value);
        Assert.Equal(seatIds[0], Assert.Single(conflictingSeats.EnumerateArray()).GetInt32());
        await AssertSavedBookingAsync(booking, customerA.User.Id, showtimeId, request.SeatIds);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Bookings.AsNoTracking()
            .AnyAsync(b => b.ShowtimeId == showtimeId && b.UserId == customerB.User.Id));
    }

    [Fact]
    public async Task CreateBooking_WithAnotherUserIdInBody_UsesUserIdFromJwt()
    {
        // Arrange
        using var clientA = CreateClient();
        using var clientB = CreateClient();
        var customerA = await CreateCustomerAsync(clientA);
        var customerB = await CreateCustomerAsync(clientB);
        Assert.NotEqual(customerA.User.Id, customerB.User.Id);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();

        // Act: DTO không có UserId; cấu hình JSON hiện tại bỏ qua trường dư.
        using var response = await clientA.PostAsJsonAsync("/api/bookings", new
        {
            showtimeId,
            seatIds = new[] { seatIds[0] },
            userId = customerB.User.Id
        });

        // Assert: Chủ đơn phải lấy từ claim sub của Customer A đã xác thực.
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var booking = await ReadBookingAsync(response);
        await AssertSavedBookingAsync(booking, customerA.User.Id, showtimeId, [seatIds[0]]);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Bookings.AsNoTracking()
            .AnyAsync(b => b.ShowtimeId == showtimeId && b.UserId == customerB.User.Id));
    }

    private HttpClient CreateClient()
        => _factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"),
            AllowAutoRedirect = false
        });

    private static async Task<AuthResponse> CreateCustomerAsync(HttpClient client)
    {
        // Đăng ký và đăng nhập qua HTTP thật; mật khẩu chỉ dùng cho tài khoản test mới.
        var email = $"booking-api-{Guid.NewGuid():N}@cinema.local";
        var password = $"Test@{Guid.NewGuid():N}aA1!";
        using var registration = await client.PostAsJsonAsync("/api/auth/register", new RegisterRequest
        {
            Email = email,
            Password = password,
            FullName = "Khach kiem thu HTTP"
        });
        Assert.Equal(HttpStatusCode.OK, registration.StatusCode);

        using var login = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest
        {
            Email = email,
            Password = password
        });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        var customer = await login.Content.ReadFromJsonAsync<AuthResponse>();
        Assert.NotNull(customer);
        Assert.True(customer.User.Id > 0);
        Assert.Equal(email, customer.User.Email);
        Assert.Contains(Roles.Customer, customer.User.Roles);
        Assert.False(string.IsNullOrWhiteSpace(customer.AccessToken));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", customer.AccessToken);
        return customer;
    }

    private static async Task<BookingDto> ReadBookingAsync(HttpResponseMessage response)
    {
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("Pending", json.GetProperty("status").GetString());
        Assert.False(json.TryGetProperty("userId", out _));
        var booking = json.Deserialize<BookingDto>(JsonOptions);
        Assert.NotNull(booking);
        Assert.True(booking.Id > 0);
        Assert.False(string.IsNullOrWhiteSpace(booking.BookingCode));
        Assert.Equal(DateTimeKind.Utc, booking.ExpiresAt.Kind);
        return booking;
    }

    private async Task AssertNoBookingAsync(int showtimeId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        Assert.False(await db.Bookings.AsNoTracking().AnyAsync(b => b.ShowtimeId == showtimeId));
        Assert.False(await db.BookingDetails.AsNoTracking().AnyAsync(d => d.ShowtimeId == showtimeId));
    }

    private async Task AssertSavedBookingAsync(
        BookingDto dto, int userId, int showtimeId, List<int> seatIds)
    {
        // Scope mới kiểm chứng dữ liệu đã commit, không dựa vào DTO để tính giá kỳ vọng.
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var showtime = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == showtimeId);
        var seats = await db.Seats.AsNoTracking().Where(s => seatIds.Contains(s.Id)).ToListAsync();
        Assert.Equal(seatIds.Count, seats.Count);
        var expectedTotal = seats.Sum(s => showtime.TicketPrice + s.ExtraPrice);
        var bookings = await db.Bookings.AsNoTracking()
            .Where(b => b.ShowtimeId == showtimeId).ToListAsync();
        var details = await db.BookingDetails.AsNoTracking()
            .Where(d => d.ShowtimeId == showtimeId).ToListAsync();

        var saved = Assert.Single(bookings);
        Assert.Equal(dto.Id, saved.Id);
        Assert.Equal(userId, saved.UserId);
        Assert.Equal(showtimeId, dto.ShowtimeId);
        Assert.Equal(BookingStatus.Pending, dto.Status);
        Assert.Equal(BookingStatus.Pending, saved.Status);
        Assert.Equal(dto.BookingCode, saved.BookingCode);
        Assert.Equal(saved.BookingTime.Add(BookingRules.HoldDuration), saved.ExpiresAt);
        Assert.Equal(saved.ExpiresAt, dto.ExpiresAt);
        Assert.Equal(expectedTotal, saved.TotalAmount);
        Assert.Equal(expectedTotal, dto.TotalAmount);
        Assert.Equal(seatIds.OrderBy(id => id), details.Select(d => d.SeatId).OrderBy(id => id));
        Assert.Equal(seatIds.OrderBy(id => id), dto.Seats.Select(s => s.SeatId).OrderBy(id => id));

        Assert.All(details, detail =>
        {
            Assert.Equal(saved.Id, detail.BookingId);
            Assert.True(detail.IsActive);
            var seat = Assert.Single(seats, s => s.Id == detail.SeatId);
            var dtoSeat = Assert.Single(dto.Seats, s => s.SeatId == seat.Id);
            Assert.Equal(showtime.TicketPrice + seat.ExtraPrice, detail.SeatPrice);
            Assert.Equal(detail.SeatPrice, dtoSeat.Price);
            Assert.Equal(seat.SeatRow, dtoSeat.Row);
            Assert.Equal(seat.SeatNumber, dtoSeat.Number);
        });
    }
}
