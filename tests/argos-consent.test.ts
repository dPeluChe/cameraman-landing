import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The real SDK, unlike argos.test.ts: what it stores and sends is what the privacy page promises.
vi.mock('@sentry/browser', () => ({ init: vi.fn(), captureException: vi.fn() }));

const require = createRequire(import.meta.url);

/** Vitest does not reset packages, and the SDK remembers the page it counted. */
function freshSdk() {
  const entry = require.resolve('@argos/browser');
  delete require.cache[entry];
  return require(entry);
}

const CONFIG = { dsn: 'https://key@argos.example.com/7', environment: 'production', isNotFound: false };

class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key: string, value: string) {
    writes.push(key);
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}

let writes: string[] = [];
let storage: FakeStorage;
let sent: { url: string; names: string[] }[] = [];

const button = () => {
  let onClick = () => {};
  return { hidden: true, focus: () => {}, addEventListener: (_: string, run: () => void) => (onClick = run), click: () => onClick() };
};

async function loadPage(stored: Record<string, string> = {}) {
  Object.assign(storage, stored);
  const page = new EventTarget();
  const [accept, decline, change] = [button(), button(), button()];
  const notice = {
    ...button(),
    dataset: { argos: JSON.stringify(CONFIG) },
    querySelector: (selector: string) => (selector.includes('accept') ? accept : selector.includes('decline') ? decline : button()),
  };
  const document = Object.assign(new EventTarget(), {
    title: 'Cameraman',
    referrer: '',
    visibilityState: 'visible',
    documentElement: { scrollHeight: 2000 },
    querySelector: (selector: string) => (selector.includes('change') ? change : notice),
  });
  const globals = {
    localStorage: storage,
    sessionStorage: new FakeStorage(),
    location: new URL('https://cameraman.dev/privacy'),
    document,
    navigator: {},
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
    fetch: (url: string, { body }: { body: string }) => {
      const { events = [] } = JSON.parse(body) as { events?: { name: string }[] };
      sent.push({ url, names: events.map(({ name }) => name) });
      return Promise.resolve(new Response('{}', { status: 202 }));
    },
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  vi.stubGlobal('window', { ...globals, setTimeout: () => 0 });
  vi.doMock('@argos/browser', freshSdk);
  await import('../src/site/argos');
  const leave = async () => {
    page.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(10_000);
  };
  return { accept, decline, leave };
}

const keys = () => Object.keys(storage).filter((key) => key.startsWith('argos.'));
const names = () => sent.flatMap((request) => request.names);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  storage = new FakeStorage();
  sent = [];
  writes = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what reaches Argos and the storage', () => {
  it('nothing until there is an answer', async () => {
    const { leave } = await loadPage();
    await leave();
    expect(sent).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('a yes counts the page the visitor is on, once', async () => {
    const { accept, leave } = await loadPage();
    accept.click();
    await leave();
    expect(names().filter((name) => name === 'pageview')).toHaveLength(1);
    expect(keys()).toContain('argos.visitor_id');
  });

  it('a yes from an earlier page counts this one, once', async () => {
    const { leave } = await loadPage({ 'argos.consent': 'granted' });
    await leave();
    expect(names().filter((name) => name === 'pageview')).toHaveLength(1);
  });

  it('a first no sends nothing and saves only the answer', async () => {
    const { decline, leave } = await loadPage();
    decline.click();
    await leave();
    expect(sent).toEqual([]);
    expect(keys()).toEqual(['argos.consent']);
    expect(storage.getItem('argos.consent')).toBe('denied');
  });

  it('a first no sends nothing even if another tab said yes meanwhile', async () => {
    const { decline, leave } = await loadPage();
    const unsent = [{ event_id: 'e', event_time: new Date().toISOString(), name: 'pageview' }];
    Object.assign(storage, { 'argos.consent': 'granted', 'argos.anon_id': 'a', 'argos.outbox': JSON.stringify(unsent) });
    decline.click();
    await leave();
    expect(sent).toEqual([]);
    expect(keys()).toEqual(['argos.consent']);
  });

  it('a later no drops the page not sent yet and leaves only the answer', async () => {
    const { decline, leave } = await loadPage({ 'argos.consent': 'granted' });
    expect(keys()).toContain('argos.visitor_id');
    decline.click();
    await leave();
    expect(names()).toEqual([]);
    expect(keys()).toEqual(['argos.consent']);
  });
});
