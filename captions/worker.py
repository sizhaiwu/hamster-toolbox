"""Offline worker. stdin is newline-delimited JSON with bounded, mono PCM chunks.
No media paths, web servers, network model downloads or microphone access.
"""
import os, sys, json, base64, re
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

# Keep the protocol on its own descriptor before any native libraries load.
# llama_cpp temporarily redirects both sys.stdout and fd 1 during startup.
# Saving the Python stream alone would still lose concurrent ASR replies.
replies = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", newline="\n")


def respond(payload):
    print(json.dumps(payload, ensure_ascii=False), file=replies, flush=True)


if os.name == "nt" and len(sys.argv) > 1:
    os.chdir(sys.argv[1])
root = Path.cwd()
if os.name == "nt" and len(str(root).encode("utf-16-le")) >= 300 and not str(root).startswith("\\\\"):
    # DLL filenames can exceed MAX_PATH even if the interpreter path fits.
    # Keep zipimport paths unchanged and extend only absolute directories.
    root = Path("\\\\?\\" + str(root))
    sys.path[:] = ["\\\\?\\" + p if os.path.isabs(p) and not p.startswith("\\\\")
                   and os.path.isdir(p) else p for p in sys.path]
os.environ.update(HF_HUB_OFFLINE="1", OMP_NUM_THREADS="4", OPENBLAS_NUM_THREADS="1")
# This process only uses its private CUDA libraries or the Vulkan/CPU wheels.
# llama-cpp-python blindly adds bin and lib under inherited SDK directories,
# even when those SDKs were removed. Never change the parent's environment.
for key in ("CUDA_PATH", "HIP_PATH"):
    os.environ.pop(key, None)
bins = [str(x) for x in (root / "gpu/nvidia").glob("*/bin") if x.is_dir()]
if bins and os.name == "nt":
    handles = [os.add_dll_directory(x) for x in bins]
    os.environ["PATH"] = os.pathsep.join(bins + [os.environ.get("PATH", "")])

import numpy as np
import ctranslate2 as ct
from faster_whisper import WhisperModel
from faster_whisper.vad import get_speech_timestamps
from sentencepiece import SentencePieceProcessor
from opencc import OpenCC

asr = translator = tokenizer = None
supported_sources = set(os.environ["HAMSTER_CAPTION_LANGUAGES"].split())
to_chinese = OpenCC("t2s")
device = ""


def boundary(audio, point):
    # Neighbours see the same four seconds around this boundary. Move a cut
    # inside speech to the nearest pause, without needing the previous job.
    if point < 2 or len(audio) < (point+2)*16000:
        return point
    sample = audio[(point-2)*16000:(point+2)*16000]
    for span in get_speech_timestamps(sample, speech_pad_ms=100, min_silence_duration_ms=300):
        start, end = span['start']/16000-2, span['end']/16000-2
        if start <= 0 <= end:
            shift = min((start, end), key=abs)
            if abs(shift) < 1.35:
                return point+shift
    return point


def join_japanese(lines):
    out = []
    for line in lines:
        if out:
            prev = out[-1]
            a, b = prev["Text"], line["Text"]
            gap = line["Start"] - prev["End"]
            duration = line["End"] - prev["Start"]
            # A pause after a determiner need not end the sentence. Keep short
            # continuation phrases together, but respect question boundaries.
            incomplete = re.search(r"(?:[こそあど]の|という|[をがにはとで、])$", a)
            split_word = (re.search("[ァ-ヿ]$", a) and re.match("[ァ-ヿ]", b)) or (
                re.search("[一二三四五六七八九十0-9]$", a) and b.startswith("つ"))
            # A speaker may pause while pointing, before adding a particle.
            particle = (re.fullmatch("[こそあど]れ", a) and
                        re.match(r"^(?:から|まで|なら|でも|[もはがをにとでの])", b))
            if ((particle and gap < 1.35 and duration < 6) or
                    (split_word and duration < 7) or (incomplete and duration < 9 and len(a) < 12 and gap < 5) or
                    (gap < .5 and duration < 5 and not re.search("[?？!！]$", a)
                     and (min(len(a),len(b)) <= 3 or not a.endswith("。") or len(a)+len(b)<15))):
                prev["Text"] += b
                prev["End"] = line["End"]
                continue
        out.append(line)
    return out

def load_asr(req):
    global asr, device
    if asr is None:
        device = req["Device"]
        if device == "auto":
            device = "cuda" if bins and ct.get_cuda_device_count() else "cpu"
        if req["Model"] in ("qwen06", "qwen17"):
            # The optional INT8 provider is CPU only. The HY translator can
            # still run on GPU without reserving any VRAM for ASR.
            sys.path.insert(0, str(root/"sherpa"))
            import sherpa_onnx
            # Native loaders may interpret absolute Windows paths as ANSI.
            # The Go host always sets cwd to the component root.
            m = Path(req["Model"])
            device = "cpu"
            asr = sherpa_onnx.OfflineRecognizer.from_qwen3_asr(
                conv_frontend=str(m/"conv_frontend.onnx"),
                encoder=str(m/"encoder.int8.onnx"), decoder=str(m/"decoder.int8.onnx"),
                tokenizer=str(m), num_threads=4, max_total_len=384, max_new_tokens=100)
            return
        asr = WhisperModel(req["Model"], device=device, cpu_threads=4,
                           compute_type="int8_float16" if device == "cuda" else "int8",
                           local_files_only=True, num_workers=1)


def recognize_utterances(req, core, spans, left):
    # Sherpa's Qwen output has no word timestamps. Anchor utterances on
    # actual speech, merging short pauses to avoid decoding single syllables.
    groups = []
    detected = []
    for span in spans:
        start, stop = span["start"], span["end"]
        if groups and start-groups[-1][1] < 16000 and stop-groups[-1][0] <= 96000:
            groups[-1][1] = stop
        else:
            groups.append([start, stop])
    lines = []
    for start, stop in groups:
        if stop-start < 2240:
            continue
        audio = core[max(0,start-2400):stop+2400]
        if req["Model"] == "kotoba":
            # The distilled decoder cannot use the full Whisper alignment heads.
            segments, _ = asr.transcribe(audio, language="ja", temperature=0, beam_size=3,
                                         condition_on_previous_text=False, without_timestamps=True)
            text = "".join(x.text for x in segments).strip()
        else:
            stream = asr.create_stream()
            stream.accept_waveform(16000, audio)
            asr.decode_stream(stream)
            text = stream.result.text.strip()
            # Some ONNX exports keep the language prefix and control token.
            header, marker, body = text.partition("<asr_text>")
            if marker:
                text = body.strip()
                if header.strip() == "language Japanese":
                    detected.append("ja")
        if text and not re.search(r"(.{2,8})\1{6,}", text):
            begin = left+start/16000
            if lines and lines[-1]['End'] > begin:
                lines[-1]['End'] = begin
            end = min(left+len(core)/16000, max(begin+.65, left+stop/16000))
            lines.append(dict(Start=begin, End=end, Text=text))
    lang = "ja" if req["Model"] == "kotoba" else req["Language"]
    if not lang and lines:
        text = " ".join(x["Text"] for x in lines)
        if detected or re.search("[ぁ-ヿ]", text):
            lang = "ja"
        elif req.get("Hint") and len(text) < 8:
            lang = req["Hint"]
        else:
            from py3langid import classify
            lang = classify(text)[0]
    if lang == "zh":
        for line in lines:
            line["Text"] = to_chinese.convert(line["Text"])
    return dict(Language=lang, Lines=join_japanese(lines) if lang=="ja" else lines)


def live_japanese_review(req, core, text, beam):
    # A clipped loanword can turn into an English initialism. A hesitation
    # before the next phrase also leaves Whisper very little acoustic context.
    # Only revisit these cases on an idle GPU, never request future audio.
    lead, recent = req.get("Lead"), req.get("Recent")
    if not lead or not recent or not text or device != "cuda":
        return text
    prior = recent[-1].strip("。、！？!?… ")
    filler = re.fullmatch(r"(?:あ[あー]+|え[えー]+|えっと|あの[ーう]?|うーん)", prior)
    acronym = re.search(r"[A-Z]{2,}", text)
    continuation = re.search(r"(?:ながら|という|けれども)$", prior)
    if not (acronym or ((filler or continuation) and len(text) >= 5)):
        return text
    before = np.frombuffer(base64.b64decode(lead), dtype="<i2").astype(np.float32)/32768
    if len(before)+len(core) > 64000:
        return text
    stream, _ = asr.transcribe(np.concatenate((before, core)), language="ja",
        temperature=0, without_timestamps=True, beam_size=beam,
        condition_on_previous_text=False, word_timestamps=False, vad_filter=False)
    heard = "".join(s.text for s in stream).strip()
    # Never replay an earlier line if we can't locate the boundary.
    if filler:
        part = re.match(r"^(?:あ[あー]+|え[えー]+|えっと|あの[ーう]?|うーん)", heard)
        if not part:
            return text
        rest = heard[part.end():]
    elif prior:
        prefix = re.match(r"[ 、。]*".join(map(re.escape, re.sub("[ 、。]", "", prior))), heard)
        if not prefix:
            return text
        rest = heard[prefix.end():]
    else:
        return text
    rest = rest.lstrip("。、！？!?… ")
    if not rest or len(rest) > len(text)+6 or len(rest) < len(text)*.6:
        return text
    if acronym and not re.search(r"[ァ-ヶ]{2,}", rest):
        return text
    return rest


def recognize(req, pcm):
    audio = np.frombuffer(base64.b64decode(pcm), dtype="<i2").astype(np.float32) / 32768
    left = boundary(audio, req['Left'])
    right = boundary(audio, req['Right'])
    core = audio[int(left*16000):int(right*16000)]
    empty = dict(Language=req["Language"], Lines=[])
    if len(core) < 640:
        return empty
    spans = get_speech_timestamps(core, speech_pad_ms=0, min_silence_duration_ms=320)
    if not spans:
        return empty
    speech = sum(s['end']-s['start'] for s in spans)/16000
    if speech < .14 and len(core) >= 16000:
        return empty
    if req['Language'] == 'ja':
        prepare_translation(req)
    load_asr(req)
    if req["Model"] in ("qwen06", "qwen17", "kotoba"):
        return recognize_utterances(req, core, spans, left)
    lang = req["Language"]
    recheck = False
    if req.get("Live") and not lang and req.get("KeepLanguage"):
        lang = req.get("Hint")
    if not lang:
        lang, confidence, _ = asr.detect_language(audio=core)
        if req.get("Live") and req.get("Hint") and speech < 1.1 and confidence < .72:
            lang = req["Hint"]
        # Desktop speech already uses the whole chunk, with no extra context.
        if (confidence < .75 or lang == "ko") and len(core) < len(audio):
            alt, score, _ = asr.detect_language(audio=audio[max(0,req['Left']-2)*16000:])
            if score > confidence or (alt == 'ja' and lang == 'ko' and score > .5):
                lang = alt
        if lang == "ko" and req.get("Hint") == "ja" and (confidence < .85 or speech < 2.5):
            lang = "ja"
        # A short interjection is weak evidence of a language switch. Give
        # the next voiced phrase a fresh probe instead of locking onto it.
        if (req.get("Live") and req.get("ConfirmSwitch") and req.get("Hint")
                and lang != req["Hint"] and (speech < 1.5 or confidence < .8)):
            lang = req["Hint"]
            recheck = True
    if lang == 'ja':
        prepare_translation(req)
    beam = 4 if lang == "ja" and req["Model"] == "turbo" else 2
    prompt = ("こんにちは。今日はいい天気ですね。そうですか？はい、ありがとうございます。"
              if lang == "ja" and req["Model"] == "small" else None)
    if req.get("Live"):
        # The loopback stream is already split on pauses and checked by
        # Silero. No seek timeline or overlapping words need to be aligned.
        segments, _ = asr.transcribe(
            core, language=lang, temperature=0, without_timestamps=True,
            beam_size=beam, initial_prompt=prompt,
            condition_on_previous_text=False, word_timestamps=False, vad_filter=False)
        text = "".join(s.text for s in segments
                       if speech >= .22 or s.no_speech_prob <= .55).strip()
        if not req["Language"] and re.search("[ぁ-ヿ]", text):
            lang = "ja"
        if lang == "ja":
            text = live_japanese_review(req, core, text, beam)
        if lang == "zh":
            text = to_chinese.convert(text)
        if not text or re.search(r"(.{2,8})\1{6,}", text):
            return empty
        return dict(Language=lang, RecheckLanguage=recheck,
                    Lines=[dict(Start=0, End=len(core)/16000, Text=text)])
    # Long lead-in on every chunk makes Whisper repeat or drop words. Use
    # extra context only for a new utterance after a pause with speech
    # further back. Keep word ownership on the original media timeline.
    skip = max(0, req['Left'] - 2)
    if skip and lang == 'ja' and spans[0]['start'] >= 16000:
        prior = get_speech_timestamps(audio[:req['Left']*16000], speech_pad_ms=0,
                                      min_silence_duration_ms=320)
        if (prior and prior[-1]['end'] <= skip*16000 and
                sum(v['end']-v['start'] for v in prior) >= 2*16000):
            skip = 0
    segments, _ = asr.transcribe(
        audio[skip*16000:], language=lang, beam_size=beam, temperature=0, initial_prompt=prompt,
        condition_on_previous_text=False, word_timestamps=True, vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=400, speech_pad_ms=250))
    lines, before = [], []
    for segment in segments:
        if speech < .22 and segment.no_speech_prob > .55:
            continue
        words = []
        for w in segment.words:
            # Whisper sometimes assigns the preceding pause to the first syllable.
            pos = skip + max((w.start+w.end)/2, w.end-.48)
            if pos < left:
                before.append(w.word)
            elif pos < right:
                words.append(w)
        while words:
            end = 1
            while end < len(words):
                prev, nxt = words[end-1], words[end]
                if re.search(r"[。！？!?\.]$", prev.word):
                    break
                if (nxt.start - prev.end > .55 or
                        (lang == "ja" and re.search(r"ください$|ました$|ません$", prev.word) and
                         (nxt.word.startswith(" ") or nxt.start-prev.end > .15)) or
                        nxt.end - words[0].start > 6.5):
                    break
                end += 1
            group, words = words[:end], words[end:]
            text = "".join(w.word for w in group).strip()
            if lang == "zh":
                text = to_chinese.convert(text)
            start = max(left, skip+group[0].start, skip+group[0].end-1.0)
            stop = min(right, max(skip+group[-1].end, start+.6))
            if text and stop > start:
                if lines and start < lines[-1]['End']:
                    lines[-1]['End'] = max(lines[-1]['Start']+.05, start)
                lines.append(dict(Start=start, End=stop, Text=text))
    if not req["Language"] and lang != "ja" and any(re.search('[ぁ-ヿ]', l['Text']) for l in lines):
        lang = "ja"
    if lang == "ja":
        lines = join_japanese(lines)
    return dict(Language=lang, Lines=lines, Context="".join(before)[-100:])


# Intersection of HY-MT 1.5 targets and the local language picker.
quality_targets = dict(zh="Chinese", en="English", fr="French", pt="Portuguese",
    es="Spanish", tr="Turkish", ru="Russian", ar="Arabic", ko="Korean",
    th="Thai", it="Italian", de="German", vi="Vietnamese", ms="Malay",
    id="Indonesian", tl="Filipino", hi="Hindi", pl="Polish", cs="Czech",
    nl="Dutch", km="Khmer", my="Burmese", fa="Persian", gu="Gujarati",
    ur="Urdu", mr="Marathi", he="Hebrew", bn="Bengali", ta="Tamil",
    uk="Ukrainian", kk="Kazakh", mn="Mongolian")

quality = None
quality_engine = ""
failed = False


def load_quality(gpu, large):
    global quality, quality_engine
    if quality is None:
        folder = Path("mt7" if large else "mt")
        weights = "HY-MT1.5-7B-Q4_K_M.gguf" if large else "HY-MT1.5-1.8B-Q6_K.gguf"
        sys.path.insert(0, str(root / folder))
        # Use a separate wheel, since the Vulkan wheel links to vulkan-1.dll
        # even with zero offloaded layers. Old installations still work.
        cpu = root / "mtcpu"
        if gpu and os.name == "nt":
            import ctypes
            try:
                ctypes.WinDLL("vulkan-1.dll", winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
            except OSError:
                gpu = False
        if not gpu:
            os.environ["GGML_VK_VISIBLE_DEVICES"] = "-1"
            if (cpu / "llama_cpp/lib/llama.dll").is_file():
                sys.path.insert(0, str(cpu))
        from llama_cpp import Llama, llama_supports_gpu_offload
        quality = Llama(model_path=str(folder/weights),
                        n_ctx=768, n_batch=256, n_threads=4, n_threads_batch=4,
                        n_gpu_layers=-1 if gpu else 0, verbose=False)
        quality_engine = ("gpu" if gpu and llama_supports_gpu_offload() else "quality") + ("7" if large else "")


# Import/initialize the translator while Whisper decodes. Automatic
# detection waits for a Japanese language decision before reserving VRAM.
loader = ThreadPoolExecutor(max_workers=1)
loading = None


def prepare_translation(req):
    global loading
    if (loading is not None or failed or not req["Translate"] or req["Engine"] == "lite"
            or req.get("Target") not in quality_targets or not (root/("mt7" if req["Engine"].endswith("7") else "mt")).is_dir()):
        return
    gpu = req['Engine'].startswith('gpu') and (req['Device']=='cuda' or
          (req['Device']=='auto' and bool(bins) and ct.get_cuda_device_count()>0))
    loading = loader.submit(load_quality, gpu, req["Engine"].endswith("7"))


def related_line(src, recent):
    # Repeated content words can disambiguate a later utterance. Never
    # feed earlier translations back in, or carry generic endings forward.
    terms = {src[i:i+3] for i in range(len(src)-2)
             if re.search(r"[一-龯ァ-ヶ]", src[i:i+3])}
    if len(terms) < 2:
        return ""
    best, score = "", 1
    for line in reversed(recent):
        hits = sum(term in line for term in terms)
        if hits > score and line.strip("。、 ") != src.strip("。、 "):
            best, score = line, hits
    return best[-96:]


def live_context(src, recent):
    # Share only recent source-language dialogue. Never feed generated
    # translations back into the next prompt or wait for the next speaker.
    if not recent:
        return ""
    prev = recent[-1].strip("。、 ")
    if (re.search(r"(?:けど|ともかく|こと|という|ながら)$", prev)
            or re.match(r"^(?:その後|あの人|それで|だから|これで|やっぱり)", src)):
        # Include the subject of a trailing object phrase, but avoid
        # pulling unrelated speakers into a disambiguation prompt.
        return ("、".join(recent[-2:]) if prev.endswith("こと") else prev)[-60:]
    return ""


def japanese(result, target, recent, large, live=False):
    loading.result()
    lines = result['Lines']
    context = result.get("Context", "")
    for line in lines:
        src = line["Text"].strip(" 、")
        if not src:
            continue
        if len(src) <= 24 and src.count("、") == 1:
            src = src.replace("、","")
        if not re.search("[。！？!?…]$",src):
            src += "。"
        prompt = "把下面的日语对白翻译成简体中文，注意只需要输出翻译后的结果，不要额外解释：\n\n"+src
        related = related_line(src, recent) if target == 'zh' else ""
        if live and target == "zh" and not related:
            related = live_context(src, recent)
        if target != 'zh':
            prompt = f"Translate the following segment into {quality_targets[target]}, without additional explanation.\n\n{src}"
        elif related and live:
            prompt = ("上文："+related+"\n参考上文，仅将下面一句日语翻译成简体中文，注意多义词在对话中的含义。只输出本句译文：\n\n"+src)
        elif related:
            prompt = related+"\n参考上面的信息，"+prompt
        elif len(src) >= 18:
            prompt = "把下面的日语对话翻译成简体中文，只输出自然、简洁的译文：\n\n"+src
        elif context and 5 < len(src) < 12 and not re.search('[ァ-ヿ]',src):
            prompt = context[-96:]+"\n参考上面的信息，"+prompt
        # HY 7B and 1.8B use different chat templates and special tokens.
        prompt = prompt.replace("<｜","＜｜").replace("<|","＜|")
        turn = ("<|startoftext|>"+prompt+"<|extra_0|>" if large else
                "<｜hy_User｜>"+prompt+"<｜hy_Assistant｜>")
        ids = quality.tokenize(turn.encode(), add_bos=not large, special=True)
        limit = len(src)*3+12 if target == 'zh' else len(src)*6+24
        output = quality(ids, temperature=0, repeat_penalty=1.05, max_tokens=min(128 if target!='zh' else 100, limit))
        choice = output['choices'][0]
        text = choice['text'].strip()
        if choice['finish_reason'] == 'stop' and not re.search("[ぁ-ヿ]",text) and text and len(text) < limit+3 and '<unk>' not in text:
            text = " ".join(text.split())
            line["Chinese"] = to_chinese.convert(text) if target == "zh" else text
        context += src+"\n"


def translate(result, req):
    global failed
    target = req.get('Target') or 'zh'
    # A cached source may include metadata from an earlier attempt.
    result["TranslationFallback"] = False
    result["Translation"] = ""
    if not result['Lines'] or result['Language']==target:
        return
    mode = req.get('Engine') or 'quality'
    enhanced = target in quality_targets and result['Language']=='ja' and mode!='lite'
    if enhanced and not failed and loading is not None:
        try:
            japanese(result, target, req.get('Recent') or [], mode.endswith('7'), req.get("Live"))
        except Exception:
            failed = True
    missing = [line for line in result['Lines'] if not line.get('Chinese')]
    result['Translation'] = quality_engine if len(missing) < len(result['Lines']) else 'lite'
    result['TranslationFallback'] = enhanced and (failed or result['Translation'] != mode)
    if missing:
        lightweight(result['Language'], target, missing)

def lightweight(lang, target, lines):
    global translator, tokenizer
    # Auto detection can return languages outside the M2M vocabulary.
    if not lines or lang == target or lang not in supported_sources:
        return
    if translator is None:
        translator = ct.Translator("m2m", device="cpu", compute_type="int8",
                                   inter_threads=1, intra_threads=4)
        # SentencePiece's native file reader cannot open all Windows paths.
        tokenizer = SentencePieceProcessor(model_proto=(root / "m2m/sentencepiece.bpe.model").read_bytes())
    tokens = [["__"+lang+"__"] + tokenizer.encode(line["Text"], out_type=str) + ["</s>"] for line in lines]
    results = translator.translate_batch(tokens, target_prefix=[["__"+target+"__"] for _ in lines],
                                         beam_size=3, max_decoding_length=128, no_repeat_ngram_size=4)
    for line, hyp in zip(lines, results):
        text = tokenizer.decode(hyp.hypotheses[0][1:]).strip()
        line["Chinese"] = "" if "<unk>" in text or "⁇" in text else (to_chinese.convert(text) if target == 'zh' else text)


# The desktop host holds its shared model slot for at most two requests.
# ASR stays on the input thread. Only this serial executor uses the translator
# for a pair, so the next recognition can overlap generation without loading
# another model. Even empty/error replies must stay in input order.
live_output = ThreadPoolExecutor(max_workers=1)


def finish(result, request):
    try:
        if request["Translate"]:
            translate(result, request)
            if request.get("Diagnostic") and not result["Lines"][0].get("Chinese"):
                raise ValueError("No translation for the diagnostic sample")
        respond(result)
    except Exception as error:
        respond({"Error": str(error)[:400], "Device": device})


preceding = ()
for line in sys.stdin:
    queued = False
    try:
        request = json.loads(line)
        queued = request.get("Pipeline") and request.get("Live") and not request.get("Warm")
        # The host can submit the next phrase during translation. Only the
        # explicitly paired request may see this bounded ASR snapshot.
        if queued and request.get("Follow") and preceding:
            request["Recent"] = preceding
        preceding = ()
        if request.get("Warm"):
            if request["Language"] in ("", "ja"):
                prepare_translation(request)
            cold = asr is None
            load_asr(request)
            if cold and device == "cuda":
                # Initialize lazy encoder kernels without reading any media.
                asr.detect_language(audio=np.zeros(16000, dtype=np.float32))
            if loading is not None and not failed and not request.get('Live'):
                try:
                    loading.result()
                except Exception:
                    failed = True
            respond({"Device": device, "ASRReady": asr is not None,
                     "Translation": quality_engine or ("lite" if failed else ""),
                     "TranslationFallback": failed or bool(quality_engine and quality_engine != request["Engine"])})
            continue
        if request.get("Diagnostic"):
            # Test recognition and translation separately. The built-in speech
            # sample can be English even when checking a Japanese translator.
            sample = recognize(request, request["Audio"])
            heard = " ".join(item["Text"] for item in sample["Lines"]).strip()
            if not heard:
                raise ValueError("No speech recognized in the diagnostic sample")
            request["Target"] = "zh"
            result = dict(Language="ja", Lines=[dict(Start=0, End=2, Text="今日はいい天気ですね。")],
                          DiagnosticTranscript=heard)
        else:
            result = request.get("Source") or recognize(request, request["Audio"])
        result["Target"] = request.get("Target") or "zh"
        if request["Translate"] and result["Language"] == "ja" and result["Lines"]:
            prepare_translation(request)
        result["ASRReady"] = asr is not None
        result["Device"] = device or "cpu"
        if queued:
            if not request.get("Follow") and result["Language"] == "ja" and result["Lines"]:
                preceding = (result["Lines"][-1]["Text"][-96:],)
            live_output.submit(finish, result, request)
        else:
            finish(result, request)
    except Exception as error:
        payload = {"Error": str(error)[:400], "Device": device}
        if queued:
            live_output.submit(respond, payload)
        else:
            respond(payload)
