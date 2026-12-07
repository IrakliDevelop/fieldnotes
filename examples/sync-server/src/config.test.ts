import { describe, expect, it } from 'vitest';
import { readConfig } from './config.js';

const TOKEN = 'a'.repeat(32);
const base = { ALLOWED_ORIGINS: 'https://app.example.com', SYNC_TOKEN: TOKEN };

describe('readConfig', () => {
  it('applies defaults when only the required variables are set', () => {
    expect(readConfig(base)).toEqual({
      port: 8080,
      allowedOrigins: ['https://app.example.com'],
      syncToken: TOKEN,
      redisUrl: undefined,
      healthPath: '/healthz',
      maxElementsPerRoom: undefined,
      clientAddressHeader: undefined,
    });
  });

  it('reads every optional variable', () => {
    expect(
      readConfig({
        ...base,
        PORT: '9000',
        REDIS_URL: 'redis://redis:6379',
        HEALTH_PATH: '/up',
        MAX_ELEMENTS_PER_ROOM: '5000',
        CLIENT_ADDRESS_HEADER: ' X-Real-IP ',
      }),
    ).toMatchObject({
      port: 9000,
      redisUrl: 'redis://redis:6379',
      healthPath: '/up',
      maxElementsPerRoom: 5000,
      clientAddressHeader: 'x-real-ip',
    });
  });

  it('splits and trims origins and drops empty entries', () => {
    const config = readConfig({ ...base, ALLOWED_ORIGINS: ' https://a.test , ,https://b.test,' });
    expect(config.allowedOrigins).toEqual(['https://a.test', 'https://b.test']);
  });

  it('treats an empty CLIENT_ADDRESS_HEADER as unset', () => {
    expect(readConfig({ ...base, CLIENT_ADDRESS_HEADER: ' ' }).clientAddressHeader).toBeUndefined();
  });

  it.each([
    ['ALLOWED_ORIGINS', { SYNC_TOKEN: TOKEN }],
    ['ALLOWED_ORIGINS', { ...base, ALLOWED_ORIGINS: ' , ' }],
    ['SYNC_TOKEN', { ALLOWED_ORIGINS: 'https://a.test' }],
    ['SYNC_TOKEN', { ...base, SYNC_TOKEN: 'a'.repeat(31) }],
    ['PORT', { ...base, PORT: '0' }],
    ['PORT', { ...base, PORT: '65536' }],
    ['PORT', { ...base, PORT: '80abc' }],
    ['PORT', { ...base, PORT: '8080.5' }],
    ['HEALTH_PATH', { ...base, HEALTH_PATH: 'healthz' }],
    ['MAX_ELEMENTS_PER_ROOM', { ...base, MAX_ELEMENTS_PER_ROOM: '0' }],
    ['MAX_ELEMENTS_PER_ROOM', { ...base, MAX_ELEMENTS_PER_ROOM: '-5' }],
    ['MAX_ELEMENTS_PER_ROOM', { ...base, MAX_ELEMENTS_PER_ROOM: '1e3' }],
  ])('rejects a missing or malformed %s', (name, env) => {
    expect(() => readConfig(env)).toThrow(name);
  });
});
