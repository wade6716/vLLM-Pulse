package config

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLoadFileAndExpandEnvHeaders(t *testing.T) {
	t.Setenv("VLLM_TEST_TOKEN", "secret-token-123")

	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.yaml")
	content := `
server:
  host: 127.0.0.1
  port: 9090
scrape:
  interval: 2s
  timeout: 3s
storage:
  dir: /tmp/vllm-data
  retention: 3d
  cleanup_interval: 30m
  flush_interval: 15s
  max_disk_mb: 256
nodes:
  - name: "A100-Node-1"
    url: "http://10.0.0.1:11435/metrics"
    headers:
      Authorization: "Bearer ${VLLM_TEST_TOKEN}"
  - url: "https://vllm.internal:8000"
`
	if err := os.WriteFile(cfgPath, []byte(content), 0o600); err != nil {
		t.Fatalf("write temp config: %v", err)
	}

	cfg, err := LoadFile(cfgPath)
	if err != nil {
		t.Fatalf("LoadFile failed: %v", err)
	}
	if err := cfg.NormalizeAndValidate(); err != nil {
		t.Fatalf("NormalizeAndValidate failed: %v", err)
	}

	if cfg.Server.Host != "127.0.0.1" || cfg.Server.Port != 9090 {
		t.Fatalf("unexpected server config: %+v", cfg.Server)
	}
	if cfg.Scrape.Interval != 2*time.Second || cfg.Scrape.Timeout != 3*time.Second {
		t.Fatalf("unexpected scrape config: %+v", cfg.Scrape)
	}
	if cfg.Storage.Dir != "/tmp/vllm-data" || cfg.Storage.Retention != 72*time.Hour || cfg.Storage.MaxDiskMB != 256 {
		t.Fatalf("unexpected storage config: %+v", cfg.Storage)
	}
	if cfg.Storage.CleanupInterval != 30*time.Minute || cfg.Storage.FlushInterval != 15*time.Second {
		t.Fatalf("unexpected storage intervals: %+v", cfg.Storage)
	}
	if len(cfg.Nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(cfg.Nodes))
	}
	if cfg.Nodes[0].ID != "a100-node-1" {
		t.Fatalf("unexpected node 0 ID: %q", cfg.Nodes[0].ID)
	}
	if got := cfg.Nodes[0].Headers["Authorization"]; got != "Bearer secret-token-123" {
		t.Fatalf("expected expanded header, got %q", got)
	}
	if cfg.Nodes[1].URL != "https://vllm.internal:8000/metrics" {
		t.Fatalf("expected /metrics path default, got %q", cfg.Nodes[1].URL)
	}
}

func TestNormalizeDeduplicatesIDsAndClampsRetention(t *testing.T) {
	emptyCfg := DefaultConfig()
	if err := emptyCfg.NormalizeAndValidate(); err == nil {
		t.Fatal("expected error when no nodes and mock=false")
	}

	mockCfg := DefaultConfig()
	mockCfg.Mock = true
	if err := mockCfg.NormalizeAndValidate(); err != nil {
		t.Fatalf("mock config should validate: %v", err)
	}
	if mockCfg.Storage.Retention != 24*time.Hour {
		t.Fatalf("expected default retention 24h (1d), got %s", mockCfg.Storage.Retention)
	}

	// Clamp > 7d down to 7d
	mockCfg.Storage.Retention = 14 * 24 * time.Hour
	if err := mockCfg.NormalizeAndValidate(); err != nil {
		t.Fatalf("validate failed: %v", err)
	}
	if mockCfg.Storage.Retention != 7*24*time.Hour {
		t.Fatalf("expected clamped retention 7d (168h), got %s", mockCfg.Storage.Retention)
	}

	// Clamp < 1h up to 1h
	mockCfg.Storage.Retention = 10 * time.Minute
	if err := mockCfg.NormalizeAndValidate(); err != nil {
		t.Fatalf("validate failed: %v", err)
	}
	if mockCfg.Storage.Retention != time.Hour {
		t.Fatalf("expected clamped min retention 1h, got %s", mockCfg.Storage.Retention)
	}

	dupCfg := DefaultConfig()
	dupCfg.AddTarget("http://host1:8000/metrics")
	dupCfg.AddTarget("http://host1:8000/metrics")
	if err := dupCfg.NormalizeAndValidate(); err != nil {
		t.Fatalf("duplicate targets should deduplicate IDs: %v", err)
	}
	if dupCfg.Nodes[0].ID == dupCfg.Nodes[1].ID {
		t.Fatalf("expected unique IDs, got both %q", dupCfg.Nodes[0].ID)
	}
}

func TestParseHumanDurationAndApplyEnv(t *testing.T) {
	d1, err := ParseHumanDuration("1d")
	if err != nil || d1 != 24*time.Hour {
		t.Fatalf("expected 24h for 1d, got %s, err=%v", d1, err)
	}
	d2, err := ParseHumanDuration("7d")
	if err != nil || d2 != 7*24*time.Hour {
		t.Fatalf("expected 168h for 7d, got %s, err=%v", d2, err)
	}
	d3, err := ParseHumanDuration("2d12h")
	if err != nil || d3 != 60*time.Hour {
		t.Fatalf("expected 60h for 2d12h, got %s, err=%v", d3, err)
	}

	t.Setenv("VLLM_PULSE_SCRAPE_INTERVAL", "5s")
	t.Setenv("VLLM_PULSE_SCRAPE_ADAPTIVE", "false")
	t.Setenv("VLLM_PULSE_SCRAPE_IDLE_INTERVAL", "15s")
	t.Setenv("VLLM_PULSE_SCRAPE_IDLE_AFTER", "45s")
	t.Setenv("VLLM_PULSE_DATA_DIR", "/data/custom")
	t.Setenv("VLLM_PULSE_RETENTION", "5d")
	t.Setenv("VLLM_PULSE_MAX_DISK_MB", "1024")

	cfg := DefaultConfig()
	cfg.Mock = true
	if err := cfg.ApplyEnv(); err != nil {
		t.Fatalf("ApplyEnv failed: %v", err)
	}
	if err := cfg.NormalizeAndValidate(); err != nil {
		t.Fatalf("NormalizeAndValidate failed: %v", err)
	}
	if cfg.Scrape.Interval != 5*time.Second || cfg.Scrape.Adaptive || cfg.Scrape.IdleInterval != 15*time.Second || cfg.Scrape.IdleAfter != 45*time.Second {
		t.Fatalf("unexpected scrape env config: %+v", cfg.Scrape)
	}
	if cfg.Storage.Dir != "/data/custom" || cfg.Storage.Retention != 5*24*time.Hour || cfg.Storage.MaxDiskMB != 1024 {
		t.Fatalf("unexpected env-applied config: %+v", cfg)
	}
}
