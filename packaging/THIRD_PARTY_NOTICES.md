# 第三方组件声明 / Third-Party Notices

DictBee 桌面版（macOS arm64）捆绑以下第三方组件。DictBee 自身以 MIT 许可发布（见仓库 LICENSE）。

## 1. 转写模型：Systran/faster-whisper-small
- 上游：https://huggingface.co/Systran/faster-whisper-small （修订 536b0662742c02347bc0e980a01041f333bce120）
- 来源：OpenAI Whisper small（https://github.com/openai/whisper，MIT）由 SYSTRAN 转换为 CTranslate2 格式（https://github.com/OpenNMT/CTranslate2）
- 许可证：MIT License（全文见下）。版权：Copyright (c) 2022 OpenAI；Copyright (c) 2023 SYSTRAN
- 修改：未修改，原样捆绑 config.json / model.bin / tokenizer.json / vocabulary.txt；各文件 SHA-256 见仓库 packaging/models-small.sha256

## 2. 其他随包运行时组件（摘要，完整版本见随 DMG 一同发布的 requirements-frozen.txt）
| 组件 | 许可证 |
|---|---|
| faster-whisper 1.2.1（含 silero VAD v6 模型）、CTranslate2、onnxruntime、pyobjc、typing_extensions(PSF-2.0) | MIT / PSF |
| tokenizers、huggingface_hub、hf-xet | Apache-2.0 |
| PyAV 14.2.0、numpy、pywebview、httpx2/httpcore2 | BSD-3-Clause |
| Python 3.13 | PSF-2.0 |
说明：PyAV 官方 wheel 内含 FFmpeg 库（LGPL-2.1+ 及 GPL 组件 libx264/libx265），DictBee 仅用于解码音轨。

## 3. 预留：M3
完整许可证清单（含 FFmpeg/GPL 组件的源码获取方式）、Developer ID 签名与公证后的声明更新在此追加。

## MIT License（全文）
Copyright (c) 2022 OpenAI
Copyright (c) 2023 SYSTRAN

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
