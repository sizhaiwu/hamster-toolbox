package main

import (
	"context"
	"sort"
	"strings"
	"time"
)

// Enrich a whole list with one container-summary query, never one inspection
// or resource-monitor request per item. A failed relation query stays explicit.
func (e *dockerEngine) resourceViews(ctx context.Context, kind string) (any, error) {
	var rows []map[string]any
	var volumes struct{ Volumes []map[string]any }
	if kind == "volumes" {
		if err := e.json(ctx, "GET", "/volumes", nil, &volumes, true); err != nil {
			return nil, err
		}
		rows = volumes.Volumes
	} else if err := e.json(ctx, "GET", "/"+kind+"/json", nil, &rows, true); err != nil {
		return nil, err
	}
	var containers []struct {
		ID, ImageID, Image string
		Names              []string
		Mounts             []struct{ Name, Type string }
		NetworkSettings    struct{ Networks map[string]any }
	}
	relationContext, cancel := context.WithTimeout(ctx, 5*time.Second)
	err := e.json(relationContext, "GET", "/containers/json?all=1", nil, &containers, true)
	cancel()
	for _, row := range rows {
		used := []string{}
		if err == nil {
			for _, c := range containers {
				match := false
				switch kind {
				case "images":
					match = c.ImageID != "" && c.ImageID == row["Id"]
					if !match {
						if tags, ok := row["RepoTags"].([]any); ok {
							for _, tag := range tags {
								match = match || tag == c.Image
							}
						}
					}
				case "volumes":
					for _, mount := range c.Mounts {
						match = match || (mount.Type == "volume" && mount.Name == row["Name"])
					}
				}
				if match {
					name := c.ID
					if len(c.Names) > 0 {
						name = strings.TrimPrefix(c.Names[0], "/")
					}
					used = append(used, name)
				}
			}
		}
		sort.Strings(used)
		row["UsedBy"], row["RelationsKnown"] = used, err == nil
	}
	if kind == "volumes" {
		return map[string]any{"Volumes": rows}, nil
	}
	return rows, nil
}
