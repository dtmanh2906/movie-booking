namespace CinemaBooking.Tests;

// Danh sách độc lập với EndpointDataSource để endpoint Admin mới bắt buộc có test HTTP.
public static class AdminEndpointCases
{
    public static IEnumerable<object[]> Endpoints()
    {
        foreach (var resource in new[] { "movies", "genres", "cinemas", "rooms", "showtimes" })
        {
            var route = $"api/admin/{resource}";
            yield return ["GET", route, 200];
            yield return ["GET", route + "/{id:int}", 200];
            yield return ["POST", route, 201];
            yield return ["PUT", route + "/{id:int}", 200];
            yield return ["DELETE", route + "/{id:int}", 204];
        }
        yield return ["GET", "api/admin/rooms/{roomId:int}/seats", 200];
        yield return ["PUT", "api/admin/rooms/{roomId:int}/seats/{seatId:int}", 200];
        yield return ["GET", "api/auth/admin-check", 200];
    }

    public static IEnumerable<object[]> AuthorizationCases()
    {
        foreach (var row in Endpoints())
        foreach (var role in new[] { "Anonymous", "Customer", "Admin" })
            yield return [row[0], row[1], row[2], role];
    }
}
