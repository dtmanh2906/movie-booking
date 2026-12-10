using System;
using FluentValidation;

namespace CinemaBooking.Application.Movies;

public class UpsertMovieRequestValidator
    : AbstractValidator<UpsertMovieRequest>
{
    public UpsertMovieRequestValidator()
    {
        RuleFor(x => x.Title)
            .NotEmpty()
            .WithMessage("Tên phim không được để trống.")
            .MaximumLength(200)
            .WithMessage("Tên phim tối đa 200 ký tự.");

        RuleFor(x => x.Description)
            .MaximumLength(2000)
            .WithMessage("Mô tả tối đa 2000 ký tự.");

        RuleFor(x => x.Director)
            .MaximumLength(100)
            .WithMessage("Tên đạo diễn tối đa 100 ký tự.");

        RuleFor(x => x.Actors)
            .MaximumLength(500)
            .WithMessage("Danh sách diễn viên tối đa 500 ký tự.");

        RuleFor(x => x.Duration)
            .InclusiveBetween(1, 500)
            .WithMessage("Thời lượng phải từ 1 đến 500 phút.");

        RuleFor(x => x.ReleaseDate)
            .NotEqual(default(DateOnly))
            .WithMessage("Ngày khởi chiếu không hợp lệ.");

        RuleFor(x => x.MovieFormat)
            .NotEmpty()
            .MaximumLength(50);

        RuleFor(x => x.Language)
            .NotEmpty()
            .MaximumLength(50);

        RuleFor(x => x.AgeRating)
            .IsInEnum()
            .WithMessage("Nhãn độ tuổi không hợp lệ.");

        RuleFor(x => x.GenreIds)
            .NotEmpty()
            .WithMessage("Phải chọn ít nhất một thể loại.");

        RuleFor(x => x.BannerUrl)
            .MaximumLength(255)
            .Must(BeEmptyOrSafeImageUrl)
            .WithMessage("Banner phải là URL http/https hoặc đường dẫn ảnh nội bộ an toàn bắt đầu bằng /.");

        RuleFor(x => x.PosterUrl)
            .MaximumLength(255)
            .Must(BeEmptyOrSafeImageUrl)
            .WithMessage("Poster phải là URL http/https hoặc đường dẫn ảnh nội bộ an toàn bắt đầu bằng /.");

        RuleFor(x => x.TrailerUrl)
            .MaximumLength(255)
            .Must(BeEmptyOrHttpUrl)
            .WithMessage("Trailer phải là đường dẫn http hoặc https hợp lệ.");
    }

    private static bool BeEmptyOrSafeImageUrl(string? value)
    {
        if (value is null)
            return true;

        // Kiểm tra trước Trim để không bỏ qua ký tự điều khiển ở hai đầu URL.
        if (HasUnsafeCharacters(value))
            return false;

        if (string.IsNullOrWhiteSpace(value))
            return true;

        var trimmed = value.Trim();
        if (trimmed.StartsWith('/'))
        {
            // Đường dẫn asset thuần: không //, traversal, percent-encoding, query hay fragment.
            return trimmed[1..].Split('/').All(segment =>
                segment.Length > 0 && segment is not "." and not ".."
                && segment.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.'));
        }

        return !HasUnsafeCharacters(Uri.UnescapeDataString(trimmed))
            && Uri.TryCreate(trimmed, UriKind.Absolute, out var uri)
            && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps)
            && !string.IsNullOrEmpty(uri.Host)
            && string.IsNullOrEmpty(uri.UserInfo);
    }

    private static bool HasUnsafeCharacters(string value)
        => value.Any(c => char.IsControl(c) || c == '\\');

    // Chỉ chấp nhận URL http hoặc https
    private static bool BeEmptyOrHttpUrl(string? value)
    {
        return string.IsNullOrWhiteSpace(value)
            || (Uri.TryCreate(value, UriKind.Absolute, out var uri)
                && (uri.Scheme == Uri.UriSchemeHttp
                    || uri.Scheme == Uri.UriSchemeHttps));
    }
}
