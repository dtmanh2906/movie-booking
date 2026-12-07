
using CinemaBooking.Api.Auth;
using CinemaBooking.Application.Bookings;
using CinemaBooking.Application.Common;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using CinemaBooking.Application.Payments;
using System.Net;

namespace CinemaBooking.Api.Controllers;

[ApiController]
[Authorize]
[Route("api/bookings")]
public class BookingsController : ControllerBase
{
    private readonly IBookingService _bookings;
    private readonly IPaymentService _payments;

    public BookingsController(IBookingService bookings, IPaymentService payments)
    {
        _bookings = bookings;
        _payments = payments;
    }

    // 1. Tạo đơn đặt vé
    [HttpPost]
    [ProducesResponseType(
        typeof(BookingDto),
        StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Create(
        CreateBookingRequest request,
        CancellationToken ct)
    {
        int userId;

        try
        {
            userId = User.GetUserId();
        }
        catch (InvalidOperationException)
        {
            return Unauthorized();
        }

        if (userId <= 0)
        {
            return Unauthorized();
        }

        try
        {
            var dto = await _bookings.CreateAsync(
                userId, request, ct);

            return StatusCode(
                StatusCodes.Status201Created, dto);
        }
        catch (BookingRuleException ex)
        {
            return Problem(
                detail: ex.Message,
                statusCode: StatusCodes.Status400BadRequest);
        }
        catch (SeatsUnavailableException ex)
        {
            var problem = new ProblemDetails
            {
                Status = StatusCodes.Status409Conflict,
                Title = "Ghế không còn trống",
                Detail = ex.Message
            };

            problem.Extensions["seatIds"] = ex.SeatIds;

            return Conflict(problem);
        }
    }

    // 2. Xem danh sách đơn của tôi
    [HttpGet("my")]
    [ProducesResponseType(
        typeof(PagedResult<BookingSummaryDto>),
        StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> GetMyBookings(
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 10,
        CancellationToken ct = default)
    {
        int userId;

        try
        {
            userId = User.GetUserId();
        }
        catch (InvalidOperationException)
        {
            return Unauthorized();
        }

        if (userId <= 0)
        {
            return Unauthorized();
        }

        var result = await _bookings.GetMyBookingsAsync(
            userId, page, pageSize, ct);

        return Ok(result);
    }

    // 3. Xem chi tiết đơn hàng
    [HttpGet("{id:int}")]
    [ProducesResponseType(
        typeof(BookingDetailDto),
        StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetBookingDetail(
        int id,
        CancellationToken ct)
    {
        int userId;

        try
        {
            userId = User.GetUserId();
        }
        catch (InvalidOperationException)
        {
            return Unauthorized();
        }

        if (userId <= 0)
        {
            return Unauthorized();
        }

        try
        {
            var dto = await _bookings.GetBookingDetailAsync(
                userId, id, ct);

            return Ok(dto);
        }
        catch (BookingNotFoundException ex)
        {
            return Problem(
                detail: ex.Message,
                statusCode: StatusCodes.Status404NotFound);
        }
    }

    [HttpPost("{id:int}/pay")]
    [ProducesResponseType(typeof(PaymentLinkDto), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Pay(int id, CancellationToken ct)
    {
        int userId;
        try { userId = User.GetUserId(); }
        catch (InvalidOperationException) { return Unauthorized(); }
        if (userId <= 0) return Unauthorized();

        // Chỉ dùng địa chỉ kết nối; không tin header proxy do client tự gửi.
        var ip = HttpContext.Connection.RemoteIpAddress ?? IPAddress.Loopback;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (ip.Equals(IPAddress.IPv6Loopback)) ip = IPAddress.Loopback;
        return Ok(await _payments.CreateAsync(id, userId, ip.ToString(), ct));
    }

    // 4. Hủy đơn Pending còn hạn
    [HttpPost("{id:int}/cancel")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> Cancel(
        int id,
        CancellationToken ct)
    {
        int userId;

        try
        {
            userId = User.GetUserId();
        }
        catch (InvalidOperationException)
        {
            return Unauthorized();
        }

        if (userId <= 0)
        {
            return Unauthorized();
        }

        try
        {
            await _bookings.CancelAsync(
                userId, id, ct);

            return NoContent();
        }
        catch (BookingNotFoundException ex)
        {
            return Problem(
                detail: ex.Message,
                statusCode: StatusCodes.Status404NotFound);
        }
        catch (BookingStateException ex)
        {
            return Problem(
                detail: ex.Message,
                statusCode: StatusCodes.Status409Conflict);
        }
    }
}
