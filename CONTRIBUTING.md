# 开发与投稿

先用桌面版 Mixyun 运行示例，再把插件加入市场。校验和测试需要 Node.js 22 或更新版本，只用 Node.js 内置模块。

## 运行第一个插件

1. 打开 Mixyun 的 **设置 → 插件 → 打开插件文件夹**。
2. 将整个 [hello-mixyun](examples/hello-mixyun/) 文件夹复制进去。确认目录层级为 `hello-mixyun/plugin.json` 和 `hello-mixyun/index.js`。
3. 回到插件设置，点击 **重新加载**，启用 **Hello Mixyun**。
4. 打开命令面板，搜索并运行 `Hello Mixyun`。看到「你好，Mixyun！」即表示命令已注册成功。

这个示例只注册一个命令。`activate(api)` 返回的函数会在插件停用时注销它。若插件还创建了定时器或监听器，在同一个清理函数里释放它们。运行环境提供 Mixyun API，浏览器的 DOM、`window` 和 `localStorage` 在这里不可用。

## 选择参考实现

| 目标 | 代码 | 回归测试 |
| --- | --- | --- |
| 播放器状态、侧边栏和小组件 | [Remaining Time](plugins/remaining-time/index.js) | [剩余时间计算](tests/remaining-time.test.mjs) |
| 注册音源、搜索和解析播放地址 | [酷狗音乐](plugins/kugou/index.js) | [搜索与解析](tests/kugou.test.mjs) |
| 歌曲评论分页（偏移量、页码和序列号） | [网易云音乐](plugins/netease/index.js) 和 [QQ 音乐](plugins/qqmusic/index.js) | [网易云评论](tests/netease.test.mjs) 和 [QQ 评论](tests/qqmusic.test.mjs) |
| 解析歌词 | [QQ 音乐](plugins/qqmusic/index.js) | [歌词解码](tests/qqmusic.test.mjs) |
| 扫码登录与视频分 P | [哔哩哔哩](plugins/bilibili/index.js) | [登录状态](tests/bilibili.test.mjs) |
| 个人歌单、逐字歌词和漫游 | [网易云音乐](plugins/netease/index.js) | [账户与歌词](tests/netease.test.mjs) |

更多接口见 [Mixyun 插件 API](https://github.com/Mixyun/mixyun/blob/main/docs/plugins.md) 和 [SDK 类型定义](https://github.com/Mixyun/mixyun/blob/main/sdk/index.d.ts)。

## 新增插件

从最新 `main` 建分支，在仓库根目录运行以下命令。示例使用 `my-plugin`，请换成自己的 ID。

```sh
git switch -c feat/my-plugin
cp -R examples/hello-mixyun plugins/my-plugin
```

编辑 `plugins/my-plugin/plugin.json`，把 `id` 改为 `my-plugin`，填写名称、作者、用途和所需权限。修改 `index.js`，为主要行为编写 `tests/my-plugin.test.mjs`。文件名、图标和权限要求见[清单规范](docs/registry.md)。

## 更新索引并验证

更新已有插件时先提高 `plugin.json` 中的版本号。下面第一条命令读取指定插件的清单，新增或更新索引条目，计算每个文件的 SHA-256，并在整份索引通过校验后写入。

```sh
node scripts/validate.mjs --sync my-plugin
node scripts/validate.mjs
node --test tests/*.test.mjs
git diff -- registry.json
```

检查差异中只有计划发布的文件和权限。提交插件目录、测试和 `registry.json`，推送分支并向 `main` 发起 PR。说明用户可见变化、验证步骤、权限变化和需要访问的服务。只提交有权分发的代码和素材，测试使用模拟数据，避免带入个人登录信息。

## 仓库布局

| 路径 | 用途 |
| --- | --- |
| [plugins/](plugins/) | 每个已登记插件一个目录，目录名就是订阅路径里的 ID |
| [registry.json](registry.json) | Mixyun 读取的市场索引 |
| [examples/](examples/) | 可复制的本地插件示例，独立于发布目录 |
| [tests/](tests/) | 按插件 ID 命名的测试和索引校验测试 |
| [scripts/](scripts/) | 索引同步与校验工具 |
| [.github/workflows/](.github/workflows/) | PR 与主分支的自动检查 |
| [docs/](docs/) | 使用排查、清单规范和发布说明 |
