using System.Net;
using System.Security.Claims;
using CinemaBooking.Api.Controllers;
using CinemaBooking.Application.Payments;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;

namespace CinemaBooking.Tests;

public class PaymentControllerTests
{
    [Theory]
    [InlineData("::1", "127.0.0.1")]
    [InlineData("::ffff:192.0.2.1", "192.0.2.1")]
    [InlineData("192.0.2.2", "192.0.2.2")]
    [InlineData("2001:db8::1", "2001:db8::1")]
    public async Task Pay_UsesSubAndConnectionIp_IgnoresForwardedHeader(string remoteIp, string expected)
    {
        var payments = new RecordingPaymentService();
        var http = new DefaultHttpContext();
        http.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", "42")], "test"));
        http.Connection.RemoteIpAddress = IPAddress.Parse(remoteIp);
        http.Request.Headers["X-Forwarded-For"] = "203.0.113.1";
        var controller = new BookingsController(null!, payments)
        {
            ControllerContext = new ControllerContext { HttpContext = http }
        };

        var result = await controller.Pay(123, CancellationToken.None);
        Assert.IsType<OkObjectResult>(result);
        Assert.Equal((123, 42, expected), payments.Request);
    }

    private sealed class RecordingPaymentService : IPaymentService
    {
        public Task<PaymentIpnDto> HandleIpnAsync(IReadOnlyDictionary<string, string> query, CancellationToken ct = default)
            => throw new NotSupportedException();
        public Task<PaymentReturnDto> GetReturnAsync(IReadOnlyDictionary<string, string> query, CancellationToken ct = default)
            => throw new NotSupportedException();

        public (int, int, string)? Request { get; private set; }
        public Task<PaymentLinkDto> CreateAsync(int bookingId, int userId, string clientIp, CancellationToken ct = default)
        {
            Request = (bookingId, userId, clientIp);
            return Task.FromResult(new PaymentLinkDto("https://example.com/pay", "Test123", DateTime.UtcNow));
        }
    }
}
