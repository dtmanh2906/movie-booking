import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  MAX_MOVIE_URL_LENGTH,
  buildUpsertMovieRequest,
  isValidOptionalHttpUrl,
  isValidOptionalImageUrl,
  mapMovieDtoToUpsertRequest,
} from '../src/utils/adminHelpers.js';
import {
  isSafeRelativeImagePath,
  isValidImageUrl,
  normalizeSafeImageUrl,
  parseSafeTrailerUrl,
} from '../src/utils/movieHelpers.js';

test('Poster/Banner URL: chấp nhận đường dẫn ảnh nội bộ an toàn và URL tuyệt đối hợp lệ (đồng bộ adminHelpers và movieHelpers)', () => {
  const validOptionalEmptyCases = [null, undefined, '', '   '];
  for (const value of validOptionalEmptyCases) {
    assert.equal(isValidOptionalImageUrl(value), true, `Phải chấp nhận rỗng: ${JSON.stringify(value)}`);
    assert.equal(normalizeSafeImageUrl(value), null);
  }

  const validNonEmptyCases = [
    ['/posters/bau-troi-khong-tieng-vang.svg', '/posters/bau-troi-khong-tieng-vang.svg'],
    [' /images/movies/poster-1_2.jpg ', '/images/movies/poster-1_2.jpg'],
    [
      'https://cdn.example.com/banner.jpg?size=1200&name=a%20b',
      'https://cdn.example.com/banner.jpg?size=1200&name=a%20b',
    ],
    ['http://localhost:5173/posters/test.svg', 'http://localhost:5173/posters/test.svg'],
    ['http://localhost:3000/posters/test.svg', 'http://localhost:3000/posters/test.svg'],
    ['http://127.0.0.1:5080/posters/test.svg', 'http://127.0.0.1:5080/posters/test.svg'],
  ];

  for (const [input, expectedNormalized] of validNonEmptyCases) {
    assert.equal(isValidOptionalImageUrl(input), true, `adminHelpers phải chấp nhận: ${input}`);
    assert.equal(isValidImageUrl(input, { maxLength: MAX_MOVIE_URL_LENGTH }), true, `movieHelpers phải chấp nhận: ${input}`);
    assert.equal(normalizeSafeImageUrl(input, { maxLength: MAX_MOVIE_URL_LENGTH }), expectedNormalized);
  }

  // Giữ nguyên quy tắc bảo mật frontend: không nới lỏng HTTP ngoài localhost (tránh mixed content)
  assert.equal(isValidOptionalImageUrl('http://example.com/image.jpg'), false);
  assert.equal(isValidImageUrl('http://example.com/image.jpg'), false);
  assert.equal(normalizeSafeImageUrl('http://example.com/image.jpg'), null);
});

test('Poster/Banner URL: từ chối toàn bộ payload độc hại, traversal, encoding, control char, backslash và scheme nguy hiểm', () => {
  const invalidCases = [
    '//evil.example/image.svg',
    '///evil.example/image.svg',
    '/\\evil.example/image.svg',
    'https://example.com\\image.svg',
    '/posters/file.svg\n',
    '\t/posters/file.svg',
    '\t',
    '/posters/file\u007f.svg',
    '/posters/file\u0085.svg',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
    'file:///tmp/poster.svg',
    'ftp://example.com/poster.svg',
    'posters/file.svg',
    '/../file.svg',
    '/posters/./file.svg',
    '/posters/%2e%2e/file.svg',
    '/posters/%252e%252e/file.svg',
    '/%2f%2fevil.example/file.svg',
    '/posters/%5cfile.svg',
    '/posters/file.svg?redirect=//evil.example',
    '/posters/file.svg#fragment',
    '/posters//file.svg',
    '/',
    'https://user:password@example.com/image.svg',
    'https://user@example.com/image.svg',
    'https://example.com/%0d%0aimage.svg',
    'https://example.com/%5cimage.svg',
    'https://example.com/%7fimage.svg',
    'https://example.com/%c2%85image.svg',
  ];

  for (const value of invalidCases) {
    assert.equal(isValidOptionalImageUrl(value), false, `adminHelpers phải từ chối: ${JSON.stringify(value)}`);
    assert.equal(isValidImageUrl(value, { maxLength: MAX_MOVIE_URL_LENGTH }), false, `movieHelpers phải từ chối: ${JSON.stringify(value)}`);
    assert.equal(normalizeSafeImageUrl(value, { maxLength: MAX_MOVIE_URL_LENGTH }), null, `normalize phải trả null: ${JSON.stringify(value)}`);
  }

  assert.equal(isSafeRelativeImagePath('/posters/ok-1_2.svg'), true);
  assert.equal(isSafeRelativeImagePath('/posters/..'), false);
  assert.equal(isSafeRelativeImagePath('/'), false);
});

test('Poster/Banner URL: giữ giới hạn đúng 255 ký tự', () => {
  const exact255 = `/posters/${'a'.repeat(255 - '/posters/'.length - '.svg'.length)}.svg`;
  const over255 = `/posters/${'a'.repeat(250)}.svg`;

  assert.equal(exact255.length, 255);
  assert.ok(over255.length > 255);

  assert.equal(isValidOptionalImageUrl(exact255), true);
  assert.equal(normalizeSafeImageUrl(exact255, { maxLength: MAX_MOVIE_URL_LENGTH }), exact255);

  assert.equal(isValidOptionalImageUrl(over255), false);
  assert.equal(isValidImageUrl(over255, { maxLength: MAX_MOVIE_URL_LENGTH }), false);
  assert.equal(normalizeSafeImageUrl(over255, { maxLength: MAX_MOVIE_URL_LENGTH }), null);
});

test('TrailerUrl tách riêng khỏi ảnh: từ chối đường dẫn tương đối và giữ nguyên hành vi YouTube/HTTP(S)', () => {
  assert.equal(isValidOptionalHttpUrl('/posters/trailer.mp4'), false);
  assert.equal(isValidOptionalHttpUrl('//example.com/trailer.mp4'), false);
  assert.equal(isValidOptionalHttpUrl('javascript:alert(1)'), false);
  assert.equal(isValidOptionalHttpUrl('https://example.com/trailer.mp4'), true);
  assert.equal(isValidOptionalHttpUrl('http://example.com/trailer.mp4'), true);
  assert.equal(isValidOptionalHttpUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(isValidOptionalHttpUrl(`https://example.com/${'a'.repeat(250)}`), false);

  assert.equal(parseSafeTrailerUrl('/posters/trailer.mp4'), null);
  assert.equal(parseSafeTrailerUrl('//example.com/trailer.mp4'), null);
  assert.equal(parseSafeTrailerUrl('https://example.com/%0d%0atrailer.mp4'), null);
  assert.deepEqual(parseSafeTrailerUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), {
    externalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0',
  });
});

test('Tạo mới & chỉnh sửa phim: payload giữ nguyên đường dẫn ảnh tương đối, không chuyển thành localhost', () => {
  const created = buildUpsertMovieRequest({
    title: 'Hành Trình Sao Bắc',
    duration: 120,
    releaseDate: '2026-12-20',
    movieFormat: '2D',
    language: 'Tiếng Việt',
    ageRating: 'T13',
    posterUrl: ' /posters/hanh-trinh-sao-bac.svg ',
    bannerUrl: '/posters/bi-mat-nha-ga.svg',
    trailerUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    isShowing: true,
    genreIds: [1],
  });

  assert.equal(created.posterUrl, '/posters/hanh-trinh-sao-bac.svg');
  assert.equal(created.bannerUrl, '/posters/bi-mat-nha-ga.svg');
  assert.equal(created.trailerUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  const mapped = mapMovieDtoToUpsertRequest({
    id: 7,
    title: 'Bí Mật Nhà Ga',
    slug: 'bi-mat-nha-ga',
    duration: 110,
    releaseDate: '2026-12-21',
    movieFormat: 'IMAX',
    language: 'Tiếng Việt',
    ageRating: 'T16',
    posterUrl: '/posters/bi-mat-nha-ga.svg',
    bannerUrl: '/posters/ngay-hoi-robot.svg',
    trailerUrl: 'https://example.com/trailer.mp4',
    isShowing: true,
    genres: [{ id: 2, name: 'Action' }],
  });

  assert.equal(mapped.posterUrl, '/posters/bi-mat-nha-ga.svg');
  assert.equal(mapped.bannerUrl, '/posters/ngay-hoi-robot.svg');
  assert.doesNotMatch(mapped.posterUrl, /localhost:(3000|5173)/);
  assert.doesNotMatch(mapped.bannerUrl, /localhost:(3000|5173)/);
});

test('MovieFormDrawer tách riêng validator ảnh và trailer, có preview dùng normalizeSafeImageUrl', () => {
  const drawerSource = readFileSync(
    new URL('../src/components/admin/MovieFormDrawer.jsx', import.meta.url),
    'utf8'
  );

  assert.match(drawerSource, /name="posterUrl"[\s\S]*?validator:\s*validateOptionalImageUrl\('Poster'\)/);
  assert.match(drawerSource, /name="bannerUrl"[\s\S]*?validator:\s*validateOptionalImageUrl\('Banner'\)/);
  assert.match(drawerSource, /name="trailerUrl"[\s\S]*?validator:\s*validateOptionalTrailerUrl/);
  assert.match(drawerSource, /normalizeSafeImageUrl\(url,\s*\{\s*maxLength:\s*MAX_MOVIE_URL_LENGTH\s*\}\)/);
});
