package main

import "strings"

// ModelScope revisions differ from the Hugging Face revisions. Use only
// snapshots whose files match the embedded catalogue and keep verifying
// the original size and digest after every download.
var captionModelScope = map[string]string{
	"Systran/faster-whisper-base":                  "Systran/faster-whisper-base/resolve/f445defbb81556b9d64c07284683f4cdc2cc17f5",
	"Systran/faster-whisper-small":                 "Systran/faster-whisper-small/resolve/ace8b2ad9dee031c53b6371f6c3c918b5e4f1db9",
	"Systran/faster-whisper-medium":                "Systran/faster-whisper-medium/resolve/4425f9d17a866befa63d7400866fdb136304b04f",
	"mobiuslabsgmbh/faster-whisper-large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/2c8b6212cab564a21146bddc3aa503d2b1173d7b",
	"tencent/HY-MT1.5-7B-GGUF":                     "Tencent-HunYuan/HY-MT1.5-7B-GGUF/resolve/c0147b6110d5f21645fd3f4059c43b2517591337",
	"tencent/HY-MT1.5-1.8B-GGUF":                   "Tencent-HunYuan/HY-MT1.5-1.8B-GGUF/resolve/acac2122e32c8d7e6221fb135f918f6e6c87ce49",
}

// captionMirrorURLs accepts catalogue entries, never URLs supplied by the UI.
func captionMirrorURLs(f captionAsset) []string {
	if len(f.Hash) != 64 || f.Size < 1 || strings.ContainsAny(f.URL, "?#@%\\") || strings.Contains(f.URL, "/../") {
		return nil
	}

	if path, ok := strings.CutPrefix(f.URL, "https://www.python.org/ftp/python/"); ok && strings.HasSuffix(path, "-embed-amd64.zip") {
		return []string{"https://repo.huaweicloud.com/python/" + path}
	}
	if path, ok := strings.CutPrefix(f.URL, "https://files.pythonhosted.org/packages/"); ok && strings.HasSuffix(path, ".whl") {
		return []string{
			"https://repo.huaweicloud.com/repository/pypi/packages/" + path,
			"https://mirrors.tuna.tsinghua.edu.cn/pypi/web/packages/" + path,
		}
	}
	if path, ok := strings.CutPrefix(f.URL, "https://huggingface.co/"); ok {
		repo, rest, _ := strings.Cut(path, "/resolve/")
		revision, file, _ := strings.Cut(rest, "/")
		if len(revision) != 40 || file == "" {
			return nil
		}
		var sources []string
		// Tencent's ModelScope license uses different line endings.
		if snapshot := captionModelScope[repo]; snapshot != "" && file != "License.txt" {
			sources = append(sources, "https://modelscope.cn/models/"+snapshot+"/"+file)
		}
		return append(sources, "https://hf-mirror.com/"+path)
	}
	// Only route these public, hash-pinned wheels through a third-party relay.
	// The official asset API requires Accept: application/octet-stream.
	var assetID string
	switch f.URL {
	case "https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.36/llama_cpp_python-0.3.36-py3-none-win_amd64.whl":
		assetID = "602608402"
	case "https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.38-vulkan/llama_cpp_python-0.3.38-py3-none-win_amd64.whl":
		assetID = "782331487"
	default:
		return nil
	}
	return []string{
		"https://gh-proxy.org/" + f.URL,
		"https://api.github.com/repos/abetlen/llama-cpp-python/releases/assets/" + assetID,
	}
}
