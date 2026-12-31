# AI voices

Real-time AI voice conversion, compiled into WavePilot for 64-bit Windows and used
with an NVIDIA graphics card. WavePilot starts itself a second time to run it. The
messages between both are described at the top of `src/lib.rs`.

**Licence: GPL-3.0-only**, see `LICENSE`. This folder is a port of the AI part of
[VoxShift](https://github.com/Metrix187/voxshift) (GPL-3.0, commit 82beb884) from
Python to Rust. Changes: only the ONNX path, 16 kHz input and output, a fixed
prompt length, a measurement that picks block size and steps for the graphics
card, and the sending of the last words after the microphone is off. The
non-commercial terms of WavePilot's own licence do not apply to this folder.

## Parts in `model/`

| part | source | licence |
|---|---|---|
| Seed-VC networks, exported by VoxShift | [Plachtaa/seed-vc](https://github.com/Plachtaa/seed-vc) | GPL-3.0 |
| Whisper-small encoder | [openai/whisper-small](https://huggingface.co/openai/whisper-small) | Apache-2.0 |
| BigVGAN v2 vocoder | [nvidia/bigvgan_v2_22khz_80band_256x](https://huggingface.co/nvidia/bigvgan_v2_22khz_80band_256x) | MIT, © NVIDIA |
| Vocos mel 22 kHz vocoder, for slower cards | [BSC-LT/vocos-mel-22khz](https://huggingface.co/BSC-LT/vocos-mel-22khz), exported by [k2-fsa](https://github.com/k2-fsa/sherpa-onnx/releases/tag/vocoder-models) | Apache-2.0 |
| CAMPPlus speaker embedding | [funasr/campplus](https://huggingface.co/funasr/campplus) | Apache-2.0 |
| ONNX Runtime with DirectML 1.24.4 | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime) | MIT, © Microsoft |
| DirectML.dll | ships with ONNX Runtime | Microsoft DirectML redistributable licence |

`model.json` lists the files with their SHA-256. Large ones are cut into pieces of
40 MB. `scripts/ci/voice.py` puts them together for the package and takes over newer
models from VoxShift.

`voices/*.wav` are synthetic voices, spoken by
[Kokoro-82M-v1.1-zh](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh)
(Apache-2.0). No recording of a person is included.

## Test

`cargo test` alone checks what needs no model. With `WP_FEATURES`, `WP_MODEL`,
`WP_LIBRARY` and `WP_EXPECTED` the results are compared with those of VoxShift,
see the comments in `src/dsp.rs` and `src/stream.rs`. `tests/voice_model.py` converts
speech with the model of this repository on the processor, which is dozens of times
too slow for live use.
