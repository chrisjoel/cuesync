import { describe, expect, it } from 'vitest';
import { frameCap, maxCharge } from './data';
import { streamProvider } from './stream';

describe('race pricing', () => {
  it('caps a race to 5 at 9 frames and 3600 FCFA', () => {
    expect(frameCap('r5')).toBe(9);
    expect(maxCharge('r5')).toBe(3600);
    expect(frameCap('r3')).toBe(5);
    expect(maxCharge('r4')).toBe(2800);
    expect(maxCharge('open')).toBeNull();
  });
});

describe('streamProvider', () => {
  it('accepts Facebook and YouTube https links only', () => {
    expect(streamProvider('https://www.facebook.com/essosrackandroll')).toBe('facebook');
    expect(streamProvider('https://youtu.be/abc123')).toBe('youtube');
    expect(streamProvider('https://www.youtube.com/watch?v=abc')).toBe('youtube');
    expect(streamProvider('https://www.tiktok.com/@fecabi/live')).toBe('tiktok');
  });

  it('rejects other sites, http, and lookalike hosts', () => {
    expect(streamProvider('http://www.facebook.com/live')).toBeNull();
    expect(streamProvider('https://facebook.com.evil.test/live')).toBeNull();
    expect(streamProvider('https://evilfacebook.com/live')).toBeNull();
    expect(streamProvider('https://tiktok.com.evil.test/live')).toBeNull();
    expect(streamProvider('javascript:alert(1)')).toBeNull();
    expect(streamProvider('https://user:pass@youtube.com/watch')).toBeNull();
    expect(streamProvider('not a url')).toBeNull();
  });
});
