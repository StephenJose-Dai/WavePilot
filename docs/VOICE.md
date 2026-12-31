# Voice effects

There are two kinds of voices. The built-in ones work everywhere and are described first. AI voices need an NVIDIA card and 64-bit Windows, see the end.

`ui/voice.js` changes the operator's voice with ordinary signal processing, without a neural network or an online service. It takes a few percent of one processor core, only while transmitting or previewing.

Speech is taken apart into pitch, resonances and breath, each is changed, and speech is built anew at 8 kHz.

What separates a grown woman's voice from a man's was measured on recordings of the same sentences by both. The results are plain numbers in the source:

- **Pitch and melody:** 180 to 240 Hz, and seven to nine semitones between low and high notes.
- **Resonances:** about 15 to 20 % higher. More than that sounds like a child.
- **Colour:** an average spectrum of 32 values for every voice, measured on synthetic adult voices of Kokoro-82M-v1.1-zh (Apache-2.0). The operator's own average is learned while speaking. The difference is one fixed correction for the whole voice.
- **Clean tone:** a woman's vowels are pure tone up to 3 kHz. The roughness of a man's voice shows as haze between the harmonics and is removed. Real hiss belongs to consonants and stays.
- **Steady pitch:** a leap of the pitch needs clear evidence. Wrong leaps are heard as a spring.
- **Creaky vowels:** at low pitch the cords beat unevenly and no pitch is found. Such vowels are told from consonants by being loud and dark. After a sinking pitch they are built anew like other vowels. For operators with a usual pitch below about 115 Hz, real vocal fry keeps its beats and gets the resonances of the chosen voice.
- **No flicker:** once a vowel turns into fry it stays so until the pitch is back for good, and a short patch inside a vowel is spoken on. Passing between both every few milliseconds rang like a spring.
- **Low voices:** the ripple of closely spaced partials is removed before the pitch is raised.

An earlier version chose a correction for every single sound from a table. In rooms with echo or noise it chose wrongly many times a second. That rang like a spring and cost words after the DMR vocoder.

御姐音 is set a little lower than a sample supplied by the maintainer, because the same pitch on another person's speech sounded too young. The sample is not part of the project. Its spectrum is that of the measured adult voice nearest to it, because a five second sample is coloured by its few words.

Preview with 「模拟 DMR 压缩后」 to hear what remains after the DMR vocoder.

## 边听边调

选好音色，录 4 秒自己的声音，再拖动滑块，松开后自动重放同一段录音。六项调整叠加在音色的默认值上，每个音色各自保存在本机，发射时使用同样的数值。「恢复此音色默认值」会清除当前音色的调整。

## AI 音色

仅在 Windows x64 且有 NVIDIA 显卡时显示。声音经过的路线：

麦克风（16 kHz）→ 频航 → 频航的 AI 变声进程（显卡）→ 频航 → DMR 声码器 → 网络

变声结果直接交给频航的发射部分，所以不需要虚拟声卡。

- 代码在 `src-tauri/voice/`，移植自 VoxShift，编译进 `wavepilot.exe`，没有另外的程序。选用 AI 音色时，频航会再启动一个自己的进程来跑显卡，任务管理器里会看到两个 WavePilot。这样显卡驱动出错时只中断变声，不会带垮整个软件。见 `src-tauri/src/voice_ai.rs` 和 `ui/voice-ai.js`。
- 每次启动时检测独立显卡。有独立显卡而用户未选过时，写入 `HKCU\Software\Microsoft\DirectX\UserGpuPreferences`，等同于在 Windows「设置 → 系统 → 显示 → 图形」中为频航选「高性能」并打开窗口化游戏优化。没有独立显卡则不改动。该设置会改变系统给显卡的编号，因此由变声进程自己查找 NVIDIA 显卡。见 `src-tauri/src/gpu.rs`。
- 有多块显卡时选显存最大的 NVIDIA 显卡。启动 AI 音色时测速，选择显卡跟得上的最短转换长度（1 到 3 秒，再短会明显影响 DMR 上的清晰度）。都跟不上时退回内置音色并提示实测速度。
- 所有显卡使用同一套优化后的流程：语音识别由每次固定 30 秒改为 12 秒；生成由 6 步引导改为 3 步、其中 1 步引导；声码器只生成新的部分。每次转换 2 秒仍不够快时，声码器由 BigVGAN 换成计算量很小的 Vocos。GTX 10 系等显卡在单精度更快时自动改用单精度。改写在载入时于内存中完成，见 `src-tauri/voice/src/graph.rs`，不改动模型文件。
- 模型载入期间不能发射，以免送出原声。引擎中途退出时发射立即停止并重新启动引擎。
- 第一次按「结束发射」后麦克风立即关闭，送完最后一句再结束。再按一次立即切断。
- 导入的参考录音只取说话最密集的 3 秒，保存在本机应用数据目录的 `Voices`。

### 模型和打包

模型在 `src-tauri/voice/model/`，约 850 MB。GitHub 不接受超过 100 MB 的单个文件，所以大文件切成 40 MB 一段，构建时由 `scripts/ci/voice.py prepare` 拼回并核对 SHA-256。只有 Windows x64 任务会检出模型，其他平台的构建不受影响。

### 跟进上游更新

「AI Voice Model」工作流每 3 小时自动运行，也可以在 Actions 页面手动运行：

1. 查找 VoxShift 最新的 `models-v*` 发布，与仓库中的模型比较。
2. 有新模型就下载、核对校验值，再用一段真实语音试转。
3. 通过后自动提交到仓库。只有变化的文件会增加仓库体积。
4. 任何一步失败都不改动仓库，GitHub 会按你的通知设置发邮件。上游删除项目时继续使用仓库里的模型。

自动更新的是模型。如果上游改了变声算法，工作流会新建一个 Issue，代码需要人工同步。仓库里缺少模型时，推送源码后该工作流会自动运行并补齐，也可以手动运行。推送 850 MB 容易被 GitHub 以 HTTP 408 中断，所以可以只推源码，模型由该工作流在 GitHub 上分批提交。

工作流需要写入权限：仓库 Settings → Actions → General → Workflow permissions 选择「Read and write permissions」。GitHub 会停用长期没有活动的公开仓库的定时任务，届时到 Actions 页面重新启用。

### 没有显卡的情况

双核处理器按原版流程转换半秒声音约需 16 秒，优化后转换 2 秒声音仍需约 4 秒，都跟不上实时，因此不提供处理器模式。
