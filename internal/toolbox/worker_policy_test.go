package toolbox

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWorkerRecommendations(t *testing.T) {
	for _, tool := range []string{"image", "exif", "thumbnail", "video"} {
		for _, cpus := range []int{0, 1, 4, 32, 256} {
			for _, memory := range []uint64{0, 256 << 20, 8 << 30, 128 << 30} {
				n := recommendWorkers(tool, cpus, memory)
				if n < 1 || n > WorkerLimit(tool) {
					t.Fatal(tool, cpus, memory, n)
				}
				if memory == 256<<20 && n != 1 {
					t.Fatal("low-memory recommendation must remain one", tool, n)
				}
			}
		}
	}
	if recommendWorkers("image", 32, 64<<30) <= 8 {
		t.Fatal("high-capacity host still limited to eight")
	}
	for _, tool := range []string{"image", "exif", "thumbnail", "video"} {
		c := DefaultConfig()
		program, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		c.Magick, c.Exiftool, c.FFmpeg, c.FFprobe, c.Font = program, program, program, program, program
		c.Font = filepath.Join(t.TempDir(), "font.ttf")
		if err := os.WriteFile(c.Font, []byte("synthetic font path validation"), 0600); err != nil {
			t.Fatal(err)
		}
		c.Root, c.Tool, c.Workers = t.TempDir(), tool, WorkerLimit(tool)
		got, err := Normalize(c)
		if err != nil || got.Workers != c.Workers {
			t.Fatal("explicit concurrency was changed", tool, got.Workers, err)
		}
		c.Workers++
		if _, err := Normalize(c); err == nil {
			t.Fatal("invalid concurrency accepted", tool)
		}
	}
}

func TestParallelWorkersBeyondEight(t *testing.T) {
	entered, release, finished := make(chan struct{}, 12), make(chan struct{}), make(chan Result, 1)
	go func() {
		finished <- parallelFileItems(context.Background(), make([]Item, 12), 12, func(Item) Result {
			entered <- struct{}{}
			<-release
			return Result{Success: 1}
		}, func(int, int) {})
	}()
	defer func() { close(release); <-finished }()
	for i := 0; i < 12; i++ {
		select {
		case <-entered:
		case <-time.After(2 * time.Second):
			t.Fatal("worker pool did not start all twelve files")
		}
	}
}

func TestParallelWorkerThreadEnvironment(t *testing.T) {
	ctx := context.WithValue(context.Background(), workerThreadsKey{}, 2)
	input := []string{"MAGICK_THREAD_LIMIT=32", "PATH=example"}
	got := workerThreadEnv(ctx, input)
	if strings.Join(got, ";") != "PATH=example;MAGICK_THREAD_LIMIT=2" || input[0] != "MAGICK_THREAD_LIMIT=32" {
		t.Fatal("thread budget or caller environment changed", got, input)
	}
	if workerThreadEnv(context.Background(), nil) != nil {
		t.Fatal("single-file execution must inherit its original environment")
	}
}
