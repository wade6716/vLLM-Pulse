package server

import (
	"context"
	"encoding/json"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/wade6716/vllm-pulse/internal/collector"
	"github.com/wade6716/vllm-pulse/internal/config"
	"github.com/wade6716/vllm-pulse/internal/hub"
	"github.com/wade6716/vllm-pulse/internal/metrics"
	"github.com/wade6716/vllm-pulse/internal/version"
)

// ScrapeController exposes runtime polling configuration reads, live updates, and on-demand scrapes.
type ScrapeController interface {
	Settings() metrics.ScrapeSettings
	UpdateSettings(metrics.ScrapeSettings)
	TriggerNow(ctx context.Context, nodeID string) int
}

// Server exposes the REST API, SSE stream, and embedded frontend SPA.
type Server struct {
	registry      *metrics.Registry
	collector     *collector.Collector
	scrapeCtrl    ScrapeController
	sseHub        *hub.SSEHub
	mockMode      bool
	runtimeInfoFn func() metrics.RuntimeInfo
	onStateChange func()
	mux           *http.ServeMux
}

// New constructs an HTTP handler mux for vLLM-Pulse.
func New(
	registry *metrics.Registry,
	col *collector.Collector,
	scrapeCtrl ScrapeController,
	sseHub *hub.SSEHub,
	mockMode bool,
	runtimeInfoFn func() metrics.RuntimeInfo,
	onStateChange func(),
) *Server {
	s := &Server{
		registry:      registry,
		collector:     col,
		scrapeCtrl:    scrapeCtrl,
		sseHub:        sseHub,
		mockMode:      mockMode,
		runtimeInfoFn: runtimeInfoFn,
		onStateChange: onStateChange,
		mux:           http.NewServeMux(),
	}
	s.routes()
	return s
}

// Handler returns the root http.Handler.
func (s *Server) Handler() http.Handler {
	return s.mux
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/nodes", s.handleListNodes)
	s.mux.HandleFunc("POST /api/nodes", s.handleAddNode)
	s.mux.HandleFunc("PUT /api/nodes/{id}", s.handleUpdateNode)
	s.mux.HandleFunc("DELETE /api/nodes/{id}", s.handleDeleteNode)
	s.mux.HandleFunc("GET /api/snapshot", s.handleSnapshot)
	s.mux.HandleFunc("GET /api/settings/scrape", s.handleGetScrapeSettings)
	s.mux.HandleFunc("PUT /api/settings/scrape", s.handleUpdateScrapeSettings)
	s.mux.HandleFunc("POST /api/scrape/now", s.handleScrapeNow)
	s.mux.Handle("GET /api/stream", s.sseHub)
	s.mux.Handle("/", s.handleSPA())
}

func (s *Server) getRuntimeInfo() metrics.RuntimeInfo {
	if s.runtimeInfoFn != nil {
		return s.runtimeInfoFn()
	}
	return metrics.RuntimeInfo{}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"mock":      s.mockMode,
		"version":   version.Display(),
		"commit":    version.Commit,
		"buildDate": version.BuildDate,
		"runtime":   s.getRuntimeInfo(),
	})
}

func (s *Server) handleListNodes(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"nodes":   s.registry.ListSummaries(),
		"cluster": s.registry.ClusterSummary(),
		"mock":    s.mockMode,
		"version": version.Display(),
		"commit":  version.Commit,
		"runtime": s.getRuntimeInfo(),
	})
}

type addNodeRequest struct {
	Name    string            `json:"name"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

func (s *Server) handleAddNode(w http.ResponseWriter, r *http.Request) {
	if s.collector == nil {
		writeError(w, http.StatusBadRequest, "dynamic nodes are disabled in --mock mode")
		return
	}

	var req addNodeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	normalizedURL, parsed, err := config.ValidateNodeURL(req.URL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = config.DefaultNodeName(parsed)
	}
	id := config.SlugifyID(name, parsed.Host)
	if _, exists := s.registry.Get(id); exists {
		for suffix := 2; ; suffix++ {
			candidate := id + "-" + strconv.Itoa(suffix)
			if _, taken := s.registry.Get(candidate); !taken {
				id = candidate
				break
			}
		}
	}

	nodeCfg := config.NodeConfig{
		ID:      id,
		Name:    name,
		URL:     normalizedURL,
		Headers: sanitizeHeaders(req.Headers),
	}

	summary, err := s.collector.AddAndStart(nodeCfg, true)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if s.onStateChange != nil {
		s.onStateChange()
	}
	if s.sseHub != nil {
		s.sseHub.BroadcastNow()
	}
	writeJSON(w, http.StatusCreated, summary)
}

type updateNodeRequest struct {
	Name      string            `json:"name"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	ClearAuth bool              `json:"clearAuth"`
}

func sanitizeHeaders(raw map[string]string) map[string]string {
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		tk := strings.TrimSpace(k)
		tv := strings.TrimSpace(v)
		if tk == "" || tv == "" {
			continue
		}
		if strings.EqualFold(tk, "Authorization") {
			out["Authorization"] = tv
		} else {
			out[tk] = tv
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func mergeUpdatedHeaders(prev, incoming map[string]string, clearAuth bool) map[string]string {
	merged := make(map[string]string, len(prev)+len(incoming))
	for k, v := range prev {
		merged[k] = v
	}
	if clearAuth {
		for k := range merged {
			if strings.EqualFold(k, "Authorization") {
				delete(merged, k)
			}
		}
	}
	for k, v := range incoming {
		tk := strings.TrimSpace(k)
		tv := strings.TrimSpace(v)
		if tk == "" {
			continue
		}
		if strings.EqualFold(tk, "Authorization") {
			if tv != "" {
				for existing := range merged {
					if strings.EqualFold(existing, "Authorization") {
						delete(merged, existing)
					}
				}
				merged["Authorization"] = tv
			}
			continue
		}
		if tv == "" {
			delete(merged, tk)
		} else {
			merged[tk] = tv
		}
	}
	if len(merged) == 0 {
		return nil
	}
	return merged
}

func (s *Server) handleUpdateNode(w http.ResponseWriter, r *http.Request) {
	if s.collector == nil {
		writeError(w, http.StatusBadRequest, "editing nodes is disabled in --mock mode")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" || id == "all" {
		writeError(w, http.StatusBadRequest, "invalid node id")
		return
	}
	prevCfg, ok := s.registry.GetConfig(id)
	if !ok {
		writeError(w, http.StatusNotFound, "node not found")
		return
	}

	var req updateNodeRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	normalizedURL, parsed, err := config.ValidateNodeURL(req.URL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = config.DefaultNodeName(parsed)
	}

	updatedCfg := config.NodeConfig{
		ID:      id,
		Name:    name,
		URL:     normalizedURL,
		Headers: mergeUpdatedHeaders(prevCfg.Headers, req.Headers, req.ClearAuth),
	}

	summary, ok := s.collector.UpdateAndRestart(updatedCfg)
	if !ok {
		writeError(w, http.StatusNotFound, "node not found")
		return
	}
	if s.onStateChange != nil {
		s.onStateChange()
	}
	if s.sseHub != nil {
		s.sseHub.BroadcastNow()
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleDeleteNode(w http.ResponseWriter, r *http.Request) {
	if s.collector == nil {
		writeError(w, http.StatusBadRequest, "dynamic nodes are disabled in --mock mode")
		return
	}
	id := r.PathValue("id")
	if id == "" || id == "all" {
		writeError(w, http.StatusBadRequest, "invalid node id")
		return
	}
	if !s.collector.StopAndRemove(id) {
		writeError(w, http.StatusNotFound, "node not found")
		return
	}
	if s.onStateChange != nil {
		s.onStateChange()
	}
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	nodeID := r.URL.Query().Get("node")
	if nodeID == "" {
		nodeID = "all"
	}

	fromStr := strings.TrimSpace(r.URL.Query().Get("from"))
	toStr := strings.TrimSpace(r.URL.Query().Get("to"))
	if fromStr != "" || toStr != "" {
		fromMs, err1 := strconv.ParseInt(fromStr, 10, 64)
		toMs, err2 := strconv.ParseInt(toStr, 10, 64)
		if err1 != nil || err2 != nil || fromMs <= 0 || toMs <= fromMs {
			writeError(w, http.StatusBadRequest, "invalid custom time range: expected from < to in epoch ms")
			return
		}
		if toMs-fromMs > int64((config.MaxRetention+time.Minute)/time.Millisecond) {
			writeError(w, http.StatusBadRequest, "custom time range exceeds maximum 7d limit")
			return
		}
		snap, ok := s.registry.SnapshotCustomRange(nodeID, fromMs, toMs)
		if !ok {
			writeError(w, http.StatusNotFound, "node not found")
			return
		}
		writeJSON(w, http.StatusOK, snap)
		return
	}

	rangeStr := r.URL.Query().Get("range")
	if rangeStr == "" {
		rangeStr = "15m"
	}

	snap, ok := s.registry.Snapshot(nodeID, rangeStr)
	if !ok {
		writeError(w, http.StatusNotFound, "node not found")
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleGetScrapeSettings(w http.ResponseWriter, _ *http.Request) {
	if s.scrapeCtrl == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"scrape":  s.getRuntimeInfo().Scrape,
			"runtime": s.getRuntimeInfo(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"scrape":  s.scrapeCtrl.Settings(),
		"runtime": s.getRuntimeInfo(),
	})
}

func (s *Server) handleUpdateScrapeSettings(w http.ResponseWriter, r *http.Request) {
	if s.scrapeCtrl == nil {
		writeError(w, http.StatusServiceUnavailable, "scrape controller unavailable")
		return
	}
	var req metrics.ScrapeSettings
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	if req.IntervalMs < 200 || req.IntervalMs > 60000 {
		writeError(w, http.StatusBadRequest, "intervalMs must be between 200 and 60000")
		return
	}
	if req.IdleIntervalMs <= 0 {
		req.IdleIntervalMs = 10000
	}
	if req.IdleIntervalMs < req.IntervalMs || req.IdleIntervalMs > 60000 {
		writeError(w, http.StatusBadRequest, "idleIntervalMs must be between intervalMs and 60000")
		return
	}
	if req.IdleAfterSec <= 0 {
		req.IdleAfterSec = 30
	}
	if req.IdleAfterSec < 5 || req.IdleAfterSec > 600 {
		writeError(w, http.StatusBadRequest, "idleAfterSec must be between 5 and 600")
		return
	}

	s.scrapeCtrl.UpdateSettings(req)
	if s.onStateChange != nil {
		s.onStateChange()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"scrape":  s.scrapeCtrl.Settings(),
		"runtime": s.getRuntimeInfo(),
	})
}

func (s *Server) handleScrapeNow(w http.ResponseWriter, r *http.Request) {
	if s.scrapeCtrl == nil {
		writeError(w, http.StatusServiceUnavailable, "scrape controller unavailable")
		return
	}
	nodeID := strings.TrimSpace(r.URL.Query().Get("node"))
	if nodeID == "" {
		nodeID = "all"
	}
	if nodeID != "all" {
		if _, ok := s.registry.Get(nodeID); !ok {
			writeError(w, http.StatusNotFound, "node not found")
			return
		}
	}

	triggered := s.scrapeCtrl.TriggerNow(r.Context(), nodeID)
	if s.sseHub != nil {
		s.sseHub.BroadcastNow()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"triggered": triggered,
		"nodeId":    nodeID,
		"ts":        time.Now().UnixMilli(),
		"nodes":     s.registry.ListSummaries(),
		"cluster":   s.registry.ClusterSummary(),
	})
}

func (s *Server) handleSPA() http.Handler {
	sub, err := fs.Sub(DistFS, "dist")
	if err != nil {
		return http.NotFoundHandler()
	}
	fileServer := http.FileServer(http.FS(sub))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeError(w, http.StatusNotFound, "endpoint not found")
			return
		}

		cleanPath := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if cleanPath == "" || cleanPath == "." {
			cleanPath = "index.html"
		}

		if info, statErr := fs.Stat(sub, cleanPath); statErr == nil && !info.IsDir() {
			if strings.HasPrefix(cleanPath, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			fileServer.ServeHTTP(w, r)
			return
		}

		// Fallback to index.html for SPA routes.
		indexBytes, err := fs.ReadFile(sub, "index.html")
		if err != nil {
			http.Error(w, "frontend assets not built", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(indexBytes)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
