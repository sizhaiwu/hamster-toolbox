//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"

	"golang.org/x/sys/windows"
)

type browserAttributeResult struct {
	ReadOnly, Hidden bool
	Error            string `json:",omitempty"`
}

func (b *fileBrowser) itemAttributes(item explorerShellTarget, attribute string, value bool) (uint32, error) {
	if !filepath.IsAbs(item.Path) || filepath.Dir(item.Path) == item.Path || networkSizePath(item.Path) {
		return 0, errors.New("请选择同一目录下的本机项目")
	}
	if attribute != "" {
		b.operations.LockEdit()
		defer b.operations.UnlockEdit()
		if b.operations.Conflicts(item.Path) {
			return 0, errors.New("此项目正用于传输，请等待传输完成后重试")
		}
	}
	ref, err := b.propertyReference(item.Version)
	if err != nil || ref == nil {
		return 0, historyChanged
	}
	return ref.BrowserAttributes(item.Path, attribute, value)
}

// Each result corresponds to one selected path. A failed item must not
// prevent the remaining selections from being processed.
func (b *fileBrowser) attributesAPI(w http.ResponseWriter, r *http.Request, local bool) {
	if !explorerLocationsAllowed(r, local) {
		http.NotFound(w, r)
		return
	}
	var req struct {
		Items     []explorerShellTarget
		Attribute string
		Value     *bool
	}
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF || len(req.Items) == 0 || len(req.Items) > 256 ||
		(req.Attribute == "") != (req.Value == nil) || req.Attribute != "" && req.Attribute != "Hidden" && req.Attribute != "ReadOnly" {
		fail(w, errors.New("操作参数无效"))
		return
	}
	results := make([]browserAttributeResult, len(req.Items))
	if req.Value != nil {
		defer b.invalidateDirectoryListings()
	}
	for i, item := range req.Items {
		if r.Context().Err() != nil {
			return
		}
		attrs, err := b.itemAttributes(item, req.Attribute, req.Value != nil && *req.Value)
		if err != nil {
			results[i].Error = err.Error()
			continue
		}
		results[i].ReadOnly = attrs&windows.FILE_ATTRIBUTE_READONLY != 0
		results[i].Hidden = attrs&windows.FILE_ATTRIBUTE_HIDDEN != 0
	}
	send(w, results)
}
