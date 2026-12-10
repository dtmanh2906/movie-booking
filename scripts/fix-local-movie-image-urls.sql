/*
Chuẩn bị sửa URL ảnh cũ, KHÔNG tự chạy script trên database hiện tại.

1. Chạy preflight từ repo, chỉ đọc file/HTTP, không kết nối database:
   powershell -NoProfile -File .\scripts\Test-MovieImageFiles.ps1 -CheckHttp
   Manifest bên dưới gồm 18 file ảnh SVG (13 poster, 5 banner) đã đối chiếu frontend/public/posters và frontend/public/banners.
2. Mở script trong SSMS, chọn CinemaBookingDb. Giữ @Apply=0 để preview.
   Kiểm tra cả danh sách sẽ đổi và danh sách bỏ qua. Không dùng REPLACE toàn bảng.
3. Sao lưu database theo quy trình đang dùng. Điền @ExpectedFieldCount bằng số
   field preview (một phim có thể có hai field). @Apply=1, @Commit=0 là chạy thử
   UPDATE trong transaction rồi ROLLBACK. Mặc định không UPDATE.
4. Chỉ khi đã duyệt: @Apply=1, @Commit=1. Lưu resultset OldUrl/NewUrl và
   GuardedRollbackSql ra file riêng trước khi đóng cửa sổ kết quả.
5. Lỗi trước COMMIT tự rollback. Sau COMMIT, muốn khôi phục: mở
   GuardedRollbackSql đã lưu, chạy thử với ROLLBACK ở cuối, kiểm tra rồi mới
   đổi dòng đó thành COMMIT. Script khôi phục từ chối field đã bị sửa tiếp.

Chỉ đổi chính xác http://localhost:5173 + đường dẫn trong manifest, phân biệt
hoa/thường và độ dài. URL HTTPS bên ngoài, origin khác, query/fragment, file
không có trong manifest, URL tùy chỉnh và TrailerUrl đều không bị UPDATE.
Chạy lại sau khi commit: preview rỗng, không đổi URL đã tương đối.
*/
SET NOCOUNT ON;

SET XACT_ABORT ON;

IF DB_NAME() <> N'CinemaBookingDb'
    THROW 50000, N'Chỉ chạy thủ công trên database CinemaBookingDb đã xác nhận.', 1;

IF @@TRANCOUNT <> 0
    THROW 50000, N'Không chạy lồng trong transaction khác.', 1;

DECLARE @Apply AS BIT = 0;

DECLARE @Commit AS BIT = 0;

DECLARE @ExpectedFieldCount AS INT = NULL;

DECLARE @OldOrigin AS NVARCHAR (100) = N'http://localhost:5173';

DECLARE @KnownPaths TABLE (
    RelativeUrl NVARCHAR (255) COLLATE Latin1_General_100_BIN2 PRIMARY KEY);

INSERT  @KnownPaths (
    RelativeUrl
)
VALUES              (N'/posters/bau-troi-khong-tieng-vang.svg'),
                    (N'/posters/bi-mat-nha-ga.svg'),
                    (N'/posters/buc-anh-trong-tang-ham.svg'),
                    (N'/posters/chuyen-xe-buyt-so-19.svg'),
                    (N'/posters/dem-tren-doi-thong.svg'),
                    (N'/posters/duong-dua-cang-bien.svg'),
                    (N'/posters/hanh-trinh-sao-bac.svg'),
                    (N'/posters/loi-hua-mua-gio-bac.svg'),
                    (N'/posters/mat-ma-dai-duong.svg'),
                    (N'/posters/ngay-hoi-robot.svg'),
                    (N'/posters/thanh-pho-trong-mua.svg'),
                    (N'/posters/vung-xam-tin-hieu.svg'),
                    (N'/posters/xuong-banh-phep-thuat.svg'),
                    (N'/banners/bau-troi-khong-tieng-vang.svg'),
                    (N'/banners/dem-tren-doi-thong.svg'),
                    (N'/banners/duong-dua-cang-bien.svg'),
                    (N'/banners/hanh-trinh-sao-bac.svg'),
                    (N'/banners/mat-ma-dai-duong.svg');

DECLARE @Candidates TABLE (
    MovieId   INT            NOT NULL,
    Title     NVARCHAR (200) NOT NULL,
    FieldName NVARCHAR (20)  NOT NULL,
    OldUrl    NVARCHAR (255) NOT NULL,
    NewUrl    NVARCHAR (255) NOT NULL,
    PRIMARY KEY (MovieId, FieldName));

DECLARE @Changes TABLE (
    MovieId   INT            NOT NULL,
    FieldName NVARCHAR (20)  NOT NULL,
    OldUrl    NVARCHAR (255) NOT NULL,
    NewUrl    NVARCHAR (255) NOT NULL);

BEGIN TRY
    BEGIN TRANSACTION;
    -- Giữ khóa đến commit/rollback để không ghi đè thao tác sửa ảnh đồng thời.
    INSERT @Candidates (
        MovieId,
        Title,
        FieldName,
        OldUrl,
        NewUrl
    )
    SELECT m.Id,
           m.Title,
           images.FieldName,
           images.OldUrl,
           asset.RelativeUrl
    FROM   dbo.Movies AS m WITH (UPDLOCK, HOLDLOCK)
           CROSS APPLY (VALUES (N'PosterUrl', m.PosterUrl), (N'BannerUrl', m.BannerUrl)) AS images(FieldName, OldUrl)
           INNER JOIN
           @KnownPaths AS asset
           ON images.OldUrl COLLATE Latin1_General_100_BIN2 = @OldOrigin + asset.RelativeUrl
              AND DATALENGTH(images.OldUrl) = DATALENGTH(@OldOrigin + asset.RelativeUrl);
    -- Preview: số field khác với số phim khi cả poster/banner cùng cần đổi.
    SELECT   MovieId,
             Title,
             FieldName,
             OldUrl,
             NewUrl
    FROM     @Candidates
    ORDER BY MovieId, FieldName;
    SELECT COUNT(*) AS CandidateFieldCount,
           COUNT(DISTINCT MovieId) AS CandidateMovieCount
    FROM   @Candidates;
    -- URL cùng origin cũ nhưng chưa xác minh: chỉ báo để xem xét, không cập nhật.
    SELECT m.Id AS MovieId,
           images.FieldName,
           images.OldUrl AS SkippedUrl
    FROM   dbo.Movies AS m
           CROSS APPLY (VALUES (N'PosterUrl', m.PosterUrl), (N'BannerUrl', m.BannerUrl)) AS images(FieldName, OldUrl)
    WHERE  images.OldUrl COLLATE Latin1_General_100_BIN2 LIKE @OldOrigin + N'/%'
           AND NOT EXISTS (SELECT 1
                           FROM   @Candidates AS c
                           WHERE  c.MovieId = m.Id
                                  AND c.FieldName = images.FieldName);
    IF @Apply = 0
        BEGIN
            ROLLBACK;
            PRINT N'PREVIEW ONLY: không chạy UPDATE.';
            RETURN;
        END
    IF @ExpectedFieldCount IS NULL
       OR @ExpectedFieldCount <> (SELECT COUNT(*)
                                  FROM   @Candidates)
        THROW 50001, N'Số field chưa được duyệt hoặc đã thay đổi. Preview lại trước khi UPDATE.', 1;
    UPDATE m
    SET    PosterUrl = c.NewUrl
    OUTPUT inserted.Id, N'PosterUrl', deleted.PosterUrl, inserted.PosterUrl INTO @Changes
    FROM   dbo.Movies AS m
           INNER JOIN
           @Candidates AS c
           ON c.MovieId = m.Id
              AND c.FieldName = N'PosterUrl'
    WHERE  m.PosterUrl COLLATE Latin1_General_100_BIN2 = c.OldUrl COLLATE Latin1_General_100_BIN2
           AND DATALENGTH(m.PosterUrl) = DATALENGTH(c.OldUrl);
    UPDATE m
    SET    BannerUrl = c.NewUrl
    OUTPUT inserted.Id, N'BannerUrl', deleted.BannerUrl, inserted.BannerUrl INTO @Changes
    FROM   dbo.Movies AS m
           INNER JOIN
           @Candidates AS c
           ON c.MovieId = m.Id
              AND c.FieldName = N'BannerUrl'
    WHERE  m.BannerUrl COLLATE Latin1_General_100_BIN2 = c.OldUrl COLLATE Latin1_General_100_BIN2
           AND DATALENGTH(m.BannerUrl) = DATALENGTH(c.OldUrl);
    IF (SELECT COUNT(*)
        FROM   @Changes) <> @ExpectedFieldCount
        THROW 50001, N'Số field UPDATE không khớp preview; rollback toàn bộ.', 1;
    SELECT   MovieId,
             FieldName,
             OldUrl,
             NewUrl
    FROM     @Changes
    ORDER BY MovieId, FieldName;
    -- Lưu script khôi phục chính xác những field vừa đổi, không đổi ảnh tương đối có sẵn.
    DECLARE @NewLine AS NCHAR (2) = NCHAR(13) + NCHAR(10);
    DECLARE @RestoreStatements AS NVARCHAR (MAX);
    SELECT @RestoreStatements = STRING_AGG(CONVERT (NVARCHAR (MAX), N'UPDATE dbo.Movies SET ' + QUOTENAME(FieldName) + N' = N''' + REPLACE(OldUrl, N'''', N'''''') + N''' WHERE Id = ' + CONVERT (NVARCHAR (12), MovieId) + N' AND ' + QUOTENAME(FieldName) + N' COLLATE Latin1_General_100_BIN2 = N''' + REPLACE(NewUrl, N'''', N'''''') + N''' AND DATALENGTH(' + QUOTENAME(FieldName) + N') = DATALENGTH(N''' + REPLACE(NewUrl, N'''', N'''''') + N''');' + @NewLine + N'IF @@ROWCOUNT <> 1 THROW 50002, N''Field đã đổi sau repair; dừng khôi phục.'', 1;'), @NewLine) WITHIN GROUP (ORDER BY MovieId, FieldName)
    FROM   @Changes;
    SELECT N'USE [CinemaBookingDb];' + @NewLine + N'IF @@TRANCOUNT <> 0 THROW 50000, N''Không chạy lồng trong transaction khác.'', 1;' + @NewLine + N'SET XACT_ABORT ON; BEGIN TRY BEGIN TRANSACTION;' + @NewLine + COALESCE (@RestoreStatements, N'-- Không có field cần khôi phục.') + @NewLine + N'ROLLBACK TRANSACTION; -- Chỉ đổi thành COMMIT sau khi đã kiểm tra.' + @NewLine + N'END TRY BEGIN CATCH IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION; THROW; END CATCH;' AS GuardedRollbackSql;
    IF @Commit = 1
        BEGIN
            COMMIT TRANSACTION;
            PRINT N'COMMITTED: lưu kết quả OldUrl/NewUrl và GuardedRollbackSql để khôi phục có kiểm soát.';
        END
    ELSE
        BEGIN
            ROLLBACK;
            PRINT N'DRY RUN: đã ROLLBACK; database giữ nguyên.';
        END
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0
        ROLLBACK;
    THROW;
END CATCH