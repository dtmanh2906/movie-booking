using CinemaBooking.Application.Movies;

namespace CinemaBooking.Tests;

public class MovieImageUrlTests
{
    [Theory]
    [InlineData(null, true)]
    [InlineData("", true)]
    [InlineData("   ", true)]
    [InlineData("/posters/bau-troi-khong-tieng-vang.svg", true)]
    [InlineData(" /images/movies/poster-1_2.jpg ", true)]
    [InlineData("https://cdn.example.com/banner.jpg?size=1200&name=a%20b", true)]
    [InlineData("http://localhost:5173/posters/test.svg", true)]
    [InlineData("http://example.com/image.jpg", true)]
    [InlineData("//evil.example/image.svg", false)]
    [InlineData("///evil.example/image.svg", false)]
    [InlineData("/\\evil.example/image.svg", false)]
    [InlineData("https://example.com\\image.svg", false)]
    [InlineData("/posters/file.svg\n", false)]
    [InlineData("\t/posters/file.svg", false)]
    [InlineData("/posters/file\u007f.svg", false)]
    [InlineData("javascript:alert(1)", false)]
    [InlineData("data:image/svg+xml,<svg/>", false)]
    [InlineData("file:///tmp/poster.svg", false)]
    [InlineData("ftp://example.com/poster.svg", false)]
    [InlineData("posters/file.svg", false)]
    [InlineData("/../file.svg", false)]
    [InlineData("/posters/./file.svg", false)]
    [InlineData("/posters/%2e%2e/file.svg", false)]
    [InlineData("/posters/%252e%252e/file.svg", false)]
    [InlineData("/%2f%2fevil.example/file.svg", false)]
    [InlineData("/posters/%5cfile.svg", false)]
    [InlineData("/posters/file.svg?redirect=//evil.example", false)]
    [InlineData("/posters/file.svg#fragment", false)]
    [InlineData("/posters//file.svg", false)]
    [InlineData("/", false)]
    [InlineData("https://user:password@example.com/image.svg", false)]
    [InlineData("https://example.com/%0d%0aimage.svg", false)]
    [InlineData("https://example.com/%5cimage.svg", false)]
    public void ImageFields_OnlyAcceptSafePathsOrHttpUrls(string? value, bool expected)
    {
        var request = ValidRequest();
        request.PosterUrl = value;
        request.BannerUrl = value;
        var result = new UpsertMovieRequestValidator().Validate(request);
        Assert.Equal(expected, result.IsValid);
        if (!expected)
        {
            Assert.Contains(result.Errors, e => e.PropertyName == nameof(request.PosterUrl));
            Assert.Contains(result.Errors, e => e.PropertyName == nameof(request.BannerUrl));
        }
    }

    [Fact]
    public void ImageFields_Keep255CharacterLimit()
    {
        var request = ValidRequest();
        request.PosterUrl = request.BannerUrl = "/posters/" + new string('a', 250) + ".svg";
        var result = new UpsertMovieRequestValidator().Validate(request);
        Assert.Contains(result.Errors, e => e.PropertyName == nameof(request.PosterUrl));
        Assert.Contains(result.Errors, e => e.PropertyName == nameof(request.BannerUrl));
    }

    [Theory]
    [InlineData("/posters/trailer.mp4", false)]
    [InlineData("//example.com/trailer.mp4", false)]
    [InlineData("https://example.com/trailer.mp4", true)]
    [InlineData("http://example.com/trailer.mp4", true)]
    public void Trailer_StillRequiresAbsoluteHttpUrl(string value, bool expected)
    {
        var request = ValidRequest();
        request.TrailerUrl = value;
        Assert.Equal(expected, new UpsertMovieRequestValidator().Validate(request).IsValid);
    }

    internal static UpsertMovieRequest ValidRequest() => new()
    {
        Title = "Movie image regression " + Guid.NewGuid().ToString("N"),
        Duration = 100, ReleaseDate = new DateOnly(2026, 12, 1), GenreIds = [1]
    };
}
