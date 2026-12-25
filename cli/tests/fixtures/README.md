golden-1mp4.sentences.json —— 用户校对后的 1.mp4 句单（30 句 = 18 user + 12 asr，
2026-12-22），内容原样保留，结构已升级为句单 JSON v2（version: 2；options 含
pauseSplitMs / padStartMs / maxWords / maxSec / minWords / dropLowConf；不含
旧死字段 gapMs / generator.modelDir）。作为断句算法与契约回归基准（复算用
`cli/tools/eval_split.py`），勿手改。
