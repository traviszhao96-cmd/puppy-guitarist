# Adaptive Solo Engine · 开发与验证

## 运行

先在仓库根目录执行 `bash native/build-solo-capture.sh` 与 `bash native/build-track-probe.sh`，再用 `python3 native/solo-lab-server.py` 启动 [Solo Lab](http://127.0.0.1:8769/solo-lab.html)。

页面顶部的「正在播放 · 曲库直读」会自动跟随网易云：切歌后约 1–2 秒填出曲名、歌手、专辑、封面、进度和 BPM，并用该曲的官方 30 秒试听片段估算调性。**这条路径不采样音频，也不需要系统录音权限**，只需要辅助功能授权（首次点击「跟随播放器」时按系统提示打开开关）。

「开始试听」后在页面按键。需要采样实际音频时（曲库没命中、或想验证真实播放内容），在「跟着外部播放器」模式点击「直接采集网易云」，采样约 15 秒。Tone Studio 的「试听同一条乐句」可独立播放固定的 10 音对比句。测试页位于 [音色基准测试](http://127.0.0.1:8769/tests/solo-benchmark.html)。

## Phase 0 和 Phase 1

- 完成现有 Swift 桌宠及 Solo Lab 架构审查。网页保留现有素材与动画入口，内置 12 小节伴奏作为可重复的开发基线。
- 逐键独奏、12 个主音、20 条原创布鲁斯乐句、3 条摇滚和 3 条大调五声乐句已接入。键盘和「弹一下」共用事件通路，音符游标和调度时间可在网页查看。
- Tone Studio 使用预加载的真实吉他干声和六个独立 DSP 预设。NAM 原型留在验证页，使用一份有明确授权的清音 Capture 完成 WebAudio Worklet 推理与箱体路由验证。
- 本地文件／浏览器共享片段提供调性、速度估算。乐曲信息卡区分内置设定、文件标签、手填来源和未知值。

## 实测

在当前 Mac 的内置浏览器测试。四个 `node --test tests/solo-engine.test.cjs` 用例通过，覆盖十二调、逐键游标、短暂停顿、切换会话和快捷键过滤。浏览器实测普通按键、空格和 Enter 推进，`Ctrl+A` 保持游标。导入测试音频显示 D 大调和 112 BPM，另一段合成测试音频在分析 Worker 中返回 E 小调和 132 BPM。静音无识别结果。

| 测项 | 本次结果 |
| --- | --- |
| 12 个 DI WAV | 本地请求加解码 16 ms，解码 PCM 2.75 MiB |
| 六个预设使用同一条乐句 | 六组波形不同，RMS −16.9 至 −16.7 dBFS，首个超过指定电平的波形出现在 3.1–3.6 ms |
| 20 键/秒离线压力测试 | 240 音，JS 调度 P95 0.10 ms，峰值 −5.7 dBFS，13.5 秒音轨约 209 ms 离线渲染 |
| RiffSmith Clean NAM 工作线程 | 48 kHz，模型请求至就绪约 113 ms，3.5 秒音轨约 345 ms 离线渲染。Amp+Cab 旁路静音 IR 有声，独立 IR 的合成响应测到额外起音时间 |

延迟的测量终点分别为 JS 提交或离线波形。按键到物理扬声器延迟、实时掉帧、整进程内存和 CPU 占用、音画偏差尚未实测。20 ms 硬件回环目标需用有线输出和外部录制测量。离线渲染用时可以提供方案对比，实时 CPU 占用需要在同一硬件、采样率和缓冲设置下单独采样。实际响度会随乐句和用户参数变化。

## 下一阶段

1. Phase 2 已通过 Core Audio Process Tap 对网易云做单次进程直采。后续增加连续分析、播放状态和切歌校准。分别验证无权限、暂停、拖动、切歌和多段不同调性。曲名优先读可用的播放器元数据，另评估 ShazamKit。
2. Phase 3 评估 Rubato 或别的和弦模型。验证代码、权重许可与真实乐曲准确率，再把和弦作为乐句选择、落音的条件。
3. 音色线验证其他采样率、真实设备 CPU、NAM 负载和音画同步，再加入更多琴的采样库、力度层和 Round Robin。自定义模型导入需根据 Capture 类型配置模型输入、IR 旁路和可调参数。
4. 增加 MIDI 乐句导入与可选节拍模式。完整自动编曲、AI 乐句生成和外部 MIDI 输出目前属于后续扩展。

## 开源调研

| 能力 | 候选与当前处理 |
| --- | --- |
| 调性与 BPM | [Essentia.js](https://github.com/MTG/essentia.js) 有完整的 WASM 方案，项目标注 AGPL-3.0。本轮用 MIT 的 [Meyda](https://github.com/meyda/meyda) 提取频谱，再本地估算。 |
| macOS 指定进程音频 | [Apple Core Audio taps](https://developer.apple.com/documentation/CoreAudio/capturing-system-audio-with-core-audio-taps) 和 [AudioCap](https://github.com/insidegui/AudioCap) 是参考。AudioCap 的权限探测示例含私有 API，产品采用公开权限流程。 |
| 实时和弦 | [Rubato](https://github.com/helloparthshah/rubato) 提供浏览器实时原型。代码和模型权重的再分发许可需独立核对。 |
| 曲名 | [Chromaprint](https://github.com/acoustid/chromaprint) 配 AcoustID 更适合整曲或较长音源。[ShazamKit](https://developer.apple.com/shazamkit/) 可做录音片段匹配，需要 App ID 开通目录服务。 |
| 乐句和编曲 | [Impro-Visor](https://github.com/Impro-Visor/Impro-Visor) 可参考规则生成与伴奏。[Cadenza](https://github.com/Piskocis/Cadenza) 有和弦跟随和 MIDI 风格转换，采用 Windows/JUCE 与 GPL-3.0。[Basic Pitch](https://github.com/spotify/basic-pitch) 适合把独奏录音转成 MIDI 作为素材制作入口。 |
| 吉他音色 | [RiffSmith](https://github.com/hartmamt/riffsmith) 验证了采样和 NAM AudioWorklet 的组合。仓库中明示授权的 RiffSmith Clean 已在本机验证页成功运行。 |
