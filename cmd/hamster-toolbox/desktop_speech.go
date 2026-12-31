package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"strings"
	"time"
)

// WASAPI delivers 20 ms at 16 kHz. Let the worker's speech detector decide
// whether a phrase is speech. Here we only trim silence and bound latency.
const desktopFrameBytes = loopbackBytes

// Chunks may wait for a model shared with video playback or pre-generation.
// Use capture time, not dequeue time, to bound the delay even under contention.
type desktopUtterance struct {
	pcm []byte
	end time.Time
}

const (
	desktopTextLifetime = 5 * time.Second
	desktopMaxFrames    = 125 // 2.5 seconds of continuous speech
	desktopCatchUp      = 1100 * time.Millisecond
)

type desktopSpeechBuffer struct {
	pcm          []byte
	voice, quiet int
	peak, trough int64
	boundary     int
}

func (b *desktopSpeechBuffer) write(pcm []byte, chunks chan desktopUtterance) {
	const preRoll = 12
	for len(pcm) >= desktopFrameBytes {
		frame := pcm[:desktopFrameBytes]
		pcm = pcm[desktopFrameBytes:]
		var energy int64
		for i := 0; i < len(frame); i += 2 {
			v := int64(int16(binary.LittleEndian.Uint16(frame[i:])))
			energy += v * v
		}
		// A fixed silence threshold misses every pause with background
		// audio. Compare to a decaying local peak as well as the noise floor.
		b.peak = max(energy, b.peak*97/100)
		if energy >= max(int64(320*72*72), b.peak/100) {
			b.voice++
			b.quiet = 0
		} else if b.voice == 0 {
			// Keep a short lead-in for soft consonants and discard long silence.
			if len(b.pcm) >= preRoll*desktopFrameBytes {
				b.pcm = b.pcm[:preRoll*desktopFrameBytes]
				copy(b.pcm, b.pcm[desktopFrameBytes:])
				b.pcm = b.pcm[:(preRoll-1)*desktopFrameBytes]
			}
		} else {
			b.quiet++
		}
		b.pcm = append(b.pcm, frame...)
		n := len(b.pcm) / desktopFrameBytes
		// Prefer a natural phrase end. With continuous speech, remember
		// a low-energy boundary and carry its suffix into the next chunk.
		if n >= 92 && energy < b.peak/12 && (b.boundary == 0 || energy <= b.trough) {
			b.boundary, b.trough = n, energy
		}
		// Only coalesce short phrases under backpressure. Otherwise waiting
		// through a natural pause can push the next sentence past the cap.
		quiet := 6
		if len(chunks) > 0 {
			quiet = 9
		}
		pause := (n >= 38 && b.quiet >= quiet) || (n >= 72 && b.quiet >= 4) || (n >= 100 && b.quiet >= 2)
		if n < desktopMaxFrames && !pause {
			continue
		}
		var tail []byte
		if !pause && b.boundary != 0 {
			cut := b.boundary * desktopFrameBytes
			tail = b.pcm[cut:]
			b.pcm = b.pcm[:cut:cut]
		}
		if b.voice >= 6 {
			// Do not block the audio thread or accumulate minutes of audio on
			// slow CPUs. There is only one producer and one consumer.
			chunk := desktopUtterance{pcm: b.pcm, end: time.Now().Add(-time.Duration(len(tail)/desktopFrameBytes) * loopbackPeriod)}
			select {
			case chunks <- chunk:
			default:
				select {
				case <-chunks:
				default:
				}
				chunks <- chunk
			}
		}
		*b = desktopSpeechBuffer{}
		if len(tail) != 0 {
			// At most 33 frames, too short to trigger another split.
			b.write(tail, chunks)
		}
	}
}

// Catch up after a slow inference or competing file playback. Batch adjacent
// short phrases for one model pass, but never build an unbounded audio queue.
func (c desktopUtterance) catchUp(now time.Time, chunks <-chan desktopUtterance) (desktopUtterance, bool) {
	dropped := false
	for now.Sub(c.end) >= desktopCatchUp {
		select {
		case next := <-chunks:
			if len(c.pcm)+len(next.pcm) <= 160*desktopFrameBytes && next.end.Sub(c.end) < 2*time.Second && now.Sub(c.end) < 3*time.Second {
				next.pcm = append(c.pcm, next.pcm...)
			} else {
				dropped = true
			}
			c = next
		default:
			return c, dropped
		}
	}
	return c, dropped
}

func (e *captionEngine) transcribeDesktop(ctx context.Context, chunks <-chan desktopUtterance, update func(string, string, string)) {
	// Preload on explicit start while the audio endpoint collects the first
	// utterance. Never use the video cache or file/persistent context.
	var previous captionOptions
	var plan captionPlan
	var dialogue desktopDialogue
	var skipped bool
	for first := true; ctx.Err() == nil; first = false {
		var chunk desktopUtterance
		if !first {
			select {
			case <-ctx.Done():
				return
			case chunk = <-chunks:
			}
		}
		select {
		case e.slot <- struct{}{}:
		case <-ctx.Done():
			return
		}
		if ctx.Err() != nil {
			<-e.slot
			return
		}
		if !first {
			var dropped bool
			chunk, dropped = chunk.catchUp(time.Now(), chunks)
			if dropped {
				dialogue = desktopDialogue{}
			}
			if time.Since(chunk.end) > desktopTextLifetime {
				<-e.slot
				dialogue = desktopDialogue{}
				continue
			}
		}
		pcm := chunk.pcm
		o := e.config()
		if first || previous != o {
			if !e.ready(o) {
				<-e.slot
				update("models", "", "")
				return
			}
			previous, plan = o, e.devicePlan(o)
			dialogue = desktopDialogue{}
		}
		req := captionInput{
			Live: true, Warm: first, Model: o.Model, Device: plan.Device, Engine: plan.Engine,
			Language: o.Language, Target: o.Target, Translate: o.Display != "original",
			Audio: pcm, Right: (len(pcm) + 31999) / 32000,
		}
		var pair desktopPair
		if !first {
			dialogue.prepare(&req, chunk, len(chunks) > 0 || time.Since(chunk.end) > 300*time.Millisecond)
			// Overlap only steady speech on CUDA with room for both models.
			// Use the same loaded recognizer and translator, including on GPU.
			if req.Device == "cuda" && req.Translate && !o.qwen() && plan.Engine != "lite" &&
				(req.KeepLanguage || req.Language != "") && req.Hint == "ja" {
				pair.chunks = chunks
				pair.firstEnd, pair.probe = chunk.end, dialogue.probe
				req.pair = &pair
			}
		}
		for {
			if !first {
				update("recognizing", "", "")
			}
			result, err := e.inferContext(ctx, req, o.Idle)
			if ctx.Err() != nil || err != nil {
				if pair.sentTo != nil && pair.sentTo == e.worker {
					e.release()
				}
				<-e.slot
				if ctx.Err() == nil {
					update("recognition", "", "")
				}
				return
			}
			// Never replay a whole backlog after a slow model load. Let the
			// next completion through even if inference is slower than speech.
			if !first && time.Since(chunk.end) > desktopTextLifetime && (len(chunks) != 0 || (!pair.second && pair.next.pcm != nil)) && !skipped {
				skipped = true
				dialogue = desktopDialogue{}
			} else {
				skipped = false
				dialogue.publish(chunk, result, o, update)
			}
			if pair.second || pair.next.pcm == nil {
				break
			}
			pair.second = true
			chunk = pair.next
			req = req.following(chunk)
			if pair.sentTo == nil || pair.sentTo != e.worker {
				if pair.stale() {
					dialogue = desktopDialogue{}
					break
				}
				// Not in the pipe (expired language lock or a new CPU worker).
				// Use the result that just arrived before encoding it.
				req.KeepLanguage = false
				dialogue.prepare(&req, chunk, true)
			}
		}
		<-e.slot
	}
}

func (d *desktopDialogue) publish(chunk desktopUtterance, result captionResult, o captionOptions, update func(string, string, string)) {
	var original, translated []string
	for _, line := range result.Lines {
		if txt := strings.TrimSpace(line.Text); txt != "" {
			original = append(original, txt)
			translation := strings.TrimSpace(line.Chinese)
			if translation == "" {
				translation = txt
			}
			translated = append(translated, translation)
		}
	}
	src, dst := strings.Join(original, " "), strings.Join(translated, " ")
	d.heard(chunk, result.Language, src)
	if result.RecheckLanguage {
		d.confirming = true
	}
	if o.Display == "original" || src == dst {
		update("listening", src, "")
	} else if o.Display == "both" {
		update("listening", dst, src)
	} else {
		update("listening", dst, "")
	}
}

// The slot is held until both replies have been drained. Only one goroutine
// reads the decoder and the second write is optional; never wait for speech.
type desktopPair struct {
	chunks          <-chan desktopUtterance
	next            desktopUtterance
	sentTo          *captionWorker
	second          bool
	sentAt          time.Time
	firstEnd, probe time.Time
}

func (p *desktopPair) stale() bool {
	return time.Since(p.next.end) > desktopTextLifetime && len(p.chunks) > 0
}

func (w *captionWorker) exchange(req captionInput, result *captionResult) error {
	p := req.pair
	// On a device failure inferContext creates a new worker, so a prefetched
	// request must be resent. Never submit additional work during the retry.
	if p != nil && p.second && p.sentTo == w {
		return w.out.Decode(result)
	}
	req.Pipeline = p != nil && req.Device == "cuda"
	if err := json.NewEncoder(w.stdin).Encode(req); err != nil {
		return err
	}
	if !req.Pipeline || p.second {
		return w.out.Decode(result)
	}
	done := make(chan error, 1)
	go func() { done <- w.out.Decode(result) }()
	select {
	case err := <-done:
		return err
	case c := <-p.chunks:
		p.next = c
		gap := c.end.Sub(p.firstEnd) - time.Duration(len(c.pcm)/desktopFrameBytes)*loopbackPeriod
		if gap > 300*time.Millisecond || req.KeepLanguage && c.end.Sub(p.probe) >= 5*time.Second {
			return <-done
		}
		p.sentAt = time.Now()
		follow := req.following(c)
		follow.Follow = true
		if len(req.Audio)+len(c.pcm) <= 4*32000 && len(p.chunks) == 0 {
			follow.Lead = req.Audio
		}
		if err := json.NewEncoder(w.stdin).Encode(follow); err != nil {
			// The caller releases this worker. Drain the first read before
			// touching its result or reusing the slot; the watchdog still runs.
			<-done
			return err
		}
		p.sentTo = w
		return <-done
	}
}

func (req captionInput) following(c desktopUtterance) captionInput {
	req.Audio = c.pcm
	req.Right = (len(c.pcm) + 31999) / 32000
	// Never apply the first request's *own* prefix to this phrase.
	req.Lead, req.Recent = nil, nil
	return req
}

// Per-session only. Forget the language and the short audio prefix across
// gaps, dropped audio and changes of model or source.
type desktopDialogue struct {
	hint        string
	count       int
	confirming  bool
	probe, last time.Time
	recent      []string
	lead        []byte
}

func (d *desktopDialogue) prepare(req *captionInput, chunk desktopUtterance, behind bool) {
	gap := chunk.end.Sub(d.last) - time.Duration(len(chunk.pcm)/desktopFrameBytes)*loopbackPeriod
	if gap > 3*time.Second || gap < -100*time.Millisecond {
		// A short interjection after a pause is easy to misidentify. Keep
		// only an established language as a hint for a fresh probe. Never
		// lock the recognizer or carry text/audio across the pause.
		if gap > 0 && gap < 8*time.Second && d.count >= 2 && !d.confirming && req.Language == "" {
			*d = desktopDialogue{hint: d.hint}
		} else {
			*d = desktopDialogue{}
		}
	}
	req.Hint = d.hint
	stable := req.Language == "" && d.count >= 2 && !d.confirming
	req.KeepLanguage = stable && chunk.end.Sub(d.probe) < 5*time.Second
	req.ConfirmSwitch = stable && !req.KeepLanguage
	if !req.KeepLanguage {
		d.probe = chunk.end
	}
	if d.hint == "ja" && req.Target == "zh" && req.Translate && req.Engine != "lite" {
		req.Recent = d.recent
		if !behind && gap < 300*time.Millisecond && req.Device == "cuda" &&
			len(chunk.pcm)+len(d.lead) <= 4*32000 {
			req.Lead = d.lead
		}
	}
}

func (d *desktopDialogue) heard(chunk desktopUtterance, lang, text string) {
	if text == "" || lang == "" {
		return
	}
	if lang != d.hint {
		d.hint, d.count, d.recent = lang, 0, nil
	}
	d.count++
	d.confirming = false
	d.last = chunk.end
	if lang == "ja" {
		if len(d.recent) == 2 {
			d.recent = d.recent[1:]
		}
		d.recent = append(d.recent, text)
		d.lead = chunk.pcm
	} else {
		d.lead = nil
	}
}
