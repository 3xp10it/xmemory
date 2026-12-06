/* xmemory - popup 逻辑 */
const $ = (id) => document.getElementById(id);

function fmt(sec) {
  if (sec == null) return '—';
  if (sec < 60) return sec + 's';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m + 'm' + (s ? s + 's' : '');
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 与 background.js 的 normalizeHost 保持同一套规则
function normalizeHostInput(raw) {
  let s = String(raw || '').trim().toLowerCase();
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

async function getStatus() {
  try {
    return await chrome.runtime.sendMessage({ type: 'get-status' });
  } catch (e) {
    return null;
  }
}

function setHint(text) {
  $('hint').textContent = text;
}

function render(status) {
  if (!status) {
    $('tabCount').textContent = '--';
    $('overCount').textContent = '--';
    $('tabList').innerHTML = '<li class="empty">读取失败，点下面按钮重试</li>';
    $('ruleCount').textContent = '';
    $('ruleList').innerHTML = '<li class="empty">读取失败</li>';
    return;
  }

  const tabs = status.tabs || [];
  const limit = Number(status.config.memoryThresholdMB) || 0;
  const over = tabs.filter((t) => limit > 0 && (t.memMB || 0) >= limit).length;

  $('tabCount').textContent = tabs.length;
  $('overCount').textContent = over;

  if (!tabs.length) {
    $('tabList').innerHTML = '<li class="empty">当前没有可管理的标签页</li>';
    $('listHint').textContent = '';
  } else {
    $('listHint').textContent = tabs.length + ' 个';
    $('tabList').innerHTML = tabs
      .map((t) => {
        const name = escapeHtml(t.title).slice(0, 34);
        let ruleDesc = '';
        if (t.ruleMinutes === 0) ruleDesc = ' · 规则：永不关闭';
        else if (t.ruleHost) ruleDesc = ' · 规则：' + t.ruleHost + ' ' + t.ruleMinutes + '分钟';
        const tip = escapeHtml((t.title || '') + ' · ' + (t.host || '') + ruleDesc);

        const mem = t.memMB != null ? t.memMB + 'M' : '—';
        const overClass = limit > 0 && (t.memMB || 0) >= limit ? ' over' : '';
        const memHtml = '<span class="mem' + overClass + '">' + mem + '</span>';

        let right;
        if (t.active) {
          right = '<span class="tag active">当前</span>';
        } else if (t.audible) {
          right = '<span class="tag warn">有声</span>';
        } else if (t.ruleMinutes === 0) {
          right = '<span class="tag stay">常驻</span>' + memHtml;
        } else {
          right = memHtml + '<span class="remain">' + fmt(t.remainSec) + '</span>';
        }

        return (
          '<li><span class="dot' +
          (t.active ? ' on' : '') +
          '"></span><span class="name" title="' +
          tip +
          '">' +
          name +
          '</span>' +
          right +
          '</li>'
        );
      })
      .join('');
  }

  renderRules(status.config.siteRules || {});
}

let editingRuleHost = null; // 正在行内编辑的域名，编辑期间不要重绘列表
let finishEdit = null; // 当前编辑的保存回调，供「保存」按钮调用

function renderRules(rules) {
  const entries = Object.keys(rules)
    .sort()
    .map((host) => [host, Number(rules[host]) || 0]);
  $('ruleCount').textContent = entries.length ? entries.length + ' 条' : '';

  if (editingRuleHost) return; // 保住正在编辑的输入框，别被 5 秒刷新冲掉
  if (!entries.length) {
    $('ruleList').innerHTML = '<li class="empty">还没有规则，所有网站用上面的默认时限</li>';
    return;
  }

  $('ruleList').innerHTML = entries
    .map(([host, minutes]) => {
      const shown = minutes === 0 ? '永不关闭' : minutes + ' 分钟';
      return (
        '<li><span class="rule-host" title="' +
        escapeHtml(host) +
        '">' +
        escapeHtml(host) +
        '</span><span class="rule-mins' +
        (minutes === 0 ? ' never' : '') +
        '" data-host="' +
        escapeHtml(host) +
        '" data-minutes="' +
        minutes +
        '" title="点击修改">' +
        shown +
        '</span><button type="button" class="del-rule" data-host="' +
        escapeHtml(host) +
        '" title="删除规则">×</button></li>'
      );
    })
    .join('');
}

// 行内编辑：点分钟数 → 输入 → 回车 / 点「保存」提交，Esc 取消
function startEditRule(el) {
  if (el.classList.contains('rule-edit')) return;
  const host = el.dataset.host;
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.max = '240';
  input.step = '1';
  input.className = 'rule-mins rule-edit';
  input.value = el.dataset.minutes;
  input.dataset.host = host;
  input.title = '回车保存，Esc 取消';

  // 必须在 replaceWith 之前取兄弟节点，否则 el 已脱离 DOM，parentElement 为 null
  const btn = el.parentElement ? el.parentElement.querySelector('.del-rule') : null;
  el.replaceWith(input);
  editingRuleHost = host;

  // 编辑期间把右边的 × 换成「保存」
  if (btn) {
    btn.classList.remove('del-rule');
    btn.classList.add('save-rule');
    btn.textContent = '保存';
    btn.title = '保存修改';
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // 别让 input 先失焦触发保存
  }

  input.focus();
  input.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    editingRuleHost = null;
    finishEdit = null;
    const raw = Number(input.value);
    if (save && Number.isFinite(raw) && raw >= 0 && raw <= 240) {
      const status = await getStatus();
      const rules = Object.assign({}, (status && status.config && status.config.siteRules) || {});
      rules[host] = Math.round(raw);
      await writeRules(rules);
      setHint('已修改：' + host + ' → ' + (rules[host] === 0 ? '永不关闭' : rules[host] + ' 分钟'));
    } else {
      setHint('');
    }
    refresh();
  };
  finishEdit = finish;

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

async function writeRules(rules) {
  const { config } = await chrome.storage.local.get('config');
  await chrome.storage.local.set({
    config: Object.assign({}, config || {}, { siteRules: rules }),
  });
}

// 把网站规则表单预填成「当前标签页」的域名和它当前生效的分钟数
async function fillCurrentSite(status) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url || !/^https?:/i.test(tab.url)) return false;
    const host = normalizeHostInput(tab.url);
    if (!host) return false;

    const st = status || (await getStatus());
    const current = ((st && st.tabs) || []).find((t) => t.active && t.host === host);
    const cfg = (st && st.config) || {};
    const minutes =
      current && current.ruleMinutes != null
        ? current.ruleMinutes
        : Number(cfg.idleMinutes) || 10;

    $('ruleHost').value = host;
    $('ruleMinutes').value = String(minutes);
    return true;
  } catch (e) {
    return false;
  }
}

async function loadConfig() {
  const status = await getStatus();
  if (!status) return;
  const cfg = status.config;
  $('enabled').checked = cfg.enabled;
  $('idleMinutes').value = cfg.idleMinutes;
  $('memoryThresholdMB').value = cfg.memoryThresholdMB;
  $('skipAudible').checked = cfg.skipAudible;
  $('skipPinned').checked = cfg.skipPinned;
  renderRules(cfg.siteRules || {});
}

async function saveConfig() {
  // 保留网站规则，别被表单覆盖掉
  const { config: old } = await chrome.storage.local.get('config');
  const cfg = Object.assign({}, old || {}, {
    enabled: $('enabled').checked,
    idleMinutes: Math.max(1, Math.min(240, Number($('idleMinutes').value) || 5)),
    memoryThresholdMB: Math.max(0, Number($('memoryThresholdMB').value) || 0),
    skipAudible: $('skipAudible').checked,
    skipPinned: $('skipPinned').checked,
  });
  await chrome.storage.local.set({ config: cfg });
  refresh();
}

async function refresh() {
  const status = await getStatus();
  render(status);
}

$('enabled').addEventListener('change', saveConfig);
['idleMinutes', 'memoryThresholdMB', 'skipAudible', 'skipPinned'].forEach((id) => {
  $(id).addEventListener('change', saveConfig);
});

$('addRule').addEventListener('click', async () => {
  const host = normalizeHostInput($('ruleHost').value);
  const raw = Number($('ruleMinutes').value);
  if (!host) {
    setHint('请填写域名');
    return;
  }
  if (!Number.isFinite(raw) || raw < 0 || raw > 240) {
    setHint('分钟数填 0–240');
    return;
  }

  const status = await getStatus();
  const rules = Object.assign({}, (status && status.config && status.config.siteRules) || {});
  rules[host] = Math.round(raw);
  await writeRules(rules);

  $('ruleHost').value = '';
  $('ruleMinutes').value = '';
  setHint('已保存：' + host + ' → ' + (rules[host] === 0 ? '永不关闭' : rules[host] + ' 分钟'));
  refresh();
});

$('useCurrent').addEventListener('click', async () => {
  const ok = await fillCurrentSite();
  setHint(ok ? '已填入当前网站，改好分钟数后点添加' : '当前页面没有可用域名');
});

$('ruleList').addEventListener('click', async (e) => {
  const saveBtn = e.target.closest('.save-rule');
  if (saveBtn && finishEdit) {
    finishEdit(true);
    return;
  }
  const mins = e.target.closest('.rule-mins');
  if (mins && !mins.classList.contains('rule-edit')) {
    startEditRule(mins);
    return;
  }
  const btn = e.target.closest('.del-rule');
  if (!btn) return;
  const status = await getStatus();
  const rules = Object.assign({}, (status && status.config && status.config.siteRules) || {});
  delete rules[btn.dataset.host];
  await writeRules(rules);
  setHint('已删除规则：' + btn.dataset.host);
  refresh();
});

$('checkNow').addEventListener('click', async () => {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'check-now' });
    setHint(r ? `检查了 ${r.checked} 个，关闭 ${r.closed} 个` : '检查失败');
  } catch (e) {
    setHint('检查失败');
  }
  refresh();
});

(async function init() {
  await loadConfig();
  const status = await getStatus();
  render(status);
  await fillCurrentSite(status);
  setInterval(refresh, 5000);
})();
