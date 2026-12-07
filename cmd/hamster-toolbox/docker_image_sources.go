package main

import (
	"errors"
	"net/http"
	"strings"
)

type dockerPublicImageSource struct {
	ID, Name, Server, Prefix, Documentation string
	PublicMirror                            bool
	CanListTags                             bool
}

func dockerPublicImageSources() []dockerPublicImageSource {
	return []dockerPublicImageSource{
		{ID: "public-mirror-1ms", Name: "毫秒 国内公共源", Server: "docker.1ms.run", Documentation: "https://1ms.run/guide/temp", PublicMirror: true, CanListTags: true},
		{ID: "public-mirror-daocloud", Name: "DaoCloud 国内公共源（直接拉取）", Server: "m.daocloud.io", Prefix: "docker.io/", Documentation: "https://github.com/DaoCloud/public-image-mirror", PublicMirror: true},
	}
}
func dockerPublicImageSourceByID(id string) (dockerPublicImageSource, bool) {
	for _, source := range dockerPublicImageSources() {
		if source.ID == id {
			return source, true
		}
	}
	return dockerPublicImageSource{}, false
}
func dockerPublicSourceRepository(source dockerPublicImageSource, repo string) (string, error) {
	repo = strings.TrimSpace(repo)
	repo = strings.TrimPrefix(repo, source.Server+"/")
	if source.Prefix != "" {
		repo = strings.TrimPrefix(repo, source.Prefix)
	}
	if dockerImageHost(repo) != "docker.io" {
		return "", errors.New("此公共源用于 Docker Hub 公开镜像，请填写 nginx 或 namespace/image")
	}
	canonical, err := dockerHubRepoName(repo)
	if err != nil {
		return "", err
	}
	return source.Prefix + canonical, nil
}
func (m *dockerManager) imageSourcesAPI(w http.ResponseWriter, r *http.Request, q dockerRequest) {
	if q.Action == "image-sources" {
		send(w, dockerPublicImageSources())
		return
	}
	query := strings.ToLower(strings.TrimSpace(q.Name))
	if len(query) > 128 || strings.ContainsAny(query, "\x00\r\n") {
		fail(w, errors.New("镜像关键词无效"))
		return
	}
	seen := map[string]bool{}
	items := []dockerHubRepository{}
	for _, definition := range m.catalogSnapshot().Document.Apps {
		if definition.Guided || definition.Image == "" || (definition.Recipe != nil && definition.Recipe.ImageParameter != "") || dockerImageHost(definition.Image) != "docker.io" {
			continue
		}
		name, err := dockerHubRepoName(definition.Image)
		if err != nil || seen[name] {
			continue
		}
		text := strings.ToLower(definition.Name + " " + definition.Image + " " + definition.Description + " " + strings.Join(definition.Aliases, " "))
		if query != "" && !strings.Contains(text, query) {
			continue
		}
		seen[name] = true
		ns, repo, _ := strings.Cut(name, "/")
		items = append(items, dockerHubRepository{Name: repo, Namespace: ns, Description: definition.Description})
	}
	send(w, map[string]any{"Items": items, "Source": "本地常用镜像索引", "Count": len(items), "More": false})
}
