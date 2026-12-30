"""跨语言 file_fingerprint 测试向量。

与 web/src/storage/fingerprint.test.ts、e2e/acceptance.mjs K6 为同一组向量的三处镜像，
改一处必改三处。
"""


V1_WHOLE_SHA256 = "785b0751fc2c53dc14a4ce3d800e69ef9ce1009eb327ccf458afe09c242c26c9"
V2_WHOLE_SHA256 = "2b07811057df887086f06a67edc6ebf911de8b6741156e7a2eb1416a4b8b1b2e"
V3_WHOLE_SHA256 = "531ef95c6edca947da4eaf0d44847656d65de39c406d1cf4b2e003c112228773"
V4_WHOLE_SHA256 = "2e7cab6314e9614b6f2da12630661c3038e5592025f6534ba5823c3b340a1cb6"
WAV_WHOLE_SHA256 = "bc4583b0cb75467fc784df7916ba7048af81e7114af7ba5ea8359eae4738cb5b"
WAV_ALT_WHOLE_SHA256 = "1f313f00dfaef70c9f160c5fa8977a4677dbecd145e06702b7179ecc54eb692a"

V1_FINGERPRINT = "785b0751fc2c53dc14a4ce3d800e69ef9ce1009eb327ccf458afe09c242c26c9"
V2_FINGERPRINT = "2b07811057df887086f06a67edc6ebf911de8b6741156e7a2eb1416a4b8b1b2e"
V3_FINGERPRINT = "a331d7b1e981d47911e70f7b94a5b9bddea969dbb8fc69cd5510dac15ee43b7b"
V4_FINGERPRINT = "60762577f5aa110bc5acecc410b6604714273e3c6432909fcf1b7ba25dbbac45"
WAV_FINGERPRINT = "d488f80b2cc3cb0300638d6213393f3104444301ae5f55ab875736fc3dbf0ffd"
WAV_ALT_FINGERPRINT = "37e00ec4aaf53f59894c0dc104903ec7af84e033986035e2b21217ab5a520425"


def v1() -> bytes:
    return bytes(range(256)) * 4


def v2() -> bytes:
    return bytes(range(256)) * 16384


def v3() -> bytes:
    return v2() + b"\x00"


def v4() -> bytes:
    return bytes(range(256)) * 20480


def wav_bytes(flip: bool = False) -> bytes:
    """44 字节 PCM WAV 头 + 48 kHz 双声道 int16；flip 时对字节 100 取反。"""
    rate = 48000
    channels = 2
    frames = 1_310_720
    data = bytearray()
    for frame in range(frames):
        for channel in range(channels):
            value = (4000 if frame % 96 < 48 else -4000) + ((frame >> 16) & 255) * 10 - 1280
            value += channel * 1000
            data.extend(value.to_bytes(2, "little", signed=True))
    result = bytearray(
        b"RIFF"
        + (36 + len(data)).to_bytes(4, "little")
        + b"WAVE"
        + b"fmt "
        + (16).to_bytes(4, "little")
        + (1).to_bytes(2, "little")
        + channels.to_bytes(2, "little")
        + rate.to_bytes(4, "little")
        + (rate * channels * 2).to_bytes(4, "little")
        + (channels * 2).to_bytes(2, "little")
        + (16).to_bytes(2, "little")
        + b"data"
        + len(data).to_bytes(4, "little")
    )
    result.extend(data)
    if flip:
        result[100] ^= 0xFF
    return bytes(result)
