import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { argosEnvironment, argosRelease } from '../src/site/argos-release.mjs';

const sdk = vi.hoisted(() => {
  const client = { collecting: () => sdk.measuring };
  let current: typeof client | undefined;
  return {
    measuring: false,
    init: vi.fn(() => (current = client)),
    reset: () => (current = undefined),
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

const storagePrototype = {
  getItem(this: Record<string, string>, key: string) {
    return this[key] ?? null;
  },
  setItem(this: Record<string, string>, key: string, value: string) {
    this[key] = value;
  },
  removeItem(this: Record<string, string>, key: string) {
    delete this[key];
  },
};
const fakeStorage = (stored: Record<string, string>) => Object.assign(Object.create(storagePrototype), stored);

const element = (extra: object = {}) => {
  let onClick = () => {};
  return {
    hidden: true,
    focus: vi.fn(),
    addEventListener: (_: string, run: () => void) => (onClick = run),
    click: () => onClick(),
    ...extra,
  };
};

interface Page {
  config?: object | null;
  stored?: Record<string, string>;
  navigatorProps?: object;
  windowProps?: object;
  /** For the real SDK, which reads globalThis. */
  globals?: object;
}

async function loadPage({ config = CONFIG, stored = {}, navigatorProps = {}, windowProps = {}, globals }: Page = {}) {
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
  const document = Object.assign(new EventTarget(), {
    title: 'Cameraman',
    visibilityState: 'visible',
    documentElement: { scrollHeight: 2000 },
    querySelector: (selector: string) => (selector.includes('change') ? change : config && notice),
  });
  vi.stubGlobal('document', document);
  if (globals) {
    for (const [name, value] of Object.entries({ localStorage: storage, sessionStorage, ...globals })) vi.stubGlobal(name, value);
  }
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

const require = createRequire(import.meta.url);

/** A new copy per page: Vitest does not reset packages, and the SDK remembers the page it counted. */
function realSdk() {
  const entry = require.resolve('@argos/browser');
  delete require.cache[entry];
  return require(entry);
}

beforeEach(() => {
  sdk.reset();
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
    expect(sdk.init).toHaveBeenCalledExactlyOnceWith(TRACKING);
    expect(sdk.init.mock.invocationCallOrder[0]).toBeLessThan(sdk.grantConsent.mock.invocationCallOrder[0]!);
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
    expect(sdk.init.mock.invocationCallOrder[0]).toBeLessThan(sdk.revokeConsent.mock.invocationCallOrder[0]!);
  });

  it('a later no is passed on and gives the focus back', async () => {
    const { notice, change, decline, title } = await loadPage({ stored: { 'argos.consent': 'granted' } });
    change.click();
    expect(notice.hidden).toBe(false);
    expect(title.focus).toHaveBeenCalledOnce();
    decline.click();
    expect(change.focus).toHaveBeenCalledOnce();
    expect(sdk.revokeConsent).toHaveBeenCalledOnce();
  });

  it.each([
    [{ doNotTrack: '1' }, {}],
    [{ doNotTrack: 'yes' }, {}],
    [{ globalPrivacyControl: true }, {}],
    [{}, { doNotTrack: '1' }],
  ])('navigator %o and window %o win over an earlier yes', async (navigatorProps, windowProps) => {
    const stored = { 'argos.consent': 'granted', theme: 'dark', ...IDS };
    const { notice, change, storage, sessionStorage } = await loadPage({ stored, navigatorProps, windowProps });
    expect([notice.hidden, change.hidden]).toEqual([true, true]);
    expect(sdk.init).not.toHaveBeenCalled();
    for (const kept of [storage, sessionStorage]) expect(Object.keys(kept)).toEqual(['argos.consent', 'theme']);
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

// The real SDK: what it stores and sends is what the privacy page promises.
describe('what reaches Argos and the storage', () => {
  let sent: string[][] = [];

  async function loadRealPage(stored: Record<string, string> = {}) {
    const browser = new EventTarget();
    const setItem = vi.spyOn(storagePrototype, 'setItem');
    vi.doMock('@argos/browser', realSdk);
    const page = await loadPage({
      stored,
      globals: {
        location: new URL('https://cameraman.dev/privacy'),
        addEventListener: browser.addEventListener.bind(browser),
        removeEventListener: browser.removeEventListener.bind(browser),
        fetch: (_url: string, { body }: { body: string }) => {
          const { events = [] } = JSON.parse(body) as { events?: { name: string }[] };
          sent.push(events.map(({ name }) => name));
          return Promise.resolve(new Response('{}', { status: 202 }));
        },
      },
    });
    const leave = async () => {
      browser.dispatchEvent(new Event('pagehide'));
      await vi.advanceTimersByTimeAsync(10_000);
    };
    const pageviews = () => sent.flat().filter((name) => name === 'pageview');
    return { ...page, leave, pageviews, setItem };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.doMock('@argos/browser', () => sdk);
  });

  it('nothing until there is an answer', async () => {
    const { leave, setItem } = await loadRealPage();
    await leave();
    expect(sent).toEqual([]);
    expect(setItem).not.toHaveBeenCalled();
  });

  it('a yes counts the page the visitor is on, once', async () => {
    const { accept, leave, pageviews, storage } = await loadRealPage();
    accept.click();
    await leave();
    expect(pageviews()).toHaveLength(1);
    expect(Object.keys(storage)).toContain('argos.visitor_id');
  });

  it('a yes from an earlier page counts this one, once', async () => {
    const { leave, pageviews } = await loadRealPage({ 'argos.consent': 'granted' });
    await leave();
    expect(pageviews()).toHaveLength(1);
  });

  it('a first no sends nothing and saves only the answer', async () => {
    const { decline, leave, storage } = await loadRealPage();
    decline.click();
    await leave();
    expect(sent).toEqual([]);
    expect({ ...storage }).toEqual({ 'argos.consent': 'denied' });
  });

  it('a first no wins over a yes saved meanwhile in another tab', async () => {
    const { decline, leave, storage } = await loadRealPage();
    const unsent = [{ event_id: 'e', event_time: new Date().toISOString(), name: 'pageview' }];
    Object.assign(storage, { ...IDS, 'argos.consent': 'granted', 'argos.outbox': JSON.stringify(unsent) });
    decline.click();
    await leave();
    expect(sent).toEqual([]);
    expect({ ...storage }).toEqual({ 'argos.consent': 'denied' });
  });

  it('a later no drops the page not sent yet and leaves only the answer', async () => {
    const { decline, leave, storage } = await loadRealPage({ 'argos.consent': 'granted', theme: 'dark' });
    expect(Object.keys(storage)).toContain('argos.visitor_id');
    decline.click();
    await leave();
    expect(sent.flat()).toEqual([]);
    expect({ ...storage }).toEqual({ 'argos.consent': 'denied', theme: 'dark' });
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
    sdk.reset();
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

  it('a no in another tab drops the errors kept in this one', async () => {
    const { listeners, idle } = await loadPage({ stored: { 'argos.consent': 'granted' } });
    listeners.error!({ error: 'before the no' });
    listeners.storage!({ key: 'argos.consent', newValue: 'denied' });
    listeners.storage!({ key: 'argos.consent', newValue: 'granted' });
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
