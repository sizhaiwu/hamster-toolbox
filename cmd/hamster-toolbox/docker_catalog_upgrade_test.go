package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestDockerCatalogUpgradePreservesSourceAndAddsRecipes(t *testing.T) {
	old := dockerBundledCatalog
	old.Revision = "previous-online-directory"
	old.Apps = append([]dockerAppDefinition{}, old.Apps[:len(old.Apps)-6]...)
	old.Apps[0].Description = "reviewed online description"
	for _, source := range []string{"online", "builtin", "imported"} {
		t.Run(source, func(t *testing.T) {
			s := &server{dataDir: t.TempDir()}
			b, err := json.Marshal(dockerCatalogCache{Document: old, Source: source})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(s.dataDir, "docker-app-catalog.json"), b, 0600); err != nil {
				t.Fatal(err)
			}
			got := s.dockerManager().catalogSnapshot()
			if got.Source != source {
				t.Fatal("source changed", got.Source)
			}
			if source == "imported" {
				if len(got.Document.Apps) != len(old.Apps) || got.Document.Revision != old.Revision {
					t.Fatal("explicit custom catalogue modified")
				}
				return
			}
			if len(got.Document.Apps) != len(dockerBundledCatalog.Apps) {
				t.Fatal("new recipes missing after upgrade")
			}
			if source == "online" && got.Document.Apps[0].Description != old.Apps[0].Description {
				t.Fatal("online metadata overwritten")
			}
			again := dockerCatalogWithBundledAdditions(got.Document)
			if again.Revision != got.Document.Revision || len(again.Apps) != len(got.Document.Apps) {
				t.Fatal("repeated merge must be stable")
			}
			encoded, _ := json.Marshal(got.Document)
			if _, err := dockerParseCatalog(encoded); err != nil {
				t.Fatal("merged catalogue is invalid", err)
			}
		})
	}
}
