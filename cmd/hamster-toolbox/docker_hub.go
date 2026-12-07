package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Public discovery never transmits a saved registry credential or follows redirects.
func (m *dockerManager) publicJSON(ctx context.Context, address string, limit int64) ([]byte, error) {
	b, err := m.publicDownload(ctx, address, limit)
	if err == nil && !json.Valid(b) {
		return nil, errors.New("公开目录响应不是有效 JSON")
	}
	return b, err
}
func (m *dockerManager) publicDownload(ctx context.Context, address string, limit int64) ([]byte, error) {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || ((u.Host != "hub.docker.com" || !strings.HasPrefix(u.Path, "/v2/")) && address != dockerCatalogURL && address != dockerPublicIconsURL && !dockerPublicTemplateURL(address)) {
		return nil, errors.New("不受支持的公开目录地址")
	}
	client := &http.Client{Timeout: 35 * time.Second}
	if m.publicClient != nil {
		*client = *m.publicClient
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return errors.New("公开目录不跟随跳转") }
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Hamster-Toolbox")
	response, err := client.Do(req)
	if err != nil {
		return nil, errors.New("无法连接公开目录，请检查工具箱所在电脑的网络或代理")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, fmt.Errorf("公开目录暂不可用（HTTP %d），已保留本地应用和配置", response.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, errors.New("公开目录返回内容过大")
	}
	return b, nil
}

type dockerPublicCacheEntry struct {
	Data []byte
	Time time.Time
}

func (m *dockerManager) hubJSON(ctx context.Context, address string) ([]byte, time.Time, error) {
	m.hubMu.Lock()
	if entry, ok := m.hubCache[address]; ok && time.Since(entry.Time) < 15*time.Minute {
		m.hubMu.Unlock()
		return entry.Data, entry.Time, nil
	}
	m.hubMu.Unlock()
	b, err := m.publicJSON(ctx, address, 2*1024*1024)
	if err != nil {
		return nil, time.Time{}, err
	}
	now := time.Now()
	m.hubMu.Lock()
	defer m.hubMu.Unlock()
	if m.hubCache == nil {
		m.hubCache = map[string]dockerPublicCacheEntry{}
	}
	m.hubCache[address] = dockerPublicCacheEntry{Data: b, Time: now}
	for {
		var oldest string
		var stamp time.Time
		size := 0
		for key, entry := range m.hubCache {
			size += len(entry.Data)
			if oldest == "" || entry.Time.Before(stamp) {
				oldest = key
				stamp = entry.Time
			}
		}
		if size <= 8*1024*1024 && len(m.hubCache) <= 64 {
			break
		}
		delete(m.hubCache, oldest)
	}
	return b, now, nil
}

type dockerHubRepository struct {
	Name            string    `json:"name"`
	Namespace       string    `json:"namespace"`
	Description     string    `json:"description"`
	FullDescription string    `json:"full_description"`
	PullCount       int64     `json:"pull_count"`
	StarCount       int64     `json:"star_count"`
	LastUpdated     time.Time `json:"last_updated"`
	Official        bool      `json:"is_official"`
	URL             string    `json:"url"`
}

func dockerHubRepoName(name string) (string, error) {
	name = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(name, "docker.io/"), "index.docker.io/"))
	if i := strings.Index(name, "@"); i >= 0 {
		name = name[:i]
	}
	if i := strings.LastIndex(name, ":"); i > strings.LastIndex(name, "/") {
		name = name[:i]
	}
	if !strings.Contains(name, "/") {
		name = "library/" + name
	}
	if !dockerRepositoryRE.MatchString(name) || len(name) > 255 || len(strings.Split(name, "/")) != 2 {
		return "", errors.New("请填写 Docker Hub 镜像路径，例如 nginx 或 jellyfin/jellyfin")
	}
	return name, nil
}
func dockerHubNormalize(repo *dockerHubRepository) {
	if repo.Namespace == "library" {
		repo.Official = true
		repo.URL = "https://hub.docker.com/_/" + repo.Name
	} else {
		repo.URL = "https://hub.docker.com/r/" + repo.Namespace + "/" + repo.Name
	}
}
func (m *dockerManager) hubAPI(w http.ResponseWriter, r *http.Request, q dockerRequest) {
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	if q.Action == "hub-details" {
		name, err := dockerHubRepoName(q.Name)
		if err != nil {
			fail(w, err)
			return
		}
		b, fetched, err := m.hubJSON(ctx, "https://hub.docker.com/v2/namespaces/"+strings.Replace(name, "/", "/repositories/", 1))
		if err != nil {
			fail(w, err)
			return
		}
		var repo dockerHubRepository
		if json.Unmarshal(b, &repo) != nil || repo.Name == "" {
			fail(w, errors.New("镜像说明无法解析"))
			return
		}
		dockerHubNormalize(&repo)
		truncated := len(repo.FullDescription) > 256*1024
		if truncated {
			repo.FullDescription = repo.FullDescription[:256*1024]
		}
		var html bytes.Buffer
		if err = privateMarkdown.Convert([]byte(repo.FullDescription), &html); err != nil {
			fail(w, err)
			return
		}
		send(w, map[string]any{"Repository": repo, "HTML": html.String(), "Fetched": fetched, "Truncated": truncated})
		return
	}
	page := q.Page
	if page < 1 {
		page = 1
	}
	if page > 100 {
		fail(w, errors.New("页码超出范围，请缩小搜索范围"))
		return
	}
	if q.Action == "hub-search" && strings.TrimSpace(q.Name) != "" {
		if len(q.Name) > 128 || strings.ContainsAny(q.Name, "\x00\r\n") {
			fail(w, errors.New("镜像关键词无效"))
			return
		}
		address := "https://hub.docker.com/v2/search/repositories/?query=" + url.QueryEscape(strings.TrimSpace(q.Name)) + "&page_size=24&page=" + strconv.Itoa(page)
		b, fetched, err := m.hubJSON(ctx, address)
		if err != nil {
			fail(w, err)
			return
		}
		var list struct {
			Count   int
			Next    string
			Results []struct {
				RepoName    string `json:"repo_name"`
				Description string `json:"short_description"`
				PullCount   int64  `json:"pull_count"`
				StarCount   int64  `json:"star_count"`
				Official    bool   `json:"is_official"`
			}
		}
		if json.Unmarshal(b, &list) != nil {
			fail(w, errors.New("镜像搜索结果无法解析"))
			return
		}
		items := []dockerHubRepository{}
		for _, item := range list.Results {
			name, err := dockerHubRepoName(item.RepoName)
			if err != nil {
				continue
			}
			ns, repo, _ := strings.Cut(name, "/")
			value := dockerHubRepository{Name: repo, Namespace: ns, Description: item.Description, PullCount: item.PullCount, StarCount: item.StarCount, Official: item.Official}
			dockerHubNormalize(&value)
			items = append(items, value)
		}
		send(w, map[string]any{"Items": items, "Count": list.Count, "More": list.Next != "", "Page": page, "Fetched": fetched, "Source": "Docker Hub 搜索"})
		return
	}
	// Fetch bounded official repository pages and sort ourselves. Some Hub API
	// deployments reverse or ignore `ordering`; never label that as our ranking.
	items := []dockerHubRepository{}
	fetched := time.Time{}
	for n := 1; n <= 5; n++ {
		b, stamp, err := m.hubJSON(ctx, "https://hub.docker.com/v2/namespaces/library/repositories?page_size=100&page="+strconv.Itoa(n))
		if err != nil {
			fail(w, err)
			return
		}
		if fetched.IsZero() || stamp.Before(fetched) {
			fetched = stamp
		}
		var list struct {
			Next    string
			Results []dockerHubRepository
		}
		if json.Unmarshal(b, &list) != nil {
			fail(w, errors.New("热门镜像列表无法解析"))
			return
		}
		for _, repo := range list.Results {
			dockerHubNormalize(&repo)
			items = append(items, repo)
		}
		if list.Next == "" {
			break
		}
	}
	if q.Kind == "recent" {
		sort.SliceStable(items, func(i, j int) bool { return items[i].LastUpdated.After(items[j].LastUpdated) })
	} else {
		sort.SliceStable(items, func(i, j int) bool { return items[i].PullCount > items[j].PullCount })
	}
	if query := strings.ToLower(strings.TrimSpace(q.Name)); query != "" {
		out := []dockerHubRepository{}
		for _, item := range items {
			if strings.Contains(strings.ToLower(item.Name+" "+item.Description), query) {
				out = append(out, item)
			}
		}
		items = out
	}
	count := len(items)
	start := min((page-1)*24, count)
	end := min(start+24, count)
	send(w, map[string]any{"Items": items[start:end], "Count": count, "More": end < count, "Page": page, "Fetched": fetched, "Source": "Docker Hub 官方镜像；热度按累计拉取次数，最近更新按仓库更新时间"})
}
