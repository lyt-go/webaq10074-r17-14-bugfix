import { readRecords } from './release-evidence.js';
import { failedRecheckVerdict, samePublication, validRecheckId } from './recheck-verdict-store.js';

// 站点首次启用请求：复测尚未出结论时先受理待核，另一窗口可凭原号继续办理。
const ACTIVATION_REQUESTS = 'release-verify-desk:activation-requests';
const ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\da-z.-]+)?$/i;
const BUILD = /^[a-f\d]{64}$/i;

function hasDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isSite(value) {
  return typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 80;
}

function requestKey(request) {
  return request.id;
}

export function activationRequests() {
  return Object.values(readRecords(ACTIVATION_REQUESTS));
}

export function findActivationRequest(id) {
  if (!ID.test(id ?? '')) return undefined;
  return readRecords(ACTIVATION_REQUESTS)[id];
}

function save(request) {
  const records = readRecords(ACTIVATION_REQUESTS);
  localStorage.setItem(ACTIVATION_REQUESTS, JSON.stringify({ ...records, [requestKey(request)]: request }));
}

function validSnapshot(delivery) {
  return isSite(delivery?.site) && VERSION.test(delivery.version) && BUILD.test(delivery.buildId)
    && hasDate(delivery.publishedAt) && hasDate(delivery.receivedAt) && typeof delivery.markup === 'string'
    && (!delivery.claimId || ID.test(delivery.claimId));
}

// 站点对一笔已领取交件发起首次启用。复测未生效时受理为待核；未通过正式生效则直接拒绝。
export function openActivationRequest(delivery) {
  if (!validSnapshot(delivery)) throw new Error('请先核对并领取本站交件，再发起首次启用。');
  const run = () => {
    const records = readRecords(ACTIVATION_REQUESTS);
    const existing = Object.values(records).find(request => request.site === delivery.site
      && samePublication(request.delivery, delivery) && request.receivedAt === delivery.receivedAt);
    if (existing) return existing;
    if (failedRecheckVerdict(delivery)) {
      throw new Error('该版本值守复测未通过已正式生效，不能新启用这份旧值守交件。');
    }
    const request = {
      id: crypto.randomUUID(),
      site: delivery.site,
      status: '待核',
      openedAt: new Date().toISOString(),
      receivedAt: delivery.receivedAt,
      delivery: {
        site: delivery.site,
        claimId: delivery.claimId,
        version: delivery.version,
        buildId: delivery.buildId,
        publishedAt: delivery.publishedAt,
        receivedAt: delivery.receivedAt,
        markup: delivery.markup,
      },
    };
    save(request);
    return request;
  };
  return navigator.locks
    ? navigator.locks.request(ACTIVATION_REQUESTS + ':' + delivery.site, run)
    : run();
}

function review(request, status, fields) {
  const current = findActivationRequest(request.id);
  if (!current) throw new Error('没有找到这笔启用请求。');
  if (current.status !== '待核') return current;
  save({ ...current, status, ...fields, reviewedAt: new Date().toISOString() });
  return findActivationRequest(request.id);
}

// 核对通过并实际启用：记录实际启用时间与原正文，另一窗口可凭原号查回。
export function approveActivationRequest(request, activatedAt = new Date().toISOString()) {
  const run = () => {
    if (failedRecheckVerdict(request.delivery)) {
      return review(request, '未通过', { failureVerdictId: failedRecheckVerdict(request.delivery).id });
    }
    return review(request, '已启用', { activatedAt });
  };
  return navigator.locks
    ? navigator.locks.request(ACTIVATION_REQUESTS + ':' + request.site, run)
    : run();
}

// 复测未通过正式生效后，待核件保留可查，并沿原号登记核对未通过。
export function rejectActivationRequest(request, verdict) {
  if (!verdict || verdict.approved !== false || !validRecheckId(verdict.id)) {
    throw new Error('请凭正式生效的复测未通过结论核对。');
  }
  const run = () => review(request, '未通过', { failureVerdictId: verdict.id });
  return navigator.locks
    ? navigator.locks.request(ACTIVATION_REQUESTS + ':' + request.site, run)
    : run();
}

export function describeActivationRequest(request) {
  if (!request) return '';
  const base = `${request.id} · ${request.site} · ${request.delivery.version} · 发起于 ${request.openedAt}`;
  if (request.status === '待核') return `${base} · 待核（复测结论尚未生效）。`;
  if (request.status === '已启用') return `${base} · 已正式启用，实际启用时间 ${request.activatedAt}。`;
  return `${base} · 核对未通过（复测未通过已生效），结论编号 ${request.failureVerdictId}。`;
}
