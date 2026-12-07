using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using CinemaBooking.Application.Payments;
using CinemaBooking.Infrastructure.Payments;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;

namespace CinemaBooking.Tests;

public class VnPayGatewayTests
{
    private const string Secret = "unit-test-only-vnpay-signing-key";
    private const string TxnRef = "BK12320261207030000ABCDEF";
    // Golden vectors tính độc lập bằng Python hmac/hashlib trên chuỗi cố định, không gọi gateway.
    private const string RequestHash = "2c0064ab63d94786396c4adb2fd7a80704ed8fa4fd3fe0c86ba24ee99321d4d74d0e0703e45aaa3a89e23a6ebb30b449de7b4b9f981d67eaf610a32b16dcd367";
    private const string CallbackHash = "b656c9dfd2feb737dc1b9ba3b79f6622f216460f7ebe9f1f0d0bb2356e9fe72cb01dd8cc0bf2d6b743928b29650ba70b79a52915356b2ceab2111a9472a37319";
    private static readonly DateTime Created = new(2026, 12, 7, 3, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void CreateUrl_ContainsRequiredParameters_UsesUtcPlus7AndIndependentSignature()
    {
        var gateway = CreateGateway();
        var url = gateway.CreatePaymentUrl(Request());
        var query = QueryHelpers.ParseQuery(new Uri(url).Query);
        Assert.Equal(14, query.Count);
        var expected = new Dictionary<string, string>
        {
            ["vnp_Amount"] = "15000000", ["vnp_Command"] = "pay",
            ["vnp_CreateDate"] = "20261207100000", ["vnp_ExpireDate"] = "20261207101000",
            ["vnp_CurrCode"] = "VND", ["vnp_IpAddr"] = "127.0.0.1", ["vnp_Locale"] = "vn",
            ["vnp_OrderInfo"] = "Thanh toan don hang BK123", ["vnp_OrderType"] = "other",
            ["vnp_ReturnUrl"] = "http://localhost:5173/payment/result?source=test&label=a b",
            ["vnp_TmnCode"] = "TESTCODE", ["vnp_TxnRef"] = TxnRef, ["vnp_Version"] = "2.1.0",
            ["vnp_SecureHash"] = RequestHash
        };
        Assert.Equal(expected.Keys.Order(StringComparer.Ordinal), query.Keys.Order(StringComparer.Ordinal));
        foreach (var (key, value) in expected) Assert.Equal(value, query[key].ToString());
        Assert.Contains("vnp_OrderInfo=Thanh+toan+don+hang+BK123", url);
        Assert.Contains("vnp_ReturnUrl=http%3A%2F%2Flocalhost%3A5173%2Fpayment%2Fresult%3Fsource%3Dtest%26label%3Da+b", url);
        Assert.DoesNotContain("%253A", url);
        var keys = new Uri(url).Query.TrimStart('?').Split('&').Select(x => x.Split('=')[0]).ToArray();
        Assert.Equal(keys[..^1].Order(StringComparer.Ordinal), keys[..^1]);
        Assert.Equal("vnp_SecureHash", keys[^1]);
    }

    [Fact]
    public void CreateUrl_IsCultureIndependentAndDeterministic()
    {
        var previous = CultureInfo.CurrentCulture;
        try
        {
            CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("ar-SA");
            var gateway = CreateGateway();
            var first = gateway.CreatePaymentUrl(Request());
            Assert.Equal(first, gateway.CreatePaymentUrl(Request()));
            Assert.Equal(RequestHash, QueryHelpers.ParseQuery(new Uri(first).Query)["vnp_SecureHash"]);
        }
        finally { CultureInfo.CurrentCulture = previous; }
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("4999")]
    [InlineData("5000.01")]
    [InlineData("10000000000")]
    [InlineData("79228162514264337593543950335")]
    public void CreateUrl_InvalidAmount_ThrowsBeforeFormatting(string amount)
        => Assert.Throws<ArgumentException>(() => CreateGateway().CreatePaymentUrl(
            Request() with { AmountVnd = decimal.Parse(amount, CultureInfo.InvariantCulture) }));

    [Theory]
    [InlineData(5000L)]
    [InlineData(9999999999L)]
    public void CreateUrl_AmountBoundaries_AreExact(long amount)
    {
        var url = CreateGateway().CreatePaymentUrl(Request() with { AmountVnd = amount });
        Assert.Equal(((decimal)amount * 100).ToString("0", CultureInfo.InvariantCulture),
            QueryHelpers.ParseQuery(new Uri(url).Query)["vnp_Amount"]);
    }

    [Theory]
    [InlineData("")]
    [InlineData("BK-123")]
    [InlineData("ĐH123")]
    [InlineData("12345678901234567890123456789012345678901234567890123456789012345")]
    public void CreateUrl_InvalidTxnRef_Throws(string txnRef)
        => Assert.Throws<ArgumentException>(() => CreateGateway().CreatePaymentUrl(Request() with { TxnRef = txnRef }));

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void VerifyCallback_IndependentGoldenVector_AcceptsBothHexCases(bool uppercase)
    {
        var query = Callback();
        query["vnp_SecureHash"] = uppercase ? CallbackHash.ToUpperInvariant() : CallbackHash;
        query["vnp_SecureHashType"] = "HmacSHA512";
        query["untrusted_extra"] = "not signed";
        var callback = CreateGateway().VerifyCallback(query);
        Assert.NotNull(callback);
        Assert.Equal(TxnRef, callback.TxnRef);
        Assert.Equal(150000m, callback.AmountVnd);
        Assert.Equal("123456789", callback.TransactionNo);
        Assert.True(callback.IsSuccess);
        Assert.DoesNotContain("SecureHash", callback.Raw);
        Assert.DoesNotContain("untrusted_extra", callback.Raw);
    }

    [Theory]
    [InlineData("vnp_Amount", "15000100")]
    [InlineData("vnp_TxnRef", "OTHER123")]
    [InlineData("vnp_ResponseCode", "24")]
    public void VerifyCallback_Tampering_ReturnsNull(string key, string value)
    {
        var query = Callback();
        query[key] = value;
        Assert.Null(CreateGateway().VerifyCallback(query));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("xyz")]
    [InlineData("00")]
    public void VerifyCallback_MissingOrMalformedHash_ReturnsNull(string? hash)
    {
        var query = Callback();
        if (hash is null) query.Remove("vnp_SecureHash");
        else query["vnp_SecureHash"] = hash;
        Assert.Null(CreateGateway().VerifyCallback(query));
        query["vnp_SecureHash"] = new string('z', 128);
        Assert.Null(CreateGateway().VerifyCallback(query));
    }

    [Theory]
    [InlineData("vnp_TmnCode", "OTHERCOD")]
    [InlineData("vnp_TxnRef", "bad-ref")]
    [InlineData("vnp_Amount", "15000001")]
    [InlineData("vnp_Amount", "1.5")]
    [InlineData("vnp_Amount", "-100")]
    [InlineData("vnp_Amount", "1000000000000")]
    [InlineData("vnp_Amount", "0")]
    [InlineData("vnp_ResponseCode", "yes")]
    [InlineData("vnp_TransactionStatus", "")]
    [InlineData("vnp_TransactionNo", "abc")]
    [InlineData("vnp_PayDate", "20261307100100")]
    public void VerifyCallback_SignedButInvalidData_ReturnsNull(string key, string value)
    {
        var query = Callback();
        query[key] = value;
        SignCallback(query);
        Assert.Null(CreateGateway().VerifyCallback(query));
    }

    [Theory]
    [InlineData("vnp_TmnCode")]
    [InlineData("vnp_TxnRef")]
    [InlineData("vnp_Amount")]
    [InlineData("vnp_ResponseCode")]
    [InlineData("vnp_TransactionStatus")]
    [InlineData("vnp_TransactionNo")]
    [InlineData("vnp_BankCode")]
    [InlineData("vnp_OrderInfo")]
    public void VerifyCallback_SignedButMissingRequiredField_ReturnsNull(string key)
    {
        var query = Callback();
        query.Remove(key);
        SignCallback(query);
        Assert.Null(CreateGateway().VerifyCallback(query));
    }

    [Theory]
    [InlineData("24", "02")]
    [InlineData("00", "02")]
    [InlineData("24", "00")]
    public void VerifyCallback_ValidFailedTransaction_IsNotSuccess(string responseCode, string status)
    {
        var query = Callback();
        query["vnp_ResponseCode"] = responseCode;
        query["vnp_TransactionStatus"] = status;
        SignCallback(query);
        var callback = CreateGateway().VerifyCallback(query);
        Assert.NotNull(callback);
        Assert.False(callback.IsSuccess);
    }

    private static VnPayGateway CreateGateway() => new(Options.Create(new VnPayOptions
    {
        TmnCode = "TESTCODE", HashSecret = Secret,
        PayUrl = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html",
        ReturnUrl = "http://localhost:5173/payment/result?source=test&label=a b"
    }));

    private static PaymentRequest Request() => new(TxnRef, 150000m, "BK123", "127.0.0.1", Created, Created.AddMinutes(10));

    private static Dictionary<string, string> Callback() => new(StringComparer.Ordinal)
    {
        ["vnp_Amount"] = "15000000", ["vnp_BankCode"] = "NCB",
        ["vnp_OrderInfo"] = "Thanh toan don hang BK123", ["vnp_PayDate"] = "20261207100100",
        ["vnp_ResponseCode"] = "00", ["vnp_TmnCode"] = "TESTCODE", ["vnp_TransactionNo"] = "123456789",
        ["vnp_TransactionStatus"] = "00", ["vnp_TxnRef"] = TxnRef, ["vnp_SecureHash"] = CallbackHash
    };

    // Helper test dùng HMAC trực tiếp cho các payload lỗi đã ký; golden vectors ở trên độc lập helper này.
    private static void SignCallback(Dictionary<string, string> query)
    {
        var data = string.Join("&", query.Where(x => x.Key.StartsWith("vnp_", StringComparison.Ordinal)
                && x.Key is not "vnp_SecureHash" and not "vnp_SecureHashType" && x.Value.Length > 0)
            .OrderBy(x => x.Key, StringComparer.Ordinal).Select(x => x.Key + "=" + WebUtility.UrlEncode(x.Value)));
        query["vnp_SecureHash"] = Convert.ToHexStringLower(
            HMACSHA512.HashData(Encoding.UTF8.GetBytes(Secret), Encoding.UTF8.GetBytes(data)));
    }
}
