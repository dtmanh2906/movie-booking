namespace CinemaBooking.Tests;

// Chung một host và chạy tuần tự giữa các lớp để tránh seed/lịch chiếu chồng nhau.
// Task.WhenAll bên trong từng test concurrency vẫn chạy đồng thời bình thường.
[CollectionDefinition(Name, DisableParallelization = true)]
public class BookingIntegrationCollection : ICollectionFixture<ApiFactory>
{
    public const string Name = "Booking integration";
}
