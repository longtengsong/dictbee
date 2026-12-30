# -*- mode: python ; coding: utf-8 -*-
"""DictBee macOS 桌面包：PyInstaller onedir + windowed + .app（未签名、不公证）。
运行时依赖来自 build venv（pip install -e cli[desktop]）；datas 相对本 spec 目录解析。"""
import os
from PyInstaller.utils.hooks import collect_all
from dictbee_cli import __version__ as VERSION

BUNDLE_ID = "io.github.longtengsong.dictbee"   # 发布后不可改：WebKit 数据目录按它落盘
ICON = os.path.join(SPECPATH, "..", ".build", "icon", "DictBee.icns")

datas = [(os.path.join(SPECPATH, "..", "web", "dist"), "web/dist")]  # → Contents/Resources/web/dist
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
