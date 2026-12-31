package main

import (
	"bytes"
	"encoding/json"
	"io"
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

// Simulate both halves of the worker protocol. Withhold the reply until all
// expected writes have arrived, so prefetch is deterministic without sleeps.
type desktopPipe struct {
	worker   *captionWorker
	requests *json.Decoder
	replies  *json.Encoder
}

func newDesktopPipe(t *testing.T) *desktopPipe {
	in, stdin := io.Pipe()
	stdout, out := io.Pipe()
	closePipes := func() {
		in.Close()
		stdin.Close()
		stdout.Close()
		out.Close()
	}
	timeout := time.AfterFunc(time.Second, closePipes) // virtual time under synctest
	t.Cleanup(func() {
		timeout.Stop()
		closePipes()
	})
	return &desktopPipe{&captionWorker{stdin: stdin, out: json.NewDecoder(stdout)}, json.NewDecoder(in), json.NewEncoder(out)}
}

func (p *desktopPipe) line(t *testing.T, req captionInput, reply captionResult, writes ...[]byte) {
	t.Helper()
	done := make(chan error, 1)
	var got captionResult
	go func() { done <- p.worker.exchange(req, &got) }()
	for i, audio := range writes {
		var sent captionInput
		if err := p.requests.Decode(&sent); err != nil {
			t.Fatalf("request %d: %v", i, err)
		}
		if !bytes.Equal(sent.Audio, audio) || sent.Device != req.Device || sent.Pipeline != (req.Device == "cuda" && req.pair != nil) {
			t.Fatalf("wrong audio or mode at request %d: %d bytes device=%q pipeline=%t", i, len(sent.Audio), sent.Device, sent.Pipeline)
		}
		if i == 1 {
			var lead []byte
			if len(req.pair.chunks) == 0 {
				lead = req.Audio
			}
			if !sent.Follow || sent.Right != 2 || !bytes.Equal(sent.Lead, lead) || len(sent.Recent) != 0 || !sent.KeepLanguage || sent.Hint != "ja" {
				t.Fatal("prefetch must recompute the audio length and avoid stale context")
			}
		}
	}
	synctest.Wait()
	if err := p.replies.Encode(reply); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil || got.Error != reply.Error || !slices.Equal(got.Lines, reply.Lines) {
		t.Fatalf("reply = %+v, %v, want %+v", got, err, reply)
	}
}

func TestDesktopPairExchange(t *testing.T) {
	for _, name := range []string{"same worker", "CPU retry", "short queue"} {
		retry := name == "CPU retry"
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				p := newDesktopPipe(t)
				q := make(chan desktopUtterance, 2)
				next := desktopUtterance{pcm: bytes.Repeat([]byte{2}, 32000+desktopFrameBytes), end: time.Now()}
				q <- next
				if name != "short queue" {
					q <- desktopUtterance{pcm: []byte{3}}
				}
				left := len(q) - 1
				pair := &desktopPair{chunks: q, firstEnd: next.end.Add(-1020 * time.Millisecond), probe: next.end.Add(-2 * time.Second)}
				req := captionInput{Live: true, Device: "cuda", Engine: "gpu", Audio: []byte{1}, Right: 1, Hint: "ja", KeepLanguage: true, Lead: []byte{9}, Recent: []string{"前"}, pair: pair}
				first := captionResult{Lines: []captionLine{{Text: "一"}}}
				second := captionResult{Lines: []captionLine{{Text: "二"}}}
				reply := first
				if retry {
					reply = captionResult{Error: "CUDA unavailable"}
				}
				p.line(t, req, reply, req.Audio, next.pcm)
				if pair.sentTo != p.worker || pair.sentAt.IsZero() || pair.next.end != next.end || len(q) != left {
					t.Fatal("expected exactly one prefetched utterance")
				}
				if retry {
					// Mirror inferContext's replacement of a failed worker.
					p = newDesktopPipe(t)
					req.Device, req.Engine = "cpu", "quality"
					p.line(t, req, first, req.Audio)
				}
				pair.second = true
				req = req.following(pair.next)
				if retry {
					p.line(t, req, second, next.pcm)
				} else {
					p.line(t, req, second) // already written before the first reply
				}
				if len(q) != left || (left == 1 && !bytes.Equal((<-q).pcm, []byte{3})) {
					t.Fatal("consumed the next pair's audio")
				}
			})
		})
	}
}

func TestDesktopPairDeferredPhrase(t *testing.T) {
	for _, tc := range []struct {
		name          string
		gap, probeAge time.Duration
	}{
		{"pause", 400 * time.Millisecond, 2 * time.Second},
		{"language probe", 0, 5 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				p := newDesktopPipe(t)
				q := make(chan desktopUtterance, 1)
				next := desktopUtterance{pcm: make([]byte, 32000), end: time.Now()}
				q <- next
				pair := &desktopPair{chunks: q, firstEnd: next.end.Add(-time.Second - tc.gap), probe: next.end.Add(-tc.probeAge)}
				req := captionInput{Device: "cuda", Audio: []byte{1}, Hint: "ja", KeepLanguage: true, pair: pair}
				p.line(t, req, captionResult{Lines: []captionLine{{Text: "一"}}}, req.Audio)
				if pair.sentTo != nil || !pair.sentAt.IsZero() || pair.next.end != next.end || !bytes.Equal(pair.next.pcm, next.pcm) {
					t.Fatal("expected the next utterance to be saved for serial recognition")
				}
				pair.second = true
				p.line(t, req.following(pair.next), captionResult{Lines: []captionLine{{Text: "二"}}}, next.pcm)
			})
		})
	}
}

func TestDesktopPairNoWaitOrSerialPrefetch(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := newDesktopPipe(t)
		q := make(chan desktopUtterance, 1)
		pair := &desktopPair{chunks: q}
		req := captionInput{Device: "cuda", Audio: []byte{1}, pair: pair}
		reply := captionResult{Lines: []captionLine{{Text: "一"}}}
		start := time.Now()
		p.line(t, req, reply, req.Audio)
		if time.Since(start) != 0 || pair.sentTo != nil || pair.next.pcm != nil {
			t.Fatal("held a completed reply waiting for more speech")
		}
		q <- desktopUtterance{pcm: []byte{2}}
		req.Device = "cpu"
		p.line(t, req, reply, req.Audio)
		if len(q) != 1 || pair.sentTo != nil || pair.next.pcm != nil {
			t.Fatal("serial worker consumed the next utterance")
		}
		req.Device, req.pair = "cuda", nil
		p.line(t, req, reply, req.Audio)
	})
}

func TestDesktopDialogueContext(t *testing.T) {
	var d desktopDialogue
	base := time.Unix(100, 0)
	chunk := func(n int) desktopUtterance {
		return desktopUtterance{pcm: bytes.Repeat([]byte{byte(n)}, 32000), end: base.Add(time.Duration(n) * time.Second)}
	}
	prepare := func(n int, behind bool) captionInput {
		req := captionInput{Translate: true, Target: "zh", Engine: "gpu", Device: "cuda"}
		d.prepare(&req, chunk(n), behind)
		return req
	}
	for i, text := range []string{"一", "二", "三", "四", "五", "六"} {
		req := prepare(i+1, false)
		if req.KeepLanguage != (i >= 2) {
			t.Fatalf("unexpected language lock for phrase %d", i+1)
		}
		d.heard(chunk(i+1), "ja", text)
	}
	d.heard(chunk(7), "en", "")
	req := prepare(7, false)
	if req.Hint != "ja" || req.KeepLanguage || !slices.Equal(req.Recent, []string{"五", "六"}) || !bytes.Equal(req.Lead, chunk(6).pcm) {
		t.Fatal("periodic language probe lost recent Japanese context or failed to unlock")
	}
	if slow := prepare(7, true); len(slow.Lead) != 0 || !slices.Equal(slow.Recent, req.Recent) {
		t.Fatal("backlogged speech should retain text but omit the audio prefix")
	}
	d.heard(chunk(7), "en", "seven")
	if switched := prepare(8, false); switched.Hint != "en" || switched.KeepLanguage || len(switched.Recent) != 0 || len(switched.Lead) != 0 {
		t.Fatal("retained Japanese context after language change")
	}
	d.heard(chunk(8), "ja", "八")
	if expired := prepare(13, false); expired.Hint != "" || expired.KeepLanguage || len(expired.Recent) != 0 || len(expired.Lead) != 0 {
		t.Fatal("dialogue context survived a long pause")
	}
}

func TestDesktopLanguageSwitchRequiresVoicedConfirmation(t *testing.T) {
	now := time.Unix(100, 0)
	d := desktopDialogue{hint: "ja", count: 3, last: now, probe: now.Add(-5 * time.Second)}
	c := desktopUtterance{pcm: make([]byte, 32000), end: now.Add(time.Second)}
	var probe captionInput
	d.prepare(&probe, c, false)
	if probe.KeepLanguage || !probe.ConfirmSwitch {
		t.Fatal("expected a probe after sustained single-language speech")
	}
	var o captionOptions
	update := func(string, string, string) {}
	d.publish(c, captionResult{Language: "ja", RecheckLanguage: true, Lines: []captionLine{{Text: "ああ"}}}, o, update)
	d.publish(c, captionResult{}, o, update)
	c.end = c.end.Add(time.Second)
	var verify captionInput
	d.prepare(&verify, c, false)
	if verify.KeepLanguage || verify.ConfirmSwitch {
		t.Fatal("weak evidence or silence should not suppress the next language check")
	}
	d.heard(c, "en", "Good morning")
	if d.hint != "en" || d.count != 1 || d.lead != nil || d.confirming {
		t.Fatal("language switch retained the previous lock")
	}
}

func TestDesktopSpeechPauseWithBackpressure(t *testing.T) {
	var b desktopSpeechBuffer
	queue := make(chan desktopUtterance, 2)
	// A short answer ending immediately before the next speaker's question.
	answer := bytes.Repeat([]byte{0, 12}, 32*desktopFrameBytes/2)
	pause := make([]byte, 6*desktopFrameBytes)
	b.write(answer, queue)
	b.write(pause, queue)
	if len(queue) != 1 {
		t.Fatal("idle recognizer should get a short answer at the first 120 ms pause")
	}
	b.write(answer, queue)
	b.write(pause, queue)
	if len(queue) != 1 {
		t.Fatal("busy recognizer should wait briefly before queueing another short phrase")
	}
	b.write(pause[:3*desktopFrameBytes], queue)
	if len(queue) != 2 || len((<-queue).pcm) != 38*desktopFrameBytes || len((<-queue).pcm) != 41*desktopFrameBytes {
		t.Fatal("pause extension was not bounded or changed already queued audio")
	}
}

func TestDesktopDialogueProbeAfterPause(t *testing.T) {
	last := time.Unix(100, 0)
	for _, tc := range []struct {
		gap   time.Duration
		count int
		hint  string
	}{
		{4 * time.Second, 2, "ja"},
		{4 * time.Second, 1, ""},
		{8 * time.Second, 3, ""},
	} {
		d := desktopDialogue{hint: "ja", count: tc.count, probe: last, last: last, recent: []string{"前"}, lead: []byte{1}}
		req := captionInput{Device: "cuda", Target: "zh", Translate: true, Engine: "gpu7"}
		d.prepare(&req, desktopUtterance{end: last.Add(tc.gap + time.Second), pcm: make([]byte, 32000)}, false)
		if req.Hint != tc.hint || req.KeepLanguage || req.ConfirmSwitch || len(req.Recent) != 0 || len(d.lead) != 0 {
			t.Fatalf("pause %v after %d phrases left stale context or suppressed detection", tc.gap, tc.count)
		}
		d.heard(desktopUtterance{end: last.Add(tc.gap + time.Second)}, "en", "yes")
		if d.hint != "en" || d.count != 1 {
			t.Fatal("a new speaker could not change the language")
		}
	}
}
