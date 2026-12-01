using CinemaBooking.Api.Auth;
using CinemaBooking.Application.Bookings;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CinemaBooking.Api.Controllers;

[ApiController]
[Authorize]
[Route("api/bookings")]
public class BookingsController : ControllerBase
{
    private readonly IBookingService _bookings;

    public BookingsController(IBookingService bookings)
    {
        _bookings = bookings;
    }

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
}