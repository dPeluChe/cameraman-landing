// Runs only on pages that Argos.astro gave a config to. docs/GUIDES/ARGOS.md
import { argosBeforeSend, close, getClient, grantConsent, init, notFound, revokeConsent } from '@argos/browser';

interface ArgosConfig {
  dsn: string;
  environment: string;
  release?: string;
  isNotFound: boolean;
}

// Sentry is the heaviest script of the page, so it waits for an idle browser.
// Errors thrown before that are kept and sent once it is up.
let reportingErrors = false;

function reportErrors({ dsn, environment, release }: ArgosConfig) {
  if (reportingErrors) return;
  reportingErrors = true;
  const early: unknown[] = [];
  const onError = (event: ErrorEvent) => early.push(event.error ?? event.message);
  const onRejection = (event: PromiseRejectionEvent) => early.push(event.reason);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  const load = async () => {
    // Named imports: the whole namespace would ship replay and tracing too.
    const { init: initSentry, captureException } = await import('@sentry/browser');
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    initSentry({
      dsn,
      environment,
      release,
      // Null after a withdrawal: the SDK would still send the error, only without the visit.
      beforeSend: (event) => (getClient()?.collecting() ? argosBeforeSend(event) : null),
      tracesSampleRate: 0,
      // The privacy page lists what is collected: no IP, cookies, clicks, keys or console text.
      dataCollection: { userInfo: false, cookies: false },
      maxBreadcrumbs: 0,
      integrations: (defaults) => defaults.filter(({ name }) => name !== 'BrowserSession'),
    });
    for (const error of early) captureException(error);
  };
  const start = () => void load().catch(() => console.warn('argos: error reporting did not load'));

  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 4000 });
  else window.setTimeout(start, 1500);
}

function measure(config: ArgosConfig) {
  init({ ...connection(config), autoPageviews: true, autoOutbound: true, autoDownloads: true });
  if (config.isNotFound) notFound();
  reportErrors(config);
}

const connection = ({ dsn, environment, release }: ArgosConfig) => ({ dsn, environment, release, requireConsent: true });

/** Closed first: a refused SDK still notes the time of the visit when the page is left. */
function forgetVisitor() {
  revokeConsent();
  close();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('argos.') && key !== 'argos.consent') localStorage.removeItem(key);
  }
}

function start(notice: HTMLElement) {
  const config = JSON.parse(notice.dataset.argos!) as ArgosConfig;
  // Only reads the answer. Tracking starts in measure(): this page would count as seen before the yes.
  const openGate = () => init({ ...connection(config), engagement: false, webVitals: false });
  const gate = openGate();
  if (!gate) return;

  notice.querySelector('[data-consent="accept"]')?.addEventListener('click', () => {
    notice.hidden = true;
    if (getClient()?.collecting()) return;
    openGate();
    grantConsent();
    measure(config);
  });
  notice.querySelector('[data-consent="decline"]')?.addEventListener('click', () => {
    notice.hidden = true;
    forgetVisitor();
  });
  document.querySelector('[data-consent-change]')?.addEventListener('click', () => {
    notice.hidden = false;
    notice.querySelector<HTMLElement>('h2')?.focus();
  });

  // Do Not Track and Global Privacy Control read as a refusal, so they see no notice.
  const answer = gate.consentState();
  if (answer === 'granted') measure(config);
  else if (answer === 'unknown') notice.hidden = false;
}

const notice = document.querySelector<HTMLElement>('[data-argos]');
if (notice) start(notice);
