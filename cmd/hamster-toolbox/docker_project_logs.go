package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Reading project logs creates no background job and never invokes Compose.
func (m *dockerManager) projectLogs(w http.ResponseWriter, r *http.Request, owner string, q dockerRequest) {
	p, err := m.project(q.ID)
	if err != nil || p.HostID != q.HostID {
		fail(w, errors.New("项目不存在或不属于当前主机"))
		return
	}
	e, err := m.engine(owner, q.HostID)
	if err != nil {
		fail(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	filters, _ := json.Marshal(map[string][]string{"label": {"com.docker.compose.project=" + p.Name}})
	var rows []struct {
		ID     string
		Names  []string
		Labels map[string]string
	}
	if err = e.json(ctx, "GET", "/containers/json?all=1&filters="+url.QueryEscape(string(filters)), nil, &rows, true); err != nil {
		fail(w, err)
		return
	}
	var text strings.Builder
	tail := q.Tail
	if tail <= 0 || tail > 2000 {
		tail = 300
	}
	count := 0
	for _, c := range rows {
		if c.Labels["com.docker.compose.project"] != p.Name {
			continue
		}
		if count >= 20 || text.Len() >= 2<<20 {
			text.WriteString("\n日志内容已截断，请从容器详情分别查看。\n")
			break
		}
		if err = dockerResourceID(c.ID); err != nil {
			continue
		}
		count++
		name := c.ID[:12]
		if len(c.Names) > 0 {
			name = strings.TrimPrefix(c.Names[0], "/")
		}
		text.WriteString("===== " + name + " =====\n")
		var config struct{ Config struct{ Tty bool } }
		if err = e.json(ctx, "GET", "/containers/"+c.ID+"/json", nil, &config, true); err != nil {
			text.WriteString("读取容器失败：" + err.Error() + "\n")
			continue
		}
		res, err := e.request(ctx, "GET", "/containers/"+c.ID+"/logs?stdout=1&stderr=1&timestamps=1&tail="+strconv.Itoa(tail), nil, true)
		if err != nil {
			text.WriteString("读取日志失败：" + err.Error() + "\n")
			continue
		}
		b, readErr := dockerLogBytes(io.LimitReader(res.Body, 2<<20), config.Config.Tty, 2<<20-text.Len())
		res.Body.Close()
		text.Write(b)
		text.WriteByte('\n')
		if readErr != nil {
			text.WriteString("日志读取未完成：" + readErr.Error() + "\n")
		}
	}
	if count == 0 {
		text.WriteString("暂无应用容器；请先部署应用后查看日志。")
	}
	send(w, map[string]string{"Text": text.String()})
}
