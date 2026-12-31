// Release and environment of a build. Anything that is not a Vercel deploy reports as
// development, which Argos leaves out of the visit counts.
export function argosRelease(env) {
  const sha = (env.VERCEL_GIT_COMMIT_SHA ?? '').trim();
  return sha ? `landing@${sha.slice(0, 12)}` : undefined;
}

export function argosEnvironment(env) {
  if (env.VERCEL_ENV === 'production') return 'production';
  return env.VERCEL_ENV === 'preview' ? 'staging' : 'development';
}
