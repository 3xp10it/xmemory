/*
 * 核心判断逻辑测试：用 vm 加载 background.js，mock chrome.tabs / chrome.scripting。
 * 运行：node test/logic-test.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const M = 60 * 1000;
const now = Date.now();

function loadBackground(tabs, config, memMap) {
  const removed = [];
  const code = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

  const chrome = {
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} },
    },
    alarms: {
      get: async () => null,
      create() {},
      onAlarm: { addListener() {} },
    },
    storage: {
      local: {
        get: async () => ({ config }),
        set: async () => {},
      },
    },
    tabs: {
      query: async () => tabs,
      remove: async (id) => {
        removed.push(id);
      },
    },
    scripting: {
      executeScript: async ({ target }) => {
        const used = (memMap && memMap[target.tabId]) || 0;
        return [{ result: { usedMB: used, totalMB: used } }];
      },
    },
  };

  const sandbox = { chrome, console, Date, Math, Promise, URL, Number, Object, String, Array, JSON, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  return { removed, checkAndClose: sandbox.checkAndClose, getStatus: sandbox.getStatus };
}

let pass = 0;
let fail = 0;

function check(name, actual, expect) {
  const ok = JSON.stringify(actual) === JSON.stringify(expect);
  console.log(
    (ok ? 'PASS' : 'FAIL') +
      '  ' +
      name +
      '  actual=' +
      JSON.stringify(actual) +
      ' expect=' +
      JSON.stringify(expect)
  );
  if (ok) pass++;
  else fail++;
}

function makeTabs() {
  return [
    { id: 1, active: true, lastAccessed: now - 10 * M, url: 'https://a.com/' },
    { id: 2, active: false, lastAccessed: now - 6 * M, url: 'https://b.com/' },
    { id: 3, active: false, lastAccessed: now - 6 * M, url: 'https://c.com/' },
    { id: 4, active: false, audible: true, lastAccessed: now - 10 * M, url: 'https://d.com/' },
    { id: 5, active: false, pinned: true, lastAccessed: now - 10 * M, url: 'https://e.com/' },
    { id: 6, active: false, lastAccessed: now - 10 * M, url: 'chrome://settings/' },
    { id: 7, active: false, lastAccessed: now - 3 * M, url: 'https://f.com/' },
  ];
}

// 站点规则专用：全部不活跃 6 分钟、内存 400MB
function ruleTabs() {
  return [
    { id: 11, active: false, lastAccessed: now - 6 * M, url: 'https://www.b.com/x' },
    { id: 12, active: false, lastAccessed: now - 6 * M, url: 'https://a.c.com/x' },
    { id: 13, active: false, lastAccessed: now - 6 * M, url: 'https://d.com/x' },
    { id: 14, active: false, lastAccessed: now - 6 * M, url: 'https://e.com/x' },
  ];
}

const memMap = { 1: 800, 2: 400, 3: 100, 4: 500, 5: 500, 7: 800 };
const ruleMemMap = { 11: 400, 12: 400, 13: 400, 14: 400, 21: 400 };
const baseCfg = {
  enabled: true,
  idleMinutes: 5,
  memoryThresholdMB: 100,
  skipAudible: true,
  skipPinned: true,
};

(async () => {
  // 1. 默认：只关「超时 + 内存达标」的 #2 #3
  {
    const ctx = loadBackground(makeTabs(), baseCfg, memMap);
    await ctx.checkAndClose();
    check('默认关 #2 #3（超时+内存达标）', ctx.removed, [2, 3]);
  }

  // 2. 阈值 0：只看时间，关 #2 #3
  {
    const ctx = loadBackground(makeTabs(), Object.assign({}, baseCfg, { memoryThresholdMB: 0 }), memMap);
    await ctx.checkAndClose();
    check('阈值 0 只看时间，关 #2 #3', ctx.removed, [2, 3]);
  }

  // 3. 关闭有声/固定保护 + 阈值 0：关 #2 #3 #4 #5
  {
    const cfg = Object.assign({}, baseCfg, {
      memoryThresholdMB: 0,
      skipAudible: false,
      skipPinned: false,
    });
    const ctx = loadBackground(makeTabs(), cfg, memMap);
    await ctx.checkAndClose();
    check('关掉保护后有声/固定也关', ctx.removed, [2, 3, 4, 5]);
  }

  // 4. 阈值 500：#2 是 400 不达标，其余被保护或跳过
  {
    const ctx = loadBackground(makeTabs(), Object.assign({}, baseCfg, { memoryThresholdMB: 500 }), memMap);
    await ctx.checkAndClose();
    check('阈值 500 时 #2 不达标', ctx.removed, []);
  }

  // 5. 总开关关闭
  {
    const ctx = loadBackground(makeTabs(), Object.assign({}, baseCfg, { enabled: false }), memMap);
    await ctx.checkAndClose();
    check('总开关关闭时不关', ctx.removed, []);
  }

  // 6. 阈值 1 分钟：超时的 #2 #3 #7 中，#2(400) 和 #7(800) 达标
  {
    const ctx = loadBackground(makeTabs(), Object.assign({}, baseCfg, { idleMinutes: 1 }), memMap);
    await ctx.checkAndClose();
    check('1 分钟阈值，关 #2 #3 #7', ctx.removed, [2, 3, 7]);
  }

  // 7. 站点规则覆盖全局：全局 10 分钟，b.com 1 分钟，c.com 永不关
  {
    const cfg = Object.assign({}, baseCfg, {
      idleMinutes: 10,
      siteRules: { 'b.com': 1, 'c.com': 0 },
    });
    const ctx = loadBackground(ruleTabs(), cfg, ruleMemMap);
    await ctx.checkAndClose();
    check('站点规则覆盖全局 + 0=永不关', ctx.removed, [11]);
  }

  // 8. 规则 0 的站点即使全局很短也不关
  {
    const cfg = Object.assign({}, baseCfg, {
      idleMinutes: 3,
      siteRules: { 'c.com': 0 },
    });
    const ctx = loadBackground(ruleTabs(), cfg, ruleMemMap);
    await ctx.checkAndClose();
    check('规则 0 的站点常驻', ctx.removed, [11, 13, 14]);
  }

  // 9. 更具体的域名规则优先
  {
    const tabs = [
      { id: 21, active: false, lastAccessed: now - 6 * M, url: 'https://x.a.b.com/' },
    ];
    const cfg = Object.assign({}, baseCfg, {
      idleMinutes: 30,
      siteRules: { 'b.com': 30, 'a.b.com': 1 },
    });
    const ctx = loadBackground(tabs, cfg, ruleMemMap);
    await ctx.checkAndClose();
    check('子域名规则优先于父域名', ctx.removed, [21]);
  }

  // 10. 旧配置没有 siteRules 时照常工作
  {
    const ctx = loadBackground(ruleTabs(), baseCfg, ruleMemMap);
    await ctx.checkAndClose();
    check('无 siteRules 时用全局 5 分钟', ctx.removed, [11, 12, 13, 14]);
  }

  // 11. 状态里的倒计时按站点规则算
  {
    const cfg = Object.assign({}, baseCfg, {
      idleMinutes: 10,
      siteRules: { 'c.com': 0, 'd.com': 2 },
    });
    const ctx = loadBackground(ruleTabs(), cfg, ruleMemMap);
    const status = await ctx.getStatus();
    const byId = {};
    status.tabs.forEach((t) => (byId[t.id] = t));
    check('倒计时按站点规则', [byId[11].remainSec, byId[12].remainSec, byId[13].remainSec, byId[14].remainSec], [240, null, 0, 240]);
    check('状态返回命中的规则', [byId[11].ruleHost, byId[11].ruleMinutes, byId[13].ruleHost], [null, null, 'd.com']);
  }

  // 12. 出厂默认值：10 分钟 / 50 MB
  {
    const ctx = loadBackground(ruleTabs(), {}, ruleMemMap);
    const status = await ctx.getStatus();
    check('默认配置 10 分钟 / 50 MB', [status.config.idleMinutes, status.config.memoryThresholdMB], [10, 50]);
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
