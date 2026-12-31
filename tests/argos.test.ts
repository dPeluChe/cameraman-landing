import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { argosEnvironment, argosRelease } from '../src/site/argos-release.mjs';

const sdk = vi.hoisted(() => ({ init: vi.fn(), notFound: vi.fn(), argosBeforeSend: vi.fn() }));
vi.mock('@argos/browser', () => sdk);
vi.mock('@sentry/browser', () => ({ init: vi.fn(), captureException: vi.fn() }));

const CONFIG = { dsn: 'https://key@argos.example.com/7', environment: 'production', isNotFound: false };

async function loadPage(navigatorProps: object, config: object | null = CONFIG) {
  const element = config && { dataset: { argos: JSON.stringify(config) } };
  vi.stubGlobal('navigator', navigatorProps);
  vi.stubGlobal('document', { querySelector: () => element });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout: vi.fn() });
  await import('../src/site/argos');
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe('argos on the page', () => {
  it('starts on a page with a config', async () => {
    await loadPage({ doNotTrack: null });
    expect(sdk.init).toHaveBeenCalledWith(expect.objectContaining({ dsn: CONFIG.dsn, environment: 'production' }));
    expect(sdk.notFound).not.toHaveBeenCalled();
  });

  // The privacy page promises these two.
  it.each([{ doNotTrack: '1' }, { globalPrivacyControl: true }])('does nothing for %o', async (signal) => {
    await loadPage(signal);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('does nothing without a config', async () => {
    await loadPage({}, null);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('reports the 404 page', async () => {
    await loadPage({}, { ...CONFIG, isNotFound: true });
    expect(sdk.notFound).toHaveBeenCalledOnce();
  });
});

describe('argos release and environment', () => {
  it('only a Vercel production deploy counts as production', () => {
    expect(argosEnvironment({ VERCEL_ENV: 'production' })).toBe('production');
    expect(argosEnvironment({ VERCEL_ENV: 'preview' })).toBe('staging');
    expect(argosEnvironment({})).toBe('development');
  });

  it('names the release after the app and the commit', () => {
    expect(argosRelease({ VERCEL_GIT_COMMIT_SHA: 'abcdef0123456789' })).toBe('landing@abcdef012345');
    expect(argosRelease({})).toBeUndefined();
  });
});
