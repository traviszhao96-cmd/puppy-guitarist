# Puppy Guitarist

基于 KuroCat 1.7.1 的 macOS 桌宠。移动鼠标换把位，按键弹琴，快弹会打出火花和连击特效。

## 安装

1. 下载 [macOS 离线安装包](dist/Puppy-Guitarist-macOS-Offline-v0.2.0.dmg)，打开后把「Puppy Guitarist」拖到「应用程序」。
2. 支持 macOS 11 或更新版本，包含 Apple 芯片和 Intel 架构。安装包自带素材。
3. 使用全局按键弹奏时，在「隐私与安全性 → 输入监控」为应用授权，然后重启应用。

安装包是临时签名的测试版，尚未经过 Apple 公证。其他 Mac 首次打开时可能遇到 Gatekeeper 拦截。应用使用独立标识 `com.cavalierguitar.offline`。

## 桌面版设置

右键桌宠或点菜单栏的 KuroCat 图标，打开「吉他手」切换查理王、比格，或按吉他系列选择配色和搭配的音箱，或进入「设置 → 外观」选择吉他、开关 HIT 连击特效与唱歌音符。开启「完全点击穿透」时，按住 Option 再右键。

## 浏览器预览

在仓库目录运行 `python3 -m http.server 8769 --bind 127.0.0.1`，再打开 [本地预览](http://127.0.0.1:8769/)。快速交替按 A 和 S 可触发浏览器预览里的连击。桌面版达到 8 HIT 时显示画面右侧的计数。

## 源码与素材

- `assets/cavalier/` 存放查理王的分层素材。常态、拎起和靠音箱睡觉复用同一套分层素材。桌面版继续使用设置中选定的吉他和音箱。
- `assets/stratocaster-sunburst.png` 是离线版内置的日落色吉他。
- `assets/stratocaster-srv-relic.png` 是额外提供的 SRV 做旧透明素材。
- `native/` 存放基于上游版本的 macOS 修改。

重建桌面版时，从 [上游 KuroCat v1.7.1](https://github.com/chanke17/KuroCat/tree/v1.7.1) 的干净源码开始，依次应用 `native/kurocat-1.7.1.patch` 与 `native/offline-edition.patch`。将 `native/BeagleGuitar.swift` 复制到上游的 `Sources/`，把琴和音箱的 PNG（含织物背带 `strap-webbing.png`、`stratocaster-black.png`、`silver-sky-blue.png`、`vox-ac30.png`、`fender-twin-reverb.png` 以及四款额外 Telecaster 配色、Orange、Mesa/Boogie、Hiwatt 分体箱 PNG）放到 `Resources/BeagleGuitar/`，再把查理王和比格的分层 PNG 分别放到 `Resources/BeagleGuitar/Cavalier/` 和 `Resources/BeagleGuitar/Beagle/`。在上游源码目录运行 `KUROCAT_SIGN_IDENTITY=- bash build.sh` 可生成临时签名的 `KuroCat.app`。

原项目版权和 MIT 许可见 [LICENSE](LICENSE)。
