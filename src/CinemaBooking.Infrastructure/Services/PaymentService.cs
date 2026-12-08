using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using CinemaBooking.Application.Exceptions;
using CinemaBooking.Application.Payments;
using CinemaBooking.Domain.Entities;
using CinemaBooking.Domain.Enums;
using CinemaBooking.Infrastructure.Persistence;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace CinemaBooking.Infrastructure.Services;

public class PaymentService(AppDbContext db, IPaymentGateway gateway, TimeProvider clock,
    ILogger<PaymentService> logger) : IPaymentService
{
    private const string PendingIndex = "UX_Payments_Booking_Pending";
    private const string TxnRefIndex = "IX_Payments_TxnRef";

    public async Task<PaymentIpnDto> HandleIpnAsync(
        IReadOnlyDictionary<string, string> query, CancellationToken ct = default)
    {
        var callback = gateway.VerifyCallback(query);
        if (callback is null) return new("97", "Invalid signature");

        var strategy = db.Database.CreateExecutionStrategy();
        var result = await strategy.ExecuteAsync(async () =>
        {
            // Payment và Booking cùng commit/rollback; retry luôn tạo transaction mới.
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            var payment = await db.Payments.AsNoTracking()
                .Where(p => p.TxnRef == callback.TxnRef)
                .Select(p => new { p.Id, p.BookingId, p.Amount, p.PaymentStatus })
                .SingleOrDefaultAsync(ct);
            if (payment is null) return (Reply: new PaymentIpnDto("01", "Order not found"), Review: false, BookingId: 0);
            if (payment.Amount != callback.AmountVnd)
                return (Reply: new PaymentIpnDto("04", "Invalid amount"), Review: false, BookingId: payment.BookingId);

            var now = clock.GetUtcNow().UtcDateTime;
            var status = callback.IsSuccess ? PaymentStatus.Success : PaymentStatus.Failed;
            // Chỉ lưu trường đã xác thực cần đối soát; không lưu chữ ký, query lạ hay secret.
            var raw = JsonSerializer.Serialize(new
            {
                callback.TxnRef, callback.AmountVnd, callback.ResponseCode,
                callback.TransactionStatus, callback.TransactionNo
            });
            raw = raw[..Math.Min(raw.Length, 2000)];

            // Idempotency được phân xử tại SQL, kể cả các callback cùng đọc thấy Pending.
            var affected = await db.Payments
                .Where(p => p.Id == payment.Id && p.PaymentStatus == PaymentStatus.Pending)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(p => p.PaymentStatus, status)
                    .SetProperty(p => p.TransactionId, callback.TransactionNo)
                    .SetProperty(p => p.ResponseCode, callback.ResponseCode)
                    .SetProperty(p => p.RawCallback, raw)
                    .SetProperty(p => p.PaidAt, callback.IsSuccess ? (DateTime?)now : null), ct);
            if (affected == 0)
                return (Reply: new PaymentIpnDto("02", "Order already confirmed"), Review: false, BookingId: payment.BookingId);

            var review = false;
            if (callback.IsSuccess)
            {
                // Tranh quyền đổi Pending với expiry/hủy ngay trong UPDATE.
                // Chính sách ngày 16 cho phép quá hạn nếu toàn bộ ghế vẫn active.
                var paid = await db.Bookings
                    .Where(b => b.Id == payment.BookingId && b.Status == BookingStatus.Pending
                        && b.TotalAmount == payment.Amount
                        && b.BookingDetails.Any() && !b.BookingDetails.Any(d => !d.IsActive))
                    .ExecuteUpdateAsync(s => s
                        .SetProperty(b => b.Status, BookingStatus.Paid)
                        .SetProperty(b => b.PaidAt, (DateTime?)now), ct);
                // Gồm đơn hết hạn/hủy, đã Paid bởi payment khác hoặc dữ liệu ghế/giá không còn khớp.
                // Không lấy lại ghế, không ghi đè PaidAt; chuyển đối soát/hoàn tiền thủ công.
                // Dữ liệu cũ hoặc ghi ngoài service có thể để payment thuộc suất đã hủy.
                // Vẫn xử lý IPN hợp lệ theo quy tắc hiện tại, nhưng luôn cảnh báo đối soát.
                var cancelledShowtime = await db.Bookings.Where(b => b.Id == payment.BookingId)
                    .Select(b => b.Showtime.IsCancelled).SingleAsync(ct);
                review = paid == 0 || cancelledShowtime;
            }

            await transaction.CommitAsync(ct);
            return (Reply: new PaymentIpnDto("00", "Confirm Success"), Review: review, BookingId: payment.BookingId);
        });

        // Chỉ log sau commit, không log toàn bộ callback hay exception chứa tham số SQL.
        if (result.Review)
            logger.LogWarning("VNPay cần đối soát/hoàn tiền thủ công: TxnRef {TxnRef}, BookingId {BookingId}, RspCode {RspCode}",
                callback.TxnRef, result.BookingId, result.Reply.RspCode);
        return result.Reply;
    }

    public async Task<PaymentReturnDto> GetReturnAsync(
        IReadOnlyDictionary<string, string> query, CancellationToken ct = default)
    {
        var callback = gateway.VerifyCallback(query);
        if (callback is null) return new(false, false, null, "Chữ ký không hợp lệ.");

        var payment = await db.Payments.AsNoTracking()
            .Where(p => p.TxnRef == callback.TxnRef)
            .Select(p => new { p.BookingId, p.Amount }).SingleOrDefaultAsync(ct);
        if (payment is null) return new(true, false, null, "Không tìm thấy giao dịch.");
        if (payment.Amount != callback.AmountVnd)
            return new(true, false, payment.BookingId, "Số tiền không khớp.");

        // Return chỉ hiển thị kết quả gateway; trạng thái vé phải đọc từ API đơn chính chủ.
        return new(true, callback.IsSuccess, payment.BookingId, callback.IsSuccess
            ? "Giao dịch thành công tại VNPay; trạng thái đơn cần được xác nhận qua IPN."
            : "Giao dịch không thành công tại VNPay.");
    }

    public async Task<PaymentLinkDto> CreateAsync(
        int bookingId, int userId, string clientIp, CancellationToken ct = default)
    {
        var strategy = db.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();
            for (var attempt = 0; attempt < 3; attempt++)
            {
                // Chỉ tra ID suất của đơn chính chủ; trạng thái sẽ được đọc lại sau khi lấy khóa.
                var showtimeId = await db.Bookings.AsNoTracking().Where(b => b.Id == bookingId && b.UserId == userId)
                    .Select(b => (int?)b.ShowtimeId).SingleOrDefaultAsync(ct)
                    ?? throw new NotFoundException("Không tìm thấy đơn đặt vé.");
                await using var transaction = await db.Database.BeginTransactionAsync(ct);
                await ShowtimeTransactionLock.AcquireAsync(db, showtimeId, exclusive: false, ct);
                var booking = await GetPayableBookingAsync(bookingId, userId, ct);
                var payment = await db.Payments.AsNoTracking().SingleOrDefaultAsync(p =>
                    p.BookingId == bookingId && p.PaymentStatus == PaymentStatus.Pending, ct);

                if (payment is null)
                {
                    var now = clock.GetUtcNow().UtcDateTime;
                    payment = new Payment
                    {
                        BookingId = booking.Id,
                        PaymentMethod = gateway.Name,
                        TxnRef = booking.BookingCode + now.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture)
                            + Convert.ToHexString(RandomNumberGenerator.GetBytes(12)),
                        Amount = booking.TotalAmount,
                        PaymentStatus = PaymentStatus.Pending,
                        CreatedAt = now
                    };

                    CreateLink(payment, booking, clientIp);
                    db.Payments.Add(payment);
                    try
                    {
                        await db.SaveChangesAsync(ct);
                    }
                    catch (DbUpdateException ex) when (IsUniqueViolation(ex, PendingIndex) || IsUniqueViolation(ex, TxnRefIndex))
                    {
                        db.Entry(payment).State = EntityState.Detached;
                        // Dispose rollback cả transaction trước lần sau: không phụ thuộc savepoint/MARS.
                        // Lần sau đọc payment của request thắng hoặc sinh TxnRef mới, tối đa ba lần.
                        continue;
                    }
                }

                // Giữ Shared đến commit: Admin không thể hủy suất trước khi INSERT hoàn tất.
                await transaction.CommitAsync(ct);
                // Idempotency: giữ Amount/TxnRef/CreatedAt; kiểm tra lại đơn trước khi trả URL.
                booking = await GetPayableBookingAsync(bookingId, userId, ct);
                return CreateLink(payment, booking, clientIp);
            }

            throw new ConflictException("Chưa thể tạo giao dịch thanh toán, vui lòng thử lại.");
        });
    }

    private async Task<Booking> GetPayableBookingAsync(int bookingId, int userId, CancellationToken ct)
    {
        // Quyền sở hữu luôn lấy từ sub của JWT đã xác thực, lọc ngay trong SQL.
        var booking = await db.Bookings.AsNoTracking().Include(b => b.Showtime)
            .SingleOrDefaultAsync(b => b.Id == bookingId && b.UserId == userId, ct)
            ?? throw new NotFoundException("Không tìm thấy đơn đặt vé.");
        if (booking.Showtime.IsCancelled)
            throw new ConflictException("Không thể tạo thanh toán cho suất chiếu đã hủy.");
        if (booking.Status != BookingStatus.Pending
            || booking.ExpiresAt <= clock.GetUtcNow().UtcDateTime.AddSeconds(60))
            throw new ConflictException("Đơn phải đang Pending và còn hơn 60 giây để thanh toán.");
        return booking;
    }

    private PaymentLinkDto CreateLink(Payment payment, Booking booking, string clientIp)
    {
        try
        {
            var url = gateway.CreatePaymentUrl(new PaymentRequest(payment.TxnRef, payment.Amount,
                booking.BookingCode, clientIp, payment.CreatedAt, booking.ExpiresAt));
            return new PaymentLinkDto(url, payment.TxnRef, booking.ExpiresAt);
        }
        catch (ArgumentException)
        {
            throw new ConflictException("Dữ liệu giao dịch không phù hợp để tạo URL thanh toán.");
        }
    }

    private static bool IsUniqueViolation(DbUpdateException exception, string index)
        => exception.InnerException is SqlException sql && sql.Errors.Cast<SqlError>().Any(error =>
            error.Number is 2601 or 2627 && error.Message.Contains($"'{index}'", StringComparison.Ordinal));
}
