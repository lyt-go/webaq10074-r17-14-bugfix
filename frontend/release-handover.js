import { applyDelegation, delegationFor, readDelegation } from './station-handover-delegation.js';
import { renderBulletin } from './bulletin.js';
import { readClosingSheet } from './dispatch-store.js';
import { downloadJSON } from './json-download.js';
import { retirementReceipt } from './station-retirement.js';
import { confirmDelivery, findClaim, claimHistory, findDelivery, readDelivery } from './handover-store.js';
import { siteNotice, setSiteNotice, clearSiteNotice, SITE_NOTICES } from './site-notice-store.js';
import {
  approveActivationRequest, describeActivationRequest, findActivationRequest,
  openActivationRequest, rejectActivationRequest,
} from './activation-request-store.js';
import { describeRecheckVerdict, failedRecheckVerdict, readRecheckVerdict } from './recheck-verdict-store.js';

const selection = document.querySelector('#delivery');
const receiver = document.querySelector('#receiver');
const preview = document.querySelector('#review-delivery');
const accept = document.querySelector('#accept-delivery');
const result = document.querySelector('#receive-result');
const current = document.querySelector('#received-notice');
const currentStatus = document.querySelector('#current-delivery-status');
const start = document.querySelector('#start-notice');
const stop = document.querySelector('#stop-notice');
const siteLink = document.querySelector('#site-notice-link');
const shuttleDeskLink = document.querySelector('#site-shuttle-desk-link');
const arrivalsLink = document.querySelector('#site-arrivals-link');
const siteStatus = document.querySelector('#site-notice-status');
const retirementFile = document.querySelector('#retire-summary');
const retirementDetails = document.querySelector('#retire-summary-details');
const retire = document.querySelector('#retire-closed-dispatch');
const retirementResult = document.querySelector('#retire-result');
const retirementDownload = document.querySelector('#download-retire-receipt');
const openActivation = document.querySelector('#open-activation');
const activationLookup = document.querySelector('#activation-lookup');
const activationIdInput = document.querySelector('#activation-request-id');
const activationStatus = document.querySelector('#activation-request-status');
const activationDetail = document.querySelector('#activation-request-detail');
const activationApprove = document.querySelector('#activation-approve');
const activationReject = document.querySelector('#activation-reject');
const claimLookup = document.querySelector('#claim-lookup');
const claimIdInput = document.querySelector('#claim-id');
const claimLookupStatus = document.querySelector('#claim-lookup-status');
const claimHistoryList = document.querySelector('#claim-history');

let pending;
let reviewedDelivery;
let closing;
let retiredReceipt;
let selectedActivationRequest;

function showCurrent() {
  const record = findDelivery(receiver.value.trim());
  const transfer = record?.transfer ? ` 源自现场冒烟验收 ${record.transfer.project}。` : '';
  currentStatus.textContent = record ? `${record.site} 已领取 ${record.version}。${transfer}` : '该站点没有领取记录。';
  renderBulletin(current, record?.markup ?? '');
  reviewedDelivery = record;
  showActivation();
}

function clearRetirementDownload() {
  retiredReceipt = undefined;
  retirementDownload.disabled = true;
}

function showActivation() {
  const site = receiver.value.trim();
  const active = siteNotice(site);
  siteLink.href = `./site-notice.html?${new URLSearchParams({ site })}`;
  arrivalsLink.href = `./site-arrivals.html?${new URLSearchParams({ site })}`;
  arrivalsLink.hidden = !active?.readerRoute;
  shuttleDeskLink.hidden = !site;
  shuttleDeskLink.href = `./site-shuttle-desk.html?${new URLSearchParams({ site })}`;
  start.disabled = !reviewedDelivery;
  openActivation.disabled = !reviewedDelivery;
  stop.disabled = !active;
  siteStatus.textContent = active ? `正在使用 ${active.version}，启用时间 ${active.activatedAt}。` : '本站尚无现行指引。';
  const failed = reviewedDelivery && failedRecheckVerdict(reviewedDelivery);
  if (failed) {
    siteStatus.textContent += ` ${describeRecheckVerdict(failed)}`;
  }
  retire.disabled = !active || !closing?.stations.some(station => station.site === site);
  renderClaimHistory();
  renderActivationRequest();
}

selection.addEventListener('change', async () => {
  const file = selection.files[0];
  pending = undefined;
  accept.disabled = true;
  preview.replaceChildren();
  result.textContent = '';
  if (!file) return;
  try {
    const delivery = readDelivery(await file.text());
    if (selection.files[0] !== file) return;
    renderBulletin(preview, delivery.markup);
    if (!preview.textContent.trim()) throw new Error('没有可供接班的正文。');
    pending = delivery;
    result.textContent = `请核对 ${delivery.version} 的读者交件。`;
    accept.disabled = false;
  } catch (error) {
    if (selection.files[0] === file) result.textContent = error.message;
  }
});

accept.addEventListener('click', () => {
  if (!pending) return;
  try {
    const record = confirmDelivery(receiver.value, pending, preview.innerHTML);
    result.textContent = `${record.site} 已确认领取。`;
    accept.disabled = true;
    showCurrent();
  } catch (error) {
    result.textContent = error.message;
  }
});

document.querySelector('#find-delivery').addEventListener('click', showCurrent);
receiver.addEventListener('input', () => {
  reviewedDelivery = undefined;
  selectedActivationRequest = undefined;
  activationIdInput.value = '';
  activationStatus.textContent = '';
  currentStatus.textContent = '';
  current.replaceChildren();
  retirementResult.textContent = '';
  claimLookupStatus.textContent = '';
  claimIdInput.value = '';
  clearRetirementDownload();
  showActivation();
});

start.addEventListener('click', () => {
  if (!reviewedDelivery) return;
  const record = findDelivery(reviewedDelivery.site);
  if (!record || record.receivedAt !== reviewedDelivery.receivedAt || record.buildId !== reviewedDelivery.buildId
      || record.markup !== reviewedDelivery.markup) {
    showCurrent();
    siteStatus.textContent = '本站领取记录有更新，请核对后再启用。';
    return;
  }
  try {
    setSiteNotice(record);
    showActivation();
  } catch (error) {
    showActivation();
    siteStatus.textContent = error.message;
  }
});

function renderActivationRequest() {
  const request = selectedActivationRequest;
  activationApprove.disabled = !request || request.status !== '待核';
  activationReject.disabled = !request || request.status !== '待核';
  activationDetail.replaceChildren();
  if (!request) return;
  const title = document.createElement('p');
  title.textContent = describeActivationRequest(request);
  activationDetail.append(title);
  const verdict = readRecheckVerdict(request.delivery);
  if (verdict) {
    const verdictLine = document.createElement('p');
    verdictLine.textContent = describeRecheckVerdict(verdict);
    activationDetail.append(verdictLine);
  }
  const article = document.createElement('article');
  renderBulletin(article, request.delivery.markup);
  activationDetail.append(article);
}

openActivation.addEventListener('click', async () => {
  if (!reviewedDelivery || openActivation.disabled) return;
  const record = findDelivery(reviewedDelivery.site);
  if (!record || record.receivedAt !== reviewedDelivery.receivedAt) {
    showCurrent();
    activationStatus.textContent = '本站领取记录有更新，请核对后再发起启用。';
    return;
  }
  try {
    selectedActivationRequest = await openActivationRequest(record);
    activationIdInput.value = selectedActivationRequest.id;
    activationStatus.textContent = describeActivationRequest(selectedActivationRequest);
    renderActivationRequest();
  } catch (error) {
    activationStatus.textContent = error.message;
  }
});

activationLookup.addEventListener('submit', event => {
  event.preventDefault();
  const request = findActivationRequest(activationIdInput.value.trim());
  if (!request) {
    selectedActivationRequest = undefined;
    activationStatus.textContent = '没有找到这笔启用请求。';
    renderActivationRequest();
    return;
  }
  selectedActivationRequest = request;
  activationStatus.textContent = describeActivationRequest(request);
  renderActivationRequest();
});

activationApprove.addEventListener('click', async () => {
  if (!selectedActivationRequest || selectedActivationRequest.status !== '待核') return;
  const request = selectedActivationRequest;
  try {
    const updated = await approveActivationRequest(request);
    selectedActivationRequest = updated;
    if (updated.status === '已启用') {
      const record = findDelivery(request.site);
      const matching = record && record.receivedAt === request.receivedAt
        && record.buildId === request.delivery.buildId && record.markup === request.delivery.markup;
      if (matching && !siteNotice(request.site)) setSiteNotice(record, updated.activatedAt);
      activationStatus.textContent = describeActivationRequest(updated);
    } else {
      activationStatus.textContent = describeActivationRequest(updated);
    }
    showActivation();
  } catch (error) {
    activationStatus.textContent = error.message;
  }
});

activationReject.addEventListener('click', async () => {
  if (!selectedActivationRequest || selectedActivationRequest.status !== '待核') return;
  const verdict = failedRecheckVerdict(selectedActivationRequest.delivery);
  if (!verdict) {
    activationStatus.textContent = '复测未通过结论尚未正式生效，不能沿原号登记未通过。';
    return;
  }
  try {
    selectedActivationRequest = await rejectActivationRequest(selectedActivationRequest, verdict);
    activationStatus.textContent = describeActivationRequest(selectedActivationRequest);
    renderActivationRequest();
  } catch (error) {
    activationStatus.textContent = error.message;
  }
});

function renderClaimHistory() {
  const site = receiver.value.trim();
  const rows = site ? claimHistory(site) : [];
  claimHistoryList.replaceChildren(...rows.map(record => {
    const item = document.createElement('li');
    item.textContent = `${record.claimId} · ${record.version} · 签收于 ${record.receivedAt}`;
    return item;
  }));
}

claimLookup.addEventListener('submit', event => {
  event.preventDefault();
  const record = findClaim(claimIdInput.value.trim());
  if (!record) {
    claimLookupStatus.textContent = '没有找到这个领取号。';
    return;
  }
  claimLookupStatus.textContent = `${record.site} · ${record.version} · 构建 ${record.buildId} · 最初签收 ${record.receivedAt}`;
});

stop.addEventListener('click', () => {
  const site = receiver.value.trim();
  if (!site) return;
  clearSiteNotice(site);
  showActivation();
});

retirementFile.addEventListener('change', async () => {
  const file = retirementFile.files[0];
  closing = undefined;
  retirementDetails.textContent = '';
  retirementResult.textContent = '';
  clearRetirementDownload();
  showActivation();
  if (!file) return;
  try {
    const summary = readClosingSheet(await file.text());
    if (retirementFile.files[0] !== file) return;
    closing = summary;
    retirementDetails.textContent = `${summary.version} 结案于 ${summary.closedAt}，包含 ${summary.stations.length} 个站点。`;
    showActivation();
  } catch (error) {
    if (retirementFile.files[0] === file) retirementResult.textContent = error.message;
  }
});

document.querySelector('#apply-retire-delegation').addEventListener('click', async () => {
  const input = document.querySelector('#retire-delegation');
  const status = document.querySelector('#retire-delegation-result');
  const file = input.files[0];
  const site = receiver.value.trim();
  if (!file) {
    status.textContent = '请选择协调席发出的核销交接单。';
    return;
  }
  try {
    const record = readDelegation(await file.text());
    if (input.files[0] !== file || receiver.value.trim() !== site) return;
    applyDelegation(record, siteNotice(site));
    status.textContent = '已登记本站核销交接，原批清单停止用于核销。';
    showActivation();
  } catch (error) {
    if (input.files[0] === file) status.textContent = error.message;
  }
});

retire.addEventListener('click', () => {
  const site = receiver.value.trim();
  const station = closing?.stations.find(entry => entry.site === site);
  if (!station) return;
  const { version, buildId, publishedAt } = closing;
  clearRetirementDownload();
  const delegation = delegationFor(siteNotice(site));
  if (delegation && delegation.to !== closing.id) {
    retirementResult.textContent = '本次核销责任已交接，请使用接手批次的结案清单。';
    return;
  }
  const retired = clearSiteNotice(site, { version, buildId, publishedAt, ...station });
  if (retired) {
    retiredReceipt = retirementReceipt(closing, station);
    retirementDownload.disabled = false;
  }
  retirementResult.textContent = retired ? `${site} 已核销本次值守。` : '结案清单与本站现行值守不符，请核对当班清单。';
  showActivation();
});

retirementDownload.addEventListener('click', () => {
  if (retiredReceipt) downloadJSON(retiredReceipt, `retirement-${retiredReceipt.dispatchId}.json`);
});

window.addEventListener('storage', event => {
  if (!event.key || event.key === SITE_NOTICES
      || event.key.startsWith('release-verify-desk:activation-requests')
      || event.key.startsWith('release-verify-desk:reader-recheck-verdicts')
      || event.key.startsWith('release-verify-desk:site-claim-history')
      || event.key === 'release-verify-desk:site-handover') {
    if (selectedActivationRequest) {
      selectedActivationRequest = findActivationRequest(selectedActivationRequest.id) ?? selectedActivationRequest;
    }
    showActivation();
  }
});
