package toolbox

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type Result struct{ Success, Failed, Skipped int }

var errNotSmaller = errors.New("压缩结果未变小")
var errImageSkipped = errors.New("图片已跳过")

func Execute(ctx context.Context, p *Plan, log func(string), progress func(int, int)) Result {
	if checkPlanSafety(p) == nil && len(p.Items) > 0 {
		token := ""
		release, e := acquireResourceClaim(context.WithValue(ctx, resourceTokenKey{}, &token), claimForConfig(p.Config), log)
		if e != nil {
			log(e.Error())
			return Result{Failed: max(1, len(p.Items))}
		}
		defer release()
		ctx = context.WithValue(ctx, resourceParentKey{}, token)
	}
	return executeFiles(ctx, p, log, progress, true, nil)
}
func executeFiles(ctx context.Context, p *Plan, log func(string), progress func(int, int), allowParallel bool, video *videoSession) Result {
	if e := checkPlanSafety(p); e != nil {
		log("安全检查未通过：" + e.Error())
		return Result{Failed: max(1, len(p.Items))}
	}
	for _, it := range p.Items {
		if it.Conflict == "" {
			if e := checkItemSafety(p, it); e != nil {
				log("安全检查未通过：" + e.Error())
				return Result{Failed: max(1, len(p.Items))}
			}
		}
	}
	if p.Config.Tool == "format" && !p.Config.FormatCleanOther && p.formatStats != nil {
		if e := validateFormatSnapshot(ctx, p); e != nil {
			if ctx.Err() != nil {
				log("任务已取消")
				return Result{}
			}
			log("未执行目录改名：" + e.Error() + "，请重新扫描预览")
			return Result{Failed: max(1, len(p.Items))}
		}
	}
	if p.Config.Tool == "extract" {
		return executeExtract(ctx, p, log, progress)
	}
	if p.Config.Tool == "archive" {
		return executeArchive(ctx, p, log, progress)
	}
	if p.Config.Tool == "format" && p.Config.FormatCleanOther {
		return executeFormat(ctx, p, log, progress)
	}
	if allowParallel && p.Config.Workers > 1 && (p.Config.Tool == "image" || p.Config.Tool == "exif" || p.Config.Tool == "thumbnail" || p.Config.Tool == "video") {
		return executeParallelFiles(ctx, p, log, progress)
	}
	r := Result{}
	if video == nil {
		video = newVideoSession(p.Config, log)
	}
	total := len(p.Items)
	if p.Config.Tool == "pdf" {
		if e := makePDF(ctx, p, log, progress); e != nil {
			if ctx.Err() != nil {
				log("PDF 生成已取消")
				return r
			}
			log("失败：" + e.Error())
			r.Failed = total
		} else {
			r.Success = total
			log("PDF 已生成：" + p.Config.Output)
		}
		return r
	}
	for i := range p.Items {
		index := i
		if len(p.renumberOrder) != 0 {
			index = p.renumberOrder[i]
		}
		it := p.Items[index]
		if ctx.Err() != nil {
			log("任务已取消")
			break
		}
		if it.Conflict != "" {
			r.Skipped++
			observeFile(ctx, it, "skipped", it.Conflict)
			log("跳过：" + it.Source + " · " + it.Conflict)
			progress(i+1, total)
			continue
		}
		s, e := os.Stat(it.Source)
		if e == nil {
			e = checkItemSafety(p, it)
		}
		if e == nil && !s.IsDir() && (s.Size() != it.Size || !s.ModTime().Equal(it.Modified)) {
			e = errors.New("文件已变化，请重新预览")
		}
		if e == nil {
			if _, te := os.Lstat(it.Target); te == nil {
				e = errors.New("目标已存在")
			} else if !os.IsNotExist(te) {
				e = te
			}
		}
		if e == nil {
			if p.Config.Tool == "rename" || p.Config.Tool == "format" || p.Config.Tool == "describe" || p.Config.Tool == "number" {
				e = browserMoveNoReplace(it.Source, it.Target)
			} else {
				if p.Config.Tool == "thumbnail" {
					log("正在生成缩略图：" + it.Source)
				}
				e = convertWithVideo(ctx, p.Config, it, video)
			}
		}
		if e != nil {
			if ctx.Err() != nil {
				log("当前处理已取消：" + it.Source)
				observeFile(ctx, it, "pending", "处理中断，原文件保留")
				break
			}
			if errors.Is(e, errNotSmaller) || errors.Is(e, errImageSkipped) {
				r.Skipped++
				observeFile(ctx, it, "skipped", e.Error())
				log("跳过：" + it.Source + " · " + e.Error())
			} else {
				r.Failed++
				observeFile(ctx, it, "failed", e.Error())
				log("失败：" + it.Source + " · " + e.Error())
			}
		} else {
			r.Success++
			observeFile(ctx, it, "success", "")
			message := "完成：" + it.Target
			if (p.Config.Tool == "image" || p.Config.Tool == "video") && it.Size > 0 {
				if out, e := os.Stat(it.Target); e == nil {
					message += fmt.Sprintf("（%s → %s，减少 %.1f%%）", Human(it.Size), Human(out.Size()), 100*(1-float64(out.Size())/float64(it.Size)))
				}
			}
			log(message)
		}
		progress(i+1, total)
		// Subsequent renumbering steps may need the number just vacated.
		// A failed move must not leave another folder with that number.
		if e != nil && len(p.renumberOrder) != 0 {
			for _, rest := range p.renumberOrder[i+1:] {
				r.Skipped++
				observeFile(ctx, p.Items[rest], "skipped", "前序改名失败，请重新预览")
			}
			if i+1 < total {
				log("前序改名失败，请重新预览")
				progress(total, total)
			}
			break
		}
	}
	return r
}

// Reserve output with O_EXCL and publish only after successful conversion.
func publish(tmp, target string) error {
	return publishContext(context.Background(), tmp, target)
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if e := r.ctx.Err(); e != nil {
		return 0, e
	}
	n, err := r.reader.Read(p)
	if n > 0 {
		if notify, ok := r.ctx.Value(copyProgressKey{}).(func(int64)); ok && notify != nil {
			notify(int64(n))
		}
	}
	return n, err
}

func publishContext(ctx context.Context, tmp, target string) error {
	if e := ctx.Err(); e != nil {
		return e
	}
	in, e := os.Open(tmp)
	if e != nil {
		return e
	}
	defer in.Close()
	return publishReader(ctx, in, target)
}

func publishReader(ctx context.Context, in io.Reader, target string) error {
	if _, e := safePath(target); e != nil {
		return e
	}
	if e := ctx.Err(); e != nil {
		return e
	}
	out, e := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if e != nil {
		return e
	}
	_, e = io.Copy(out, contextReader{ctx, in})
	if e == nil {
		e = ctx.Err()
	}
	ce := out.Close()
	if e == nil {
		e = ce
	}
	if e != nil {
		os.Remove(target)
	}
	return e
}
func convert(ctx context.Context, c Config, it Item) error {
	return convertWithVideo(ctx, c, it, newVideoSession(c, func(string) {}))
}

func convertWithVideo(ctx context.Context, c Config, it Item, video *videoSession) error {
	if e := os.MkdirAll(filepath.Dir(it.Target), 0755); e != nil {
		return e
	}
	dir, e := os.MkdirTemp(filepath.Dir(it.Target), ".toolbox-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(dir)
	tmp := filepath.Join(dir, "result"+filepath.Ext(it.Target))
	switch c.Tool {
	case "thumbnail":
		e = makeThumbnailWithLog(ctx, c, it, tmp, video.log)
	case "image":
		e = compressImage(ctx, c, it.Source, tmp)
	case "exif":
		e = cleanMetadata(ctx, c, it.Source, tmp)
	case "video":
		e = video.compress(ctx, it.Source, tmp)
	}
	if e != nil {
		return e
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	s, e := os.Stat(tmp)
	if e != nil {
		return e
	}
	if s.Size() == 0 {
		return errors.New("输出为空")
	}
	if (c.Tool == "image" || c.Tool == "video") && s.Size() >= it.Size {
		return fmt.Errorf("%w（%s → %s），保留原文件", errNotSmaller, Human(it.Size), Human(s.Size()))
	}
	if c.Tool == "video" {
		if _, e = probe(ctx, c.FFprobe, tmp); e != nil {
			return e
		}
	}
	return publishContext(ctx, tmp, it.Target)
}

// OnlyMetadataShortcuts reports a no-op scan, not a blocked operation.
// Any real conflict or actionable file must go through normal validation.
func OnlyMetadataShortcuts(p *Plan) bool {
	if p == nil || p.Config.Tool != "exif" || len(p.Items) == 0 {
		return false
	}
	for _, it := range p.Items {
		if it.Conflict != metadataShortcutReason || it.Target != "" {
			return false
		}
	}
	return true
}

func CheckReady(p *Plan) error {
	if p == nil {
		return errors.New("请先预览")
	}
	if len(p.Items) == 0 {
		return errors.New("没有可执行项目")
	}
	if p.Config.Tool == "pdf" {
		for _, it := range p.Items {
			if it.Conflict != "" {
				return errors.New(it.Conflict)
			}
		}
	}
	for _, it := range p.Items {
		if it.Conflict == "" {
			return nil
		}
	}
	return errors.New("所有项目均有冲突，请调整设置后重新预览")
}
func CleanText(s string) string {
	s = strings.ReplaceAll(s, "\r", " ")
	return strings.ReplaceAll(s, "\n", " ")
}
