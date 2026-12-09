# Puppy Guitarist 🎸🐶

一只住在 Mac 桌面上弹吉他的查理王小猎犬。你打字，它扫弦；鼠标移到哪，它看到哪。

![Puppy Guitarist](docs/screenshot.png)

基于开源桌宠 [KuroCat v1.7.1](https://github.com/chanke17/KuroCat) 修改，MIT 许可。

## 它会什么

- **打字伴奏**：每敲一个键，右爪拨一下弦，字母从音箱上弹出来；可开启打字独奏，让每次按键推进旋律
- **连击特效**：手速够快会打出火花，8 HIT 起在画面右侧显示连击计数
- **视线跟随**：鼠标移到哪，狗头看向哪（身体和吉他稳稳坐着不动）
- **琴颈换把位**：鼠标沿琴颈方向移动，左爪真的会在指板上滑动
- **拎起来会晃**：拖动桌宠，吉他按惯性回摆；闲置时它会靠着音箱睡觉
- **换装**：查理王 / 比格两种角色，12 款吉他（Strat / Silver Sky / Tele），6 款经典音箱

## 安装（macOS 11+，Apple 芯片与 Intel 通用）

1. 到 [Releases](../../releases/latest) 下载最新的 `Puppy-Guitarist-macOS-*.dmg`
2. 打开 DMG，把「Puppy Guitarist」拖进「Applications」
3. **首次打开**：右键点按 App → 打开 → 再点「打开」（应用为临时签名、未经 Apple 公证，直接双击会被 Gatekeeper 拦截）。若仍被拦截：系统设置 → 隐私与安全性 → 底部「仍要打开」
4. 想在任何应用里打字都让它弹琴：系统设置 → 隐私与安全性 → **输入监控** → 勾选 Puppy Guitarist，然后退出并重开应用

应用内置全部素材，运行无需联网；使用独立标识 `com.cavalierguitar.offline`，可与原版 KuroCat 共存。输入仅用于本地驱动动画和演奏，独奏引擎只接收按键时间和力度提示。

## 桌面版操作

右键桌宠或点菜单栏图标：切换角色、按系列选吉他和音箱、开关 HIT 连击特效与唱歌音符。开启「完全点击穿透」时，按住 Option 再右键。

在「吉他手 → 打字独奏」启用旋律，可设置主音、乐句风格和音量。桌面版内置 62 条乐句，使用经 NAM 音箱采集处理的吉他采样。换琴时会切换拾音采样，在「吉他手 → 音箱」可切换音色。跟随播放器识别调性仍在 Solo Lab 网页中。

## 浏览器预览（无需安装）

在仓库目录运行 `python3 -m http.server 8769 --bind 127.0.0.1`，打开 http://127.0.0.1:8769/ 。移动鼠标换把位，按字母键试弹，快速交替按 A 和 S 触发连击，点狗头看它唱歌。

## 从源码构建

1. 从 [上游 KuroCat v1.7.1](https://github.com/chanke17/KuroCat/tree/v1.7.1) 的干净源码开始
2. 依次应用 `native/kurocat-1.7.1.patch`、`native/offline-edition.patch` 和 `native/guitar-solo.patch`
3. 将 `native/BeagleGuitar.swift`、`native/GuitarSolo.swift` 和 `native/GuitarSoloAudio.swift` 复制到 `Sources/`
4. 把 `assets/` 下琴和音箱的 PNG（含 `strap-webbing.png`）放到 `Resources/BeagleGuitar/`，查理王和比格的分层 PNG 分别放到 `Resources/BeagleGuitar/Cavalier/` 和 `Resources/BeagleGuitar/Beagle/`（Silver Sky 绿/粉/白由蓝色运行时重着色生成，无需单独素材）
5. 将 `solo-engine.js`、`solo-phrases.js`、`assets/instruments/` 和 `docs/THIRD_PARTY_LICENSES.md` 复制到 `Resources/GuitarSolo/`，保留 `instruments/` 这一层目录
6. 在本仓库运行 `node native/render-solo-amps.mjs <上游源码路径>/Resources/GuitarSolo` 生成音箱采样，再到上游源码目录运行 `KUROCAT_SIGN_IDENTITY=- bash build.sh` 生成临时签名的应用

`assets/cavalier/shoulders-*.png` 仅供网页背带标定工具 `strap-editor.html` 使用，桌面版不需要。

## 更新日志

### v0.3.0
- 鼠标移动时只有头跟随视线，身体、吉他、背带和双爪保持原位
- 修复头部被「倾身偏置」和「打字看音箱」拉向左侧的问题，视线左右对称跟随光标

### v0.2.0
- 吉他、双手与背带共用狗身变换；HIT 计数移至画面右侧、去描边
- 新增 Silver Sky / Telecaster 系列与 Orange / Mesa / Hiwatt / Fender 音箱、织物背带

原项目版权和 MIT 许可见 [LICENSE](LICENSE)。
