import { test, expect } from '@playwright/test';
import {
  themeHostFromUrl,
  isYouTubeHost,
  normalizeSiteThemes,
  isDarkColor,
} from '../../extension/shared/theme.js';

test('themeHostFromUrl: yalnız geçerli http/https alan adlarını döndürür', () => {
  expect(themeHostFromUrl('https://WWW.YouTube.com/watch?v=1')).toBe('www.youtube.com');
  expect(themeHostFromUrl('http://example.org:8080/a')).toBe('example.org');
  expect(themeHostFromUrl('chrome://extensions')).toBe('');
  expect(themeHostFromUrl('file:///c:/a.html')).toBe('');
  expect(themeHostFromUrl('')).toBe('');
});

test('isYouTubeHost: youtube.com ve alt alan adlarını tanır', () => {
  expect(isYouTubeHost('www.youtube.com')).toBe(true);
  expect(isYouTubeHost('music.youtube.com')).toBe(true);
  expect(isYouTubeHost('youtube.com')).toBe(true);
  expect(isYouTubeHost('notyoutube.com')).toBe(false);
});

test('normalizeSiteThemes: yalnız geçerli alan adı ve light/dark modlarını korur', () => {
  expect(normalizeSiteThemes(null)).toEqual({});
  expect(
    normalizeSiteThemes({
      'WWW.YouTube.com': 'light',
      'example.com': 'dark',
      'other.com': 'auto',
      'bad host': 'dark',
      'weird.com': 'sepia',
    }),
  ).toEqual({
    'www.youtube.com': 'light',
    'example.com': 'dark',
  });
});

test('isDarkColor: rgb/rgba parlaklığını doğru sınıflandırır', () => {
  expect(isDarkColor('rgb(15, 15, 15)')).toBe(true);
  expect(isDarkColor('rgb(255, 255, 255)')).toBe(false);
  expect(isDarkColor('rgba(0, 0, 0, 0)')).toBeNull();
  expect(isDarkColor('transparent')).toBeNull();
});
