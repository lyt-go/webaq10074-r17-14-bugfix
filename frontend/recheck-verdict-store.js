import { readRecords } from './release-evidence.js';

// 当班复测结论：按发布身份（版本+构建+发布时刻）留痕，跨窗口可读，不随现场切版删除。
const RECHECK_VERDICTS = 'release-verify-desk:reader-recheck-verdicts';
// 复测发起后，结论最迟在该期限内明确，不再等待迟到的旧正文。
export const RECHECK_DEADLINE_MS = 1200;
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function hasDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function publicationKey(notice) {
  return `${notice.version}|${notice.buildId}|${notice.publishedAt}`;
}

export function samePublication(first, second) {
  return Boolean(first && second) && first.version === second.version
    && first.buildId === second.buildId && first.publishedAt === second.publishedAt;
}

export function recheckVerdicts() {
  return Object.values(readRecords(RECHECK_VERDICTS));
}

export function readRecheckVerdict(notice) {
  if (!notice) return undefined;
  return readRecords(RECHECK_VERDICTS)[publicationKey(notice)];
}

// 已经正式生效的复测未通过结论，用于接手席核对已领取旧件的启用资格。
export function failedRecheckVerdict(notice) {
  const verdict = readRecheckVerdict(notice);
  return verdict?.approved === false ? verdict : undefined;
}

function saveVerdict(verdict) {
  const records = readRecords(RECHECK_VERDICTS);
  const key = publicationKey(verdict);
  const previous = records[key];
  if (previous && JSON.stringify(previous) === JSON.stringify(verdict)) return previous;
  localStorage.setItem(RECHECK_VERDICTS, JSON.stringify({ ...records, [key]: verdict }));
  return verdict;
}

// 复测在期限内未拿到完整读者页，按超时正式记一次未通过；迟到正文返回后不改变结论。
export function recordRecheckTimeout(notice, plan, startedAt, deadlineMs) {
  const verdict = {
    id: crypto.randomUUID(),
    version: notice.version,
    buildId: notice.buildId,
    publishedAt: notice.publishedAt,
    plan: { id: plan.id, label: plan.label, budgetMs: plan.budgetMs },
    startedAt,
    decidedAt: new Date().toISOString(),
    elapsedMs: deadlineMs,
    approved: false,
    reason: 'timeout',
  };
  return saveVerdict(verdict);
}

// 复测在期限内拿到实际读者页：按监控方案预算判定通过与否。
export function recordRecheckObservation(notice, plan, report, startedAt) {
  const verdict = {
    id: crypto.randomUUID(),
    version: notice.version,
    buildId: notice.buildId,
    publishedAt: notice.publishedAt,
    plan: { id: plan.id, label: plan.label, budgetMs: plan.budgetMs },
    startedAt,
    decidedAt: new Date().toISOString(),
    elapsedMs: report.elapsedMs,
    approved: report.approved,
    reason: report.approved ? 'approved' : 'observation',
    watchReportId: report.id,
  };
  return saveVerdict(verdict);
}

export function describeRecheckVerdict(verdict) {
  if (!verdict) return '';
  if (verdict.approved) {
    return `复测通过 · ${verdict.elapsedMs} / ${verdict.plan.budgetMs} 毫秒，结论于 ${verdict.decidedAt} 生效。`;
  }
  const reason = verdict.reason === 'timeout'
    ? `复测超过 ${verdict.plan.budgetMs} 毫秒，等待 ${verdict.elapsedMs} 毫秒后按超时记未通过。`
    : `复测未通过 · ${verdict.elapsedMs} / ${verdict.plan.budgetMs} 毫秒。`;
  return `${reason} 结论于 ${verdict.decidedAt} 正式生效。`;
}

export function validRecheckId(value) {
  return typeof value === 'string' && ID.test(value);
}
