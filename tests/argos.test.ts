import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { argosEnvironment, argosRelease } from '../src/site/argos-release.mjs';

const sdk = vi.hoisted(() => ({
  answer: 'unknown',
  init: vi.fn(() => ({ consentState: () => sdk.answer })),
  close: vi.fn(),
  getClient: vi.fn(),
  grantConsent: vi.fn(),
  revokeConsent: vi.fn(),
  notFound: vi.fn(),
  argosBeforeSend: vi.fn(),
}));
vi.mock('@argos/browser', () => sdk);
vi.mock('@sentry/browser', () => ({ init: vi.fn(), captureException: vi.fn() }));

const CONFIG = { dsn: 'https://key@argos.example.com/7', environment: 'production', isNotFound: false };
const TRACKING = expect.objectContaining({ dsn: CONFIG.dsn, environment: 'production', autoPageviews: true });

async function loadPage(answer: string, { config = CONFIG as object | null, stored = {} as Record<string, string> } = {}) {
  sdk.answer = answer;
  const clicks: Record<string, () => void> = {};
  const button = (name: string) => ({ addEventListener: (_: string, run: () => void) => (clicks[name] = run) });
  const notice = {
    hidden: true,
    dataset: { argos: JSON.stringify(config) },
    querySelector: (selector: string) =>
      selector.includes('accept') ? button('accept') : selector.includes('decline') ? button('decline') : { focus: vi.fn() },
  };
  vi.stubGlobal('document', {
    querySelector: (selector: string) => (selector.includes('change') ? button('change') : config && notice),
  });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout: vi.fn() });
  const storage = Object.assign(Object.create({ removeItem: (key: string) => delete storage[key] }), stored);
  vi.stubGlobal('localStorage', storage);
  await import('../src/site/argos');
  return { notice, clicks, storage };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

// The privacy page promises all of this.
describe('argos asks first', () => {
  it('shows the notice and tracks nothing until there is an answer', async () => {
    const { notice } = await loadPage('unknown');
    expect(notice.hidden).toBe(false);
    expect(sdk.init).toHaveBeenCalledOnce();
    expect(sdk.init).toHaveBeenCalledWith(expect.objectContaining({ requireConsent: true }));
    expect(sdk.init).not.toHaveBeenCalledWith(TRACKING);
  });

  it('counts this page once the visitor accepts', async () => {
    const { notice, clicks } = await loadPage('unknown');
    clicks.accept!();
    expect(notice.hidden).toBe(true);
    expect(sdk.init).toHaveBeenLastCalledWith(TRACKING);
    expect(sdk.grantConsent.mock.invocationCallOrder[0]).toBeLessThan(sdk.init.mock.invocationCallOrder.at(-1)!);
  });

  it('does not ask again after a yes', async () => {
    const { notice } = await loadPage('granted');
    expect(notice.hidden).toBe(true);
    expect(sdk.init).toHaveBeenLastCalledWith(TRACKING);
  });

  // Do Not Track and Global Privacy Control arrive as this same answer.
  it('neither asks nor tracks after a no', async () => {
    const { notice } = await loadPage('denied');
    expect(notice.hidden).toBe(true);
    expect(sdk.init).not.toHaveBeenCalledWith(TRACKING);
  });

  it('a later no removes the IDs and keeps the answer', async () => {
    const stored = { 'argos.anon_id': 'a', 'argos.outbox': '[]', 'argos.consent': 'denied', theme: 'dark' };
    const { notice, clicks, storage } = await loadPage('granted', { stored });
    clicks.change!();
    expect(notice.hidden).toBe(false);
    clicks.decline!();
    expect(sdk.revokeConsent.mock.invocationCallOrder[0]).toBeLessThan(sdk.close.mock.invocationCallOrder[0]!);
    expect(Object.keys(storage)).toEqual(['argos.consent', 'theme']);
  });

  it('does nothing without a config', async () => {
    await loadPage('unknown', { config: null });
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('reports the 404 page', async () => {
    await loadPage('granted', { config: { ...CONFIG, isNotFound: true } });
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
