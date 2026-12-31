package main

import (
	"encoding/binary"
	"errors"
	"math"
	"math/bits"
	"time"
)

type desktopAudioDevice struct{ ID, Name string }

const (
	loopbackRate   = 16000
	loopbackPeriod = 20 * time.Millisecond
	loopbackBytes  = int(2 * loopbackRate * loopbackPeriod / time.Second)
)

var errLoopbackFormat = errors.New("不支持此播放设备的混音格式")

// The desktop mix may be 44.1/48/96 kHz or another rate. Filter before
// downsampling so treble cannot fold back into the speech band.
type loopbackFilter struct {
	b, a1, a2, z1, z2 float64
}

func (f *loopbackFilter) step(x float64) float64 {
	y := f.b*x + f.z1
	f.z1 = 2*f.b*x - f.a1*y + f.z2
	f.z2 = f.b*x - f.a2*y
	return y
}

type loopbackPCM struct {
	rate, channels, sampleBytes int
	float                       bool
	weights                     []float64
	filters                     [2]loopbackFilter
	phase                       int
	sum                         float64
	pending                     []byte
	emptyTicks                  int
}

func newLoopbackPCM(rate, channels, bits int, floating bool) (*loopbackPCM, error) {
	if channels < 1 || channels > 32 || rate < 8000 || rate > 384000 ||
		(floating && bits != 32 && bits != 64) || (!floating && bits != 8 && bits != 16 && bits != 24 && bits != 32) {
		return nil, errLoopbackFormat
	}
	p := &loopbackPCM{rate: rate, channels: channels, sampleBytes: bits / 8, float: floating}
	if rate > loopbackRate {
		// Fourth-order Butterworth, 7 kHz cutoff.
		k := math.Tan(math.Pi * 7000 / float64(rate))
		for i, q := range [2]float64{0.5411961, 1.306563} {
			d := 1 + k/q + k*k
			p.filters[i] = loopbackFilter{b: k * k / d, a1: 2 * (k*k - 1) / d, a2: (1 - k/q + k*k) / d}
		}
	}
	return p, nil
}

// WAVEFORMATEXTENSIBLE orders channels by speaker bit. Favor center dialogue
// in surround mixes and leave out the subwoofer. Unknown layouts use a mean.
func (p *loopbackPCM) speakers(mask uint32) {
	if p.channels <= 2 || bits.OnesCount32(mask) != p.channels {
		return
	}
	var total float64
	for mask != 0 {
		gain := 0.5
		switch mask & -mask {
		case 1, 2: // left/right
			gain = 1
		case 4: // center
			gain = 2
		case 8: // LFE
			gain = 0
		}
		p.weights = append(p.weights, gain)
		total += gain
		mask &= mask - 1
	}
	for i := range p.weights {
		p.weights[i] /= total
	}
}

func (p *loopbackPCM) sample(b []byte) float64 {
	if p.float {
		if p.sampleBytes == 4 {
			return float64(math.Float32frombits(binary.LittleEndian.Uint32(b)))
		}
		return math.Float64frombits(binary.LittleEndian.Uint64(b))
	}
	switch p.sampleBytes {
	case 1:
		return (float64(b[0]) - 128) / 128
	case 2:
		return float64(int16(binary.LittleEndian.Uint16(b))) / 32768
	case 3:
		n := int32(b[0])<<8 | int32(b[1])<<16 | int32(b[2])<<24
		return float64(n) / 2147483648
	default:
		return float64(int32(binary.LittleEndian.Uint32(b))) / 2147483648
	}
}

// No input memory escapes the WASAPI packet lifetime. Integer phase and
// partial sample weights carry across packets, including at 44.1 kHz.
func (p *loopbackPCM) convert(data []byte, frames int, discontinuity bool) {
	if len(p.pending) == 0 && cap(p.pending) < loopbackBytes {
		p.pending = make([]byte, 0, loopbackBytes)
	}
	if discontinuity || data == nil {
		p.sum = 0
		for i := range p.filters {
			p.filters[i].z1, p.filters[i].z2 = 0, 0
		}
	}
	for range frames {
		var x float64
		if data != nil {
			for i := range p.channels {
				v := p.sample(data)
				if p.weights != nil {
					v *= p.weights[i]
				}
				x += v
				data = data[p.sampleBytes:]
			}
			if p.weights == nil {
				x /= float64(p.channels)
			}
			if math.IsNaN(x) || math.IsInf(x, 0) {
				x = 0
			}
			if p.rate > loopbackRate {
				x = p.filters[1].step(p.filters[0].step(x))
			}
		}
		for left := loopbackRate; left > 0; {
			n := min(left, p.rate-p.phase)
			left -= n
			p.phase += n
			p.sum += x * float64(n)
			if p.phase == p.rate {
				v := math.Round(p.sum * 32768 / float64(p.rate))
				p.pending = binary.LittleEndian.AppendUint16(p.pending, uint16(int16(max(-32768, min(32767, v)))))
				p.sum, p.phase = 0, 0
			}
		}
	}
}

// Drivers can stop delivering packets when all applications are silent.
// Allow one poll for jitter, then provide clocked silence for endpointing.
func (p *loopbackPCM) emit(received bool, onPCM func([]byte)) {
	if received {
		p.emptyTicks = 0
	} else {
		p.emptyTicks++
		if p.emptyTicks >= 2 && len(p.pending) < loopbackBytes {
			p.pending = append(p.pending, make([]byte, loopbackBytes-len(p.pending))...)
		}
	}
	for len(p.pending) >= loopbackBytes {
		block := p.pending[:loopbackBytes:loopbackBytes]
		p.pending = p.pending[loopbackBytes:]
		onPCM(block)
	}
}
