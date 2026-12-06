/*
 * xmemory - Service Worker
 *
 * 每分钟检查所有标签页：
 *   不是活动标签页、超过设定时间没被访问、且 JS 堆内存超过阈值 → 关闭。
 *   超时时间可以被「网站规则」按域名覆盖；规则值为 0 表示该站永不自动关闭。
 *
 * 说明：Chrome 稳定版没有 API 能直接读单个标签页的进程内存，
 * 这里通过注入脚本读取 performance.memory.usedJSHeapSize（JS 堆），
 * 它通常约为进程总内存的 1/3–1/2，所以阈值需要按 JS 堆来设。
 */
const DEFAULT_CONFIG = {
  enabled: true,
  idleMinutes: 10,
  memoryThresholdMB: 50, // JS 堆阈值（约为进程内存的 1/3），0 = 只看时间
  skipAudible: true,
  skipPinned: true,
  siteRules: {}, // 域名 -> 分钟；0 = 该站永不自动关闭
};

const ALARM = 'sm-check';

async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  const cfg = Object.assign({}, DEFAULT_CONFIG, config || {});
  if (!cfg.siteRules || typeof cfg.siteRules !== 'object' || Array.isArray(cfg.siteRules)) {
    cfg.siteRules = {};
  }
  return cfg;
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(ALARM);
  if (!existing) {
    chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await getConfig();
  await chrome.storage.local.set({ config: cfg });
  await ensureAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
});

// 只处理普通网页，chrome://、扩展页等无法注入
function isInjectable(url) {
  return /^https?:/i.test(url || '');
}

// 把 URL / 用户输入的域名统一成用于匹配的主机名
function normalizeHost(value) {
  if (!value) return '';
  let s = String(value).trim().toLowerCase();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch (e) {
      return '';
    }
  }
  s = s.split('/')[0].split('?')[0].split('#')[0].split('@').pop().split(':')[0];
  return s.replace(/^www\./, '').replace(/\.$/, '');
}

function clampMinutes(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(240, Math.round(n)));
}

// 找该 URL 对应的站点规则：完全匹配优先，其次最长后缀匹配（含子域名）
function matchSiteRule(url, rules) {
  const host = normalizeHost(url);
  if (!host || !rules) return null;

  let best = null;
  for (const key of Object.keys(rules)) {
    const ruleHost = normalizeHost(key);
    const minutes = clampMinutes(rules[key]);
    if (!ruleHost || minutes == null) continue;
    if (host !== ruleHost && !host.endsWith('.' + ruleHost)) continue;
    if (!best || ruleHost.length > best.host.length) {
      best = { host: ruleHost, minutes };
    }
  }
  return best;
}

// 每 60 秒才真正判定一次，所以分钟数取整即可
function effectiveMinutes(url, cfg) {
  const globalMinutes = clampMinutes(cfg.idleMinutes);
  const global = globalMinutes == null || globalMinutes < 1 ? 5 : globalMinutes;
  const rule = matchSiteRule(url, cfg.siteRules);
  return rule ? { minutes: rule.minutes, rule, global } : { minutes: global, rule: null, global };
}

async function getTabMemory(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const m = performance.memory;
        return m
          ? {
              usedMB: Math.round(m.usedJSHeapSize / 1048576),
              totalMB: Math.round(m.totalJSHeapSize / 1048576),
            }
          : null;
      },
    });
    return res ? res.result : null;
  } catch (e) {
    return null;
  }
}

async function checkAndClose() {
  const cfg = await getConfig();
  if (!cfg.enabled) return { closed: 0, checked: 0 };

  const memLimit = Math.max(0, Number(cfg.memoryThresholdMB) || 0);
  const now = Date.now();
  const tabs = await chrome.tabs.query({});
  let closed = 0;
  let checked = 0;

  for (const tab of tabs) {
    if (tab.id == null) continue;
    if (tab.active) continue;
    if (cfg.skipPinned && tab.pinned) continue;
    if (cfg.skipAudible && tab.audible) continue;
    if (!isInjectable(tab.url)) continue;
    if (!tab.lastAccessed) continue;

    // 按站点取实际时限；0 = 永不关闭
    const minutes = effectiveMinutes(tab.url, cfg).minutes;
    if (minutes === 0) continue;
    if (now - tab.lastAccessed < minutes * 60 * 1000) continue;

    checked++;

    if (memLimit > 0) {
      const mem = await getTabMemory(tab.id);
      if (!mem || mem.usedMB < memLimit) continue;
    }

    try {
      await chrome.tabs.remove(tab.id);
      closed++;
    } catch (e) {
      /* ignore */
    }
  }

  return { closed, checked };
}

async function getStatus() {
  const cfg = await getConfig();
  const now = Date.now();
  const tabs = await chrome.tabs.query({});

  const list = [];
  for (const t of tabs) {
    if (t.id == null) continue;
    if (!isInjectable(t.url)) continue;

    const last = t.lastAccessed || now;
    const idleMs = Math.max(0, now - last);
    const eff = effectiveMinutes(t.url, cfg);

    let memMB = null;
    if (!t.active) {
      const mem = await getTabMemory(t.id);
      if (mem) memMB = mem.usedMB;
    }

    list.push({
      id: t.id,
      title: t.title || '(无标题)',
      host: normalizeHost(t.url),
      active: !!t.active,
      audible: !!t.audible,
      pinned: !!t.pinned,
      idleSec: Math.round(idleMs / 1000),
      remainSec:
        t.active || eff.minutes === 0
          ? null
          : Math.max(0, Math.round((eff.minutes * 60 * 1000 - idleMs) / 1000)),
      ruleHost: eff.rule ? eff.rule.host : null,
      ruleMinutes: eff.rule ? eff.rule.minutes : null,
      memMB: memMB,
    });
  }

  list.sort((a, b) => (b.memMB || 0) - (a.memMB || 0));

  return { config: cfg, tabs: list };
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== ALARM) return;
  await checkAndClose();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'check-now') {
    checkAndClose().then((r) => sendResponse(r));
    return true;
  }

  if (msg.type === 'get-status') {
    getStatus().then((r) => sendResponse(r));
    return true;
  }
});
