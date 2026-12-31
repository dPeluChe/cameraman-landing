import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { argosEnvironment, argosRelease } from '../src/site/argos-release.mjs';

const sdk = vi.hoisted(() => {
  const client = { collecting: () => sdk.measuring };
  let current: typeof client | undefined;
  return {
    measuring: false,
    init: vi.fn(() => (current = client)),
    close: vi.fn(() => (current = undefined)),
    getClient: () => current,
    grantConsent: vi.fn(() => (sdk.measuring = true)),
    revokeConsent: vi.fn(() => (sdk.measuring = false)),
    notFound: vi.fn(),
    argosBeforeSend: vi.fn((event: object) => event),
  };
});
const sentry = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock('@argos/browser', () => sdk);
vi.mock('@sentry/browser', () => sentry);

const CONFIG = { dsn: 'https://key@argos.example.com/7', environment: 'production', isNotFound: false };
const TRACKING = expect.objectContaining({ dsn: CONFIG.dsn, environment: 'production', autoPageviews: true });
const IDS = { 'argos.anon_id': 'a', 'argos.outbox': '[]' };

const fakeStorage = (stored: Record<string, string>) =>
  Object.assign(
    Object.create({
      getItem(this: Record<string, string>, key: string) {
        return this[key] ?? null;
      },
      removeItem(this: Record<string, string>, key: string) {
        delete this[key];
      },
    }),
    stored,
  );

const element = (extra: object = {}) => {
  let onClick = () => {};
  return { hidden: true, focus: vi.fn(), addEventListener: (_: string, run: () => void) => (onClick = run), click: () => onClick(), ...extra };
};

interface Page {
  config?: object | null;
  stored?: Record<string, string>;
  navigatorProps?: object;
  windowProps?: object;
}

async function loadPage({ config = CONFIG, stored = {}, navigatorProps = {}, windowProps = {} }: Page = {}) {
  sdk.measuring = stored['argos.consent'] === 'granted';
  const [accept, decline, change, title] = [element(), element(), element(), element()];
  const notice = element({
    dataset: { argos: JSON.stringify(config) },
    querySelector: (selector: string) => (selector.includes('accept') ? accept : selector.includes('decline') ? decline : title),
  });
  const storage = fakeStorage(stored);
  const sessionStorage = fakeStorage(stored);
  const listeners: Record<string, (event: object) => void> = {};
  let onIdle = () => {};
  vi.stubGlobal('navigator', navigatorProps);
  vi.stubGlobal('document', {
    querySelector: (selector: string) => (selector.includes('change') ? change : config && notice),
  });
  vi.stubGlobal('window', {
    localStorage: storage,
    sessionStorage,
    addEventListener: (type: string, run: (event: object) => void) => (listeners[type] = run),
    removeEventListener: (type: string) => delete listeners[type],
    setTimeout: (run: () => void) => (onIdle = run),
    ...windowProps,
  });
  await import('../src/site/argos');
  const idle = async () => {
    onIdle();
    await vi.dynamicImportSettled();
  };
  return { notice, accept, decline, change, title, storage, sessionStorage, listeners, idle };
}

beforeEach(() => {
  sdk.close();
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

// The privacy page promises all of this.
describe('argos asks first', () => {
  it('shows the notice and does not even start until there is an answer', async () => {
    const { notice, title } = await loadPage();
    expect(notice.hidden).toBe(false);
    expect(title.focus).not.toHaveBeenCalled();
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('counts this page once the visitor accepts', async () => {
    const { notice, accept } = await loadPage();
    accept.click();
    expect(notice.hidden).toBe(true);
    expect(sdk.init).toHaveBeenLastCalledWith(TRACKING);
    expect(sdk.grantConsent.mock.invocationCallOrder[0]).toBeLessThan(sdk.init.mock.invocationCallOrder.at(-1)!);
  });

  // A second start would lose what the first one took from the outbox.
  it('starts once and does not ask again after a yes', async () => {
    const { notice } = await loadPage({ stored: { 'argos.consent': 'granted' } });
    expect(notice.hidden).toBe(true);
    expect(sdk.init).toHaveBeenCalledOnce();
    expect(sdk.init).toHaveBeenCalledWith(TRACKING);
  });

  it('neither asks nor starts after a no', async () => {
    const { notice, storage } = await loadPage({ stored: { 'argos.consent': 'denied', ...IDS } });
    expect(notice.hidden).toBe(true);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(Object.keys(storage)).toEqual(['argos.consent']);
  });

  it('saves a first no', async () => {
    const { decline, change } = await loadPage();
    decline.click();
    expect(change.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(sdk.init).not.toHaveBeenCalledWith(TRACKING);
    expect(sdk.init.mock.invocationCallOrder[0]).toBeLessThan(sdk.revokeConsent.mock.invocationCallOrder[0]!);
  });

  it('a no here wins over a yes saved meanwhile in another tab', async () => {
    const { decline, storage } = await loadPage();
    storage['argos.consent'] = 'granted';
    let answerAtStart: string | null = 'not started';
    sdk.init.mockImplementationOnce(() => {
      answerAtStart = storage.getItem('argos.consent');
      return { collecting: () => false };
    });
    decline.click();
    expect(answerAtStart).toBeNull();
  });

  it('a later no removes the IDs, keeps the answer and gives the focus back', async () => {
    const stored = { 'argos.consent': 'granted', theme: 'dark', ...IDS };
    const { notice, change, decline, title, storage, sessionStorage } = await loadPage({ stored });
    change.click();
    expect(notice.hidden).toBe(false);
    expect(title.focus).toHaveBeenCalledOnce();
    decline.click();
    expect(change.focus).toHaveBeenCalledOnce();
    expect(sdk.revokeConsent.mock.invocationCallOrder[0]).toBeLessThan(sdk.close.mock.invocationCallOrder[0]!);
    expect(Object.keys(storage)).toEqual(['argos.consent', 'theme']);
    expect(Object.keys(sessionStorage)).toEqual(['argos.consent', 'theme']);
  });

  it.each([
    [{ doNotTrack: '1' }, {}],
    [{ doNotTrack: 'yes' }, {}],
    [{ globalPrivacyControl: true }, {}],
    [{}, { doNotTrack: '1' }],
  ])('navigator %o and window %o win over an earlier yes', async (navigatorProps, windowProps) => {
    const stored = { 'argos.consent': 'granted', ...IDS };
    const { notice, change, storage } = await loadPage({ stored, navigatorProps, windowProps });
    expect([notice.hidden, change.hidden]).toEqual([true, true]);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(Object.keys(storage)).toEqual(['argos.consent']);
  });

  it('works with blocked storage', async () => {
    const { notice, decline } = await loadPage({ windowProps: { localStorage: undefined, sessionStorage: undefined } });
    expect(notice.hidden).toBe(false);
    decline.click();
    expect(notice.hidden).toBe(true);
  });

  it('does nothing without a config', async () => {
    await loadPage({ config: null });
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it('reports the 404 page', async () => {
    await loadPage({ config: { ...CONFIG, isNotFound: true }, stored: { 'argos.consent': 'granted' } });
    expect(sdk.notFound).toHaveBeenCalledOnce();
  });
});

describe('argos errors follow the answer', () => {
  it('sends the ones from before Sentry was up, and reports no drops', async () => {
    const { listeners, idle } = await loadPage({ stored: { 'argos.consent': 'granted' } });
    listeners.error!({ error: 'early' });
    await idle();
    expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith('early');
    expect(sentry.init).toHaveBeenCalledWith(expect.objectContaining({ sendClientReports: false }));
    const { beforeSend } = sentry.init.mock.calls[0]![0];
    expect(beforeSend({})).toEqual({});
    sdk.close();
    expect(beforeSend({})).toBeNull();
  });

  it('a no before Sentry is up keeps it from starting', async () => {
    const { listeners, decline, idle } = await loadPage({ stored: { 'argos.consent': 'granted' } });
    listeners.error!({ error: 'early' });
    decline.click();
    await idle();
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('yes, no and yes again sends only what came after the last yes', async () => {
    const { listeners, accept, decline, idle } = await loadPage({ stored: { 'argos.consent': 'granted' } });
    listeners.error!({ error: 'before the no' });
    decline.click();
    listeners.error!({ error: 'after the no' });
    accept.click();
    listeners.error!({ error: 'after the yes' });
    await idle();
    expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith('after the yes');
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
