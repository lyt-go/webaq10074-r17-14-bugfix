import { readRecords } from './release-evidence.js';
import { failedRecheckVerdict } from './recheck-verdict-store.js';

export const SITE_NOTICES = 'release-verify-desk:active-site-notices';

export function siteNotice(site) {
  const records = readRecords(SITE_NOTICES);
  return Object.hasOwn(records, site) ? records[site] : undefined;
}

export function setSiteNotice(delivery, activatedAt = new Date().toISOString()) {
  const failed = failedRecheckVerdict(delivery);
  if (failed) {
    throw new Error('该版本值守复测未通过已正式生效，不能新启用这份旧值守交件。');
  }
  const records = readRecords(SITE_NOTICES);
  const active = { ...delivery, activatedAt };
  localStorage.setItem(SITE_NOTICES, JSON.stringify({ ...records, [delivery.site]: active }));
  return active;
}

export function clearSiteNotice(site, expected) {
  const records = readRecords(SITE_NOTICES);
  const active = records[site];
  if (expected && (!active || ['version', 'buildId', 'publishedAt', 'receivedAt', 'activatedAt']
    .some(field => active[field] !== expected[field]))) return false;
  delete records[site];
  localStorage.setItem(SITE_NOTICES, JSON.stringify(records));
  return true;
}
