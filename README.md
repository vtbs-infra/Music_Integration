<div align="center">

# 音桥 · Soundweave

**一个播放队列，听遍网易云音乐、QQ 音乐、酷狗音乐和本地曲库。**

[**下载 Windows x64 便携版**](https://github.com/vtbs-infra/Music_Integration/releases/latest/download/Soundweave-Windows-x64.zip) · [v0.4.4 发布说明](https://github.com/vtbs-infra/Music_Integration/releases/tag/v0.4.4) · [使用指南](WINDOWS.md) · [反馈问题](https://github.com/vtbs-infra/Music_Integration/issues)

</div>

![音桥的发现音乐页，搜索栏与窗口控制合并在顶部，底部显示播放进度和音质](docs/soundweave.png)

## 开始听歌

1. 下载并解压 `Soundweave-Windows-x64.zip`，双击 `Soundweave.exe`。如果系统提示缺少 WebView2，请安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 按 `Ctrl + K` 搜索歌名、歌手、专辑、歌单或歌词，也可以粘贴平台分享链接。想听电脑里的歌，在「本地音乐」中添加文件夹即可。
3. 点击歌名播放，右键可插播或追加到队尾。点右下角的队列按钮，直接在当前页面拖动排序。按 `Esc` 收起队列，点「整页」可把队列存为本地歌单。

浏览榜单、搜索和播放公开免费曲目无需登录。使用个人歌单或会员权益时，请在左侧「音乐账号」选择对应平台扫码。三个账号可以同时登录，无需安装官方桌面客户端。在线曲目的可用性和实际音质取决于来源平台的授权与账号权益。

拖动左上角的音桥标志或顶栏空白处可以移动窗口，双击即可最大化或还原。想在关窗后继续听歌，可在「设置与日志」开启「关闭窗口时最小化到托盘」。

## 把喜欢的歌放在一起

| 歌曲来源 | 可以做什么 |
| --- | --- |
| 网易云音乐 | 浏览和播放个人歌单，向自建歌单或「我喜欢」添加、移除曲目。提交前预览改动，写入后自动回读核对。 |
| QQ 音乐、酷狗音乐 | 浏览和播放个人歌单，保留原平台歌单。使用「匹配到网易云」分批试听、核对版本，确认后写入指定的网易云歌单。 |
| 本地音乐 | 扫描 MP3、FLAC、M4A、OGG、WAV 等音频，读取封面、标签和同名 LRC 歌词。离线文件夹会保留上一次的记录。 |

**本地歌单**可以混放这四种来源的歌曲，支持筛选、排序，以及 JSON 和 M3U 清单导入导出。清单只包含曲目信息和音桥使用的标识，不含音频文件。详见[本地混合歌单](WINDOWS.md#本地混合歌单)。

## 批量整理歌单

打开歌单，点击筛选栏右侧的「批量管理」。点选第一首，再按住 `Shift` 点击最后一首，就能选中整段。按 `Ctrl + A` 可选中所有符合筛选条件的曲目，包括还没展开的部分。按 `Esc` 退出多选。

![深色模式下的本地歌单，已连续选中三首歌曲，可直接播放、加入队尾、复制、移动或移除](docs/batch.png)

- **接着听**　「加入队尾」保留当前播放进度，自动跳过队列里已有的歌曲。「播放」会用所选曲目替换队列。
- **整理本地歌单**　可将歌曲复制或移动到另一张歌单，也可以新建歌单。移除曲目会保留磁盘文件。
- **管理云端歌单**　网易云自建歌单和「我喜欢」支持批量移除，确认后逐首提交并回读。QQ 音乐、酷狗音乐及订阅歌单只读，可以把所选歌曲存入本地歌单。
- **更多操作**　点击「···」可收藏、导出所选曲目，或分批匹配到网易云歌单。[查看批量管理指南](WINDOWS.md#批量管理曲目)

## 播放与音效

| 深色模式下的播放队列 | 音效与输出设备 |
| :---: | :---: |
| [![右侧队列抽屉，可定位正在播放的歌曲并拖动排序](docs/queue.png)](docs/queue.png) | [![选择扬声器、响度均衡、10 段均衡器预设和淡入淡出时长](docs/effects.png)](docs/effects.png) |

- **播放控制**　鼠标移到进度条上可预览时间，在音量图标上滚动可调节音量。支持媒体键、Windows 系统媒体控制、托盘播放和重启续播。
- **歌词**　点击左下角的封面查看滚动歌词，点击歌词跳到对应段落。点底栏的「词」打开置顶桌面歌词，可调整字号、颜色、双语显示和鼠标穿透。
- **音效**　选择输出设备，开启响度均衡或切歌淡入淡出。从 8 个预设开始调整 10 段均衡器，双击滑块可单独归零，也可以保存自己的预设。
- **睡眠定时**　选择倒计时，或让当前歌曲自然播完，再自动暂停或退出。

## 获取更新

在「设置与日志」中点击「检查更新」。下载完成后，音桥会校验更新清单的签名和程序摘要，由你确认重启。启动时检查默认关闭。音乐服务可以保持直连，同时为 GitHub 更新单独启用系统代理。

如果旧版没有更新入口，退出音桥后手动解压[最新便携包](https://github.com/vtbs-infra/Music_Integration/releases/latest/download/Soundweave-Windows-x64.zip)即可。账号、歌单和播放设置保存在 Windows 用户目录。详见[软件更新](WINDOWS.md#软件更新)。

## 从源码构建

准备好 Git、Rust 稳定版（MSVC 工具链）、Visual Studio C++ 桌面开发工具和 Windows SDK。详细步骤见 [Tauri 的 Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)。

```powershell
git clone https://github.com/vtbs-infra/Music_Integration.git
Set-Location Music_Integration
cargo build --release --locked
.\target\release\soundweave.exe
```

界面资源随程序一起编译。构建和运行单个可执行文件无需 Node.js。若要生成包含使用指南和第三方许可的便携包，请安装 Node.js，运行 `.\tools\package.ps1`。若依赖已缓存，可加 `-Offline` 离线构建。维护者发布新版时请参阅[更新包签名与发布](docs/updates.md)。

## 数据与反馈

音桥使用 Windows DPAPI 保护本机登录会话。歌单快照、收藏和播放偏好保存在本机。详见[账号与本地数据](WINDOWS.md#账号与本地数据)。

遇到问题时，请在 [GitHub Issues](https://github.com/vtbs-infra/Music_Integration/issues) 写明音桥版本、Windows 版本、音乐平台和复现步骤。请勿上传登录二维码、Cookie、令牌或本地数据库。

## 许可证与致谢

音桥的原创代码采用 [Parity Public License 7.0.0](LICENSE.md)。贡献者为 QingKong Isaac 和 Fox-yun。

音桥基于 Rust、Tauri 2 和 SQLite 构建。音频由 Symphonia 解码，使用 Rubato 重采样、ebur128 分析响度，通过 CPAL 和 Windows WASAPI 输出。音乐平台适配器使用并修改了 [RustMusic](https://github.com/LingyunStudio/RustMusic/tree/94627ec362cae1f1912e72ccf9a597fad02f9da4/src-tauri/src) 的部分代码，版权归 LingyunStudio 所有，按 [Apache License 2.0](vendor/rustmusic/LICENSE) 使用。

音桥是独立的第三方客户端，与上述音乐平台无官方隶属关系。
