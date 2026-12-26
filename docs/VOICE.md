# Voice effects

`ui/voice.js` changes the operator's voice with ordinary signal processing. There is no neural network and no online service. It takes a few percent of one processor core, only while transmitting or previewing.

Speech is taken apart into pitch, resonances and breath, each is changed, and speech is built anew at 8 kHz.

What separates a grown woman's voice from a man's was measured on recordings of the same sentences by both. The results are plain numbers in the source:

- **Pitch and melody:** 180 to 240 Hz, and seven to nine semitones between low and high notes.
- **Resonances:** about 15 to 20 % higher. More than that sounds like a child.
- **Kinds of sound:** each vowel and consonant changes in its own way. `ui/voice-table.js` (16 KB) lists the average change for 64 kinds of sound, measured on 44 sentences spoken by synthetic adult voices of Kokoro-82M-v1.1-zh (Apache-2.0). The program finds the nearest kinds and adds their change to the operator's own articulation. This is a lookup, the classic codebook method, not a trained network.
- **Colour:** an average spectrum of 32 values for every voice. The operator's own average is taken out first, so microphone and original voice matter less.
- **Clean tone:** a woman's vowels are pure tone up to 3 kHz. The roughness of a man's voice shows as haze between the harmonics and is removed. Real hiss belongs to consonants and stays.
- **Liveliness:** wider vowels, clearer gaps between syllables, more movement around 3 kHz.

御姐音 is set a little lower than a sample supplied by the maintainer, because the same pitch on another person's speech sounded too young. The sample is not part of the project. Its spectrum is that of the measured adult voice nearest to it, because a five second sample is coloured by its few words.

Preview with 「模拟 DMR 压缩后」 to hear what remains after the DMR vocoder.

## 边听边调

选好音色，录 4 秒自己的声音，再拖动滑块，松开后自动重放同一段录音。六项调整叠加在音色的默认值上，每个音色各自保存在本机，发射时使用同样的数值。「恢复此音色默认值」会清除当前音色的调整。
