// Runs only on pages that Argos.astro gave a config to. docs/GUIDES/ARGOS.md
import { argosBeforeSend, getClient, grantConsent, init, notFound, revokeConsent } from '@argos/browser';

interface ArgosConfig {
  dsn: string;
  environment: string;
  release?: string;
  isNotFound: boolean;
}

const ANSWER_KEY = 'argos.consent';

const isMeasuring = () => getClient()?.collecting() ?? false;

function asksNotToBeTracked(): boolean {
  const { globalPrivacyControl, doNotTrack } = navigator as Navigator & { globalPrivacyControl?: boolean };
  // Old Safari only has it on window; old Firefox says "yes".
  const signals = [doNotTrack, (window as Window & { doNotTrack?: string }).doNotTrack];
  return globalPrivacyControl === true || signals.some((signal) => signal === '1' || signal === 'yes');
}

/** The SDK falls back to sessionStorage, and a blocked storage throws on access. */
function eachStorage(use: (storage: Storage) => void) {
  for (const kind of ['localStorage', 'sessionStorage'] as const) {
    try {
      use(window[kind]);
    } catch {
      // Blocked: nothing was saved there either.
    }
  }
}

// Read here and not through the SDK: starting it writes to the storage, if only to try it.
function savedAnswer(): string | null {
  let answer: string | null = null;
  eachStorage((storage) => (answer ??= storage.getItem(ANSWER_KEY)));
  return answer;
}

function removeIds() {
  eachStorage((storage) => {
    for (const key of Object.keys(storage)) {
      if (key.startsWith('argos.') && key !== ANSWER_KEY) storage.removeItem(key);
    }
  });
}

let earlyErrors: unknown[] = [];
let reportingErrors = false;

// Sentry is the heaviest script of the page, so it waits for an idle browser.
// Errors thrown before that are kept and sent once it is up.
function reportErrors({ dsn, environment, release }: ArgosConfig) {
  if (reportingErrors) return;
  reportingErrors = true;
  const keep = (error: unknown) => isMeasuring() && earlyErrors.push(error);
  const onError = (event: ErrorEvent) => keep(event.error ?? event.message);
  const onRejection = (event: PromiseRejectionEvent) => keep(event.reason);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  const stopKeeping = () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };

  const load = async () => {
    // Named imports: the whole namespace would ship replay and tracing too.
    const { init: initSentry, captureException } = await import('@sentry/browser');
    stopKeeping();
    if (!isMeasuring()) {
      reportingErrors = false;
      return;
    }
    initSentry({
      dsn,
      environment,
      release,
      // Null after a withdrawal: the SDK would still send the error, only without the visit.
      beforeSend: (event) => (isMeasuring() ? argosBeforeSend(event) : null),
      // It would report the errors dropped after a withdrawal.
      sendClientReports: false,
      tracesSampleRate: 0,
      // The privacy page lists what is collected: no IP, cookies, clicks, keys or console text.
      dataCollection: { userInfo: false, cookies: false },
      maxBreadcrumbs: 0,
      integrations: (defaults) => defaults.filter(({ name }) => name !== 'BrowserSession'),
    });
    for (const error of earlyErrors) captureException(error);
    earlyErrors = [];
  };
  const start = () =>
    void load().catch(() => {
      stopKeeping();
      reportingErrors = false;
      console.warn('argos: error reporting did not load');
    });

  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 4000 });
  else window.setTimeout(start, 1500);
}

function connect({ dsn, environment, release }: ArgosConfig) {
  if (getClient()) return;
  init({ dsn, environment, release, requireConsent: true, autoPageviews: true, autoOutbound: true, autoDownloads: true });
}

function measure(config: ArgosConfig) {
  connect(config);
  if (config.isNotFound) notFound();
  reportErrors(config);
}

function accept(config: ArgosConfig) {
  if (isMeasuring()) return;
  connect(config);
  grantConsent();
  measure(config);
}

function decline(config: ArgosConfig) {
  connect(config);
  revokeConsent();
  earlyErrors = [];
}

function start(notice: HTMLElement) {
  // The SDK would let an earlier yes win.
  if (asksNotToBeTracked()) {
    removeIds();
    return;
  }
  const config = JSON.parse(notice.dataset.argos!) as ArgosConfig;
  const change = document.querySelector<HTMLElement>('[data-consent-change]');

  const answerWith = (selector: string, answer: (config: ArgosConfig) => void) =>
    notice.querySelector(selector)?.addEventListener('click', () => {
      notice.hidden = true;
      // The pressed button is gone; this one sits right before it in the page.
      change?.focus({ preventScroll: true });
      answer(config);
    });
  answerWith('[data-consent="accept"]', accept);
  answerWith('[data-consent="decline"]', decline);

  if (change) change.hidden = false;
  change?.addEventListener('click', () => {
    notice.hidden = false;
    notice.querySelector<HTMLElement>('h2')?.focus();
  });

  // The SDK hears a no from another tab by itself; these errors are ours.
  window.addEventListener('storage', ({ key, newValue }) => {
    if (key === ANSWER_KEY && newValue === 'denied') earlyErrors = [];
  });

  const answer = savedAnswer();
  if (answer === 'granted') measure(config);
  else if (answer === 'denied') removeIds();
  else notice.hidden = false;
}

const notice = document.querySelector<HTMLElement>('[data-argos]');
if (notice) start(notice);
