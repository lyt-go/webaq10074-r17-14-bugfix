// 端到端验证：迟到复测与新值守交件衔接。
// 使用真实 dev server、真实 iframe 读者页与真实网络延迟（仅 3.1.0 读者文档暂缓 >=2s）。
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = 'http://127.0.0.1:5173/';
const BUILD_ID = '512bc629293f8aecc7c02258ca902e9b127fd778c7fb5fb055b3d609291363ef';
const MARKUP_310 = '<p>旧版值守正文 3.1.0</p>';
const MARKUP_320 = '<p>新版值守正文 3.2.0</p>';

const K = {
  entries: 'release-verify-desk:entries',
  receipts: 'release-verify-desk:public-receipts',
  notices: 'release-verify-desk:reader-notices',
  watchReports: 'release-verify-desk:reader-watch-reports',
  service: 'release-verify-desk:reader-service',
  handovers: 'release-verify-desk:site-handover',
  claimHistory: 'release-verify-desk:site-claim-history',
  siteNotices: 'release-verify-desk:active-site-notices',
  activationRequests: 'release-verify-desk:activation-requests',
  verdicts: 'release-verify-desk:reader-recheck-verdicts',
};

let assertCount = 0;
function check(condition, message) {
  assertCount += 1;
  if (!condition) throw new Error('断言失败：' + message);
  console.log(`  ✓ ${message}`);
}

async function seed(page, map) {
  await page.addInitScript((items) => {
    for (const [key, value] of items) localStorage.setItem(key, JSON.stringify(value));
  }, Object.entries(map));
}

// 把协调席正式生效的复测结论同步到独立接手设备（模拟正式结论发布）。
async function propagateVerdict(context, verdicts) {
  await context.addInitScript(([key, value]) => localStorage.setItem(key, value),
    [K.verdicts, JSON.stringify(verdicts)]);
}

function coordinatorSeed() {
  const now = new Date();
  const published310 = new Date(now.getTime() - 60000).toISOString();
  const published320 = new Date(now.getTime() - 30000).toISOString();
  const checkedAt = new Date(now.getTime() - 50000).toISOString();
  return {
    [K.entries]: {
      monitoring: [
        { id: 11, status: '已确认', '稿件标识': '旧版1000毫秒监控', '目标URL': BASE + 'release-notice.html', '超时阈值': '1000ms' },
      ],
    },
    [K.receipts]: {
      '3.1.0': { version: '3.1.0', buildId: BUILD_ID, publishedFiles: 95, issuedAt: published310 },
      '3.2.0': { version: '3.2.0', buildId: BUILD_ID, publishedFiles: 95, issuedAt: published320 },
    },
    [K.notices]: {
      '3.1.0': { version: '3.1.0', buildId: BUILD_ID, markup: MARKUP_310, publishedAt: published310 },
      '3.2.0': { version: '3.2.0', buildId: BUILD_ID, markup: MARKUP_320, publishedAt: published320 },
    },
    [K.watchReports]: {
      'report-310': {
        id: 'report-310',
        plan: { id: '11', budgetMs: 1000, label: '旧版1000毫秒监控' },
        notice: { version: '3.1.0', buildId: BUILD_ID, publishedAt: published310 },
        checkedAt, elapsedMs: 300, approved: true,
      },
    },
    [K.service]: {
      version: '3.1.0', buildId: BUILD_ID, publishedAt: published310, checkedAt,
      watchReportId: 'report-310',
    },
  };
}

function stationSeed() {
  const seed = coordinatorSeed();
  delete seed[K.service];
  delete seed[K.watchReports];
  delete seed[K.entries];
  return seed;
}

// 仅暂缓 3.1.0 读者文档（HTML），不改正文；其余请求照常。
async function delayOldReader(context, delayMs) {
  await context.route('**/release-notice.html**', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('version') === '3.1.0') {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    return route.continue();
  });
}

async function waitForText(page, selector, fragment, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await page.locator(selector).textContent().catch(() => '');
    if (text && (!fragment || text.includes(fragment))) return text;
    await page.waitForTimeout(50);
  }
  throw new Error(`等待 ${selector} 出现「${fragment}」超时`);
}

async function readLocal(page, key) {
  return page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null'), key);
}

async function claimDelivery(page, site, downloadPath) {
  await page.goto(BASE + 'release-handover.html');
  await page.fill('#receiver', site);
  await page.setInputFiles('#delivery', downloadPath);
  await waitForText(page, '#receive-result', '请核对');
  await page.click('#accept-delivery');
  await waitForText(page, '#receive-result', '已确认领取');
}

async function nextDownloadPath() {
  const dir = await mkdtemp(join(tmpdir(), 'r8-download-'));
  return { dir, path: join(dir, 'delivery.json') };
}

async function downloadFromReader(page, version, path) {
  await page.goto(BASE + 'release-notice.html?version=' + version);
  await waitForText(page, '#reader-state', '已发布');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#download-handover'),
  ]);
  await download.saveAs(path);
}

const browser = await chromium.launch({ headless: true });
const failures = [];
async function scenario(name, fn) {
  console.log(`\n=== ${name} ===`);
  try {
    await fn();
    console.log(`--- ${name} 通过 ---`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`--- ${name} 失败：${error.stack || error} ---`);
  }
}

// ---------------------------------------------------------------------------
// 场景一：迟到旧复测不得暂停新值守；结论 1200ms 内可查；接手席资格与跨窗口办理
// ---------------------------------------------------------------------------
await scenario('迟到复测与新值守交件衔接（主场景）', async () => {
  const coordinator = await browser.newContext();
  const coordPageA = await coordinator.newPage();
  const coordPageB = await coordinator.newPage();
  await seed(coordPageA, coordinatorSeed());
  await delayOldReader(coordinator, 2200);

  // 设备 A：在 3.1.0 值守页发起真实复测（旧文档暂缓 2.2s）
  await coordPageA.goto(BASE + 'release-service.html');
  await waitForText(coordPageA, '#service-state', '3.1.0 读者服务正在继续');
  await coordPageA.click('#service-recheck');
  const recheckStartedAt = Date.now();
  await waitForText(coordPageA, '#service-recheck-result', '复测超过');
  const elapsed = Date.now() - recheckStartedAt;
  check(elapsed <= 1500, `旧复测明确未通过在 1200ms 期限内查到（实测 ${elapsed}ms，含轮询余量）`);
  const resultText = await coordPageA.locator('#service-recheck-result').textContent();
  check(resultText.includes('按超时记未通过') && resultText.includes('1200'),
    '复测结果明确为超过 1000ms 预算、等待 1200ms 后按超时未通过');

  const verdictsAfterFirst = await readLocal(coordPageA, K.verdicts);
  const verdict310 = Object.values(verdictsAfterFirst).find(v => v.version === '3.1.0');
  check(verdict310 && verdict310.approved === false && verdict310.reason === 'timeout'
    && verdict310.elapsedMs === 1200, '旧版复测未通过结论已正式生效并留痕（按发布身份保存）');

  const serviceStopped = await readLocal(coordPageA, K.service);
  check(serviceStopped === null, '3.1.0 自身复测未通过，该现场服务被暂停');

  // 重新建立 3.1.0 值守，再完整走“复测在途时新版接手”的竞态
  const freshSeed = coordinatorSeed();
  await coordPageA.evaluate(value => localStorage.setItem('release-verify-desk:reader-service', value),
    JSON.stringify(freshSeed[K.service]));
  await coordPageA.reload();
  await waitForText(coordPageA, '#service-state', '3.1.0 读者服务正在继续');

  // 先备好两版正式移交件（新版下载不依赖旧文档）
  const handover310 = await nextDownloadPath();
  const handover320 = await nextDownloadPath();
  await downloadFromReader(coordPageB, '3.1.0', handover310.path);
  await downloadFromReader(coordPageB, '3.2.0', handover320.path);

  await coordPageA.click('#service-recheck');
  await coordPageA.waitForTimeout(300); // 旧复测在途中

  // 设备 B（另一协调席窗口）：3.2.0 实际就绪检查通过并安排继续服务
  await coordPageB.goto(BASE + 'release-readiness.html');
  await coordPageB.selectOption('#readiness-release', '3.2.0');
  await coordPageB.selectOption('#readiness-watch-plan', { index: 1 });
  await coordPageB.click('#readiness-run');
  await waitForText(coordPageB, '#readiness-result', '读者已就绪');
  await waitForText(coordPageB, '#readiness-watch-status', '监控复核通过');
  await coordPageB.click('#readiness-continue');
  await waitForText(coordPageB, '#readiness-action', '已安排现场继续服务');

  const service320 = await readLocal(coordPageB, K.service);
  check(service320 && service320.version === '3.2.0' && service320.previous?.version === '3.1.0',
    '协调席已实际用 3.2.0 监控通过结果接手值守，记录上一任 3.1.0');

  // 3.2.0 正式移交件在此期间仍可实际下载（不等旧文档）
  const handover320Race = await nextDownloadPath();
  await downloadFromReader(coordPageB, '3.2.0', handover320Race.path);
  const delivery320 = JSON.parse(readFileSync(handover320Race.path, 'utf8'));
  check(delivery320.version === '3.2.0' && delivery320.buildId === BUILD_ID
    && delivery320.markup === MARKUP_320, '新版实际通过后的正式移交件可独立放行并实际下载');

  // 等待迟到的旧正文（>2s）返回
  await coordPageA.waitForTimeout(2400);
  const serviceAfterLate = await readLocal(coordPageA, K.service);
  check(serviceAfterLate && serviceAfterLate.version === '3.2.0',
    '迟到旧复测结论没有暂停已经正式接手的 3.2.0 新值守');
  const serviceText = await coordPageA.locator('#service-state').textContent();
  check(serviceText.includes('3.2.0'), '现场显示 3.2.0 继续服务（不再误显示“没有安排继续服务”）');
  const recheckText = await coordPageA.locator('#service-recheck-result').textContent();
  check(recheckText.includes('未通过') && recheckText.includes('不影响新值守'),
    '旧复测明确显示未通过，且注明不影响已接手的新值守');
  const verdictsFinal = await readLocal(coordPageA, K.verdicts);
  const verdict310Final = Object.values(verdictsFinal).find(v => v.version === '3.1.0');
  check(verdict310Final.approved === false,
    '迟到正文返回后旧复测结论仍为未通过，未被翻案');

  // ----- 接手站点：独立设备 -----
  const stationC = await browser.newContext(); // 失败生效前已启用旧版的站点
  const stationD = await browser.newContext(); // 只领旧件、失败生效后不能启用的站点
  await seed(stationC, stationSeed());
  await seed(stationD, stationSeed());
  await propagateVerdict(stationD, verdictsFinal); // 正式失败结论对独立接手设备生效
  await delayOldReader(stationC, 2200);
  await delayOldReader(stationD, 2200);

  // 设备 C：在失去资格前用同一原旧件正式启用（此时 C 尚无失败结论）
  const pageC = await stationC.newPage();
  await claimDelivery(pageC, '独立站点甲', handover310.path);
  await pageC.click('#find-delivery');
  await pageC.click('#start-notice');
  await waitForText(pageC, '#site-notice-status', '正在使用 3.1.0');
  const activatedAtC = (await readLocal(pageC, K.siteNotices))['独立站点甲'].activatedAt;
  const noticeC = await stationC.newPage();
  await noticeC.goto(BASE + 'site-notice.html?site=' + encodeURIComponent('独立站点甲'));
  const readerTextC = await noticeC.locator('#site-reader-notice').textContent();
  check(readerTextC.includes('旧版值守正文 3.1.0'),
    '已启用旧版的独立站点可继续核对原正文');
  // 失败结论随后对 C 生效
  await propagateVerdict(stationC, verdictsFinal);

  // 设备 D：只领取同一原旧件，不按启用
  const pageD1 = await stationD.newPage();
  await claimDelivery(pageD1, '独立站点乙', handover310.path);
  const pageD2 = await stationD.newPage();

  // 持件窗口在旧失败正式生效后发起首次启用 → 直接拒绝
  await pageD1.goto(BASE + 'release-handover.html');
  await pageD1.fill('#receiver', '独立站点乙');
  await pageD1.click('#find-delivery');
  await pageD1.click('#open-activation');
  const openStatus = await waitForText(pageD1, '#activation-request-status', '不能新启用');
  check(openStatus.includes('复测未通过已正式生效'),
    '旧结果正式生效后，只领件席位不能新启用未通过的旧值守');
  await pageD1.click('#start-notice');
  const directStatus = await waitForText(pageD1, '#site-notice-status', '复测未通过已正式生效');
  check(directStatus.includes('不能新启用'), '直接启用入口同样以正式生效的失败结论阻止新启用');

  // 领取号与最初签收时间仍可查回，且删除当前领取记录也不阻断
  const historyBefore = await readLocal(pageD1, K.claimHistory);
  const claimRecord = Object.values(historyBefore)[0];
  await pageD1.fill('#claim-id', claimRecord.claimId);
  await pageD1.click('#claim-lookup button');
  const claimLookup = await waitForText(pageD1, '#claim-lookup-status', '最初签收');
  check(claimLookup.includes(claimRecord.receivedAt) && claimLookup.includes('3.1.0'),
    '原领取号及最初签收时间可按号查回');
  await pageD1.evaluate(() => localStorage.removeItem('release-verify-desk:site-handover'));
  await pageD1.fill('#claim-id', claimRecord.claimId);
  await pageD1.click('#claim-lookup button');
  const claimLookupAfterDelete = await waitForText(pageD1, '#claim-lookup-status', '最初签收');
  check(claimLookupAfterDelete.includes(claimRecord.receivedAt),
    '删除当前领取记录后，领取留痕仍在，不能靠删记录阻止查回与办理');

  // 设备 C 的已启用旧版不被追溯撤下，可复核实际启用时间和原正文
  const activeC = await readLocal(pageC, K.siteNotices);
  check(activeC['独立站点甲'] && activeC['独立站点甲'].version === '3.1.0'
    && activeC['独立站点甲'].activatedAt === activatedAtC,
    '已正式启用的一笔保留实际启用时间，失败生效不追溯撤下');
  await pageC.goto(BASE + 'release-handover.html');
  await pageC.fill('#receiver', '独立站点甲');
  await pageC.click('#find-delivery');
  const activeStatus = await waitForText(pageC, '#site-notice-status', '正在使用 3.1.0');
  check(activeStatus.includes(activatedAtC), '接手台可复核当时实际启用的时间');

  // 用接手站正式入口验证新版真实启用和签收（设备 C 领取并启用 3.2.0 正式移交件）
  await claimDelivery(pageC, '独立站点甲', handover320.path);
  await pageC.click('#find-delivery');
  await pageC.click('#start-notice');
  await waitForText(pageC, '#site-notice-status', '正在使用 3.2.0');
  await pageC.goto(BASE + 'site-receipt.html');
  await pageC.fill('#receipt-site', '独立站点甲');
  await pageC.click('#site-receipt-lookup button');
  await pageC.waitForSelector('#site-receipt-export-details dl');
  const receiptDetail = await pageC.locator('#site-receipt-export-details').textContent();
  check(receiptDetail.includes('3.2.0') && receiptDetail.includes(BUILD_ID),
    '接手站正式入口可验证新版真实签收（版本与构建）');

  // 旧复测失败后，协调席仍可凭 3.2.0 自己的通过结果为另一接手点再放行一次
  const handover320Second = await nextDownloadPath();
  await downloadFromReader(coordPageB, '3.2.0', handover320Second.path);
  const stationF = await browser.newContext();
  await seed(stationF, stationSeed());
  const pageF = await stationF.newPage();
  await claimDelivery(pageF, '独立接手台丙', handover320Second.path);
  await pageF.click('#find-delivery');
  await pageF.click('#start-notice');
  await waitForText(pageF, '#site-notice-status', '正在使用 3.2.0');
  const activeF = await readLocal(pageF, K.siteNotices);
  check(activeF['独立接手台丙']?.version === '3.2.0',
    '失败之后仍可为另一接手点签发，独立接手台用实际下载的新版交件启用成功');

  // 跨窗口待核办理：失败尚未生效的独立站点，待核 → 另一窗口凭原号办理
  const stationG = await browser.newContext();
  await seed(stationG, stationSeed()); // 无失败结论
  const pageG1 = await stationG.newPage();
  const pageG2 = await stationG.newPage();
  await claimDelivery(pageG1, '独立站点丁', handover310.path);
  await pageG1.goto(BASE + 'release-handover.html');
  await pageG1.fill('#receiver', '独立站点丁');
  await pageG1.click('#find-delivery');
  await pageG1.click('#open-activation');
  const pendingText = await waitForText(pageG1, '#activation-request-status', '待核');
  const requestId = pendingText.split(' · ')[0];
  check(/^[a-f0-9-]{36}$/.test(requestId), '复测未完成时发起的首次启用被受理为待核并给出原号');

  await pageG2.goto(BASE + 'release-handover.html');
  await pageG2.fill('#receiver', '独立站点丁');
  await pageG2.fill('#activation-request-id', requestId);
  await pageG2.click('#activation-lookup button');
  await waitForText(pageG2, '#activation-request-status', '待核');
  await pageG2.click('#activation-approve');
  const approvedText = await waitForText(pageG2, '#activation-request-status', '已正式启用');
  check(approvedText.includes(requestId), '另一窗口凭原号找到该笔，核对后沿原号继续办理，无须重新领取');
  const activeG = await readLocal(pageG2, K.siteNotices);
  check(activeG['独立站点丁']?.version === '3.1.0'
    && approvedText.includes(activeG['独立站点丁'].activatedAt)
    && activeG['独立站点丁'].receivedAt === (await readLocal(pageG2, K.handovers))['独立站点丁'].receivedAt,
    '已在失去资格前正式启用的一笔，另一窗口查到实际启用时间、原正文和原签收时间');
  const detailG = await pageG2.locator('#activation-request-detail').textContent();
  check(detailG.includes('旧版值守正文 3.1.0'), '沿原号办理记录保留原正文');

  // 待核件在失败正式生效后仍能找到并核对失败
  const stationH = await browser.newContext();
  await seed(stationH, stationSeed());
  const pageH = await stationH.newPage();
  await claimDelivery(pageH, '独立站点戊', handover310.path);
  await pageH.goto(BASE + 'release-handover.html');
  await pageH.fill('#receiver', '独立站点戊');
  await pageH.click('#find-delivery');
  await pageH.click('#open-activation');
  const pendingH = await waitForText(pageH, '#activation-request-status', '待核');
  const requestHId = pendingH.split(' · ')[0];
  // 失败结论在待核之后正式生效
  await pageH.evaluate(([key, value]) => localStorage.setItem(key, value),
    [K.verdicts, JSON.stringify(verdictsFinal)]);
  await pageH.fill('#activation-request-id', requestHId);
  await pageH.click('#activation-lookup button');
  await waitForText(pageH, '#activation-request-status', '待核');
  await pageH.click('#activation-reject');
  const rejectedText = await waitForText(pageH, '#activation-request-status', '核对未通过');
  check(rejectedText.includes(requestHId) && rejectedText.includes(verdict310Final.id),
    '原待核件仍能找到，并凭正式生效的失败沿原号核对未通过');
  const activeH = await readLocal(pageH, K.siteNotices);
  check(!activeH?.['独立站点戊'], '核对未通过后该站点没有产生现行指引');

  await coordinator.close();
  for (const context of browser.contexts()) await context.close();
});

// ---------------------------------------------------------------------------
// 场景二：正常网络下旧版结果先返回且通过、未切新值守时，原旧件正常领取启用
// ---------------------------------------------------------------------------
await scenario('正常网络：旧复测通过且未切版，原旧件正常领取启用', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await seed(page, coordinatorSeed());
  await page.goto(BASE + 'release-service.html');
  await waitForText(page, '#service-state', '3.1.0 读者服务正在继续');
  await page.click('#service-recheck');
  const startedAt = Date.now();
  await waitForText(page, '#service-recheck-result', '复测通过', 6000);
  check(Date.now() - startedAt < 3000, `正常网络下旧版结果先返回（实测 ${Date.now() - startedAt}ms）`);
  const service = await readLocal(page, K.service);
  check(service && service.version === '3.1.0', '复测通过且未切到新值守时，3.1.0 现场服务保持不变');
  const verdicts = await readLocal(page, K.verdicts);
  check(Object.values(verdicts).some(v => v.version === '3.1.0' && v.approved === true),
    '通过的复测结论同样正式留痕');

  const handover = await nextDownloadPath();
  await downloadFromReader(page, '3.1.0', handover.path);
  const station = await browser.newContext();
  await seed(station, stationSeed());
  const stationPage = await station.newPage();
  await claimDelivery(stationPage, '正常站点', handover.path);
  await stationPage.click('#find-delivery');
  await stationPage.click('#start-notice');
  await waitForText(stationPage, '#site-notice-status', '正在使用 3.1.0');
  const active = await readLocal(stationPage, K.siteNotices);
  check(active['正常站点']?.version === '3.1.0', '原旧件在复测通过后可走完正常领取和启用');
  await context.close();
  await station.close();
});

console.log(`\n断言总数：${assertCount}`);
if (failures.length) {
  console.error(`失败场景：${failures.map(f => f.name).join('、')}`);
  process.exit(1);
}
console.log('全部场景通过。');
await browser.close();
