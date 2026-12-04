package toolbox

import (
	"context"
	"os"
	"runtime"
	"strconv"
	"strings"
)

const MaxFileWorkers = 64

type WorkerAdvice struct {
	Max, Recommended int
}

func WorkerLimit(tool string) int {
	if tool == "video" {
		return 16
	}
	return MaxFileWorkers
}

func recommendWorkers(tool string, cpus int, available uint64) int {
	cpus = max(1, cpus)
	count, maximum, perFile := max(1, cpus/2), 16, uint64(512<<20)
	switch tool {
	case "video":
		count, maximum, perFile = max(1, cpus/8), 2, 2<<30
	case "thumbnail":
		maximum, perFile = 8, 768<<20
	case "exif":
		perFile = 256 << 20
	}
	if available > 0 {
		// Leave half of currently available memory for the UI and other work.
		count = min(count, max(1, int(available/2/perFile)))
	} else {
		maximum = min(maximum, 4)
	}
	return min(count, maximum, WorkerLimit(tool))
}

func WorkerSuggestions() map[string]WorkerAdvice {
	cpus, memory := runtime.GOMAXPROCS(0), availableWorkerMemory()
	out := make(map[string]WorkerAdvice)
	for _, tool := range []string{"image", "exif", "thumbnail", "video"} {
		out[tool] = WorkerAdvice{Max: WorkerLimit(tool), Recommended: recommendWorkers(tool, cpus, memory)}
	}
	return out
}

type workerThreadsKey struct{}

func workerThreadEnv(ctx context.Context, env []string) []string {
	threads, _ := ctx.Value(workerThreadsKey{}).(int)
	if threads < 1 {
		return env
	}
	if env == nil {
		env = os.Environ()
	}
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if !strings.EqualFold(strings.SplitN(entry, "=", 2)[0], "MAGICK_THREAD_LIMIT") {
			out = append(out, entry)
		}
	}
	return append(out, "MAGICK_THREAD_LIMIT="+strconv.Itoa(threads))
}
