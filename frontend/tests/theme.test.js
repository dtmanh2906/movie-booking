import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { readThemePreference } from '../src/utils/themePreference.js';
import { getAntdTheme } from '../src/styles/themeConfig.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const buttonCss = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

for (const [saved, systemDark, expected] of [
  ['light', true, 'light'], ['dark', false, 'dark'],
  ['system', true, 'dark'], ['system', false, 'light'],
  [null, true, 'dark'], ['invalid', false, 'light'],
]) {
  test(`Theme trước React: lưu ${saved}, hệ thống ${systemDark ? 'tối' : 'sáng'}`, () => {
    const attrs = {};
    const style = {};
    runInNewContext(bootstrap, {
      localStorage: { getItem: (key) => key === 'theme' ? saved : null },
      window: { matchMedia: () => ({ matches: systemDark }) },
      document: { documentElement: { setAttribute: (key, value) => { attrs[key] = value; }, style } },
    });
    assert.equal(attrs['data-theme'], expected);
    assert.equal(style.colorScheme, expected);
  });
}

test('Bộ nhớ bị chặn vẫn áp dụng theme hệ thống trước React', () => {
  const attrs = {};
  runInNewContext(bootstrap, {
    localStorage: { getItem: () => { throw new Error('Storage blocked'); } },
    window: { matchMedia: () => ({ matches: true }) },
    document: { documentElement: { setAttribute: (key, value) => { attrs[key] = value; }, style: {} } },
  });
  assert.equal(attrs['data-theme'], 'dark');
});

for (const [current, previous, expected] of [
  [null, 'dark', 'dark'], [null, 'light', 'light'], ['invalid', 'light', 'light'],
  ['invalid', 'dark', 'dark'], ['light', 'dark', 'light'], ['system', 'dark', 'system'],
  [null, 'invalid', 'system'],
]) {
  test(`Tương thích theme cũ: ${current}/${previous} -> ${expected}, bootstrap và Context nhất quán`, () => {
    const attrs = {};
    const storage = { getItem: (key) => key === 'theme' ? current : previous };
    assert.equal(readThemePreference(storage), expected);
    runInNewContext(bootstrap, {
      localStorage: storage, window: { matchMedia: () => ({ matches: true }) },
      document: { documentElement: { setAttribute: (key, value) => { attrs[key] = value; }, style: {} } },
    });
    assert.equal(attrs['data-theme'], expected === 'system' ? 'dark' : expected);
  });
}

test('Đọc theme Context an toàn khi storage bị chặn', () => {
  assert.equal(readThemePreference({ getItem: () => { throw new Error('Blocked'); } }), 'system');
});

function rgb(value) {
  if (value.startsWith('#')) return [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
  return value.match(/[\d.]+/g).map(Number);
}
function luminance(color) {
  return color.map((channel) => channel / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}
function ratio(a, b) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

for (const mode of ['light', 'dark']) {
  test(`Tương phản chữ/ghế/trạng thái trên token ${mode} đạt 4.5:1`, () => {
    const block = css.match(new RegExp(`:root\\[data-theme='${mode}'\\]\\s*\\{([\\s\\S]*?)\\}`))[1];
    const tokens = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
    const check = (fg, bg) => assert.ok(ratio(rgb(tokens[fg]), rgb(tokens[bg])) >= 4.5, `${fg} / ${bg}`);
    for (const surface of ['base', 'surface', 'elevated']) {
      for (const text of ['primary', 'secondary', 'muted']) check(`color-text-${text}`, `color-bg-${surface}`);
    }
    for (const seat of ['available', 'vip', 'couple', 'selected', 'held', 'sold']) check(`seat-${seat}-text`, `seat-${seat}-bg`);
    const bg = rgb(tokens['booking-paid-bg']);
    const surface = rgb(tokens['color-bg-surface']);
    const composite = surface.map((channel, index) => bg[index] * bg[3] + channel * (1 - bg[3]));
    assert.ok(ratio(rgb(tokens['booking-paid-text']), composite) >= 4.5);
  });

  test(`Màu hover secondary và chữ primary từ CSS thực tế ${mode} đạt 4.5:1`, () => {
    const block = css.match(new RegExp(`:root\\[data-theme='${mode}'\\]\\s*\\{([\\s\\S]*?)\\}`))[1];
    const tokens = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
    const readButton = (selector) => {
      const start = buttonCss.indexOf(`${selector} {`);
      assert.ok(start >= 0, selector);
      const declarations = buttonCss.slice(start, buttonCss.indexOf('}', start));
      return ['color', 'background-color'].map((property) => {
        const match = declarations.match(new RegExp(`(?:^|[;\\n])\\s*${property}:\\s*var\\(--([\\w-]+)\\)`));
        // Secondary khi active kế thừa nền hover nếu đang trỏ chuột.
        const token = match ? match[1] : 'color-primary-soft';
        return rgb(tokens[token]);
      });
    };
    const selectors = ['.mb-btn--secondary:hover:not(:disabled)', '.mb-btn--secondary:active:not(:disabled)', '.mb-btn--primary',
      '.mb-btn--primary:hover:not(:disabled)', '.mb-btn--primary:active:not(:disabled)'];
    for (const selector of selectors) {
      const [fg, bg] = readButton(selector);
      for (const surfaceName of ['base', 'surface', 'elevated']) {
        const surface = rgb(tokens[`color-bg-${surfaceName}`]);
        const composite = bg.length === 4 ? surface.map((channel, index) => bg[index] * bg[3] + channel * (1 - bg[3])) : bg;
        assert.ok(ratio(fg, composite) >= 4.5, `${selector} / ${surfaceName}: ${ratio(fg, composite)}`);
      }
    }
  });

  test(`Tương phản hover/active nút Ant Design default và màu primary trong ${mode} đạt 4.5:1`, () => {
    const config = getAntdTheme(mode);
    const { token, components } = config;
    const btn = components.Button;
    const hoverColor = btn.defaultHoverColor ?? token.colorPrimaryHover;
    const hoverBg = btn.defaultHoverBg ?? token.colorBgContainer;
    const activeColor = btn.defaultActiveColor ?? token.colorPrimaryActive;
    const activeBg = btn.defaultActiveBg ?? token.colorBgContainer;

    assert.ok(ratio(rgb(hoverColor), rgb(hoverBg)) >= 4.5, `${mode} default hover: ${hoverColor} / ${hoverBg}`);
    assert.ok(ratio(rgb(activeColor), rgb(activeBg)) >= 4.5, `${mode} default active: ${activeColor} / ${activeBg}`);
    assert.ok(ratio(rgb('#FFFFFF'), rgb(token.colorPrimary)) >= 4.5, `${mode} primary: #FFFFFF / ${token.colorPrimary}`);
    assert.ok(ratio(rgb('#FFFFFF'), rgb(token.colorPrimaryHover)) >= 4.5, `${mode} primary hover: #FFFFFF / ${token.colorPrimaryHover}`);
    assert.ok(ratio(rgb('#FFFFFF'), rgb(token.colorPrimaryActive)) >= 4.5, `${mode} primary active: #FFFFFF / ${token.colorPrimaryActive}`);

    if (mode === 'light') {
      assert.equal(btn.defaultHoverColor, undefined);
      assert.equal(token.colorPrimary, '#D90813');
    } else {
      assert.equal(token.colorPrimary, '#E50914');
    }
  });
}
