# Solo Lab 第三方授权

| 素材或依赖 | 来源与授权 | 文件及处理 |
| --- | --- | --- |
| Meyda 5.6.3 | [Meyda GitHub](https://github.com/meyda/meyda) · MIT | `assets/vendor/meyda-5.6.3.min.js` 来自 npm 的官方浏览器构建，移除了源映射 URL。原许可在 `assets/vendor/meyda-LICENSE.md`。 |
| Meyda 浏览器构建内含模块 | [dct](https://www.npmjs.com/package/dct) · MIT，[fftjs](https://www.npmjs.com/package/fftjs) · MIT，[tslib](https://www.npmjs.com/package/tslib) · 0BSD | 依据该构建的源映射确认。原许可在 `assets/vendor/`。 |
| FSBS Electric Guitar Direct，2022-09-11 | [FreePats Direct](https://github.com/freepats/electric-guitar-FSBS-direct) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | 选择琴桥档 12 个 MIDI 中心音的第一条正常力度干声。裁剪起音静置和尾音，做峰值调整，转为 32 kHz 单声道 PCM16，文件在 `assets/instruments/freepats-direct/`。 |
| EGFxSet 1.0 | [Hegel Pedroza、Gerardo Meza 和 Iran R. Roman，EGFxSet](https://doi.org/10.5281/zenodo.7044411) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 从 `Clean.zip` 选择 Fender Stratocaster 琴颈和琴桥各 13 个音高的干声。裁剪起音静置和尾音，做峰值调整，转为 32 kHz 单声道 PCM16，文件在 `assets/instruments/strat-neck/` 和 `assets/instruments/strat-bridge/`。 |
| OpenDAW NAM WASM 1.2.0 | [OpenDAW NAM WASM](https://github.com/andremichelle/nam-wasm) · MIT；基于 [NeuralAmpModelerCore](https://github.com/sdatkinson/NeuralAmpModelerCore) | `assets/amp/nam.js`、`nam.wasm`、`NamWasmModule.js` 来自 npm 官方包，并按 npm 提供的 SHA-512 验证。移除了未随附的源映射 URL。许可在 `assets/amp/NAM-LICENSE.txt`。 |
| RiffSmith Clean / Distorted NAM | [Matt Hartman 的 Capture](https://github.com/hartmamt/riffsmith) · MIT，仓库 README 明确标注 Capture 与代码一同授权 | `assets/amp/riffsmith-clean.nam` 和 `riffsmith-distorted.nam` 保留原始 48 kHz `amp_cab` 元数据。原许可在 `assets/amp/RiffSmith-LICENSE`。桌面版构建时用这两个模型处理六种音箱预设，生成的 WAV 放在 `Resources/GuitarSolo/amps/`。 |

FreePats 源音高映射如下。文件名最后一项是采用的录音编号。

| MIDI | 原文件 | MIDI | 原文件 |
| --- | --- | --- | --- |
| 55 | G3_s4_01.wav | 72 | C5_s6_01.wav |
| 59 | B3_s5_01.wav | 74 | D5_s6_01.wav |
| 61 | C#4_s5_01.wav | 77 | F5_s6_01.wav |
| 64 | E4_s6_01.wav | 80 | G#5_s6_01.wav |
| 67 | G4_s6_01.wav | 82 | A#5_s6_01.wav |
| 71 | B4_s6_01.wav | 85 | C#6_s6_01.wav |

项目原创乐句与合成 IR 测试响应不含商业录音。后续每份 `.nam`、`.wav` IR 和采样库都单独记录许可。推理引擎的许可覆盖代码，伴随素材按各自来源授权处理。
