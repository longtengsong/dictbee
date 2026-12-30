# -*- mode: python ; coding: utf-8 -*-
"""DictBee macOS 桌面包：PyInstaller onedir + windowed + .app（未签名、不公证）。
运行时依赖来自 build venv（pip install -e cli[desktop]）；datas 相对本 spec 目录解析。"""
import os
from PyInstaller.utils.hooks import collect_all
from dictbee_cli import __version__ as VERSION

BUNDLE_ID = "io.github.longtengsong.dictbee"   # 发布后不可改：WebKit 数据目录按它落盘
ICON = os.path.join(SPECPATH, "..", ".build", "icon", "DictBee.icns")

# M2.5：随包分发的默认模型；锁文件 packaging/models-small.sha256（build_mac.sh 前置校验）
BUNDLED_MODEL_TIER = "small"
MODEL_SRC = os.path.join(SPECPATH, "..", "cli", "models", f"faster-whisper-{BUNDLED_MODEL_TIER}")
MODEL_FILES = ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt")  # = download-model.sh REQUIRED；上游无 preprocessor_config.json

datas = [
    (os.path.join(SPECPATH, "..", "web", "dist"), "web/dist"),  # 真身 Contents/Resources/web/dist（Contents/Frameworks/web 为 PyInstaller 符号链接，sys._MEIPASS 指向 Frameworks）
    (os.path.join(SPECPATH, "..", "packaging", "THIRD_PARTY_NOTICES.md"), os.curdir),  # PyInstaller datas 第二元素是目标目录，顶层用 os.curdir
]
datas += [(os.path.join(MODEL_SRC, f), os.path.join("models", f"faster-whisper-{BUNDLED_MODEL_TIER}"))
          for f in MODEL_FILES]  # dest 只到目录，PyInstaller 自动接 basename；真身 Contents/Resources/models/faster-whisper-small/，Frameworks 侧符号链接
# 自检：datas 第二元素必须是目标目录；只拦普通文件→同名目标（PyInstaller 会复制为 join(dest_dir, basename(src))）。目录源（web/dist）basename 相同属正常，isfile 自动跳过。
for _src, _dest in datas:
    assert not (os.path.isfile(_src) and os.path.basename(_src) == os.path.basename(_dest)), f"datas dest 必须是目录，不是文件路径: {_src} -> {_dest}"
binaries, hiddenimports = [], []
for pkg in ("faster_whisper", "ctranslate2", "av", "onnxruntime",
            "tokenizers", "huggingface_hub", "webview"):
    d, b, h = collect_all(pkg)
    datas += d; binaries += b; hiddenimports += h
datas = [(src, dst) for src, dst in datas if "__pycache__" not in src and not src.endswith(".pyc")]

a = Analysis(
    [os.path.join(SPECPATH, "entry_desktop.py")],
    pathex=[], binaries=binaries, datas=datas, hiddenimports=hiddenimports,
    hookspath=[], hooksconfig={}, runtime_hooks=[],
    excludes=["multiprocessing"],   # CLI 零处用；不排除会泄漏 resource_tracker 子进程
    noarchive=False, optimize=0,
)
a.datas = [entry for entry in a.datas
           if "__pycache__" not in entry[1] and not entry[1].endswith(".pyc")]
pyz = PYZ(a.pure)
exe = EXE(
    pyz, a.scripts, [], exclude_binaries=True, name="DictBee",
    debug=False, bootloader_ignore_signals=False, strip=False, upx=False,   # upx 会破坏 arm64 签名
    console=False, disable_windowed_traceback=False, argv_emulation=False,
    target_arch=None, codesign_identity=None, entitlements_file=None,       # ad-hoc 签名
)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, upx_exclude=[], name="DictBee")
app = BUNDLE(
    coll, name="DictBee.app",
    icon=ICON if os.path.exists(ICON) else None,
    bundle_identifier=BUNDLE_ID,
    info_plist={
        "CFBundleShortVersionString": VERSION,
        "CFBundleVersion": VERSION,
        "CFBundleDisplayName": "DictBee",
        "NSHighResolutionCapable": True,
    },
)
