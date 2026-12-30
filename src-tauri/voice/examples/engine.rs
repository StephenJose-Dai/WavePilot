// SPDX-License-Identifier: GPL-3.0-only
//! The engine without WavePilot, for tests/voice_model.py.
fn main() {
    wavepilot_voice::serve(&std::env::args_os().skip(1).collect::<Vec<_>>())
}
