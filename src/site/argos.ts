// Runs only on pages that Argos.astro gave a config to. docs/GUIDES/ARGOS.md
import { argosBeforeSend, init, notFound } from '@argos/browser';

interface ArgosConfig {
  dsn: string;
  environment: string;
  release?: string;
  isNotFound: boolean;
}

/** The privacy page promises this: a browser that asks not to be tracked is not. */
function asksNotToBeTracked(): boolean {
  const { globalPrivacyControl, doNotTrack } = navigator as Navigator & { globalPrivacyControl?: boolean };
  // Old Safari only has it on window; old Firefox says "yes".
  const signals = [doNotTrack, (window as Window & { doNotTrack?: string }).doNotTrack];
  return globalPrivacyControl === true || signals.some((signal) => signal === '1' || signal === 'yes');
}

const UNUSED_INTEGRATIONS = ['BrowserSession', 'Breadcrumbs', 'Console'];

// Sentry is the heaviest script of the page, so it waits for an idle browser.
// Errors thrown before that are kept and sent once it is up.
function reportErrors({ dsn, environment, release }: ArgosConfig) {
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
      beforeSend: argosBeforeSend,
      tracesSampleRate: 0,
      // The privacy page lists what is collected: no IP, cookies, clicks, keys or console text.
      dataCollection: { userInfo: false, cookies: false },
      integrations: (defaults) => defaults.filter(({ name }) => !UNUSED_INTEGRATIONS.includes(name)),
    });
    for (const error of early) captureException(error);
  };
  const start = () => void load().catch(() => console.warn('argos: error reporting did not load'));

  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 4000 });
  else window.setTimeout(start, 1500);
}

const raw = document.querySelector<HTMLElement>('[data-argos]')?.dataset.argos;
if (raw && !asksNotToBeTracked()) {
  const config = JSON.parse(raw) as ArgosConfig;
  init({
    dsn: config.dsn,
    environment: config.environment,
    release: config.release,
    autoPageviews: true,
    autoOutbound: true,
    autoDownloads: true,
  });
  if (config.isNotFound) notFound();
  reportErrors(config);
}
