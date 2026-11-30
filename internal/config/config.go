package config

import (
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const (
	DefaultRetention = 24 * time.Hour      // 1 day default
	MinRetention     = time.Hour           // 1 hour minimum
	MaxRetention     = 7 * 24 * time.Hour  // 7 days maximum
	DefaultMaxDiskMB = 512
)

// ServerConfig configures the HTTP server listen address.
type ServerConfig struct {
	Host string `yaml:"host"`
	Port int    `yaml:"port"`
}

// ScrapeConfig configures polling interval, adaptive idle throttling, and per-request HTTP timeout.
type ScrapeConfig struct {
	Interval     time.Duration `yaml:"interval"`
	Timeout      time.Duration `yaml:"timeout"`
	Adaptive     bool          `yaml:"adaptive"`
	IdleInterval time.Duration `yaml:"idle_interval"`
	IdleAfter    time.Duration `yaml:"idle_after"`
}

// StorageConfig configures optional disk persistence, retention TTL, and automatic cleanup.
type StorageConfig struct {
	Dir             string        `yaml:"dir"`
	RetentionRaw    string        `yaml:"retention"`
	Retention       time.Duration `yaml:"-"`
	CleanupInterval time.Duration `yaml:"cleanup_interval"`
	FlushInterval   time.Duration `yaml:"flush_interval"`
	MaxDiskMB       int           `yaml:"max_disk_mb"`
}

// NodeConfig represents a single remote vLLM /metrics target.
type NodeConfig struct {
	ID      string            `yaml:"id"`
	Name    string            `yaml:"name"`
	URL     string            `yaml:"url"`
	Headers map[string]string `yaml:"headers"`
}

// Config is the top-level runtime configuration for vLLM-Pulse.
type Config struct {
	Server         ServerConfig  `yaml:"server"`
	Scrape         ScrapeConfig  `yaml:"scrape"`
	Storage        StorageConfig `yaml:"storage"`
	RetentionHours int           `yaml:"retention_hours"` // Legacy compatibility field
	Mock           bool          `yaml:"mock"`
	Nodes          []NodeConfig  `yaml:"nodes"`
}

// DefaultConfig returns a Config initialized with sensible defaults.
func DefaultConfig() Config {
	return Config{
		Server: ServerConfig{
			Host: "0.0.0.0",
			Port: 8080,
		},
		Scrape: ScrapeConfig{
			Interval:     time.Second,
			Timeout:      2 * time.Second,
			Adaptive:     true,
			IdleInterval: 10 * time.Second,
			IdleAfter:    30 * time.Second,
		},
		Storage: StorageConfig{
			Retention:       DefaultRetention,
			CleanupInterval: time.Hour,
			FlushInterval:   30 * time.Second,
			MaxDiskMB:       DefaultMaxDiskMB,
		},
		RetentionHours: 24,
		Mock:           false,
	}
}

// LoadFile reads a YAML configuration file and fills omitted fields with defaults.
func LoadFile(path string) (Config, error) {
	cfg := DefaultConfig()
	data, err := os.ReadFile(path)
	if err != nil {
		return cfg, fmt.Errorf("read config file %q: %w", path, err)
	}
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return cfg, fmt.Errorf("parse config yaml %q: %w", path, err)
	}
	if cfg.Server.Host == "" {
		cfg.Server.Host = "0.0.0.0"
	}
	if cfg.Server.Port == 0 {
		cfg.Server.Port = 8080
	}
	if cfg.Scrape.Interval <= 0 {
		cfg.Scrape.Interval = time.Second
	}
	if cfg.Scrape.Timeout <= 0 {
		cfg.Scrape.Timeout = 2 * time.Second
	}
	if cfg.Scrape.IdleInterval <= 0 {
		cfg.Scrape.IdleInterval = 10 * time.Second
	}
	if cfg.Scrape.IdleAfter <= 0 {
		cfg.Scrape.IdleAfter = 30 * time.Second
	}
	if cfg.Storage.CleanupInterval <= 0 {
		cfg.Storage.CleanupInterval = time.Hour
	}
	if cfg.Storage.FlushInterval <= 0 {
		cfg.Storage.FlushInterval = 30 * time.Second
	}
	if cfg.RetentionHours == 0 {
		cfg.RetentionHours = 24
	}
	return cfg, nil
}

// ApplyEnv overlays supported VLLM_PULSE_* environment variables onto cfg.
func (c *Config) ApplyEnv() error {
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_SCRAPE_INTERVAL")); v != "" {
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_SCRAPE_INTERVAL %q: %w", v, err)
		}
		c.Scrape.Interval = d
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_SCRAPE_TIMEOUT")); v != "" {
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_SCRAPE_TIMEOUT %q: %w", v, err)
		}
		c.Scrape.Timeout = d
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_SCRAPE_ADAPTIVE")); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_SCRAPE_ADAPTIVE %q: %w", v, err)
		}
		c.Scrape.Adaptive = b
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_SCRAPE_IDLE_INTERVAL")); v != "" {
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_SCRAPE_IDLE_INTERVAL %q: %w", v, err)
		}
		c.Scrape.IdleInterval = d
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_SCRAPE_IDLE_AFTER")); v != "" {
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_SCRAPE_IDLE_AFTER %q: %w", v, err)
		}
		c.Scrape.IdleAfter = d
	}
	if v, ok := os.LookupEnv("VLLM_PULSE_DATA_DIR"); ok {
		c.Storage.Dir = strings.TrimSpace(v)
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_RETENTION")); v != "" {
		c.Storage.RetentionRaw = v
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_RETENTION %q: %w", v, err)
		}
		c.Storage.Retention = d
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_CLEANUP_INTERVAL")); v != "" {
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_CLEANUP_INTERVAL %q: %w", v, err)
		}
		c.Storage.CleanupInterval = d
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_FLUSH_INTERVAL")); v != "" {
		d, err := ParseHumanDuration(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_FLUSH_INTERVAL %q: %w", v, err)
		}
		c.Storage.FlushInterval = d
	}
	if v := strings.TrimSpace(os.Getenv("VLLM_PULSE_MAX_DISK_MB")); v != "" {
		mb, err := strconv.Atoi(v)
		if err != nil {
			return fmt.Errorf("invalid VLLM_PULSE_MAX_DISK_MB %q: %w", v, err)
		}
		c.Storage.MaxDiskMB = mb
	}
	return nil
}

// NormalizeAndValidate expands header env vars, generates missing node IDs/names,
// resolves and clamps retention to [1h, 7d], and validates URLs and unique IDs.
func (c *Config) NormalizeAndValidate() error {
	if c.Server.Port < 1 || c.Server.Port > 65535 {
		return fmt.Errorf("invalid server port %d: must be in 1..65535", c.Server.Port)
	}
	if c.Scrape.Interval < 200*time.Millisecond || c.Scrape.Interval > 60*time.Second {
		return fmt.Errorf("invalid scrape interval %s: must be in [200ms, 60s]", c.Scrape.Interval)
	}
	if c.Scrape.Timeout < 100*time.Millisecond {
		return fmt.Errorf("invalid scrape timeout %s: must be >= 100ms", c.Scrape.Timeout)
	}
	if c.Scrape.IdleInterval <= 0 {
		c.Scrape.IdleInterval = 10 * time.Second
	}
	if c.Scrape.IdleInterval < c.Scrape.Interval {
		c.Scrape.IdleInterval = c.Scrape.Interval
	} else if c.Scrape.IdleInterval > 60*time.Second {
		c.Scrape.IdleInterval = 60 * time.Second
	}
	if c.Scrape.IdleAfter <= 0 {
		c.Scrape.IdleAfter = 30 * time.Second
	}
	if c.Scrape.IdleAfter < 5*time.Second {
		c.Scrape.IdleAfter = 5 * time.Second
	} else if c.Scrape.IdleAfter > 10*time.Minute {
		c.Scrape.IdleAfter = 10 * time.Minute
	}

	if strings.TrimSpace(c.Storage.RetentionRaw) != "" {
		d, err := ParseHumanDuration(c.Storage.RetentionRaw)
		if err != nil {
			return fmt.Errorf("invalid storage.retention %q: %w", c.Storage.RetentionRaw, err)
		}
		c.Storage.Retention = d
	} else if c.Storage.Retention <= 0 {
		if c.RetentionHours > 0 {
			c.Storage.Retention = time.Duration(c.RetentionHours) * time.Hour
		} else {
			c.Storage.Retention = DefaultRetention
		}
	}
	if c.Storage.Retention < MinRetention {
		c.Storage.Retention = MinRetention
	} else if c.Storage.Retention > MaxRetention {
		c.Storage.Retention = MaxRetention
	}
	c.RetentionHours = int(c.Storage.Retention / time.Hour)
	if c.RetentionHours < 1 {
		c.RetentionHours = 1
	}

	if c.Storage.CleanupInterval <= 0 {
		c.Storage.CleanupInterval = time.Hour
	} else if c.Storage.CleanupInterval < time.Minute {
		c.Storage.CleanupInterval = time.Minute
	}
	if c.Storage.FlushInterval <= 0 {
		c.Storage.FlushInterval = 30 * time.Second
	} else if c.Storage.FlushInterval < 5*time.Second {
		c.Storage.FlushInterval = 5 * time.Second
	}
	if c.Storage.MaxDiskMB < 0 {
		c.Storage.MaxDiskMB = 0
	}
	c.Storage.Dir = strings.TrimSpace(c.Storage.Dir)

	seenIDs := make(map[string]struct{}, len(c.Nodes))
	for i := range c.Nodes {
		node := &c.Nodes[i]
		normalizedURL, parsed, err := ValidateNodeURL(node.URL)
		if err != nil {
			return fmt.Errorf("node[%d]: %w", i, err)
		}
		node.URL = normalizedURL

		if strings.TrimSpace(node.Name) == "" {
			node.Name = DefaultNodeName(parsed)
		}
		if strings.TrimSpace(node.ID) == "" {
			node.ID = SlugifyID(node.Name, parsed.Host)
		} else {
			node.ID = SlugifyID(node.ID, parsed.Host)
		}

		baseID := node.ID
		suffix := 2
		for {
			if _, exists := seenIDs[node.ID]; !exists {
				break
			}
			node.ID = fmt.Sprintf("%s-%d", baseID, suffix)
			suffix++
		}
		seenIDs[node.ID] = struct{}{}

		if len(node.Headers) > 0 {
			expanded := make(map[string]string, len(node.Headers))
			for k, v := range node.Headers {
				expanded[k] = os.ExpandEnv(v)
			}
			node.Headers = expanded
		}
	}

	if !c.Mock && len(c.Nodes) == 0 {
		return fmt.Errorf("no target nodes configured: pass --target, --config, or --mock")
	}
	return nil
}

var dayDurationRe = regexp.MustCompile(`^(\d+)d(.*)$`)

// ParseHumanDuration parses Go durations plus day suffixes such as "1d", "7d", or "2d12h".
func ParseHumanDuration(raw string) (time.Duration, error) {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return 0, fmt.Errorf("empty duration")
	}
	if m := dayDurationRe.FindStringSubmatch(s); m != nil {
		days, err := strconv.Atoi(m[1])
		if err != nil {
			return 0, err
		}
		total := time.Duration(days) * 24 * time.Hour
		rest := strings.TrimSpace(m[2])
		if rest != "" {
			sub, err := time.ParseDuration(rest)
			if err != nil {
				return 0, err
			}
			total += sub
		}
		return total, nil
	}
	return time.ParseDuration(s)
}

// AddTarget appends a CLI --target URL to the node list.
func (c *Config) AddTarget(rawURL string) {
	c.Nodes = append(c.Nodes, NodeConfig{URL: strings.TrimSpace(rawURL)})
}

// ValidateNodeURL checks that rawURL is a valid http or https URL and normalizes missing path to /metrics if empty.
func ValidateNodeURL(rawURL string) (string, *url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", nil, fmt.Errorf("node url is empty")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", nil, fmt.Errorf("invalid url %q: %w", trimmed, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", nil, fmt.Errorf("unsupported url scheme %q in %q: must be http or https", parsed.Scheme, trimmed)
	}
	if parsed.Host == "" {
		return "", nil, fmt.Errorf("missing host in url %q", trimmed)
	}
	if parsed.Path == "" {
		parsed.Path = "/metrics"
	}
	return parsed.String(), parsed, nil
}

// DefaultNodeName derives a readable default node name from URL host:port.
func DefaultNodeName(u *url.URL) string {
	if u == nil {
		return "vllm-node"
	}
	return u.Host
}

var nonSlugRe = regexp.MustCompile(`[^a-z0-9-]+`)

// SlugifyID produces a lowercase URL-safe identifier.
func SlugifyID(preferred, fallback string) string {
	src := strings.TrimSpace(preferred)
	if src == "" {
		src = strings.TrimSpace(fallback)
	}
	s := strings.ToLower(src)
	s = strings.ReplaceAll(s, ":", "-")
	s = strings.ReplaceAll(s, ".", "-")
	s = strings.ReplaceAll(s, "_", "-")
	s = nonSlugRe.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-")
	if s == "" || s == "all" {
		return "node"
	}
	return s
}
