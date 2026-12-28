package toolbox

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/ledongthuc/pdf"
)

// The PDF reader runs separately with only the already-open input as stdin.
// Malformed documents and long-running parsers must not stall the explorer.
func init() {
	if len(os.Args) != 2 || os.Args[1] != "--internal-search-pdf" {
		return
	}
	st, e := os.Stdin.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Size() > 32<<20 {
		os.Exit(1)
	}
	doc, e := pdf.NewReader(os.Stdin, st.Size())
	if e != nil {
		os.Exit(1)
	}
	var out int
	for i := 1; i <= min(doc.NumPage(), 1000) && out < 8<<20; i++ {
		text, err := doc.Page(i).GetPlainText(nil)
		if err != nil {
			continue
		}
		n, _ := io.WriteString(os.Stdout, text+"\n")
		out += n
	}
	os.Exit(0)
}

type searchOutput struct{ buf bytes.Buffer }

func (w *searchOutput) Write(p []byte) (int, error) {
	if w.buf.Len()+len(p) > 8<<20 {
		return 0, io.ErrShortWrite
	}
	return w.buf.Write(p)
}
func runSearchReader(ctx context.Context, cmd *exec.Cmd) string {
	var data searchOutput
	cmd.Stdout = &data
	if cmd.Stdin == nil {
		cmd.Stderr = &data
	}
	hideWindow(cmd)
	_ = cmd.Run()
	if ctx.Err() != nil {
		return ""
	}
	return data.buf.String()
}
func BrowserSearchText(ctx context.Context, f *os.File, size int64) string {
	if size <= 0 || size > 32<<20 {
		return ""
	}
	ext := strings.ToLower(filepath.Ext(f.Name()))
	switch ext {
	case ".pdf":
		exe, e := os.Executable()
		if e != nil {
			return ""
		}
		ctx, stop := context.WithTimeout(ctx, 6*time.Second)
		defer stop()
		cmd := exec.CommandContext(ctx, exe, "--internal-search-pdf")
		cmd.Stdin = f
		cmd.Env = append(os.Environ(), "GOMEMLIMIT=128MiB")
		return runSearchReader(ctx, cmd)
	case ".docx", ".pptx", ".xlsx", ".odt":
		z, e := zip.NewReader(f, size)
		if e != nil {
			return ""
		}
		var text strings.Builder
		left := int64(16 << 20)
		for _, part := range z.File {
			if ctx.Err() != nil || left <= 0 {
				break
			}
			n := part.Name
			if n != "word/document.xml" && n != "xl/sharedStrings.xml" && n != "content.xml" && !strings.HasPrefix(n, "xl/worksheets/sheet") && !strings.HasPrefix(n, "ppt/slides/slide") {
				continue
			}
			if part.UncompressedSize64 > uint64(left) {
				break
			}
			r, err := part.Open()
			if err != nil {
				continue
			}
			reader := &io.LimitedReader{R: r, N: left}
			xmlReader := xml.NewDecoder(reader)
			for ctx.Err() == nil {
				token, err := xmlReader.Token()
				if err != nil {
					break
				}
				switch v := token.(type) {
				case xml.CharData:
					text.Write(v)
				case xml.EndElement:
					if v.Name.Local == "p" || v.Name.Local == "si" || v.Name.Local == "c" {
						text.WriteByte('\n')
					}
				}
			}
			left = reader.N
			r.Close()
		}
		return text.String()
	}
	p, _ := io.ReadAll(io.LimitReader(f, 8<<20))
	return string(p)
}
func BrowserArchiveEncrypted(ctx context.Context, f *os.File, size int64) bool {
	if strings.EqualFold(filepath.Ext(f.Name()), ".zip") {
		z, e := zip.NewReader(f, size)
		if e == nil {
			for _, part := range z.File {
				if part.Flags&1 != 0 {
					return true
				}
			}
			return false
		}
	}
	p := detectSevenZip()
	if p == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	// List headers only. With no input, password prompts receive EOF.
	cmd := exec.CommandContext(ctx, p, "l", "-slt", "-sccUTF-8", "-spd", "--", f.Name())
	text := "\n" + strings.ReplaceAll(runSearchReader(ctx, cmd), "\r", "")
	return strings.Contains(text, "\nEncrypted = +") || strings.Contains(text, "\nEnter password") || strings.Contains(text, "encrypted archive") || strings.Contains(text, "输入密码")
}
