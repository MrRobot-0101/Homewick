import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './api';
import { deviceLimitMessage, roundedWait } from './deviceLimit';

const limited = (data?: object) => new ApiRequestError(429, 'too_many_devices', 'from the server', { error: 'too_many_devices', message: 'from the server', ...data });

describe('the message when several new devices ask for approval close together', () => {
  it('is calm and specific without a wait', () => {
    expect(deviceLimitMessage(limited())).toBe('Too many new devices have asked for approval from this network in the last hour. Wait a little, then try again.');
  });

  it('gives a rounded wait when the server says when it resets', () => {
    expect(deviceLimitMessage(limited({ retryAfterSeconds: 1210 }))).toBe('Too many new devices have asked for approval from this network in the last hour. Wait about 20 minutes, then try again.');
  });

  it('rounds waits sensibly', () => {
    expect(roundedWait(20)).toBe('about a minute');
    expect(roundedWait(300)).toBe('about 5 minutes');
    expect(roundedWait(1560)).toBe('about 25 minutes');
    expect(roundedWait(3590)).toBe('about an hour');
  });

  it('leaves every other error alone', () => {
    expect(deviceLimitMessage(new ApiRequestError(429, 'too_many_requests', 'Too many requests are waiting. Try again later.'))).toBeNull();
    expect(deviceLimitMessage(new Error('x'))).toBeNull();
  });
});
