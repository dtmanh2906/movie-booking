using CinemaBooking.Application.Payments;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CinemaBooking.Api.Controllers;

[ApiController]
[Route("api/payments")]
public class PaymentsController(IPaymentService payments, ILogger<PaymentsController> logger) : ControllerBase
{
    [AllowAnonymous]
    [HttpGet("vnpay-ipn")]
    [EndpointSummary("Nhận IPN đã ký từ VNPay")]
    [EndpointDescription("Xác thực merchant/chữ ký, đối chiếu số tiền và cập nhật payment/booking nguyên tử. " +
        "HTTP 200 với RspCode 00/01/02/04/97/99; chỉ IPN hợp lệ mới xác nhận đơn Paid.")]
    [ProducesResponseType<PaymentIpnDto>(StatusCodes.Status200OK)]
    public async Task<IActionResult> Ipn(CancellationToken ct)
    {
        var query = ReadQuery();
        if (query is null) return Ok(new PaymentIpnDto("97", "Invalid signature"));
        try
        {
            return Ok(await payments.HandleIpnAsync(query, ct));
        }
        catch (Exception)
        {
            // Không trả/log chi tiết lỗi hoặc query chứa chữ ký, dữ liệu thanh toán.
            logger.LogError("VNPay IPN xử lý không hoàn tất, RspCode 99");
            return Ok(new PaymentIpnDto("99", "Unknown error"));
        }
    }

    [AllowAnonymous]
    [HttpGet("vnpay-return")]
    [EndpointSummary("Đọc kết quả Return URL của VNPay")]
    [EndpointDescription("Chỉ đọc, xác thực chữ ký rồi tra bookingId từ payment. " +
        "success là kết quả gateway, không chứng minh booking đã Paid; không cập nhật database.")]
    [ProducesResponseType<PaymentReturnDto>(StatusCodes.Status200OK)]
    public async Task<IActionResult> Return(CancellationToken ct)
    {
        var query = ReadQuery();
        return Ok(query is null
            ? new PaymentReturnDto(false, false, null, "Chữ ký không hợp lệ.")
            : await payments.GetReturnAsync(query, ct));
    }

    private Dictionary<string, string>? ReadQuery()
    {
        // Khóa lặp, kể cả khác hoa/thường, không được ghép thành giá trị rồi xác thực.
        var query = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in Request.Query)
        {
            if (pair.Value.Count != 1) return null;
            query.Add(pair.Key, pair.Value[0] ?? string.Empty);
        }
        return query;
    }
}
