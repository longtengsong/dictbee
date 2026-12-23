"""dictbee_cli —— DictBee MVP 句单生成器（mvp.md §4）。

模块：
- dictbee_prep：CLI 入口 + 参数 + 转写管线（设计文档 §2.1 的 dictbee_prep.py）
- split：断句纯逻辑（设计文档 §2.1 的 split.py）

注：设计文档把两个模块画在 cli/ 顶层；为支持 `python -m dictbee_cli`
（派发验收项）收进本包，模块名保持不变。
"""

__version__ = "0.1.0"
