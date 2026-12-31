package main

import (
	"bytes"
	"encoding/binary"
	"math"
	"testing"
)

func TestDesktopLoopbackPCM(t *testing.T) {
	for _, tc := range []struct {
		bits     int
		floating bool
		data     []byte
		want     int16
	}{
		{8, false, []byte{64}, -16384},
		{16, false, []byte{0, 0x40}, 16384},
		{24, false, []byte{0, 0, 0xc0}, -16384},
		{32, false, []byte{0, 0, 0, 0x40}, 16384},
		{32, true, binary.LittleEndian.AppendUint32(nil, math.Float32bits(2)), 32767},
		{64, true, binary.LittleEndian.AppendUint64(nil, math.Float64bits(-2)), -32768},
		{64, true, binary.LittleEndian.AppendUint64(nil, math.Float64bits(math.NaN())), 0},
	} {
		p, err := newLoopbackPCM(16000, 1, tc.bits, tc.floating)
		if err != nil {
			t.Fatal(err)
		}
		p.convert(tc.data, 1, false)
		if got := int16(binary.LittleEndian.Uint16(p.pending)); got != tc.want {
			t.Fatalf("%d-bit float=%v got %d want %d", tc.bits, tc.floating, got, tc.want)
		}
	}
	for _, invalid := range [][3]int{{0, 2, 16}, {48000, 0, 24}, {192000, 33, 32}, {48000, 2, 12}} {
		if _, err := newLoopbackPCM(invalid[0], invalid[1], invalid[2], false); err == nil {
			t.Fatal("invalid format accepted")
		}
	}
}

func TestDesktopLoopbackResampling(t *testing.T) {
	for _, rate := range []int{8000, 16000, 22050, 44100, 48000, 96000, 192000} {
		mix := make([]byte, 0, rate*8)
		for i := range rate {
			// A synthetic left-only tone also verifies stereo-to-mono gain.
			v := math.Sin(2 * math.Pi * 440 * float64(i) / float64(rate))
			mix = binary.LittleEndian.AppendUint32(mix, math.Float32bits(float32(v)))
			mix = binary.LittleEndian.AppendUint32(mix, 0)
		}
		p, err := newLoopbackPCM(rate, 2, 32, true)
		if err != nil {
			t.Fatal(err)
		}
		var blocks [][]byte
		for len(mix) > 0 {
			n := min(173, len(mix)/8)
			p.convert(mix[:8*n], n, false)
			mix = mix[8*n:]
			p.emit(true, func(b []byte) {
				if len(b) != 640 || cap(b) != 640 {
					t.Fatal("bad callback block")
				}
				blocks = append(blocks, b)
			})
		}
		if len(blocks) != 50 || len(p.pending) != 0 || p.phase != 0 {
			t.Fatalf("%d Hz: %d blocks plus %d bytes", rate, len(blocks), len(p.pending))
		}
		var sum float64
		crossings := 0
		var prev int16
		all := bytes.Join(blocks, nil)
		for i := 0; i < len(all); i += 2 {
			s := int16(binary.LittleEndian.Uint16(all[i:]))
			sum += float64(s) * float64(s)
			if prev <= 0 && s > 0 {
				crossings++
			}
			prev = s
		}
		if rms := math.Sqrt(sum / 16000); rms < 11300 || rms > 11800 || crossings < 439 || crossings > 441 {
			t.Fatalf("%d Hz: RMS %.2f, pitch %d", rate, rms, crossings)
		}
	}
}

func TestDesktopLoopbackSurround(t *testing.T) {
	p, _ := newLoopbackPCM(16000, 6, 16, false)
	p.speakers(0x3f)
	// Center dialogue at 50%, followed by a full-volume subwoofer pulse.
	p.convert([]byte{0, 0, 0, 0, 0, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 127, 0, 0, 0, 0}, 2, false)
	if s := int16(binary.LittleEndian.Uint16(p.pending)); s != 6554 || binary.LittleEndian.Uint16(p.pending[2:]) != 0 {
		t.Fatal("unexpected 5.1 dialogue downmix", s)
	}
}

func TestDesktopLoopbackSilence(t *testing.T) {
	p, _ := newLoopbackPCM(48000, 1, 16, false)
	blocks := 0
	output := func(b []byte) {
		if !bytes.Equal(b, make([]byte, 640)) {
			t.Fatal("non-silent output")
		}
		blocks++
	}
	p.convert(nil, 960, true)
	p.emit(true, output)
	p.emit(false, output)
	if blocks != 1 {
		t.Fatal("packet jitter produced duplicate silence")
	}
	for range 10 {
		p.emit(false, output)
	}
	if blocks != 11 {
		t.Fatal("idle endpoint did not send silence")
	}
	p.convert(nil, 960, false)
	p.emit(true, output)
	if blocks != 12 {
		t.Fatal("clock did not resume")
	}
}
