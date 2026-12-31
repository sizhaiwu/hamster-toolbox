"""Keep the Go/Python caption pipe alive while the translator silences native logs."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import threading
from unittest.mock import MagicMock


def run_worker(pipeline=False):
    entered = threading.Event()
    release = threading.Event()

    def load_translator(**kwargs):
        if pipeline:
            class Translator:
                def tokenize(self, prompt, **kwargs):
                    return prompt

                def __call__(self, prompt, **kwargs):
                    entered.set()
                    assert release.wait(5)
                    return {"choices": [{"finish_reason": "stop", "text": "准备好了"}]}
            return Translator()
        # llama_cpp's quiet loader temporarily changes BOTH fd 1 and sys.stdout.
        stream, fd = sys.stdout, os.dup(1)
        with open(os.devnull, "w") as quiet:
            try:
                sys.stdout = quiet
                os.dup2(quiet.fileno(), 1)
                entered.set()
                if not release.wait(8):
                    raise RuntimeError("live handshake blocked")
            finally:
                sys.stdout = stream
                os.dup2(fd, 1)
                os.close(fd)
        return object()

    def load_recognizer(*args, **kwargs):
        assert entered.wait(5), "translator not started"
        return object()

    def requests():
        if pipeline:
            # The first translation must not block reading the next request.
            # Even a recognition error in the next request must not overtake it.
            opts = dict(Pipeline=True, Live=True, Device="cpu", Engine="quality",
                        Translate=True, Target="zh", Language="ja")
            yield json.dumps(dict(opts, Source=dict(Language="ja", Lines=[dict(Text="準備できた")])))
            assert entered.wait(5)
            yield json.dumps(dict(opts, Follow=True, Audio="!"))
            release.set()
            return
        try:
            yield json.dumps(dict(Warm=True, Live=True, Language="", Target="zh",
                                  Device="cpu", Model="turbo", Engine="quality", Translate=True))
            yield json.dumps(dict(Source=dict(Language="en", Lines=[dict(Text="测试")]), Translate=False))
            yield "{"
        finally:
            release.set()

    for name in ("numpy", "ctranslate2", "faster_whisper", "faster_whisper.vad",
                 "sentencepiece", "opencc", "llama_cpp"):
        sys.modules[name] = MagicMock()
    sys.modules["llama_cpp"].Llama = load_translator
    sys.modules["faster_whisper"].WhisperModel = load_recognizer
    sys.modules["opencc"].OpenCC.return_value.convert.side_effect = lambda s: s
    os.environ["HAMSTER_CAPTION_LANGUAGES"] = "en zh ja"
    sys.stdin = requests()
    sys.argv = [__file__]
    module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "captions/worker.py"))
    if pipeline:
        module["live_output"].shutdown()
        context = module["live_context"]
        assert context("その後も。", ["先週の話", "会いに行ったし"])
        assert not context("おはよう。", ["おやすみ。"])
        assert not context("その後も。", [])


if __name__ == "__main__":
    if "--worker" in sys.argv:
        run_worker("--pipeline" in sys.argv)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "mt").mkdir()
            output = subprocess.check_output(
                [sys.executable, "-I", "-B", "-u", "-X", "utf8", str(Path(__file__).resolve()), "--worker"],
                cwd=tmp, timeout=20)
            paired = subprocess.check_output(
                [sys.executable, "-I", "-B", "-u", "-X", "utf8", str(Path(__file__).resolve()),
                 "--worker", "--pipeline"], cwd=tmp, timeout=20)
            pair = [json.loads(line) for line in paired.splitlines()]
            assert len(pair) == 2 and pair[0]["Lines"][0]["Chinese"] == "准备好了"
            assert pair[1]["Error"]
            print("PASS: concurrent desktop translation, ordered errors and bounded dialogue context")
        replies = [json.loads(line) for line in output.splitlines()]
        assert len(replies) == 3, f"expected 3 replies, received {len(replies)}"
        assert replies[0]["ASRReady"] and replies[1]["Lines"][0]["Text"] == "测试"
        assert replies[2]["Error"]
        print("PASS: live warm-up, transcript and error replies during concurrent log suppression")
