# GuitarPuppy 🎸🐶

一只住在 Mac 桌面上弹吉他的查理王小猎犬。你打字，它扫弦；鼠标移到哪，它看到哪；正在放什么歌，它就用什么调弹。

![GuitarPuppy](docs/screenshot.png)

基于开源桌宠 [KuroCat v1.7.1](https://github.com/chanke17/KuroCat) 修改，MIT 许可。桌面版独立标识 `com.traviszhao.guitarpuppy`，可与原版 KuroCat 共存。

## 它会什么

**跟随你的手**
- **打字伴奏**：每敲一个键，右爪拨一下弦，字母从音箱上弹出来
- **连击特效**：手速够快会打出火花，8 HIT 起在画面右侧显示连击计数
- **视线跟随**：鼠标移到哪，狗头看向哪（身体和吉他稳稳坐着不动）
- **琴颈换把位**：鼠标沿琴颈方向移动，左爪真的会在指板上滑动
- **拎起来会晃**：拖动桌宠，吉他按惯性回摆；闲置时它会靠着音箱睡觉
- **换装**：查理王 / 比格两种角色，12 款吉他（Strat / Silver Sky / Tele），6 款经典音箱

**弹吉他**
- **打字独奏**：键盘就是琴键，单键弹音阶、多键弹和弦、Enter 加重音
- **和弦**：同时按住 2–4 个键生成三和弦 / 七和弦，八复音不互相打断
- **跟随网易云**：读取正在播放的曲目，搜索官方试听、估算调式并自动切换主音，飘字提示「调式已锁定」；每首歌只播报一次，切歌跟随
- **音色包**：六种音箱（Marshall / Vox / Fender / Mesa / Orange / Hiwatt）× 拾音器位置预渲染采样；可换成外部音源包
- **整句触发**：`one-shots/` 目录里的 wav 按文件名的键触发（空格、数字键、字母），原调或升八度播放，不参与旋律队列

## 安装（macOS 11+，Apple 芯片与 Intel 通用）

1. 到 [Releases](../../releases/latest) 下载最新的 `GuitarPuppy-macOS-*.dmg`
2. 打开 DMG，把「GuitarPuppy」拖进「Applications」
3. **首次打开**：右键点按 App → 打开 → 再点「打开」。若仍被拦截：系统设置 → 隐私与安全性 → 底部「仍要打开」
4. 想在任何应用里打字都让它弹琴：系统设置 → 隐私与安全性 → **输入监控** → 勾选 GuitarPuppy，然后退出并重开应用
5. 想让「跟随网易云」生效：同一页面 → **辅助功能** → 勾选 GuitarPuppy（读取播放条标题用，不读其他内容）

应用内置全部素材，运行无需联网（跟随播放器时才会访问曲库）。输入仅用于本地驱动动画和演奏，不做任何按键记录。

## 桌面版操作

右键桌宠或点菜单栏图标：切换角色、按系列选吉他和音箱、开关 HIT 连击特效与唱歌音符。开启「完全点击穿透」时，按住 Option 再右键。

在「吉他手 → 打字独奏」启用旋律，可设置主音、乐句风格、音色包和音量。桌面版内置 62 条乐句，使用经 NAM 音箱采集处理的吉他采样；换琴时会切换拾音采样，在「吉他手 → 音箱」可切换音色。

### 跟随网易云曲调

「打字独奏 → 跟随网易云曲调」开关打开后，读取网易云播放条上的歌名与歌手，到 iTunes / Deezer 找官方 30 秒试听，本地用 Goertzel chroma + Krumhansl-Schmuckler 模板估调，再据此切换主音。候选匹配、排序与判调都是确定性的，同一首歌每次结果一致。

> 调性是**从音频推算**的，不是数据库元数据：试听片段若切在副歌，和声重心可能偏离主音，偶尔会估到下属调。想绝对准确，用「主音」菜单手动指定。

### 音色包

「打字独奏 → 音色包」可切换：

| 选项 | 说明 |
| --- | --- |
| 吉他（默认） | 内置六种音箱采样，不启用整句触发 |
| 哈基米 · 鬼畜 | 单字切片队列，一键一字、按音阶唱 |
| 外部包 | `~/Library/Application Support/GuitarPuppy/VoicePacks/` 下的任意子目录 |

外部包格式：一个子文件夹 = 一个包。单字队列用连续的 `0.wav`、`1.wav`… 加 `lyrics.txt`；旧的 MIDI 命名（`60.wav`）仍然兼容。`one-shots/` 子目录里文件名即按键（`space.wav`、`1.wav`、`a.wav`），按键触发整句、不变调。详见目录内 `README.txt`。

## 浏览器预览（无需安装）

在仓库目录运行 `python3 -m http.server 8769 --bind 127.0.0.1`，打开 http://127.0.0.1:8769/ 。移动鼠标换把位，按字母键试弹，快速交替按 A 和 S 触发连击，点狗头看它唱歌。

## 从源码构建

1. 从 [上游 KuroCat v1.7.1](https://github.com/chanke17/KuroCat/tree/v1.7.1) 的干净源码开始
2. 依次应用 `native/kurocat-1.7.1.patch`、`native/offline-edition.patch` 和 `native/guitar-solo.patch`
3. 将 `native/BeagleGuitar.swift`、`native/GuitarSolo.swift`、`native/GuitarSoloAudio.swift`、`native/NeteaseFollow.swift` 和 `native/TrackResolver.swift` 复制到 `Sources/`
4. 把 `assets/` 下琴和音箱的 PNG（含 `strap-webbing.png`）放到 `Resources/BeagleGuitar/`，查理王和比格的分层 PNG 分别放到 `Resources/BeagleGuitar/Cavalier/` 和 `Resources/BeagleGuitar/Beagle/`（Silver Sky 绿/粉/白由蓝色运行时重着色生成，无需单独素材）
5. 将 `solo-engine.js`、`solo-phrases.js`、`assets/instruments/` 和 `docs/THIRD_PARTY_LICENSES.md` 复制到 `Resources/GuitarSolo/`，保留 `instruments/` 这一层目录
6. 在本仓库运行 `node native/render-solo-amps.mjs <上游源码路径>/Resources/GuitarSolo` 生成音箱采样
7. 在本仓库运行 `bash build.sh` 生成应用（脚本会优先使用钥匙串里的有效开发证书签名，保证辅助功能授权在重打包后不失效）

`assets/cavalier/shoulders-*.png` 仅供网页背带标定工具 `strap-editor.html` 使用，桌面版不需要。

## 更新日志

### v0.5.0

- **跟随网易云曲调**：读取播放条 → 曲库搜索 → 本地估调 → 自动切主音，飘字提示，每首歌只播报一次
- **修复主音不变**：估调模板旋转方向错误（报的是互补音级，12 个调里 10 个错）；preview 被当成 MP3 解码；Goertzel 用整数 bin 导致全判 C
- **修复识别不稳定**：候选改为固定顺序归并 + 确定性 tie-break + 原版优先；平局不再直接失败，改用三度音与主音能量裁决
- **多键和弦**：同时按 2–4 键生成三和弦 / 七和弦，8 复音不再互相打断
- **音色包机制**：外部音源包目录、菜单切换、命名说明；内置单字队列音色包
- **整句触发**：`one-shots/<键名>.wav` 按文件驱动，仅人声音色包启用，支持原调 / +1 / +2 八度
- **音色**：包络改为 86% hold 后自然释放，接近 Solo Lab 的吉他音色而非钢琴
- 应用改名 GuitarPuppy、换新图标，改用稳定开发证书签名

### v0.3.0
- 鼠标移动时只有头跟随视线，身体、吉他、背带和双爪保持原位
- 修复头部被「倾身偏置」和「打字看音箱」拉向左侧的问题，视线左右对称跟随光标

### v0.2.0
- 吉他、双手与背带共用狗身变换；HIT 计数移至画面右侧、去描边
- 新增 Silver Sky / Telecaster 系列与 Orange / Mesa / Hiwatt / Fender 音箱、织物背带

原项目版权和 MIT 许可见 [LICENSE](LICENSE)。
