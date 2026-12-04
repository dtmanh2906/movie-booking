using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using CinemaBooking.Application.Auth;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Application.Common;
using CinemaBooking.Domain.Constants;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

[Collection(BookingIntegrationCollection.Name)]
public class BookingHistoryAndCancelTests
{
    private readonly ApiFactory _factory;
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    public BookingHistoryAndCancelTests(ApiFactory factory)
    {
        _factory = factory;
    }

    // AUTH-01, AUTH-02, AUTH-03
    [Theory]
    [InlineData("GET", "/api/bookings/my")]
    [InlineData("GET", "/api/bookings/1")]
    [InlineData("POST", "/api/bookings/1/cancel")]
    public async Task BookingEndpoints_WithoutJwt_Return401(string method, string path)
    {
        // Arrange
        using var client = CreateClient();
        using var request = new HttpRequestMessage(new HttpMethod(method), path);

        // Act
        using var response = await client.SendAsync(request);

        // Assert
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Contains(response.Headers.WwwAuthenticate, h => h.Scheme == "Bearer");
    }

    // SEC-01, SEC-02, SEC-03, SEC-04, SEC-05, SEC-06, SEC-07
    [Fact]
    public async Task OwnershipAndIdor_DetailAndCancel_EnforceOwnershipAndUniform404()
    {
        // Arrange
        using var clientA = CreateClient();
        using var clientB = CreateClient();
        var customerA = await CreateCustomerAsync(clientA);
        await CreateCustomerAsync(clientB);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var bookingA = await CreateBookingViaApiAsync(clientA, showtimeId, [seatIds[0], seatIds[1]]);

        int nonExistentId;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            nonExistentId = await db.Bookings.MaxAsync(b => b.Id) + 10000;
        }

        // Act & Assert: SEC-01 Chủ đơn xem chi tiết đơn của mình -> 200
        using (var ownDetailResp = await clientA.GetAsync($"/api/bookings/{bookingA.Id}"))
        {
            Assert.Equal(HttpStatusCode.OK, ownDetailResp.StatusCode);
            var detail = await ownDetailResp.Content.ReadFromJsonAsync<BookingDetailDto>(JsonOptions);
            Assert.NotNull(detail);
            Assert.Equal(bookingA.Id, detail.Id);
            Assert.Equal(bookingA.BookingCode, detail.BookingCode);
            Assert.Equal(showtimeId, detail.ShowtimeId);
            Assert.Equal(BookingStatus.Pending, detail.Status);
            Assert.Equal(2, detail.Seats.Count);
        }

        // Act & Assert: SEC-02, SEC-05, SEC-07 So sánh 404 GET /{id} giữa đơn người khác và đơn không tồn tại
        using var otherGetResp = await clientB.GetAsync($"/api/bookings/{bookingA.Id}");
        using var missingGetResp = await clientB.GetAsync($"/api/bookings/{nonExistentId}");
        Assert.Equal(HttpStatusCode.NotFound, otherGetResp.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, missingGetResp.StatusCode);
        await AssertUniformProblem404Async(otherGetResp, missingGetResp);

        // Act & Assert: SEC-03, SEC-06, SEC-07 So sánh 404 POST /{id}/cancel giữa đơn người khác và đơn không tồn tại
        using var otherCancelResp = await clientB.PostAsync($"/api/bookings/{bookingA.Id}/cancel", content: null);
        using var missingCancelResp = await clientB.PostAsync($"/api/bookings/{nonExistentId}/cancel", content: null);
        Assert.Equal(HttpStatusCode.NotFound, otherCancelResp.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, missingCancelResp.StatusCode);
        await AssertUniformProblem404Async(otherCancelResp, missingCancelResp);

        // Assert: SEC-04 Sau khi Customer B hủy trái phép, đơn và ghế của Customer A không đổi
        using var verifyScope = _factory.Services.CreateScope();
        var verifyDb = verifyScope.ServiceProvider.GetRequiredService<AppDbContext>();
        var saved = await verifyDb.Bookings
            .AsNoTracking()
            .Include(b => b.BookingDetails)
            .SingleAsync(b => b.Id == bookingA.Id);
        Assert.Equal(customerA.User.Id, saved.UserId);
        Assert.Equal(BookingStatus.Pending, saved.Status);
        Assert.Null(saved.CancelledAt);
        Assert.Equal(2, saved.BookingDetails.Count);
        Assert.All(saved.BookingDetails, d => Assert.True(d.IsActive));
    }

    // CAN-01, CAN-02, CAN-03, CAN-04, CAN-08
    [Fact]
    public async Task CancelBooking_ValidPending_UpdatesDbReleasesSeatsKeepsHistoryAndRejectsSecondCancel()
    {
        // Arrange
        using var clientA = CreateClient();
        using var clientB = CreateClient();
        await CreateCustomerAsync(clientA);
        var customerB = await CreateCustomerAsync(clientB);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        List<int> bookedSeats = [seatIds[0], seatIds[1]];
        var booking = await CreateBookingViaApiAsync(clientA, showtimeId, bookedSeats);

        // Act: CAN-01 Hủy đơn Pending còn hạn -> 204
        using (var cancelResp = await clientA.PostAsync($"/api/bookings/{booking.Id}/cancel", content: null))
        {
            Assert.Equal(HttpStatusCode.NoContent, cancelResp.StatusCode);
        }

        // Assert: CAN-02 Kiểm tra database sau khi hủy
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var saved = await db.Bookings
                .AsNoTracking()
                .Include(b => b.BookingDetails)
                .SingleAsync(b => b.Id == booking.Id);
            Assert.Equal(BookingStatus.Cancelled, saved.Status);
            Assert.NotNull(saved.CancelledAt);
            Assert.Equal(DateTimeKind.Utc, saved.CancelledAt.Value.Kind);
            Assert.Equal(2, saved.BookingDetails.Count);
            Assert.All(saved.BookingDetails, d => Assert.False(d.IsActive));
        }

        // Assert: CAN-04 Hủy lần thứ hai -> 409
        using (var secondCancelResp = await clientA.PostAsync($"/api/bookings/{booking.Id}/cancel", content: null))
        {
            Assert.Equal(HttpStatusCode.Conflict, secondCancelResp.StatusCode);
            var problem = await secondCancelResp.Content.ReadFromJsonAsync<ProblemDetails>();
            Assert.NotNull(problem);
            Assert.Equal(409, problem.Status);
        }

        // Assert: CAN-08 Đổi giá suất chiếu trong DB nhưng chi tiết đơn Cancelled vẫn giữ lịch sử ghế và giá đã chốt
        using (var priceScope = _factory.Services.CreateScope())
        {
            var db = priceScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var showtime = await db.Showtimes.SingleAsync(s => s.Id == showtimeId);
            showtime.TicketPrice += 50000m;
            await db.SaveChangesAsync();
        }

        using (var detailResp = await clientA.GetAsync($"/api/bookings/{booking.Id}"))
        {
            Assert.Equal(HttpStatusCode.OK, detailResp.StatusCode);
            var detail = await detailResp.Content.ReadFromJsonAsync<BookingDetailDto>(JsonOptions);
            Assert.NotNull(detail);
            Assert.Equal(BookingStatus.Cancelled, detail.Status);
            Assert.Equal(showtimeId, detail.ShowtimeId);
            Assert.Equal(booking.TotalAmount, detail.TotalAmount);
            Assert.Equal(booking.Seats.Count, detail.Seats.Count);
            foreach (var originalSeat in booking.Seats)
            {
                var historySeat = Assert.Single(detail.Seats, s => s.SeatId == originalSeat.SeatId);
                Assert.Equal(originalSeat.Price, historySeat.Price);
                Assert.Equal(originalSeat.Row, historySeat.Row);
                Assert.Equal(originalSeat.Number, historySeat.Number);
            }
        }

        // Assert: CAN-03 Khách khác đặt lại đúng ghế vừa nhả -> 201
        using (var rebookResp = await clientB.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, bookedSeats)))
        {
            Assert.Equal(HttpStatusCode.Created, rebookResp.StatusCode);
            var newBooking = await rebookResp.Content.ReadFromJsonAsync<BookingDto>(JsonOptions);
            Assert.NotNull(newBooking);
            Assert.NotEqual(booking.Id, newBooking.Id);
        }

        using (var verifyScope = _factory.Services.CreateScope())
        {
            var db = verifyScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var details = await db.BookingDetails
                .AsNoTracking()
                .Where(d => d.ShowtimeId == showtimeId && bookedSeats.Contains(d.SeatId))
                .ToListAsync();
            Assert.Equal(4, details.Count);
            Assert.Equal(2, details.Count(d => d.BookingId == booking.Id && !d.IsActive));
            Assert.Equal(2, details.Count(d => d.BookingId != booking.Id && d.IsActive && d.BookingId > 0));
            var rebooked = await db.Bookings.AsNoTracking()
                .SingleAsync(b => b.ShowtimeId == showtimeId && b.UserId == customerB.User.Id);
            Assert.Equal(BookingStatus.Pending, rebooked.Status);
        }
    }

    // CAN-05, CAN-06, CAN-07
    [Theory]
    [InlineData(BookingStatus.Paid, 300)]
    [InlineData(BookingStatus.Expired, -300)]
    [InlineData(BookingStatus.Pending, -60)]
    public async Task CancelBooking_NonCancellableState_Returns409AndPreservesState(
        BookingStatus initialStatus,
        int expiresOffsetSeconds)
    {
        // Arrange
        using var client = CreateClient();
        await CreateCustomerAsync(client);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var booking = await CreateBookingViaApiAsync(client, showtimeId, [seatIds[0]]);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var entity = await db.Bookings.SingleAsync(b => b.Id == booking.Id);
            entity.Status = initialStatus;
            entity.ExpiresAt = DateTime.UtcNow.AddSeconds(expiresOffsetSeconds);
            if (initialStatus == BookingStatus.Paid)
            {
                entity.PaidAt = DateTime.UtcNow;
            }
            await db.SaveChangesAsync();
        }

        // Act
        using var cancelResp = await client.PostAsync($"/api/bookings/{booking.Id}/cancel", content: null);

        // Assert
        Assert.Equal(HttpStatusCode.Conflict, cancelResp.StatusCode);
        Assert.Equal("application/problem+json", cancelResp.Content.Headers.ContentType?.MediaType);
        var problem = await cancelResp.Content.ReadFromJsonAsync<ProblemDetails>();
        Assert.NotNull(problem);
        Assert.Equal(409, problem.Status);

        using var verifyScope = _factory.Services.CreateScope();
        var verifyDb = verifyScope.ServiceProvider.GetRequiredService<AppDbContext>();
        var saved = await verifyDb.Bookings
            .AsNoTracking()
            .Include(b => b.BookingDetails)
            .SingleAsync(b => b.Id == booking.Id);
        Assert.Equal(initialStatus, saved.Status);
        Assert.Null(saved.CancelledAt);
        Assert.All(saved.BookingDetails, d => Assert.True(d.IsActive));
    }

    // HIS-01, HIS-02, HIS-03, HIS-04, HIS-06, HIS-07
    [Fact]
    public async Task GetMyBookings_FiltersOwnerPaginatesAndSortsDeterministically()
    {
        // Arrange
        using var clientA = CreateClient();
        using var clientB = CreateClient();
        using var clientEmpty = CreateClient();
        var customerA = await CreateCustomerAsync(clientA);
        var customerB = await CreateCustomerAsync(clientB);
        await CreateCustomerAsync(clientEmpty);

        // HIS-07 Người dùng chưa có đơn -> danh sách rỗng, HTTP 200
        using (var emptyResp = await clientEmpty.GetAsync("/api/bookings/my"))
        {
            Assert.Equal(HttpStatusCode.OK, emptyResp.StatusCode);
            var emptyPage = await emptyResp.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
            Assert.NotNull(emptyPage);
            Assert.Empty(emptyPage.Items);
            Assert.Equal(1, emptyPage.Page);
            Assert.Equal(10, emptyPage.PageSize);
            Assert.Equal(0, emptyPage.TotalCount);
            Assert.Equal(0, emptyPage.TotalPages);
        }

        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        List<int> bookingIdsA = [];
        for (var i = 0; i < 5; i++)
        {
            bookingIdsA.Add(await InsertBookingDirectlyAsync(
                customerA.User.Id, showtimeId, seatIds[0], BookingStatus.Cancelled,
                bookingTimeUtc: DateTime.UtcNow.AddMinutes(-10 + i)));
        }

        // Gắn trùng BookingTime cho 2 đơn của A để kiểm tra tie-break Id giảm dần (HIS-04)
        var tiedTime = DateTime.UtcNow.AddMinutes(5);
        using (var tieScope = _factory.Services.CreateScope())
        {
            var db = tieScope.ServiceProvider.GetRequiredService<AppDbContext>();
            var tiedBookings = await db.Bookings
                .Where(b => b.Id == bookingIdsA[1] || b.Id == bookingIdsA[3])
                .ToListAsync();
            foreach (var b in tiedBookings)
            {
                b.BookingTime = tiedTime;
            }
            await db.SaveChangesAsync();
        }

        // Tạo 3 đơn cho Customer B để kiểm tra cô lập dữ liệu và TotalCount
        for (var i = 0; i < 3; i++)
        {
            await InsertBookingDirectlyAsync(
                customerB.User.Id, showtimeId, seatIds[1], BookingStatus.Cancelled,
                bookingTimeUtc: DateTime.UtcNow.AddMinutes(20 + i));
        }

        // Act & Assert: HIS-01, HIS-02, HIS-03 Trang 2 kích thước 2
        using (var page2Resp = await clientA.GetAsync("/api/bookings/my?page=2&pageSize=2"))
        {
            Assert.Equal(HttpStatusCode.OK, page2Resp.StatusCode);
            var paged = await page2Resp.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
            Assert.NotNull(paged);
            Assert.Equal(2, paged.Page);
            Assert.Equal(2, paged.PageSize);
            Assert.Equal(5, paged.TotalCount);
            Assert.Equal(3, paged.TotalPages);
            Assert.Equal(2, paged.Items.Count);
            Assert.All(paged.Items, item => Assert.Contains(item.Id, bookingIdsA));
        }

        // Act & Assert: HIS-04 Kiểm tra thứ tự BookingTime giảm dần, trùng thời gian thì Id giảm dần
        using (var allResp = await clientA.GetAsync("/api/bookings/my?page=1&pageSize=10"))
        {
            Assert.Equal(HttpStatusCode.OK, allResp.StatusCode);
            var paged = await allResp.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
            Assert.NotNull(paged);
            Assert.Equal(5, paged.Items.Count);

            var expectedOrder = new[]
            {
                bookingIdsA[3], // tiedTime, Id lớn hơn
                bookingIdsA[1], // tiedTime, Id nhỏ hơn
                bookingIdsA[4],
                bookingIdsA[2],
                bookingIdsA[0]
            };
            Assert.Equal(expectedOrder, paged.Items.Select(x => x.Id).ToArray());
        }

        // Act & Assert: HIS-06 Page vượt quá số trang -> danh sách rỗng
        using (var overflowResp = await clientA.GetAsync("/api/bookings/my?page=99&pageSize=2"))
        {
            Assert.Equal(HttpStatusCode.OK, overflowResp.StatusCode);
            var paged = await overflowResp.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
            Assert.NotNull(paged);
            Assert.Empty(paged.Items);
            Assert.Equal(99, paged.Page);
            Assert.Equal(2, paged.PageSize);
            Assert.Equal(5, paged.TotalCount);
            Assert.Equal(3, paged.TotalPages);
        }
    }

    // HIS-05
    [Fact]
    public async Task GetMyBookings_PageSizeAbove50_IsClampedTo50()
    {
        // Arrange
        using var client = CreateClient();
        var customer = await CreateCustomerAsync(client);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var showtime = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == showtimeId);
            var seat = await db.Seats.AsNoTracking().SingleAsync(s => s.Id == seatIds[0]);
            var baseTime = DateTime.UtcNow.AddHours(-2);

            for (var i = 0; i < 55; i++)
            {
                var bookingTime = baseTime.AddMinutes(i);
                var booking = new Booking
                {
                    BookingCode = "PG" + Guid.NewGuid().ToString("N")[..16].ToUpperInvariant(),
                    UserId = customer.User.Id,
                    ShowtimeId = showtimeId,
                    BookingTime = bookingTime,
                    ExpiresAt = bookingTime.Add(BookingRules.HoldDuration),
                    TotalAmount = showtime.TicketPrice + seat.ExtraPrice,
                    Status = BookingStatus.Cancelled,
                    CancelledAt = bookingTime.AddMinutes(1),
                    BookingDetails =
                    [
                        new BookingDetail
                        {
                            ShowtimeId = showtimeId,
                            SeatId = seat.Id,
                            SeatPrice = showtime.TicketPrice + seat.ExtraPrice,
                            IsActive = false
                        }
                    ]
                };
                db.Bookings.Add(booking);
            }

            await db.SaveChangesAsync();
        }

        // Act
        using var response = await client.GetAsync("/api/bookings/my?page=1&pageSize=100");

        // Assert
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var paged = await response.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
        Assert.NotNull(paged);
        Assert.Equal(1, paged.Page);
        Assert.Equal(50, paged.PageSize);
        Assert.Equal(55, paged.TotalCount);
        Assert.Equal(2, paged.TotalPages);
        Assert.Equal(50, paged.Items.Count);
    }

    // HIS-08
    [Theory]
    [InlineData(0, 0, 1, 1)]
    [InlineData(-3, -10, 1, 1)]
    [InlineData(0, 10, 1, 10)]
    [InlineData(2, 0, 2, 1)]
    public async Task GetMyBookings_ZeroOrNegativePagination_NormalizesValues(
        int inputPage,
        int inputPageSize,
        int expectedPage,
        int expectedPageSize)
    {
        // Arrange
        using var client = CreateClient();
        await CreateCustomerAsync(client);

        // Act
        using var response = await client.GetAsync(
            $"/api/bookings/my?page={inputPage}&pageSize={inputPageSize}");

        // Assert
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var paged = await response.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
        Assert.NotNull(paged);
        Assert.Equal(expectedPage, paged.Page);
        Assert.Equal(expectedPageSize, paged.PageSize);
        Assert.Empty(paged.Items);
    }

    [Fact]
    public async Task GetMyBookings_NonNumericPage_Returns400()
    {
        using var client = CreateClient();
        await CreateCustomerAsync(client);

        using var response = await client.GetAsync("/api/bookings/my?page=abc");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("application/problem+json", response.Content.Headers.ContentType?.MediaType);
        var problem = await response.Content.ReadFromJsonAsync<ValidationProblemDetails>();
        Assert.NotNull(problem);
        Assert.Equal(400, problem.Status);
        Assert.Contains("page", problem.Errors.Keys);
    }

    [Fact]
    public async Task Ownership_InjectedUserIdQuery_DoesNotOverrideJwtOwner()
    {
        using var clientA = CreateClient();
        using var clientB = CreateClient();
        var customerA = await CreateCustomerAsync(clientA);
        await CreateCustomerAsync(clientB);
        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var booking = await CreateBookingViaApiAsync(clientA, showtimeId, [seatIds[0]]);
        var query = $"?userId={customerA.User.Id}";

        using var listResponse = await clientB.GetAsync("/api/bookings/my" + query);
        Assert.Equal(HttpStatusCode.OK, listResponse.StatusCode);
        var list = await listResponse.Content.ReadFromJsonAsync<PagedResult<BookingSummaryDto>>(JsonOptions);
        Assert.NotNull(list);
        Assert.Empty(list.Items);
        Assert.Equal(0, list.TotalCount);

        using var detailResponse = await clientB.GetAsync($"/api/bookings/{booking.Id}" + query);
        using var cancelResponse = await clientB.PostAsync($"/api/bookings/{booking.Id}/cancel" + query, null);
        Assert.Equal(HttpStatusCode.NotFound, detailResponse.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, cancelResponse.StatusCode);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var saved = await db.Bookings.AsNoTracking().Include(b => b.BookingDetails)
            .SingleAsync(b => b.Id == booking.Id);
        Assert.Equal(customerA.User.Id, saved.UserId);
        Assert.Equal(BookingStatus.Pending, saved.Status);
        Assert.Null(saved.CancelledAt);
        var seat = Assert.Single(booking.Seats);
        var detail = Assert.Single(saved.BookingDetails);
        Assert.Equal(seat.SeatId, detail.SeatId);
        Assert.Equal(seat.Price, detail.SeatPrice);
        Assert.True(detail.IsActive);
    }

    // CON-01
    [Fact]
    public async Task CancelBooking_TwoConcurrentHttpRequests_One204One409AndSeatReleased()
    {
        // Arrange
        using var clientA1 = CreateClient();
        using var clientA2 = CreateClient();
        using var clientB = CreateClient();
        var customerA = await CreateCustomerAsync(clientA1);
        clientA2.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", customerA.AccessToken);
        await CreateCustomerAsync(clientB);

        var (showtimeId, seatIds) = await _factory.CreateShowtimeAsync();
        var booking = await CreateBookingViaApiAsync(clientA1, showtimeId, [seatIds[0]]);

        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        async Task<HttpStatusCode> SendCancelAsync(HttpClient client)
        {
            await start.Task;
            using var resp = await client.PostAsync($"/api/bookings/{booking.Id}/cancel", content: null);
            return resp.StatusCode;
        }

        // Act
        var task1 = SendCancelAsync(clientA1);
        var task2 = SendCancelAsync(clientA2);
        start.SetResult();
        var statuses = await Task.WhenAll(task1, task2);

        // Assert: Đúng 1 lần 204, 1 lần 409, không có 500
        Assert.DoesNotContain(HttpStatusCode.InternalServerError, statuses);
        Assert.Single(statuses, s => s == HttpStatusCode.NoContent);
        Assert.Single(statuses, s => s == HttpStatusCode.Conflict);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
            var saved = await db.Bookings
                .AsNoTracking()
                .Include(b => b.BookingDetails)
                .SingleAsync(b => b.Id == booking.Id);
            Assert.Equal(BookingStatus.Cancelled, saved.Status);
            Assert.NotNull(saved.CancelledAt);
            Assert.Equal(DateTimeKind.Utc, saved.CancelledAt.Value.Kind);
            Assert.Equal(booking.TotalAmount, saved.TotalAmount);
            Assert.Equal(booking.Seats.Count, saved.BookingDetails.Count);
            foreach (var seat in booking.Seats)
            {
                var detail = Assert.Single(saved.BookingDetails, d => d.SeatId == seat.SeatId);
                Assert.Equal(booking.Id, detail.BookingId);
                Assert.Equal(booking.ShowtimeId, detail.ShowtimeId);
                Assert.Equal(seat.Price, detail.SeatPrice);
                Assert.False(detail.IsActive);
            }
        }

        // Ghế đã nhả phải đặt lại được bởi khách khác
        using var rebookResp = await clientB.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, [seatIds[0]]));
        Assert.Equal(HttpStatusCode.Created, rebookResp.StatusCode);
    }

    private HttpClient CreateClient()
        => _factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost"),
            AllowAutoRedirect = false
        });

    private static async Task<AuthResponse> CreateCustomerAsync(HttpClient client)
    {
        var email = $"booking-day12-{Guid.NewGuid():N}@cinema.local";
        var password = $"Test@{Guid.NewGuid():N}aA1!";

        using var registration = await client.PostAsJsonAsync("/api/auth/register", new RegisterRequest
        {
            Email = email,
            Password = password,
            FullName = "Khach kiem thu Day 12"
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
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer", customer.AccessToken);
        return customer;
    }

    private static async Task<BookingDto> CreateBookingViaApiAsync(
        HttpClient client, int showtimeId, List<int> seatIds)
    {
        using var response = await client.PostAsJsonAsync(
            "/api/bookings", new CreateBookingRequest(showtimeId, seatIds));
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var dto = await response.Content.ReadFromJsonAsync<BookingDto>(JsonOptions);
        Assert.NotNull(dto);
        return dto;
    }

    private async Task<int> InsertBookingDirectlyAsync(
        int userId,
        int showtimeId,
        int seatId,
        BookingStatus status,
        DateTime bookingTimeUtc)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var showtime = await db.Showtimes.AsNoTracking().SingleAsync(s => s.Id == showtimeId);
        var seat = await db.Seats.AsNoTracking().SingleAsync(s => s.Id == seatId);
        var price = showtime.TicketPrice + seat.ExtraPrice;

        var booking = new Booking
        {
            BookingCode = "HS" + Guid.NewGuid().ToString("N")[..16].ToUpperInvariant(),
            UserId = userId,
            ShowtimeId = showtimeId,
            BookingTime = bookingTimeUtc,
            ExpiresAt = bookingTimeUtc.Add(BookingRules.HoldDuration),
            TotalAmount = price,
            Status = status,
            CancelledAt = status == BookingStatus.Cancelled ? bookingTimeUtc.AddMinutes(1) : null,
            BookingDetails =
            [
                new BookingDetail
                {
                    ShowtimeId = showtimeId,
                    SeatId = seatId,
                    SeatPrice = price,
                    IsActive = status is BookingStatus.Pending or BookingStatus.Paid
                }
            ]
        };

        db.Bookings.Add(booking);
        await db.SaveChangesAsync();
        return booking.Id;
    }

    private static async Task AssertUniformProblem404Async(
        HttpResponseMessage responseA,
        HttpResponseMessage responseB)
    {
        Assert.Equal("application/problem+json", responseA.Content.Headers.ContentType?.MediaType);
        Assert.Equal("application/problem+json", responseB.Content.Headers.ContentType?.MediaType);

        var jsonA = await responseA.Content.ReadFromJsonAsync<JsonElement>();
        var jsonB = await responseB.Content.ReadFromJsonAsync<JsonElement>();

        var propsA = jsonA.EnumerateObject()
            .Where(p => !string.Equals(p.Name, "traceId", StringComparison.OrdinalIgnoreCase))
            .OrderBy(p => p.Name, StringComparer.Ordinal)
            .ToDictionary(p => p.Name, p => p.Value.GetRawText());

        var propsB = jsonB.EnumerateObject()
            .Where(p => !string.Equals(p.Name, "traceId", StringComparison.OrdinalIgnoreCase))
            .OrderBy(p => p.Name, StringComparer.Ordinal)
            .ToDictionary(p => p.Name, p => p.Value.GetRawText());

        Assert.Equal(propsA.Keys, propsB.Keys);
        foreach (var key in propsA.Keys)
        {
            Assert.Equal(propsA[key], propsB[key]);
        }

        Assert.Equal("404", propsA["status"]);
    }
}
