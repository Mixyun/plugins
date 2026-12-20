# Mixyun 插件市场

本仓库是 Mixyun 的独立插件索引与插件集合，遵循 Mixyun 当前插件规范（插件 API 2）。Mixyun 读取仓库根目录的 `registry.json`，再从索引所在目录下的 `plugins/<id>/` 下载插件清单与文件。这里只放公开的自制插件和索引，不包含主程序代码、私有数据或未授权的第三方内容。

- 索引地址（无需登录，匿名可访问）：`https://mixyun-market.shizuku11451.workers.dev/registry.json`
- 默认分支：`main`
- 通过 Cloudflare Workers Static Assets 分发，GitHub 用于源码审核与校验。
- `registry.json` 位于根目录并省略 `baseUrl`，因此所有相对路径都从该索引的同级目录解析，即 `https://mixyun-market.shizuku11451.workers.dev/`。

## 发布到 Cloudflare

运行 `node scripts/build-market.mjs` 校验索引并将登记文件复制到 `dist/`。首次运行 `npx wrangler@4.176.0 login`，随后运行 `npx wrangler@4.176.0 deploy` 发布。

自动部署使用仓库变量 `CLOUDFLARE_ACCOUNT_ID` 和仓库密钥 `CLOUDFLARE_API_TOKEN`（仅目标账户的 Workers Scripts 编辑权限）。配置后，`main` 推送通过验证时发布。可在 Actions 手动运行 Validate registry 重新发布 `main`。

## 目录中的插件

| 插件 id | 名称 | 版本 | 音源 | 权限 | 说明 |
|---|---|---|---|---|---|
| `remaining-time` | Remaining Time | 1.0.1 | — | `playback` | 在播放页和侧边栏显示当前曲目与队列的剩余时间。 |
| `kugou` | 酷狗音乐 | 1.0.2 | `kugou` | `network`, `playback` | 接入酷狗音乐公开搜索与免费音频播放。 |
| `qqmusic` | QQ 音乐 | 1.0.2 | `qqmusic` | `network`, `playback` | 接入 QQ 音乐公开搜索、音频解析与歌词服务。 |
| `bilibili` | 哔哩哔哩 | 1.1.1 | `bilibili` | `network`, `playback`, `storage` | 接入哔哩哔哩扫码登录、视频搜索、BV 号解析与 DASH 音频流播放。 |
| `netease` | 网易云音乐 | 1.1.4 | `netease` | `network`, `playback`, `storage` | 接入网易云音乐搜索、音质解析、歌词、专辑歌单、漫游与扫码登录。 |

`remaining-time` 只读取播放器状态，不访问网络、不发送通知、不保存任何数据。

### 安装

1. 找到 Mixyun 的 `settings.json`（通常在 Mixyun 数据目录下；可通过“设置 › 通用 › 高级 › 设置文件”或命令面板中的“Open the settings file”打开）。在顶层加入或修改：

   ```json
   "registryUrl": "https://mixyun-market.shizuku11451.workers.dev/registry.json"
   ```

   Mixyun 运行时保存文件会自动应用；也可以在启动前修改。`registryUrl` 必须是 HTTPS 地址。
2. 打开 Mixyun 的 Marketplace（侧边栏商店图标，或“设置 › 插件”中的 get plugins）。市场会缓存索引 10 分钟，可按 <kbd>F5</kbd>（macOS 为 <kbd>⇧</kbd><kbd>⌘</kbd><kbd>R</kbd>）立即重新读取。
3. 在插件列表中选择 `Remaining Time` 的 **install**，安装完成后按提示启用并信任该插件。
4. 启用后可在侧边栏看到 `remaining time` 页面，在正在播放页面看到同名小组件，并在命令面板使用 `Remaining time: announce`。

## 仓库结构

```text
registry.json                         根索引；baseUrl 省略
plugins/
  <id>/
    plugin.json                       插件清单
    index.js                          插件 ES 模块（Mixyun 运行它）
    index.ts                          可选源码，不列入 files
scripts/
  validate.mjs                        无第三方依赖的索引/清单/路径校验脚本
.github/workflows/validate.yml        PR 与 main 上的自动校验
README.md
```

## `registry.json` 目录格式

```json
{
  "version": 2,
  "themes": [],
  "plugins": [
    {
      "id": "remaining-time",
      "name": "Remaining Time",
      "version": "1.0.0",
      "author": "你的名字",
      "description": "一句话说明插件做什么。",
      "path": "plugins/remaining-time",
      "files": ["plugin.json", "index.js"],
      "checksums": {
        "plugin.json": "<plugin.json 的 64 位小写十六进制 SHA-256>",
        "index.js": "<index.js 的 64 位小写十六进制 SHA-256>"
      },
      "permissions": ["playback"],
      "api": 2
    }
  ]
}
```

- `version`：索引格式版本，当前固定为 `2`，与 Mixyun 原生市场的索引格式一致；该格式支持每个条目的 `checksums` 逐文件校验。旧客户端不校验此字段，仍可读取。
- `baseUrl`：必须省略。Mixyun 会以 `registry.json` 的 URL 所在目录作为基准，插件文件按 `path` 拼接下载地址。
- `themes` / `plugins`：数组，当前只收录插件，`themes` 保持为空数组。若以后收录主题，`path` 必须是 `themes/<id>`，清单为 `theme.json`。
- 每个插件条目：
  - `id`：小写字母、数字和连字符，且以字母或数字开头；必须与文件夹名和 `plugin.json` 的 `id` 一致。
  - `name`、`version`、`author`、`description`：必填，且与 `plugin.json` 保持一致；`name` 最多 60 个 UTF-8 字节；`version` 为语义化版本（如 `1.0.0`）。
  - `path`：固定为 `plugins/<id>`。
  - `files`：相对于插件目录的文件列表（1–64 个），不能是绝对路径或包含 `.`、`..` 路径段；必须包含 `plugin.json` 和 `main` 指定的 `.js` 文件，并与 `plugin.json` 的 `files` 集合一致。索引只下载这里列出的文件。
  - `checksums`：必填对象，键必须与 `files` 完全一致，值为对应文件内容的 64 位小写十六进制 SHA-256。旧版 Mixyun 会忽略未知字段，仍可正常读取；新版客户端可用它校验下载文件。
  - `icon`：可选，插件市场卡片图标，例如 `images/icon.png`。支持 PNG、JPEG 和 WebP。请在 `plugin.json` 和 `registry.json` 填写相同的相对路径，并将图片加入两处 `files` 及索引的 `checksums`。现有五个插件均提供图标。网易云和哔哩哔哩沿用客户端的 Simple Icons 图形，QQ 音乐和酷狗沿用客户端的 App Store 图标（414603431、472208016），Remaining Time 使用客户端的时钟图形。
- `source`：可选，插件接入的音源标识（如 `netease`、`qqmusic`、`kugou`、`bilibili`），与 `plugin.json` 一致。非音源插件省略；旧插件也可以省略，Mixyun 会显示默认图标。
  - `permissions`：与 `plugin.json` 一致，只能使用下方权限表中的值。
  - `api`：固定为 `2`，表示适用于 Mixyun 当前的插件 API。

## `plugin.json` 与插件模块

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "author": "你的名字",
  "description": "一句话说明插件做什么。",
  "main": "index.js",
  "api": 2,
  "permissions": ["playback"],
  "files": ["plugin.json", "index.js"]
}
```

- `icon`：可选，插件市场卡片图标，例如 `images/icon.png`。支持 PNG、JPEG 和 WebP。请在 `plugin.json` 和 `registry.json` 填写相同的相对路径，并将图片加入两处 `files` 及索引的 `checksums`。现有五个插件均提供图标。网易云和哔哩哔哩沿用客户端的 Simple Icons 图形，QQ 音乐和酷狗沿用客户端的 App Store 图标（414603431、472208016），Remaining Time 使用客户端的时钟图形。
- `source`：可选，插件接入的音源标识，须与 `registry.json` 中一致；非音源插件省略。
- `main`：插件入口 ES 模块，必须是插件目录内的 `.js` 文件。
- `files`：需要安装的文件清单，至少包含 `plugin.json` 与 `main`；源码文件（如 `index.ts`）可以留在仓库中，但不要列入 `files`。
- 模块默认导出一个 `activate(api)` 函数；返回的清理函数会在禁用、更新、移除插件或 Mixyun 退出时调用。插件通过 `api.ui`、`api.commands`、`api.player` 等接口扩展功能。
- 插件运行在 Mixyun 内置的 JavaScript 引擎中，没有 DOM、`window`、`localStorage`。请避免压缩或混淆代码，并在停用时清理定时器和事件监听。

## 权限说明

权限用于在安装和启用前告知用户插件会做什么，Mixyun 会展示但不会强制限制；用户仍然需要信任插件后才会启用。

| 权限 | 含义 |
|---|---|
| `playback` | 控制播放器、读取播放状态和队列 |
| `network` | 访问互联网 |
| `notifications` | 显示桌面通知 |
| `storage` | 在本地保存插件数据（最多 1 MB） |

本仓库当前收录的 `remaining-time` 只声明 `playback`，不发起任何网络请求。新增插件如果访问网络，必须声明 `network`，并在 `description` 中说明用途。

## 投稿与更新

1. 新建分支（例如 `feat/add-<id>` 或 `fix/<id>`），不要直接向 `main` 提交。
2. 在 `plugins/<id>/` 下添加 `plugin.json` 和 `index.js`，并在 `registry.json` 的 `plugins` 中新增对应条目；更新已有插件时同时提高 `version`，并保持 `registry.json` 与 `plugin.json` 完全一致。
3. 在仓库根目录运行校验：

   ```sh
   node scripts/validate.mjs
   ```

4. 提交一个聚焦的 commit，推送分支并使用 Pull Request 合入 `main`。PR 会自动运行 `Validate registry` 工作流；请等待校验通过和人工审查后再由维护者合并。
5. 插件必须是自制或已获授权的内容，不冒充官方，不使用未授权品牌标识，不携带私有数据或密钥。

## 自动校验

`scripts/validate.mjs` 只依赖 Node.js 内置模块，检查以下索引与清单路径一致性：

- `registry.json` 是合法 JSON，`version` 为 2，省略 `baseUrl`，`themes` 与 `plugins` 为数组；
- 每个条目的 `id` 唯一且合法，`path` 必须等于所在类型的 `<folder>/<id>`；
- `files` 中的路径安全、无目录穿越，且每个列出的文件都真实存在、为普通文件且不超过 8 MB；
- `checksums` 与 `files` 的键集合完全一致，每个值都是 64 位小写十六进制，并与实际文件内容的 SHA-256 匹配；
- `plugin.json` 存在且可解析，其 `id`、`name`、`version`、`author`、`description`、`source`（可选）、`permissions`、`api` 与索引一致；
- `plugin.json` 的 `main` 是合法的 `.js` 文件并包含在 `files` 中，索引与清单的 `files` 集合一致；
- `plugins/` 下每个插件文件夹都在 `registry.json` 中有对应条目，避免遗漏登记。

工作流 `.github/workflows/validate.yml` 在 Pull Request 和推送到 `main` 时运行同一脚本，并执行 `tests/` 下的最小回归测试（`node --test tests/*.test.mjs`）。
