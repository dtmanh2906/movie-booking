using Xunit;

namespace CinemaBooking.Tests;

public class CiFailureDemoTests
{
    [Fact]
    public void Demo_IntentionalFailure()
    {
        // Cố tình tạo test thất bại để kiểm chứng CI.
        Assert.Equal(2, 1 + 2);
    }
}
