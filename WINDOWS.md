# 音桥 Soundweave 0.1.0

面向 Windows x64 的个人验证程序。运行 `Soundweave.exe` 即可，开发版成品位于 `dist`。需要 Microsoft Edge WebView2 Runtime 和联网环境。此构建尚未做开发者签名。三家适配器均为社区实现，服务方调整接口后可能需要更新。

## 如何开始

1. 选择左侧音乐账号。网易云音乐、酷狗音乐使用各自的手机 App 扫码，QQ 音乐可选 QQ 或微信。只在自己的设备上确认授权。
2. 在「我的歌单」选择平台和歌单。账号目录会在授权或重启后重新获取。打开歌单会先显示上次的本机快照，再拉取云端。当前歌单在窗口可见时每 5 分钟检查一次，也可以手动点「同步歌单」。
3. 顶部搜索默认并行查询三家。点歌名播放，爱心只影响本地收藏，带加号的列表图标加入下一首。播放队列保留来源，每首歌按原平台账号取流。音质选择是上限，底栏显示平台返回的格式和档位。播放过程中切换音质会重新取流。
4. 关闭窗口后重新运行可复用仍有效的会话。切勿为了验证重启而点击「退出账号」。主动退出会清除该平台在音桥保存的会话、账号目录和快照。保留主动添加的本地收藏。

## 网易云验证流程

左下角「验证记录」保存最近一次通过各项检查的时间。底部详细事件只在当前运行期间显示。独立登录、身份核验、歌单操作、曲目可播性分别判定。

| 项目 | 建议操作 | 通过依据 |
|---|---|---|
| 独立扫码 | 退出网易云官方桌面进程，用手机扫码 | 平台确认且会话写入音桥的加密存储 |
| 重启恢复 | 保持账号登录，关闭并重开音桥 | 新启动时用已保存的会话核对同一用户，并成功读取歌单目录 |
| 歌单拉取 | 用手机在测试歌单加一首，再点「同步歌单」 | 出现新曲目且可见新增统计。首次拉取所有曲目均视作新增 |
| 云端回写 | 打开自己的普通测试歌单，点「添加歌曲」，搜索后点行尾 ＋ 并确认，再试行尾减号 | 每次提交后回读云端，验证歌曲确已加入或移除。再用手机独立复核 |
| VIP 整曲 | 用有权益的账号，选带 VIP 标记的曲目，从头听完，期间不要切音质 | 会话核验通过，原平台未标记试听，媒体时长与曲库相符，播放至结束且累计覆盖完整时长 |

时长检测容差为 3 秒和曲库时长 2.5% 中较大值。即使播放到末尾，跳过一段也不会判为通过。该结果只针对具体曲目，不能推断全部 VIP 曲目或最高音质均可用。

### 歌单写入范围与冲突

- 网易云自建歌单和「我喜欢」支持单曲添加、移除。写入前展示账号、歌单和改动，提交前重新核对账号及云端。目录中的订阅歌单、QQ 音乐和酷狗音乐均只读。
- 手机端同时修改歌单时，新增尽量保留其他改动。删除前如发现云端列表不一致则要求先刷新。遇到重复、无权限、详情不完整或回读失败时查看提示。平台缺少原子版本锁，不能彻底排除提交瞬间的并发修改。
- QQ 音乐及酷狗音乐歌曲的 ＋ 会搜索网易云版本，先由用户选录音，再选择网易云目标歌单。当前版本不自动镜像三家账号的删除、排序或听歌记录。
- 本地快照按平台、用户、歌单隔离。账号会话由当前 Windows 用户的 DPAPI 保护，歌单元数据以普通 SQLite 存储在 `%LOCALAPPDATA%\io.soundweave.musiclab\library.sqlite3`。本地收藏、音量、音质与通过时间在 WebView2 本地存储。请勿分享数据库或整个应用数据目录。
- 账号失效后需要重新授权。QQ 接入保留了上游的主动续期能力，网易云和酷狗当前复用未失效的会话。会员标记来自平台元数据。音桥不替换其他来源来补足试听片段。

## 本机检查记录

2026 年 12 月 20 日，Windows x64。真实联网检查使用空白测试数据库，账号操作单独核对。

- 三家均生成登录二维码并进入待扫码状态。搜索各返回 30 首，榜单各读入 50 首，三家免费曲目均取得 HTTP 206 音频数据。隐藏 WebView2 窗口静音实测各一首，媒体时长分别为网易云 170 秒、QQ 音乐 281 秒、酷狗 229 秒，确认起播与进度前进。首轮酷狗报告设备注册标识为空，复测三家均正常起播。未由此推断会员权限。
- 用户确认网易云扫码登录成功，随后主动退出。已核对音桥会话与歌单快照清空。Windows DPAPI 关闭重开和独立进程恢复使用测试会话验证。尚未在真实账号上确认重启免扫码、云端回写和 VIP 整曲播放。
- 模拟账号界面自动化覆盖扫码、取消、恢复、聚合搜索、本地收藏、增删、重复添加、冲突拦截、跨平台版本选择和退出。界面在 1176 × 790 与 850 × 610 检查。
- 本机网易云音乐 3.1.45.205680 运行时，`orpheus://` 的 Windows 查询为 `Uri = Available`、`UriForResults = NotSupported`。未发现名称匹配 CloudMusic 的 Appx 账号提供程序。官方客户端可被唤起，系统没有为该协议提供标准返回结果通道。此检查不能排除另有需合作资质的回调授权。当前没有确认可用于通用 Windows 播放器的首次一键授权流程。程序不会导入官方桌面端的会话。

## 实现与复测

使用 Rust、Tauri 2、SQLite、WebView2 和原生 JavaScript。界面静态文件嵌在可执行文件中。无需 Node.js 来运行成品。构建机需要 Rust MSVC、Visual Studio C++ 工具和 Windows SDK。请保留 Cargo.lock 的兼容版本。

```powershell
cargo fetch --locked --target x86_64-pc-windows-msvc
cargo build --release --locked --offline
cargo test --release --locked --offline
node --test tests/core.mjs
```

以下为按需测试，不默认连接外部服务。界面模拟测试要求 Node.js 可找到 Playwright，使用已安装的 Microsoft Edge。WebView2 测试创建独立的临时用户资料目录。最后两个测试互斥，分别在主动退出和本人已扫码授权时使用。它们只打开音桥自身数据库。

```powershell
node tests/ui.cjs
cargo test --release --locked --offline public_probe -- --ignored --nocapture
cargo test --release --locked --offline webview_probe -- --ignored --nocapture
powershell.exe -NoProfile -File .\tools\check-client.ps1
cargo test --release --locked --offline fresh_after_logout -- --ignored --nocapture
cargo test --release --locked --offline verify_saved_session -- --ignored --nocapture
```

前两个联网测试分别检查公开接口和原生窗口，公开接口检查详见控制台逐项输出。可运行 `tools/package.ps1` 重新打包，需 Node.js 生成依赖说明。

### 来源

三平台模块取自 [LingyunStudio/RustMusic 的固定提交](https://github.com/LingyunStudio/RustMusic/tree/94627ec362cae1f1912e72ccf9a597fad02f9da4/src-tauri/src)，版权归 2026 LingyunStudio (RustMusic) 所有，按 Apache-2.0 使用。源目录内含许可证，便携包附带 LICENSE-RustMusic.txt 及 THIRD-PARTY-NOTICES.txt。选取模块与改动记录见 `tools/import-upstream.mjs` 和修改过的对应文件顶部。新增的网易云普通歌单写入在 `src/edits.rs`，比对与回读在 `src/sync.rs`。Windows 唤起能力参照 [Microsoft LaunchQuerySupportType 文档](https://learn.microsoft.com/en-us/uwp/api/windows.system.launchquerysupporttype?view=winrt-28000)。
