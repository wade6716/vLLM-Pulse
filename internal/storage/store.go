package storage

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/metrics"
)

const dateLayout = "2006-01-02"

var safeIDRe = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

// PersistedState is saved atomically to state.json on flush and graceful shutdown.
type PersistedState struct {
	SavedAtMs      int64                                 `json:"savedAtMs"`
	Nodes          map[string]metrics.NodePersistedState `json:"nodes"`
	DynamicNodes   []config.NodeConfig                   `json:"dynamicNodes,omitempty"`
	NodeOverrides  map[string]metrics.NodeOverride       `json:"nodeOverrides,omitempty"`
	ScrapeSettings *metrics.ScrapeSettings               `json:"scrapeSettings,omitempty"`
}

// Store implements crash-safe, zero-dependency JSONL sharded persistence with TTL and disk quota cleanup.
type Store struct {
	mu              sync.Mutex
	dir             string
	retention       time.Duration
	cleanupInterval time.Duration
	flushInterval   time.Duration
	maxDiskMB       int
}

// Open initializes the storage directory and executes an initial expiration cleanup.
func Open(cfg config.StorageConfig) (*Store, error) {
	dir := strings.TrimSpace(cfg.Dir)
	if dir == "" {
		return nil, fmt.Errorf("storage dir is empty")
	}
	for _, sub := range []string{"", "history", "preemptions"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			return nil, fmt.Errorf("create storage dir %q: %w", dir, err)
		}
	}

	s := &Store{
		dir:             dir,
		retention:       cfg.Retention,
		cleanupInterval: cfg.CleanupInterval,
		flushInterval:   cfg.FlushInterval,
		maxDiskMB:       cfg.MaxDiskMB,
	}
	if _, err := s.Cleanup(time.Now()); err != nil {
		log.Printf("storage initial cleanup warning: %v", err)
	}
	return s, nil
}

// AppendMinutePoint appends a completed 1-minute aggregated point to the node's UTC daily JSONL shard.
func (s *Store) AppendMinutePoint(nodeID string, pt metrics.MetricPoint) error {
	dateStr := time.UnixMilli(pt.TimestampMs).UTC().Format(dateLayout)
	path := filepath.Join(s.dir, "history", safeSegment(nodeID), dateStr+".jsonl")
	return s.appendJSONLine(path, pt)
}

// AppendPreemption appends a preemption event to the node's UTC daily JSONL shard.
func (s *Store) AppendPreemption(nodeID string, ev metrics.PreemptionEvent) error {
	dateStr := time.UnixMilli(ev.TimestampMs).UTC().Format(dateLayout)
	path := filepath.Join(s.dir, "preemptions", safeSegment(nodeID), dateStr+".jsonl")
	return s.appendJSONLine(path, ev)
}

func (s *Store) appendJSONLine(path string, v any) error {
	line, err := json.Marshal(v)
	if err != nil {
		return err
	}
	line = append(line, '\n')

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(line)
	return err
}

// ReadHistory reads persisted 1-minute points for nodeID within [fromMs, toMs], sorted ascending and deduplicated.
func (s *Store) ReadHistory(nodeID string, fromMs, toMs int64) ([]metrics.MetricPoint, error) {
	if toMs < fromMs {
		return nil, nil
	}
	dates := utcDatesBetween(fromMs, toMs)
	byTs := make(map[int64]metrics.MetricPoint, 256)

	s.mu.Lock()
	defer s.mu.Unlock()

	nodeDir := filepath.Join(s.dir, "history", safeSegment(nodeID))
	for _, dateStr := range dates {
		path := filepath.Join(nodeDir, dateStr+".jsonl")
		if err := readJSONLines(path, func(raw []byte) {
			var pt metrics.MetricPoint
			if err := json.Unmarshal(raw, &pt); err != nil {
				return
			}
			if pt.TimestampMs >= fromMs && pt.TimestampMs <= toMs {
				byTs[pt.TimestampMs] = pt
			}
		}); err != nil && !os.IsNotExist(err) {
			return nil, err
		}
	}

	out := make([]metrics.MetricPoint, 0, len(byTs))
	for _, pt := range byTs {
		out = append(out, pt)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TimestampMs < out[j].TimestampMs })
	return out, nil
}

// ReadPreemptions reads persisted preemption events for nodeID within [fromMs, toMs], sorted ascending.
func (s *Store) ReadPreemptions(nodeID string, fromMs, toMs int64) ([]metrics.PreemptionEvent, error) {
	if toMs < fromMs {
		return nil, nil
	}
	dates := utcDatesBetween(fromMs, toMs)
	out := make([]metrics.PreemptionEvent, 0, 32)
	seen := make(map[int64]struct{})

	s.mu.Lock()
	defer s.mu.Unlock()

	nodeDir := filepath.Join(s.dir, "preemptions", safeSegment(nodeID))
	for _, dateStr := range dates {
		path := filepath.Join(nodeDir, dateStr+".jsonl")
		if err := readJSONLines(path, func(raw []byte) {
			var ev metrics.PreemptionEvent
			if err := json.Unmarshal(raw, &ev); err != nil {
				return
			}
			if ev.TimestampMs >= fromMs && ev.TimestampMs <= toMs {
				if _, ok := seen[ev.TimestampMs]; !ok {
					seen[ev.TimestampMs] = struct{}{}
					out = append(out, ev)
				}
			}
		}); err != nil && !os.IsNotExist(err) {
			return nil, err
		}
	}

	sort.Slice(out, func(i, j int) bool { return out[i].TimestampMs < out[j].TimestampMs })
	return out, nil
}

// SaveState atomically persists state.json using temp file + rename.
func (s *Store) SaveState(state PersistedState) error {
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	target := filepath.Join(s.dir, "state.json")
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

// LoadState reads state.json if present; returns empty state when not found.
func (s *Store) LoadState() (PersistedState, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	target := filepath.Join(s.dir, "state.json")
	data, err := os.ReadFile(target)
	if err != nil {
		if os.IsNotExist(err) {
			return PersistedState{}, false, nil
		}
		return PersistedState{}, false, err
	}
	var st PersistedState
	if err := json.Unmarshal(data, &st); err != nil {
		return PersistedState{}, false, err
	}
	return st, true, nil
}

type shardFile struct {
	path string
	date time.Time
	size int64
}

// Cleanup enforces both retention TTL and optional maxDiskMB quota by removing oldest daily shards.
func (s *Store) Cleanup(now time.Time) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cutoff := now.UTC().Add(-s.retention)
	removed := 0
	var remaining []shardFile
	var totalBytes int64

	for _, kind := range []string{"history", "preemptions"} {
		root := filepath.Join(s.dir, kind)
		entries, err := os.ReadDir(root)
		if err != nil {
			continue
		}
		for _, nodeDir := range entries {
			if !nodeDir.IsDir() {
				continue
			}
			nodePath := filepath.Join(root, nodeDir.Name())
			files, err := os.ReadDir(nodePath)
			if err != nil {
				continue
			}
			for _, f := range files {
				if f.IsDir() || !strings.HasSuffix(f.Name(), ".jsonl") {
					continue
				}
				base := strings.TrimSuffix(f.Name(), ".jsonl")
				dayStart, parseErr := time.Parse(dateLayout, base)
				if parseErr != nil {
					continue
				}
				dayEnd := dayStart.Add(24 * time.Hour)
				fullPath := filepath.Join(nodePath, f.Name())
				if dayEnd.Before(cutoff) {
					if rmErr := os.Remove(fullPath); rmErr == nil {
						removed++
					}
					continue
				}
				info, statErr := f.Info()
				var sz int64
				if statErr == nil {
					sz = info.Size()
				}
				totalBytes += sz
				remaining = append(remaining, shardFile{path: fullPath, date: dayStart, size: sz})
			}
			// Prune empty node directory
			if remFiles, err := os.ReadDir(nodePath); err == nil && len(remFiles) == 0 {
				_ = os.Remove(nodePath)
			}
		}
	}

	// Add state.json size to total disk calculation
	if stInfo, err := os.Stat(filepath.Join(s.dir, "state.json")); err == nil {
		totalBytes += stInfo.Size()
	}

	if s.maxDiskMB > 0 {
		limitBytes := int64(s.maxDiskMB) * 1024 * 1024
		if totalBytes > limitBytes && len(remaining) > 0 {
			sort.Slice(remaining, func(i, j int) bool {
				if !remaining[i].date.Equal(remaining[j].date) {
					return remaining[i].date.Before(remaining[j].date)
				}
				return remaining[i].path < remaining[j].path
			})
			for _, sf := range remaining {
				if totalBytes <= limitBytes {
					break
				}
				if rmErr := os.Remove(sf.path); rmErr == nil {
					totalBytes -= sf.size
					removed++
				}
			}
		}
	}

	return removed, nil
}

// StartBackgroundCleanup periodically flushes state.json and removes expired shards until ctx cancels.
func (s *Store) StartBackgroundCleanup(ctx context.Context, onFlush func()) {
	flushTicker := time.NewTicker(s.flushInterval)
	cleanTicker := time.NewTicker(s.cleanupInterval)
	defer flushTicker.Stop()
	defer cleanTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-flushTicker.C:
			if onFlush != nil {
				onFlush()
			}
		case <-cleanTicker.C:
			if n, err := s.Cleanup(time.Now()); err != nil {
				log.Printf("storage cleanup error: %v", err)
			} else if n > 0 {
				log.Printf("storage cleanup removed %d expired/over-quota shard file(s)", n)
			}
		}
	}
}

// Stats computes current disk usage and active retention configuration.
func (s *Store) Stats() metrics.StorageStats {
	s.mu.Lock()
	defer s.mu.Unlock()

	var total int64
	_ = filepath.WalkDir(s.dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, statErr := d.Info(); statErr == nil {
			total += info.Size()
		}
		return nil
	})

	return metrics.StorageStats{
		Enabled:            true,
		Dir:                s.dir,
		RetentionSec:       int64(s.retention.Seconds()),
		CleanupIntervalSec: int64(s.cleanupInterval.Seconds()),
		MaxDiskMB:          s.maxDiskMB,
		DiskUsageBytes:     total,
	}
}

func safeSegment(id string) string {
	s := safeIDRe.ReplaceAllString(strings.TrimSpace(id), "_")
	if s == "" || s == "." || s == ".." {
		return "node"
	}
	return s
}

func utcDatesBetween(fromMs, toMs int64) []string {
	start := time.UnixMilli(fromMs).UTC().Truncate(24 * time.Hour)
	end := time.UnixMilli(toMs).UTC().Truncate(24 * time.Hour)
	var dates []string
	for cur := start; !cur.After(end); cur = cur.Add(24 * time.Hour) {
		dates = append(dates, cur.Format(dateLayout))
	}
	return dates
}

func readJSONLines(path string, fn func([]byte)) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		fn([]byte(line))
	}
	return scanner.Err()
}
