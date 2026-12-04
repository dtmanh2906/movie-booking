using CinemaBooking.Application.Seats;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CinemaBooking.Api.Controllers;

[ApiController]
[AllowAnonymous]
[Route("api/showtimes/{showtimeId:int}/seats")]
public class ShowtimeSeatsController : ControllerBase
{
    private readonly ISeatMapService _seatMapService;

    public ShowtimeSeatsController(
        ISeatMapService seatMapService)
    {
        _seatMapService = seatMapService;
    }

    [HttpGet]
    [ProducesResponseType(
        typeof(SeatMapDto),
        StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> Get(
        int showtimeId,
        CancellationToken ct)
    {
        var result = await _seatMapService
            .GetAsync(showtimeId, ct);

        return Ok(result);
    }
}