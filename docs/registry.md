# 插件清单与索引规范

[开发与投稿](../CONTRIBUTING.md) · [最小清单](../examples/hello-mixyun/plugin.json) · [实际索引](../registry.json)

`plugin.json` 描述一个插件，`registry.json` 汇总所有插件。改完清单后，在仓库根目录运行 `node scripts/validate.mjs --sync <id>`，将 `<id>` 换成目录名。

## 插件清单

| 字段 | 约定 |
| --- | --- |
| `id` | 与目录名一致，1–64 个小写字母、数字或连字符，首字符为字母或数字。发布后保持稳定 |
| `name` | 市场卡片名称，最多 60 个 UTF-8 字节 |
| `version` | 插件版本，如 `1.0.0`。代码、清单或图片变更时递增 |
| `author`、`description` | 作者与插件用途。涉及联网时说明访问的服务 |
| `api` | 当前插件 API 版本为数字 `2` |
| `main` | 入口 ES 模块，例如 `index.js`，默认导出 `activate(api)` |
| `files` | 安装文件的相对路径数组，含 `plugin.json`、入口及插件所需资源。1–64 个文件，单个最多 8 MiB |
| `source` | 可选的音源标识，如 `netease`。客户端可据此选择品牌图标，实际音源由 `api.sources.register` 注册 |
| `icon` | 插件内的 PNG、JPEG 或 WebP 文件，如 `images/icon.png`。需同时列入 `files`。使用 `sources.provider` 的音源插件须提供图标 |
| `permissions` | 所需权限的字符串数组，无权限时填 `[]` |

文件路径使用 `/` 分隔，每段以字母、数字、下划线或连字符开头，后续还可使用点。使用普通文件，避免绝对路径、`..`、软链接和外部 URL。若用 TypeScript 开发，将编译后的 JavaScript 列入 `files`，测试和开发源码留在发布清单之外。

客户端内置音源图标的素材来源可在[图标映射](https://github.com/Mixyun/mixyun/blob/main/cmd/mixyun/market_icons.go)中查看。网易云和哔哩哔哩使用 Simple Icons 图形，QQ 音乐和酷狗使用 App Store 图标（414603431、472208016）。

以下 8 个音源插件的图标均为 192 × 192 像素，仅用于标识对应的服务：

- Spotify、YouTube Music 和 YouTube 使用 [Simple Icons](https://github.com/simple-icons/simple-icons/tree/develop/icons) 的图形，配上品牌色和背景。
- Navidrome 使用[项目图标](https://github.com/navidrome/navidrome/blob/master/resources/logo-192x192.png)，缩放后置于深色背景上。
- Jellyfin 使用 [Jellyfin 贡献者的图标](https://github.com/jellyfin/jellyfin-ux/blob/master/branding/SVG/icon-transparent.svg)，加深色背景并转为 PNG。原图和本插件图标均采用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 许可。
- WebDAV NAS、本地音乐和播客使用 Mixyun 绘制的服务器、音乐文件夹和麦克风图标。

## 权限

| 权限 | 使用场景 |
| --- | --- |
| `playback` | 读取播放队列、控制播放 |
| `library.likes.write` | 注册单曲收藏与取消收藏回调。需要支持此权限的宿主，调用前须取得账号授权 |
| `network` | 请求音乐、歌词或登录服务 |
| `storage` | 在本机保存插件设置或登录会话 |
| `notifications` | 显示桌面通知 |
| `sources.provider` | 通过 `api.sources.registerProvider` 注册由客户端负责联网和读取文件的音源，不能同时声明 `network` |

通过 `api.sources.register` 注册音乐来源需要同时声明 `network` 和 `playback`。为新权限写明用途，便于用户在启用前判断。

## 市场索引

索引根对象的 `version` 为数字 `2`，`plugins` 和 `themes` 均为数组。索引格式版本与单个插件的版本分别维护。本仓库省略 `baseUrl`，客户端从索引所在目录解析文件地址。

以 `plugins/kugou/index.js` 为例，索引条目的 `path` 是 `plugins/kugou`，`files` 中有 `index.js`，`checksums["index.js"]` 是文件原始字节的 SHA-256，编码为 64 位小写十六进制。清单本身也有校验值。入口字段 `main` 由客户端安装时从 `plugin.json` 读取。

同步命令保留其他条目和排列顺序，新增插件追加到末尾。下架时同时移除目录与索引条目。只运行 `node scripts/validate.mjs` 可以检查差异，适合代码审查和 CI。
