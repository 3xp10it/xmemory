# xmemory

有些网站（如抖音）会消耗大量内存。本扩展会在标签页长时间不活跃、且内存超过阈值时自动将其关闭，直接释放内存。

## 功能

- 每分钟检查所有标签页
- 标签页不是活动页、超过设定时间没被访问、且内存超过阈值 → 关闭
- 每个网站可以设置自己的时限，覆盖全局的「不活跃关闭（分钟）」
- 站点规则填 0 分钟 = 该网站永不自动关闭
- 正在播放声音的标签页默认不关（可关闭该保护）
- 固定标签页默认不关（可关闭该保护）
- popup 显示每个标签页的 JS 堆内存和关闭倒计时，按内存从大到小排序

## 重要：内存口径说明

任务管理器「标签页和扩展程序」里显示的内存是**进程私有内存**，Chrome 稳定版**没有扩展 API** 能读取它（`chrome.processes` 只在 Dev 版可用）。

本扩展读的是页面 **JS 堆内存**（`performance.memory.usedJSHeapSize`），它通常约为进程私有内存的 **1/3**：

| 任务管理器显示 | 本扩展的 JS 堆阈值 |
|---|---|
| 300 MB | 约 100 MB |
| 600 MB | 约 200 MB |
| 900 MB | 约 300 MB |

默认阈值是 **50 MB JS 堆**，对应任务管理器里约 150 MB 的标签页。不确定的话，先打开 popup 看每个标签页的实际 JS 堆值，再微调。设 **0** 表示只看时间、不看内存。

## 安装

1. 打开 Chrome，地址栏输入 `chrome://extensions/`
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」
4. 选择本目录
5. 打开 popup 确认状态

> 需要 Chrome 102+。安装时会提示「读取和更改所有网站上的数据」，因为要检查所有标签页的内存。

> 从旧版本升级：在 `chrome://extensions/` 点一下这个扩展的「重新加载」，配置和站点规则都还在。

## 使用

- **默认规则**：不活跃 10 分钟 + JS 堆 ≥ 50 MB（约等于任务管理器 150 MB）→ 关闭
- 「不活跃关闭（分钟）」是全局默认值，可调 1–240
- 「JS 堆阈值（MB）」可调，0 = 只看时间、不看内存
- 「网站规则」给指定域名单独设时限，优先级高于全局默认值
  - 域名可以直接粘贴完整网址，会自动取主机名；`www.` 前缀会自动去掉
  - `example.com` 会匹配 `example.com`、`www.example.com` 和任意子域名
  - 更具体的域名优先，例如 `a.example.com` 的规则覆盖 `example.com` 的规则
  - 点列表里的分钟数可直接修改：右侧 × 变成「保存」，回车或点保存提交，Esc 取消；非编辑状态 × 是删除；也可以在上边重复添加同一域名覆盖
  - **分钟填 0 = 该站永不自动关闭**，即使全局时限到了也不关
  - 打开面板时会自动填入当前标签页的域名和它当前生效的分钟数；点「重新填入当前网站」可随时恢复
- 标签页列表里，带「常驻」标记的就是命中了 0 分钟规则的站点；鼠标悬停标题能看到命中的规则
- 「立即检查一次」手动触发，会显示检查了几个、关了几个

## 注意

- **关闭后无法恢复**，只能重新打开。介意的话把阈值调高或时间调长
- 只处理 `http://` / `https://` 页面，`chrome://`、扩展页、本地文件无法注入，会跳过
- `performance.memory` 的值可能明显小于任务管理器里显示的进程内存，这是正常的
- 多个窗口时，每个窗口的活动标签页都算「活跃」，不会被关
- 站点规则只影响**超时判定**，不影响内存阈值和播放/固定保护

## 原理

1. `background.js` 用 `chrome.alarms` 每分钟触发一次
2. `chrome.tabs.query({})` 拿到所有标签页
3. 过滤掉：活动页、固定页、有声页、非 http(s) 页、未超时的页
4. 超时时间按 URL 主机名查 `config.siteRules`：命中则用站点值，否则用 `config.idleMinutes`；站点值 0 直接跳过
5. 对剩下的标签页用 `chrome.scripting.executeScript({ world: 'MAIN' })` 读 `performance.memory.usedJSHeapSize`
6. 超过阈值就 `chrome.tabs.remove(tab.id)`
7. popup 通过 `chrome.runtime.sendMessage({ type: 'get-status' })` 拿状态并渲染，倒计时按每个标签页实际生效的时限计算

配置存在 `chrome.storage.local` 的 `config` 里：

```js
{
  enabled: true,
  idleMinutes: 10,
  memoryThresholdMB: 50,
  skipAudible: true,
  skipPinned: true,
  siteRules: {
    "bilibili.com": 30,
    "twitter.com": 0   // 永不关闭
  }
}
```

## 文件结构

```
xmemory/
├── manifest.json      # MV3 清单
├── background.js      # Service Worker：定时检查 + 站点规则 + 内存判断 + 关闭
├── popup.html/css/js  # 面板：开关、标签页列表、全局设置、网站规则
├── icons/             # 16/48/128 图标
├── gen_icons.py       # 图标生成脚本（纯标准库）
└── test/logic-test.js # 核心判断逻辑的 Node 测试
```

## 测试

```bash
node test/logic-test.js
```

用 `vm` 加载 `background.js`，mock `chrome.tabs` / `chrome.scripting`，验证活动页、固定页、有声页、内存阈值、时间阈值、站点规则覆盖、0=永不关闭、子域名优先级和状态倒计时等边界。
