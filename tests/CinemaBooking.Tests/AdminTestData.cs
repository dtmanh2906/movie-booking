using System.Net.Http.Headers;
using CinemaBooking.Application.Auth;
using CinemaBooking.Domain.Constants;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;

namespace CinemaBooking.Tests;

internal sealed class AdminTestData
{
    public Genre Genre { get; private init; } = null!;
    public Genre UnusedGenre { get; private init; } = null!;
    public Cinema Cinema { get; private init; } = null!;
    public Cinema EmptyCinema { get; private init; } = null!;
    public Room Room { get; private init; } = null!;
    public Room EmptyRoom { get; private init; } = null!;
    public Seat Seat { get; private init; } = null!;
    public Showtime Showtime { get; private init; } = null!;

    public static async Task<AdminTestData> CreateAsync(ApiFactory factory)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var suffix = Guid.NewGuid().ToString("N");
        var genre = new Genre { Name = "Genre " + suffix };
        var unusedGenre = new Genre { Name = "Unused " + suffix };
        var cinema = NewCinema("A" + suffix[..15]);
        var emptyCinema = NewCinema("B" + suffix[..15]);
        var room = new Room { Cinema = cinema, RoomNumber = "1", RowCount = 1, SeatsPerRow = 3, IsActive = true };
        var emptyRoom = new Room { Cinema = cinema, RoomNumber = "2", RowCount = 1, SeatsPerRow = 1, IsActive = true };
        var seat = new Seat { Room = room, SeatRow = "A", SeatNumber = 1, IsActive = true };
        room.Seats.Add(seat);
        room.Seats.Add(new Seat { SeatRow = "A", SeatNumber = 2, IsActive = true });
        room.Seats.Add(new Seat { SeatRow = "A", SeatNumber = 3, IsActive = true });
        var movie = new Movie
        {
            Title = "Movie " + suffix, Slug = "movie-" + suffix, Duration = 100,
            ReleaseDate = new DateOnly(2026, 1, 1), IsShowing = true, Genres = [genre]
        };
        var start = DateTime.UtcNow.AddDays(3);
        var showtime = new Showtime
        {
            Room = room, Movie = movie, StartTime = start, EndTime = start.AddMinutes(100), TicketPrice = 80000
        };
        db.AddRange(showtime, unusedGenre, emptyCinema, emptyRoom);
        await db.SaveChangesAsync();
        return new AdminTestData
        {
            Genre = genre, UnusedGenre = unusedGenre, Cinema = cinema, EmptyCinema = emptyCinema,
            Room = room, EmptyRoom = emptyRoom, Seat = seat, Showtime = showtime
        };
    }

    private static Cinema NewCinema(string code) => new()
    {
        Name = "Test cinema " + code, Code = code, Address = "1 Test", District = "Test", City = "Test", IsActive = true
    };

    public static HttpClient CreateClient(WebApplicationFactory<Program> factory) => factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false
    });

    public static async Task<int> AuthenticateAsync(WebApplicationFactory<Program> factory, HttpClient client, string role)
    {
        using var scope = factory.Services.CreateScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<User>>();
        var email = $"admin-audit-{Guid.NewGuid():N}@cinema.local";
        var user = new User { UserName = email, Email = email, FullName = "Khach kiem thu", IsActive = true };
        Assert.True((await users.CreateAsync(user)).Succeeded);
        Assert.True((await users.AddToRoleAsync(user, Roles.Customer)).Succeeded);
        if (role == Roles.Admin)
        {
            var result = await users.AddToRoleAsync(user, Roles.Admin);
            Assert.True(result.Succeeded);
        }
        // JWT thật qua service của API, không thay thế authentication handler hoặc dùng mật khẩu dev.
        var jwt = scope.ServiceProvider.GetRequiredService<IJwtTokenService>();
        var (token, _) = jwt.CreateToken(user, await users.GetRolesAsync(user));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return user.Id;
    }

    public string Path(string route, string method)
    {
        var id = route.Split('/')[2] switch
        {
            "movies" => Showtime.MovieId,
            "genres" => method == "DELETE" ? UnusedGenre.Id : Genre.Id,
            "cinemas" => method == "DELETE" ? EmptyCinema.Id : Cinema.Id,
            "rooms" => method == "DELETE" ? EmptyRoom.Id : Room.Id,
            "showtimes" => Showtime.Id,
            _ => 0
        };
        return "/" + route.Replace("{id:int}", id.ToString())
            .Replace("{roomId:int}", Room.Id.ToString()).Replace("{seatId:int}", Seat.Id.ToString());
    }

    public object Body(string route, string method)
    {
        var suffix = Guid.NewGuid().ToString("N");
        if (route.Contains("/seats/")) return new { seatType = "VIP", extraPrice = 20000 };
        return route.Split('/')[2] switch
        {
            "movies" => new { title = "New " + suffix, duration = 100, releaseDate = "2026-01-01", genreIds = new[] { Genre.Id } },
            "genres" => new { name = "New " + suffix },
            "cinemas" => new { name = "New cinema", code = "N" + suffix[..15], address = "1 Test", district = "Test", city = "Test" },
            "rooms" => new { cinemaId = Cinema.Id, roomNumber = "New " + suffix[..8], rowCount = 1, seatsPerRow = 3 },
            "showtimes" when method == "POST" => new
            {
                movieId = Showtime.MovieId, roomId = Room.Id, startTime = Showtime.EndTime.AddHours(1), ticketPrice = 90000
            },
            "showtimes" => new { ticketPrice = 90000 },
            _ => new { }
        };
    }

    public async Task<int> AddBookingAsync(ApiFactory factory, int userId, BookingStatus status, bool active)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        var booking = new Booking
        {
            BookingCode = Guid.NewGuid().ToString("N")[..20], UserId = userId,
            ShowtimeId = Showtime.Id, ExpiresAt = DateTime.UtcNow.AddMinutes(10), TotalAmount = 80000,
            Status = status, PaidAt = status == BookingStatus.Paid ? DateTime.UtcNow : null,
            BookingDetails = [new BookingDetail { ShowtimeId = Showtime.Id, SeatId = Seat.Id, SeatPrice = 80000, IsActive = active }]
        };
        db.Bookings.Add(booking);
        await db.SaveChangesAsync();
        return booking.Id;
    }
}
