export function needsCfVerification(message?: string | null): boolean {
  return /cloudflare|turnstile|just a moment|browser verification|requires verification|verify access|verify the source|verify in settings/i.test(message ?? "");
}

// A missing or changed listing can affect just one row. Stop on source-wide
// failures so we don't queue additional requests during verification or outages.
export function canSkipBrowseFailure(message: string): boolean {
  return !needsCfVerification(message)
    && !/timed out|timeout|rate.limit|429|denied|forbidden|disabled/i.test(message)
    && /not found|404|unsupported|not supported|failed to parse|layout may have changed|unexpected response/i.test(message);
}
